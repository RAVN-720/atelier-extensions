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

test('guardrail reads reuse one instance and isolate nested or failed host reads', t => {
  const Native = WebAssembly.Instance
  let instances = 0
  t.mock.method(WebAssembly, 'Instance', function (...args) {
    instances++
    return new Native(...args)
  })
  let api
  activate({ features: { register: (_, feature) => { api = feature } }, onDispose() {} })
  let nested, fail = false
  const controller = api.controller({
    listContextExperiments: () => [],
    verdict: {
      dayStart: Number, dayEnd: Number, ownerDateOf: String,
      shiftDate: (day, n) => String(Number(day) + n),
      ownerCounterDays(db, from, to) {
        const after = from === '151'
        if (after && fail) throw new Error('unavailable')
        if (after && nested) {
          nested = false
          assert.equal(read(7).before.numerator, 7)
        }
        return { user: [{ date: to, stageFailures: db, stageRecords: 100 }], owner: [] }
      }
    }
  })
  const read = db => controller.experimentInterim(db, {
    startedAt: 150, status: 'kept_watching', guardrails: ['stage_failures']
  }, 160).guardrails.guardrails[0]
  fail = true
  assert.throws(() => read(9), /unavailable/)
  fail = false
  for (let i = 0; i < 100; i++) assert.deepEqual(read(i).before, { numerator: i, denominator: 100, rate: i / 100 })
  assert.equal(instances, 1)
  nested = true
  assert.equal(read(4).before.numerator, 4)
  assert.equal(instances, 2)
  assert.equal(read(3).after.numerator, 3)
  assert.equal(instances, 2)
})
