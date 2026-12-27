const test = require('node:test')
const assert = require('node:assert/strict')
const { activate } = require('../index.cjs')

test('a stale owner stop cannot reopen an active scheduler', t => {
  const timers = new Set()
  t.mock.method(globalThis, 'setTimeout', () => {
    const timer = { unref() {} }
    timers.add(timer)
    return timer
  })
  t.mock.method(globalThis, 'clearTimeout', timer => timers.delete(timer))
  let api
  activate({ features: { register: (_, value) => { api = value } } })
  const service = api.createService({
    policy: new Proxy({}, { get: () => ({}) }), loop: {}, monitors: {},
    atelier: { OWNER_TIMING: { firstSweepMs: 500, sweepMs: 1000 } }
  })
  const first = service.startAtelierOwner()
  first()
  const next = service.startAtelierOwner()
  first()
  const duplicate = service.startAtelierOwner()
  assert.equal(timers.size, 1)
  duplicate()
  assert.equal(timers.size, 1)
  next()
  assert.equal(timers.size, 0)
})
