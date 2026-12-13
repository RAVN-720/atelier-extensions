'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { activate } = require('./index.cjs')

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
  const result = activate({
    deployments: {
      helpers,
      registerVerifier(id, implementation) {
        assert.equal(id, 'railway')
        assert.equal(verifier, undefined)
        verifier = implementation
      }
    }
  })
  assert.equal(result, undefined)
  assert.ok(verifier)
  return verifier
}

function uuid(suffix) {
  return '00000000-0000-4000-8000-' + String(suffix).padStart(12, '0')
}

const commit = 'b'.repeat(40)
const reviewedCommit = 'a'.repeat(40)
const liveCommit = 'c'.repeat(40)
const buildingCommit = 'd'.repeat(40)
const repository = 'github.com/example/app'
const pullRequestUrl = 'https://github.com/example/app/pull/1'
const projectId = uuid(1)
const serviceId = uuid(2)
const environmentId = uuid(3)
const publishedId = uuid(4)
const activeId = uuid(5)
const buildingId = uuid(6)
const otherId = uuid(7)
const timestamp = '2026-01-02T00:00:00Z'
const targetUrl = 'https://example.up.railway.app'
const identity = {
  context: 'web - project', environment: 'web / production', creator: 'railway-app[bot]',
  project: projectId, service: serviceId, environmentId
}
const matchingStatus = {
  id: 5,
  state: 'success',
  context: identity.context,
  description: 'Success - ' + new URL(targetUrl).hostname,
  target_url: 'https://railway.com/project/' + projectId + '/service/' + serviceId + '?id=' + publishedId + '&environmentId=' + environmentId,
  created_at: timestamp
}
const historicalSuccess = { id: 8, state: 'success', created_at: timestamp }
const inactive = { id: 9, state: 'inactive', created_at: '2026-01-03T00:00:00Z' }

function fixture() {
  const verifier = registeredVerifier()
  const proof = { repo: '/app', canonicalRepo: repository, defaultBranch: 'main', targetBranch: 'main', commit, reviewedCommit, pullRequestUrl }
  const target = { provider: 'railway', label: 'Production site', url: targetUrl }
  const active = { id: activeId, projectId, serviceId, environmentId, status: 'SUCCESS', createdAt: timestamp,
    meta: { repo: 'Example/App', branch: 'main', commitHash: liveCommit } }
  const publication = {
    ...active, id: publishedId, status: 'REMOVED', meta: { ...active.meta, commitHash: commit }
  }
  const pending = { edges: [], pageInfo: { hasNextPage: false } }
  const instance = { serviceId, environmentId, activeDeployments: [active] }
  const f = {
    proof, target, active, publication, pending, instance,
    statuses: [{ ...matchingStatus }],
    deployments: [{ id: 6, sha: commit, environment: identity.environment, creator: { login: identity.creator }, payload: { environmentId }, created_at: timestamp }],
    hist: { 6: [{ ...historicalSuccess }] },
    calls: [],
    reads: 0,
    listRequests: [],
    cliResponse: () => JSON.stringify({ data: { deployment: publication, deployments: pending, serviceInstance: instance } }),
    ancestry: async () => ''
  }
  const context = {
    proof, publication: { repository, reviewedCommit, pullRequestUrl }, targets: [target],
    signal: new AbortController().signal,
    options: { reserveRemote() { assert.fail('CLI must reserve through run') } },
    countRequest: () => { f.reads++ },
    api: async () => assert.fail('Unexpected GitHub detail request'),
    list: async path => {
      f.listRequests.push(path)
      if (path === 'commits/' + commit + '/statuses') return f.statuses
      if (path === 'deployments?sha=' + commit) return f.deployments
      return f.hist[path.split('/')[1]] ?? assert.fail('Unexpected list request ' + path)
    },
    run: async (repo, program, args, scope, options) => {
      f.calls.push({ repo, program, args, scope, options })
      if (program === 'railway') return f.cliResponse()
      assert.deepEqual([repo, program, ...args.slice(0, 3)], ['/app', 'git', 'merge-base', '--is-ancestor', commit])
      return f.ancestry(args[3])
    }
  }
  return Object.assign(f, {
    context,
    verify: () => verifier.verifyTargets(context),
    bind: statuses => verifier.bindTarget({ target, statuses }),
    supersede() {
      f.hist[6].push({ ...inactive })
      return f
    },
    newerBuild(changes = {}) {
      f.ancestry = async candidate => {
        if (candidate === liveCommit) throw Object.assign(new Error('ancestry'), { code: 1 })
      }
      f.pending.edges.push({ node: {
        ...f.active, id: buildingId, status: 'BUILDING', createdAt: inactive.created_at,
        meta: { ...f.active.meta, commitHash: buildingCommit }, ...changes
      } })
      return f.pending.edges[0].node
    }
  })
}

test('verifies exact Railway GitHub status and its latest deployment receipt', async () => {
  const f = fixture()
  f.proof.defaultBranch = f.proof.targetBranch = 'master'
  const [result] = await f.verify()
  assert.deepEqual(result, {
    repository, reviewedCommit, pullRequestUrl, provider: 'railway', label: f.target.label,
    identity, deploymentId: 6, deploymentStatusId: historicalSuccess.id, statusId: matchingStatus.id,
    commit, status: 'success', liveCommit: commit, url: targetUrl
  })
  assert.deepEqual(f.listRequests, ['commits/' + commit + '/statuses', 'deployments?sha=' + commit, 'deployments/6/statuses'])
  assert.deepEqual(f.calls, [])
})

test('accepts railway.app statuses and binds explicit identity when no public URL is configured', async () => {
  const f = fixture()
  f.statuses[0].target_url = f.statuses[0].target_url.replace('railway.com', 'railway.app')
  f.statuses[0].description = ''
  f.target.identity = identity
  delete f.target.url
  const [result] = await f.verify()
  assert.equal(result.status, 'success')
  assert.equal(result.url, undefined)
})

test('rejects non-default branches before any remote read', async () => {
  const f = fixture()
  f.proof.targetBranch = 'preview'
  await assert.rejects(f.verify(), InvalidDeployment)
  assert.deepEqual(f.listRequests, [])
})

for (const [description, mutate, ErrorType] of [
  ['no status yet', f => { f.statuses = [] }, PendingDeployment],
  ['pending status without final hostname', f => { Object.assign(f.statuses[0], { state: 'pending', description: 'Deploying' }) }, PendingDeployment],
  ['a different service hostname', f => { f.statuses[0].description = 'Success - other.railway.app' }, InvalidDeployment],
  ['two candidate services', f => { f.statuses.push({ ...matchingStatus, id: 6, target_url: matchingStatus.target_url.replace(serviceId, otherId) }) }, InvalidDeployment],
  ['newer same context without identity', f => { f.statuses.push({ ...matchingStatus, id: 6, target_url: 'https://example.com/status' }) }, InvalidDeployment],
  ['latest commit status failed', f => { f.statuses.push({ ...matchingStatus, id: 6, state: 'failure' }) }, InvalidDeployment],
  ['no receipt yet', f => { f.hist[6] = [] }, PendingDeployment],
  ['latest receipt failed', f => { f.hist[6].push({ ...historicalSuccess, id: 9, state: 'failure' }) }, InvalidDeployment],
  ['no deployment while status pending', f => { f.deployments = []; f.statuses[0].state = 'pending' }, PendingDeployment],
  ['wrong deployment SHA', f => { f.deployments[0].sha = reviewedCommit }, InvalidDeployment],
  ['wrong deployment environment', f => { f.deployments[0].environment = 'web / preview' }, InvalidDeployment],
  ['wrong deployment creator', f => { f.deployments[0].creator.login = 'other[bot]' }, InvalidDeployment],
  ['wrong deployment environment ID', f => { f.deployments[0].payload.environmentId = otherId }, InvalidDeployment]
]) {
  test('classifies ' + description, async () => {
    const f = fixture()
    mutate(f)
    await assert.rejects(f.verify(), ErrorType)
    assert.deepEqual(f.calls, [])
  })
}

test('uses the newest deployment and waits rather than falling back to an older receipt', async () => {
  const f = fixture()
  f.deployments.push({ ...f.deployments[0], id: 7 })
  f.hist[7] = [{ ...historicalSuccess, state: 'in_progress' }]
  const [result] = await f.verify()
  assert.equal(result.deploymentId, 7)
  assert.equal(result.status, 'pending')
  assert.equal(result.liveCommit, undefined)
  assert.ok(!f.listRequests.includes('deployments/6/statuses'))
})

test('requires one matching repository for companion targets', async () => {
  const f = fixture()
  assert.equal(await f.bind([[], f.statuses]), 1)
  await assert.rejects(f.bind([f.statuses, f.statuses]), InvalidDeployment)
  await assert.rejects(f.bind([[], []]), PendingDeployment)
  await assert.rejects(f.bind([[{ ...matchingStatus, description: 'Success - other.railway.app' }], []]), InvalidDeployment)
  await assert.rejects(f.bind([[{ ...matchingStatus, description: 'Waiting', state: 'pending' }], []]), PendingDeployment)
})

function missingPublication() {
  const f = fixture()
  const creator = { login: identity.creator }
  const environment = { id: environmentId, projectId, name: 'production' }
  const liveStatus = { ...matchingStatus, creator, target_url: matchingStatus.target_url.replace(publishedId, activeId) }
  const liveReceipt = { ...historicalSuccess, creator }
  const live = { ...f.deployments[0], sha: liveCommit }
  // The most recently created GitHub deployment is not the active one.
  const newerStatus = { ...matchingStatus, creator }
  const recent = [{ ...live, id: 7, sha: reviewedCommit }, live]
  f.statuses = [{ context: 'Vercel', state: 'success', target_url: 'https://vercel.com/example/app' }]
  f.deployments = [{ id: 1, sha: commit, creator: { login: 'vercel[bot]' }, environment: 'Production' }]
  f.hist[6] = [liveReceipt]
  const list = f.context.list
  const statuses = [liveStatus]
  f.context.list = async path => {
    if (path === 'deployments') return recent
    if (path === 'commits/' + reviewedCommit + '/statuses') return [newerStatus]
    if (path === 'commits/' + liveCommit + '/statuses') return statuses
    if (path === 'deployments?sha=' + liveCommit) return [live]
    return list(path)
  }
  f.cliResponse = () => JSON.stringify({ data: { environment, serviceInstance: f.instance } })
  return Object.assign(f, { live, liveStatus, liveReceipt, environment, recent, newerStatus, liveStatuses: statuses })
}

for (const [binding, newerStatus] of [
  ['hostname'],
  ['explicit identity'],
  ['hostname', { state: 'pending', description: 'Queued' }],
  ['hostname', { state: 'failure', description: 'Deployment failed' }],
  ['explicit identity', { state: 'failure', description: 'Deployment failed' }]
]) {
  const scenario = newerStatus ? ' with a newer attempt in state ' + newerStatus.state : ''
  test('proves a missing publication by ' + binding + scenario + ' and records the actual live receipt', async () => {
    const f = missingPublication()
    if (newerStatus) Object.assign(f.newerStatus, newerStatus)
    if (binding === 'explicit identity') {
      delete f.target.url
      f.target.identity = identity
      f.statuses = f.deployments = []
    }
    const [result] = await f.verify()
    assert.deepEqual(result, {
      ...f.context.publication, ...f.target, identity, status: 'success', commit, liveCommit,
      liveDeployment: { id: activeId, commit: liveCommit }, deploymentId: f.live.id,
      deploymentStatusId: f.liveReceipt.id, statusId: f.liveStatus.id
    })
    assert.equal(f.reads, 1)
    assert.deepEqual(f.calls.at(-1).args, ['merge-base', '--is-ancestor', commit, liveCommit])
  })
}

for (const [reason, change, ErrorType = InvalidDeployment] of [
  ['no Railway history', f => { f.recent.length = 0 }, PendingDeployment],
  ['partial original receipt', f => { f.deployments.push({ ...f.live, sha: commit }) }, PendingDeployment],
  ['original failed status', f => { f.statuses.push({ ...matchingStatus, state: 'failure' }) }],
  ['original pending status', f => { f.statuses.push({ ...matchingStatus, state: 'pending' }) }, PendingDeployment],
  ['unidentified original Railway status', f => { f.statuses.push({ creator: f.live.creator, state: 'error' }) }, PendingDeployment],
  ['preview environment', f => { f.environment.name = 'preview' }],
  ...['projectId', 'id'].map(key => ['wrong environment ' + key, f => { f.environment[key] = otherId }]),
  ['different hostname', f => { f.liveStatus.description = 'Success - another.railway.app' }],
  ['wrong live deployment ID', f => { f.liveStatus.target_url = matchingStatus.target_url }],
  ['ambiguous target', f => { f.liveStatuses.push({ ...f.liveStatus, target_url: f.liveStatus.target_url.replace(serviceId, otherId) }) }],
  ['spoofed status', f => { f.liveStatus.creator = { login: 'other' } }],
  ['failed live status', f => { f.liveStatus.state = 'failure' }],
  ['newer pending status', f => { f.liveStatuses.push({ ...f.liveStatus, id: 99, state: 'pending' }) }, PendingDeployment],
  ['wrong SHA on live receipt', f => { f.live.sha = reviewedCommit }, PendingDeployment],
  ['wrong production environment ID', f => { f.live.payload = { environmentId: otherId } }, PendingDeployment],
  ['wrong deployment creator', f => { f.live.creator = { login: 'other' } }, PendingDeployment],
  ['inactive receipt', f => { f.hist[6].push(inactive) }, PendingDeployment],
  ['latest receipt failed', f => { f.hist[6].push({ ...inactive, state: 'failure' }) }],
  ['spoofed receipt', f => { f.liveReceipt.creator = { login: 'other' } }, PendingDeployment],
  ['exact SHA without receipt', f => { f.active.meta.commitHash = commit }, PendingDeployment],
  ['unrelated active version', f => { f.ancestry = async () => { throw Object.assign(new Error(), { code: 1 }) } }, PendingDeployment],
  ['unknown ancestor', f => { f.ancestry = async () => { throw Object.assign(new Error(), { code: 128 }) } }, PendingDeployment]
]) {
  test('refuses missing publication proof with ' + reason, async () => {
    const f = missingPublication()
    change(f)
    await assert.rejects(f.verify(), ErrorType)
  })
}

test('concurrent checks and a retry after interruption read independent live deployments', async () => {
  const f = missingPublication()
  const verifier = registeredVerifier()
  const controller = new AbortController()
  const interrupted = { ...f.context, signal: controller.signal, run: async () => {
    controller.abort()
    controller.signal.throwIfAborted()
  } }
  await Promise.all([
    assert.rejects(verifier.verifyTargets(interrupted), { name: 'AbortError' }),
    verifier.verifyTargets(f.context).then(([result]) => assert.equal(result.liveCommit, liveCommit))
  ])
  f.active.status = 'FAILED'
  await assert.rejects(registeredVerifier().verifyTargets(f.context), InvalidDeployment)
})

test('checks the active successor and accounts for the CLI read using the remote HTTP scope', async () => {
  const f = fixture().supersede()
  const [result] = await f.verify()
  assert.equal(result.commit, commit)
  assert.equal(result.liveCommit, liveCommit)
  assert.equal(result.historicalSuccessStatusId, historicalSuccess.id)
  assert.deepEqual(result.liveDeployment, { id: activeId, commit: liveCommit })
  assert.equal(result.deploymentStatusId, inactive.id)
  assert.equal(f.reads, 1)
  assert.deepEqual(f.calls.map(call => [call.program, call.scope, call.options]), [
    ['railway', repository, { remote: 'http' }], ['git', undefined, undefined]
  ])
  const [action, query, flag, variables] = f.calls[0].args
  assert.equal(action, 'api')
  assert.match(query, /serviceInstance\(environmentId:/)
  assert.equal(flag, '--variables')
  assert.deepEqual(JSON.parse(variables), {
    id: publishedId, environment: environmentId, service: serviceId,
    pending: { projectId, serviceId, environmentId, status: { in: ['INITIALIZING', 'QUEUED', 'BUILDING', 'DEPLOYING', 'WAITING'] } }
  })
})

for (const [description, mutate] of [
  ['no historical success', f => { f.hist[6].shift() }],
  ['historical failure supersedes success', f => { f.hist[6].push({ ...historicalSuccess, id: inactive.id - 1, created_at: '2026-01-02T12:00:00Z', state: 'failure' }) }],
  ['legacy missing deployment ID', f => { f.statuses[0].target_url = matchingStatus.target_url.replace('id=' + publishedId + '&', '') }],
  ['legacy invalid UUID', f => { f.statuses[0].target_url = matchingStatus.target_url.replace(publishedId, 'not-uuid') }]
]) {
  test('rejects inactive status before CLI read for ' + description, async () => {
    const f = fixture().supersede()
    mutate(f)
    await assert.rejects(f.verify(), InvalidDeployment)
    assert.deepEqual(f.calls, [])
  })
}

const activeFailures = [
  ...['projectId', 'serviceId', 'environmentId'].map(key =>
    ['wrong active ' + key, f => { f.active[key] = otherId }, InvalidDeployment]),
  ['wrong active repository', f => { f.active.meta.repo = 'Example/Other' }, InvalidDeployment],
  ['wrong active branch', f => { f.active.meta.branch = 'preview' }, InvalidDeployment],
  ['invalid active SHA', f => { f.active.meta.commitHash = 'invalid' }, InvalidDeployment],
  ['wrong instance service', f => { f.instance.serviceId = otherId }, InvalidDeployment],
  ['active failed', f => { f.active.status = 'FAILED' }, InvalidDeployment],
  ['active removed', f => { f.active.status = 'REMOVED' }, InvalidDeployment],
  ['active building', f => { f.active.status = 'BUILDING' }, PendingDeployment],
  ['active unknown', f => { f.active.status = 'UNKNOWN' }, PendingDeployment],
  ['no active deployment', f => { f.instance.activeDeployments = [] }, PendingDeployment],
  ['ambiguous active deployments', f => { f.instance.activeDeployments.push({ ...f.active, id: otherId }) }, PendingDeployment],
]
for (const [description, mutate, ErrorType] of activeFailures) {
  test('refuses missing publication proof with ' + description, async () => {
    const f = missingPublication()
    mutate(f)
    await assert.rejects(f.verify(), ErrorType)
  })
}
for (const [description, mutate, ErrorType] of [
  ...activeFailures,
  ...['projectId', 'serviceId', 'environmentId'].map(key =>
    ['wrong historical ' + key, f => { f.publication[key] = otherId }, InvalidDeployment]),
  ['wrong historical ID', f => { f.publication.id = otherId }, InvalidDeployment],
  ['wrong historical SHA', f => { f.publication.meta.commitHash = liveCommit }, InvalidDeployment],
  ['wrong historical repository', f => { f.publication.meta.repo = 'Example/Other' }, InvalidDeployment],
  ['historical failed', f => { f.publication.status = 'FAILED' }, InvalidDeployment],
  ['historical unknown status', f => { f.publication.status = 'UNKNOWN' }, PendingDeployment],
  ['unrelated live version', f => { f.ancestry = async () => { throw Object.assign(new Error('ancestry'), { code: 1 }) } }, InvalidDeployment],
  ['not-yet-fetched live version', f => { f.ancestry = async () => { throw Object.assign(new Error('unknown commit'), { code: 128 }) } }, PendingDeployment]
]) {
  test('refuses inactive proof with ' + description, async () => {
    const f = fixture().supersede()
    mutate(f)
    await assert.rejects(f.verify(), ErrorType)
    assert.equal(f.reads, 1)
  })
}

for (const [description, change, ErrorType] of [
  ['newer build', {}, PendingDeployment],
  ['queued successor', { status: 'QUEUED' }, PendingDeployment],
  ['failed successor', { status: 'FAILED' }, InvalidDeployment],
  ['stale successor', { createdAt: '2026-01-01T00:00:00Z' }, InvalidDeployment],
  ['different service', { serviceId: otherId }, InvalidDeployment],
  ['different branch', { meta: { repo: 'Example/App', branch: 'preview', commitHash: buildingCommit } }, InvalidDeployment],
  ['unrelated successor', { meta: { repo: 'Example/App', branch: 'main', commitHash: liveCommit } }, InvalidDeployment]
]) {
  test('with an older active deployment, a ' + description + ' has the expected disposition', async () => {
    const f = fixture().supersede()
    f.newerBuild(change)
    await assert.rejects(f.verify(), ErrorType)
  })
}

test('rechecks a queued successor when it becomes the active deployment', async () => {
  const f = fixture().supersede()
  const building = f.newerBuild()
  await assert.rejects(f.verify(), PendingDeployment)
  building.status = 'SUCCESS'
  f.instance.activeDeployments = [building]
  assert.equal((await f.verify())[0].liveCommit, buildingCommit)
  assert.equal(f.reads, 2)
})

test('incomplete successor discovery waits for a next probe, and malformed discovery retries', async () => {
  const f = fixture().supersede()
  f.ancestry = async () => { throw Object.assign(new Error('old version'), { code: 1 }) }
  f.pending.pageInfo.hasNextPage = true
  await assert.rejects(f.verify(), PendingDeployment)
  f.pending.pageInfo.hasNextPage = 'unexpected'
  await assert.rejects(f.verify(), DeploymentTransportError)
  f.pending.pageInfo.hasNextPage = false
  f.pending.edges = [{}]
  await assert.rejects(f.verify(), DeploymentTransportError)
})

for (const [description, response, ErrorType, limited] of [
  ['malformed JSON', () => 'private-token', DeploymentTransportError, false],
  ...['UNAUTHENTICATED', 'FORBIDDEN'].map(code => [
    'GraphQL ' + code, () => JSON.stringify({ errors: [{ message: 'private-token', extensions: { code } }] }), InvalidDeployment, false
  ]),
  ...['RATE_LIMITED', 'TOO_MANY_REQUESTS', 'UNKNOWN'].map(code => [
    'GraphQL ' + code, () => JSON.stringify({ errors: [{ message: 'private-token', extensions: { code } }] }), DeploymentTransportError, code !== 'UNKNOWN'
  ]),
  ['missing CLI', () => { throw Object.assign(new Error('private-token'), { code: 'ENOENT' }) }, InvalidDeployment, false],
  ['CLI 401', () => { throw Object.assign(new Error('private-token'), { stderr: 'HTTP 401 private-token' }) }, InvalidDeployment, false],
  ['CLI 429', () => { throw Object.assign(new Error('private-token'), { stderr: 'HTTP 429 private-token' }) }, DeploymentTransportError, true],
  ['CLI connection failure', () => { throw Object.assign(new Error('private-token'), { code: 1, stderr: 'connection failed' }) }, DeploymentTransportError, false]
]) {
  test('sanitizes ' + description, async () => {
    const f = fixture().supersede()
    f.cliResponse = response
    await assert.rejects(f.verify(), error => {
      assert.ok(error instanceof ErrorType)
      assert.equal(Boolean(error.rateLimited), limited)
      assert.doesNotMatch(error.message, /private-token/)
      return true
    })
  })
}

test('keeps host budget, rate limit, and abort errors intact', async () => {
  const f = fixture().supersede()
  const budgetErrors = [
    new PendingDeployment('host pending budget'),
    new DeploymentTransportError('host transport rate limit', true, 3000),
    Object.assign(new Error('host update budget'), { nextCheckAt: Date.now() }),
    new DOMException('host abort', 'AbortError')
  ]
  for (const reason of budgetErrors) {
    f.cliResponse = () => { throw reason }
    await assert.rejects(f.verify(), error => error === reason)
  }
  const aborted = new Error('canceled')
  f.context.signal = AbortSignal.abort(aborted)
  f.cliResponse = () => { throw Object.assign(new Error('CLI aborted'), { code: 'ABORT_ERR' }) }
  await assert.rejects(f.verify(), error => error === aborted)
})
