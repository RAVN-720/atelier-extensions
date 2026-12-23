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
const on = { own: true, joined: true, mention: true, review: true }
const rule = (patch) => ({
  id: 'r1', scope: { type: 'owner', id: 501, name: 'harbor' }, projectId: 'one', workflowId: null, enabled: true, triggers: on, bots: false,
  replaces: null, error: null, unreadable: [], undelivered: [], synced: 1000, delivered: 3, busy: false, ...patch,
})
const connection = (patch) => ({
  id: 'a', login: 'mei', kind: 'oauth', broker: 'oauth-mei', credential: null, installUrl: 'https://github.com/apps/harbor-atelier/installations/new', reauth: false, error: null,
  retryAt: null, busy: false, projectId: null, owners: [{ id: 501, name: 'harbor' }],
  available: [{ id: 1, name: 'harbor/docs', private: true, owner: 501 }, { id: 2, name: 'harbor/ship', private: true, owner: 501 }], rules: [rule()], undelivered: [], pending: null, ...patch,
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
      if (op === 'requests') return options.requests || []
      if (op === 'list') { if (data.fail) throw Error('offline'); return structuredClone({ projects: data.projects, connections: data.connections }) }
      calls.push([op, JSON.parse(JSON.stringify(input))])
      if (data.refuse && op !== 'repositories') throw Error(data.refuse)
      return options.result?.(op, input) ?? { ok: true }
    },
  }
  const interval = w.setInterval.bind(w)
  w.setInterval = (fn, ms, ...args) => {
    if (ms === 15000 && options.poll) options.poll(fn)
    return interval(fn, ms, ...args)
  }
  w.eval(view)
  const all = (s) => [...w.document.querySelectorAll(s)]
  const button = (text) => all('button').find((b) => b.textContent === text)
  const text = () => w.document.body.textContent
  const open = async () => { (await waitFor(() => all('[data-part=connection-row]')[0])).click(); await waitFor(() => button('移除連線')) }
  /** Opens the account, then the rule at `index`. */
  const openRule = async (index = 0) => { await open(); all('[data-part=connection-row]')[index].click(); await waitFor(() => button('移除規則')) }
  const toggle = (name) => all('[role=switch]').find((b) => b.getAttribute('aria-label') === name)
  const press = async (label) => { const b = await waitFor(() => button(label) && !button(label).disabled && button(label)); b.click() }
  return { w, data, calls, asked, opened, all, button, text, open, openRule, toggle, press, state: (value) => { latest = value; listeners.forEach((cb) => cb(value)) }, saves: () => calls.filter(([op]) => op === 'configure') }
}

test('shows a skeleton until the first list, then both ways to connect; a chosen account opens', async (t) => {
  const page = mount(t, [], { active: false, grant: { id: 'grant-1' }, result: (op) => { if (op === 'connect') { page.data.connections = [connection({ rules: [] })]; return { id: 'a' } } } })
  assert.ok(await waitFor(() => page.all('[aria-busy=true],[role=status]')[0]))
  assert.equal(page.button('連接 GitHub'), undefined)
  page.state({ active: true, locale: 'zh-TW' })
  ;(await waitFor(() => page.button('連接 GitHub'))).click()
  await waitFor(() => page.button('新增同步規則'))
  assert.deepEqual(page.asked, [['connect-account', 'github', undefined]])
  assert.deepEqual(page.calls[0], ['connect', { credential: 'grant-1' }])
})

test('a vault item connects through the picker', async (t) => {
  const page = mount(t, [], { grant: { id: 'grant-2' } })
  const advanced = await waitFor(() => page.all('[data-part=advanced]')[0])
  assert.equal(advanced.open, false)
  advanced.querySelector('summary').click()
  assert.equal(advanced.open, true)
  page.button('指定憑證').click()
  await waitFor(() => page.calls.length)
  assert.equal(page.asked[0][0], 'pick-credential')
  assert.deepEqual(page.calls[0], ['connect', { credential: 'grant-2' }])
})

test('an OAuth connection reconnects as the same account and opens its own repository page', async (t) => {
  const page = mount(t, [connection()], { grant: { id: 'again' } })
  await page.open()
  assert.ok(!page.button('在 GitHub 選擇儲存庫'))
  page.button('管理 GitHub 儲存庫權限').click()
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
    assert.ok(!page.button('在 GitHub 選擇儲存庫'))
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

test('the account lists its rules with their project, state and problems; its row on the first page sums them up', async (t) => {
  const page = mount(t, [connection({
    rules: [
      rule(),
      rule({ id: 'r2', scope: { type: 'repository', id: 2, name: 'harbor/ship' }, projectId: 'two', enabled: false, synced: null, replaces: 'harbor' }),
      rule({ id: 'r3', scope: { type: 'owner', id: 502, name: 'studio' }, error: '目的專案已封存或刪除，請選擇另一個專案。', synced: null }),
    ],
  })])
  const [row] = await waitFor(() => page.all('[data-part=connection-row]').length && page.all('[data-part=connection-row]'))
  assert.match(row.textContent, /^mei3 條同步規則 · 上次同步 .*studio：目的專案已封存或刪除，請選擇另一個專案。同步中$/)
  await page.open()
  assert.deepEqual(page.all('[data-part=section-heading] h2').map((h) => h.textContent), ['帳號設定', '同步規則'])
  const rows = page.all('[data-part=rules] [data-part=connection-row]').map((r) => r.textContent)
  assert.match(rows[0], /^harborHarbor · 上次同步 .*同步中$/)
  assert.equal(rows[1], 'harbor/shipStudio已暫停')
  assert.equal(rows[2], 'studioHarbor目的專案已封存或刪除，請選擇另一個專案。已停止')
  // Another rule's problem is not the account's.
  assert.equal(page.all('[role=alert]').length, 0)
  assert.equal(page.button('管理 GitHub 儲存庫權限').dataset.variant, 'secondary')
})

test('without a readable repository choosing some on GitHub comes first and no rule can be made', async (t) => {
  const page = mount(t, [connection({ available: [], owners: [], rules: [] })])
  await page.open()
  assert.equal(page.button('在 GitHub 選擇儲存庫').dataset.variant, 'primary')
  assert.equal(page.button('新增同步規則').disabled, true)
  assert.match(page.text(), /請在 GitHub 選擇/)
  assert.deepEqual(page.opened, [])
})

test('installation completes in the browser without a second click, even when the frame never receives focus', async (t) => {
  let poll, installed = false
  const page = mount(t, [connection({ available: [], owners: [], rules: [] })], {
    poll: (tick) => { poll = tick },
    result: (op) => { if (op === 'repositories' && installed) page.data.connections = [connection({ rules: [] })] },
  })
  await page.open()
  await waitFor(() => page.calls.length)
  const add = page.button('新增同步規則')
  assert.equal(add.disabled, true)
  installed = true
  poll()
  await waitFor(() => !add.disabled)
  assert.equal(page.button('新增同步規則'), add)
  assert.equal(add.dataset.variant, 'primary')
  assert.ok(!page.button('在 GitHub 選擇儲存庫'))
  assert.deepEqual(page.opened, [])
  const count = page.calls.length
  assert.equal(count, 2)
  poll()
  await settled()
  assert.equal(page.calls.length, count)
})

test('refreshes access when the view becomes active again and skips polling while inactive', async (t) => {
  let poll
  const page = mount(t, [connection({ available: [], owners: [], rules: [] })], { poll: (tick) => { poll = tick } })
  await page.open()
  await waitFor(() => page.calls.length)
  page.state({ active: false, locale: 'zh-TW' })
  const count = page.calls.length
  poll()
  page.w.dispatchEvent(new page.w.Event('focus'))
  await settled()
  assert.equal(page.calls.length, count)
  page.state({ active: true, locale: 'zh-TW' })
  await waitFor(() => page.calls.length > count)
  assert.deepEqual(page.calls.at(-1), ['repositories', { id: 'a' }])
})

test('a new rule: owners before repositories, those with a rule cannot be chosen, and the saved rule opens', async (t) => {
  const page = mount(t, [connection({ projectId: 'one', owners: [{ id: 501, name: 'harbor' }, { id: 502, name: 'studio' }] })], {
    result: (op) => { if (op === 'configure') { page.data.connections[0].rules.push(rule({ id: 'r2', scope: { type: 'repository', id: 2, name: 'harbor/ship' }, replaces: 'harbor' })); return { rules: ['r2'] } } },
  })
  await page.open()
  await page.press('新增同步規則')
  const options = await waitFor(() => page.all('[data-part=scopes] label').length && page.all('[data-part=scopes] label'))
  assert.deepEqual(options.map((l) => [l.querySelector('span').textContent, l.querySelector('input').disabled]), [['harbor（所有儲存庫）', true], ['studio（所有儲存庫）', false], ['harbor/docs', false], ['harbor/ship', false]])
  assert.equal(page.all('input[type=search]').length, 0)
  assert.deepEqual([page.button('啟用同步').disabled, page.button('只儲存').disabled], [true, true])
  assert.equal(page.button('移除規則'), undefined)
  options[3].querySelector('input').click()
  // Its owner has a rule, which stops counting for it.
  await waitFor(() => /不套用 harbor 的規則/.test(page.text()))
  page.toggle('留言提及我').click()
  await page.press('啟用同步')
  await waitFor(() => page.button('移除規則'))
  assert.deepEqual(page.saves()[0][1], { id: 'a', scopes: [{ type: 'repository', id: 2 }], projectId: 'one', workflowId: '', triggers: { own: true, joined: true, mention: false, review: true }, bots: false, enabled: true })
  assert.equal(page.all('h1')[0].textContent, 'harbor/ship')
  assert.equal(page.all('[data-part=scopes]').length, 0)
  page.all('[data-part=connection-back]')[0].click()
  await waitFor(() => page.button('移除連線'))
  // The row it came from has the focus.
  assert.equal(page.w.document.activeElement.dataset.id, 'r2')
})

test('a long choice can be searched, and the choice stays', async (t) => {
  const available = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: 'harbor/dock-' + i, private: true, owner: 501 }))
  const page = mount(t, [connection({ available, rules: [] })])
  await page.open()
  await page.press('新增同步規則')
  const search = await waitFor(() => page.all('input[type=search]')[0])
  const type = (value) => {
    Object.getOwnPropertyDescriptor(page.w.HTMLInputElement.prototype, 'value').set.call(search, value)
    search.dispatchEvent(new page.w.Event('input', { bubbles: true }))
  }
  type('DOCK-17')
  await waitFor(() => page.all('[data-part=scopes] label').length === 1)
  page.all('[data-part=scopes] input')[0].click()
  type('')
  await waitFor(() => page.all('[data-part=scopes] label').length === 31)
  const checked = () => page.all('[data-part=scopes] input:checked').map((i) => i.closest('label').textContent)
  assert.deepEqual(checked(), ['harbor/dock-17'])
  // What would be saved stays in sight whatever is searched, and can be taken back there.
  const chosen = () => page.all('[data-part=chosen] button')
  type('dock-21')
  await waitFor(() => page.all('[data-part=scopes] label').length === 1)
  page.all('[data-part=scopes] input')[0].click()
  await waitFor(() => chosen().length === 2)
  type('nothing like it')
  await waitFor(() => /沒有符合搜尋的帳號或儲存庫。/.test(page.text()))
  assert.equal(page.all('[data-part=scopes]').length, 0)
  assert.deepEqual(chosen().map((b) => b.textContent), ['harbor/dock-17', 'harbor/dock-21'])
  assert.equal(chosen()[0].getAttribute('aria-label'), '取消選取 harbor/dock-17')
  chosen()[0].click()
  await waitFor(() => chosen().length === 1)
  type('')
  await waitFor(() => page.all('[data-part=scopes] label').length === 31)
  assert.deepEqual(checked(), ['harbor/dock-21'])
})

test('several are saved at once, a chosen owner brings its repositories, and the account shows the new rules', async (t) => {
  const studio = { id: 3, name: 'studio/site', private: true, owner: 502 }
  const value = connection({ projectId: 'one', rules: [], owners: [{ id: 501, name: 'harbor' }, { id: 502, name: 'studio' }] })
  value.available.push(studio)
  const page = mount(t, [value], {
    result: (op) => { if (op === 'configure') { page.data.connections[0].rules = [rule(), rule({ id: 'r2', scope: { type: 'repository', id: 3, name: 'studio/site' } })]; return { rules: ['r1', 'r2'] } } },
  })
  await page.open()
  await page.press('新增同步規則')
  const rows = () => page.all('[data-part=scopes] label').map((l) => { const i = l.querySelector('input'); return [l.textContent, i.checked, i.disabled] })
  const click = (index) => page.all('[data-part=scopes] input')[index].click()
  await waitFor(() => rows().length === 5)
  click(2)
  click(4)
  await waitFor(() => page.all('[data-part=chosen] button').length === 2)
  click(0)
  await waitFor(() => page.all('[data-part=chosen] button')[0].textContent === 'harbor（所有儲存庫）')
  assert.deepEqual(rows(), [['harbor（所有儲存庫）', true, false], ['studio（所有儲存庫）', false, false], ['harbor/docs已包含', true, true], ['harbor/ship已包含', true, true], ['studio/site', true, false]])
  await page.press('啟用同步')
  await waitFor(() => page.all('[data-part=rules] [data-part=connection-row]').length === 2)
  assert.deepEqual(page.saves().map(([, input]) => input.scopes), [[{ type: 'owner', id: 501 }, { type: 'repository', id: 3 }]])
  assert.equal(page.all('h1')[0].textContent, 'mei')
  assert.equal(page.w.document.activeElement.dataset.id, 'r1')
})

test('several repositories under a rule of their owner say that it stops counting for them', async (t) => {
  const page = mount(t, [connection({ projectId: 'one' })])
  await page.open()
  await page.press('新增同步規則')
  await waitFor(() => page.all('[data-part=scopes] input').length === 3)
  // The owner's rule exists, so its repositories are free to get their own.
  assert.deepEqual(page.all('[data-part=scopes] input').map((i) => i.disabled), [true, false, false])
  page.all('[data-part=scopes] input')[1].click()
  page.all('[data-part=scopes] input')[2].click()
  await waitFor(() => /選取的儲存庫會有自己的規則，不套用 harbor 的規則/.test(page.text()))
})

test('a rule is saved with its own id, and tried or paused by itself', async (t) => {
  const page = mount(t, [connection({ rules: [rule(), rule({ id: 'r2', scope: { type: 'repository', id: 2, name: 'harbor/ship' } })] })])
  await page.openRule(1)
  assert.equal(page.button('儲存'), undefined)
  page.toggle('留言提及我').click()
  page.toggle('包含機器人的留言').click()
  // The next read reflects the saved values. Wait for it before issuing another command.
  Object.assign(page.data.connections[0].rules[1], { triggers: { ...on, mention: false }, bots: true })
  await page.press('儲存')
  await waitFor(() => page.saves().length && !page.button('儲存'))
  assert.deepEqual(page.saves()[0][1], { id: 'a', rule: 'r2', projectId: 'one', workflowId: '', triggers: { own: true, joined: true, mention: false, review: true }, bots: true, enabled: true })
  await page.press('立即同步')
  await waitFor(() => page.calls.some(([op]) => op === 'sync'))
  assert.deepEqual(page.calls.find(([op]) => op === 'sync')[1], { id: 'a', rule: 'r2' })
})

test('pausing keeps the saved settings and leaves an unsaved edit out', async (t) => {
  const page = mount(t, [connection()])
  await page.openRule()
  page.toggle('包含機器人的留言').click()
  await waitFor(() => page.button('儲存'))
  page.button('暫停同步').click()
  await waitFor(() => page.saves().length)
  assert.deepEqual([page.saves()[0][1].enabled, page.saves()[0][1].bots], [false, false])
  // Paused, the edit is still there to be saved.
  page.data.connections = [connection({ rules: [rule({ enabled: false })] })]
  page.w.dispatchEvent(new page.w.Event('focus'))
  await waitFor(() => page.button('啟用同步'))
  assert.equal(page.toggle('包含機器人的留言').getAttribute('aria-checked'), 'true')
  assert.ok(page.button('只儲存'))
})

test('removing a rule says what follows, asks twice and returns to the account', async (t) => {
  const page = mount(t, [connection({ rules: [rule(), rule({ id: 'r2', scope: { type: 'repository', id: 2, name: 'harbor/ship' }, replaces: 'harbor' })] })], {
    result: (op) => { if (op === 'removeRule') page.data.connections = [connection()] },
  })
  await page.openRule()
  assert.match(page.text(), /停止同步 harbor 並刪除這條規則的設定，無法復原/)
  page.all('[data-part=connection-back]')[0].click()
  await waitFor(() => page.button('移除連線'))
  page.all('[data-part=connection-row]')[1].click()
  await waitFor(() => page.button('移除規則'))
  assert.match(page.text(), /無法復原。harbor\/ship 會改用 harbor 的規則/)
  page.button('移除規則').click()
  await page.press('確認移除')
  await waitFor(() => page.button('移除連線'))
  assert.deepEqual(page.calls.find(([op]) => op === 'removeRule')[1], { id: 'a', rule: 'r2' })
})

test('Escape leaves a rule for its account, then the account for the list', async (t) => {
  const page = mount(t, [connection()])
  await page.openRule()
  const escape = () => page.w.document.body.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  escape()
  await waitFor(() => page.button('移除連線'))
  escape()
  await waitFor(() => page.button('指定憑證') && !page.button('移除連線'))
})

test('the account’s problems stay visible on its rules too, a rule’s own only there, and a refusal shows its reason', async (t) => {
  const page = mount(t, [connection({ reauth: true, error: 'GitHub 授權已失效，請重新連接。', rules: [rule({ unreadable: [{ id: 3, name: 'harbor/gone', retry: false }, { id: 4, name: 'harbor/slow', retry: true }] })] })])
  await waitFor(() => /需要重新連接/.test(page.text()))
  await page.open()
  const alerts = () => page.all('[role=alert]').map((p) => p.textContent)
  assert.deepEqual(alerts(), ['GitHub 授權已失效，請重新連接。'])
  page.all('[data-part=connection-row]')[0].click()
  await waitFor(() => page.button('立即同步'))
  assert.deepEqual(alerts(), ['GitHub 授權已失效，請重新連接。', '無法讀取 harbor/gone。', 'harbor/slow 讀取失敗，會自動重試。'])
  page.data.refuse = '這個憑證屬於另一個 GitHub 帳號，請新增連線。'
  page.button('立即同步').click()
  await waitFor(() => page.text().includes(page.data.refuse))
})

test('what could not become a task is named with a link, and can be put aside', async (t) => {
  const items = [
    { key: 'github:1:comment:7', kind: 'comment', name: 'harbor/ship#5', url: 'https://github.com/harbor/ship/pull/5#issuecomment-7' },
    { key: 'github:1:review_request:8', kind: 'review_request', name: 'harbor/ship#6', url: 'https://github.com/harbor/ship/pull/6' },
  ]
  const orphan = { key: 'github:1:comment:9', kind: 'comment', name: 'studio/site#1', url: 'https://github.com/studio/site/pull/1' }
  const page = mount(t, [connection({ rules: [rule({ undelivered: items })], undelivered: [orphan] })])
  await waitFor(() => /harbor：有 2 則內容無法開任務。 有 1 則內容無法開任務/.test(page.text()))
  await page.open()
  // One without a rule any more is shown on the account.
  assert.deepEqual(page.all('[role=alert] a').map((a) => a.textContent), ['studio/site#1'])
  page.all('[data-part=connection-row]')[0].click()
  await waitFor(() => page.button('移除規則'))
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
  await page.openRule()
  const row = page.toggle('包含機器人的留言')
  row.click()
  await waitFor(() => page.button('儲存'))
  page.data.connections = [connection({ rules: [rule({ delivered: 9 })] })]
  page.w.dispatchEvent(new page.w.Event('focus'))
  await waitFor(() => /接收 9 則/.test(page.text()))
  assert.equal(page.toggle('包含機器人的留言'), row)
  assert.equal(row.getAttribute('aria-checked'), 'true')
  page.data.fail = true
  page.w.dispatchEvent(new page.w.Event('focus'))
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(page.all('[role=alert]').length, 0)
  assert.ok(page.button('儲存'))
})

const settled = () => new Promise((r) => setTimeout(r, 60))
const two = () => [rule(), rule({ id: 'r2', scope: { type: 'repository', id: 2, name: 'harbor/ship' } })]
/** A save that ends when the test says so, leaving `after` as the stored connection. */
function slow(after, result = { ok: true }) {
  const save = {}
  save.result = (op) => op === 'configure' && new Promise((resolve) => (save.finish = () => (after && (save.page.data.connections = [after]), resolve(result))))
  return save
}

test('an error stays on the page it belongs to and is gone after leaving it', async (t) => {
  const page = mount(t, [connection({ rules: two() })])
  await page.openRule(0)
  page.data.refuse = '請選擇這個專案的工作流程。'
  page.toggle('留言提及我').click()
  await page.press('儲存')
  await waitFor(() => page.text().includes(page.data.refuse))
  for (const index of [1, 0]) {
    page.all('[data-part=connection-back]')[0].click()
    await waitFor(() => page.button('移除連線'))
    assert.equal(page.all('[role=alert]').length, 0)
    page.all('[data-part=connection-row]')[index].click()
    await waitFor(() => page.button('移除規則'))
    assert.equal(page.all('[role=alert]').length, 0)
  }
})

test('a save that ends after the person left does not bring them back', async (t) => {
  const save = slow(connection(), { rules: ['r1'] })
  const page = (save.page = mount(t, [connection({ rules: [], projectId: 'one' })], save))
  await page.open()
  await page.press('新增同步規則')
  ;(await waitFor(() => page.all('[data-part=scopes] input')[0])).click()
  await page.press('啟用同步')
  await waitFor(() => save.finish)
  page.all('[data-part=connection-back]')[0].click()
  await waitFor(() => page.button('移除連線'))
  save.finish()
  await waitFor(() => page.all('[data-part=rules] [data-part=connection-row]').length)
  await settled()
  assert.equal(page.all('h1')[0].textContent, 'mei')
})

test('a switch changed while a save is under way stays as an edit, also on the page of a new rule', async (t) => {
  const bots = connection({ rules: [rule({ bots: true })] })
  for (const made of [false, true]) {
    const save = slow(bots, { rules: ['r1'] })
    const page = (save.page = mount(t, [connection(made ? { rules: [], projectId: 'one' } : {})], save))
    if (made) {
      await page.open()
      await page.press('新增同步規則')
      ;(await waitFor(() => page.all('[data-part=scopes] input')[0])).click()
    } else await page.openRule()
    page.toggle('包含機器人的留言').click()
    await page.press(made ? '啟用同步' : '儲存')
    await waitFor(() => save.finish)
    page.toggle('留言提及我').click()
    save.finish()
    await waitFor(() => page.button('移除規則') && page.button('儲存') && !page.button('儲存').disabled)
    await settled()
    const state = (name) => page.toggle(name).getAttribute('aria-checked')
    assert.deepEqual([state('留言提及我'), state('包含機器人的留言')], ['false', 'true'])
    // Undone, nothing is left to save.
    page.toggle('留言提及我').click()
    await waitFor(() => !page.button('儲存'))
  }
})

test('a refresh renews what was not edited', async (t) => {
  const page = mount(t, [connection()])
  await page.openRule()
  page.toggle('留言提及我').click()
  page.data.connections = [connection({ rules: [rule({ bots: true })] })]
  page.w.dispatchEvent(new page.w.Event('focus'))
  await waitFor(() => page.toggle('包含機器人的留言').getAttribute('aria-checked') === 'true')
  assert.equal(page.toggle('留言提及我').getAttribute('aria-checked'), 'false')
})

test('a setting that waits for repositories is shown on the list and the account', async (t) => {
  const page = mount(t, [connection({ rules: [], owners: [], available: [], pending: { projectId: 'one', enabled: true } })])
  assert.equal((await waitFor(() => page.all('[data-part=connection-row]')[0])).textContent, 'meiHarbor等待儲存庫')
  await page.open()
  assert.match(page.text(), /讀到儲存庫後會開始同步，專案：Harbor。/)
})


test('a service request shows the exact account, task and payload and submits only the decision', async t => {
  const page = mount(t, [connection()], { requests: [{
    id: 'request-1', project: 'Studio', task: 'Open issue', account: 'casey',
    request: { operation: 'issues.create', path: { owner: 'studio', repo: 'sample' }, body: { title: 'Investigate export' } },
  }], result: () => ({ state: 'completed' }) })
  await waitFor(() => page.button('執行一次'))
  for (const text of ['issues.create', 'casey', 'Studio / Open issue', 'sample', 'Investigate export']) assert.ok(page.text().includes(text))
  assert.deepEqual(page.calls, [])
  await page.press('執行一次')
  await waitFor(() => page.calls.length)
  assert.deepEqual(page.calls[0], ['review', { id: 'request-1', approve: true }])
})
