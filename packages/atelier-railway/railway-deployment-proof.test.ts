import {
  DeploymentTransportError, InvalidDeployment, PendingDeployment,
  verifyRepositoryDeployment, verifyRepositoryTargets, type DeploymentCommand,
  type RepositoryEvidenceSnapshot, type RepositoryProbeOptions
} from '@atelier-main/repository-deployment-proof'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadExtensions } from '@atelier-main/extensions/loader'
import { extensionLoaded, resetExtensionsForTest } from '@atelier-main/extensions/registry'

let installRoot: string | undefined
beforeAll(() => {
  resetExtensionsForTest()
  installRoot = mkdtempSync(join(tmpdir(), 'atelier-railway-integration-'))
  const enabled = ['atelier-railway', 'atelier-github-publication']
  for (const id of enabled) {
    const directory = join(installRoot, 'extensions', id)
    mkdirSync(directory, { recursive: true })
    const root = id === 'atelier-railway' ? new URL('.', import.meta.url)
      : process.env.ATELIER_GITHUB_PUBLICATION_EXTENSION_ROOT ?? new URL('../atelier-github-publication/', import.meta.url)
    for (const filename of ['package.json', 'index.cjs']) {
      copyFileSync(typeof root === 'string' ? join(root, filename) : new URL(filename, root), join(directory, filename))
    }
  }
  writeFileSync(join(installRoot, 'extensions.json'), JSON.stringify({ enabled }))
  loadExtensions(installRoot)
  expect(enabled.every(extensionLoaded)).toBe(true)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })
afterAll(() => {
  resetExtensionsForTest()
  if (installRoot) rmSync(installRoot, { recursive: true, force: true })
})

const commit = '6fe639684c8e75bf941874325359bec96fe63968'
const reviewed = '2f68d174c6046cd5ce2450b2123122d12f68d174'
const pr = 'https://github.com/ACMECorp/trip-planner/pull/68'
const review = () => ({ decision: 'merged', repositoryPath: '/trip', mergedCommitSha: commit, reviewedCommitSha: reviewed, pullRequestUrl: pr,
  deploymentTargets: [{ provider: 'railway', label: 'Arbitrary user-facing label', url: 'https://trip-planner-production.up.railway.app' }], findings: ['Check real desktop layout.'] })
// Minimal projection of one provider response, with synthetic identifiers.
const statusFixture = [
  { id: 58300567123, state: 'success', context: 'trip-api - trip-planner', description: 'Success - trip-planner-production.up.railway.app', target_url: 'https://railway.com/project/167c1f3d-d98f-4ccc-853d-2fd267d1167c/service/a1206447-4815-4d17-8190-4dfa9c31a09d?id=cf4b4e08-52f1-4ec4-81a3-1b2f6214cf4b&environmentId=bb53b13e-bcb3-40d9-838d-5026bb36bb53', created_at: '2026-10-28T11:09:59Z' }
]
const deploymentFixture = [
  { id: 7410088417, sha: commit, environment: 'trip-api / production', creator: { login: 'railway-app[bot]' }, payload: { environmentId: 'bb53b13e-bcb3-40d9-838d-5026bb36bb53' }, created_at: '2026-10-28T11:07:53Z' }
]
const receiptsFixture = {
  '7410088417': [{ id: 20900183006, state: 'success', environment_url: 'https://railway.com/project/167c1f3d-d98f-4ccc-853d-2fd267d1167c?environmentId=bb53b13e-bcb3-40d9-838d-5026bb36bb53', created_at: '2026-10-28T11:10:02Z' }, { id: 20900032428, state: 'in_progress', created_at: '2026-10-28T11:07:53Z' }]
}
function fixture() {
  const statuses = structuredClone(statusFixture), deployments = structuredClone(deploymentFixture), receipts = structuredClone(receiptsFixture)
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
    if (program === 'gh' && args[0] === 'api') {
      if (args[1].includes(`/commits/${commit}/statuses`)) return JSON.stringify(statuses)
      if (args[1].includes('deployments?')) return JSON.stringify(deployments)
      const id = /deployments\/(\d+)\/statuses/.exec(args[1])?.[1]
      if (id) return JSON.stringify(receipts[id as keyof typeof receipts] ?? [])
    }
    throw new Error(`Unexpected command ${program} ${args.join(' ')}`)
  })
  const provider = vi.fn(async (url: string) => { throw new Error(`Unexpected provider URL ${url}`) })
  vi.stubGlobal('fetch', provider)
  const reserveRemote = vi.fn()
  const options: RepositoryProbeOptions = { sourceRepo: '/atelier', run, reserveRemote }
  return { options, run, statuses, deployments, receipts, reserveRemote, provider, setPr: (value: typeof prInfo) => { prInfo = value } }
}

const notecardPr = 'https://github.com/ACMECorp/notecard2/pull/42'
const notecardReview = () => ({ ...review(), repositoryPath: '/notecard', pullRequestUrl: notecardPr, remoteBranch: 'master',
  deploymentTargets: [{ provider: 'railway', label: 'NoteCard server', url: 'https://notecard-server-production.up.railway.app' }] })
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
  Object.assign(f.statuses[0], { context: 'notecard-server - notecard-server', description: 'Success - notecard-server-production.up.railway.app',
    target_url: 'https://railway.com/project/bb7b8047-95ba-43a7-8823-71d85006bb7b/service/a59dacf9-e9ef-4fb7-87f9-8dce51c8a59d?id=deployment-42&environmentId=b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc' })
  Object.assign(f.deployments[0], { environment: 'notecard-server / production', payload: { environmentId: 'b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc' } })
  f.receipts['7410088417'][0].environment_url = 'https://railway.com/project/bb7b8047-95ba-43a7-8823-71d85006bb7b?environmentId=b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc'
  return f
}

describe('Railway production releases', () => {
  it('proves NoteCard master and its Railway release using one git reservation', async () => {
    const f = notecardFixture(), input = notecardReview()
    const proof = await verifyRepositoryDeployment(input, f.options)
    expect(proof).toMatchObject({ defaultBranch: 'master', canonicalRepo: 'github.com/acmecorp/notecard2', commit })
    expect(f.run).toHaveBeenCalledWith('/notecard', 'git', ['fetch', '--quiet', 'origin', '+refs/heads/master:refs/remotes/origin/master'], expect.any(AbortSignal))
    expect(f.run).toHaveBeenCalledWith('/notecard', 'git', ['merge-base', '--is-ancestor', commit, 'refs/remotes/origin/master'], expect.any(AbortSignal))
    expect(f.run.mock.calls.some(call => call[2].some(arg => arg === 'main' || arg.endsWith('/main')))).toBe(false)
    expect(f.reserveRemote.mock.calls.filter(([kind]) => kind === 'git')).toEqual([['git', 'github.com/acmecorp/notecard2']])
    const result = await verifyRepositoryTargets(proof, input, f.options)
    expect(result.state).toBe('success')
    expect(result.evidence).toMatchObject([
      { provider: 'railway', status: 'success', identity: { environment: 'notecard-server / production', environmentId: 'b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc' }, repository: 'github.com/acmecorp/notecard2', pullRequestUrl: notecardPr, reviewedCommit: reviewed, commit, liveCommit: commit }
    ])
  })
  it('verifies the newest Railway release for Trip', async () => {
    const { options } = fixture()
    const proof = await verifyRepositoryDeployment(review(), options)
    const result = await verifyRepositoryTargets(proof, review(), options)
    expect(result.state).toBe('success')
    expect(result.output.condition).toBe('deployed')
    expect(result.output.testChecklist).toEqual(review().findings)
    expect(result.evidence).toMatchObject([
      { deploymentId: 7410088417, deploymentStatusId: 20900183006, statusId: 58300567123, identity: { context: 'trip-api - trip-planner', project: '167c1f3d-d98f-4ccc-853d-2fd267d1167c', service: 'a1206447-4815-4d17-8190-4dfa9c31a09d' } }
    ])
  })
  it('rejects a newer failed Railway status', async () => {
    const f = fixture()
    f.statuses.push({ ...f.statuses[0], id: 58300567124, state: 'failure', description: 'Deployment failed', created_at: '2026-10-28T11:12:00Z' })
    await expect(verifyRepositoryTargets(await verifyRepositoryDeployment(review(), f.options), review(), f.options)).rejects.toBeInstanceOf(InvalidDeployment)
  })
})

it('rejects incomplete HTTPS identity in any newer same-context Railway status', async () => {
  const f = fixture(), proof = await verifyRepositoryDeployment(review(), f.options)
  const incomplete = new URL(f.statuses[0].target_url)
  incomplete.searchParams.delete('environmentId')
  f.statuses.push({ ...f.statuses[0], id: 58300567124, state: 'failure', target_url: incomplete.toString(), description: 'Deployment failed', created_at: '2026-10-28T11:12:00Z' })
  // A still newer, positively unrelated status must not hide the ambiguous one.
  f.statuses.push({ ...f.statuses[0], id: 58300567125, target_url: f.statuses[0].target_url.replace('environmentId=', 'environmentId=other-'), description: 'Unrelated target', created_at: '2026-10-28T11:13:00Z' })
  await expect(verifyRepositoryTargets(proof, review(), f.options)).rejects.toThrow('較新狀態')
  await expect(verifyRepositoryTargets(proof, review(), f.options)).rejects.toBeInstanceOf(InvalidDeployment)
})

describe('superseded Railway deploys', () => {
  const live = 'c'.repeat(40)
  const liveId = '11111111-2222-4333-8444-555555555555'
  async function superseded() {
    const f = fixture(), original = f.run.getMockImplementation()!
    const input = review()
    const proof = await verifyRepositoryDeployment(input, f.options)
    f.receipts['7410088417'].unshift({ ...f.receipts['7410088417'][0], id: 20900183007, state: 'inactive', created_at: '2026-10-29T11:10:02Z' })
    const active = { id: liveId, projectId: '167c1f3d-d98f-4ccc-853d-2fd267d1167c', serviceId: 'a1206447-4815-4d17-8190-4dfa9c31a09d',
      environmentId: 'bb53b13e-bcb3-40d9-838d-5026bb36bb53', createdAt: '2026-10-28T10:00:00Z', status: 'SUCCESS', meta: { repo: 'ACMECorp/trip-planner', branch: 'main', commitHash: live } }
    const response = { data: { deployment: { ...active, id: 'cf4b4e08-52f1-4ec4-81a3-1b2f6214cf4b', status: 'REMOVED', createdAt: '2026-10-28T11:09:59Z', meta: { ...active.meta, commitHash: commit } },
      deployments: { edges: [] as { node: typeof active }[], pageInfo: { hasNextPage: false } },
      serviceInstance: { serviceId: active.serviceId, environmentId: active.environmentId, activeDeployments: [active] } } }
    f.run.mockImplementation(async (repo, program, args, signal) => program === 'railway' ? JSON.stringify(response) : original(repo, program, args, signal))
    return { f, input, proof, active, response, verify: () => verifyRepositoryTargets(proof, input, f.options) }
  }
  it('preserves the reviewed merge and UAT gate when only the live descendant has Railway evidence', async () => {
    const s = await superseded()
    const original = s.f.run.getMockImplementation()!
    const creator = { login: 'railway-app[bot]' }
    const status = { ...statusFixture[0], creator, target_url: statusFixture[0].target_url.replace(s.response.data.deployment.id, liveId) }
    const deployment = { ...deploymentFixture[0], sha: live }
    const environment = { id: s.active.environmentId, name: 'production', projectId: s.active.projectId }
    s.f.run.mockImplementation(async (repo, program, args, signal) => {
      if (program === 'railway') return JSON.stringify({ data: { environment, serviceInstance: s.response.data.serviceInstance } })
      if (program === 'gh' && args[0] === 'api') {
        if (args[1].includes(commit)) return '[]'
        if (args[1].includes(`commits/${live}/statuses`)) return JSON.stringify([status])
        if (args[1].includes('deployments?')) return JSON.stringify([deployment])
        if (args[1].includes(`deployments/${deployment.id}/statuses`)) return JSON.stringify([{ ...receiptsFixture['7410088417'][0], creator }])
      }
      return original(repo, program, args, signal)
    })
    const input = { ...s.input, mandatoryUat: true }
    const snapshot: RepositoryEvidenceSnapshot = {}
    const probe = () => verifyRepositoryTargets(s.proof, input, { ...s.f.options, snapshot })
    await expect(probe()).resolves.toMatchObject({ state: 'success', output: {
      condition: 'deployed_needs_uat', mergedCommitSha: commit, reviewedCommitSha: reviewed,
      deployments: [{ mergedCommitSha: commit, liveCommitSha: live, liveDeployment: { id: liveId, commit: live } }]
    } })
    s.active.status = 'REMOVED'
    await expect(probe()).rejects.toBeInstanceOf(InvalidDeployment)
  })
  it('accepts historical success then inactive only when the current scoped deployment contains the pinned merge', async () => {
    const s = await superseded()
    await expect(s.verify()).resolves.toMatchObject({ state: 'success', output: { commitSha: commit }, evidence: [{ commit, liveCommit: live, repository: 'github.com/acmecorp/trip-planner', pullRequestUrl: pr, reviewedCommit: reviewed,
      deploymentId: 7410088417, deploymentStatusId: 20900183007, historicalSuccessStatusId: 20900183006,
      liveDeployment: { id: liveId, commit: live } }] })
    expect(s.f.run).toHaveBeenCalledWith('/trip', 'git', ['merge-base', '--is-ancestor', commit, live], expect.any(AbortSignal))
    expect(s.f.run.mock.calls.filter(call => call[2][0] === 'fetch')).toHaveLength(1)
  })
  type Superseded = Awaited<ReturnType<typeof superseded>>
  type Row = [string, (s: Superseded) => void, typeof InvalidDeployment | typeof PendingDeployment]
  const unrelatedId = '00000000-0000-4000-8000-000000000000'
  const ancestry = (code: number) => (s: Superseded) => {
    const previous = s.f.run.getMockImplementation()!
    s.f.run.mockImplementation(async (repo, program, args, signal) => {
      if (program === 'git' && args[0] === 'merge-base' && args[3] === live) throw Object.assign(new Error('ancestry'), { code })
      return previous(repo, program, args, signal)
    })
  }
  const building = (s: Superseded, patch: Partial<Superseded['active']> = {}) => {
    ancestry(1)(s)
    s.response.data.deployments.edges.push({ node: { ...s.active, id: unrelatedId, status: 'BUILDING', createdAt: '2026-10-29T11:09:59Z',
      meta: { ...s.active.meta, commitHash: 'd'.repeat(40) }, ...patch } })
  }
  it.each<Row>([
    ...['QUEUED', 'BUILDING'].map((status): Row => [`older live with newer ${status} descendant`, s => building(s, { status }), PendingDeployment]),
    ['older live with failed successor', s => building(s, { status: 'FAILED' }), InvalidDeployment],
    ['older live with stale build', s => building(s, { createdAt: '2026-10-28T09:00:00Z' }), InvalidDeployment],
    ['older live with unrelated build', s => building(s, { meta: { ...s.active.meta } }), InvalidDeployment],
    ...(['serviceId'] as const).map((field): Row => [`older live with other build ${field}`, s => building(s, { [field]: unrelatedId }), InvalidDeployment]),
    ...(['branch'] as const).map((field): Row => [`older live with other build ${field}`, s => building(s, { meta: { ...s.active.meta, commitHash: 'd'.repeat(40), [field]: 'other' } }), InvalidDeployment]),
    ['incomplete pending list', s => { ancestry(1)(s); s.response.data.deployments.pageInfo.hasNextPage = true }, PendingDeployment],
    // GitHub history: a newer non-success receipt or a missing success is never masked.
    ...['failure', 'in_progress'].map((state): Row => [`newer historical ${state} receipt`, (s: Superseded) => { s.f.receipts['7410088417'].push({ id: 20900183008, state, created_at: '2026-10-29T10:10:02Z' }) }, InvalidDeployment]),
    ['no historical success', s => { s.f.receipts['7410088417'].splice(1) }, InvalidDeployment],
    ['failed commit status', s => { s.f.statuses[0].state = 'failure' }, InvalidDeployment],
    // The current live deployment must share the declared scope and source.
    ...(['projectId', 'serviceId', 'environmentId'] as const).map((field): Row => [`live ${field}`, (s: Superseded) => { s.active[field] = unrelatedId }, InvalidDeployment]),
    ...(['repo', 'branch', 'commitHash'] as const).map((field): Row => [`live meta.${field}`, (s: Superseded) => { s.active.meta[field] = 'unrelated' }, InvalidDeployment]),
    // The original native deployment binds the exact merge SHA and service.
    ...(['id', 'projectId', 'serviceId', 'environmentId'] as const).map((field): Row => [`original ${field}`, (s: Superseded) => { s.response.data.deployment[field] = unrelatedId }, InvalidDeployment]),
    ['original SHA', s => { s.response.data.deployment.meta.commitHash = live }, InvalidDeployment],
    ['current service scope', s => { s.response.data.serviceInstance.serviceId = 'other' }, InvalidDeployment],
    ['status without deployment id', s => { s.f.statuses[0].target_url = s.f.statuses[0].target_url.replace(/id=[^&]+&/, '') }, InvalidDeployment],
    ...['FAILED', 'REMOVED'].map((state): Row => [`current ${state}`, (s: Superseded) => { s.active.status = state }, InvalidDeployment]),
    ...['BUILDING', 'UNKNOWN'].map((state): Row => [`current ${state}`, (s: Superseded) => { s.active.status = state }, PendingDeployment]),
    ['no active deployment', s => { s.response.data.serviceInstance.activeDeployments = [] }, PendingDeployment],
    ['two active deployments', s => { s.response.data.serviceInstance.activeDeployments.push({ ...s.active, id: '22222222-2222-4333-8444-555555555555' }) }, PendingDeployment],
    ['live deploy without the merge (ancestry exit 1)', ancestry(1), InvalidDeployment],
    ['live deploy not fetched yet (ancestry exit 128)', ancestry(128), PendingDeployment]
  ])('never claims success over an old receipt when %s', async (_name, mutate, kind) => {
    const s = await superseded(); mutate(s)
    await expect(s.verify()).rejects.toBeInstanceOf(kind)
    expect(s.f.run.mock.calls.filter(call => call[2][0] === 'fetch')).toHaveLength(1)
  })
  it.each(['removed', 'building then live', 'building then failed'] as const)('refreshes current native state with cached history: %s', async transition => {
    const s = await superseded(), snapshot: RepositoryEvidenceSnapshot = {}
    const probe = () => verifyRepositoryTargets(s.proof, s.input, { ...s.f.options, snapshot })
    if (transition === 'removed') {
      await expect(probe()).resolves.toMatchObject({ state: 'success' })
      s.active.status = 'REMOVED'
      await expect(probe()).rejects.toBeInstanceOf(InvalidDeployment)
    } else {
      building(s)
      await expect(probe()).rejects.toBeInstanceOf(PendingDeployment)
      const candidate = s.response.data.deployments.edges[0].node
      candidate.status = transition === 'building then live' ? 'SUCCESS' : 'FAILED'
      if (candidate.status === 'SUCCESS') {
        s.response.data.serviceInstance.activeDeployments = [candidate]
        await expect(probe()).resolves.toMatchObject({ state: 'success', evidence: [{ liveCommit: candidate.meta.commitHash }] })
      } else await expect(probe()).rejects.toBeInstanceOf(InvalidDeployment)
    }
    expect(s.f.run.mock.calls.filter(call => call[1] === 'railway')).toHaveLength(2)
  })
  const graphql = (code: string) => async () => JSON.stringify({ errors: [{ message: 'private-token', extensions: { code } }] })
  const cliFailure = (detail: string, extra: Record<string, unknown> = { stderr: detail }) => async (): Promise<string> => { throw Object.assign(new Error(detail), extra) }
  // Escalate what waiting cannot fix, retry the rest; never surface provider output.
  it.each<[string, () => Promise<string>, typeof InvalidDeployment | typeof DeploymentTransportError, boolean]>([
    ['malformed JSON', async () => 'not-json private-token', DeploymentTransportError, false],
    ['GraphQL error without a code', async () => '{"errors":[{"message":"private-token"}]}', DeploymentTransportError, false],
    ['GraphQL UNAUTHENTICATED', graphql('UNAUTHENTICATED'), InvalidDeployment, false],
    ['GraphQL FORBIDDEN', graphql('FORBIDDEN'), InvalidDeployment, false],
    ['GraphQL RATE_LIMITED', graphql('RATE_LIMITED'), DeploymentTransportError, true],
    ['missing local CLI', cliFailure('private-token', { code: 'ENOENT' }), InvalidDeployment, false],
    ['CLI HTTP 401', cliFailure('HTTP 401 private-token'), InvalidDeployment, false],
    ['CLI HTTP 429', cliFailure('HTTP 429 private-token'), DeploymentTransportError, true],
    ['CLI connection failure', cliFailure('connection failed private-token'), DeploymentTransportError, false]
  ])('classifies Railway %s without exposing the response', async (_name, railway, kind, rateLimited) => {
    const s = await superseded(), previous = s.f.run.getMockImplementation()!
    s.f.run.mockImplementation(async (repo, program, args, signal) => program === 'railway' ? railway() : previous(repo, program, args, signal))
    const error = await s.verify().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(kind)
    expect(Boolean((error as { rateLimited?: boolean }).rateLimited)).toBe(rateLimited)
    expect(String(error)).not.toContain('private-token')
  })
  it('reserves the native request before invoking the local Railway CLI', async () => {
    const s = await superseded()
    const original = s.f.run.getMockImplementation()!
    const steps: string[] = []
    s.f.options.reserveRemote = async (kind, scope) => {
      expect(kind).toBe('http')
      expect(scope).toBe(s.proof.canonicalRepo)
      steps.push('reserve')
    }
    s.f.run.mockImplementation(async (repo, program, args, signal) => {
      if (program === 'railway') steps.push('railway')
      return original(repo, program, args, signal)
    })
    await expect(s.verify()).resolves.toMatchObject({ state: 'success' })
    expect(steps.slice(-2)).toEqual(['reserve', 'railway'])
  })
})

describe('Railway deployment failure classification', () => {
  const railwayIdentity = { context: 'trip-api - trip-planner', environment: 'trip-api / production', creator: 'railway-app[bot]', project: '167c1f3d-d98f-4ccc-853d-2fd267d1167c',
    service: 'a1206447-4815-4d17-8190-4dfa9c31a09d', environmentId: 'bb53b13e-bcb3-40d9-838d-5026bb36bb53' }
  const targetsOutcome = async (f: ReturnType<typeof fixture>, input: Record<string, unknown>, options: Partial<RepositoryProbeOptions> = {}) =>
    verifyRepositoryTargets(await verifyRepositoryDeployment(input, f.options), input, { ...f.options, ...options })
  it('waits while Railway is still deploying or has not posted a status, and escalates statuses that never bind', async () => {
    const deploying = fixture()
    Object.assign(deploying.statuses[0], { state: 'pending', description: 'Railway is deploying the service' })
    await expect(targetsOutcome(deploying, review())).rejects.toBeInstanceOf(PendingDeployment)
    const absent = fixture(); absent.statuses.splice(0, 1)
    await expect(targetsOutcome(absent, review())).rejects.toBeInstanceOf(PendingDeployment)
    const other = fixture(); other.statuses[0].description = 'Success - other-service-production.up.railway.app'
    await expect(targetsOutcome(other, review())).rejects.toBeInstanceOf(InvalidDeployment)
    const twice = fixture()
    twice.statuses.push({ ...twice.statuses[0], id: 58300567126, target_url: twice.statuses[0].target_url.replace('a1206447', 'b1206447') })
    await expect(targetsOutcome(twice, review())).rejects.toThrow('唯一對應')
    await expect(targetsOutcome(twice, review())).rejects.toBeInstanceOf(InvalidDeployment)
  })
  it('waits for a Railway deployment record while its status is pending and escalates when it never appears', async () => {
    const input = { ...review(), deploymentTargets: [{ ...review().deploymentTargets[0], identity: railwayIdentity }] }
    const pending = fixture(); pending.deployments.splice(0, 1); pending.statuses[0].state = 'pending'
    await expect(targetsOutcome(pending, input)).rejects.toBeInstanceOf(PendingDeployment)
    const settled = fixture(); settled.deployments.splice(0, 1)
    await expect(targetsOutcome(settled, input)).rejects.toBeInstanceOf(InvalidDeployment)
  })
})

