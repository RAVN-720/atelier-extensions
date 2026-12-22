const assert = require('node:assert/strict')
const { setImmediate: settle } = require('node:timers/promises')
const { test } = require('node:test')
const { registerReaders } = require('./index.cjs')

const previewUrl = 'https://project-head.example.com/'
const logUrl = 'https://build.example.com/team/project/build'
const genericDeploymentLog = 'https://build.example.com/deployment/log'
const head = 'a'.repeat(40)
const oldHead = 'b'.repeat(40)
const context = (state, description = '', name = 'Example preview') => ({ context: name, state, description, targetUrl: logUrl })
const deployment = (state, description = '', environment = 'Preview', environmentUrl = previewUrl) => ({
  environment, latestStatus: { state, description, environmentUrl, logUrl: genericDeploymentLog }
})
const commit = (contexts = [], nodes = []) => ({ status: { contexts }, deployments: { nodes } })
const env = (state, key = '') => ({
  key,
  environment: key ? `Preview – ${key}` : 'Preview',
  state,
  ...(state === 'ready' ? { url: previewUrl } : {})
})
const keys = new Map([['Example preview', ''], ['Example web', 'example-web'], ['Example system', 'example-system']])
const previewStatusKey = name => keys.get(name)
const target = (number = 1, owner = 'example-co', repo = 'shop_backend') =>
  ({ url: `https://github.com/${owner}/${repo}/pull/${number}`, owner, repo, number })
const pr = (headRefOid, commitValue) => ({ state: 'OPEN', headRefOid, commits: { nodes: [{ commit: commitValue }] } })
const reply = (...pulls) => JSON.stringify({
  data: Object.fromEntries(pulls.map((pullRequest, index) => [`p${index}`, { pullRequest }]))
})

function registered() {
  let provider, events
  registerReaders({
    publication: { registerProvider(id) { assert.equal(id, 'github') } },
    pullRequests: { registerStatusProvider(name, callback) {
      assert.equal(name, 'github')
      assert.equal(provider, undefined)
      provider = callback
    } },
    features: { register(id, feature) {
      assert.equal(id, 'github-pr-events')
      events = feature
    } },
    deployments: { helpers: {}, registerVerifier(id) { assert.equal(id, 'github-commit-status') } }
  })
  assert.equal(typeof provider, 'function')
  assert.equal(events.contractVersion, 1)
  return { provider, events }
}
const { provider: read, events: eventsFeature } = registered()
const defaults = {
  targets: [target()],
  trackPreviews: true,
  previewStatusKey,
  onRateLimit() {},
  readGraphql: () => assert.fail('unexpected GraphQL request')
}

async function readOne(pull, options = {}) {
  const result = await read({ ...defaults, readGraphql: async () => reply(pull), ...options })
  return result.get(defaults.targets[0].url)
}

async function previews(commitValue, options) {
  // The parser receives the fields of a GraphQL commit whose oid matched the head.
  const result = await readOne(pr(head, { ...commitValue, oid: head }), options)
  assert.equal(result.headSha, head)
  assert.equal(result.previewUnknown, undefined)
  return result.previews
}

for (const [name, input, state, stateLabel] of [
  ['draft', { state: 'OPEN', isDraft: true, mergeable: 'CONFLICTING' }, 'draft', 'Draft'],
  ['open', { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }, 'open', 'Open'],
  ['conflicting', { state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING' }, 'conflict', 'Merge conflict'],
  ['dirty', { state: 'OPEN', isDraft: false, mergeable: 'UNKNOWN', mergeStateStatus: 'DIRTY' }, 'conflict', 'Merge conflict'],
  ['merged', { state: 'MERGED', merged: true, isDraft: false }, 'merged', 'Merged'],
  ['closed', { state: 'CLOSED', merged: false, isDraft: true }, 'closed', 'Closed']
]) {
  test(`maps a ${name} PR to its badge`, async () => {
    assert.deepEqual(await readOne(input), { state, stateLabel })
  })
}

test('uses GitHub Preview deployments with no status-context matcher for that context', async () => {
  const noMatch = { previewStatusKey: () => undefined }
  assert.deepEqual(await previews(commit([context('pending')]), noMatch), [])
  assert.deepEqual(await previews(commit([context('failure')], [deployment('SUCCESS')]), noMatch), [
    { ...env('ready'), logUrl: genericDeploymentLog }
  ])
})

for (const [name, input, state, url] of [
  ['completed deployment', commit([], [deployment('SUCCESS')]), 'ready', previewUrl],
  ['deployment failure', commit([], [deployment('FAILURE')]), 'failed', undefined],
  ['deployment error', commit([], [deployment('ERROR')]), 'failed', undefined],
  ['status failure', commit([context('failure')]), 'failed', undefined],
  ['status error', commit([context('error')]), 'failed', undefined],
  ['skipped deployment with old URL', commit([], [deployment('INACTIVE', 'Skipped - Not affected')]), 'skipped', undefined],
  ['skipped status', commit([context('success', 'Skipped - Not affected')]), 'skipped', undefined],
  ['active deployment', commit([], [deployment('IN_PROGRESS')]), 'building', undefined],
  ['provider status without deployment', commit([context('pending')]), 'building', undefined],
  ['queued deployment', commit([], [deployment('QUEUED')]), 'queued', undefined],
  ['pending deployment', commit([], [deployment('PENDING')]), 'queued', undefined],
  ['waiting deployment', commit([], [deployment('WAITING')]), 'queued', undefined],
  ['finishing status', commit([context('success')]), 'building', undefined],
  ['superseded deployment', commit([], [deployment('INACTIVE')]), 'not_deployed', undefined],
  ['unknown deployment', commit([], [deployment('UNKNOWN')]), 'not_deployed', undefined],
  ['ready wins over delayed failure status', commit([context('failure')], [deployment('SUCCESS')]), 'ready', previewUrl],
  ['failure wins over queued deployment', commit([context('failure')], [deployment('QUEUED')]), 'failed', undefined],
  ['pending deployment is queued even with pending status', commit([context('pending')], [deployment('PENDING')]), 'queued', undefined],
  ['ready without usable URL remains finishing', commit([], [deployment('SUCCESS', '', 'Preview', 'javascript:alert(1)')]), 'building', undefined]
]) {
  test(`resolves ${name}`, async () => {
    const result = await previews(input)
    assert.equal(result.length, 1)
    const [found] = result
    assert.equal(found.key, '')
    assert.equal(found.environment, 'Preview')
    assert.equal(found.state, state)
    assert.equal(found.url, url)
  })
}

test('joins recognized keys with GitHub Preview names and excludes Production and unrelated statuses', async () => {
  const contexts = [
    context('success', '', 'Example web'),
    context('success', 'Skipped - Not affected', 'Example system'),
    context('pending', '', 'CI')
  ]
  const deployments = [
    deployment('SUCCESS', '', 'Preview - example-web'),
    deployment('INACTIVE', 'Skipped - Not affected', 'Preview – example-system'),
    deployment('SUCCESS', '', 'Production – example-web'),
    deployment('SUCCESS', '', 'Staging')
  ]
  const seen = []
  const result = await previews(commit(contexts, deployments), {
    previewStatusKey(name) {
      seen.push(name)
      return keys.get(name)
    }
  })
  assert.deepEqual(seen, ['Example web', 'Example system', 'CI'])
  assert.deepEqual(result, [
    { ...env('skipped', 'example-system') },
    { ...env('ready', 'example-web'), logUrl }
  ])
})

test('uses the newest deployment and prefers the recognized status log', async () => {
  assert.deepEqual(await previews(commit([context('failure')], [deployment('FAILURE'), deployment('SUCCESS')])), [
    { ...env('failed'), logUrl }
  ])
})

for (const [name, input] of [
  ['undefined signals', undefined],
  ['null signals', null],
  ['absent fields', {}],
  ['null fields', { status: null, deployments: null }],
  ['empty connections', commit()],
  ['non-Preview signals', commit([context('pending', '', 'CI')], [deployment('SUCCESS', '', 'Production')])]
]) {
  test(`ignores ${name}`, async () => assert.deepEqual(await previews(input), []))
}

for (const url of ['javascript:alert(1)', 'file:///fixture/path', 'https://fixture:password@example.com']) {
  test(`rejects unsafe Preview URLs from GitHub (${new URL(url).protocol})`, async () => {
    const failedDeployment = { ...deployment('FAILURE'), latestStatus: { state: 'FAILURE', logUrl: url } }
    assert.deepEqual(await previews(commit([{ ...context('failure'), targetUrl: url }], [failedDeployment])), [env('failed')])
  })
}

test('returns no reads and makes no request for an empty target list', async () => {
  assert.deepEqual(await read({ ...defaults, targets: [] }), new Map())
})

test('batches 20 PRs with no more than four concurrent call slots and retains URL identity', async () => {
  const targets = Array.from({ length: 101 }, (_, index) => target(index + 1))
  const pending = []
  const started = read({
    ...defaults,
    targets,
    readGraphql(query) {
      assert.ok(query.startsWith('query{rateLimit{remaining resetAt} '))
      assert.ok(query.includes('headRefOid commits(last:1)'))
      assert.ok(query.includes('deployments(first:10,orderBy:{field:CREATED_AT,direction:DESC})'))
      const numbers = [...query.matchAll(/p\d+:repository\(owner:"example-co",name:"shop_backend"\)\{pullRequest\(number:(\d+)\)/g)]
        .map(([_match, number]) => Number(number))
      return new Promise(resolve => pending.push({
        numbers,
        finish: () => resolve(reply(...numbers.map(number => number % 2 ? { state: 'OPEN' } : { state: 'MERGED' })))
      }))
    }
  })
  assert.deepEqual(pending.map(item => item.numbers.length), [20, 20, 20, 20])
  pending[2].finish()
  await settle()
  assert.equal(pending.length, 5)
  pending[0].finish()
  await settle()
  assert.deepEqual(pending.map(item => item.numbers.length), [20, 20, 20, 20, 20, 1])
  for (const index of [1, 3, 4, 5]) pending[index].finish()
  const results = await started
  assert.equal(results.size, 101)
  assert.deepEqual(pending.flatMap(item => item.numbers), targets.map(item => item.number))
  for (const { number, url } of targets) {
    assert.deepEqual(results.get(url), number % 2 ? { state: 'open', stateLabel: 'Open' } : { state: 'merged', stateLabel: 'Merged' })
  }
})

test('projects per-alias GraphQL errors and returns the remaining PRs for the requested URLs', async () => {
  const targets = Array.from({ length: 4 }, (_, index) => target(index + 1))
  const result = await read({
    ...defaults,
    targets,
    readGraphql: async () => JSON.stringify({
      errors: [{ message: 'fixture only', path: ['p1', 'pullRequest', 'state'] }],
      data: {
        p0: { pullRequest: pr(head, { ...commit([], [deployment('SUCCESS')]), oid: head }) },
        p1: { pullRequest: { state: 'OPEN' } },
        p2: { pullRequest: null },
        p3: { pullRequest: { state: 'UNRECOGNIZED' } },
        p4: { pullRequest: { state: 'MERGED' } }
      }
    })
  })
  assert.deepEqual([...result], [
    [targets[0].url, { state: 'open', stateLabel: 'Open', headSha: head, previews: [{ ...env('ready'), logUrl: genericDeploymentLog }] }],
    [targets[1].url, { error: 'graphql_error' }],
    [targets[2].url, { error: 'not_found' }],
    [targets[3].url, { error: 'unknown_state' }]
  ])
})

test('treats a pathless GraphQL error as affecting all aliases', async () => {
  const targets = [target(1), target(2)]
  const result = await read({
    ...defaults,
    targets,
    readGraphql: async () => JSON.stringify({
      errors: [{ message: 'fixture-wide error' }],
      data: { p0: { pullRequest: { state: 'OPEN' } }, p1: { pullRequest: { state: 'MERGED' } } }
    })
  })
  assert.deepEqual([...result.values()], [{ error: 'graphql_error' }, { error: 'graphql_error' }])
})

for (const [name, readGraphql] of [
  ['malformed JSON', async () => 'garbled fixture'],
  ['missing data', async () => JSON.stringify({ errors: [{ message: 'unknown request' }] })],
  ['a transport error', async () => { throw new Error('fixture transport details') }]
]) {
  test(`returns a stable failure for ${name}`, async () => {
    const result = await read({ ...defaults, readGraphql })
    assert.deepEqual(result.get(defaults.targets[0].url), { error: 'gh_failed' })
  })
}

test('checks the commit oid against the PR head before reading or reporting its Preview', async () => {
  const targets = [target(1), target(2), target(3), target(4)]
  const result = await read({
    ...defaults,
    targets,
    previewStatusKey: () => assert.fail('must not inspect unrelated head commit status'),
    readGraphql: async () => reply(
      pr(head, { ...commit([context('success')], [deployment('SUCCESS')]), oid: oldHead }),
      pr(head, null),
      { state: 'OPEN' },
      pr(head, { oid: head })
    )
  })
  const opened = { state: 'open', stateLabel: 'Open' }
  assert.deepEqual([...result.values()], [
    { ...opened, previewUnknown: true },
    { ...opened, previewUnknown: true },
    opened,
    { ...opened, headSha: head, previews: [] }
  ])
})

test('leaves Preview query fields and callbacks out when tracking is disabled', async () => {
  const { url } = defaults.targets[0]
  const result = await read({
    ...defaults,
    trackPreviews: false,
    previewStatusKey: () => assert.fail('must not interpret Preview context with tracking disabled'),
    onRateLimit: () => assert.fail('must not report an unrequested rate snapshot'),
    readGraphql: async query => {
      assert.doesNotMatch(query, /rateLimit|headRefOid|commits|deployments/)
      return JSON.stringify({ data: {
        rateLimit: { remaining: 299, resetAt: '2099-01-01T00:00:00Z' },
        p0: { pullRequest: pr(head, { ...commit([context('pending')]), oid: head }) }
      } })
    }
  })
  assert.deepEqual(result.get(url), { state: 'open', stateLabel: 'Open' })
})

test('reports observed budgets and preserves an invalid reset for the host fallback', async () => {
  const estimates = []
  const resetAt = '2099-01-01T00:00:00Z'
  for (const time of [resetAt, 'not a date']) {
    await read({
      ...defaults,
      onRateLimit: observation => estimates.push(observation),
      readGraphql: async () => JSON.stringify({ data: {
        rateLimit: { remaining: 499, resetAt: time },
        p0: { pullRequest: { state: 'OPEN' } }
      } })
    })
  }
  assert.deepEqual(estimates, [{ remaining: 499, resetAt: Date.parse(resetAt) }, { remaining: 499, resetAt: NaN }])
})

for (const [name, readGraphql] of [
  ['raw stdout', async () => 'API rate limit exceeded'],
  ['typed GraphQL error', async () => JSON.stringify({ data: {}, errors: [{ type: 'RATE_LIMITED' }] })],
  ['GraphQL extension error', async () => JSON.stringify({ errors: [{ extensions: { type: 'RATE_LIMITED' } }] })],
  ['GraphQL error message', async () => JSON.stringify({ errors: [{ message: 'Hit rate limit on a fixture' }] })],
  ['host transport', async () => { throw new Error('rate_limited') }],
  ['native command rate limit', async () => { throw Object.assign(new Error('command failed'), { stderr: 'HTTP 429 rate limit private-body' }) }]
]) {
  test(`reports rate limit exhaustion from ${name}`, async () => {
    const budgets = []
    const results = await read({
      ...defaults,
      targets: [target(1), target(2)],
      trackPreviews: name !== 'host transport',
      onRateLimit: update => budgets.push(update),
      readGraphql
    })
    assert.deepEqual(budgets, [null])
    assert.deepEqual([...results.values()], [{ error: 'rate_limited' }, { error: 'rate_limited' }])
  })
}

const PULL = 'https://github.com/example-co/shop_backend/pull/7'
const by = (login, viewer = false) => ({ author: { login }, viewerDidAuthor: viewer })
const eventsReply = (pullRequest, rateLimit = { remaining: 4000, resetAt: '2026-12-11T05:00:00Z' }) =>
  JSON.stringify({ data: { rateLimit, repository: { pullRequest } } })
const reviewedPull = (extraComments = []) => ({
  state: 'OPEN', mergedAt: null, closedAt: null,
  reviewRequests: { nodes: [{ requestedReviewer: { login: 'reviewer' } }, { requestedReviewer: { name: 'platform' } }] },
  reviews: { nodes: [
    { id: 'R1', state: 'COMMENTED', body: '', submittedAt: '2026-12-11T04:31:05Z', ...by('reviewer') },
    { id: 'R2', state: 'CHANGES_REQUESTED', body: 'Please fix', submittedAt: '2026-12-11T04:32:00Z', ...by('reviewer') }
  ] },
  comments: { nodes: [
    { id: 'C1', publishedAt: '2026-12-11T04:23:40Z', body: 'What comes next?', ...by('reviewer') },
    { id: 'C2', publishedAt: '2026-12-11T04:40:00Z', body: 'Answered', ...by('author', true) },
    ...extraComments
  ] },
  reviewThreads: { nodes: [{ id: 'T1', path: 'main.tf', line: 152, comments: { nodes: [
    // Drafted earlier, published with the review: publishedAt orders it.
    { id: 'RC1', createdAt: '2026-12-11T04:10:00Z', publishedAt: '2026-12-11T04:31:05Z', line: null, originalLine: 150, replyTo: null, body: 'Why not?', ...by('reviewer') }
  ] } }] }
})
const readEvents = (pull, cursor = null, options = {}) =>
  eventsFeature.readEvents({ url: PULL, cursor, onRateLimit() {}, readGraphql: async () => eventsReply(pull), ...options })

test('reads pull request events after the cursor, oldest first, and moves the cursor past them', async () => {
  const queries = [], budgets = []
  const first = await readEvents(reviewedPull(), null, { onRateLimit: budget => budgets.push(budget), readGraphql: async query => { queries.push(query); return eventsReply(reviewedPull()) } })
  assert.match(queries[0], /repository\(owner:"example-co",name:"shop_backend"\)\{pullRequest\(number:7\)/)
  assert.deepEqual(budgets, [{ remaining: 4000, resetAt: Date.parse('2026-12-11T05:00:00Z') }])
  assert.deepEqual(first.waitingOn, ['reviewer', 'platform'])
  assert.deepEqual(first.events.map(({ id, kind, byViewer }) => [id, kind, byViewer]), [
    ['C1', 'comment', false], ['RC1', 'review_comment', false], ['R2', 'review', false], ['C2', 'comment', true]
  ])
  assert.deepEqual(first.events[1], {
    id: 'RC1', kind: 'review_comment', at: '2026-12-11T04:31:05Z', author: 'reviewer', byViewer: false, body: 'Why not?',
    url: null, path: 'main.tf', line: 150, threadId: 'T1', replyTo: null
  })
  assert.deepEqual((await readEvents(reviewedPull(), first.cursor)).events, [])
  const sameInstant = { id: 'C3', publishedAt: '2026-12-11T04:40:00Z', body: 'Same second', ...by('reviewer') }
  const later = await readEvents(reviewedPull([sameInstant]), first.cursor)
  assert.deepEqual(later.events.map(event => event.id), ['C3'])
  assert.deepEqual((await readEvents(reviewedPull([sameInstant]), later.cursor)).events, [])
})

for (const [name, change, expected] of [
  ['merge', { state: 'MERGED', mergedAt: '2026-12-12T01:00:00Z', closedAt: '2026-12-12T01:00:00Z' }, ['merged:2026-12-12T01:00:00Z', 'merged']],
  ['close', { state: 'CLOSED', closedAt: '2026-12-12T02:00:00Z' }, ['closed:2026-12-12T02:00:00Z', 'closed']]
]) {
  test(`reports a ${name} once`, async () => {
    const quiet = await readEvents(reviewedPull())
    const ended = await readEvents({ ...reviewedPull(), ...change }, quiet.cursor)
    assert.deepEqual(ended.events.map(event => [event.id, event.kind]), [expected])
    assert.deepEqual((await readEvents({ ...reviewedPull(), ...change }, ended.cursor)).events, [])
  })
}

for (const [name, readGraphql, error] of [
  ['a rate limit', async () => { throw Object.assign(new Error('command failed'), { stderr: 'HTTP 403 rate limit' }) }, 'rate_limited'],
  ['a missing pull request', async () => eventsReply(null), 'not_found']
]) {
  test(`fails the events read on ${name}`, async () => {
    const budgets = []
    await assert.rejects(readEvents(null, null, { readGraphql, onRateLimit: budget => budgets.push(budget) }), { message: error })
    assert.equal(budgets.includes(null), error === 'rate_limited')
  })
}

test('refuses a target that is not a GitHub pull request URL', async () => {
  await assert.rejects(eventsFeature.readEvents({ url: 'https://github.com/a/b/issues/1', cursor: null, onRateLimit() {}, readGraphql: () => assert.fail('no read') }), { message: 'invalid_target' })
})
