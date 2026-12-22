'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { JSDOM } = require('jsdom')
const view = readFileSync(__dirname + '/dist/view.js', 'utf8')

async function waitFor(read) {
  // Ends as soon as the condition holds; the limit only has to outlast a busy machine.
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
    const value = read()
    if (value) return value
  }
  assert.fail('Expected view did not appear')
}
const projects = [{ id: 'one', name: 'Harbor', workflows: [{ id: 'flow', name: 'Review' }] }, { id: 'two', name: 'Studio', workflows: [] }]
const connection = (patch) => ({
  id: 'a', login: 'mei', projectId: 'one', workflowId: null, enabled: true, all: true, repositories: [], triggers: { own: true, mention: true, review: true },
  bots: false, kind: 'oauth', broker: 'oauth-mei', credential: null, installUrl: 'https://github.com/apps/harbor-atelier/installations/new', reauth: false, error: null,
  available: [{ id: 1, name: 'harbor/docs', private: true }, { id: 2, name: 'harbor/ship', private: true }], unreadable: [], undelivered: [], synced: 1000, delivered: 3, retryAt: null, busy: false, ...patch,
})
const vault = (patch) => connection({ kind: 'token', broker: null, installUrl: null, credential: { id: 'g', name: 'GH_TOKEN', scope: 'global' }, ...patch })

function mount(t, connections, options = {}) {
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  w.CSS = { escape: String }
  const data = { projects, connections }, calls = [], asked = [], opened = []
  const listeners = new Set()
  // As the host does, a new listener gets the latest state, also one that changed before it was there.
  let latest = { active: options.active ?? true, locale: 'zh-TW' }
  w.atelierView = {
    onState(cb) { listeners.add(cb); cb(latest); return () => {} },
    openExternal: (url) => opened.push(url),
    async requestHost(kind, input) { asked.push([kind, input.provider, input.account, ...(input.connection ? [input.connection] : [])]); return options.grant ?? null },
    async call(name, input) {
      const op = name.replace('atelier-github-pr.', '')
      if (op === 'list') { if (data.fail) throw Error('offline'); return structuredClone({ projects: data.projects, connections: data.connections }) }
      calls.push([op, JSON.parse(JSON.stringify(input))])
      if (data.refuse && op !== 'repositories') throw Error(data.refuse)
      return options.result?.(op, input) ?? { ok: true }
    },
  }
  w.eval(view)
  const all = (s) => [...w.document.querySelectorAll(s)]
  const button = (text) => all('button').find((b) => b.textContent === text)
  const text = () => w.document.body.textContent
  const open = async () => { (await waitFor(() => all('[data-part=connection-row]')[0])).click(); await waitFor(() => button('移除連線')) }
  return { w, data, calls, asked, opened, all, button, text, open, state: (value) => { latest = value; listeners.forEach((cb) => cb(value)) }, saves: () => calls.filter(([op]) => op === 'configure') }
}

test('shows a skeleton until the first list, then both ways to connect; a chosen account opens', async (t) => {
  const page = mount(t, [], { active: false, grant: { id: 'grant-1' }, result: (op) => { if (op === 'connect') { page.data.connections = [connection({ enabled: false })]; return { id: 'a' } } } })
  assert.ok(await waitFor(() => page.all('[aria-busy=true],[role=status]')[0]))
  assert.equal(page.button('連接 GitHub'), undefined)
  page.state({ active: true, locale: 'zh-TW' })
  ;(await waitFor(() => page.button('連接 GitHub'))).click()
  await waitFor(() => page.button('啟用同步'))
  assert.deepEqual(page.asked, [['connect-account', 'github', undefined]])
  assert.deepEqual(page.calls[0], ['connect', { credential: 'grant-1' }])
})

test('a vault item connects through the picker', async (t) => {
  const page = mount(t, [], { grant: { id: 'grant-2' } })
  ;(await waitFor(() => page.button('指定憑證'))).click()
  await waitFor(() => page.calls.length)
  assert.equal(page.asked[0][0], 'pick-credential')
  assert.deepEqual(page.calls[0], ['connect', { credential: 'grant-2' }])
})

test('an OAuth connection reconnects as the same account and opens its own repository page', async (t) => {
  const page = mount(t, [connection()], { grant: { id: 'again' } })
  await page.open()
  page.button('在 GitHub 選擇儲存庫').click()
  assert.deepEqual(page.opened, ['https://github.com/apps/harbor-atelier/installations/new'])
  page.button('重新連接').click()
  await waitFor(() => page.calls.some(([op]) => op === 'connect'))
  assert.deepEqual(page.asked, [['connect-account', 'github', 'mei', 'oauth-mei']])
  assert.deepEqual(page.calls.find(([op]) => op === 'connect')[1], { id: 'a', credential: 'again' })
})

test('signing in instead of a vault item, or after the connection was removed, names only the account', async (t) => {
  for (const [value, label] of [[vault(), '改用 GitHub 登入'], [connection({ broker: null, reauth: true }), '重新連接']]) {
    const page = mount(t, [value], { grant: { id: 'again' } })
    await page.open()
    page.button(label).click()
    await waitFor(() => page.asked.length)
    assert.deepEqual(page.asked, [['connect-account', 'github', 'mei']])
  }
})

test('without an install page there is no button for it, and only an OAuth connection mentions 連線應用程式', async (t) => {
  for (const [value, mentions] of [[connection({ installUrl: null }), true], [vault(), false]]) {
    const page = mount(t, [value])
    await page.open()
    assert.equal(page.button('在 GitHub 選擇儲存庫'), undefined)
    page.button('移除連線').click()
    await waitFor(() => page.button('確認移除'))
    assert.match(page.text(), /無法復原/)
    assert.equal(page.text().includes('連線應用程式'), mentions)
    assert.match(page.text(), /訊息匣若也獲准使用/)
    if (!mentions) assert.match(page.text(), /要完全撤銷，請在 GitHub 撤銷權杖/)
    page.button('確認移除').click()
    await waitFor(() => page.calls.some(([op]) => op === 'disconnect'))
  }
})

test('triggers, bots and chosen repositories are saved together', async (t) => {
  const page = mount(t, [vault({ all: false, repositories: [1] })])
  await page.open()
  assert.equal(page.button('儲存'), undefined)
  const box = (name) => page.all('[data-part=check]').find((l) => l.textContent === name).querySelector('input')
  assert.deepEqual([box('harbor/docs').checked, box('harbor/ship').checked], [true, false])
  box('harbor/docs').click()
  await waitFor(() => page.button('儲存')?.disabled)
  box('harbor/ship').click()
  page.all('[role=switch][aria-label=留言提及我]')[0].click()
  page.all('[role=switch][aria-label=包含機器人的留言]')[0].click()
  ;(await waitFor(() => page.button('儲存') && !page.button('儲存').disabled && page.button('儲存'))).click()
  await waitFor(() => page.saves().length)
  assert.deepEqual(page.saves()[0][1], { id: 'a', projectId: 'one', workflowId: '', all: false, repositories: [2], triggers: { own: true, mention: false, review: true }, bots: true, enabled: true })
})

test('pausing keeps the saved settings and leaves an unsaved edit out', async (t) => {
  const page = mount(t, [connection()])
  await page.open()
  page.all('[role=switch][aria-label=包含機器人的留言]')[0].click()
  await waitFor(() => page.button('儲存'))
  page.button('暫停同步').click()
  await waitFor(() => page.saves().length)
  assert.deepEqual([page.saves()[0][1].enabled, page.saves()[0][1].bots], [false, false])
  // Paused, the edit is still there to be saved.
  page.data.connections = [connection({ enabled: false })]
  page.w.dispatchEvent(new page.w.Event('focus'))
  await waitFor(() => page.button('啟用同步'))
  assert.equal(page.all('[role=switch][aria-label=包含機器人的留言]')[0].getAttribute('aria-checked'), 'true')
  assert.ok(page.button('只儲存'))
})

test('problems and a needed reconnection stay visible, and a refusal shows its reason', async (t) => {
  const page = mount(t, [connection({ reauth: true, error: 'GitHub 授權已失效，請重新連接。', unreadable: [{ id: 3, name: 'harbor/gone', retry: false }, { id: 4, name: 'harbor/slow', retry: true }] })])
  await waitFor(() => /需要重新連接/.test(page.text()))
  await page.open()
  assert.deepEqual(page.all('[role=alert]').map((p) => p.textContent), ['GitHub 授權已失效，請重新連接。', '無法讀取 harbor/gone。', 'harbor/slow 讀取失敗，會自動重試。'])
  page.data.refuse = '這個憑證屬於另一個 GitHub 帳號，請新增連線。'
  page.button('立即同步').click()
  await waitFor(() => page.text().includes(page.data.refuse))
})

test('what could not become a task is named with a link, and can be put aside', async (t) => {
  const items = [
    { key: 'github:1:comment:7', kind: 'comment', name: 'harbor/ship#5', url: 'https://github.com/harbor/ship/pull/5#issuecomment-7' },
    { key: 'github:1:review_request:8', kind: 'review_request', name: 'harbor/ship#6', url: 'https://github.com/harbor/ship/pull/6' },
  ]
  const page = mount(t, [connection({ undelivered: items })])
  await waitFor(() => /有 2 則內容無法開任務/.test(page.text()))
  await page.open()
  assert.deepEqual(page.all('[role=alert] a').map((a) => [a.textContent, a.getAttribute('href')]), [['harbor/ship#5', items[0].url], ['harbor/ship#6', items[1].url]])
  assert.match(page.all('[role=alert]')[0].textContent, /留言無法開任務/)
  assert.match(page.all('[role=alert]')[1].textContent, /審查邀請無法開任務/)
  page.all('[role=alert] button')[0].click()
  await waitFor(() => page.calls.some(([op]) => op === 'dismiss'))
  assert.deepEqual(page.calls.find(([op]) => op === 'dismiss')[1], { id: 'a', key: items[0].key })
})

test('a removed OAuth account is never called a deleted vault item', async (t) => {
  const page = mount(t, [connection({ installUrl: null, reauth: true, error: '這個 GitHub 帳號的連線已移除，請重新連接。' })])
  await page.open()
  assert.doesNotMatch(page.text(), /保管庫項目/)
  assert.ok(page.button('重新連接'))
})

test('a refresh changes what changed and keeps an edit in progress; one failed read says nothing', async (t) => {
  const page = mount(t, [connection()])
  await page.open()
  const row = page.all('[role=switch][aria-label=包含機器人的留言]')[0]
  row.click()
  await waitFor(() => page.button('儲存'))
  page.data.connections = [connection({ delivered: 9 })]
  page.w.dispatchEvent(new page.w.Event('focus'))
  await waitFor(() => /接收 9 則/.test(page.text()))
  assert.equal(page.all('[role=switch][aria-label=包含機器人的留言]')[0], row)
  assert.equal(row.getAttribute('aria-checked'), 'true')
  page.data.fail = true
  page.w.dispatchEvent(new page.w.Event('focus'))
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(page.all('[role=alert]').length, 0)
  assert.ok(page.button('儲存'))
})
