'use strict'

const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { activate } = require('./index.cjs')
const provider = require('./provider.cjs')
const { routeWithJev } = require('./routing.cjs')

const input = {
  state: { message: 'Fix the app' },
  questions: { project: { type: 'choice', instructions: 'Choose project', criteria: { p0: 'Atelier', none: 'None' } } }
}
function fixture(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'atelier-jev-adapter-'))
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }))
  const path = join(dataRoot, 'jev-provider.json')
  return {
    context: { dataRoot, env: {} },
    store: value => writeFileSync(path, JSON.stringify(value), { mode: 0o600 }),
    malformed: () => writeFileSync(path, 'malformed', { mode: 0o600 })
  }
}
const valid = () => new Response(JSON.stringify({ answers: { project: { type: 'choice', choice: 'p0' } } }))

test('registers the SDK feature without reading configuration or making a request', () => {
  const entries = []
  activate({ features: { register: (...args) => entries.push(args) } })
  assert.deepEqual(entries, [['jev-routing', { ...provider, route: routeWithJev }]])
})

test('keeps routing opt-in independent of the key and prioritizes the environment switch', t => {
  const { context, store, malformed } = fixture(t)
  assert.equal(provider.isEnabled(context), false)
  store({ enabled: true })
  assert.equal(provider.isEnabled(context), true)
  context.env.ATELIER_JEV_ROUTING = '0'
  assert.equal(provider.isEnabled(context), false)
  malformed()
  context.env.ATELIER_JEV_ROUTING = '1'
  assert.equal(provider.isEnabled(context), true)
  delete context.env.ATELIER_JEV_ROUTING
  assert.equal(provider.isEnabled(context), false)
})

test('resolves the existing file and environment keys in priority order and rereads the file', t => {
  const { context, store, malformed } = fixture(t)
  assert.throws(() => provider.credential(context), /尚未設定/)
  store({ apiKey: ' fixture-file ' })
  assert.equal(provider.credential(context), 'fixture-file')
  store({ apiKey: 'new-fixture-file' })
  assert.equal(provider.credential(context), 'new-fixture-file')
  context.env.JEV_API_KEY = ' legacy-fixture-key\n'
  assert.equal(provider.credential(context), 'legacy-fixture-key')
  context.env.TYPESAFE_API_KEY = ' primary-fixture-key '
  assert.equal(provider.credential(context), 'primary-fixture-key')
  context.env.TYPESAFE_API_KEY = ' '
  assert.equal(provider.credential(context), 'new-fixture-file')
  malformed()
  assert.throws(() => provider.credential(context), /格式不正確/)
})

test('uses the typed System One reply and an explicit key only for the requested decision', async t => {
  const { context, store } = fixture(t)
  store({ apiKey: 'file-fixture' })
  const calls = []
  const request = async (url, options) => { calls.push({ url, options }); return valid() }
  assert.deepEqual(await provider.decide(input, { key: 'explicit-fixture', request }, context), { project: 'p0' })
  assert.deepEqual(await provider.decide(input, { request }, context), { project: 'p0' })
  assert.equal(calls[0].url, 'https://api.typesafe.ai/v1/systemone')
  assert.equal(calls[0].options.method, 'POST')
  assert.ok(calls[0].options.signal instanceof AbortSignal)
  assert.deepEqual(calls[0].options.headers, { 'Content-Type': 'application/json', Authorization: 'Bearer explicit-fixture' })
  assert.equal(calls[1].options.headers.Authorization, 'Bearer file-fixture')
  assert.deepEqual(JSON.parse(calls[0].options.body), { ...input, model: 'jev-latest' })
})

test('rejects the reply if any requested choice is missing, mistyped or outside the options', async t => {
  const { context } = fixture(t)
  for (const answers of [{}, { project: { type: 'string', choice: 'p0' } }, { project: { type: 'choice', choice: 'unknown' } }]) {
    const request = async () => new Response(JSON.stringify({ answers }))
    await assert.rejects(provider.decide(input, { key: 'test-key', request }, context), /無效/)
  }
})

test('reports a safe provider error type and masks transport messages', async t => {
  const { context } = fixture(t)
  const run = request => provider.decide(input, { key: 'test-key', request }, context)
  await assert.rejects(run(async () => new Response('private body', { status: 401 })), { message: 'Jev API 回應失敗（401）' })
  const failed = error_type => async () => new Response(JSON.stringify({ detail: { error_type, message: 'private body' } }), { status: 400 })
  await assert.rejects(run(failed('max_tokens_exceeded')), { message: 'Jev API 回應失敗（400 max_tokens_exceeded）' })
  await assert.rejects(run(failed('private body')), { message: 'Jev API 回應失敗（400）' })
  await assert.rejects(run(async () => { throw new Error('Jev private transport detail') }), { message: 'Jev 連線失敗或逾時，請重試' })
})

test('refuses oversized choice sets before requesting a decision', async t => {
  const { context } = fixture(t)
  const criteria = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [`p${index}`, 'Project']))
  let called = false
  const request = async () => { called = true; return valid() }
  await assert.rejects(provider.decide({ ...input, questions: { project: { ...input.questions.project, criteria } } }, { key: 'test-key', request }, context), /255/)
  assert.equal(called, false)
})
