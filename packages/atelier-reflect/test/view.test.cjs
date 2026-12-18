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
