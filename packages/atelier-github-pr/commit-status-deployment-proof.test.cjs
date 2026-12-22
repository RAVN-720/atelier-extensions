'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { registerReaders } = require('./index.cjs')

class InvalidDeployment extends Error {}
class PendingDeployment extends Error {}
class DeploymentTransportError extends Error {
  constructor(message, rateLimited, retryAfterMs) {
    super(message)
    this.rateLimited = rateLimited
    this.retryAfterMs = retryAfterMs
  }
}

const helpers = {
  InvalidDeployment, PendingDeployment, DeploymentTransportError,
  canonicalGithubRepo(value) {
    const url = new URL(value)
    return url.hostname === 'github.com' ? ('github.com' + url.pathname).toLowerCase() : null
  },
  parseHttpsUrl(value) {
    try {
      const url = new URL(String(value))
      return url.protocol === 'https:' && !url.username && !url.password ? url : null
    } catch { return null }
  }
}

function registeredVerifier() {
  let verifier
  registerReaders({
    publication: { registerProvider() {} },
    pullRequests: { registerStatusProvider() {} },
    features: { register() {} },
    deployments: {
      helpers,
      registerVerifier(id, implementation) {
        assert.equal(id, 'github-commit-status')
        assert.equal(verifier, undefined)
        verifier = implementation
      }
    }
  })
  assert.ok(verifier)
  return verifier
}

const verifier = registeredVerifier()
const sha = digit => digit.repeat(40)
const merged = sha('a')
const later = sha('b')
const unrelated = sha('c')
const newerApp = sha('d')
const releaseOid = sha('e')
const bumpOid = sha('f')
const mergedAt = '2026-12-01T00:00:00Z'
const laterAt = '2026-12-02T00:00:00Z'
const workflow = 'https://app.circleci.com/pipelines/github/example/infra/1/workflows/w'
const directContext = 'ci/circleci: apply-staging-all'
const releaseContext = 'ci/circleci: apply-staging-application'
// A status entry for one context, or for both declared contexts by default.
const status = (state, id = 'SC_' + state, contexts = [directContext, releaseContext]) => ({ status: { contexts: [contexts].flat().map(context => ({
  id, context, state, targetUrl: workflow, description: '', createdAt: laterAt
})) } })
const node = (oid, committedDate, extra = {}, message = 'change') => ({
  oid, committedDate, message, url: `https://github.com/example/repo/commit/${oid}`, status: null, ...extra
})
const reply = (source, history) => JSON.stringify({ data: {
  source: { object: source },
  target: { ref: { target: { history: { nodes: history } } }, defaultBranchRef: { target: { history: { nodes: history } } } }
} })

const direct = { provider: 'github-commit-status', label: 'staging-all', metadata: { identity: { statusContext: directContext } } }
const release = { provider: 'github-commit-status', label: 'staging-application', metadata: { identity: {
  statusContext: releaseContext, repository: 'example/infra', releaseCommit: 'contains-merged-sha'
} } }

function memoryCache() {
  const pages = new Map()
  return { pages, read: key => structuredClone(pages.get(key)), write: (key, page) => pages.set(key, structuredClone(page)) }
}

function fixture({ target = direct, targets = [target], canonicalRepo = 'github.com/example/infra', proof: overrides = {}, cache = memoryCache(), graphql, compare = {}, runError } = {}) {
  const calls = []
  const counted = { requests: 0 }
  const proof = { repo: '/repo', canonicalRepo, defaultBranch: 'master', kind: 'pull_request', commit: merged, reviewedCommit: sha('1'),
    pullRequestUrl: `https://${canonicalRepo}/pull/1`, publicationMethod: 'pull_request', targetDigest: 'x', ...overrides }
  return { calls, counted, cache, input: {
    proof, targets: structuredClone(targets), options: { env: {} }, signal: new AbortController().signal, cache,
    publication: { repository: canonicalRepo, reviewedCommit: proof.reviewedCommit, pullRequestUrl: proof.pullRequestUrl },
    countRequest() { counted.requests++ }, api() { throw new Error('unused') }, list() { throw new Error('unused') },
    async run(repo, program, args, scope) {
      calls.push(args)
      assert.equal(repo, '/repo')
      assert.equal(program, 'gh')
      assert.equal(scope, canonicalRepo)
      if (runError) throw runError
      if (args[1] === 'graphql') return graphql(args)
      const match = /^repos\/([^/]+\/[^/]+)\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(args[1])
      assert.ok(match, args[1])
      const result = compare[`${match[1]}:${match[3]}`]
      if (result === undefined) throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { code: 1, stderr: 'gh: Not Found (HTTP 404)' })
      return result + '\n'
    }
  } }
}

const variables = args => Object.fromEntries(args.flatMap((arg, index) => args[index - 1] === '-f' && !arg.startsWith('query=') ? [arg.split(/=(.*)/s).slice(0, 2)] : []))

test('direct: success status on the merged commit is evidence', async () => {
  const { input, calls } = fixture({ graphql: args => {
    assert.deepEqual(variables(args), { owner: 'example', name: 'infra', sourceOwner: 'example', sourceName: 'infra', oid: merged, ref: 'refs/heads/master' })
    assert.match(args.find(arg => arg.startsWith('query=')), /ref\(qualifiedName:\$ref\)/)
    return reply(node(merged, mergedAt, status('SUCCESS', 'SC_1')), [node(merged, mergedAt, status('SUCCESS', 'SC_1'))])
  } })
  const { evidence, pending, manual } = await verifier.verifyTargets(input)
  assert.deepEqual([pending, manual], [[], []])
  assert.equal(calls.length, 1)
  assert.deepEqual(evidence, [{
    repository: 'github.com/example/infra', reviewedCommit: sha('1'), pullRequestUrl: 'https://github.com/example/infra/pull/1',
    provider: 'github-commit-status', label: 'staging-all', status: 'success',
    identity: { context: 'ci/circleci: apply-staging-all', environment: 'staging-all', creator: 'github-commit-status', project: 'github.com/example/infra' },
    deploymentId: merged, deploymentStatusId: 'SC_1', statusId: 'SC_1', commit: merged, liveCommit: merged,
    statusRepository: 'github.com/example/infra', statusCommit: merged, statusCommitUrl: `https://github.com/example/repo/commit/${merged}`,
    statusUrl: workflow, statusCreatedAt: laterAt
  }])
})

test('direct: a later default-branch commit that contains the merge proves it', async () => {
  const { input, calls } = fixture({
    graphql: () => reply(node(merged, mergedAt, status('FAILURE')), [
      node(unrelated, laterAt, status('SUCCESS', 'SC_c')), node(later, laterAt, status('SUCCESS', 'SC_b')), node(merged, mergedAt, status('FAILURE'))
    ]),
    compare: { [`example/infra:${unrelated}`]: 'diverged', [`example/infra:${later}`]: 'ahead' }
  })
  const { evidence } = await verifier.verifyTargets(input)
  assert.equal(evidence[0].statusCommit, later)
  assert.equal(evidence[0].statusId, 'SC_b')
  assert.equal(evidence[0].commit, merged)
  assert.deepEqual(calls.slice(1).map(args => args[1]), [`repos/example/infra/compare/${merged}...${unrelated}`, `repos/example/infra/compare/${merged}...${later}`])
})

test('release: success on the release commit naming the merged SHA is evidence', async () => {
  const { input } = fixture({ target: release, canonicalRepo: 'github.com/example/app', graphql: args => {
    assert.deepEqual(variables(args), { owner: 'example', name: 'infra', sourceOwner: 'example', sourceName: 'app', oid: merged })
    assert.match(args.find(arg => arg.startsWith('query=')), /defaultBranchRef/)
    return reply(node(merged, mergedAt), [
      node(sha('9'), laterAt, {}, `release(alpha): bump app_version to ${merged}`),
      node(releaseOid, laterAt, status('SUCCESS', 'SC_r'), `release(staging): bump app_version to ${merged}`)
    ])
  } })
  const { evidence } = await verifier.verifyTargets(input)
  assert.equal(evidence[0].releaseCommit, releaseOid)
  assert.equal(evidence[0].liveCommit, merged)
  assert.equal(evidence[0].repository, 'github.com/example/app')
  assert.deepEqual(evidence[0].identity.project, 'github.com/example/infra')
})

test('release: a later bump of a newer version that contains the merge proves it', async () => {
  const { input, calls } = fixture({ target: release, canonicalRepo: 'github.com/example/app',
    graphql: () => reply(node(merged, mergedAt), [
      node(sha('8'), laterAt, status('SUCCESS'), `release(staging): bump frontend_version to ${unrelated}`),
      node(bumpOid, laterAt, status('SUCCESS', 'SC_f'), `release(staging): bump app_version to ${newerApp}`),
      node(releaseOid, laterAt, status('FAILURE'), `release(staging): bump app_version to ${merged}`)
    ]),
    compare: { [`example/app:${newerApp}`]: 'ahead' } })
  const { evidence } = await verifier.verifyTargets(input)
  assert.equal(evidence[0].releaseCommit, bumpOid)
  assert.equal(evidence[0].liveCommit, newerApp)
  assert.deepEqual(calls.slice(1).map(args => args[1]), [`repos/example/app/compare/${merged}...${newerApp}`])
})

// Review fix 1: the newest containing commit with the status decides, even
// when an older one succeeded.
for (const [description, failing, options] of [
  ['direct: a newer containing failure beats an older success on the merged commit', later, {
    graphql: () => reply(node(merged, mergedAt, status('SUCCESS')), [node(later, laterAt, status('FAILURE')), node(merged, mergedAt, status('SUCCESS'))]),
    compare: { [`example/infra:${later}`]: 'ahead' }
  }],
  ['release: a newer containing bump failure beats an older release success', bumpOid, { target: release, canonicalRepo: 'github.com/example/app',
    graphql: () => reply(node(merged, mergedAt), [
      node(bumpOid, laterAt, status('FAILURE'), `release(staging): bump app_version to ${newerApp}`),
      node(releaseOid, laterAt, status('SUCCESS'), `release(staging): bump app_version to ${merged}`)
    ]),
    compare: { [`example/app:${newerApp}`]: 'ahead' } }]
]) {
  test(`${description}`, async () => {
    const { input } = fixture(options)
    await assert.rejects(verifier.verifyTargets(input), error => error instanceof InvalidDeployment && error.message.includes(`@${failing.slice(0, 7)}`))
  })
}

// Review fix 2: later bumps follow the release line that reports this
// target's context, not the oldest commit naming the SHA (an alpha line).
test('release: the template comes from the release line with this status context', async () => {
  const { input } = fixture({ target: release, canonicalRepo: 'github.com/example/app',
    graphql: () => reply(node(merged, mergedAt), [
      node(bumpOid, laterAt, status('SUCCESS', 'SC_s', releaseContext), `release(staging): bump app_version to ${newerApp}`),
      node(releaseOid, laterAt, status('FAILURE', 'SC_x', releaseContext), `release(staging): bump app_version to ${merged}`),
      node(sha('9'), laterAt, status('SUCCESS', 'SC_a', 'ci/circleci: apply-alpha-application'), `release(alpha): bump app_version to ${merged}`)
    ]),
    compare: { [`example/app:${newerApp}`]: 'ahead' } })
  const { evidence } = await verifier.verifyTargets(input)
  assert.equal(evidence[0].releaseCommit, bumpOid)
  assert.equal(evidence[0].statusId, 'SC_s')
})

// Review fix 3: direct statuses are read on the branch the PR merged into.
for (const [description, proof, ref] of [
  ['the PR target branch', { targetBranch: 'release/v2' }, 'refs/heads/release/v2'],
  ['the default branch when the target branch is unknown', { targetBranch: undefined, defaultBranch: 'main' }, 'refs/heads/main']
]) {
  test(`direct: history is read on ${description}`, async () => {
    const { input } = fixture({ proof, graphql: args => {
      assert.equal(variables(args).ref, ref)
      return reply(node(merged, mergedAt, status('SUCCESS')), [node(merged, mergedAt, status('SUCCESS'))])
    } })
    assert.equal((await verifier.verifyTargets(input)).evidence.length, 1)
  })
}

test('direct: a missing target branch ref is an invalid deployment', async () => {
  const body = JSON.stringify({ data: { source: { object: node(merged, mergedAt) }, target: { ref: null } } })
  const { input } = fixture({ proof: { targetBranch: 'gone' }, graphql: () => body })
  await assert.rejects(verifier.verifyTargets(input), error => error instanceof InvalidDeployment && error.message.includes('gone'))
})

for (const branch of ['-x', 'a..b', 'a b', 'feature/', null]) {
  test(`direct: target branch ${JSON.stringify(branch)} is rejected before any GitHub request`, async () => {
    const { input, calls } = fixture({ proof: { targetBranch: branch ?? undefined, defaultBranch: branch }, graphql: () => assert.fail('no request expected') })
    await assert.rejects(verifier.verifyTargets(input), InvalidDeployment)
    assert.equal(calls.length, 0)
  })
}

// Review fix 4: ten targets on one branch share one history read and the
// containment checks, stay under the request cap, and resume from the cache.
test('ten targets share one branch read and resume containment from the cache', async () => {
  const contexts = Array.from({ length: 10 }, (_, index) => `ci/circleci: apply-${index}`)
  const targets = contexts.map((statusContext, index) => ({ provider: 'github-commit-status', label: `env-${index}`, metadata: { identity: { statusContext } } }))
  const newer = Array.from({ length: 19 }, (_, index) => (index + 1).toString(16).padStart(40, '0'))
  const history = [...newer.map(oid => node(oid, laterAt, status('SUCCESS', 'SC_n', contexts))), node(merged, mergedAt, status('SUCCESS', 'SC_m', contexts))]
  const compare = Object.fromEntries(newer.map(oid => [`example/infra:${oid}`, 'diverged']))
  const cache = memoryCache()
  const probe = () => fixture({ targets, cache, graphql: () => reply(history[history.length - 1], history), compare })

  const first = probe()
  const pending = await verifier.verifyTargets(first.input)
  assert.ok(first.calls.length <= 14, `first probe used ${first.calls.length}`)
  assert.equal(first.counted.requests, first.calls.length)
  assert.equal(first.calls.filter(args => args[1] === 'graphql').length, 1)
  assert.deepEqual([pending.evidence.length, pending.pending.length], [0, 10])

  const second = probe()
  const done = await verifier.verifyTargets(second.input)
  assert.ok(second.calls.length <= 14, `second probe used ${second.calls.length}`)
  assert.equal(second.calls.filter(args => args[1] === 'graphql').length, 1)
  assert.deepEqual(done.evidence.map(item => [item.label, item.statusCommit]), targets.map(target => [target.label, merged]))
  // Every containment check ran exactly once across both probes.
  const compared = [...first.calls, ...second.calls].filter(args => args[1] !== 'graphql').map(args => args[1])
  assert.equal(compared.length, newer.length)
  assert.equal(new Set(compared).size, newer.length)
})

// Review fix 5: GraphQL errors are classified before data is read.
const graphqlFailure = body => () => { throw Object.assign(new Error('gh: GraphQL error'), { code: 1, stderr: 'gh: GraphQL error', stdout: JSON.stringify(body) }) }
for (const [description, graphql, ErrorType] of [
  ['data null with an INTERNAL error', graphqlFailure({ data: null, errors: [{ type: 'INTERNAL', message: 'Something went wrong' }] }), DeploymentTransportError],
  ['data null without errors', () => JSON.stringify({ data: null }), DeploymentTransportError],
  ['a SERVICE_UNAVAILABLE error beside partial data', graphqlFailure({ data: { source: { object: node(merged, mergedAt) }, target: null }, errors: [{ type: 'SERVICE_UNAVAILABLE', path: ['target'] }] }), DeploymentTransportError],
  ['a timeout message without a type', graphqlFailure({ data: null, errors: [{ message: 'Timeout on validation of query' }] }), DeploymentTransportError],
  ['a RATE_LIMITED error', graphqlFailure({ data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }), DeploymentTransportError],
  ['a NOT_FOUND error on the merged repository', graphqlFailure({ data: { source: null, target: null }, errors: [{ type: 'NOT_FOUND', path: ['source'] }] }), InvalidDeployment],
  ['a FORBIDDEN error', graphqlFailure({ data: null, errors: [{ type: 'FORBIDDEN', path: ['target'] }] }), InvalidDeployment]
]) {
  test(`GraphQL ${description} maps to ${ErrorType.name}`, async () => {
    const { input } = fixture({ graphql })
    await assert.rejects(verifier.verifyTargets(input), ErrorType)
  })
}

for (const [description, options] of [
  ['direct: the apply job awaits approval', { graphql: () => reply(node(merged, mergedAt), [node(merged, mergedAt)]) }],
  ['direct: the apply job is running', { graphql: () => reply(node(merged, mergedAt, status('PENDING')), [node(merged, mergedAt, status('PENDING'))]) }],
  ['direct: a newer containing commit retries after a failure', {
    graphql: () => reply(node(merged, mergedAt, status('FAILURE')), [node(later, laterAt, status('PENDING')), node(merged, mergedAt, status('FAILURE'))]),
    compare: { [`example/infra:${later}`]: 'ahead' }
  }],
  ['release: no release commit yet', { target: release, canonicalRepo: 'github.com/example/app',
    graphql: () => reply(node(merged, mergedAt), [node(bumpOid, laterAt, {}, `release(staging): bump app_version to ${unrelated}`)]) }],
  ['release: the release commit awaits approval', { target: release, canonicalRepo: 'github.com/example/app',
    graphql: () => reply(node(merged, mergedAt), [node(releaseOid, laterAt, {}, `release(staging): bump app_version to ${merged}`)]) }]
]) {
  test(`${description} is pending`, async () => {
    const { input } = fixture(options)
    const outcome = await verifier.verifyTargets(input)
    assert.deepEqual(outcome.evidence, [])
    assert.equal(outcome.pending.length, 1)
    assert.equal(outcome.pending[0].label, input.targets[0].label)
    assert.equal(outcome.pending[0].provider, 'github-commit-status')
  })
}

for (const [description, options] of [
  ['direct: failure on the merged commit', { graphql: () => reply(node(merged, mergedAt, status('FAILURE')), [node(merged, mergedAt, status('FAILURE'))]) }],
  ['direct: error on the merged commit with an unrelated later success', {
    graphql: () => reply(node(merged, mergedAt, status('ERROR')), [node(unrelated, laterAt, status('SUCCESS')), node(merged, mergedAt, status('ERROR'))]),
    compare: { [`example/infra:${unrelated}`]: 'diverged' }
  }],
  ['release: failure on the release commit', { target: release, canonicalRepo: 'github.com/example/app',
    graphql: () => reply(node(merged, mergedAt), [node(releaseOid, laterAt, status('FAILURE'), `release(staging): bump app_version to ${merged}`)]) }]
]) {
  test(`${description} is an invalid deployment naming the job and link`, async () => {
    const { input } = fixture(options)
    await assert.rejects(verifier.verifyTargets(input), error => error instanceof InvalidDeployment
      && error.message.includes(input.targets[0].metadata.identity.statusContext) && error.message.includes(workflow))
  })
}

for (const [description, identity] of [
  ['missing identity', undefined],
  ['the core-reserved context key', { context: 'ci/circleci: apply' }],
  ['an empty status context', { statusContext: ' ' }],
  ['a control character in the context', { statusContext: 'apply\n-f' }],
  ['an unknown key', { statusContext: 'apply', branch: 'main' }],
  ['a repository that is not owner/name', { statusContext: 'apply', repository: '../infra' }],
  ['a repository with an option prefix', { statusContext: 'apply', repository: '-X/infra' }],
  ['an unknown release mode', { statusContext: 'apply', repository: 'example/infra', releaseCommit: 'latest' }],
  ['release mode without a repository', { statusContext: 'apply', releaseCommit: 'contains-merged-sha' }],
  ['direct mode on another repository', { statusContext: 'apply', repository: 'example/other' }],
  ['release mode on the merged repository', { statusContext: 'apply', repository: 'example/infra', releaseCommit: 'contains-merged-sha' }]
]) {
  test(`declaration with ${description} is rejected before any GitHub request`, async () => {
    const target = { provider: 'github-commit-status', label: 'bad', ...(identity ? { metadata: { identity } } : {}) }
    const { input, calls } = fixture({ target, graphql: () => assert.fail('no request expected') })
    await assert.rejects(verifier.verifyTargets(input), InvalidDeployment)
    assert.equal(calls.length, 0)
  })
}

test('review rejects a bad declaration and accepts a valid one', async () => {
  await assert.rejects(verifier.reviewTarget({ target: { provider: 'github-commit-status', label: 'x', metadata: { identity: { context: 'a' } } } }), InvalidDeployment)
  await verifier.reviewTarget({ target: release })
  await verifier.reviewTarget({ target: direct })
})

for (const [description, error, ErrorType] of [
  ['rate limit', Object.assign(new Error('x'), { code: 1, stderr: 'API rate limit exceeded' }), DeploymentTransportError],
  ['missing access', Object.assign(new Error('x'), { code: 1, stderr: 'HTTP 401: Bad credentials' }), InvalidDeployment],
  ['other process failure', Object.assign(new Error('x'), { code: 1, stderr: 'connection reset' }), DeploymentTransportError],
  ['host pending error', new PendingDeployment('cap'), PendingDeployment]
]) {
  test(`gh ${description} maps to ${ErrorType.name}`, async () => {
    const { input } = fixture({ runError: error })
    await assert.rejects(verifier.verifyTargets(input), ErrorType)
  })
}

test('an unreadable status repository is an invalid deployment', async () => {
  const body = JSON.stringify({ data: { source: { object: node(merged, mergedAt) }, target: null }, errors: [{ type: 'NOT_FOUND', path: ['target'] }] })
  const { input } = fixture({ target: release, canonicalRepo: 'github.com/example/app',
    runError: Object.assign(new Error('gh: Could not resolve'), { code: 1, stderr: 'gh: Could not resolve', stdout: body }) })
  await assert.rejects(verifier.verifyTargets(input), error => error instanceof InvalidDeployment && error.message.includes('example/infra'))
})

test('binding: direct targets bind to their repository, release targets to the one other PR', async () => {
  const proofs = [{ canonicalRepo: 'github.com/example/app' }, { canonicalRepo: 'github.com/example/infra' }]
  assert.equal(verifier.bindingUsesCommitStatuses, false)
  assert.equal(await verifier.bindTarget({ target: { ...direct, metadata: { identity: { statusContext: 'apply', repository: 'Example/Infra' } } }, proofs }), 1)
  assert.equal(await verifier.bindTarget({ target: release, proofs }), 0)
  assert.equal(await verifier.bindTarget({ target: direct, proofs: [proofs[1]] }), 0)
  await assert.rejects(verifier.bindTarget({ target: direct, proofs }), InvalidDeployment)
  await assert.rejects(verifier.bindTarget({ target: release, proofs: [...proofs, { canonicalRepo: 'github.com/example/web' }] }), InvalidDeployment)
})
