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
    const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?$/i.exec(value)
    return match ? `github.com/${match[1]}/${match[2]}`.toLowerCase() : null
  },
  parseHttpsUrl(value) {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' && !url.username && !url.password ? url : null
    } catch { return null }
  }
}

const serviceId = 'srv-fixture'
const servicePath = `services/${serviceId}`
const deployPath = `${servicePath}/deploys`
const repo = 'github.com/example/api'
const primary = 'github.com/example/web'
const commit = 'a'.repeat(40)
const reviewedCommit = 'b'.repeat(40)
const liveCommit = 'c'.repeat(40)
const url = 'https://api.example.com/'
const createdAt = '2026-01-02T04:30:00Z'

function fixture(t) {
  let verifier
  activate({ deployments: { helpers, registerVerifier(id, implementation) {
    assert.equal(id, 'render')
    assert.equal(verifier, undefined)
    verifier = implementation
  } } })
  assert.ok(verifier)

  const target = { provider: 'render', label: `API (${serviceId})`, url }
  const proof = { repo: '/api', canonicalRepo: repo, defaultBranch: 'main', targetBranch: 'main', commit, reviewedCommit }
  const service = { id: serviceId, branch: 'main', repo: 'https://github.com/example/api.git', environmentId: 'ev-fixture', serviceDetails: { url } }
  const reservations = [], paths = [], commands = [], pages = new Map()
  let count = 0
  const data = new Map([[servicePath, service]])
  const fetch = async (input, init) => {
    const endpoint = new URL(input)
    assert.equal(endpoint.origin, 'https://api.render.com')
    assert.equal(init.headers.Authorization, 'Bearer fixture-render-key')
    // A cancelled compressed body can stay pending forever (Node 22), so every read asks for plain JSON.
    assert.equal(init.headers['Accept-Encoding'], 'identity')
    const path = endpoint.pathname.replace(/^\/v1\//, '') + endpoint.search
    paths.push(path)
    assert.ok(data.has(path), `unexpected provider read: ${path}`)
    const response = data.get(path)
    return response instanceof Response ? response : Response.json(response)
  }
  t.mock.method(globalThis, 'fetch', fetch)
  const input = {
    proof, targets: [target], options: {
      env: { RENDER_API_KEY: 'fixture-render-key' },
      reserveRemote: async (...reservation) => reservations.push(reservation)
    },
    signal: new AbortController().signal, publication: { repository: repo, reviewedCommit },
    run: async (...args) => { commands.push(args); return '' },
    countRequest: () => { count++ },
    cache: { read: key => pages.get(key), write: (key, page) => pages.set(key, page) },
    api: () => { throw new Error('unexpected GitHub API call') },
    list: () => { throw new Error('unexpected GitHub list call') }
  }
  return { verifier, input, target, data, paths, service, reservations, commands, pages, fetch, counted: () => count }
}

const deploy = (id, status, sha = commit, time = createdAt) => ({ id, status, commit: { id: sha }, createdAt: time })
const row = (value, cursor = 'next') => ({ cursor, deploy: value })

test('binds a target to its declared companion without GitHub statuses and validates Review against that repo', async t => {
  const f = fixture(t)
  const { proof, options, signal, countRequest } = f.input
  assert.equal(f.verifier.bindingUsesCommitStatuses, false)
  assert.equal(await f.verifier.bindTarget({ target: f.target, proofs: [{ canonicalRepo: primary }, proof], options, signal, countRequest, statuses: [] }), 1)
  assert.deepEqual(f.reservations, [['http', primary]])
  assert.equal(f.counted(), 1)
  const review = {
    target: f.target, options, signal, fetch: f.fetch,
    resolveRepository: async (id) => {
      assert.equal(id, repo)
      return { canonicalRepo: id, defaultBranch: 'main' }
    }
  }
  await f.verifier.reviewTarget(review)
  assert.deepEqual(f.paths, [servicePath, servicePath])
  assert.deepEqual(f.reservations, [['http', primary]])
  await assert.rejects(f.verifier.reviewTarget({ ...review, resolveRepository: async () => undefined }), error => error instanceof InvalidDeployment && /companionPullRequests/.test(error.message))
  f.service.branch = 'preview'
  await assert.rejects(f.verifier.reviewTarget(review), error => error instanceof InvalidDeployment && /預設分支 main/.test(error.message))
})

test('reuses paginated history, freshly reads deployment state and resets history after page one changes', async t => {
  const f = fixture(t)
  const exact = deploy('dep-exact', 'build_in_progress')
  const firstPage = Array.from({ length: 100 }, (_, i) => row(deploy(`dep-new-${i}`, 'created', liveCommit), `render cursor ${i}`))
  const firstPath = `${deployPath}?limit=100`
  const secondPath = `${firstPath}&cursor=render%20cursor%2099`
  const exactPath = `${deployPath}/dep-exact`
  f.data.set(firstPath, firstPage)
  f.data.set(secondPath, [row(exact)])
  f.data.set(exactPath, exact)

  const [pending] = await f.verifier.verifyTargets(f.input)
  assert.equal(pending.status, 'pending')
  assert.deepEqual(f.paths, [servicePath, firstPath, secondPath, exactPath])
  assert.equal(f.pages.get(deployPath).nextPage, 3)
  assert.equal(f.pages.get(deployPath).complete, true)

  f.data.set(exactPath, { ...exact, status: 'live' })
  const [ready] = await f.verifier.verifyTargets(f.input)
  assert.equal(ready.status, 'success')
  assert.equal(ready.liveCommit, commit)
  assert.equal(ready.url, url)
  assert.deepEqual(f.paths.slice(4), [servicePath, firstPath, exactPath])

  f.data.set(firstPath, [{ ...firstPage[0], cursor: 'changed first item' }, ...firstPage.slice(1)])
  f.data.set(exactPath, { ...exact, status: 'build_failed' })
  await assert.rejects(f.verifier.verifyTargets(f.input), error => error instanceof InvalidDeployment && /部署失敗/.test(error.message))
  assert.deepEqual(f.paths.slice(7), [servicePath, firstPath, secondPath, exactPath])
  assert.equal(f.counted(), f.paths.length)
  assert.deepEqual(f.reservations, f.paths.map(() => ['http', repo]))
})

test('accepts a canceled exact deployment only with a freshly verified live descendant', async t => {
  const f = fixture(t)
  const canceled = deploy('dep-exact', 'canceled'), live = deploy('dep-live', 'live', liveCommit, '2026-01-02T05:00:00Z')
  f.data.set(`${deployPath}?limit=100`, [row(live), row(canceled)])
  f.data.set(`${deployPath}/dep-exact`, canceled)
  f.data.set(`${deployPath}/dep-live`, live)

  const [evidence] = await f.verifier.verifyTargets(f.input)
  assert.equal(evidence.deploymentId, canceled.id)
  assert.equal(evidence.deploymentStatusId, live.id)
  assert.equal(evidence.commit, commit)
  assert.deepEqual(evidence.liveDeployment, { id: live.id, commit: liveCommit })
  assert.deepEqual(f.commands, [['/api', 'git', ['merge-base', '--is-ancestor', commit, liveCommit]]])

  f.data.set(`${deployPath}/dep-live`, { ...live, status: 'deactivated' })
  await assert.rejects(f.verifier.verifyTargets(f.input), PendingDeployment)
})

test('preserves provider retry-after and rejects non-default publication before any provider read', async t => {
  const f = fixture(t)
  await assert.rejects(f.verifier.verifyTargets({ ...f.input, proof: { ...f.input.proof, targetBranch: 'staging' } }), InvalidDeployment)
  assert.deepEqual(f.paths, [])
  f.data.set(servicePath, new Response(null, { status: 429, headers: { 'Retry-After': '3' } }))
  await assert.rejects(f.verifier.verifyTargets(f.input), error => error instanceof DeploymentTransportError && error.rateLimited && error.retryAfterMs === 3000)
})
