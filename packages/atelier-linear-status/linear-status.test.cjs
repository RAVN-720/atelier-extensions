'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { activate } = require('./index.cjs')

function providerFromExtension() {
  let provider
  assert.equal(activate({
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
