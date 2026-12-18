'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { activate } = require('./index.cjs')

function providerFromExtension() {
  let provider
  assert.equal(activate({
    features: { register() {} },
    quickLinks: { registerStatusProvider(id, value) {
      assert.equal(id, 'linear')
      assert.equal(provider, undefined)
      provider = value
    } }
  }), undefined)
  assert.equal(typeof provider, 'function')
  return provider
}

const uuid = number => 'ac100000-2222-4333-8444-' + String(number).padStart(12, '0')
const target = (number, projectId = 'project') => ({ url: 'https://linear.app/workspace/issue/AT-' + number, externalId: uuid(number), projectId })
const node = (id, type, name) => ({ id, state: { type, name } })
const resultPage = nodes => Response.json({ data: { issues: { nodes } } })

function fixture({ targets, apiKeyFor = () => 'fixture-key', respond }) {
  const calls = []
  const provider = providerFromExtension()
  return {
    calls,
    run: () => provider({ targets, apiKeyFor, fetch: async (url, init) => {
      assert.equal(url, 'https://api.linear.app/graphql')
      assert.equal(init.method, 'POST')
      assert.equal(init.redirect, 'error')
      assert.ok(init.signal instanceof AbortSignal)
      assert.equal(init.headers['content-type'], 'application/json')
      const { query, variables } = JSON.parse(init.body)
      assert.match(query, /^query\(/)
      assert.match(query, /issues\(filter:\{id:\{in:\$ids\}\}/)
      assert.match(query, /includeArchived:true/)
      assert.equal(variables.first, variables.ids.length)
      assert.ok(!init.body.includes(init.headers.authorization))
      const call = { key: init.headers.authorization, ids: variables.ids }
      calls.push(call)
      return respond(call, calls.length)
    } })
  }
}

test('classifies all workflow state families and keeps each original label', async () => {
  const states = [
    ['triage', 'Incoming', 'backlog'],
    ['backlog', 'Backlog', 'backlog'],
    ['unstarted', 'Todo', 'todo'],
    ['started', 'Working', 'in_progress'],
    ['started', 'Code REVIEW', 'in_review'],
    ['completed', 'Shipped', 'done'],
    ['canceled', 'Canceled', 'canceled'],
    ['canceled', 'Duplicate of another ticket', 'duplicate'],
    ['unknown-type', 'Future state', null]
  ]
  const targets = states.map((_state, index) => target(index))
  targets[1].externalId = targets[1].externalId.toUpperCase()
  const f = fixture({ targets, respond: () => resultPage(
    states.map(([type, name], index) => node(uuid(index), type, name)).reverse()
  ) })
  const reads = await f.run()
  assert.equal(f.calls.length, 1)
  for (const [index, [, name, mapped]] of states.entries()) {
    assert.deepEqual(reads.get(targets[index].url),
      mapped ? { state: mapped, stateLabel: name } : { error: 'unknown_state' })
  }
})

test('uses one batch per 50 issues for each distinct scoped credential', async () => {
  const targets = Array.from({ length: 101 }, (_, index) => target(index, index % 2 ? 'one' : 'two'))
  targets.push(target(101, null), target(102, null))
  const resolved = []
  const f = fixture({
    targets,
    apiKeyFor: projectId => {
      resolved.push(projectId)
      return projectId === null ? 'host-fixture-key' : 'shared-project-fixture-key'
    },
    respond: ({ ids }) => resultPage(ids.map(id => node(id, 'completed', 'Done')))
  })
  const reads = await f.run()
  assert.equal(reads.size, 103)
  assert.deepEqual(resolved, targets.map(item => item.projectId))
  assert.deepEqual(f.calls.map(({ key, ids }) => [key, ids.length]), [
    ['shared-project-fixture-key', 50], ['shared-project-fixture-key', 50], ['shared-project-fixture-key', 1],
    ['host-fixture-key', 2]
  ])
  assert.deepEqual(new Set(f.calls.flatMap(({ ids }) => ids)), new Set(targets.map(item => item.externalId)))
  assert.deepEqual(reads.get(targets.at(-1).url), { state: 'done', stateLabel: 'Done' })
})

test('uses no network for unsupported IDs or missing credentials', async () => {
  const targets = [{ ...target(1), externalId: 'AT-1' }, { ...target(2), externalId: undefined }, target(3, 'empty-key'), target(4, 'missing-key')]
  const resolved = []
  const f = fixture({
    targets,
    apiKeyFor(projectId) {
      resolved.push(projectId)
      return projectId === 'empty-key' ? '' : undefined
    },
    respond: () => assert.fail('No credentialed IDs')
  })
  assert.deepEqual(await f.run(), new Map([
    [targets[0].url, { error: 'unsupported_issue_id' }],
    [targets[1].url, { error: 'unsupported_issue_id' }],
    [targets[2].url, { error: 'missing_api_key' }],
    [targets[3].url, { error: 'missing_api_key' }]
  ]))
  assert.deepEqual(resolved, ['empty-key', 'missing-key'])
  assert.equal(f.calls.length, 0)
})

test('returns not_found for missing nodes without affecting resolved neighbors', async () => {
  const targets = [target(1), target(2), target(3)]
  const f = fixture({ targets, respond: () => resultPage([null, { id: uuid(1), state: null }, node(uuid(3), 'started', 'Working')]) })
  const reads = await f.run()
  assert.deepEqual(reads.get(targets[0].url), { error: 'not_found' })
  assert.deepEqual(reads.get(targets[1].url), { error: 'not_found' })
  assert.deepEqual(reads.get(targets[2].url), { state: 'in_progress', stateLabel: 'Working' })
})

test('preserves the failed batch error and continues processing later batches and credentials', async () => {
  const targets = Array.from({ length: 51 }, (_, index) => target(index))
  targets.push(target(51, 'other'))
  const f = fixture({
    targets,
    apiKeyFor: projectId => projectId === 'other' ? 'other-fixture-key' : 'shared-fixture-key',
    respond: ({ ids }, count) => count === 1
      ? Response.json({ errors: [{ message: 'private-response', extensions: { code: 'RATELIMITED' } }] })
      : resultPage(ids.map(id => node(id, 'unstarted', 'Todo')))
  })
  const reads = await f.run()
  assert.deepEqual(f.calls.map(({ ids }) => ids.length), [50, 1, 1])
  for (const item of targets.slice(0, 50)) assert.deepEqual(reads.get(item.url), { error: 'rate_limited' })
  for (const item of targets.slice(50)) assert.deepEqual(reads.get(item.url), { state: 'todo', stateLabel: 'Todo' })
})

const graphqlError = code => Response.json({
  data: { issues: { nodes: [node(uuid(1), 'completed', 'Done')] } },
  errors: [{ message: 'private-response fixture-key', extensions: { code } }]
})

for (const [name, respond, expected] of [
  ['network exception', () => { throw new Error('private fetch detail fixture-key') }, 'network'],
  ['unauthorized HTTP', () => new Response('private-response', { status: 401 }), 'auth'],
  ['forbidden HTTP', () => new Response('private-response', { status: 403 }), 'auth'],
  ['GraphQL authentication', () => graphqlError('AUTHENTICATION_ERROR'), 'auth'],
  ['GraphQL unauthorized', () => graphqlError('UNAUTHENTICATED'), 'auth'],
  ['GraphQL forbidden', () => graphqlError('FORBIDDEN'), 'auth'],
  ['GraphQL errors with data', () => graphqlError('INTERNAL'), 'graphql_error'],
  ['HTTP failure', () => Response.json({}, { status: 503 }), 'http_503'],
  ['HTTP throttling without GraphQL code', () => new Response('private-response', { status: 429 }), 'http_429'],
  ['invalid JSON', () => new Response('private-response', { status: 200 }), 'http_200'],
  ['missing data', () => Response.json({}, { status: 200 }), 'http_200']
]) {
  test('reduces ' + name + ' to a stable error code', async () => {
    const item = target(1)
    const f = fixture({ targets: [item], respond })
    assert.deepEqual(await f.run(), new Map([[item.url, { error: expected }]]))
  })
}

const watchInput = { projectId: 'demo', target: 'ENG-42', cursor: null, apiKeyFor: () => 'fixture-key' }
const watchPage = (nodes, root = null, pageInfo) => Response.json({ data: {
  comment: root,
  viewer: { id: 'self' }, issue: { identifier: 'ENG-42', comments: { nodes, pageInfo } }
} })
const createdAt = '2026-12-16T01:10:00.000Z'
const comment = (n, over) => ({
  id: uuid(n), user: { id: 'reader', displayName: 'Example Reader' }, createdAt,
  body: 'Ready', url: 'https://linear.app/demo/issue/ENG-42#comment-' + uuid(n), ...over
})

function watchFixture(t, respond) {
  let watch
  activate({
    features: { register(name, feature) {
      assert.equal(name, 'watch-linear')
      watch = feature
    } },
    quickLinks: { registerStatusProvider() {} }
  })
  const network = t.mock.method(globalThis, 'fetch', respond)
  return { watch, network }
}

test('refuses unscoped, malformed and uncredentialed watches before reading', async t => {
  const { watch, network } = watchFixture(t, () => watchPage([]))
  for (const over of [{ projectId: null }, { apiKeyFor: undefined }, { apiKeyFor: () => '' },
    { apiKeyFor: () => { throw Error('fixture-key') } }, { target: 'ENG-42.x' }, { cursor: 'malformed' }]) {
    const input = { ...watchInput, ...over }
    assert.equal(await watch.authorize(input), false)
    assert.deepEqual(await watch.read(input), { error: 'denied' })
  }
  assert.equal(network.mock.callCount(), 0)
})

test('one read authorizes the issue and returns just the root and human replies in source order', async t => {
  const input = Object.freeze({ ...watchInput, target: 'ENG-42.' + uuid(1) })
  const reply = (n, over) => comment(n, { parent: { id: uuid(1) }, ...over })
  const { watch, network } = watchFixture(t, () => watchPage([
    reply(7, { body: 'x'.repeat(4500), url: 'http://example.invalid' }),
    comment(2), reply(3, { user: null }), reply(4, { user: { id: 'self', displayName: 'Example Reader' } }),
    reply(5, { botActor: { id: 'robot' } }), reply(6, { parent: { id: uuid(2) } }), comment(1)
  ], { id: uuid(1), issue: { identifier: 'ENG-42' } }))
  assert.equal(await watch.authorize(input), true)
  const batch = await watch.read(input)
  assert.equal(network.mock.callCount(), 1)
  const [url, init] = network.mock.calls[0].arguments
  assert.equal(url, 'https://api.linear.app/graphql')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers.authorization, 'fixture-key')
  assert.deepEqual(JSON.parse(init.body).variables, {
    issue: 'ENG-42', thread: true, root: uuid(1), first: 100, filter: { or: [{ id: { eq: uuid(1) } }, { parent: { id: { eq: uuid(1) } } }] }
  })
  assert.deepEqual(batch.events, [
    { id: uuid(1), author: 'Example Reader', summary: 'Ready', url: comment(1).url, at: Date.parse(createdAt) },
    { id: uuid(7), author: 'Example Reader', summary: 'x'.repeat(4000), at: Date.parse(createdAt) }
  ])
  assert.equal(JSON.parse(batch.cursor).id, uuid(7))
})

for (const [kind, first, expected] of [
  ['bot', { botActor: { id: 'robot' } }, []],
  ['other person', { user: { id: 'other', displayName: 'Another Reader' } }, [uuid(3)]],
  ['same timestamp and larger ID', { createdAt, user: { id: 'other', displayName: 'Another Reader' } }, [uuid(3)]]
]) {
  test('a delayed reply survives the preceding poll with a ' + kind, async t => {
    const start = '2026-12-15T15:48:00.000Z'
    const input = { ...watchInput, target: 'ENG-42.' + uuid(1), cursor: JSON.stringify({ at: Date.parse(start), id: '' }) }
    const root = { id: uuid(1), issue: { identifier: 'ENG-42' } }
    const parent = { id: root.id }
    const nodes = [comment(3, { parent, createdAt: '2026-12-16T01:11:00.000Z', ...first })]
    const { watch, network } = watchFixture(t, (_url, init) => {
      const { variables } = JSON.parse(init.body)
      return watchPage(nodes.filter(n => n.createdAt >= variables.filter.createdAt.gte), root)
    })
    const initial = await watch.read(input)
    assert.deepEqual(initial.events.map(e => e.id), expected)
    const delayed = comment(2, { parent, url: 'https://linear.app/demo/issue/ENG-42#comment-abc123' })
    nodes.push(delayed, delayed, comment(4, { parent, createdAt: '2026-12-15T15:47:00.000Z' }))
    const second = await watch.read({ ...input, cursor: initial.cursor })
    assert.deepEqual(second.events, [{ id: delayed.id, at: Date.parse(createdAt), author: 'Example Reader',
      summary: delayed.body, url: delayed.url }])
    assert.equal(network.mock.callCount(), 2)
    assert.deepEqual(await watch.read({ ...input, cursor: second.cursor }), { events: [], cursor: second.cursor })
  })
}

test('a legacy cursor rechecks earlier and tied comments while skipping the recorded ID', async t => {
  const input = { ...watchInput, cursor: JSON.stringify({ at: Date.parse(createdAt), id: uuid(2) }) }
  const { watch } = watchFixture(t, () => watchPage([
    comment(3), comment(2), comment(1), comment(4, { createdAt: '2026-12-16T01:09:00Z' })
  ]))
  const batch = await watch.read(input)
  assert.deepEqual(batch.events.map(item => item.id), [uuid(4), uuid(1), uuid(3)])
  assert.deepEqual(await watch.read({ ...input, cursor: batch.cursor }), { events: [], cursor: batch.cursor })
})

test('a delayed reply predating all 100 bots on the initial page is read once', async t => {
  const bots = Array.from({ length: 100 }, (_, i) => comment(i, { user: null, createdAt: '2026-12-16T01:11:00.000Z' }))
  const { watch } = watchFixture(t, (_url, init) => {
    const { variables } = JSON.parse(init.body)
    if (variables.first) return watchPage(bots)
    const nodes = [comment(101), ...bots].filter(n => n.createdAt >= variables.filter.createdAt.gte)
    return watchPage(nodes.slice(0, 100))
  })
  const first = await watch.read(watchInput)
  assert.deepEqual(first.events, [])
  const next = await watch.read({ ...watchInput, cursor: first.cursor })
  assert.deepEqual(next.events.map(item => item.id), [uuid(101)])
  const replay = await watch.read({ ...watchInput, cursor: next.cursor })
  assert.deepEqual(replay.events, [])
})

test('the cursor fits the host limit with a full ID cache, page token and partial batch', async t => {
  const input = { ...watchInput, cursor: JSON.stringify({ at: Date.parse(createdAt), id: '' }) }
  const { watch } = watchFixture(t, (_url, init) => {
    const { variables } = JSON.parse(init.body)
    if (variables.before) return watchPage(Array.from({ length: 100 }, (_, i) => comment(i + 100, { body: '好'.repeat(4000) })))
    return watchPage(Array.from({ length: 100 }, (_, i) => comment(i)), null,
      { hasPreviousPage: true, startCursor: 'x'.repeat(598) })
  })
  const first = await watch.read(input)
  const next = await watch.read({ ...input, cursor: first.cursor })
  assert.ok(next.events.length > 0 && next.events.length < 100)
  assert.ok(next.cursor.length <= 2048)
  const following = await watch.read({ ...input, cursor: next.cursor })
  assert.equal(following.events[0].id, uuid(100 + next.events.length))
})

test('a full page of bots cannot strand a later reply or prevent a subsequent rescan', async t => {
  const input = { ...watchInput, cursor: JSON.stringify({ at: Date.parse(createdAt), id: '' }) }
  const bots = Array.from({ length: 100 }, (_, i) => comment(i, { user: null }))
  const { watch } = watchFixture(t, (_url, init) => {
    const { variables } = JSON.parse(init.body)
    if (variables.before === 'newer') return watchPage([comment(101)])
    return watchPage(bots, null, { hasPreviousPage: true, startCursor: 'newer' })
  })
  const first = await watch.read(input)
  assert.deepEqual(first.events, [])
  const next = await watch.read({ ...input, cursor: first.cursor })
  assert.deepEqual(next.events.map(item => item.id), [uuid(101)])
  bots[5] = comment(5)
  const delayed = await watch.read({ ...input, cursor: next.cursor })
  assert.deepEqual(delayed.events.map(item => item.id), [uuid(5)])
})

test('large UTF-8 batches drain from the last returned reply within the host byte limit', async t => {
  const nodes = Array.from({ length: 100 }, (_, i) => comment(i, { body: '好'.repeat(4000) }))
  const { watch } = watchFixture(t, () => watchPage(nodes))
  const first = await watch.read(watchInput)
  assert.ok(first.events.length > 0)
  assert.ok(Buffer.byteLength(JSON.stringify(first.events)) <= 200 * 1024)
  assert.equal(JSON.parse(first.cursor).id, first.events.at(-1).id)
  let page = first
  const ids = []
  for (let i = 0; i < 10; i++) {
    ids.push(...page.events.map(e => e.id))
    assert.ok(page.cursor.length <= 2048)
    if (!JSON.parse(page.cursor).resume) break
    page = await watch.read({ ...watchInput, cursor: page.cursor })
  }
  assert.deepEqual(ids, nodes.map(n => n.id))
})

test('overlapping polls never reuse another project’s results or an earlier authorization', async t => {
  const { watch, network } = watchFixture(t, (_url, init) =>
    watchPage([comment(init.headers.authorization === 'fixture-key' ? 1 : 2)]))
  const a = Object.freeze({ ...watchInput })
  const b = Object.freeze({ ...watchInput, projectId: 'other', apiKeyFor: () => 'second-fixture-key' })
  await Promise.all([watch.authorize(a), watch.authorize(b)])
  assert.equal((await watch.read(b)).events[0].id, uuid(2))
  assert.equal((await watch.read(a)).events[0].id, uuid(1))
  await watch.read(a)
  assert.equal(network.mock.callCount(), 3)
})

for (const [label, respond, error] of [
  ...[401, 403, 404, 429, 503].map(status => [status, () => new Response(null, { status }),
    status === 404 ? 'missing' : [401, 403].includes(status) ? 'denied' : 'unavailable']),
  ['rate limit', () => graphqlError('RATELIMITED'), 'unavailable'],
  ['not found', () => graphqlError('ENTITY_NOT_FOUND'), 'missing'],
  ['timeout', () => { throw Error('fixture-key') }, 'unavailable'],
  ['missing viewer', () => Response.json({ data: { issue: { comments: { nodes: [comment(1)] } } } }), 'unavailable']
]) {
  test('maps Linear watch ' + label + ' without leaking credentials', async t => {
    const { watch } = watchFixture(t, respond)
    assert.equal(await watch.authorize(watchInput), error !== 'denied')
    assert.deepEqual(await watch.read(watchInput), { error })
  })
}

test('an inaccessible, archived or moved root never refreshes a thread', async t => {
  const input = { ...watchInput, target: 'ENG-42.' + uuid(1) }
  const root = { id: uuid(1), issue: { identifier: 'ENG-42' } }
  const roots = [null, { ...root, archivedAt: createdAt }, { ...root, issue: { identifier: 'ENG-43' } }]
  const { watch } = watchFixture(t, () => watchPage([comment(1)], roots.pop()))
  while (roots.length) assert.deepEqual(await watch.read(input), { error: 'missing' })
})
