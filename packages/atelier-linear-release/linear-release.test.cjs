'use strict'

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { test } = require('node:test')
const { activate } = require('./index.cjs')

class ReleaseRemoteError extends Error {
  constructor(disposition, retryAt, category = 'service', reason = 'remote_' + disposition) {
    super('Sanitized remote failure')
    Object.assign(this, { disposition, retryAt, category, reason })
  }
}

function extensionProvider() {
  let provider
  assert.equal(activate({
    releaseTrackers: {
      helpers: { ReleaseRemoteError },
      registerProvider(id, registration) {
        assert.equal(id, 'linear')
        assert.equal(provider, undefined)
        provider = registration
      }
    }
  }), undefined)
  assert.ok(provider)
  return provider
}

const endpoint = 'https://api.linear.app/graphql'
const key = 'synthetic-private-token'
const scope = { issueId: 'issue', teamId: 'team', workspaceId: 'workspace' }
const uuid = '12345678-1234-4123-8123-123456789abc'
const frozenBody = '已完成，本次成果：資料完整性已修正。'
const issue = stateType => ({
  organization: { id: 'workspace' },
  issue: {
    id: 'issue', state: { id: stateType === 'completed' ? 'done' : 'open', type: stateType },
    team: { id: 'team', states: { nodes: [{ id: 'done', type: 'completed' }], pageInfo: { hasNextPage: false } } }
  }
})
const comments = (...nodes) => ({ comments: { nodes, pageInfo: { hasNextPage: false } } })
const foundComment = { id: uuid, body: frozenBody, issue: { id: 'issue', team: { id: 'team' } } }
const response = data => Response.json({ data })
const requestBody = ({ init }) => JSON.parse(String(init.body))

test('accepts the persisted Linear issue UUID for a new release binding', () => {
  const provider = extensionProvider()
  assert.equal(provider.acceptsIssueId(uuid), true)
  assert.equal(provider.acceptsIssueId('ENG-123'), false)
})

function fixture(responses = [], options = {}) {
  const provider = extensionProvider()
  const calls = []
  const reservations = []
  const events = []
  const client = provider.createClient({
    key, now: () => 1000,
    reserve(mutation) { reservations.push(mutation); events.push(mutation ? 'reserve-write' : 'reserve-read') },
    current() { events.push('current') },
    succeeded() { events.push('success') },
    async fetch(url, init) {
      assert.ok(init.signal instanceof AbortSignal)
      assert.equal(init.redirect, 'error')
      calls.push({ url, init })
      events.push('fetch-' + (init.method ?? 'GET').toLowerCase())
      const next = responses.shift()
      if (next instanceof Error) throw next
      if (typeof next === 'function') return next(url, init)
      if (!next) throw new Error('Unexpected mock request')
      return next
    },
    ...options
  })
  return { provider, client, calls, reservations, events }
}

async function rejectsRemote(promise, details) {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof ReleaseRemoteError)
    for (const [field, value] of Object.entries(details)) assert.equal(error[field], value)
    assert.doesNotMatch(error.message, /synthetic-private-token|private response|signed-url-secret/)
    return true
  })
}

test('requires the exact issue, team, workspace and a unique completed state with complete pagination', async () => {
  const f = fixture([response(issue('started'))])
  assert.deepEqual(await f.client.issue('issue', scope), { ...scope, stateId: 'open', stateType: 'started', completedStateId: 'done' })
  assert.equal(f.calls[0].url, endpoint)
  assert.deepEqual(requestBody(f.calls[0]).variables, { id: 'issue' })
  assert.equal(f.calls[0].init.headers.authorization, key)
  for (const [adjust, details] of [
    [data => { data.issue.id = 'different' }, { category: 'scope', reason: 'issue_identity_mismatch' }],
    [data => { data.issue.team.id = 'different' }, { category: 'scope', reason: 'issue_scope_mismatch' }],
    [data => { data.organization.id = 'different' }, { category: 'scope', reason: 'issue_scope_mismatch' }],
    [data => { data.issue.team.states.pageInfo.hasNextPage = true }, { category: 'service' }],
    [data => { data.issue.team.states.nodes.push({ id: 'other', type: 'completed' }) }, { category: 'service' }],
    [data => { delete data.issue.state }, { category: 'service' }]
  ]) {
    const data = issue('started')
    adjust(data)
    await rejectsRemote(fixture([response(data)]).client.issue('issue', scope), { ...details, disposition: 'blocked' })
  }
})

test('classifies GraphQL and HTTP failures without retrying inside the client', async () => {
  for (const [reply, expected] of [
    [new Response('private response', { status: 401 }), { category: 'auth', disposition: 'blocked', reason: 'http_401' }],
    [new Response('private response', { status: 403 }), { category: 'auth', disposition: 'blocked', reason: 'http_403' }],
    ...[200, 400].map(status => [Response.json({ errors: [{ message: 'private response', extensions: { code: 'AUTHENTICATION_ERROR' } }] }, { status }),
      { category: 'auth', disposition: 'blocked', reason: 'graphql_auth_error' }]),
    [Response.json({ errors: [{ message: 'private response' }] }), { category: 'service', disposition: 'blocked' }],
    [Response.json({ errors: [{ message: 'private response' }] }, { status: 400 }), { category: 'service', disposition: 'blocked', reason: 'http_400' }],
    [Response.json({ errors: [{ extensions: { code: 'RATELIMITED' } }] }), { disposition: 'retry', retryAt: 61_000 }],
    [new Response('', { status: 429, headers: { 'retry-after': '120' } }), { disposition: 'retry', retryAt: 121_000 }],
    [new Response('', { status: 503 }), { disposition: 'retry' }]
  ]) {
    const f = fixture([reply])
    await rejectsRemote(f.client.issue('issue'), expected)
    assert.equal(f.calls.length, 1)
  }
  const missing = fixture([], { key: '' })
  await rejectsRemote(missing.client.issue('issue'), { disposition: 'blocked', category: 'auth', reason: 'missing_api_key' })
  assert.equal(missing.calls.length, 0)
})

test('reads an unsent UUID with the complete filtered connection, then creates and confirms exactly that comment', async () => {
  const f = fixture([response(comments()), response(issue('started')),
    response({ commentCreate: { success: true, comment: { id: uuid } } }), response(comments(foundComment))])
  assert.equal(await f.client.comment(uuid, scope, frozenBody), false)
  await f.client.createComment(uuid, scope, frozenBody)
  const requests = f.calls.map(requestBody)
  assert.match(requests[0].query, /comments\(filter:\{id:\{eq:\$id\}\},first:2\)/)
  assert.deepEqual(requests[0].variables, { id: uuid })
  assert.ok(!requests.some(item => item.query.includes('comment(id:')))
  assert.deepEqual(requests.filter(item => item.query.includes('commentCreate')).map(item => item.variables.input),
    [{ id: uuid, issueId: 'issue', body: frozenBody }])
  assert.deepEqual(f.reservations, [false, false, true, false])
})

test('classifies a lost or rejected comment write as uncertain and never replays it', async () => {
  for (const [failure, category] of [
    [new Error('private response ' + key), 'service'],
    [Response.json({ errors: [{ extensions: { code: 'FORBIDDEN' } }] }), 'auth'],
    [response({ commentCreate: { success: true, comment: { id: 'other' } } }), 'service']
  ]) {
    const f = fixture([response(issue('started')), failure])
    await rejectsRemote(f.client.createComment(uuid, scope, frozenBody), { disposition: 'uncertain', category })
    assert.equal(f.calls.length, 2)
    assert.deepEqual(requestBody(f.calls[1]).variables.input, { id: uuid, issueId: 'issue', body: frozenBody })
  }
  const absent = fixture([response(issue('started')), response({ commentCreate: { success: true, comment: { id: uuid } } }), response(comments())])
  await rejectsRemote(absent.client.createComment(uuid, scope, frozenBody), { disposition: 'uncertain' })
  assert.equal(absent.reservations.filter(Boolean).length, 1)
})

test('refuses incomplete, ambiguous, wrong-scope or altered comment readback', async () => {
  for (const data of [
    {}, { comments: { nodes: [] } }, { comments: { nodes: [], pageInfo: { hasNextPage: true } } },
    comments(foundComment, foundComment),
    comments({ ...foundComment, id: 'other' }),
    comments({ ...foundComment, issue: { id: 'elsewhere', team: { id: 'team' } } }),
    comments({ ...foundComment, body: 'different' })
  ]) await rejectsRemote(fixture([response(data)]).client.comment(uuid, scope, frozenBody), { disposition: 'blocked' })
  await rejectsRemote(fixture([Response.json({ errors: [{ extensions: { code: 'INPUT_ERROR' } }] })])
    .client.comment(uuid, scope, frozenBody), { disposition: 'blocked' })
})

test('does not update canceled issues and confirms completed state after any update', async () => {
  const canceled = fixture([response(issue('canceled'))])
  await rejectsRemote(canceled.client.complete(scope), { disposition: 'blocked' })
  assert.deepEqual(canceled.reservations, [false])
  const completed = fixture([response(issue('completed')), response(issue('completed'))])
  await completed.client.complete(scope)
  assert.deepEqual(completed.reservations, [false, false])
  const active = fixture([response(issue('started')), response({ issueUpdate: { success: true } }), response(issue('completed'))])
  await active.client.complete(scope)
  assert.deepEqual(active.reservations, [false, true, false])
  assert.deepEqual(requestBody(active.calls[1]).variables, { id: 'issue', state: 'done' })
  const unreadable = fixture([response(issue('started')), response({ issueUpdate: { success: true } }), response(issue('started'))])
  await rejectsRemote(unreadable.client.complete(scope), { disposition: 'uncertain' })
})

test('rejects hostile asset URLs before any credentials can leave', async () => {
  const f = fixture()
  for (const url of [
    'http://uploads.linear.app/a', 'https://uploads.linear.app.evil/a', 'https://user@uploads.linear.app/a',
    'https://uploads.linear.app/a?signature=synthetic', 'https://uploads.linear.app:444/a', 'https://127.0.0.1/a'
  ]) {
    assert.throws(() => f.provider.assetUrl(url), ReleaseRemoteError)
    await rejectsRemote(f.client.readAsset(url, 'f'.repeat(64)), { disposition: 'blocked', category: 'invariant', reason: 'unsafe_asset_url' })
  }
  assert.equal(f.calls.length, 0)
})

test('bounds response, comment and image sizes and verifies the readback hash', async () => {
  await rejectsRemote(fixture([new Response('x'.repeat(1_048_577))]).client.issue('issue'), { disposition: 'blocked' })
  const f = fixture()
  await rejectsRemote(f.client.upload(new Uint8Array(12 * 1024 * 1024 + 1), 'image/png', () => {}), { disposition: 'blocked' })
  await rejectsRemote(f.client.createComment(uuid, scope, 'x'.repeat(40_001)), { disposition: 'blocked' })
  await rejectsRemote(f.client.createComment('invalid-uuid', scope, frozenBody), { disposition: 'blocked' })
  assert.equal(f.calls.length, 0)
  await rejectsRemote(fixture([new Response('other bytes')]).client.readAsset('https://uploads.linear.app/a/b.png', 'f'.repeat(64)),
    { disposition: 'blocked', category: 'invariant', reason: 'asset_hash_mismatch' })
})

const photo = Buffer.from('synthetic screenshot')
const asset = 'https://uploads.linear.app/source/evidence.png'
const signed = 'https://uploads-linear-app.s3.us-west-2.amazonaws.com/object?sig=signed-url-secret'
const grant = (uploadUrl = signed, headers = [{ key: 'x-amz-storage-class', value: 'STANDARD' }]) =>
  response({ fileUpload: { success: true, uploadFile: { assetUrl: asset, uploadUrl, headers } } })

test('checkpoints the private asset before PUT, omits the Linear token on PUT, and confirms equal bytes by GET', async () => {
  const f = fixture([grant(), new Response('ok'), new Response(photo)])
  const checkpoints = []
  const result = await f.client.upload(photo, 'image/png', url => {
    assert.equal(f.calls.length, 1)
    checkpoints.push(url)
    f.events.push('checkpoint')
  })
  assert.equal(result, asset)
  assert.deepEqual(checkpoints, [asset])
  assert.deepEqual(f.reservations, [true, true, false])
  const [allocate, put, get] = f.calls
  assert.deepEqual(f.calls.map(call => call.url), [endpoint, signed, asset])
  assert.match(requestBody(allocate).query, /makePublic:false/)
  assert.deepEqual(requestBody(allocate).variables, {
    type: 'image/png', name: 'evidence-' + createHash('sha256').update(photo).digest('hex').slice(0, 16) + '.png', size: photo.length
  })
  assert.equal(put.init.headers.has('authorization'), false)
  assert.equal(put.init.headers.get('x-amz-storage-class'), 'STANDARD')
  assert.deepEqual(put.init.body, photo)
  assert.equal(get.init.headers.authorization, key)
  assert.ok(f.events.indexOf('checkpoint') < f.events.indexOf('fetch-put'))
})

test('blocks unsafe upload grants and never PUTs if the host checkpoint fails', async () => {
  for (const reply of [grant('https://elsewhere.example/object?sig=signed-url-secret'),
    grant('https://storage.googleapis.com/unrelated/object'), grant(signed, [{ key: 'Authorization', value: 'synthetic' }])]) {
    const f = fixture([reply])
    await rejectsRemote(f.client.upload(photo, 'image/png', () => assert.fail('Unexpected checkpoint')), { disposition: 'blocked' })
    assert.equal(f.calls.length, 1)
  }
  const f = fixture([grant()])
  const denied = new Error('checkpoint failed')
  await assert.rejects(f.client.upload(photo, 'image/png', () => { throw denied }), error => error === denied)
  assert.deepEqual(f.reservations, [true])
})

test('fences ownership checks and reserves every request before dispatch', async () => {
  const f = fixture([response(issue('started'))])
  await f.client.issue('issue')
  assert.deepEqual(f.events, ['current', 'reserve-read', 'current', 'fetch-post', 'current', 'current', 'success'])
  let checks = 0
  const denied = new Error('host fence')
  const stopped = fixture([response(issue('started'))], { current() { if (++checks === 3) throw denied } })
  await assert.rejects(stopped.client.issue('issue'), error => error === denied)
  assert.deepEqual(stopped.reservations, [false])
})

test('composes optional cancellation with timeouts and retains uncertainty after mutation dispatch', async () => {
  const requested = new Error('canceled before request')
  const safe = fixture([], { signal: AbortSignal.abort(requested) })
  await assert.rejects(safe.client.issue('issue'), error => error === requested)
  assert.deepEqual(safe.reservations, [])
  assert.equal(safe.calls.length, 0)

  const readSignal = new AbortController()
  const read = fixture([(_url, init) => {
    readSignal.abort()
    assert.equal(init.signal.aborted, true)
    return response(issue('started'))
  }], { signal: readSignal.signal })
  await rejectsRemote(read.client.issue('issue'), { disposition: 'retry' })

  const writeSignal = new AbortController()
  const write = fixture([response(issue('started')), (_url, init) => {
    writeSignal.abort()
    assert.equal(init.signal.aborted, true)
    throw new Error('aborted after dispatch')
  }], { signal: writeSignal.signal })
  await rejectsRemote(write.client.createComment(uuid, scope, frozenBody), { disposition: 'uncertain' })
  assert.deepEqual(write.reservations, [false, true])
})
