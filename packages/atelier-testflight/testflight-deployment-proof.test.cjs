'use strict'

const assert = require('node:assert/strict')
const { generateKeyPairSync, verify: verifySignature } = require('node:crypto')
const { mkdir, mkdtemp, rm, symlink, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')
const { activate } = require('./index.cjs')

class InvalidDeployment extends Error {}
class DeploymentTransportError extends Error {
  constructor(message, rateLimited, retryAfterMs) {
    super(message)
    this.rateLimited = rateLimited
    this.retryAfterMs = retryAfterMs
  }
}

const commit = 'b'.repeat(40)
const reviewedCommit = 'a'.repeat(40)
const repository = 'github.com/example/app'
const pullRequestUrl = 'https://github.com/example/app/pull/1'
const identity = { bundleId: 'com.example.app', version: '1.2.3', build: '42', appId: 'asc_app_id' }
const keyId = 'fixture-key-id'
const issuerId = 'fixture-issuer-id'
const origin = 'https://api.appstoreconnect.apple.com'
const keyPair = generateKeyPairSync('ec', { namedCurve: 'P-256' })

function registeredVerifier() {
  let verifier
  assert.equal(activate({
    deployments: { helpers: { InvalidDeployment, DeploymentTransportError }, registerVerifier(id, implementation) {
      assert.equal(id, 'testflight')
      assert.equal(verifier, undefined)
      verifier = implementation
    } }
  }), undefined)
  assert.ok(verifier)
  return verifier
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'atelier-testflight-proof-'))
  const oldHome = process.env.HOME
  process.env.HOME = join(root, 'home')
  t.after(async () => {
    if (oldHome === undefined) delete process.env.HOME
    else process.env.HOME = oldHome
    await rm(root, { recursive: true, force: true })
  })

  const verifier = registeredVerifier()
  const configPath = join(process.env.HOME, '.config/atelier/testflight.json')
  const privateKeyPath = join(root, 'signing-key.p8')
  const artifactsRoot = join(root, 'outputs')
  const receiptPath = join(artifactsRoot, 'release.json')
  await mkdir(dirname(configPath), { recursive: true })
  await mkdir(artifactsRoot, { recursive: true })
  const key = { keyId, keyType: 'individual', privateKeyPath }
  const receipt = { commit, version: identity.version, build: Number(identity.build), status: 'uploaded', steps: { upload: 'passed' } }
  const saveKey = () => writeFile(configPath, JSON.stringify(key), { mode: 0o600 })
  const saveReceipt = () => writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600 })
  await Promise.all([
    saveKey(), saveReceipt(),
    writeFile(privateKeyPath, keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  ])

  const proof = { repo: '/app', canonicalRepo: repository, defaultBranch: 'main', targetBranch: 'main', commit, reviewedCommit, pullRequestUrl }
  const target = { provider: 'testflight', label: 'iOS', metadata: { identity: { ...identity }, evidence: { receiptPath } } }
  const calls = []
  const budget = []
  const f = {
    root, verifier, proof, target, key, receipt, receiptPath, configPath, privateKeyPath, saveKey, saveReceipt, calls, budget,
    apps: { data: [{ type: 'apps', id: identity.appId, attributes: { bundleId: identity.bundleId } }] },
    builds: { data: [{ type: 'builds', id: 'asc_build_id', attributes: { version: identity.build, processingState: 'VALID', expired: false },
      relationships: { preReleaseVersion: { data: { id: 'asc_version_id', type: 'preReleaseVersions' } } } }],
      included: [{ type: 'preReleaseVersions', id: 'asc_version_id', attributes: { version: identity.version } }] }
  }
  f.respond = url => url.pathname === '/v1/apps' ? Response.json(f.apps) : Response.json(f.builds)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, origin)
    assert.ok(['/v1/apps', '/v1/builds'].includes(url.pathname))
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    calls.push({ url, init })
    return f.respond(url)
  })

  const input = {
    proof, targets: [target], artifactsRoot,
    options: { env: {}, reserveRemote: (...args) => budget.push(args) },
    signal: new AbortController().signal,
    publication: { repository, reviewedCommit, pullRequestUrl },
    countRequest: () => budget.push('count'),
    run: () => assert.fail('Unexpected Git or CLI use'),
    api: () => assert.fail('Unexpected GitHub API read'),
    list: () => assert.fail('Unexpected GitHub API read')
  }
  return Object.assign(f, { input, check: () => verifier.verifyTargets(input) })
}

function validateToken(header, keyType) {
  const [type, token] = header.split(' ')
  assert.equal(type, 'Bearer')
  const [headerPart, payloadPart, signaturePart] = token.split('.')
  const rawHeader = JSON.parse(Buffer.from(headerPart, 'base64url'))
  const claims = JSON.parse(Buffer.from(payloadPart, 'base64url'))
  assert.deepEqual(rawHeader, { alg: 'ES256', typ: 'JWT', kid: keyId })
  assert.equal(claims.aud, 'appstoreconnect-v1')
  assert.equal(claims.exp - claims.iat, 120)
  assert.ok(Math.abs(claims.iat - Math.floor(Date.now() / 1000)) < 5)
  if (keyType === 'individual') {
    assert.equal(claims.sub, 'user')
    assert.equal(claims.iss, undefined)
  } else {
    assert.equal(claims.iss, issuerId)
    assert.equal(claims.sub, undefined)
  }
  const signature = Buffer.from(signaturePart, 'base64url')
  assert.equal(signature.length, 64)
  assert.equal(verifySignature('sha256', Buffer.from(headerPart + '.' + payloadPart), {
    key: keyPair.publicKey, dsaEncoding: 'ieee-p1363'
  }, signature), true)
  return token
}

for (const keyType of ['individual', 'team']) {
  test('verifies an exact VALID build with a local ' + keyType + ' ES256 key and two GET reads', async t => {
    const f = await fixture(t)
    if (keyType === 'team') { Object.assign(f.key, { keyType, issuerId }); await f.saveKey() }
    const result = await f.check()
    assert.deepEqual(result, { pending: [], manual: [], evidence: [{
      provider: 'testflight', label: 'iOS', status: 'success',
      identity: { context: 'testflight', environment: 'TestFlight', creator: 'app-store-connect', project: 'asc_app_id' },
      deploymentId: 'asc_build_id', deploymentStatusId: 'VALID', statusId: 'asc_build_id', commit,
      repository, reviewedCommit, liveCommit: commit, pullRequestUrl
    }] })
    assert.deepEqual(f.budget, ['count', ['http', repository], 'count', ['http', repository]])
    assert.deepEqual(f.calls.map(item => item.url.pathname), ['/v1/apps', '/v1/builds'])
    assert.equal(f.calls[0].url.searchParams.get('filter[bundleId]'), identity.bundleId)
    assert.equal(f.calls[1].url.searchParams.get('filter[app]'), identity.appId)
    assert.equal(f.calls[1].url.searchParams.get('filter[version]'), identity.build)
    assert.equal(f.calls[1].url.searchParams.get('filter[preReleaseVersion.version]'), identity.version)
    const token = validateToken(f.calls[0].init.headers.Authorization, keyType)
    assert.equal(f.calls[1].init.headers.Authorization, 'Bearer ' + token)
    assert.ok([f.privateKeyPath, keyId, issuerId, token].every(secret => !JSON.stringify(result).includes(secret)))
  })
}

test('uses the old label format and a configured receipt root', async t => {
  const f = await fixture(t)
  f.target.label = 'iOS — com.example.app / 1.2.3 (42)'
  delete f.target.metadata.identity
  f.input.artifactsRoot = join(f.root, 'different')
  f.input.options.env.TESTFLIGHT_RECEIPTS_DIR = dirname(f.receiptPath)
  assert.equal((await f.check()).evidence[0].label, f.target.label)
})

test('uses the historical agent outputs location when the host omits a default root', async t => {
  const f = await fixture(t)
  delete f.input.artifactsRoot
  const root = join(process.env.HOME, 'Library/Application Support/atelier/agent/outputs')
  await mkdir(root, { recursive: true })
  const path = join(root, 'release.json')
  await writeFile(path, JSON.stringify(f.receipt))
  f.target.metadata.evidence.receiptPath = path
  assert.equal((await f.check()).evidence[0].status, 'success')
})

for (const [label, mutate] of [
  ['build absent', f => { f.builds.data = [] }],
  ['PROCESSING', f => { f.builds.data[0].attributes.processingState = 'PROCESSING' }]
]) {
  test('waits without synthetic evidence when ' + label, async t => {
    const f = await fixture(t)
    mutate(f)
    assert.deepEqual(await f.check(), { evidence: [], pending: [{ provider: 'testflight', label: 'iOS' }], manual: [] })
  })
}

for (const [label, mutate] of [
  ['app absent', f => { f.apps.data = [] }],
  ['ambiguous app', f => { f.apps.data.push({ ...f.apps.data[0] }) }],
  ['wrong bundle', f => { f.apps.data[0].attributes.bundleId = 'different' }],
  ['wrong app ID', f => { f.apps.data[0].id = 'different' }],
  ['app pagination', f => { f.apps.links = { next: '/v1/apps?page=2' } }],
  ['ambiguous build', f => { f.builds.data.push({ ...f.builds.data[0] }) }],
  ['build pagination', f => { f.builds.links = { next: '/v1/builds?page=2' } }],
  ['wrong marketing version', f => { f.builds.included[0].attributes.version = '2.0' }],
  ['wrong build number', f => { f.builds.data[0].attributes.version = '43' }],
  ['unresolved marketing version relation', f => { f.builds.included = [] }],
  ['expired build', f => { f.builds.data[0].attributes.expired = true }],
  ['missing expiry status', f => { delete f.builds.data[0].attributes.expired }],
  ...['FAILED', 'INVALID', 'UNKNOWN'].map(state => [state, f => { f.builds.data[0].attributes.processingState = state }])
]) {
  test('refuses ' + label, async t => {
    const f = await fixture(t)
    mutate(f)
    await assert.rejects(f.check(), InvalidDeployment)
    assert.ok(f.calls.length > 0)
  })
}

for (const [label, field, value] of [
  ['SHA', 'commit', reviewedCommit],
  ['version', 'version', '2.0'],
  ['build number', 'build', 43]
]) {
  test('rejects conflicting receipt ' + label + ' before any Apple calls', async t => {
    const f = await fixture(t)
    f.receipt[field] = value
    await f.saveReceipt()
    await assert.rejects(f.check(), InvalidDeployment)
    assert.equal(f.budget.length, 0)
    assert.equal(f.calls.length, 0)
  })
}

for (const [label, mutate] of [
  ['absent identity', f => { delete f.target.metadata.identity }],
  ['invalid explicit identity', f => { f.target.metadata.identity.version = 'not-version' }],
  ['absent receipt', async f => { await rm(f.receiptPath) }],
  ['relative receipt path', f => { f.target.metadata.evidence.receiptPath = 'release.json' }],
  ['invalid receipt JSON', async f => { await writeFile(f.receiptPath, '[not JSON]') }],
  ['incomplete upload', async f => { f.receipt.steps.upload = 'failed'; await f.saveReceipt() }],
  ['receipt outside allowed roots', async f => {
    const outside = join(f.root, 'outside-release.json')
    await writeFile(outside, JSON.stringify(f.receipt))
    f.target.metadata.evidence.receiptPath = outside
  }],
  ['symlink escaping the allowed root', async f => {
    const outside = join(f.root, 'outside-release.json')
    await writeFile(outside, JSON.stringify(f.receipt))
    await rm(f.receiptPath)
    await symlink(outside, f.receiptPath)
  }],
  ['absent key configuration', async f => { await rm(f.configPath) }],
  ['team key missing issuer', async f => { f.key.keyType = 'team'; await f.saveKey() }],
  ['missing local private key', async f => { await rm(f.privateKeyPath) }],
  ['unusable local private key', async f => { await writeFile(f.privateKeyPath, 'private material') }],
  ['wrong signing curve', async f => {
    const other = generateKeyPairSync('ec', { namedCurve: 'P-384' })
    await writeFile(f.privateKeyPath, other.privateKey.export({ type: 'pkcs8', format: 'pem' }))
  }]
]) {
  test('requests manual verification for ' + label, async t => {
    const f = await fixture(t)
    await mutate(f)
    const { manual, pending, evidence } = await f.check()
    assert.deepEqual([pending, evidence], [[], []])
    assert.equal(manual.length, 1)
    assert.equal(manual[0].label, 'iOS')
    assert.equal(manual[0].provider, 'testflight')
    assert.equal(manual[0].commit, commit)
    assert.equal(manual[0].checks.length, 3)
    assert.equal(manual[0].checks.at(-1), manual[0].reason)
    assert.ok(!JSON.stringify(manual).includes(f.root))
    assert.equal(f.calls.length, 0)
    assert.equal(f.budget.length, 0)
  })
}

test('keeps verified, pending and manual results bound to distinct target labels', async t => {
  const f = await fixture(t)
  f.input.targets.push(
    { ...f.target, label: 'Pending iOS' },
    { ...f.target, label: 'Manual iOS', metadata: { identity } }
  )
  const original = f.respond
  let builds = 0
  f.respond = url => url.pathname === '/v1/builds' && ++builds === 2 ? Response.json({ data: [] }) : original(url)
  const result = await f.check()
  assert.deepEqual(result.evidence.map(item => item.label), ['iOS'])
  assert.deepEqual(result.pending, [{ provider: 'testflight', label: 'Pending iOS' }])
  assert.equal(result.manual[0].label, 'Manual iOS')
  assert.equal(result.manual[0].bundleId, identity.bundleId)
  assert.equal(result.manual[0].version, identity.version)
  assert.equal(result.manual[0].build, identity.build)
  assert.equal(f.calls.length, 4)
})

for (const status of [401, 403, 429, 503]) {
  test('classifies HTTP ' + status + ' without exposing raw response or credentials', async t => {
    const f = await fixture(t)
    f.respond = () => new Response('private body', { status, headers: { 'retry-after': '7' } })
    await assert.rejects(f.check(), error => {
      assert.ok(error instanceof (status < 429 ? InvalidDeployment : DeploymentTransportError))
      if (status === 429) {
        assert.equal(error.rateLimited, true)
        assert.equal(error.retryAfterMs, 7000)
      }
      assert.doesNotMatch(error.message, /private body|fixture-key-id|signing-key/)
      return true
    })
    assert.equal(f.calls.length, 1)
  })
}

test('sanitizes raw transport errors before returning to the workflow', async t => {
  const f = await fixture(t)
  f.respond = () => { throw new Error('private-provider-cause ' + f.privateKeyPath) }
  await assert.rejects(f.check(), error => {
    assert.ok(error instanceof DeploymentTransportError)
    assert.doesNotMatch(error.stack, /private-provider-cause|signing-key/)
    return true
  })
})

test('accepts a Retry-After header with an HTTP date', async t => {
  const f = await fixture(t)
  const retry = new Date(Date.now() + 30_000).toUTCString()
  f.respond = () => new Response('', { status: 429, headers: { 'retry-after': retry } })
  await assert.rejects(f.check(), error => {
    assert.ok(error instanceof DeploymentTransportError && error.retryAfterMs > 27_000 && error.retryAfterMs <= 30_000)
    return true
  })
})

test('preserves host admission and cancellation reasons', async t => {
  const f = await fixture(t)
  const budget = new Error('Host admission denied')
  f.input.options.reserveRemote = () => { throw budget }
  await assert.rejects(f.check(), error => error === budget)
  assert.equal(f.calls.length, 0)

  const controller = new AbortController()
  const canceled = new Error('Host canceled')
  f.input.options.reserveRemote = () => controller.abort(canceled)
  f.input.signal = controller.signal
  await assert.rejects(f.check(), error => error === canceled)
  assert.equal(f.calls.length, 0)
})

test('keeps publisher limits and null identity validation before provider I/O', async t => {
  const f = await fixture(t)
  assert.equal(f.verifier.supportsCompanionTargets, false)
  assert.equal(f.verifier.bindingUsesCommitStatuses, false)
  await assert.rejects(f.verifier.bindTarget({}), InvalidDeployment)
  f.proof.targetBranch = 'release/preview'
  await assert.rejects(f.check(), /preview/)
  f.target.metadata.identity = null
  await assert.rejects(f.verifier.reviewTarget({ target: f.target }), /identity/)
  assert.equal(f.calls.length, 0)
})
