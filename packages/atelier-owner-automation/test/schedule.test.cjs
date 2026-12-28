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

test('a pending wake keeps only the run identity and settles its original receipt once', async () => {
  let api, input, finish, receipt
  activate({ features: { register: (_, value) => { api = value } } })
  const db = { prepare: () => ({ get: () => ({ n: 0 }) }) }
  const settled = [], noop = () => {}
  const row = { id: 'a', name: 'Example', kind: 'loop', status: 'active', persona: 'large', loop: 'private' }
  const loop = {
    client: () => db, dataDir: () => __dirname, getOwnerRow: () => row,
    extensionOwnerDue: () => ({ detail: 'review', fingerprint: 'event' }),
    pendingWakeKey: id => id, readOwnerState: noop, writeOwnerState: (_, id, data) => { receipt = data },
    serializeOwnerWake: run => run(), settleOwnerWake: (_, id, at, runId) => { if (runId) settled.push([id, runId]) },
    OWNER_RUN_TITLES: { daily_review: 'review' }, hasRunningOwnerRun: () => false, AUTOMATIC_WAKE_KINDS: [],
    ownerDateOf: () => '2026-01-01', ownerQuotaUntil: noop, admitOwnerRun: () => ({ admitted: true }),
    ownerWakeFacts: () => [], seedAtelierOwner: noop, seedDispatchOwner: noop, upgradeDispatchMetrics: noop,
    seedProjectOwners: noop, sweepOwnerMaintenance: (now, hooks) => hooks.wake(row, now),
    startOwnerRun(options) {
      input = options
      options.onCreated({ id: 'run' })
      return { id: 'run', accepted: Promise.resolve(), finished: new Promise(resolve => { finish = resolve }) }
    }
  }
  const service = api.createService({ policy: new Proxy({}, { get: () => ({}) }), loop, atelier: {}, monitors: {} })
  await service.sweepOwners(1_800_000_000_000)
  assert.deepEqual(input.owner, { id: 'a', name: 'Example' })
  assert.deepEqual(receipt.commits, [{ reason: 'daily_review', extensionFingerprint: 'event' }])
  assert.equal(receipt.runId, 'run')
  assert.deepEqual(settled, [])
  finish()
  await new Promise(setImmediate)
  assert.deepEqual(settled, [['a', 'run']])
})

test('only exact built-in loops upgrade, even after the metric migrations have finished', () => {
  const previous = require('../src/previous-charters.json')
  let api
  activate({ features: { register: (_, value) => { api = value } } })
  const rule = 'Before changing a workflow, prompt, rule or owner, read `changeRecord.tree {}` for prior outcomes and lessons. Use `{id}` for sources.'
  const { DatabaseSync } = require('node:sqlite')
  for (const custom of [false, true]) {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`CREATE TABLE owners(id TEXT PRIMARY KEY, handle TEXT, loop TEXT, updated_at INTEGER);
        CREATE TABLE efficiency_meta(key TEXT PRIMARY KEY, value TEXT);
        INSERT INTO efficiency_meta VALUES ('dispatch_metrics_v2','1'),('dispatch_metrics_points_v2','1')`)
      db.transaction = fn => Object.assign(fn, { immediate: fn })
      const markers = new Map()
      const service = api.createService({
        policy: new Proxy({}, { get: () => ({}) }), atelier: {}, monitors: {},
        loop: {
          readOwnerState: (_, key) => markers.get(key),
          writeOwnerState: (_, key, value) => markers.set(key, value)
        }
      })
      const old = handle => previous[handle][0] + (custom ? ' ' : '')
      for (const handle of ['dispatch', 'prompts']) db.prepare('INSERT INTO owners VALUES (?,?,?,0)').run(handle, handle, old(handle))
      service.upgradeDispatchMetrics(db, 100)
      service.upgradeDispatchMetrics(db, 200)
      for (const { handle, loop, updated_at } of db.prepare('SELECT * FROM owners').all()) {
        const current = service[handle.toUpperCase() + '_LOOP']
        assert.ok(current.includes(rule))
        assert.equal(loop, custom ? old(handle) : current)
        assert.equal(updated_at, custom ? 0 : 100)
      }
      const context = handle => service.ownerLoopContext({ prepare: () => ({ get: () => ({
        id: 'one', name: 'Example', handle, scope: 'loop', loop: 'My own loop', persona: 'Brief'
      }) }) }, 'dialogue')
      assert.ok(context('coo').includes(rule))
      assert.ok(context('coo').includes('loop: My own loop'))
      assert.ok(!context('shop').includes(rule))
    } finally { db.close() }
  }
})
