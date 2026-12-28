'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, writeFile, copyFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const manifest = require('../extension.json')

/** The real entry point against a stub engine that records what the host asks of it. */
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'asana-sync-host-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const file of ['index.cjs', 'extension.json', 'requests.cjs', 'reconnect.cjs', 'source-skips.cjs', 'operations.cjs', 'rules.mjs']) await copyFile(join(__dirname, '..', file), join(dir, file))
  await writeFile(join(dir, 'client.mjs'), 'export const daemonClient = () => () => {}')
  await writeFile(join(dir, 'engine.mjs'), `
    export const calls = []
    export const options = []
    export const behavior = { state: null, fail: null }
    export function createEngine(input) {
      options.push(input)
      const act = name => async arg => {
        calls.push([name, arg])
        if (behavior.fail) throw behavior.fail
        return { from: name }
      }
      return {
        store: { read: async () => behavior.state },
        isRunning: () => false,
        view: act('view'), saveApp: act('saveApp'), startConnect: act('startConnect'), finishConnect: act('finishConnect'), connectItem: act('connectItem'),
        disconnect: act('disconnect'), options: act('options'), preview: act('preview'), saveRules: act('saveRules'),
        run: act('run'), writebackOnly: act('writebackOnly')
      }
    }`)
  const stub = await import(pathToFileURL(join(dir, 'engine.mjs')))
  const { UserError } = await import(pathToFileURL(join(dir, 'rules.mjs')))
  class ValidationError extends Error {}
  const host = {
    caller: { view: true, fromOwnView() { return this.view } },
    paths: { dataDir: () => dir },
    errors: { ValidationError },
    secrets: { read() {}, write() {}, remove() {} },
    credentials: { describe() {}, read() {}, release() {} },
    projects: { loadProjectEnvironment: id => ({ ASANA_TOKEN: `token-of-${id}` }) },
    events: { listeners: [], onEvent(listener) { this.listeners.push(listener) } },
    hooks: { handlers(group) { host.handlers = group }, start(fn) { host.start = fn } }
  }
  require(join(dir, 'index.cjs')).register(host)
  return { host, stub, UserError, ValidationError, call: (name, input) => host.handlers[name](input) }
}

test('the settings procedures answer only the extension\'s own settings page', async t => {
  const h = await fixture(t)
  const [view] = manifest.contributes.views
  assert.deepEqual(Object.keys(h.host.handlers).filter(name => name !== 'asanaSync.status' && !name.includes('.agent.')).sort(), [...view.procedures, `${manifest.id}.requests`, `${manifest.id}.review`, `${manifest.id}.skipRules`].sort())
  h.host.caller.view = false
  for (const name of view.procedures) await assert.rejects(h.call(name, {}), /從 Asana 的設定頁操作/)
  await assert.rejects(h.call(`${manifest.id}.skipRules`, { op: 'list' }), h.ValidationError)
  assert.deepEqual(h.stub.calls, [])
  h.host.caller.view = true
  assert.deepEqual(await h.call(`${manifest.id}.saveRules`, { rules: [] }), { from: 'saveRules' })
  assert.deepEqual(await h.call(`${manifest.id}.runNow`), { from: 'view' })
  assert.deepEqual(h.stub.calls.map(([name]) => name), ['saveRules', 'run', 'view'])
  assert.equal(h.stub.calls[1][1], 'manual')
})

test('the page sees plain refusals; Asana or Atelier error text never reaches it', async t => {
  const h = await fixture(t)
  const cases = [
    [new h.UserError('第 1 條規則請選工作區。'), '第 1 條規則請選工作區。'],
    [Object.assign(new Error('Asana GET returned HTTP 429: secret project name'), { status: 429 }), 'Asana 同步沒有完成（HTTP 429），請稍後再試。'],
    [Object.assign(new Error('token for alex@example.org expired'), { account: true }), '這個 Asana 帳號需要重新連結。'],
    [new Error('Course Ops / secret task'), 'Asana 同步沒有完成，請稍後再試。']
  ]
  for (const [error, message] of cases) {
    h.stub.behavior.fail = error
    const refused = await h.call(`${manifest.id}.options`, {}).catch(error => error)
    assert.ok(refused instanceof h.ValidationError)
    assert.equal(refused.message, message)
  }
})

test('the status procedure takes no arguments and reports counts, not rule content', async t => {
  const h = await fixture(t)
  await assert.rejects(h.call('asanaSync.status', { verbose: true }), /no arguments/)
  assert.deepEqual(await h.call('asanaSync.status'), { configured: false, enabled: false, intervalMs: 900_000, running: false, lastScheduled: null })
  h.stub.behavior.state = { rules: [{ name: 'Course Ops', enabled: false }], lastRun: { ok: true } }
  const status = await h.call('asanaSync.status', {})
  assert.deepEqual([status.configured, status.enabled, status.lastScheduled], [true, false, { ok: true }])
  assert.doesNotMatch(JSON.stringify(status), /Course Ops/)
})

test('the schedule starts once, and finished tasks trigger one writeback within seconds', async t => {
  const h = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000_000 })
  // The last round before this restart ended five minutes ago.
  h.stub.behavior.state = { rules: [], lastRun: { at: new Date(9_700_000).toISOString() } }
  h.host.start()
  h.host.start()
  assert.equal(h.host.events.listeners.length, 1)
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }
  await settle()
  t.mock.timers.tick(599_000)
  await settle()
  assert.deepEqual(h.stub.calls, [])
  t.mock.timers.tick(1_000)
  await settle()
  assert.deepEqual(h.stub.calls, [['run', 'scheduled']])

  const [listener] = h.host.events.listeners
  listener({ channel: 'task:updated' })
  listener({ channel: 'task:workflow_update' })
  listener({ channel: 'task:workflow_update' })
  t.mock.timers.tick(10_000)
  await settle()
  assert.deepEqual(h.stub.calls.map(([name]) => name), ['run', 'writebackOnly'])
})

test('a round missed while the host was down runs at the start, then every 15 minutes', async t => {
  const h = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000_000 })
  h.stub.behavior.state = { rules: [], lastRun: { at: 9_000_000 } }
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }
  h.host.start()
  await settle()
  assert.equal(h.stub.calls.length, 1)
  t.mock.timers.tick(900_000)
  await settle()
  assert.equal(h.stub.calls.length, 2)
})

test('a version 1 account still reads its token from the project vault', async t => {
  const h = await fixture(t)
  await h.call(`${manifest.id}.state`)
  const [options] = h.stub.options
  assert.equal(options.secrets, h.host.secrets)
  assert.equal(options.credentials, h.host.credentials)
  assert.equal(options.legacyToken({ atelierProjectId: 'course', credentialName: 'ASANA_TOKEN' }), 'token-of-course')
})
