import {
  deploymentCoverage, deploymentTargetDigest, InvalidDeployment, PendingDeployment,
  verifyPublicationTargets, verifyRepositoryDeployment, verifyRepositoryTargets,
  type DeploymentCommand, type RepositoryDeploymentProof, type RepositoryEvidenceSnapshot,
  type RepositoryProbeOptions
} from '@atelier-main/repository-deployment-proof'
import { describe, expect, it, vi } from 'vitest'
import './integration-setup'

const commit = '6fe639684c8e75bf941874325359bec96fe63968'
const reviewed = '2f68d174c6046cd5ce2450b2123122d12f68d174'
const pr = 'https://github.com/ACMECorp/trip-planner/pull/68'
const review = () => ({ decision: 'merged', repositoryPath: '/trip', mergedCommitSha: commit, reviewedCommitSha: reviewed, pullRequestUrl: pr,
  deploymentTargets: [], findings: ['Check real desktop layout.'] })
function fixture() {
  let prInfo: { state: string; baseRefName: string; mergeCommit: { oid: string }; url: string; headRefOid?: string } = { state: 'MERGED', baseRefName: 'main', mergeCommit: { oid: commit }, url: pr, headRefOid: reviewed }
  const run = vi.fn<DeploymentCommand>(async (repo, program, args) => {
    if (program === 'git') {
      if (args[0] === 'remote') return repo === '/atelier' ? 'git@github.com:ACMECorp/atelier.git' : 'https://github.com/ACMECorp/trip-planner.git'
      if (args[0] === 'ls-remote') return `ref: refs/heads/main\tHEAD\n${commit}\tHEAD`
      if (args[0] === 'check-ref-format' || args[0] === 'fetch' || args[0] === 'merge-base') return ''
      if (args[0] === 'show') return String(Date.parse('2026-10-28T11:00:00Z') / 1000)
      if (args[0] === 'rev-parse') return args[2].startsWith(reviewed.slice(0, 7)) ? reviewed : args[2].startsWith(commit.slice(0, 7)) ? commit : 'a'.repeat(40)
    }
    if (program === 'gh' && args[0] === 'pr') return JSON.stringify(prInfo)
    throw new Error(`Unexpected command ${program} ${args.join(' ')}`)
  })
  const provider = vi.fn(async (url: string) => { throw new Error(`Unexpected provider URL ${url}`) })
  vi.stubGlobal('fetch', provider)
  const reserveRemote = vi.fn()
  const options: RepositoryProbeOptions = { sourceRepo: '/atelier', run, reserveRemote }
  return { options, run, reserveRemote, provider, setPr: (value: typeof prInfo) => { prInfo = value } }
}

const notecardPr = 'https://github.com/ACMECorp/notecard2/pull/42'
const notecardReview = () => ({ ...review(), repositoryPath: '/notecard', pullRequestUrl: notecardPr, remoteBranch: 'master' })
function notecardFixture() {
  const f = fixture(), original = f.run.getMockImplementation()!
  f.run.mockImplementation(async (repo, program, args, signal) => {
    if (repo === '/notecard' && program === 'git') {
      if (args[0] === 'remote') return 'https://github.com/ACMECorp/notecard2.git'
      if (args[0] === 'ls-remote') return `ref: refs/heads/master\tHEAD\n${commit}\tHEAD`
    }
    return original(repo, program, args, signal)
  })
  f.setPr({ state: 'MERGED', baseRefName: 'master', mergeCommit: { oid: commit }, url: notecardPr })
  return f
}

it.each([
  { serviceId: 'srv-x1gkukjr7fpy91zvfh7j', type: 'web_service', url: 'https://shop-agents.onrender.com' },
  { serviceId: 'crn-fk2p9qhm51zw64yr80t3', type: 'cron_job', url: undefined }
])('retains bounded Render $type verification with exact repo, branch and SHA', async ({ serviceId, type, url: serviceUrl }) => {
  const f = fixture()
  const input = { ...review(), decision: 'merged_needs_uat', deploymentTargets: [{ provider: 'render', label: `Cargo backend (${serviceId})`, url: serviceUrl }] }
  const proof = await verifyRepositoryDeployment(input, f.options)
  const provider = vi.fn<(url: string) => Promise<{ok:boolean;status:number;json:()=>Promise<unknown>}>>(async (url: string) => ({ ok: true, status: 200, json: async () => url.endsWith('/deploys/dep-new') ? { id: 'dep-new', status: 'live', commit: { id: commit }, createdAt: '2026-10-28T11:09:59Z' } : url.includes('/deploys?')
    ? [{ cursor: 'first', deploy: { id: 'dep-new', status: 'live', commit: { id: commit }, createdAt: '2026-10-28T11:09:59Z' } }, { cursor: 'old', deploy: { id: 'dep-old', status: 'build_failed', commit: { id: commit }, createdAt: '2026-10-28T11:07:59Z' } }]
    : { id: serviceId, repo: 'https://github.com/ACMECorp/trip-planner.git', branch: 'main', type, suspended: 'not_suspended', serviceDetails: { parentServer: null, ...(serviceUrl ? { url: serviceUrl } : {}) } } }))
  vi.stubGlobal('fetch', provider)
  const options = { ...f.options, env: { RENDER_API_KEY: 'fixture-key' } }
  f.reserveRemote.mockClear()
  const result = await verifyRepositoryTargets(proof, input, options)
  expect(f.reserveRemote.mock.calls).toEqual(Array.from({ length: 3 }, () => ['http', proof.canonicalRepo]))
  f.reserveRemote.mock.invocationCallOrder.forEach((order, index) => {
    expect(order).toBeLessThan(provider.mock.invocationCallOrder[index])
  })
  expect(result.state).toBe('success')
  expect(result.output.condition).toBe('deployed_needs_uat')
  expect(result.evidence).toMatchObject([{ provider: 'render', deploymentId: 'dep-new', identity: { service: serviceId, environment: 'main' }, commit, repository: 'github.com/acmecorp/trip-planner', pullRequestUrl: pr, reviewedCommit: reviewed, liveCommit: commit }])
  expect(result.output.deployments).toMatchObject([{ repository: 'github.com/acmecorp/trip-planner', pullRequestUrl: pr, reviewedCommitSha: reviewed, mergedCommitSha: commit, liveCommitSha: commit }])
  expect(provider.mock.calls.map(([url]) => url)).toEqual([
    `https://api.render.com/v1/services/${serviceId}`,
    `https://api.render.com/v1/services/${serviceId}/deploys?limit=100`,
    `https://api.render.com/v1/services/${serviceId}/deploys/dep-new`
  ])
  expect(f.run.mock.calls.filter(call => call[2][0] === 'api')).toHaveLength(0)
  provider.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ id: serviceId, repo: 'https://github.com/ACMECorp/trip-planner.git', branch: 'develop' }) }))
  await expect(verifyRepositoryTargets(proof, input, options)).rejects.toThrow('不是預設分支 main')
  provider.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ id: serviceId, repo: 'https://github.com/other/fork', branch: 'main' }) }))
  await expect(verifyRepositoryTargets(proof, input, options)).rejects.toThrow(`Cargo backend (${serviceId}) 部署自 github.com/other/fork，但審查只宣告了 github.com/acmecorp/trip-planner 的 PR`)
  await expect(verifyRepositoryTargets(proof, input, options)).rejects.toThrow('companionPullRequests')
  for (const state of [{ suspended: 'suspended' }, { serviceDetails: { parentServer: 'parent' } }]) {
    provider.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ id: serviceId, repo: 'https://github.com/ACMECorp/trip-planner.git', branch: 'main', ...state }) }))
    await expect(verifyRepositoryTargets(proof, input, options)).rejects.toThrow('Render 服務已停用或不是主要服務')
  }
})
it('binds Render receipt identity to a master repository default branch', async () => {
  const f = notecardFixture(), serviceId = 'srv-notecard'
  const input = { ...notecardReview(), deploymentTargets: [{ provider: 'render', label: `Backend (${serviceId})` }] }
  const proof = await verifyRepositoryDeployment(input, f.options)
  const deploy = { id: 'dep-master', status: 'live', commit: { id: commit }, createdAt: '2026-10-28T11:09:59Z' }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => url.endsWith('/deploys/dep-master') ? deploy
    : url.includes('/deploys?') ? [{ cursor: 'first', deploy }]
    : { id: serviceId, repo: 'https://github.com/ACMECorp/notecard2.git', branch: 'master' } })))
  const result = await verifyRepositoryTargets(proof, input, { ...f.options, env: { RENDER_API_KEY: 'fixture-key' } })
  expect(result.state).toBe('success')
  expect(result.evidence).toMatchObject([{ provider: 'render', identity: { environment: 'master' }, commit }])
})
it('keeps Render missing identity, preview-only targets and failed releases blocked, and a superseded release without a live deploy waiting', async () => {
  const f = fixture()
  const preview = { ...review(), deploymentTargets: [{ provider: 'render', label: 'PR preview', url: 'https://shop-agents-pr-424.onrender.com' }] }
  await expect(verifyRepositoryTargets(await verifyRepositoryDeployment(preview, f.options), preview, f.options)).rejects.toThrow('service ID')
  const input = { ...review(), deploymentTargets: [{ provider: 'render', label: 'Backend (srv-example)' }] }
  const proof = await verifyRepositoryDeployment(input, f.options)
  for (const [status, kind] of [['build_failed', InvalidDeployment], ['deactivated', PendingDeployment]] as const) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => url.endsWith('/deploys/dep-current') ? { id: 'dep-current', status, commit: { id: commit }, createdAt: '2026-10-28T11:09:59Z' } : url.includes('/deploys?')
      ? [{ cursor: 'first', deploy: { id: 'dep-current', status, commit: { id: commit }, createdAt: '2026-10-28T11:09:59Z' } }]
      : { id: 'srv-example', repo: 'https://github.com/ACMECorp/trip-planner.git', branch: 'main' } })))
    await expect(verifyRepositoryTargets(proof, input, { ...f.options, env: { RENDER_API_KEY: 'fixture-key' } })).rejects.toBeInstanceOf(kind)
  }
})

describe('superseded Render deploys', () => {
  const serviceId = 'srv-example'
  const live = 'c'.repeat(40)
  const building = 'd'.repeat(40)
  async function superseded({ exact = 'deactivated' as string | null, listedLive = true, freshLive = 'live', mergeBase = 0, history = 0,
    successor = null as string | null, freshSuccessor = null as string | null, successorTime = '2026-10-30T11:09:59Z', successorCommit = building, successorAncestry = 0 } = {}) {
    const f = fixture(), original = f.run.getMockImplementation()!
    const input = { ...review(), deploymentTargets: [{ provider: 'render', label: `Backend (${serviceId})` }] }
    const proof = await verifyRepositoryDeployment(input, f.options)
    f.run.mockImplementation(async (repo, program, args, signal) => {
      if (program === 'git' && args[0] === 'merge-base' && args[3] === building && successorAncestry) throw Object.assign(new Error('merge-base'), { code: successorAncestry })
      if (program === 'git' && args[0] === 'merge-base' && args[3] === live && mergeBase) throw Object.assign(new Error('merge-base'), { code: mergeBase })
      return original(repo, program, args, signal)
    })
    const exactDeploy = { id: 'dep-exact', status: exact ?? '', commit: { id: commit }, createdAt: '2026-10-28T11:09:59Z' }
    const liveDeploy = { id: 'dep-live', status: 'live', commit: { id: live }, createdAt: successor ? '2026-10-28T10:00:00Z' : '2026-10-29T11:09:59Z' }
    const successorDeploy = { id: 'dep-building', status: successor ?? '', commit: { id: successorCommit }, createdAt: successorTime }
    const provider = vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => url.endsWith('/deploys/dep-building') ? { ...successorDeploy, status: freshSuccessor ?? successorDeploy.status }
      : url.endsWith('/deploys/dep-exact') ? exactDeploy
      : url.endsWith('/deploys/dep-live') ? { ...liveDeploy, status: freshLive }
      : url.includes('cursor=') ? []
      : url.includes('/deploys?') ? [...(successor ? [{ cursor: 'building', deploy: successorDeploy }] : []), ...(listedLive ? [{ cursor: 'live', deploy: liveDeploy }] : []), ...(exact ? [{ cursor: 'exact', deploy: exactDeploy }] : []),
        ...Array.from({ length: history }, (_, n) => ({ cursor: `old-${n}`, deploy: { id: `dep-old-${n}`, status: 'deactivated', commit: { id: 'b'.repeat(40) }, createdAt: '2026-10-01T00:00:00Z' } }))]
      : { id: serviceId, repo: 'https://github.com/ACMECorp/trip-planner.git', branch: 'main' } }))
    vi.stubGlobal('fetch', provider)
    const snapshot: RepositoryEvidenceSnapshot = {}
    const verify = (signal?: AbortSignal) => verifyRepositoryTargets(proof, input, { ...f.options, snapshot, signal, env: { RENDER_API_KEY: 'fixture-key' } })
    return { result: verify(), verify, f, provider, exactDeploy, liveDeploy, successorDeploy }
  }
  it.each([
    ['a deactivated exact deploy', {}, { deploymentId: 'dep-exact', deploymentStatusId: 'dep-live' }],
    ['an exact deploy canceled by a newer release', { exact: 'canceled' }, { deploymentId: 'dep-exact', deploymentStatusId: 'dep-live' }],
    ['no exact deploy at all', { exact: null }, { deploymentId: 'dep-live' }],
    ['an exact deploy ahead of a long older history', { history: 98 }, { deploymentId: 'dep-exact', deploymentStatusId: 'dep-live' }],
    ['no exact deploy ahead of history older than the merge', { exact: null, history: 99 }, { deploymentId: 'dep-live' }]
  ])('accepts %s when the freshly read live deploy contains the merge', async (_name, options, ids) => {
    const { result, f, provider } = await superseded(options)
    await expect(result).resolves.toMatchObject({ state: 'success', evidence: [{ provider: 'render', status: 'success', ...ids, liveCommit: live, repository: 'github.com/acmecorp/trip-planner', reviewedCommit: reviewed, pullRequestUrl: pr, liveDeployment: { id: 'dep-live', commit: live } }] })
    expect(f.run).toHaveBeenCalledWith('/trip', 'git', ['merge-base', '--is-ancestor', commit, live], expect.any(AbortSignal))
    expect(f.run.mock.calls.filter(call => call[2][0] === 'fetch')).toHaveLength(1) // only the proof's own sync
    expect(provider.mock.calls.filter(([url]) => url.endsWith('/deploys/dep-live'))).toHaveLength(1)
    expect(provider.mock.calls.some(([url]) => url.includes('cursor='))).toBe(false)
  })
  it.each([
    ...['created', 'build_in_progress'].map(status =>
      [`canceled exact deploy with newer ${status} descendant`, { exact: 'canceled', mergeBase: 1, successor: status }, PendingDeployment] as const),
    ['deactivated exact deploy with a building descendant', { mergeBase: 1, successor: 'build_in_progress' }, PendingDeployment],
    ['failed successor', { exact: 'canceled', mergeBase: 1, successor: 'build_failed' }, InvalidDeployment],
    ['successor canceled since listing', { exact: 'canceled', mergeBase: 1, successor: 'build_in_progress', freshSuccessor: 'canceled' }, InvalidDeployment],
    ['successor went live during the probe', { exact: 'canceled', mergeBase: 1, successor: 'build_in_progress', freshSuccessor: 'live' }, PendingDeployment],
    ['build older than the original', { exact: 'canceled', mergeBase: 1, successor: 'build_in_progress', successorTime: '2026-10-28T10:00:00Z' }, InvalidDeployment],
    ['build at the same time as original', { exact: 'canceled', mergeBase: 1, successor: 'build_in_progress', successorTime: '2026-10-28T11:09:59Z' }, InvalidDeployment],
    ['building unrelated commit', { exact: 'canceled', mergeBase: 1, successor: 'build_in_progress', successorAncestry: 1 }, InvalidDeployment],
    ['building commit not fetched', { exact: 'canceled', mergeBase: 1, successor: 'build_in_progress', successorAncestry: 128 }, PendingDeployment],
    ['building malformed commit', { exact: 'canceled', mergeBase: 1, successor: 'build_in_progress', successorCommit: 'invalid' }, InvalidDeployment],
    ['live deploy rolled back past the merge', { mergeBase: 1 }, InvalidDeployment],
    ['failed exact deploy', { exact: 'build_failed' }, InvalidDeployment],
    ['canceled deploy with no live replacement', { exact: 'canceled', listedLive: false }, PendingDeployment],
    ['canceled deploy whose replacement lacks the merge', { exact: 'canceled', mergeBase: 1 }, InvalidDeployment],
    ['canceled deploy whose replacement is no longer live', { exact: 'canceled', freshLive: 'deactivated' }, PendingDeployment],
    ['canceled deploy whose replacement commit is not fetched', { exact: 'canceled', mergeBase: 128 }, PendingDeployment],
    ['live deploy not fetched yet', { mergeBase: 128 }, PendingDeployment],
    ['no listed live deploy', { listedLive: false }, PendingDeployment],
    ['live deploy no longer live on a fresh read', { freshLive: 'deactivated' }, PendingDeployment],
    ['no exact deploy and the live one lacks the merge', { exact: null, mergeBase: 1 }, PendingDeployment],
    ['no exact deploy and no live one', { exact: null, listedLive: false }, PendingDeployment]
  ] as const)('classifies %s', async (_name, options, kind) => {
    await expect((await superseded(options)).result).rejects.toBeInstanceOf(kind)
  })
  it('resumes after interruption during the fresh successor read', async () => {
    const s = await superseded({ exact: 'canceled', mergeBase: 1, successor: 'build_in_progress' })
    await expect(s.result).rejects.toBeInstanceOf(PendingDeployment)
    const controller = new AbortController(), interrupted = new Error('probe interrupted')
    const provider = s.provider.getMockImplementation()!
    s.provider.mockImplementation(async url => {
      if (url.endsWith('/deploys/dep-building')) controller.abort(interrupted)
      return provider(url)
    })
    await expect(s.verify(controller.signal)).rejects.toBe(interrupted)
    s.provider.mockImplementation(provider)
    await expect(s.verify()).rejects.toBeInstanceOf(PendingDeployment)
  })
  it.each(['live', 'failed'] as const)('rechecks a pending successor until it is %s across concurrent probes and a cold restart', async outcome => {
    const s = await superseded({ exact: 'canceled', mergeBase: 1, successor: 'build_in_progress' })
    await expect(s.result).rejects.toBeInstanceOf(PendingDeployment)
    await Promise.all([s.verify(), s.verify()].map(result => expect(result).rejects.toBeInstanceOf(PendingDeployment)))
    if (outcome === 'live') {
      s.liveDeploy.commit.id = building
      await expect(s.verify()).resolves.toMatchObject({ state: 'success', evidence: [{ liveCommit: building }] })
    } else {
      s.successorDeploy.status = 'build_failed'
      await expect(s.verify()).rejects.toBeInstanceOf(InvalidDeployment)
    }
    const restarted = await superseded({ exact: 'canceled', mergeBase: outcome === 'live' ? 0 : 1, successor: outcome === 'live' ? 'live' : 'build_failed' })
    if (outcome === 'live') await expect(restarted.result).resolves.toMatchObject({ state: 'success' })
    else await expect(restarted.result).rejects.toBeInstanceOf(InvalidDeployment)
  })
})

it('refreshes the exact Render deploy even when its cached second page has an unchanged first-page head', async () => {
  const f = fixture(), serviceId = 'srv-cached'
  const input = { ...review(), deploymentTargets: [{ provider: 'render', label: `Backend (${serviceId})` }] }
  const proof = await verifyRepositoryDeployment(input, f.options)
  const pinned = { id: 'dep-pinned', status: 'live', commit: { id: commit }, createdAt: '2026-10-28T11:09:59Z' }
  const first = Array.from({ length: 100 }, (_, index) => ({ cursor: `cursor-${index}`, deploy: { id: `dep-${index}`, status: 'live', commit: { id: 'a'.repeat(40) }, createdAt: '2026-10-29T11:09:59Z' } }))
  let currentStatus = 'live'
  const provider = vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => {
    if (url.endsWith('/deploys/dep-pinned')) return { ...pinned, status: currentStatus }
    if (url.includes('cursor=cursor-99')) return [{ cursor: 'cursor-pinned', deploy: structuredClone(pinned) }]
    if (url.includes('/deploys?')) return structuredClone(first)
    return { id: serviceId, repo: 'https://github.com/ACMECorp/trip-planner.git', branch: 'main' }
  } }))
  vi.stubGlobal('fetch', provider)
  const options = { ...f.options, env: { RENDER_API_KEY: 'fixture-key' }, snapshot: {} }
  expect((await verifyRepositoryTargets(proof, input, options)).state).toBe('success')
  currentStatus = 'deactivated'
  // The cached first page lists other live deploys; none is confirmed live by a fresh read.
  await expect(verifyRepositoryTargets(proof, input, options)).rejects.toBeInstanceOf(PendingDeployment)
  expect(provider.mock.calls.filter(([url]) => url.includes('cursor=cursor-99'))).toHaveLength(1)
  expect(provider.mock.calls.filter(([url]) => url.endsWith('/deploys/dep-pinned'))).toHaveLength(2)
})

describe('Render deployment failure classification', () => {
  const targetsOutcome = async (f: ReturnType<typeof fixture>, input: Record<string, unknown>, options: Partial<RepositoryProbeOptions> = {}) =>
    verifyRepositoryTargets(await verifyRepositoryDeployment(input, f.options), input, { ...f.options, ...options })
  const renderService = (pages: unknown) => vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => url.includes('/deploys?') ? pages
    : { id: 'srv-example', repo: 'https://github.com/ACMECorp/trip-planner.git', branch: 'main' } })))
  it('escalates targets that waiting cannot fix', async () => {
    const f = fixture()
    const render = { ...review(), deploymentTargets: [{ provider: 'render', label: 'Backend (srv-example)' }] }
    await expect(targetsOutcome(f, render, { env: { RENDER_API_KEY: '' } })).rejects.toBeInstanceOf(InvalidDeployment)
    await expect(targetsOutcome(f, render, { env: { RENDER_API_KEY: '' } })).rejects.toThrow('RENDER_API_KEY')
    const unnamed = { ...review(), deploymentTargets: [{ provider: 'render', label: 'Backend' }] }
    await expect(targetsOutcome(f, unnamed, { env: { RENDER_API_KEY: 'fixture-key' } })).rejects.toBeInstanceOf(InvalidDeployment)
    renderService(Array.from({ length: 100 }, (_, i) => ({ cursor: '', deploy: { id: `dep-${i}`, status: 'live', commit: { id: 'a'.repeat(40) }, createdAt: '2026-10-29T11:09:59Z' } })))
    await expect(targetsOutcome(f, render, { env: { RENDER_API_KEY: 'fixture-key' } })).rejects.toThrow('cursor')
    await expect(targetsOutcome(f, render, { env: { RENDER_API_KEY: 'fixture-key' } })).rejects.toBeInstanceOf(InvalidDeployment)
  })
})

// Multi-PR publications: a primary PR plus declared companionPullRequests in other repositories.
const primary = { url: 'https://github.com/example-co/shop_backend/pull/1770', repositoryPath: '/backend',
  reviewedCommitSha: 'b6c7087dddd829d199dac7ea0adc0ba5b6c7087d', mergedCommitSha: '6bdc4ef7913ab62478c766cbba7044826bdc4ef7' }
const companion = { url: 'https://github.com/example-co/shop_agents/pull/363', repositoryPath: '/agents',
  reviewedCommitSha: 'b6a5ae031e0f4ac61d05585f4bce47ecb6a5ae03', mergedCommitSha: '4dc74b32c021e2bda69fd0e1b790bf044dc74b32' }
const serviceIds = ['srv-f7p0i6vpri8l49t2pbap', 'srv-x1gkukjr7fpy91zvfh7j']
const companionTarget = (i: number) => ({ provider: 'render', label: `${i === 0 ? 'shop_backend' : 'shop_agents'} (${serviceIds[i]})` })
const multiReview = (): Record<string, unknown> => ({ decision: 'merged_needs_uat', pullRequestUrl: primary.url, repositoryPath: primary.repositoryPath,
  reviewedCommitSha: primary.reviewedCommitSha, mergedCommitSha: primary.mergedCommitSha,
  companionPullRequests: [companion], deploymentTargets: [companionTarget(0), companionTarget(1)] })
function multiFixture() {
  const input = multiReview()
  const proofs: RepositoryDeploymentProof[] = [primary, companion].map((pr, i) => ({ repo: pr.repositoryPath,
    canonicalRepo: `github.com/example-co/${i === 0 ? 'shop_backend' : 'shop_agents'}`, defaultBranch: 'main', kind: 'external',
    commit: pr.mergedCommitSha, reviewedCommit: pr.reviewedCommitSha, pullRequestUrl: pr.url, publicationMethod: 'pull_request',
    targets: input.deploymentTargets as RepositoryDeploymentProof['targets'], targetDigest: deploymentTargetDigest(input.deploymentTargets) }))
  const successor = 'a'.repeat(40)
  const deployments = [
    [{ id: 'backend-live', status: 'live', commit: { id: successor }, createdAt: '2026-11-02T01:00:00Z' },
      { id: 'backend-exact', status: 'deactivated', commit: { id: primary.mergedCommitSha }, createdAt: '2026-10-31T01:00:00Z' }],
    [{ id: 'agents-exact', status: 'live', commit: { id: companion.mergedCommitSha }, createdAt: '2026-11-02T02:00:00Z' }]
  ]
  const services = proofs.map((proof, i) => ({ id: serviceIds[i], repo: `https://${proof.canonicalRepo}`, branch: 'main', suspended: 'not_suspended', serviceDetails: { url: `https://shop-${i}.onrender.com` } }))
  const fetcher = vi.fn(async (url: string) => {
    const match = /^https:\/\/api.render.com\/v1\/services\/((?:srv|crn)-[a-z0-9]+)(.*)$/.exec(url)
    if (!match) throw new Error(`Unexpected URL: ${url}`)
    const i = services.findIndex(service => service.id === match[1])
    if (i < 0) return { ok: true, json: async () => ({ id: match[1], repo: 'https://github.com/example-co/shop_frontend' }) }
    const suffix = match[2]
    const start = Number(new URL(url).searchParams.get('cursor') ?? 0)
    const result = !suffix ? services[i] : suffix.startsWith('/deploys?') ? deployments[i].map((deploy, n) => ({ cursor: String(n + 1), deploy })).slice(start, start + 100)
      : deployments[i].find(deploy => suffix === `/deploys/${deploy.id}`)
    if (!result) throw new Error(`Unexpected Render route: ${url}`)
    return { ok: true, status: 200, json: async () => structuredClone(result) }
  })
  vi.stubGlobal('fetch', fetcher)
  const run = vi.fn<DeploymentCommand>(async (repo, program, args) => {
    if (program === 'git' && args[0] === 'merge-base') return ''
    throw new Error(`Unexpected command: ${repo} ${program} ${args.join(' ')}`)
  })
  const snapshot: RepositoryEvidenceSnapshot = {}
  const options = { sourceRepo: '/atelier', run, env: { RENDER_API_KEY: 'test' }, snapshot }
  return { input, proofs, deployments, services, fetcher, run, options, successor }
}

describe('Render in multi-repository publications', () => {
  it.each([serviceIds[1], 'crn-fk2p9qhm51zw64yr80t3'])('T4 verifies both repositories, including a superseded Render deployment, with independent snapshots: %s', async agentsId => {
    const f = multiFixture()
    f.services[1].id = agentsId
    const targets = [companionTarget(0), { provider: 'render', label: `shop_agents (${agentsId})` }]
    f.input.deploymentTargets = targets
    f.proofs.forEach(proof => { proof.targets = targets; proof.targetDigest = deploymentTargetDigest(targets) })
    const result = await verifyPublicationTargets(f.proofs, f.input, f.options)
    expect(result.state).toBe('success')
    expect(result.parts).toEqual(f.proofs.map((proof, i) => ({ canonicalRepo: proof.canonicalRepo, commit: proof.commit, reviewedCommit: proof.reviewedCommit,
      pullRequestUrl: proof.pullRequestUrl, targets: [`render:${targets[i].label}`] })))
    expect(result.evidence.map(row => row.commit)).toEqual([primary.mergedCommitSha, companion.mergedCommitSha])
    expect(result.evidence).toMatchObject(f.proofs.map((proof, i) => ({ repository: proof.canonicalRepo, pullRequestUrl: proof.pullRequestUrl,
      reviewedCommit: proof.reviewedCommit, commit: proof.commit, liveCommit: i === 0 ? f.successor : proof.commit })))
    expect(result.output.deployments).toMatchObject(f.proofs.map((proof, i) => ({ repository: proof.canonicalRepo, pullRequestUrl: proof.pullRequestUrl,
      reviewedCommitSha: proof.reviewedCommit, mergedCommitSha: proof.commit, liveCommitSha: i === 0 ? f.successor : proof.commit })))
    expect(result.output.summary).toContain(f.successor.slice(0, 7))
    expect(result.evidence[0].liveDeployment).toEqual({ id: 'backend-live', commit: f.successor })
    expect(result.output).toMatchObject({ condition: 'deployed_needs_uat', mergeStatus: 'merged; declared repository targets verified across 2 pull requests' })
    expect(result.output).not.toHaveProperty('parts')
    expect(f.run).toHaveBeenCalledWith('/backend', 'git', ['merge-base', '--is-ancestor', primary.mergedCommitSha, f.successor], expect.any(AbortSignal))
    expect(Object.keys(f.options.snapshot.parts!)).toEqual(f.proofs.map(proof => proof.canonicalRepo))
    expect(f.options.snapshot.parts![f.proofs[0].canonicalRepo]).not.toBe(f.options.snapshot.parts![f.proofs[1].canonicalRepo])
    const savedLists = f.proofs.map(proof => f.options.snapshot.parts![proof.canonicalRepo].lists)
    const repeated = await verifyPublicationTargets(f.proofs, f.input, f.options)
    expect(repeated.parts).toEqual(result.parts)
    f.proofs.forEach((proof, i) => {
      expect(f.options.snapshot.parts![proof.canonicalRepo].lists).toBe(savedLists[i])
      expect(Object.keys(savedLists[i]!)).toEqual([`render:services/${f.services[i].id}/deploys`])
    })
  })
  it('T5 waits while one repository is still deploying', async () => {
    const f = multiFixture(); f.deployments[1][0].status = 'build_in_progress'
    const result = await verifyPublicationTargets(f.proofs, f.input, f.options)
    expect(result.state).toBe('pending')
    expect(result.evidence.map(row => row.status)).toEqual(['success', 'pending'])
    expect(result.evidence[1]).not.toHaveProperty('liveCommit')
    expect((result.output.deployments as Record<string, unknown>[])[1]).not.toHaveProperty('liveCommitSha')
    expect(deploymentCoverage(f.input, result.evidence, [], false, result.parts).targets.map(item => item.disposition)).toEqual(['verified', 'pending'])
  })
  type MultiFixture = ReturnType<typeof multiFixture>
  const companionStatus = (status: string) => (f: MultiFixture) => { f.deployments[1][0].status = status }
  it.each<[string, (f: MultiFixture) => void, typeof InvalidDeployment | typeof PendingDeployment]>([
    ['no companion deployment yet', f => { f.deployments[1] = [] }, PendingDeployment],
    ...['build_failed', 'update_failed', 'pre_deploy_failed'].map((status): [string, (f: MultiFixture) => void, typeof InvalidDeployment] => [`a failed companion deployment (${status})`, companionStatus(status), InvalidDeployment]),
    ['a canceled companion without a live replacement', companionStatus('canceled'), PendingDeployment],
    ['a canceled companion with a newer building descendant and older live commit', f => {
      f.deployments[1][0].status = 'canceled'
      f.deployments[1].unshift({ id: 'agents-building', status: 'build_in_progress', commit: { id: 'd'.repeat(40) }, createdAt: '2026-11-03T00:00:00Z' })
      f.deployments[1].push({ id: 'agents-old', status: 'live', commit: { id: 'b'.repeat(40) }, createdAt: '2026-11-01T00:00:00Z' })
      f.run.mockImplementation(async (repo, program, args) => {
        if (repo === companion.repositoryPath && program === 'git' && args[0] === 'merge-base' && args[3] === 'b'.repeat(40)) throw Object.assign(new Error('not ancestor'), { code: 1 })
        return ''
      })
    }, PendingDeployment],
    ['a canceled companion whose live replacement lacks the merge', f => {
      f.deployments[1][0].status = 'canceled'
      f.deployments[1].unshift({ id: 'agents-unrelated', status: 'live', commit: { id: 'b'.repeat(40) }, createdAt: '2026-11-03T00:00:00Z' })
      f.run.mockImplementation(async repo => {
        if (repo === companion.repositoryPath) throw Object.assign(new Error('not ancestor'), { code: 1 })
        return ''
      })
    }, InvalidDeployment],
    ['a companion rollback while the primary stays live', f => {
      f.deployments[1][0].status = 'deactivated'
      f.deployments[1].unshift({ id: 'agents-rollback', status: 'live', commit: { id: 'b'.repeat(40) }, createdAt: '2026-11-03T00:00:00Z' })
      f.run.mockImplementation(async repo => {
        if (repo === companion.repositoryPath) throw Object.assign(new Error('not ancestor'), { code: 1 })
        return ''
      })
    }, InvalidDeployment]
  ])('holds the whole claim on %s and names the companion repository', async (_name, mutate, kind) => {
    const f = multiFixture(); mutate(f)
    const error = await verifyPublicationTargets(f.proofs, f.input, f.options).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(kind)
    expect(String(error)).toContain('github.com/example-co/shop_agents')
  })
  it('T6 rejects a target from an undeclared repository and names both', async () => {
    const f = multiFixture()
    ;(f.input.deploymentTargets as unknown[]).push({ provider: 'render', label: 'Frontend (srv-unknown)' })
    await expect(verifyPublicationTargets(f.proofs, f.input, f.options)).rejects.toThrow('Frontend (srv-unknown) 部署自 github.com/example-co/shop_frontend')
  })
  it('shares the 20-request cap across assignment and repository target verification', async () => {
    const f = multiFixture()
    f.input.deploymentTargets = Array.from({ length: 8 }, (_, i) => ({ ...companionTarget(i % 2), label: `Service ${i} (${serviceIds[i % 2]})` }))
    f.proofs.forEach(proof => { proof.targets = f.input.deploymentTargets as RepositoryDeploymentProof['targets'] })
    await expect(verifyPublicationTargets(f.proofs, f.input, f.options)).rejects.toBeInstanceOf(PendingDeployment)
    expect(f.fetcher).toHaveBeenCalledTimes(20)
  })
})
