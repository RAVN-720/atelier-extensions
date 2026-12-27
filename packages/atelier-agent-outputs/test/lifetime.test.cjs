const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const processes = require('node:child_process')
const { setImmediate: flush } = require('node:timers/promises')
const { activate } = require('../index.cjs')

function fixture(t, domain, overrides = {}) {
  const children = []
  const fork = t.mock.method(processes, 'fork', () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), kill: t.mock.fn(() => true)
    })
    children.push(child)
    return child
  })
  t.mock.method(console, 'warn', () => {})
  const features = new Map()
  let dispose, reserved = 0, released = 0
  activate({
    features: { register: (id, feature) => features.set(id, feature) },
    onDispose: fn => { dispose = fn }
  })
  const service = features.get(domain).createService({
    dataPath: () => '/fixture', retentionDirectory: () => '/fixture',
    readRefs: () => () => ({}), writePrivateJson() {},
    reserveScript: () => { reserved++; return {} },
    withAdmission: async (_, work) => { try { return await work() } finally { released++ } },
    isUpdateAdmissionError: () => false, isUpdatePausedError: () => false, ...overrides
  })
  return { service, dispose, children, fork, admissions: () => [reserved, released] }
}

for (const domain of ['agent-outputs', 'codex-sessions']) {
  test(domain + ' stops queued callers and refuses new work after disposal', async t => {
    const { service, dispose, children, admissions } = fixture(t, domain)
    const active = service.run({ source: 'daily' })
    await flush()
    const waiting = service.run({ source: 'host', dryRun: true })
    assert.equal(children.length, 1)
    dispose()
    assert.deepEqual(children[0].kill.mock.calls.map(c => c.arguments), [['SIGTERM']])
    children[0].emit('close', null, 'SIGTERM')
    await flush()
    assert.equal(children.length, 1)
    assert.equal(await active, null)
    assert.equal(await waiting, null)
    const stale = service.run({ source: 'host' })
    await flush()
    assert.deepEqual(admissions(), [1, 1])
    assert.equal(await stale, null)
  })

  test(domain + ' shares repeated update stops and can restart after close', async t => {
    const { service, children, admissions } = fixture(t, domain)
    const running = service.run({ source: 'host' })
    await flush()
    const first = service.stopForUpdate(), second = service.stopForUpdate()
    const signals = children[0].kill.mock.calls.map(c => c.arguments)
    children[0].emit('close', null, 'SIGTERM')
    await Promise.all([first, second, running])
    assert.deepEqual(signals, [['SIGTERM']])
    assert.deepEqual(admissions(), [1, 1])
    const retry = service.run({ source: 'host', dryRun: true })
    await flush()
    assert.equal(children.length, 2)
    children[1].emit('close', null, 'SIGTERM')
    await retry
  })
}

test('disposal interrupts a pending admission retry and blocks queued work', async t => {
  let attempts = 0
  const { service, dispose, children } = fixture(t, 'agent-outputs', {
    reserveScript() { attempts++; throw new Error('busy') },
    isUpdateAdmissionError: () => true
  })
  const active = service.run({ source: 'host' })
  const queued = service.run({ source: 'host', dryRun: true })
  dispose()
  await flush()
  assert.equal(attempts, 1)
  assert.equal(children.length, 0)
  assert.deepEqual(await Promise.all([active, queued]), [null, null])
})

test('diagnostic setup failure stops the child and holds admission until close', async t => {
  const { service, children, admissions } = fixture(t, 'agent-outputs', {
    forwardDiagnostics() { throw new Error('fixture') }
  })
  const active = service.run({ source: 'host' })
  await flush()
  const child = children[0]
  assert.deepEqual(admissions(), [1, 0])
  assert.deepEqual(child.kill.mock.calls.map(c => c.arguments), [['SIGTERM']])
  child.emit('close', null, 'SIGTERM')
  assert.equal(await active, null)
  assert.deepEqual(admissions(), [1, 1])
  assert.equal(child.listenerCount('message'), 0)
  assert.equal(child.stdout.listenerCount('data'), 0)
})

test('a reentrant stop during reservation releases the handle without forking', async t => {
  let stopping
  const { service, children, admissions } = fixture(t, 'agent-outputs', {
    reserveScript() { stopping = service.stopForUpdate(); return {} }
  })
  const pending = service.run({ source: 'host' })
  await stopping
  assert.equal(children.length, 0)
  assert.equal(await pending, null)
  assert.equal(admissions()[1], 1)
})
