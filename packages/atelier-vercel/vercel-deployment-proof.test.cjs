'use strict'

const assert = require('node:assert/strict')
const { matchesGlob } = require('node:path')
const { test } = require('node:test')
const extension = require('./index.cjs')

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
  },
  minimatch: matchesGlob
}

function activateVerifier() {
  let verifier
  const result = extension.activate({
    deployments: {
      helpers,
      registerVerifier(id, implementation) {
        assert.equal(id, 'vercel')
        assert.equal(verifier, undefined)
        verifier = implementation
      }
    },
    previews: {
      registerStatusProvider(id, provider) {
        assert.equal(id, 'vercel')
        assert.equal(typeof provider, 'function')
      }
    }
  })
  assert.equal(result, undefined)
  assert.ok(verifier)
  return verifier
}

const commit = 'b'.repeat(40)
const reviewedCommit = 'a'.repeat(40)
const repository = 'github.com/example/web'
const pullRequestUrl = 'https://github.com/example/web/pull/1'
const previewBranch = 'staging/combined'
const newest = { id: 42, state: 'success', context: 'Vercel', target_url: 'https://vercel.com/team/web/exact', created_at: '2026-01-02T00:00:00Z' }
const projectIdentity = { context: 'Vercel', environment: 'Production', creator: 'vercel[bot]', project: 'team/web' }
const productionTarget = { provider: 'vercel', label: 'Site', url: 'https://web.vercel.app' }

function fixture(t) {
  const verifier = activateVerifier()
  const proof = { repo: '/web', canonicalRepo: repository, defaultBranch: 'main', targetBranch: 'main', commit, reviewedCommit, pullRequestUrl }
  const input = {
    verifier,
    target: { ...productionTarget },
    statuses: [{ ...newest }],
    production: {
      id: 'dpl_exact', name: 'web', team: { slug: 'team', id: 'team_id' }, gitSource: { type: 'github', org: 'example', repo: 'web', sha: commit },
      target: 'production', readyState: 'READY', readySubstate: 'PROMOTED', aliasAssigned: true, projectId: 'project'
    },
    alias: { alias: 'site.example.test', uid: 'alias_id', projectId: 'project', deploymentId: 'dpl_exact', deployment: { id: 'dpl_exact' } },
    project: { id: 'project', name: 'web', accountId: 'team_id', rootDirectory: '', link: { type: 'github', org: 'example', repo: 'web', repoId: 1 } },
    preview: {
      id: 'dpl_preview', projectId: 'project', team: { id: 'team_id' }, gitSource: { type: 'github', org: 'example', repo: 'web', sha: commit, ref: previewBranch },
      target: 'preview', readyState: 'READY', url: 'exact-preview.vercel.app'
    },
    previewRows: [{ uid: 'dpl_preview', created: 42, meta: { githubCommitSha: commit, githubCommitRef: previewBranch } }],
    files: ['vercel.json'],
    setting: undefined,
    http: [],
    commands: [],
    github: [],
    reads: []
  }
  const options = {
    env: { VERCEL_TOKEN: 'test-token', VERCEL_TEAM_ID: '' },
    reserveRemote: async (...args) => input.reads.push(args)
  }
  const context = {
    proof, options, signal: new AbortController().signal,
    publication: { repository, reviewedCommit, pullRequestUrl },
    run: async (repo, program, args) => {
      input.commands.push([repo, program, args])
      if (args[0] === 'ls-tree') return input.files.join('\n')
      if (args[0] === 'show') return JSON.stringify({ git: { deploymentEnabled: input.setting } })
      throw new Error('Unexpected git command')
    },
    list: async path => {
      input.github.push(path)
      assert.equal(path, 'commits/' + commit + '/statuses')
      return input.statuses
    },
    api: async path => {
      input.github.push(path)
      assert.equal(path, '')
      return { id: 1, full_name: 'example/web' }
    },
    countRequest: () => input.reads.push('count')
  }
  input.respond = url => {
    const { pathname } = url
    if (pathname === '/v4/aliases/site.example.test' || pathname === '/v4/aliases/web.vercel.app') return Response.json(input.alias)
    if (pathname === '/v9/projects/project' || pathname === '/v9/projects/web') return Response.json(input.project)
    if (pathname === '/v9/projects') return Response.json({ projects: [input.project] })
    if (pathname === '/v7/deployments') return Response.json({ deployments: input.previewRows })
    if (pathname === '/v13/deployments/dpl_exact') return Response.json(input.production)
    if (pathname === '/v13/deployments/dpl_preview') return Response.json(input.preview)
    assert.fail('Unexpected Vercel request ' + pathname)
  }
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    const url = new URL(address)
    assert.equal(url.origin, 'https://api.vercel.com')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer test-token')
    input.http.push(url)
    return input.respond(url)
  })
  return Object.assign(input, {
    context,
    verify: (targets = [input.target]) => verifier.verifyTargets({ ...context, targets }),
    bind: (proofs, statuses) => verifier.bindTarget({ ...context, target: input.target, proofs, statuses }),
    usePreview() {
      proof.targetBranch = previewBranch
      input.target.url = 'https://site.example.test'
    },
    useCustomDomain() { input.target.url = 'https://site.example.test' }
  })
}

test('reads the exact production deployment and counts only its provider request', async t => {
  const f = fixture(t)
  f.context.proof.defaultBranch = f.context.proof.targetBranch = 'master'
  const [item] = await f.verify()
  assert.deepEqual(item, {
    repository, reviewedCommit, pullRequestUrl, provider: 'vercel', label: 'Site', status: 'success',
    identity: projectIdentity,
    deploymentId: 'dpl_exact', deploymentStatusId: 'dpl_exact', statusId: 42, commit, liveCommit: commit, url: productionTarget.url
  })
  assert.deepEqual(f.reads, ['count', ['http', repository]])
  assert.equal(f.http[0].searchParams.get('withGitRepoInfo'), 'true')
  assert.deepEqual(f.github, ['commits/' + commit + '/statuses'])
})

for (const [label, update] of [
  ['older SHA', f => { f.production.gitSource.sha = reviewedCommit }],
  ['preview instead of production', f => { f.production.target = 'preview' }],
  ['wrong team', f => { f.production.team.slug = 'other' }],
  ['wrong deployment ID', f => { f.production.id = 'dpl_other' }],
  ['wrong repository', f => { f.production.gitSource.repo = 'other' }],
  ['generic CI status', f => { f.statuses[0].context = 'CI passed' }],
  ['sibling project', f => { f.production.name += '-admin' }],
  ['insufficient API data', f => { delete f.production.gitSource }],
  ['production alias failure', f => { f.production.aliasError = { message: 'not published' } }],
  ['newer status without a provider identity', f => {
    f.statuses.push({ ...newest, id: 43, target_url: 'https://example.test/unknown-status' })
  }]
]) {
  test('production rejects ' + label, async t => {
    const f = fixture(t)
    update(f)
    await assert.rejects(f.verify(), InvalidDeployment)
  })
}

test('matches GitHub repository ID when Vercel supplies only that source identity', async t => {
  const f = fixture(t)
  f.production.gitSource = { type: 'github', repoId: 1, sha: commit }
  assert.equal((await f.verify())[0].status, 'success')
  assert.equal(f.github.at(-1), '')
  f.production.gitSource.repoId = 2
  await assert.rejects(f.verify(), InvalidDeployment)
})

for (const [label, update] of [
  ['BUILDING', f => { f.production.readyState = 'BUILDING' }],
  ['QUEUED', f => { f.production.readyState = 'QUEUED' }],
  ['alias unassigned', f => { f.production.aliasAssigned = false }],
  ['assignment missing', f => { delete f.production.aliasAssigned }],
  ['staged', f => { f.production.readySubstate = 'STAGED' }],
  ['rolling', f => { f.production.readySubstate = 'ROLLING' }],
  ['latest GitHub status pending', f => { f.statuses[0].state = 'pending' }]
]) {
  test('production waits while ' + label, async t => {
    const f = fixture(t)
    update(f)
    const [item] = await f.verify()
    assert.equal(item.status, 'pending')
    assert.equal(item.liveCommit, undefined)
  })
}

test('uses the newest status and refreshes the exact deployment on every probe', async t => {
  const f = fixture(t)
  f.statuses.push({ ...newest, id: 2, state: 'pending', created_at: '2026-01-01T00:00:00Z' })
  assert.equal((await f.verify())[0].status, 'success')
  f.production.readyState = 'ERROR'
  await assert.rejects(f.verify(), InvalidDeployment)
  assert.equal(f.http.length, 2)
})

const liveCommit = 'c'.repeat(40)

function useCurrentProduction(f, { ancestry = 0, status } = {}) {
  f.current = { ...structuredClone(f.production), id: 'dpl_current', gitSource: { ...f.production.gitSource, sha: liveCommit } }
  f.project.targets = { production: { id: f.current.id } }
  const respond = f.respond
  f.respond = url => {
    if (status && url.pathname === '/v13/deployments/dpl_exact') return new Response('gone', { status })
    if (url.pathname === '/v13/deployments/dpl_current') return Response.json(f.current)
    return respond(url)
  }
  f.context.run = async (repo, program, args) => {
    f.commands.push([repo, program, args])
    if (args[2] === liveCommit) {
      assert.deepEqual(args, ['merge-base', '--is-ancestor', liveCommit, 'refs/remotes/origin/' + f.context.proof.defaultBranch])
      return ''
    }
    assert.deepEqual(args, ['merge-base', '--is-ancestor', commit, liveCommit])
    if (ancestry) throw Object.assign(new Error('git'), { code: ancestry })
    return ''
  }
}

function useDeletedExactDeployment(f, options) {
  useCurrentProduction(f, { status: 404, ...options })
}

function useDomainSuccessor(f, options) {
  f.useCustomDomain()
  useCurrentProduction(f, options)
  f.alias.deploymentId = f.alias.deployment.id = f.current.id
}

function useFailedMerge(f, options) {
  useDomainSuccessor(f, options)
  f.statuses[0].state = 'failure'
}

for (const state of ['failure', 'error', 'blocked', 'canceled', 'cancelled']) {
  test('a later release proves a merge with status ' + state + ' without reading the failed build', async t => {
    const f = fixture(t)
    useFailedMerge(f, { status: 404 })
    f.statuses[0].state = state
    f.context.proof.defaultBranch = f.context.proof.targetBranch = 'master'
    const [item] = await f.verify()
    assert.equal(item.status, 'success')
    assert.equal(item.statusId, newest.id)
    assert.equal(item.liveCommit, liveCommit)
    assert.equal(item.domainAlias.deploymentId, f.current.id)
    assert.equal(item.supersededDeploymentId, f.production.id)
  })
}

for (const [label, update] of [
  ['no production deployment', f => { delete f.project.targets }],
  ['unchanged alias', f => { f.alias.deploymentId = f.alias.deployment.id = f.production.id }],
  ['unfinished build', f => { f.current.readyState = 'BUILDING' }],
  ['unpromoted build', f => { f.current.readySubstate = 'STAGED' }],
  ['different team', f => { f.current.team.id = 'another' }],
  ['different project', f => { f.current.projectId = 'another' }],
  ['different repository', f => { f.current.gitSource.repo = 'another' }],
  ['preview', f => { f.current.target = 'preview' }],
  ['same merge', f => { f.current.gitSource.sha = commit }],
  ['untrusted creator', f => { f.statuses[0].creator = { login: 'other' } }]
]) {
  test('a failed merge remains blocked with ' + label, async t => {
    const f = fixture(t)
    useFailedMerge(f)
    update(f)
    await assert.rejects(f.verify(), InvalidDeployment)
  })
}

test('a generated hostname must also serve the verified successor after failure', async t => {
  const f = fixture(t)
  useFailedMerge(f)
  f.target.url = productionTarget.url
  f.alias.alias = 'web.vercel.app'
  const [item] = await f.verify()
  assert.equal(item.status, 'success')
  assert.equal(item.domainAlias.hostname, f.alias.alias)
  f.alias.deploymentId = f.alias.deployment.id = 'dpl_other'
  await assert.rejects(f.verify(), InvalidDeployment)
})

test('a project-only target must recheck production after an interrupted probe and a concurrent switch', async t => {
  const f = fixture(t)
  useFailedMerge(f)
  delete f.target.url
  const controller = new AbortController()
  f.context.signal = controller.signal
  const run = f.context.run
  f.context.run = async (...args) => { await run(...args); controller.abort() }
  await assert.rejects(f.verify(), { name: 'AbortError' })
  f.context.signal = new AbortController().signal
  f.context.run = async (...args) => { await run(...args); f.project.targets.production.id = 'dpl_next' }
  await assert.rejects(f.verify(), PendingDeployment)
  f.context.run = run
  f.project.targets.production.id = f.current.id
  const [item] = await activateVerifier().verifyTargets({ ...f.context, targets: [f.target] })
  assert.equal(item.status, 'success')
  assert.equal(item.liveCommit, liveCommit)
})

test('accepts the current production deployment that contains a deleted exact deployment', async t => {
  const f = fixture(t)
  useDeletedExactDeployment(f)
  const [item] = await f.verify()
  assert.deepEqual(item, {
    repository, reviewedCommit, pullRequestUrl, provider: 'vercel', label: 'Site', status: 'success',
    identity: projectIdentity,
    deploymentId: 'dpl_current', deploymentStatusId: 'dpl_current', statusId: 42, supersededDeploymentId: 'dpl_exact',
    commit, liveCommit, url: productionTarget.url
  })
  assert.deepEqual(f.http.map(url => url.pathname), ['/v13/deployments/dpl_exact', '/v9/projects/web', '/v13/deployments/dpl_current'])
  assert.equal(f.http[1].searchParams.get('slug'), 'team')
})

for (const identity of [undefined, projectIdentity]) {
  test('missing deployment cannot prove a custom hostname ' + (identity ? 'with project identity' : 'via alias'), async t => {
    const f = fixture(t)
    f.useCustomDomain()
    if (identity) f.target.identity = identity
    useDeletedExactDeployment(f)
    await assert.rejects(f.verify(), InvalidDeployment)
    assert.ok(!f.http.some(url => url.pathname.startsWith('/v9/projects/')))
  })
}

test('a 410 can be verified again after interruption through the legacy registration', async t => {
  const f = fixture(t)
  useDeletedExactDeployment(f, { status: 410 })
  delete f.target.url
  f.target.identity = projectIdentity
  const controller = new AbortController()
  f.context.signal = controller.signal
  const respond = f.respond
  f.respond = url => {
    if (url.pathname === '/v9/projects/web') controller.abort()
    return respond(url)
  }
  await assert.rejects(f.verify(), { name: 'AbortError' })
  assert.equal(f.commands.length, 0)

  f.respond = respond
  let verifier
  extension.register({ deployment: helpers, hooks: { deploymentVerifier: (_, value) => { verifier = value } } })
  const [item] = await verifier.verifyTargets({ ...f.context, signal: new AbortController().signal, targets: [f.target] })
  assert.equal(item.status, 'success')
  assert.equal(item.liveCommit, liveCommit)
})

for (const [label, setup] of [['custom domain successor', useDomainSuccessor], ['deleted original deployment', useDeletedExactDeployment], ['blocked merge', useFailedMerge]]) {
  test(label + ' keeps concurrent Git ancestry results independent', async t => {
    const f = fixture(t)
    setup(f)
    const rollback = async () => { throw Object.assign(new Error('git'), { code: 1 }) }
    const [items] = await Promise.all([
      f.verify(),
      assert.rejects(f.verifier.verifyTargets({ ...f.context, targets: [f.target], run: rollback }), InvalidDeployment)
    ])
    assert.equal(items[0].status, 'success')
    assert.equal(items[0].liveCommit, liveCommit)
  })

  test(label + ' awaiting promotion cannot prove publication', async t => {
    const f = fixture(t)
    setup(f)
    f.current.aliasAssigned = false
    if (setup === useFailedMerge) return assert.rejects(f.verify(), InvalidDeployment)
    const [item] = await f.verify()
    assert.equal(item.status, 'pending')
    assert.equal(item.liveCommit, undefined)
  })
}

for (const [label, code, kind] of [['not containing the merge', 1, InvalidDeployment], ['not fetched locally', 128, PendingDeployment]]) {
  test('deleted exact deployment with current production ' + label, async t => {
    const f = fixture(t)
    useDeletedExactDeployment(f, { ancestry: code })
    await assert.rejects(f.verify(), kind)
  })
}

for (const [label, update] of [
  ['other team', f => { f.current.team = { slug: 'other' } }],
  ['a different project owner', f => { f.project.accountId = 'team_other' }],
  ['other repository', f => { f.current.gitSource.repo = 'other' }],
  ['conflicting project', f => { f.current.project = { id: 'other' } }],
  ['other project', f => { f.current.projectId = 'other' }],
  ['preview target', f => { f.current.target = 'preview' }],
  ['alias failure', f => { f.current.aliasError = { message: 'not published' } }],
  ['short SHA', f => { f.current.gitSource.sha = 'c'.repeat(7) }]
]) {
  test('deleted exact deployment rejects current production with ' + label, async t => {
    const f = fixture(t)
    useDeletedExactDeployment(f)
    update(f)
    await assert.rejects(f.verify(), InvalidDeployment)
    assert.equal(f.commands.length, 0)
  })
}

for (const response of [401, 403, 200]) {
  test('cannot substitute production for an unauthorized or malformed deployment (' + response + ')', async t => {
    const f = fixture(t)
    useDeletedExactDeployment(f)
    const respond = f.respond
    f.respond = url => url.pathname.endsWith('/dpl_exact') ? new Response('null', { status: response }) : respond(url)
    await assert.rejects(f.verify(), InvalidDeployment)
    assert.equal(f.http.length, 1)
  })
}

test('deleted exact deployment behind a pending status stays a missing-deployment error', async t => {
  const f = fixture(t)
  useDeletedExactDeployment(f)
  f.statuses[0].state = 'pending'
  await assert.rejects(f.verify(), InvalidDeployment)
  assert.equal(f.http.length, 1)
})

for (const identity of [undefined, projectIdentity]) {
  test('verifies the deployment serving a custom domain ' + (identity ? 'with a pinned identity' : 'from legacy URL data'), async t => {
    const f = fixture(t)
    if (identity) f.target.identity = identity
    f.production.gitSource = { type: 'github', repoId: 1, sha: commit }
    useDomainSuccessor(f)
    f.statuses.push({ ...newest, id: 43, context: 'Vercel – admin', target_url: 'https://vercel.com/team/admin/failed', state: 'failure' })
    if (identity) {
      f.statuses.push({ ...newest, id: 44, target_url: 'https://vercel.com/other/web/failed', state: 'failure' })
      f.statuses.unshift({ ...newest, id: 41, context: 'Vercel – web', state: 'pending', created_at: '2026-01-01T00:00:00Z' })
    }
    const [item] = await f.verify()
    assert.deepEqual(item, {
      repository, reviewedCommit, pullRequestUrl, provider: 'vercel', label: 'Site', status: 'success',
      identity: projectIdentity, statusId: 42, commit, liveCommit, url: f.target.url,
      deploymentId: 'dpl_current', deploymentStatusId: 'dpl_current', supersededDeploymentId: 'dpl_exact',
      domainAlias: { hostname: f.alias.alias, aliasId: 'alias_id', projectId: 'project', deploymentId: 'dpl_current' }
    })
    assert.deepEqual(f.commands, [['/web', 'git', ['merge-base', '--is-ancestor', commit, liveCommit]]])
    assert.ok(f.http.every(url => url.searchParams.get('slug') === 'team'))
    f.alias.alias = 'other.example.test'
    await assert.rejects(f.verify(), InvalidDeployment)
  })
}

for (const [label, state, kind] of [
  ['failed', 'failure', InvalidDeployment],
  ['pending', 'pending', PendingDeployment],
  ['ambiguous successful', 'success', InvalidDeployment]
]) {
  test('a pinned project cannot use stale success after a newer ' + label + ' status under another Vercel context', async t => {
    const f = fixture(t)
    f.target.identity = projectIdentity
    useDomainSuccessor(f)
    f.statuses.push({ ...newest, id: 43, context: 'Vercel – web', state,
      created_at: '2026-01-03T00:00:00Z', target_url: 'https://vercel.com/team/web/newer' })
    await assert.rejects(f.verify(), kind)
    f.alias.deploymentId = f.alias.deployment.id = f.production.id
    await assert.rejects(f.verify(), kind)
    f.target.url = productionTarget.url
    await assert.rejects(f.verify(), kind)
  })
}

for (const [label, update, kind = InvalidDeployment] of [
  ['an older success followed by failure without a later release', f => {
    f.statuses.push({ ...newest, id: 43, state: 'failure' })
    f.current.gitSource.sha = commit
  }],
  ['a conflicting state under the same status ID', f => { f.statuses.push({ ...newest, state: 'failure' }) }],
  ['a failure with no ordering data', f => { f.statuses.push({ ...newest, id: 41, created_at: null, state: 'failure' }) }],
  ['a newer Vercel status without a project URL', f => {
    f.target.identity = projectIdentity
    f.statuses.push({ ...newest, id: 43, context: 'Vercel – web', target_url: '' })
  }],
  ['missing success status ID', f => { delete f.statuses[0].id }],
  ['a conflicting status creator', f => { f.statuses[0].creator = { login: 'other' } }],
  ['an older deployment timestamp', f => { f.current.createdAt = 1; f.production.createdAt = 2 }],
  ['an incomplete newer status', f => { f.statuses.push({ ...newest, id: 43, target_url: '' }) }],
  ['a pending status', f => { f.statuses[0].state = 'pending' }, PendingDeployment],
  ['a missing production target', f => { delete f.project.targets }],
  ['a different project on the alias', f => { f.project.id = 'other' }],
  ['a different production deployment', f => { f.project.targets.production.id = 'dpl_unbound' }],
  ['an ambiguous project status', f => { f.statuses.push({ ...newest, id: 43, context: 'Vercel – web' }) }],
  ['an original deployment from another project', f => { f.production.projectId = 'other' }],
  ['an original deployment from another repository', f => { f.production.gitSource.repo = 'other' }],
  ['an original deployment for another commit', f => { f.production.gitSource.sha = reviewedCommit }],
  ['an unpublished original deployment', f => { f.production.aliasAssigned = false }],
  ['a project owned by another team', f => { f.current.team.id = f.production.team.id = 'team_other' }],
  ['a conflicting current team ID', f => { f.current.team.id = 'other' }],
  ['a conflicting original team ID', f => { f.production.team.id = 'other' }],
  ['a missing project owner', f => { delete f.project.accountId }],
  ['a missing original team ID', f => { delete f.production.team.id }],
  ['a missing current team ID', f => { delete f.current.team.id }],
  ['a conflicting live repository ID', f => { f.current.gitSource.repoId = 2 }],
  ['a different live ID', f => { f.current.id = 'dpl_wrong' }],
  ['a previous deployment of the same commit', f => { f.current.gitSource.sha = commit }]
]) {
  test('custom domain successor rejects ' + label, async t => {
    const f = fixture(t)
    useDomainSuccessor(f)
    update(f)
    await assert.rejects(f.verify(), kind)
    assert.equal(f.commands.length, 0)
  })
}

for (const status of [403, 404, 410]) {
  test('custom domain successor requires original deployment evidence on HTTP ' + status, async t => {
    const f = fixture(t)
    useDomainSuccessor(f, { status })
    await assert.rejects(f.verify(), InvalidDeployment)
  })
}

test('a domain switch during ancestry verification requires fresh evidence after restart', async t => {
  const f = fixture(t)
  useDomainSuccessor(f)
  const run = f.context.run
  f.context.run = async (...args) => {
    await run(...args)
    f.alias.deploymentId = f.alias.deployment.id = 'dpl_exact'
  }
  await assert.rejects(f.verify(), PendingDeployment)
  const [item] = await activateVerifier().verifyTargets({ ...f.context, targets: [f.target] })
  assert.equal(item.status, 'success')
  assert.equal(item.liveCommit, commit)
  assert.equal(item.domainAlias.deploymentId, 'dpl_exact')
})

test('selects an exact fresh custom alias independently of an unrelated failed sibling', async t => {
  const f = fixture(t)
  f.useCustomDomain()
  f.statuses.push({ ...newest, id: 43, context: 'Vercel – admin', target_url: 'https://vercel.com/team/admin/failed', state: 'failure' })
  f.alias.protectionBypass = { value: 'private-alias' }
  const targetBefore = structuredClone(f.target)
  const [item] = await f.verify()
  assert.deepEqual(f.target, targetBefore)
  assert.deepEqual(item.domainAlias, { hostname: 'site.example.test', aliasId: 'alias_id', projectId: 'project', deploymentId: 'dpl_exact' })
  assert.doesNotMatch(JSON.stringify(item), /private-alias/)
  f.alias.deploymentId = f.alias.deployment.id = 'dpl_previous'
  await assert.rejects(f.verify(), InvalidDeployment)
  assert.equal(f.http.filter(url => url.pathname.startsWith('/v4/aliases/')).length, 2)
})

for (const [label, changes] of [
  ['wrong hostname', { alias: 'wrong.example.test' }],
  ['invalid deployment ID', { deploymentId: 'dpl_', deployment: { id: 'dpl_' } }],
  ['conflicting deployment IDs', { deployment: { id: 'dpl_other' } }],
  ['empty deployment ID', { deploymentId: undefined }],
  ['empty project ID', { projectId: undefined }],
  ['deleted alias', { deletedAt: 1 }],
  ['redirect alias', { redirect: 'https://old.example.test' }],
  ['microfrontend alias', { microfrontends: { defaultApp: {} } }]
]) {
  test('alias rejects ' + label, async t => {
    const f = fixture(t)
    f.useCustomDomain()
    Object.assign(f.alias, changes)
    await assert.rejects(f.verify(), InvalidDeployment)
    assert.equal(f.http.length, 1)
  })
}

test('alias project must match exact deployment project', async t => {
  const f = fixture(t)
  f.useCustomDomain()
  f.production.projectId = 'other'
  await assert.rejects(f.verify(), InvalidDeployment)
  assert.equal(f.http.length, 2)
})

test('alias already assigned to older deploy is pending only when newest relevant status waits', async t => {
  const f = fixture(t)
  f.useCustomDomain()
  f.alias.deploymentId = f.alias.deployment.id = 'dpl_previous'
  f.statuses.push({ ...newest, id: 1, state: 'pending', created_at: '2026-01-01T00:00:00Z' })
  await assert.rejects(f.verify(), InvalidDeployment)
  f.statuses[0].state = 'pending'
  await assert.rejects(f.verify(), PendingDeployment)
  f.alias.deploymentId = f.alias.deployment.id = 'dpl_exact'
  f.statuses.push({ ...newest, id: 43, state: 'pending', target_url: 'https://vercel.com/team/web/newer' })
  await assert.rejects(f.verify(), PendingDeployment)
  f.statuses.at(-1).state = 'success'
  await assert.rejects(f.verify(), InvalidDeployment)
  assert.equal(f.http.filter(url => url.pathname.startsWith('/v4/aliases/')).length, 4)
})

test('ambiguous teams or unnamed targets are rejected before any provider read', async t => {
  const f = fixture(t)
  f.useCustomDomain()
  f.statuses.push({ ...newest, id: 43, target_url: 'https://vercel.com/other/web/exact' })
  await assert.rejects(f.verify(), InvalidDeployment)
  await assert.rejects(f.verify([{ provider: 'vercel', label: 'A' }, { provider: 'vercel', label: 'B' }]), InvalidDeployment)
  assert.equal(f.http.length, 0)
})

for (const status of [401, 403, 404, 410, 429, 503]) {
  test('classifies provider HTTP ' + status + ' without exposing private body', async t => {
    const f = fixture(t)
    f.useCustomDomain()
    f.respond = () => new Response('provider-secret', { status, headers: { 'retry-after': '60' } })
    await assert.rejects(f.verify(), error => {
      assert.ok(error instanceof (status >= 429 ? DeploymentTransportError : InvalidDeployment))
      if (status === 429) assert.equal(error.retryAfterMs, 60_000)
      assert.doesNotMatch(error.message, /provider-secret/)
      return true
    })
  })
}

test('missing key, admission failure, and cancellation produce no provider request', async t => {
  const f = fixture(t)
  f.context.options.env.VERCEL_TOKEN = ''
  await assert.rejects(f.verify(), /VERCEL_TOKEN/)
  f.context.options.env.VERCEL_TOKEN = 'test-token'
  const denied = new Error('read denied')
  f.context.options.reserveRemote = async () => { throw denied }
  await assert.rejects(f.verify(), error => error === denied)
  f.context.options.reserveRemote = async () => {}
  f.context.signal = AbortSignal.abort()
  await assert.rejects(f.verify(), { name: 'AbortError' })
  assert.equal(f.http.length, 0)
})

test('provider transport and malformed payload never surface raw errors', async t => {
  const f = fixture(t)
  f.respond = () => { throw new Error('private-network-detail') }
  await assert.rejects(f.verify(), error => error instanceof DeploymentTransportError && !error.message.includes('private-network-detail'))
  f.respond = () => new Response('private-invalid-json')
  await assert.rejects(f.verify(), error => error instanceof InvalidDeployment && !error.message.includes('private-invalid-json'))
})

test('binds a cross-repository production target exactly once and refuses ambiguity', async t => {
  const f = fixture(t)
  const proofs = [{ ...f.context.proof, canonicalRepo: 'github.com/example/api' }, f.context.proof]
  assert.equal(await f.bind(proofs, [[], f.statuses]), 1)
  await assert.rejects(f.bind(proofs, [f.statuses, f.statuses]), InvalidDeployment)
  await assert.rejects(f.bind(proofs, [[], []]), PendingDeployment)
  f.target = { provider: 'vercel', label: 'URL-less Site' }
  assert.equal(await f.bind(proofs, [[], f.statuses]), 1)
  await assert.rejects(f.bind(proofs, [f.statuses, f.statuses]), InvalidDeployment)
  assert.equal((await f.verify())[0].status, 'success')
  f.statuses.push({ ...newest, id: 2, target_url: 'https://vercel.com/team/admin/other' })
  await assert.rejects(f.verify(), InvalidDeployment)
})

test('cross-repository preview picks the project source repository independently of missing statuses', async t => {
  const f = fixture(t)
  f.usePreview()
  const proofs = [{ ...f.context.proof, canonicalRepo: 'github.com/example/api', targetBranch: 'main' }, f.context.proof]
  assert.equal(await f.bind(proofs, [[], []]), 1)
  assert.equal(f.http[1].pathname, '/v9/projects/project')
  f.project.link.repo = 'outside'
  await assert.rejects(f.bind(proofs, [[], []]), InvalidDeployment)
})

test('preview request scope uses the pinned project, merge SHA, and base branch', async t => {
  const f = fixture(t)
  f.usePreview()
  const [item] = await f.verify()
  assert.equal(item.url, 'https://exact-preview.vercel.app/')
  assert.equal(item.liveCommit, commit)
  assert.equal(f.http[0].searchParams.get('slug'), 'team')
  const request = f.http.find(url => url.pathname === '/v7/deployments')
  assert.equal(request.searchParams.get('projectId'), 'project')
  assert.equal(request.searchParams.get('target'), 'preview')
  assert.equal(request.searchParams.get('branch'), previewBranch)
  assert.equal(request.searchParams.get('sha'), commit)
})

for (const readyState of ['READY', 'BUILDING', 'QUEUED', 'ERROR', 'CANCELED']) {
  test('preview reads the latest exact attempt status ' + readyState, async t => {
    const f = fixture(t)
    f.usePreview()
    f.preview.readyState = readyState
    f.previewRows.unshift({ ...f.previewRows[0], created: 2, uid: 'dpl_old_attempt' })
    if (readyState === 'ERROR' || readyState === 'CANCELED') await assert.rejects(f.verify(), InvalidDeployment)
    else assert.equal((await f.verify())[0].status, readyState === 'READY' ? 'success' : 'pending')
    assert.ok(f.http.every(url => url.pathname !== '/v13/deployments/dpl_old_attempt'))
  })
}

for (const [label, update] of [
  ['source branch', f => { f.preview.gitSource.ref = 'source' }],
  ['old SHA', f => { f.preview.gitSource.sha = reviewedCommit }],
  ['wrong project', f => { f.preview.projectId = 'other' }],
  ['wrong repository', f => { f.preview.gitSource.repo = 'other' }],
  ['production instead of preview', f => { f.preview.target = 'production' }],
  ['wrong team', f => { f.preview.team.id = 'other' }],
  ['unrelated host', f => { f.preview.url = 'fake.example.test' }]
]) {
  test('preview rejects ' + label, async t => {
    const f = fixture(t)
    f.usePreview()
    update(f)
    await assert.rejects(f.verify(), InvalidDeployment)
  })
}

for (const setting of [undefined, true, { 'staging/*': false, '**/combined': true }, { main: false }]) {
  test('preview waits without exact deployment when setting is ' + JSON.stringify(setting), async t => {
    const f = fixture(t)
    f.usePreview()
    f.previewRows[0].meta.githubCommitRef = 'source'
    f.setting = setting
    await assert.rejects(f.verify(), PendingDeployment)
  })
}

for (const setting of [false, { [previewBranch]: false }, { 'staging/**': false }]) {
  test('preview reports disabled only with a replayable receipt for ' + JSON.stringify(setting), async t => {
    const f = fixture(t)
    f.usePreview()
    f.previewRows = []
    f.setting = setting
    f.project.rootDirectory = 'apps/web'
    f.files = ['apps/web/vercel.json']
    const [item] = await f.verify()
    assert.equal(item.status, 'skipped')
    assert.equal(item.url, undefined)
    assert.deepEqual(item.previewDisabled, { source: 'vercel.json', path: 'apps/web/vercel.json', branch: previewBranch, commit, projectId: 'project', setting })
    assert.deepEqual(f.commands.at(-1), ['/web', 'git', ['show', commit + ':apps/web/vercel.json']])
    assert.equal(f.verifier.validateSkippedEvidence(item), true)
    assert.equal(f.verifier.validateSkippedEvidence({ ...item, liveCommit: commit }), false)
    assert.equal(f.verifier.validateSkippedEvidence({ ...item, previewDisabled: { ...item.previewDisabled, branch: 'main' } }), false)
  })
}

for (const filename of ['vercel.ts', 'vercel.toml']) {
  test('preview remains pending when ' + filename + ' makes the static config inconclusive', async t => {
    const f = fixture(t)
    f.usePreview()
    f.previewRows = []
    f.setting = false
    f.files.push(filename)
    await assert.rejects(f.verify(), PendingDeployment)
  })
}

test('preview rejects pagination that fails to advance', async t => {
  const f = fixture(t)
  f.usePreview()
  const originalResponse = f.respond
  f.respond = url => url.pathname === '/v7/deployments'
    ? Response.json({ deployments: [], pagination: { next: 42 } })
    : originalResponse(url)
  await assert.rejects(f.verify(), /分頁未前進/)
})
