import { generateKeyPairSync } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadExtensions } from '@atelier-main/extensions/loader'
import { extensionLoaded, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import {
  deploymentCoverage, deploymentCoverageBlocker, deploymentTargetDigest, DeploymentTransportError,
  InvalidDeployment, PendingDeployment, verifyPublicationTargets, verifyRepositoryDeployment,
  verifyRepositoryTargets, type DeploymentCommand, type RepositoryDeploymentProof,
  type RepositoryEvidenceSnapshot, type RepositoryProbeOptions
} from '@atelier-main/repository-deployment-proof'

let installRoot: string | undefined
let testFlightConfig: string | undefined
beforeAll(() => {
  resetExtensionsForTest()
  installRoot = mkdtempSync(join(tmpdir(), 'atelier-vercel-integration-'))
  const packages = {
    'atelier-github-publication': [process.env.ATELIER_GITHUB_PUBLICATION_EXTENSION_ROOT ?? fileURLToPath(new URL('../atelier-github-publication/', import.meta.url))],
    'atelier-vercel': [fileURLToPath(new URL('.', import.meta.url)), 'preview-status.cjs'],
    'atelier-railway': [process.env.ATELIER_RAILWAY_EXTENSION_ROOT ?? fileURLToPath(new URL('../atelier-railway/', import.meta.url))],
    'atelier-render': [process.env.ATELIER_RENDER_EXTENSION_ROOT ?? fileURLToPath(new URL('../atelier-render/', import.meta.url))],
    'atelier-testflight': [process.env.ATELIER_TESTFLIGHT_EXTENSION_ROOT ?? fileURLToPath(new URL('../atelier-testflight/', import.meta.url)), 'apple-reader.cjs']
  }
  for (const [id, [root, ...extraFiles]] of Object.entries(packages)) {
    const directory = join(installRoot, 'extensions', id)
    mkdirSync(directory, { recursive: true })
    for (const filename of ['package.json', 'index.cjs', ...extraFiles]) {
      copyFileSync(join(root, filename), join(directory, filename))
    }
  }
  const enabled = Object.keys(packages)
  writeFileSync(join(installRoot, 'extensions.json'), JSON.stringify({ enabled }))
  loadExtensions(installRoot)
  expect(enabled.every(extensionLoaded)).toBe(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (testFlightConfig) rmSync(testFlightConfig, { force: true })
  testFlightConfig = undefined
})
afterAll(() => {
  resetExtensionsForTest()
  if (installRoot) rmSync(installRoot, { recursive: true, force: true })
})

const commit = '6fe639684c8e75bf941874325359bec96fe63968'
const reviewed = '2f68d174c6046cd5ce2450b2123122d12f68d174'
const pr = 'https://github.com/ACMECorp/trip-planner/pull/68'
const review = () => ({ decision: 'merged', repositoryPath: '/trip', mergedCommitSha: commit, reviewedCommitSha: reviewed, pullRequestUrl: pr,
  deploymentTargets: [{ provider: 'railway', label: 'Arbitrary user-facing label', url: 'https://trip-planner-production.up.railway.app' }, { provider: 'vercel', label: 'Another arbitrary label', url: 'https://trip-system.vercel.app' }], findings: ['Check real desktop layout.'] })
// Minimal projection of one provider response, with synthetic identifiers.
const statusFixture = [
  { id: 58300420529, state: 'success', context: 'Vercel', target_url: 'https://vercel.com/acmecorps-projects/trip-system/DGzF2OnUuyDG2zJbYo3OOdgUaVNj', created_at: '2026-10-28T11:07:56Z' },
  { id: 58300567123, state: 'success', context: 'trip-api - trip-planner', description: 'Success - trip-planner-production.up.railway.app', target_url: 'https://railway.com/project/167c1f3d-d98f-4ccc-853d-2fd267d1167c/service/a1206447-4815-4d17-8190-4dfa9c31a09d?id=cf4b4e08-52f1-4ec4-81a3-1b2f6214cf4b&environmentId=bb53b13e-bcb3-40d9-838d-5026bb36bb53', created_at: '2026-10-28T11:09:59Z' }
]
const deploymentFixture = [
  { id: 7410089623, sha: commit, environment: 'Production', creator: { login: 'vercel[bot]' }, created_at: '2026-10-28T11:07:57Z' },
  { id: 7410088417, sha: commit, environment: 'trip-api / production', creator: { login: 'railway-app[bot]' }, payload: { environmentId: 'bb53b13e-bcb3-40d9-838d-5026bb36bb53' }, created_at: '2026-10-28T11:07:53Z' }
]
const receiptsFixture = {
  '7410089623': [{ id: 20900036919, state: 'success', environment_url: 'https://trip-system-7kqzwhpv2-acmecorps-projects.vercel.app', created_at: '2026-10-28T11:07:57Z' }],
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
  // Synthetic authoritative provider response. Saved GitHub-only hostnames
  // cannot prove Vercel project identity; live rollout must acquire this receipt.
  const vercel = { id: 'dpl_DGzF2OnUuyDG2zJbYo3OOdgUaVNj', name: 'trip-system', team: { slug: 'acmecorps-projects' },
    gitSource: { type: 'github', sha: commit, org: 'ACMECorp', repo: 'trip-planner' }, target: 'production', readyState: 'READY',
    aliasAssigned: true, aliasError: null as { code: string; message: string } | null, readySubstate: 'PROMOTED',
    url: 'trip-system-7kqzwhpv2-acmecorps-projects.vercel.app' }
  const provider = vi.fn(async (url: string) => {
    if (!url.startsWith('https://api.vercel.com/v13/deployments/')) throw new Error(`Unexpected provider URL ${url}`)
    return { ok: true, status: 200, json: async () => structuredClone(vercel) }
  })
  vi.stubGlobal('fetch', provider)
  const reserveRemote = vi.fn()
  const options: RepositoryProbeOptions = { sourceRepo: '/atelier', run, reserveRemote, env: { VERCEL_TOKEN: 'fixture-token' } }
  return { options, run, statuses, deployments, receipts, reserveRemote, vercel, provider, setPr: (value: typeof prInfo) => { prInfo = value } }
}

const notecardPr = 'https://github.com/ACMECorp/notecard2/pull/42'
const notecardReview = () => ({ ...review(), repositoryPath: '/notecard', pullRequestUrl: notecardPr, remoteBranch: 'master',
  deploymentTargets: [{ provider: 'vercel', label: 'NoteCard UI', url: 'https://notecard-ui.vercel.app' },
    { provider: 'railway', label: 'NoteCard server', url: 'https://notecard-server-production.up.railway.app' }] })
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
  f.statuses[0].target_url = 'https://vercel.com/acmecorps-projects/notecard-ui/DGzF2OnUuyDG2zJbYo3OOdgUaVNj'
  Object.assign(f.statuses[1], { context: 'notecard-server - notecard-server', description: 'Success - notecard-server-production.up.railway.app',
    target_url: 'https://railway.com/project/bb7b8047-95ba-43a7-8823-71d85006bb7b/service/a59dacf9-e9ef-4fb7-87f9-8dce51c8a59d?id=deployment-42&environmentId=b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc' })
  Object.assign(f.deployments[1], { environment: 'notecard-server / production', payload: { environmentId: 'b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc' } })
  f.receipts['7410088417'][0].environment_url = 'https://railway.com/project/bb7b8047-95ba-43a7-8823-71d85006bb7b?environmentId=b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc'
  Object.assign(f.vercel, { name: 'notecard-ui', url: 'notecard-ui-deployment-acmecorps-projects.vercel.app' })
  f.vercel.gitSource.repo = 'notecard2'
  return f
}

describe('Vercel production publication', () => {
  it('proves NoteCard master with Vercel and Railway using one git reservation', async () => {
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
      { provider: 'vercel', status: 'success', identity: { project: 'acmecorps-projects/notecard-ui' }, repository: 'github.com/acmecorp/notecard2', pullRequestUrl: notecardPr, reviewedCommit: reviewed, commit, liveCommit: commit },
      { provider: 'railway', status: 'success', identity: { environment: 'notecard-server / production', environmentId: 'b0bc4aa1-659d-4ec0-8104-d7fc0655b0bc' }, repository: 'github.com/acmecorp/notecard2', pullRequestUrl: notecardPr, reviewedCommit: reviewed, commit, liveCommit: commit }
    ])
  })
  it('verifies Trip receipts with authoritative Vercel identity and newest attempt', async () => {
    const { options } = fixture()
    const proof = await verifyRepositoryDeployment(review(), options)
    const result = await verifyRepositoryTargets(proof, review(), options)
    expect(result.state).toBe('success')
    expect(result.output.condition).toBe('deployed')
    expect(result.output.testChecklist).toEqual(review().findings)
    expect(result.evidence).toMatchObject([
      { deploymentId: 7410088417, deploymentStatusId: 20900183006, statusId: 58300567123, identity: { context: 'trip-api - trip-planner', project: '167c1f3d-d98f-4ccc-853d-2fd267d1167c', service: 'a1206447-4815-4d17-8190-4dfa9c31a09d' } },
      { deploymentId: 'dpl_DGzF2OnUuyDG2zJbYo3OOdgUaVNj', deploymentStatusId: 'dpl_DGzF2OnUuyDG2zJbYo3OOdgUaVNj', statusId: 58300420529, identity: { project: 'acmecorps-projects/trip-system', creator: 'vercel[bot]', environment: 'Production' } }
    ])
  })
  it.each<[string, (f: ReturnType<typeof fixture>) => void]>([
    ['another SHA', f => { f.vercel.gitSource.sha = 'a'.repeat(40) }],
    ['preview environment', f => { f.vercel.target = 'preview' }],
    ['another team', f => { f.vercel.team.slug = 'other-team' }],
    ['another deployment ID', f => { f.vercel.id = 'dpl_other' }],
    ['another source repository', f => { f.vercel.gitSource.repo = 'other-repo' }],
    ['generic CI status', f => { f.statuses[0].context = 'CI passed' }],
    ['sibling-prefix project', f => {
      f.receipts['7410089623'][0].environment_url = 'https://trip-system-api-7kqzwhpv2-acmecorps-projects.vercel.app'
      f.vercel.name = 'trip-system-api'; f.vercel.url = 'trip-system-api-7kqzwhpv2-acmecorps-projects.vercel.app'
    }],
    // A reduced anonymous API response is not an authoritative project receipt.
    ['hostname-only provider response', f => { f.provider.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: f.vercel.id, readyState: 'READY', target: 'production' }) as typeof f.vercel }) }],
    ['failed production alias', f => { f.vercel.aliasAssigned = false; f.vercel.aliasError = { code: 'alias_failed', message: 'Production alias could not be assigned' } }],
  ])('rejects %s', async (_name, mutate) => {
    const f = fixture(); mutate(f)
    await expect(verifyRepositoryTargets(await verifyRepositoryDeployment(review(), f.options), review(), f.options)).rejects.toThrow()
  })
  const targetsOutcome = async (f: ReturnType<typeof fixture>, input: Record<string, unknown>, options: Partial<RepositoryProbeOptions> = {}) =>
    verifyRepositoryTargets(await verifyRepositoryDeployment(input, f.options), input, { ...f.options, ...options })
  it('requires VERCEL_TOKEN for production evidence', async () => {
    const f = fixture()
    await expect(targetsOutcome(f, review(), { env: { VERCEL_TOKEN: '' } })).rejects.toBeInstanceOf(InvalidDeployment)
    await expect(targetsOutcome(f, review(), { env: { VERCEL_TOKEN: '' } })).rejects.toThrow('VERCEL_TOKEN')
  })
  it.each([404, 410])('escalates a Vercel deployment the API reports as %i', async status => {
    const f = fixture()
    f.provider.mockResolvedValue({ ok: false, status, json: async () => ({}) as typeof f.vercel })
    await expect(targetsOutcome(f, review())).rejects.toBeInstanceOf(InvalidDeployment)
  })
})

it.each(['building', 'queued', 'unassigned', 'missing-assignment', 'staged', 'rolling'])('holds a Vercel build that is %s until production publication', async state => {
  const f = fixture(), proof = await verifyRepositoryDeployment(review(), f.options)
  if (state === 'building') f.vercel.readyState = 'BUILDING'
  if (state === 'queued') f.vercel.readyState = 'QUEUED'
  if (state === 'unassigned') f.vercel.aliasAssigned = false
  if (state === 'missing-assignment') Reflect.deleteProperty(f.vercel, 'aliasAssigned')
  if (state === 'staged') f.vercel.readySubstate = 'STAGED'
  if (state === 'rolling') f.vercel.readySubstate = 'ROLLING'
  expect((await verifyRepositoryTargets(proof, review(), f.options)).state).toBe('pending')
  f.vercel.readyState = 'READY'; f.vercel.aliasAssigned = true; f.vercel.readySubstate = 'PROMOTED'
  expect((await verifyRepositoryTargets(proof, review(), f.options)).state).toBe('success')
})

it('resolves exact Vercel deployment despite 21 newer unrelated GitHub receipts and rechecks provider state', async () => {
  const f = fixture()
  const input = { ...review(), deploymentTargets: [review().deploymentTargets[1]] }
  const proof = await verifyRepositoryDeployment(input, f.options)
  f.deployments.unshift(...Array.from({ length: 21 }, (_, i) => ({ ...f.deployments[0], id: 8000000000 + i, created_at: `2026-10-29T11:00:${String(i).padStart(2, '0')}Z` })))
  const snapshot: RepositoryEvidenceSnapshot = {}, options = { ...f.options, snapshot }
  f.run.mockClear()
  expect((await verifyRepositoryTargets(proof, input, options)).state).toBe('success')
  expect(f.run.mock.calls.some(call => call[2][1]?.includes('deployments'))).toBe(false)
  f.vercel.readyState = 'ERROR'
  await expect(verifyRepositoryTargets(proof, input, options)).rejects.toThrow('最新部署失敗')
})


function customVercelFixture() {
  const f = fixture()
  f.statuses.splice(1)
  f.statuses[0].context = 'Vercel – trip-system'
  f.statuses.push({ ...f.statuses[0], id: 58300420530, state: 'failure', context: 'Vercel – trip-system-refactor',
    target_url: 'https://vercel.com/acmecorps-projects/trip-system-refactor/failed-refactor' })
  const input = { ...review(), deploymentTargets: [{ provider: 'vercel', label: 'Production website', url: 'https://www.example.com/' }] }
  const alias: Record<string, unknown> = { alias: 'www.example.com', deploymentId: f.vercel.id, projectId: 'prj_example', uid: 'alias_example', deployment: { id: f.vercel.id } }
  const deployment: Record<string, unknown> = { ...f.vercel, projectId: 'prj_example', team: { ...f.vercel.team, id: 'team_example' } }
  const current = { ...deployment, id: 'dpl_current', gitSource: { ...f.vercel.gitSource, sha: 'c'.repeat(40) } }
  const project = { id: 'prj_example', name: f.vercel.name, accountId: 'team_example', targets: { production: { id: current.id } } }
  const provider = vi.fn(async (url: string) => {
    if (url === 'https://api.vercel.com/v4/aliases/www.example.com?slug=acmecorps-projects') return { ok: true, status: 200, json: async () => structuredClone(alias) }
    if (url === 'https://api.vercel.com/v9/projects/prj_example?slug=acmecorps-projects'
      || url === 'https://api.vercel.com/v9/projects/trip-system?slug=acmecorps-projects') return { ok: true, status: 200, json: async () => structuredClone(project) }
    if (url === `https://api.vercel.com/v13/deployments/${current.id}?slug=acmecorps-projects&withGitRepoInfo=true`) return { ok: true, status: 200, json: async () => structuredClone(current) }
    if (url === `https://api.vercel.com/v13/deployments/${f.vercel.id}?slug=acmecorps-projects&withGitRepoInfo=true`) return { ok: true, status: 200, json: async () => structuredClone(deployment) }
    throw new Error(`Unexpected provider URL ${url}`)
  })
  vi.stubGlobal('fetch', provider)
  return { ...f, input, alias, deployment, current, provider }
}

describe('Vercel custom-domain publication identity', () => {
  it('binds the declared hostname through one fresh alias read and ignores an unrelated failed project', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    const original = structuredClone(f.input)
    f.reserveRemote.mockClear()
    const result = await verifyRepositoryTargets(proof, f.input, f.options)
    expect(result.state).toBe('success')
    expect(result.evidence).toMatchObject([{ deploymentId: f.vercel.id, identity: { context: 'Vercel – trip-system', project: 'acmecorps-projects/trip-system' } }])
    expect(f.provider).toHaveBeenCalledTimes(2)
    expect(f.input).toEqual(original)
  })
  it('keeps the reviewed merge and routes the live deployment through the custom domain', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    Object.assign(f.alias, { deploymentId: f.current.id, deployment: { id: f.current.id } })
    const result = await verifyRepositoryTargets(proof, f.input, f.options)
    expect(result.state).toBe('success')
    expect(result.evidence).toMatchObject([{ commit, liveCommit: f.current.gitSource.sha, statusId: f.statuses[0].id,
      supersededDeploymentId: f.vercel.id, deploymentId: f.current.id, domainAlias: { hostname: f.alias.alias, deploymentId: f.current.id } }])
  })
  it.each(['custom domain', 'project only'])('proves a blocked merge through later production (%s)', async kind => {
    const f = customVercelFixture()
    if (kind === 'project only') {
      f.statuses.splice(1, 1, { ...f.statuses[0], id: 42, state: 'failure', created_at: '2026-10-28T11:07:55Z',
        target_url: 'https://vercel.com/teams/invite' })
      Reflect.deleteProperty(f.input.deploymentTargets[0], 'url')
    }
    f.statuses[0].state = 'failure'
    Object.assign(f.alias, { deploymentId: f.current.id, deployment: { id: f.current.id } })
    const proof = await verifyRepositoryDeployment(f.input, f.options)
    const result = await verifyRepositoryTargets(proof, f.input, f.options)
    expect(result.state).toBe('success')
    expect(result.evidence).toMatchObject([{ commit, liveCommit: f.current.gitSource.sha, statusId: f.statuses[0].id,
      supersededDeploymentId: f.vercel.id, deploymentId: f.current.id }])
  })
  it.each(['an older commit', 'a commit outside the default branch'])('blocks a failed merge when the domain serves %s', async kind => {
    const f = customVercelFixture()
    f.statuses[0].state = 'failure'
    Object.assign(f.alias, { deploymentId: f.current.id, deployment: { id: f.current.id } })
    const proof = await verifyRepositoryDeployment(f.input, f.options)
    const run = f.run.getMockImplementation()!
    f.run.mockImplementation(async (repo, program, args, signal) => {
      if (program === 'git' && args[0] === 'merge-base' && (kind === 'an older commit'
        ? args[2] === commit && args[3] === f.current.gitSource.sha
        : args[2] === f.current.gitSource.sha && args[3] === 'refs/remotes/origin/main')) {
        throw Object.assign(new Error('unrelated'), { code: 1 })
      }
      return run(repo, program, args, signal)
    })
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toBeInstanceOf(InvalidDeployment)
  })
  type Custom = ReturnType<typeof customVercelFixture>
  const aliasChange = (changes: Record<string, unknown>) => (f: Custom) => { Object.assign(f.alias, changes) }
  const newerStatus = (changes: { state?: string }) => (f: Custom) => {
    f.statuses.push({ ...f.statuses[0], id: 58300420532, created_at: '2026-10-29T11:12:00Z', target_url: f.statuses[0].target_url.replace('DGzF2OnUuyDG2zJbYo3OOdgUaVNj', 'newer-deploy'), ...changes })
  }
  const olderCommitOnDomain = aliasChange({ deploymentId: 'dpl_previous', deployment: { id: 'dpl_previous' } })
  it.each<[string, (f: Custom) => void, typeof InvalidDeployment | typeof PendingDeployment]>([
    ['wrong hostname', aliasChange({ alias: 'another.example.com' }), InvalidDeployment],
    ['wrong deployment', aliasChange({ deploymentId: 'dpl_other' }), InvalidDeployment],
    ['inconsistent deployment', aliasChange({ deployment: { id: 'dpl_other' } }), InvalidDeployment],
    ['missing deployment', aliasChange({ deploymentId: undefined }), InvalidDeployment],
    ['missing project', aliasChange({ projectId: undefined }), InvalidDeployment],
    ['deleted alias', aliasChange({ deletedAt: 1 }), InvalidDeployment],
    ['redirect alias', aliasChange({ redirect: 'elsewhere.example.com' }), InvalidDeployment],
    ['microfrontend alias', aliasChange({ microfrontends: { defaultApp: { projectId: 'other' } } }), InvalidDeployment],
    // Never accept an old alias when a newer status points at another deployment.
    ['a newer status for another deployment', newerStatus({}), InvalidDeployment],
    // An obsolete pending status cannot hide a completed deployment whose domain differs.
    ['an obsolete pending status', f => { f.statuses.push({ ...f.statuses[0], state: 'pending', id: 1, created_at: '2026-10-27T10:00:00Z' }); olderCommitOnDomain(f) }, InvalidDeployment],
    ['a pending merge deploy while the domain serves an older commit', f => { f.statuses[0].state = 'pending'; olderCommitOnDomain(f) }, PendingDeployment],
    ['a newer pending deploy of the same commit', newerStatus({ state: 'pending' }), PendingDeployment]
  ])('refuses %s without scanning unrelated deployments', async (_name, mutate, kind) => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    mutate(f)
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toBeInstanceOf(kind)
    expect(f.provider.mock.calls.every(([url]) => /^\/v(?:4\/aliases|9\/projects)\//.test(new URL(url).pathname))).toBe(true)
  })
  it('requires the alias project to equal the independently read deployment project', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    f.deployment.projectId = 'prj_other'
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toThrow('project')
    expect(f.provider).toHaveBeenCalledTimes(2)
  })
  it('rejects ambiguous teams before making provider calls and ambiguous contexts after one alias read', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    const additional = { ...f.statuses[0], id: 58300420531, target_url: f.statuses[0].target_url.replace('acmecorps-projects', 'another-team') }
    f.statuses.push(additional)
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toBeInstanceOf(InvalidDeployment)
    expect(f.provider).not.toHaveBeenCalled()
    f.statuses.pop()
    f.statuses.push({ ...f.statuses[0], id: 58300420531, context: 'Vercel' })
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toBeInstanceOf(InvalidDeployment)
    expect(f.provider).toHaveBeenCalledTimes(1)
  })
  it('rechecks mutable aliases even when GitHub pagination is cached', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options), options = { ...f.options, snapshot: {} }
    expect((await verifyRepositoryTargets(proof, f.input, options)).state).toBe('success')
    f.alias.deploymentId = 'dpl_other'
    await expect(verifyRepositoryTargets(proof, f.input, options)).rejects.toBeInstanceOf(InvalidDeployment)
    expect(f.provider).toHaveBeenCalledTimes(3)
  })
  it.each([401, 403, 404, 410, 429, 503])('classifies alias HTTP %i without exposing its response', async status => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    f.provider.mockResolvedValue({ ok: false, status, headers: new Headers({ 'retry-after': '60' }), json: async () => ({ secret: 'do-not-log' }) } as never)
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toBeInstanceOf(status >= 429 ? DeploymentTransportError : InvalidDeployment)
    expect(f.provider).toHaveBeenCalledTimes(1)
  })
  it('requires a token and does not request the declared hostname directly', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    await expect(verifyRepositoryTargets(proof, f.input, { ...f.options, env: { VERCEL_TOKEN: '' } })).rejects.toThrow('VERCEL_TOKEN')
    expect(f.provider).not.toHaveBeenCalled()
  })
  it('reserves the alias read before provider I/O and preserves admission failures', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    const denied = new Error('No remote request admission')
    f.reserveRemote.mockReset().mockResolvedValueOnce(undefined).mockRejectedValueOnce(denied)
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toBe(denied)
    expect(f.provider).not.toHaveBeenCalled()
  })
  it('keeps provider credentials and private alias fields out of evidence and errors', async () => {
    const f = customVercelFixture(), proof = await verifyRepositoryDeployment(f.input, f.options)
    f.alias.protectionBypass = { secret: 'private-alias-token' }
    const result = await verifyRepositoryTargets(proof, f.input, f.options)
    expect(JSON.stringify(result)).not.toContain('private-alias-token')
    expect(result.evidence[0].domainAlias).toEqual({ hostname: 'www.example.com', aliasId: 'alias_example', projectId: 'prj_example', deploymentId: f.vercel.id })
    f.provider.mockRejectedValue(new Error('Network failure with Bearer private-api-token'))
    await expect(verifyRepositoryTargets(proof, f.input, f.options)).rejects.toThrow('Vercel 部署證據查詢暫時失敗。')
  })
})

describe('aggregating Vercel alongside Railway and TestFlight', () => {
  it.each(['verified', 'pending', 'human', 'invalid'] as const)('aggregates three declared Trip targets with TestFlight %s', async disposition => {
    const f = fixture()
    const receipts = mkdtempSync(join(installRoot!, 'build-'))
    const receiptPath = join(receipts, 'release.json')
    const isolatedRoot = process.env.ATELIER_TEST_ISOLATION_DIR
    if (!isolatedRoot) throw new Error('TestFlight fixtures need the Atelier test profile')
    const config = join(isolatedRoot, 'home', '.config', 'atelier')
    writeFileSync(receiptPath, JSON.stringify({
      commit: disposition === 'invalid' ? reviewed : commit, version: '1.2.3', build: 42,
      status: 'uploaded', steps: { upload: 'passed' }
    }))
    if (disposition !== 'human' && disposition !== 'invalid') {
      mkdirSync(config, { recursive: true })
      const privateKeyPath = join(receipts, 'fixture.p8')
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      writeFileSync(privateKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
      testFlightConfig = join(config, 'testflight.json')
      writeFileSync(testFlightConfig,
        JSON.stringify({ keyId: 'fixture-key-id', keyType: 'individual', privateKeyPath }), { mode: 0o600 })
    }

    const ios = { provider: 'testflight', label: 'Trip iOS — app.trip / 1.2.3 (42)', evidence: { receiptPath } }
    const input = { ...review(), deploymentTargets: [...review().deploymentTargets, ios] }
    const options = { ...f.options, env: { ...f.options.env, TESTFLIGHT_RECEIPTS_DIR: receipts } }
    const proof = await verifyRepositoryDeployment(input, options)
    const apple = vi.fn(async (url: URL) => {
      if (url.pathname === '/v1/apps') return Response.json({ data: [{ id: 'app', type: 'apps', attributes: { bundleId: 'app.trip' } }] })
      if (url.pathname !== '/v1/builds') throw new Error('Unexpected App Store Connect request')
      return Response.json(disposition === 'pending' ? { data: [] } : {
        data: [{ id: 'build', type: 'builds', attributes: { version: '42', processingState: 'VALID', expired: false },
          relationships: { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'version' } } } }],
        included: [{ id: 'version', type: 'preReleaseVersions', attributes: { version: '1.2.3' } }]
      })
    })
    vi.stubGlobal('fetch', async (request: string | URL) => {
      const url = new URL(request)
      return url.origin === 'https://api.appstoreconnect.apple.com' ? apple(url) : f.provider(url.href)
    })
    if (disposition === 'invalid') {
      await expect(verifyRepositoryTargets(proof, input, options)).rejects.toThrow('上傳收據的版本與合併版本不符')
      expect(apple).not.toHaveBeenCalled()
      return
    }

    const result = await verifyRepositoryTargets(proof, input, options)
    expect(result.state, result.manual.map(item => item.reason).join(', ')).toBe(
      disposition === 'verified' ? 'success' : disposition === 'human' ? 'needs_human' : 'pending')
    expect(result.output.condition).toBe(disposition === 'human' ? 'verification_needs_uat' : 'deployed')
    const coverage = deploymentCoverage(input, result.evidence, result.manual, false, commit)
    expect(coverage.targets).toHaveLength(3)
    expect(coverage.targets.map(item => item.disposition)).toEqual(['verified', 'verified', disposition === 'human' ? 'human_verification_required' : disposition])
    expect(deploymentCoverageBlocker(input, coverage, commit)).toBeNull()
    expect(apple).toHaveBeenCalledTimes(disposition === 'human' ? 0 : 2)
    if (disposition === 'human') {
      expect(result.manual).toMatchObject([{ provider: 'testflight', label: ios.label, bundleId: 'app.trip', commit }])
      f.vercel.readyState = 'BUILDING'
      expect((await verifyRepositoryTargets(proof, input, options)).state).toBe('pending')
    }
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

describe('Vercel in multi-repository publications', () => {
  it('T7 assigns a Vercel target to its companion; ambiguous bindings fail and absent statuses wait', async () => {
    const f = multiFixture()
    const web = { provider: 'vercel', label: 'Frontend', url: 'https://shop-web.vercel.app' }
    f.input.deploymentTargets = [web]; f.proofs.forEach(proof => { proof.targets = [web] })
    const status = { id: 1, state: 'success', context: 'Vercel', target_url: 'https://vercel.com/shop/shop-web/123', created_at: '2026-11-02T00:00:00Z' }
    let mode = 'companion'
    f.run.mockImplementation(async (repo, program, args) => {
      if (program === 'gh' && args[0] === 'api') return JSON.stringify(mode === 'none' ? [] : mode === 'unrelated' ? [{ ...status, target_url: 'https://vercel.com/shop/other-project/123' }] : mode === 'both' || repo === '/agents' ? [status] : [])
      throw new Error('Unexpected command')
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'dpl_123', name: 'shop-web', team: { slug: 'shop' },
      gitSource: { type: 'github', sha: companion.mergedCommitSha, org: 'example-co', repo: 'shop_agents' }, target: 'production', readyState: 'READY', aliasAssigned: true }) })))
    const options = { ...f.options, env: { VERCEL_TOKEN: 'test' } }
    const result = await verifyPublicationTargets(f.proofs, f.input, options)
    expect(result.state).toBe('success'); expect(result.parts.map(part => part.targets)).toEqual([[], ['vercel:Frontend']])
    mode = 'both'
    await expect(verifyPublicationTargets(f.proofs, f.input, options)).rejects.toThrow('唯一對應到一個宣告的 PR')
    mode = 'none'
    await expect(verifyPublicationTargets(f.proofs, f.input, options)).rejects.toBeInstanceOf(PendingDeployment)
    mode = 'unrelated'
    await expect(verifyPublicationTargets(f.proofs, f.input, options)).rejects.toBeInstanceOf(InvalidDeployment)
  })
  // Three PRs sharing one target list: two Render services and a Vercel
  // project declared without a URL, whose merge commit still carries the
  // superseded pending status before its success.
  const frontend = { url: 'https://github.com/example-co/shop_frontend/pull/1008', repositoryPath: '/frontend',
    reviewedCommitSha: 'c'.repeat(40), mergedCommitSha: 'd'.repeat(40) }
  function threeRepoFixture() {
    const f = multiFixture()
    const web = { provider: 'vercel', label: 'shop_frontend' }
    const targets = [companionTarget(0), companionTarget(1), web]
    f.input.companionPullRequests = [companion, frontend]; f.input.deploymentTargets = targets
    f.proofs.push({ ...f.proofs[1], repo: frontend.repositoryPath, canonicalRepo: 'github.com/example-co/shop_frontend',
      commit: frontend.mergedCommitSha, reviewedCommit: frontend.reviewedCommitSha, pullRequestUrl: frontend.url })
    f.proofs.forEach(proof => { proof.targets = targets as RepositoryDeploymentProof['targets']; proof.targetDigest = deploymentTargetDigest(targets) })
    const vercelStatus = (id: number, state: string, project = 'shop-frontend') => ({ id, state, context: 'Vercel',
      target_url: `https://vercel.com/example-tw/${project}/Fr0nt${project === 'shop-frontend' ? '' : id}`, created_at: `2026-11-24T0${id}:00:00Z` })
    const statuses: Record<string, unknown[]> = { [frontend.repositoryPath]: [vercelStatus(2, 'success'), vercelStatus(1, 'pending')] }
    const vercel = { id: 'dpl_Fr0nt', name: 'shop-frontend', team: { slug: 'example-tw' }, target: 'production', readyState: 'READY', aliasAssigned: true,
      gitSource: { type: 'github', sha: frontend.mergedCommitSha, org: 'example-co', repo: 'shop_frontend' } }
    f.run.mockImplementation(async (repo, program, args) => {
      if (program === 'gh' && args[0] === 'api' && args[1].includes('/statuses')) return JSON.stringify(statuses[repo] ?? [])
      if (program === 'git' && args[0] === 'merge-base') return ''
      throw new Error(`Unexpected command: ${repo} ${program} ${args.join(' ')}`)
    })
    const render = f.fetcher.getMockImplementation()!
    const fetcher = vi.fn(async (url: string) => url === 'https://api.vercel.com/v13/deployments/dpl_Fr0nt?slug=example-tw&withGitRepoInfo=true'
      ? { ok: true, status: 200, json: async () => structuredClone(vercel) } : render(url))
    vi.stubGlobal('fetch', fetcher)
    const options = { ...f.options, env: { RENDER_API_KEY: 'test', VERCEL_TOKEN: 'test' } }
    return { ...f, statuses, vercel, vercelStatus, options }
  }
  type ThreeRepoFixture = ReturnType<typeof threeRepoFixture>
  it.each<[string, (f: ThreeRepoFixture) => void, 'success' | 'pending' | typeof InvalidDeployment]>([
    ['a superseded pending status before the success', () => {}, 'success'],
    ['busy Render services with years of deploy history', f => f.deployments.forEach(list => list.push(...Array.from({ length: 2990 }, (_, n) => ({ id: `old-${n}`,
      status: 'deactivated', commit: { id: 'b'.repeat(40) }, createdAt: new Date(Date.parse('2026-10-01T00:00:00Z') - n * 3_600_000).toISOString() })))), 'success'],
    ['the newest Vercel status still pending', f => { f.statuses[frontend.repositoryPath] = [f.vercelStatus(1, 'pending')]; f.vercel.readyState = 'BUILDING'; f.vercel.aliasAssigned = false }, 'pending'],
    ['a second Vercel project on the same commit', f => { f.statuses[frontend.repositoryPath].push(f.vercelStatus(3, 'success', 'shop-admin')) }, InvalidDeployment],
    ['Vercel statuses on two declared PRs', f => { f.statuses[companion.repositoryPath] = [f.vercelStatus(1, 'success')] }, InvalidDeployment],
    ['a Vercel deployment built from another repository', f => { f.vercel.gitSource.repo = 'shop_agents' }, InvalidDeployment]
  ])('T10 verifies each of three PRs against its own services with %s', async (_name, mutate, outcome) => {
    const f = threeRepoFixture(); mutate(f)
    if (typeof outcome !== 'string') {
      await expect(verifyPublicationTargets(f.proofs, f.input, f.options)).rejects.toBeInstanceOf(outcome)
      return
    }
    const result = await verifyPublicationTargets(f.proofs, f.input, f.options)
    expect(result.state).toBe(outcome)
    expect(result.parts.map(part => [part.canonicalRepo, part.commit, part.targets])).toEqual([
      ['github.com/example-co/shop_backend', primary.mergedCommitSha, [`render:${companionTarget(0).label}`]],
      ['github.com/example-co/shop_agents', companion.mergedCommitSha, [`render:${companionTarget(1).label}`]],
      ['github.com/example-co/shop_frontend', frontend.mergedCommitSha, ['vercel:shop_frontend']]])
    expect(result.evidence.map(row => [row.repository, row.label, row.commit, row.status])).toEqual([
      ['github.com/example-co/shop_backend', companionTarget(0).label, primary.mergedCommitSha, 'success'],
      ['github.com/example-co/shop_agents', companionTarget(1).label, companion.mergedCommitSha, 'success'],
      ['github.com/example-co/shop_frontend', 'shop_frontend', frontend.mergedCommitSha, outcome]])
  })
})

describe('merged target branch preview', () => {
  const branch = 'feat/combined-stock'
  async function previewFixture() {
    const f = fixture()
    f.setPr({ state: 'MERGED', baseRefName: branch, mergeCommit: { oid: commit }, url: pr, headRefOid: reviewed })
    const input = { ...review(), deploymentTargets: [review().deploymentTargets[1]] }
    const proof = await verifyRepositoryDeployment(input, f.options)
    const project = { id: 'prj_web', name: 'trip-system', accountId: 'team_web', rootDirectory: null as string | null,
      link: { type: 'github', org: 'ACMECorp', repo: 'trip-planner', repoId: 123 } }
    const deployed = { ...structuredClone(f.vercel), target: null as string | null, projectId: project.id, team: { id: project.accountId },
      gitSource: { ...f.vercel.gitSource, ref: branch }, aliasAssigned: false }
    const items = [{ uid: deployed.id, created: 200, meta: { githubCommitSha: commit, githubCommitRef: branch } }]
    let config: unknown = undefined, files = ['vercel.json']
    const original = f.run.getMockImplementation()!
    f.run.mockImplementation(async (repo, program, args, signal) => {
      if (program === 'gh' && args[1]?.includes('/commits/' + 'a'.repeat(40) + '/statuses')) return '[]'
      if (program === 'git' && args[0] === 'ls-tree') return files.join('\n')
      if (program === 'git' && args[0] === 'show' && args[1].includes(':')) return JSON.stringify({ git: { deploymentEnabled: config } })
      return original(repo, program, args, signal)
    })
    f.provider.mockImplementation(async (url: string) => {
      const parsed = new URL(url)
      let result: unknown
      if (parsed.pathname.startsWith('/v4/aliases/')) result = { alias: 'trip-system.vercel.app', projectId: project.id }
      else if (parsed.pathname.startsWith('/v9/projects/')) result = project
      else if (parsed.pathname === '/v9/projects') result = { projects: [project], pagination: { next: null } }
      else if (parsed.pathname === '/v7/deployments') {
        expect(parsed.searchParams.get('branch')).toBe(branch)
        expect(parsed.searchParams.get('sha')).toBe(commit)
        expect(parsed.searchParams.get('projectId')).toBe(project.id)
        result = { deployments: items, pagination: { next: null } }
      } else if (parsed.pathname.startsWith('/v13/deployments/')) result = deployed
      else throw new Error('Unexpected preview URL')
      return { ok: true, status: 200, json: async () => structuredClone(result) } as any
    })
    return { ...f, input, proof, project, deployed, items, setConfig: (value: unknown, paths = ['vercel.json']) => { config = value; files = paths },
      check: () => verifyRepositoryTargets(proof, input, f.options) }
  }
  it.each(['script', 'human'] as const)('pins %s merge base and preserves the reviewed ancestry', async mode => {
    const f = await previewFixture()
    const options = { ...f.options, allowHumanMergeLookup: mode === 'human' }
    const proof = await verifyRepositoryDeployment({ ...f.input, ...(mode === 'human' ? { remoteBranch: 'source', pushedCommitSha: reviewed } : {}) }, options)
    expect(proof).toMatchObject({ defaultBranch: 'main', targetBranch: branch, reviewedCommit: reviewed, commit })
    expect(f.run).toHaveBeenCalledWith('/trip', 'git', ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], expect.any(AbortSignal))
    expect(f.run).toHaveBeenCalledWith('/trip', 'git', ['merge-base', '--is-ancestor', commit, `refs/remotes/origin/${branch}`], expect.any(AbortSignal))
  })
  it.each([undefined, null, ''])('rejects a missing PR base %j instead of using main', async base => {
    const f = await previewFixture()
    f.setPr({ state: 'MERGED', baseRefName: base as any, mergeCommit: { oid: commit }, url: pr })
    await expect(verifyRepositoryDeployment(f.input, f.options)).rejects.toBeInstanceOf(InvalidDeployment)
  })
  it('preserves token-only team scope from merge commit statuses', async () => {
    const f = await previewFixture()
    await f.check()
    const alias = f.provider.mock.calls.find(([url]) => new URL(url).pathname.startsWith('/v4/aliases/'))!
    expect(new URL(alias[0]).searchParams.get('slug')).toBe('acmecorps-projects')
  })
  it('uses the newest matching deployment attempt even after an older success', async () => {
    const f = await previewFixture()
    f.items.push({ ...f.items[0], uid: 'dpl_old_success', created: 100 })
    f.deployed.readyState = 'ERROR'
    await expect(f.check()).rejects.toBeInstanceOf(InvalidDeployment)
    expect(f.provider.mock.calls.some(([url]) => url.includes('dpl_old_success'))).toBe(false)
  })
  it('reads disabled configuration at the merged monorepo project root', async () => {
    const f = await previewFixture(); f.items.length = 0; f.project.rootDirectory = 'apps/web'
    f.setConfig(false, ['apps/web/vercel.json'])
    const result = await f.check()
    expect(result.evidence[0].previewDisabled?.path).toBe('apps/web/vercel.json')
    expect(f.run).toHaveBeenCalledWith('/trip', 'git', ['show', `${commit}:apps/web/vercel.json`], expect.any(AbortSignal))
  })
  it.each(['READY', 'BUILDING', 'QUEUED', 'ERROR', 'CANCELED'])('observes %s from the exact preview receipt', async state => {
    const f = await previewFixture(); f.deployed.readyState = state
    if (['ERROR', 'CANCELED'].includes(state)) { await expect(f.check()).rejects.toBeInstanceOf(InvalidDeployment); return }
    const result = await f.check()
    expect(result.state).toBe(state === 'READY' ? 'success' : 'pending')
    expect(result.evidence[0]).toMatchObject({ status: state === 'READY' ? 'success' : 'pending', targetBranch: branch, commit, deploymentId: f.deployed.id })
    expect(result.output.testUrls).toEqual(state === 'READY' ? [{ provider: 'vercel', label: f.input.deploymentTargets[0].label, url: `https://${f.deployed.url}/` }] : [])
  })
  it.each(['source branch', 'old SHA', 'wrong project', 'wrong repo', 'production', 'wrong team'])('rejects %s evidence', async mismatch => {
    const f = await previewFixture()
    if (mismatch === 'source branch') f.deployed.gitSource.ref = 'source'
    if (mismatch === 'old SHA') f.deployed.gitSource.sha = reviewed
    if (mismatch === 'wrong project') f.deployed.projectId = 'prj_other'
    if (mismatch === 'wrong repo') f.deployed.gitSource.repo = 'other'
    if (mismatch === 'production') f.deployed.target = 'production'
    if (mismatch === 'wrong team') f.deployed.team.id = 'team_other'
    await expect(f.check()).rejects.toBeInstanceOf(InvalidDeployment)
  })
  it.each([undefined, true, { 'feat/*': false, '**/*stock': true }, { main: false }])('waits without a matching deployment and setting %j', async setting => {
    const f = await previewFixture(); f.items[0].meta.githubCommitRef = 'source'; f.setConfig(setting)
    await expect(f.check()).rejects.toBeInstanceOf(PendingDeployment)
  })
  it.each([false, { [branch]: false }, { 'feat/**': false }])('records confirmed disabled setting %j with complete coverage and UAT', async setting => {
    const f = await previewFixture(); f.items.length = 0; f.setConfig(setting)
    const result = await verifyRepositoryTargets(f.proof, { ...f.input, mandatoryUat: true }, f.options)
    expect(result.output).toMatchObject({ condition: 'merged_no_deployment_needs_uat', testUrls: [], deployments: [{ status: 'skipped', commit, targetBranch: branch, previewDisabled: { source: 'vercel.json', commit, branch, projectId: f.project.id, setting } }] })
    const coverage = deploymentCoverage(f.input, result.evidence, [], false, commit)
    expect(coverage.targets[0].disposition).toBe('preview_disabled')
    expect(deploymentCoverageBlocker(f.input, coverage, commit)).toBeNull()
    const forged = structuredClone(result.evidence); forged[0].previewDisabled!.branch = 'source'
    expect(() => deploymentCoverage(f.input, forged, [], false, commit)).toThrow()
  })
  it.each(['vercel.ts', 'vercel.toml'])('does not infer disabled with %s present', async path => {
    const f = await previewFixture(); f.items.length = 0; f.setConfig(false, ['vercel.json', path])
    await expect(f.check()).rejects.toBeInstanceOf(PendingDeployment)
  })
  it.each([401, 403, 404, 429, 500])('never treats HTTP %s as disabled', async status => {
    const f = await previewFixture(); f.items.length = 0; f.setConfig(false)
    f.provider.mockResolvedValue({ ok: false, status, headers: new Headers(), json: async () => ({}) } as any)
    await expect(f.check()).rejects.toBeInstanceOf(status === 429 || status === 500 ? DeploymentTransportError : InvalidDeployment)
  })
  it('re-reads evidence after recovery, concurrent probes, and interruption', async () => {
    const f = await previewFixture(); f.deployed.readyState = 'BUILDING'
    const snapshot: RepositoryEvidenceSnapshot = { scope: 'legacy', lists: {} }
    const check = () => verifyRepositoryTargets(f.proof, f.input, { ...f.options, snapshot })
    expect((await check()).state).toBe('pending')
    f.deployed.readyState = 'READY'
    expect((await Promise.all([check(), check()])).map(result => result.state)).toEqual(['success', 'success'])
    f.deployed.readyState = 'ERROR'
    await expect(check()).rejects.toBeInstanceOf(InvalidDeployment)
    await expect(verifyRepositoryTargets(f.proof, f.input, { ...f.options, signal: AbortSignal.abort() })).rejects.toThrow()
  })
  it('assigns a disabled companion by its project repository without commit statuses', async () => {
    const f = await previewFixture(); f.items.length = 0; f.statuses.length = 0; f.setConfig(false)
    const primaryPr = 'https://github.com/ACMECorp/api/pull/1'
    const primary = { ...f.proof, canonicalRepo: 'github.com/acmecorp/api', pullRequestUrl: primaryPr, targetBranch: 'main', commit: 'a'.repeat(40), targets: [] }
    const input = { ...f.input, pullRequestUrl: primaryPr, mergedCommitSha: primary.commit,
      companionPullRequests: [{ url: pr, repositoryPath: '/trip', reviewedCommitSha: reviewed, mergedCommitSha: commit }] }
    const result = await verifyPublicationTargets([primary, f.proof], input, f.options)
    expect(result.state).toBe('success')
    expect(result.output.condition).toBe('merged_no_deployment')
    expect(result.parts.map(part => part.targets)).toEqual([[], ['vercel:Another arbitrary label']])
    expect(result.evidence[0]).toMatchObject({ repository: f.proof.canonicalRepo, commit, status: 'skipped' })
  })
})
