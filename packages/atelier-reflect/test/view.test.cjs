const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { JSDOM } = require('jsdom')
const tick = () => new Promise(resolve => setImmediate(resolve))
test('task panel keeps confirmed content through refreshes, submits checked rows, and opens the resulting chat', async t => {
  const dom = new JSDOM('<main id="root"></main>', { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const { document } = dom.window
  const one = selector => document.querySelector(selector)
  let receive, answer, event
  const row = { id: 'i', what: '<b>lesson</b>', rule: 'Review', reason: 'Reason', layer: 'step_goal', sentAt: null, selected: false }
  const view = { taskId: 'task', state: 'ready', items: [row], revision: 'one' }
  answer = view
  const calls = []
  dom.window.atelierView = {
    onState(fn) { receive = fn },
    emit(...args) { event = args },
    async call(path, input, key) {
      calls.push(JSON.parse(JSON.stringify([path, input, key])))
      if (path === 'reflect.get') return answer
      if (path === 'reflect.update') return { ...view, revision: 'two', items: [{ ...row, selected: input.selected }] }
      return { ...view, state: 'applied', revision: 'three', conversationId: 'chat', items: [{ ...row, sentAt: 123 }] }
    }
  }
  dom.window.eval(readFileSync(require.resolve('../panel.js'), 'utf8'))
  const state = revision => receive({ active: true, params: { taskId: 'task' }, revision })
  state(1)
  await tick()
  const box = one('input')
  assert.equal(one('strong').textContent, row.what)
  assert.equal(one('b'), null)
  answer = new Promise(() => {})
  state(2)
  assert.equal(one('input'), box)
  answer = Promise.reject(new Error())
  state(3)
  await tick()
  assert.equal(one('input'), box)
  box.click()
  await tick()
  assert.equal(one('input').checked, true)
  one('button').click()
  await tick()
  assert.deepEqual(event, ['openChat','chat'])
  const [path, data, key] = calls.at(-1)
  assert.equal(path, 'reflect.apply')
  assert.equal(data.requestId, key)
  assert.deepEqual(data.items, [{ itemId: 'i', layer: 'step_goal' }])
  receive({ active: true, params: { taskId: 'other' } })
  assert.equal(one('strong'), null)
})

test('the panel refreshes a slow manual review after the receipt and follows host notifications or polling', async t => {
  const dom = new JSDOM('<main id="root"></main>', { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const { document } = dom.window
  const timers = new Map()
  dom.window.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn }
  dom.window.clearTimeout = fn => timers.delete(fn)
  const view = { taskId: 'task', state: 'pending', items: [], revision: 'new' }
  let receive, finish, reads = 0, answer = view
  dom.window.atelierView = {
    onState(fn) { receive = fn },
    async call(path) {
      if (path === 'reflect.generate') return new Promise(resolve => { finish = resolve })
      assert.equal(path, 'reflect.get')
      reads++
      return answer
    }
  }
  dom.window.eval(readFileSync(require.resolve('../panel.js'), 'utf8'))
  const state = (revision, active = true) => receive({ active, params: { taskId: 'task' }, revision })
  state(1)
  await tick()
  document.querySelector('button').click()
  const running = { ...view, state: 'running', revision: 'running' }
  answer = running
  state(2)
  await tick()
  assert.equal(reads, 2)
  assert.match(document.body.textContent, /正在整理/)
  finish(running)
  await tick()
  assert.equal(reads, 3)
  assert.match(document.body.textContent, /正在整理/)
  assert.deepEqual([...timers.values()], [3000])
  state(3, false)
  assert.equal(timers.size, 0)
  state(3)
  await tick()
  assert.equal(reads, 4)
  const [poll] = timers.keys()
  answer = { ...view, state: 'deferred', revision: 'setup', error: '請前往設定 → 帳號' }
  poll()
  await tick()
  assert.match(document.body.textContent, /設定 → 帳號/)
  assert.equal(document.querySelector('button').textContent, '重新產生')
  assert.equal(timers.size, 0)
  answer = running
  state(4)
  await tick()
  assert.match(document.body.textContent, /正在整理/)
  answer = { ...view, state: 'empty', revision: 'done' }
  state(5)
  await tick()
  assert.equal(timers.size, 0)
  assert.equal(document.body.textContent, '')
})

test('restores local rows before a slow live read and retains unchanged controls', async t => {
  const dom = new JSDOM('<main id="root"></main>', { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const row = { id: 'a', what: 'Review', rule: 'Check', reason: 'Example', layer: 'step_goal', sentAt: null, selected: false }
  const cached = { taskId: 'task', state: 'ready', items: [row], revision: 'cached' }
  let receive, finish, saved
  dom.window.atelierView = {
    onState(fn) { receive = fn },
    async readConfirmed(key) { assert.deepEqual([...key], ['reflect.get', 'task']); return cached },
    async saveConfirmed(key, value) { saved = value },
    call() { return new Promise(resolve => { finish = resolve }) }
  }
  dom.window.eval(readFileSync(require.resolve('../panel.js'), 'utf8'))
  receive({ active: true, params: { taskId: 'task' }, revision: 1 })
  await tick()
  const { document } = dom.window
  const first = document.querySelector('input')
  assert.ok(first)
  finish({ ...cached, revision: 'live', items: [row, { ...row, id: 'b' }] })
  await tick()
  assert.equal(saved.revision, 'live')
  assert.equal(document.querySelector('input'), first)
  assert.equal(document.querySelectorAll('[data-append-key]').length, 2)
})
