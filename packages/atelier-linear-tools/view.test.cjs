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

async function mount(t, params, answers) {
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  const calls = []
  w.atelierView = {
    async requestHost(kind) {
      assert.equal(kind, 'pick-credential')
      return { id: 'north', name: 'NORTH', scope: 'global' }
    },
    onState(cb) {
      cb({ active: true, revision: 1, params })
      return () => {}
    },
    async call(path, input) {
      const method = path.replace('atelier-linear-tools.', '')
      calls.push([method, input])
      return structuredClone(answers[method]?.(input) ?? { ok: true })
    },
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(view)
  const button = (text) => [...w.document.querySelectorAll('button')].find((b) => b.textContent === text)
  const change = (node, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, value)
    node.dispatchEvent(new w.Event(node.nodeName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  }
  return { w, calls, button, change }
}

const connection = {
  id: 'l1',
  credential: { id: 'north', name: 'NORTH', scope: 'global' },
  who: { name: 'Mira', orgName: 'Northwind' },
  projectId: '',
  teamKey: '',
  assignee: '',
}
const projects = [{ id: 'store', name: 'Store' }]

test('settings: pick a vault item, choose project and team, and removal asks twice and says it cannot be undone', async (t) => {
  let connections = [connection]
  const { w, calls, button, change } = await mount(t, {}, { list: () => ({ projects, connections }) })
  const row = await waitFor(() => w.document.querySelector('[data-part=connection-row]'))
  assert.equal(row.textContent, 'Mira · Northwind需要設定')
  row.click()
  await waitFor(() => button('新增工單規則'))
  button('新增工單規則').click()
  await waitFor(() => button('手動輸入'))
  button('手動輸入').click()
  await waitFor(() => button('從清單選擇'))
  const page = w.document.querySelector('[data-part=connection-detail]').textContent
  assert.match(page, /Mira · Northwind/)
  assert.deepEqual([...w.document.querySelectorAll('[data-part=section-heading] h2')].map((h) => h.textContent), ['帳號設定', '工單規則'])
  assert.doesNotMatch(page, /Slack/)
  change(w.document.querySelector('select'), 'store')
  change(w.document.querySelector('input[placeholder=ENG]'), 'eng')
  button('儲存').click()
  await waitFor(() => calls.some(([m]) => m === 'configure'))
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(([m]) => m === 'configure')[1])), {
    id: 'l1',
    projectId: 'store',
    teamKey: 'ENG',
    ruleId: null,
    linearProjectId: '',
    enabled: true,
    assignee: '',
  })

  assert.match(w.document.querySelector('[data-part=connection-remove]').textContent, /無法復原/)
  button('移除連線').click()
  await waitFor(() => button('確認移除'))
  assert.match(w.document.querySelector('[data-part=connection-remove] [role=status]').textContent, /無法復原/)
  assert.equal(calls.some(([m]) => m === 'disconnect'), false)
  connections = []
  button('確認移除').click()
  await waitFor(() => calls.some(([m]) => m === 'disconnect'))
  await waitFor(() => w.document.querySelector('[data-part=connection-list]'))

  connections = [{ ...connection, id: 'l2', projectId: 'store', teamKey: 'ENG' }]
  button('選擇 Linear API 金鑰').click()
  await waitFor(() => calls.some(([m, input]) => m === 'connect' && input.credential === 'north' && !input.id))
  await waitFor(() => w.document.querySelector('[data-part=connection-detail]'))
  assert.match(w.document.querySelector('[data-part=connection-state]').textContent, /已連線/)
})

test('task: create, link with a found issue, or skip; a linked task shows its issue', async (t) => {
  let state = { taskId: 'task-1', teamKey: 'ENG', open: true, state: 'none', issue: null, error: null, retry: null, busy: false }
  const { w, calls, button } = await mount(
    t,
    { taskId: 'task-1' },
    {
      task: () => state,
      search: () => ({ issues: [{ ticket: 'ENG-7', title: 'Export fails on large files', url: 'https://linear.app/x' }] }),
    },
  )
  await waitFor(() => button('建立 Linear 工單'))
  button('建立 Linear 工單').click()
  await waitFor(() => calls.some(([m, i]) => m === 'decide' && i.action === 'create'))
  await new Promise((r) => setTimeout(r, 20))

  button('連結既有工單').click()
  await waitFor(() => button('找相似工單'))
  button('找相似工單').click()
  const candidate = await waitFor(() => w.document.querySelector('[data-part=candidate]'))
  candidate.click()
  await waitFor(() => w.document.querySelector('input[aria-label=工單編號]').value === 'ENG-7')
  state = { ...state, state: 'linked', issue: { ticket: 'ENG-7', url: 'https://linear.app/x' } }
  button('連結').click()
  await waitFor(() => calls.some(([m, i]) => m === 'decide' && i.action === 'link' && i.ticket === 'ENG-7'))
  await waitFor(() => /Linear 工單 ENG-7/.test(w.document.body.textContent))
  assert.equal(button('略過'), undefined)
})

test('a task outside the connected projects shows nothing', async (t) => {
  const { w, calls } = await mount(t, { taskId: 'task-9' }, { task: () => null })
  await waitFor(() => calls.length)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(w.document.getElementById('root').textContent, '')
})

test('settings: team and project choices follow the selected account and editing one rule preserves siblings', async t => {
  const first = { id: 'r1', teamKey: 'ENG', projectId: 'store', enabled: true }
  const second = { id: 'r2', teamKey: 'OPS', projectId: 'store', enabled: false }
  const account = { ...connection, id: 'l2', who: { name: 'Ola' }, rules: [first, second] }
  const { w, calls, button, change } = await mount(t, {}, {
    list: () => ({ projects, connections: [connection, account] }),
    sources: ({ teamKey }) => ({
      options: teamKey ? [{ id: 'p1', name: 'Reports' }] : [{ id: 'ENG', name: 'Engineering' }, { id: 'OPS', name: 'Operations' }],
    }),
    configure: input => {
      if (input.remove) account.rules = account.rules.filter(r => r.id !== input.ruleId)
      else Object.assign(second, input, { id: input.ruleId, linearProjectName: 'Reports' })
    },
  })
  const row = await waitFor(() => w.document.querySelector('[data-id=l2]'))
  assert.match(row.textContent, /2 條工單規則/)
  row.click()
  const open = () => w.document.querySelector('[data-id=r2]')
  const rule = await waitFor(open)
  assert.match(rule.textContent, /已暫停/)
  rule.click()
  await waitFor(() => w.document.querySelector('option[value=p1]'))
  assert.deepEqual(calls.filter(([m]) => m === 'sources').map(([, i]) => i.id), ['l2', 'l2'])
  change(w.document.querySelectorAll('select')[2], 'p1')
  w.document.querySelector('[role=switch]').click()
  await waitFor(() => w.document.querySelector('[role=switch][aria-checked=true]'))
  button('儲存').click()
  const saved = await waitFor(() => open()?.textContent.includes('Reports') && open())
  assert.match(saved.textContent, /已啟用/)
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(([m]) => m === 'configure')[1])), {
    id: 'l2', ruleId: 'r2', projectId: 'store', teamKey: 'OPS', linearProjectId: 'p1', assignee: '', enabled: true,
  })
  saved.click()
  const remove = await waitFor(() => button('移除規則'))
  remove.click()
  const confirm = await waitFor(() => button('確認移除'))
  assert.match(w.document.querySelector('[role=status]').textContent, /無法復原/)
  assert.equal(account.rules.length, 2)
  confirm.click()
  await waitFor(() => w.document.querySelector('[data-id=r1]'))
  assert.deepEqual(account.rules, [first])
  assert.equal(open(), null)
})

test('task: select a source before searching or writing and discard links from the previous team', async t => {
  const taskId = 'task-5'
  const { w, calls, button, change } = await mount(t, { taskId }, {
    task: () => ({ taskId, open: true, state: 'none', sources: [
      { id: 'one', label: 'Mira · ENG', teamKey: 'ENG' },
      { id: 'two', label: 'Ola · OPS', teamKey: 'OPS' },
    ] }),
    search: () => ({ issues: [{ ticket: 'ENG-5', title: 'Report' }] }),
  })
  const choose = await waitFor(() => w.document.querySelector('select'))
  assert.equal(button('建立 Linear 工單').disabled, true)
  change(choose, 'one')
  await waitFor(() => !button('連結既有工單').disabled)
  button('連結既有工單').click()
  const search = await waitFor(() => button('找相似工單'))
  search.click()
  await waitFor(() => w.document.querySelector('[data-part=candidate]'))
  assert.equal(calls.find(([method]) => method === 'search')[1].sourceId, 'one')
  change(choose, 'two')
  await waitFor(() => !w.document.querySelector('[data-part=candidate]'))
  button('建立 Linear 工單').click()
  const created = await waitFor(() => calls.find(([method]) => method === 'decide'))
  assert.equal(created[1].sourceId, 'two')
})
