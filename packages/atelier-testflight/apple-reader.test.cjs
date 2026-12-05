'use strict'

const assert = require('node:assert/strict')
const { generateKeyPairSync } = require('node:crypto')
const fs = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')

const config = { keyId: 'fixture-key-id', keyType: 'team', issuerId: 'fixture-issuer-id', privateKeyPath: '/fixture/private-signing-key.p8' }
const configPath = join(homedir(), '.config/atelier/testflight.json')

function readerWithFileSystem(t, readFile) {
  t.mock.method(fs, 'readFile', readFile)
  const readerPath = require.resolve('./apple-reader.cjs')
  delete require.cache[readerPath]
  t.after(() => { delete require.cache[readerPath] })
  return require(readerPath)
}

test('reads the key-only config from the host private profile', async t => {
  const reader = readerWithFileSystem(t, async (path, encoding) => {
    assert.equal(path, configPath)
    assert.equal(encoding, 'utf8')
    return JSON.stringify(config)
  })
  assert.deepEqual(await reader.readTestFlightKey(), config)
})

for (const [label, readFile] of [
  ['null config', async () => 'null'],
  ['empty config', async () => '{}'],
  ['wrong key ID type', async () => JSON.stringify({ ...config, keyId: 3 })],
  ['missing team issuer', async () => JSON.stringify({ ...config, issuerId: undefined })],
  ['malformed JSON', async () => '{'],
  ['unreadable config', async () => { throw new Error('fixture-private-cause') }]
]) {
  test('treats ' + label + ' as missing credentials', async t => {
    const reader = readerWithFileSystem(t, readFile)
    assert.equal(await reader.readTestFlightKey(), null)
  })
}

for (const code of ['ENOENT', 'EACCES', 'EPERM', 'EISDIR', 'invalid-key']) {
  test('redacts an unusable local signing key with ' + code, async t => {
    const reader = readerWithFileSystem(t, async path => {
      assert.equal(path, config.privateKeyPath)
      if (code === 'invalid-key') return Buffer.from('private-key-material')
      throw Object.assign(new Error(code + ': private-key-material ' + JSON.stringify(config)), { code })
    })
    const fetch = t.mock.method(globalThis, 'fetch', async () => { assert.fail('Unusable local key must not call Apple') })
    await assert.rejects(reader.createAppleReader(config), error => {
      assert.ok(error instanceof reader.TestFlightKeyUnavailableError)
      assert.equal(error.cause, undefined)
      assert.doesNotMatch(error.stack, /private-key-material|fixture-private-cause|fixture-key-id|private-signing-key/)
      return true
    })
    assert.equal(fetch.mock.callCount(), 0)
  })
}

test('limits requests to Apple v1 GET and returns only sanitized HTTP error details', async t => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' } })
  const reader = readerWithFileSystem(t, async () => privateKey)
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, 'https://api.appstoreconnect.apple.com/v1/apps')
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    return new Response('private-token', { status: 429, headers: { 'retry-after': '90' } })
  })
  const get = await reader.createAppleReader(config, new AbortController().signal)
  await assert.rejects(get('/v1/apps'), error => {
    assert.ok(error instanceof reader.AppleReadError)
    assert.equal(error.status, 429)
    assert.equal(error.retryAfterMs, 90_000)
    assert.equal(error.message, 'TestFlight read failed (429)')
    return true
  })
  await assert.rejects(get('https://elsewhere.example/v1/apps'), /Invalid Apple API page/)
  await assert.rejects(get('/v2/apps'), /Invalid Apple API page/)
  assert.equal(fetch.mock.callCount(), 1)
})
