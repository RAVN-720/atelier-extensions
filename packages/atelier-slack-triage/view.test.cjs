'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { JSDOM } = require('jsdom')
const view = readFileSync(__dirname + '/dist/view.js', 'utf8')

async function waitFor(read) {
  for (let i = 0; i < 120; i++) {
    const value = read()
    if (value) return value
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail('Expected view did not appear')
}

const grant = (id, name) => ({ id, name, scope: 'global', projectName: null, available: true })
const account = { teamId: 'T12345678', userId: 'U111111', url: 'https://example.slack.com/' }
const projects = [
  { id: 'p', name: 'Store', workflows: [{ id: 'flow', name: 'Review' }] },
  { id: 'q', name: 'Studio', workflows: [] },
]
function connection() {
  return {
    id: 'one',
    blocked: false,
    credentials: { user: grant('g1', 'NORTH_TOKEN'), app: null, dm: null },
    pinnedProjectId: 'p',
    projects,
    connection: account,
    dmConnection: account,
    routes: [
      { channel: '*', projectId: 'p', workflowId: '', days: 30, enabled: true, groups: true },
      { channel: 'C12345678', projectId: 'p', workflowId: 'flow', days: 30, enabled: true },
      { channel: 'C99999999', projectId: 'q', workflowId: '', days: 30, enabled: false, held: true },
    ],
    sync: { connected: true, lastSync: 1000, error: null, gap: false, retryAt: null },
  }
}

async function mount(t) {
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  const $ = (sel) => w.document.querySelector(sel)
  const button = (text, root = w.document) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)
  const field = (label, root = w.document) =>
    [...root.querySelectorAll('label, .atelier-field-label')].filter((l) => l.textContent.startsWith(label)).map((l) => (l.closest('[data-part=select]') ?? l).querySelector('input,select')).find(Boolean)
  const change = (node, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, value)
    node.dispatchEvent(new w.Event(node.nodeName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  }
  const data = { connections: [connection()] }
  const calls = [],
    picks = []
  const server = { read: () => structuredClone(data) }
  const listeners = new Set()
  const state = value => listeners.forEach(listener => listener(value))
  w.atelierView = {
    async requestHost(kind, { title }) {
      assert.equal(kind, 'pick-credential')
      picks.push(title)
      return server.pick?.() ?? null
    },
    onState(cb) {
      listeners.add(cb)
      cb({ active: true, revision: 1, params: {} })
      return () => listeners.delete(cb)
    },
    async call(path, args) {
      const method = path.replace('atelier-slack-triage.', '')
      calls.push([method, structuredClone(args)])
      return method === 'list' ? server.read() : method === 'channels' ? server.channels(args) : { ok: true }
    },
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(view)
  await waitFor(() => $('[data-part=connection-row]'))
  const openRow = async (name = 'example.slack.com') => {
    const row = [...w.document.querySelectorAll('[data-part=connection-row]')].find((r) => r.textContent.startsWith(name))
    row.click()
    return waitFor(() => $('[data-part=connection-detail]'))
  }
  const reactivate = () => {
    state({ active: false, revision: 2, params: {} })
    state({ active: true, revision: 3, params: {} })
  }
  return { w, $, button, field, change, data, calls, picks, server, reactivate, openRow, state }
}

test('the list shows each workspace with its state and project; its page holds tokens, mentions, private messages and channels', async (t) => {
  const { w, $, button, calls, picks, server, openRow } = await mount(t)
  const list = $('[data-part=connection-list]')
  assert.equal(list.querySelector('h1').textContent, 'Slack')
  assert.match(list.querySelector('[data-part=connection-row]').textContent, /^example\.slack\.com · U1111113 個來源 · 2 個專案 · 上次同步 .+即時接收$/)
  assert.equal($('[data-part=credential]'), null)
  await openRow()
  const page = $('[data-part=connection-detail]').textContent
  assert.equal($('[data-part=connection-detail] h1').textContent, 'example.slack.com · U111111')
  assert.equal(w.document.activeElement, $('[data-part=connection-back]'))
  assert.match(page, /NORTH_TOKEN · 全域/)
  assert.match(page, /沿用 Slack 使用者權杖/)
  assert.doesNotMatch(page, /Linear|回報|待判斷|分類規則/)
  assert.equal($('input[type=password]'), null)
  assert.deepEqual([...w.document.querySelectorAll('[data-part=section-heading] h2')].map((h) => h.textContent), ['帳號設定', '標註我', '私訊', '頻道'])
  const tokens = [...$('[data-part=connection-detail]').querySelectorAll('[data-part=credential]')]
  const events = tokens.find((row) => row.textContent.startsWith('即時接收權杖'))
  button('選擇', events).click()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(calls.some(([m]) => m === 'connect'), false)
  server.pick = () => grant('g2', 'EVENTS')
  button('選擇', events).click()
  await waitFor(() => calls.some(([m]) => m === 'connect'))
  assert.deepEqual(calls.find(([m]) => m === 'connect')[1], { slot: 'one', field: 'app', credential: 'g2' })
  assert.deepEqual(picks, Array(2).fill('選擇即時接收權杖（Socket Mode）'))
})

test('a held channel waits for 重新啟用; a new channel and a moved project are saved as routes', async (t) => {
  const { $, button, field, change, calls, openRow } = await mount(t)
  await openRow()
  const section = $('[data-kind=channel]')
  const channels = [...section.querySelectorAll('[data-part=connection-row]')]
  assert.deepEqual(channels.map((row) => row.textContent), ['# C12345678Store接收中', '# C99999999Studio待重新啟用'])
  channels[1].click()
  ;(await waitFor(() => button('重新啟用', section))).click()
  await waitFor(() => calls.some(([m]) => m === 'route'))
  assert.deepEqual(calls.find(([m]) => m === 'route')[1], {
    slot: 'one',
    channel: 'C99999999',
    projectId: 'q',
    enabled: true,
    workflowId: '',
  })
  await new Promise((r) => setTimeout(r, 20))

  button('所有頻道').click()
  ;(await waitFor(() => button('新增頻道'))).click()
  const added = await waitFor(() => field('Slack 頻道 ID') && section)
  change(field('Slack 頻道 ID', added), 'c87654321')
  change(field('專案', added), 'p')
  change(field('新任務的工作流程', added), 'flow')
  button('啟用', added).click()
  await waitFor(() => calls.filter(([m]) => m === 'route').length === 2)
  assert.deepEqual(calls.filter(([m]) => m === 'route')[1][1], {
    slot: 'one',
    channel: 'C87654321',
    create: true,
    projectId: 'p',
    enabled: true,
    workflowId: 'flow',
  })
  await new Promise((r) => setTimeout(r, 20))

  const mentions = $('[data-kind=mention]')
  change(field('專案', mentions), 'q')
  assert.doesNotMatch(mentions.textContent, /標註和私訊會一起改到這個專案/)
  assert.match(mentions.textContent, /進行中的工作留在原專案/)
  button('儲存', mentions).click()
  await waitFor(() => calls.filter(([m]) => m === 'route').length === 3)
  assert.deepEqual(calls.filter(([m]) => m === 'route')[2][1], {
    slot: 'one',
    channel: '*',
    independent: true,
    projectId: 'q',
    enabled: true,
    workflowId: '',
    days: 30,
    groups: true,
  })
})

test('refreshes keep the page and edits; removing a connection says it cannot be undone, needs a second press and returns to the list', async (t) => {
  const { $, button, field, change, calls, server, reactivate, openRow } = await mount(t)
  await openRow()
  const dm = $('[data-kind=dm]')
  change(field('專案', dm), 'q')
  let resolve
  server.read = () => new Promise((r) => (resolve = r))
  reactivate()
  await waitFor(() => resolve)
  assert.equal($('[data-part=loading-skeleton]'), null)
  resolve(structuredClone({ connections: [connection()] }))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(field('專案', $('[data-kind=dm]')).value, 'q')

  button('移除連線').click()
  await waitFor(() => /無法復原/.test($('[data-part=connection-remove]').textContent))
  assert.equal(calls.some(([m]) => m === 'disconnect'), false)
  server.read = () => ({ connections: [] })
  button('確認移除').click()
  await waitFor(() => calls.some(([m]) => m === 'disconnect'))
  assert.deepEqual(calls.find(([m]) => m === 'disconnect')[1], { slot: 'one' })
  await waitFor(() => $('[data-part=connection-list]'))
  assert.equal($('[data-part=connection-row]'), null)
  assert.ok(button('選擇 Slack 使用者權杖'))
})

test('a stopped workspace shows its error on the row; Escape goes back; a new connection opens its page', async (t) => {
  const { w, $, button, server, openRow } = await mount(t)
  const stopped = { ...connection(), id: 'two', blocked: true, conflict: true, routes: [], projects: [], credentials: {} }
  stopped.connection = { teamId: 'T87654321', userId: 'U2', url: 'https://south.slack.com/' }
  stopped.sync = { error: '工作區或專案綁定衝突，已停止同步。請核對原設定。' }
  server.read = () => ({ connections: [connection(), stopped] })
  server.pick = () => grant('g3', 'SOUTH')
  button('選擇 Slack 使用者權杖').click()
  await waitFor(() => $('[data-part=connection-detail]'))
  assert.equal($('[data-part=connection-detail] h1').textContent, 'south.slack.com · U2')
  assert.match($('[role=alert]').textContent, /綁定衝突/)
  assert.equal($('[data-part=credential]'), null)
  await waitFor(() => w.document.activeElement === $('[data-part=connection-back]'))
  w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => $('[data-part=connection-list]'))
  const rows = [...w.document.querySelectorAll('[data-part=connection-row]')]
  assert.equal(rows.length, 2)
  assert.match(rows[1].textContent, /綁定衝突/)
  assert.equal(rows[1].querySelector('[data-part=connection-state]').dataset.tone, 'error')
  assert.equal(w.document.activeElement, rows[1])
  await openRow()
  assert.equal($('[data-part=connection-detail] h1').textContent, 'example.slack.com · U111111')
})

test('browsing a private source is scoped to this account and prevents duplicate rules', async t => {
  const { button, field, change, calls, server, openRow } = await mount(t)
  server.channels = () => ({ options: [{ id: 'C12345678', name: 'used' }, { id: 'C0000007', name: 'design' }] })
  await openRow()
  button('新增頻道').click()
  ;(await waitFor(() => button('私人頻道'))).click()
  const select = await waitFor(() => field('選擇頻道'))
  assert.deepEqual(calls.find(([m]) => m === 'channels')[1], { slot: 'one', privateChannels: true, cursor: '' })
  change(select, 'C0000007')
  await waitFor(() => field('Slack 頻道 ID').value === 'C0000007')
  change(field('Slack 頻道 ID'), 'C12345678')
  await waitFor(() => button('啟用', select.closest('[data-kind=channel]')).disabled)
  assert.equal(calls.filter(([m]) => m === 'route').length, 0)
})

test('a reconnect deep link selects only its own account and Back survives the next refresh', async t => {
  const { $, data, state } = await mount(t)
  data.connections.push({ ...connection(), id: 'two', connection: { ...account, url: 'https://studio.slack.com/' } })
  const show = revision => state({ active: true, revision, params: { connectionId: 'two' } })
  show(2)
  await waitFor(() => $('[data-part=connection-detail] h1')?.textContent.includes('studio.slack.com'))
  $('[data-part=connection-back]').click()
  await waitFor(() => $('[data-part=connection-row]'))
  show(3)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.ok($('[data-part=connection-list]'))
})
