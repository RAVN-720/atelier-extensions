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

test('Rust request plan reuses two statements per metric and binds owner IDs', () => {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(':memory:')
  const ownerId = "sample'owner"
  try {
    db.exec(`CREATE TABLE model_requests(id, runtime, kind, at, depth, stage_record_id, chat_turn_id, input_tokens, owner_id)`)
    const insert = db.prepare('INSERT INTO model_requests VALUES(?, ?, ?, ?, 0, ?, ?, ?, ?)')
    let seq = 0
    for (const kind of ['stage', 'user_chat', 'task_chat', 'schedule', 'owner']) {
      for (const [at, tokens] of [[100, 9], [1001, 3]]) {
        insert.run(++seq, 'test', kind, at, seq, seq, tokens, ownerId)
        insert.run(++seq, 'test', kind, at, seq, seq, 99, 'other')
      }
    }
    let api, prepares = 0
    activate({ features: { register: (_, feature) => { api = feature } }, onDispose() {} })
    const controller = api.controller({
      verdict: {}, overlaps: () => true,
      listContextExperiments: () => [{ id: 'prior', startedAt: 900 }]
    })
    const measured = { prepare(sql) {
      prepares++
      assert.ok(!sql.includes(ownerId))
      return db.prepare(sql)
    } }
    const { primary } = controller.experimentInterim(measured, {
      id: 'current', startedAt: 1000, status: 'running', scope: 'all',
      primaryMetric: 'first_request_input', filter: { ownerId }, minRelativeChange: 0.05
    }, 2000)
    assert.equal(prepares, 4)
    for (const result of [primary.primary, primary.secondary]) {
      assert.equal(result.strata.length, 5)
      for (const group of result.strata) {
        assert.equal(group.contaminated, true)
        assert.equal(group.before.mean, 9)
        assert.equal(group.after.mean, 3)
      }
    }
  } finally { db.close() }
})
