'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, mkdir, writeFile, copyFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'asana-sync-host-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const file of ['index.cjs', 'extension.json']) await copyFile(join(__dirname, '..', file), join(dir, file))
  await writeFile(join(dir, 'client.mjs'), 'export const daemonClient = () => () => {}')
  await writeFile(join(dir, 'sync.mjs'), `
    export const calls = []
    let block
    let complete
    export const setResult = action => { complete = action }
    export const waitForCall = () => new Promise(resolve => { block = resolve })
    export async function runSync(options) {
      calls.push(options)
      if (block) { block(); block = null }
      return complete()
    }`)
  const stub = await import(pathToFileURL(join(dir, 'sync.mjs')))
  const stateDir = join(dir, 'extension-data', 'atelier-asana-sync')
  await mkdir(stateDir, { recursive: true })
  let handlers, start, tick
  const projectsRead = []
  const projectId = 'configured-project'
  require(join(dir, 'index.cjs')).register({
    paths: { dataDir: () => dir },
    projects: { loadProjectEnvironment(id) { projectsRead.push(id); return { ASANA_TOKEN: 'fake-token' } } },
    hooks: { handlers(group) { handlers = group }, start(fn) { start = fn } }
  })
  const interval = t.mock.method(global, 'setInterval', (fn, ms) => {
    assert.equal(ms, 300_000)
    tick = fn
    return { unref() {} }
  })
  start()
  start()
  assert.equal(interval.mock.callCount(), 1)
  const write = config => writeFile(join(stateDir, 'config.json'), JSON.stringify(config))
  const configure = enabled => write({ enabled, atelierProjectId: projectId, credentialName: 'ASANA_TOKEN' })
  return { stub, projectsRead, configure, write, tick, stateDir, status: handlers['asanaSync.status'], dryRun: handlers['asanaSync.dryRun'] }
}

async function waitUntilIdle(h) {
  for (let i = 0; i < 100; i++) {
    if (!(await h.status()).running) return
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail('host did not finish its tick')
}

test('missing and disabled configurations never access the vault on a scheduled tick', async t => {
  const h = await fixture(t)
  h.tick()
  await waitUntilIdle(h)
  assert.equal((await h.status()).configured, false)
  for (const value of [false, 'true']) {
    await h.configure(value)
    h.tick()
    await waitUntilIdle(h)
    assert.equal((await h.status()).enabled, false)
  }
  assert.deepEqual(h.projectsRead, [])
})

test('a dry run uses only local configuration, returns counts, and holds the scheduled writer out', async t => {
  const h = await fixture(t)
  await h.configure(false)
  let release
  h.stub.setResult(() => new Promise(resolve => { release = resolve }))
  assert.throws(() => h.dryRun({ enabled: true }), /no arguments/)
  const started = h.stub.waitForCall()
  const done = h.dryRun()
  await started
  const [options] = h.stub.calls
  assert.equal(options.dryRun, true)
  assert.equal(options.token, 'fake-token')
  assert.equal(options.stateDir, h.stateDir)
  assert.deepEqual(h.projectsRead, ['configured-project'])
  await h.configure(true)
  h.tick()
  await assert.rejects(h.dryRun(), /busy/)
  assert.equal(h.stub.calls.length, 1)
  release({ import: { fetched: 5, imported: -1, notes: 'do not expose' } })
  assert.deepEqual(await done, { import: { fetched: 5 } })
  assert.equal((await h.status()).lastScheduled, null)
})

test('enabled ticks record a sanitized error and recover on the next interval', async t => {
  const h = await fixture(t)
  await h.configure(true)
  h.stub.setResult(() => { throw Object.assign(new Error('private error text'), { status: 429 }) })
  h.tick()
  await waitUntilIdle(h)
  const failure = (await h.status()).lastScheduled
  assert.equal(failure.ok, false)
  assert.equal(failure.httpStatus, 429)
  assert.doesNotMatch(JSON.stringify(failure), /private error text/)
  h.stub.setResult(() => ({ import: { imported: 1 } }))
  h.tick()
  await waitUntilIdle(h)
  assert.equal(h.stub.calls[1].dryRun, false)
  assert.deepEqual((await h.status()).lastScheduled.import, { imported: 1 })
})

test('a daemon without import routing reports which capability is missing, and routing counts are kept', async t => {
  const h = await fixture(t)
  await h.configure(false)
  h.stub.setResult(() => { throw Object.assign(new Error('private error text'), { daemonCapability: 'trackerAutoRoute' }) })
  await assert.rejects(h.dryRun(), error => error.message === 'Asana dry run failed (daemon update required: trackerAutoRoute)')
  await h.configure(true)
  h.tick()
  await waitUntilIdle(h)
  assert.equal((await h.status()).lastScheduled.failure, 'daemon update required: trackerAutoRoute')
  h.stub.setResult(() => { throw Object.assign(new Error('private error text'), { daemonCapability: 'private value' }) })
  h.tick()
  await waitUntilIdle(h)
  assert.equal((await h.status()).lastScheduled.failure, 'sync')
  h.stub.setResult(() => ({ import: { imported: 3, routed: 1, unrouted: 1, routingFailed: 1 } }))
  h.tick()
  await waitUntilIdle(h)
  assert.deepEqual((await h.status()).lastScheduled.import, { imported: 3, routed: 1, unrouted: 1, routingFailed: 1 })
  assert.equal((await h.status()).lastScheduled.ok, true)
})
