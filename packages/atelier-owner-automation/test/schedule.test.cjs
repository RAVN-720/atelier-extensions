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
