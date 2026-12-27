const test = require('node:test')
const assert = require('node:assert/strict')
const { activate } = require('../index.cjs')

test('duplicate starts, stale stops and disposal keep one timer per live controller', t => {
  const timers = new Set()
  t.mock.method(globalThis, 'setTimeout', () => {
    const timer = { unref() {} }
    timers.add(timer)
    return timer
  })
  t.mock.method(globalThis, 'clearTimeout', timer => timers.delete(timer))
  let api, dispose
  activate({
    features: { register: (_, value) => { api = value } },
    onDispose: callback => { dispose = callback }
  })
  const host = { verdict: {} }
  const start = () => api.controller(host).startContextExperiments(() => assert.fail('unexpected sweep'))
  const first = start(), duplicate = start()
  for (let i = 0; i < 1000; i++) assert.equal(start(), duplicate)
  duplicate()
  assert.equal(timers.size, 1)
  first()
  assert.equal(timers.size, 0)
  const second = start()
  first()
  start()
  assert.equal(timers.size, 1)
  dispose()
  second()
  start()
  assert.equal(timers.size, 0)
})
