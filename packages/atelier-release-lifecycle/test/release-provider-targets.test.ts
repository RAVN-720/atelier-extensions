// @vitest-environment node
import './extension'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const claims = vi.hoisted(() => ({ review: null as Record<string, unknown> | null }))
vi.mock('@atelier-main/deployment-watch-routing', () => ({
  readDeploymentClaim: () =>
    claims.review ? { review: claims.review, recordIds: ['review-record'], tokenIds: ['token'], humanMergeApproved: true } : null,
}))
vi.mock('@atelier-main/merge-proof', () => ({ resolveSourceRepo: () => '/isolated/atelier' }))
import { registerExtension } from '@atelier-main/extensions/registry'
import { getDb, initDb } from '@atelier-main/db'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { migrateReleaseRuntime } from '@atelier-main/db/release-runtime'
import { RELEASE_POLICY, RELEASE_ROLES, releaseGraphDigest } from './release-policy'
import '@atelier-test/repository-publication'
import { proveRelease, verifyReleaseTargets } from '../src/release-provider-proof'
import { deploymentTargetDigest, type DeploymentCommand, type RepositoryDeploymentProof } from '@atelier-main/repository-deployment-proof'
import { projects, tasks, workflows, workflowNodes } from '@atelier-main/db/schema'
import { initializeCredentialVault, resetCredentialVaultForTests, saveCredential, setCredentialInjectionGuard } from '@atelier-main/credential-vault'
import type { TextVault } from '@atelier-main/sops-vault'

const root = mkdtempSync(join(tmpdir(), 'release-targets-')), old = process.env.ATELIER_DATA
const merged = '6bdc4ef7913ab62478c766cbba7044826bdc4ef7', reviewed = 'b6c7087dddd829d199dac7ea0adc0ba5b6c7087d'
const live = 'a'.repeat(40), pr = 'https://github.com/example-co/shop_backend/pull/1770'
const target = { provider: 'fixture-web', label: 'Shop backend' }
const review = (targets: unknown[] = [target]): Record<string, unknown> => ({
  decision: 'merged_needs_uat', pullRequestUrl: pr, repositoryPath: '/isolated/backend', reviewedCommitSha: reviewed, deploymentTargets: targets,
})
const checkFixture = vi.fn()
let id = 0
beforeAll(() => {
  process.env.ATELIER_DATA = root
  initDb(); migrateReleaseLifecycle(getDb().$client); migrateReleaseRuntime(getDb().$client)
  registerExtension({ id: 'test-release-target', version: '1.0.0', source: 'installed' }, hooks => {
    hooks.deploymentVerifier(target.provider, {
      bindTarget: async () => 0,
      async verifyTargets({ proof, publication, targets, options }) {
        checkFixture(options)
        return targets.map(target => ({ ...publication, provider: target.provider, label: target.label, status: 'success' as const,
          identity: { context: 'Fixture', environment: 'production', creator: 'fixture', project: 'shop' },
          deploymentId: 'verified', deploymentStatusId: 'verified', statusId: 'site', commit: proof.commit, liveCommit: live }))
      }
    })
  })
})
afterAll(() => { if (old === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = old; rmSync(root, { recursive: true, force: true }) })
beforeEach(() => {
  checkFixture.mockClear()
  getDb().$client.prepare("UPDATE release_control SET mode='active',generation=2,circuit_reason=NULL,cooldown_until=0 WHERE id=1").run()
  getDb().$client.prepare("UPDATE deployment_watch_control SET mode='shadow',reservations='[]',circuits='{}' WHERE id=1").run()
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); claims.review = null })

/** Local git/gh answers for one merged PR; every unexpected command fails the test. */
function commands(state = 'MERGED') {
  return vi.fn<DeploymentCommand>(async (_repo, program, args) => {
    if (program === 'git' && args[0] === 'remote') return _repo === '/isolated/atelier' ? 'https://github.com/ACMECorp/atelier.git' : 'https://github.com/example-co/shop_backend.git'
    if (program === 'git' && args[0] === 'ls-remote') return `ref: refs/heads/main\tHEAD\n${merged}\tHEAD`
    if (program === 'git' && ['fetch', 'merge-base'].includes(args[0])) return ''
    if (program === 'git' && args[0] === 'rev-parse') return args[2].startsWith(reviewed) ? reviewed : args[2].startsWith(live) ? live : merged
    if (program === 'gh' && args[0] === 'pr') return JSON.stringify({ state, url: pr, baseRefName: 'main', mergeCommit: { oid: merged }, headRefOid: reviewed })
    throw new Error(`Unexpected command: ${program} ${args.join(' ')}`)
  })
}
function enrolledTask() {
  const taskId = `targets-${++id}`, db = getDb(), now = Date.now()
  db.insert(workflows).values({ id: taskId, name: taskId, status: 'active', createdAt: now, updatedAt: now }).run()
  db.insert(tasks).values({ id: taskId, title: taskId, workflowId: taskId, status: 'in_progress', createdAt: now, updatedAt: now }).run()
  db.insert(workflowNodes).values({ id: `${taskId}-merge`, workflowId: taskId, name: 'merge', role: RELEASE_ROLES.merge, kind: 'stage', assigneeType: 'codex', createdAt: now, updatedAt: now }).run()
  const digest = releaseGraphDigest(db.$client, taskId)
  db.$client.prepare('INSERT INTO workflow_replacements(old_workflow_id,new_workflow_id,policy,mode,project_id,before_digest,after_digest,before_json,after_json,activation_receipt,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(`old-${taskId}`, taskId, RELEASE_POLICY, 'active', 'release-project', digest, digest, '{}', '{}', 'fixture', now)
  return taskId
}

it('proves a single-repository release through a registered verifier, without companion declarations', async () => {
  const taskId = enrolledTask(), run = commands()
  claims.review = review()
  const proof = await proveRelease(taskId, 'merge-visit', () => {}, true, { run })
  expect(proof.deployed).toMatchObject({ state: 'success', manual: [] })
  expect(proof.deployed!.parts).toEqual([{ canonicalRepo: 'github.com/example-co/shop_backend', commit: merged, reviewedCommit: reviewed, pullRequestUrl: pr, targets: [`${target.provider}:${target.label}`] }])
  expect(proof.versionParts).toEqual([{ canonicalRepo: 'github.com/example-co/shop_backend', commit: live }])
  expect(checkFixture).toHaveBeenCalled()
})

// Render reads live in the atelier-render package; core hands every verifier the project's vault environment.
it('hands verifiers the project vault key and audits the use as a release provider proof', async () => {
  const taskId = enrolledTask(), projectId = `${taskId}-project`
  getDb().insert(projects).values({ id: projectId, name: projectId, createdAt: 1 }).run()
  getDb().$client.prepare('UPDATE tasks SET project_id=? WHERE id=?').run(projectId, taskId)
  const flip = (bytes: Buffer) => Buffer.from(bytes.map(byte => byte ^ 0x5a))
  const vault: TextVault = {
    async encrypt(json: string) { return `fake:${flip(Buffer.from(json)).toString('base64')}` },
    async decrypt(file: string) { return flip(Buffer.from(file.slice(5), 'base64')).toString() }
  }
  resetCredentialVaultForTests({ vault })
  setCredentialInjectionGuard({ owner: 'test' })
  vi.stubEnv('RENDER_API_KEY', '')
  try {
    await initializeCredentialVault()
    await saveCredential({ name: 'RENDER_API_KEY', scope: 'project', projectId, value: 'vault-wired-value-1' })
    claims.review = review()
    await proveRelease(taskId, 'merge-visit', () => {}, true, { run: commands() })
    expect(checkFixture).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ RENDER_API_KEY: 'vault-wired-value-1' }) }))
    expect(getDb().$client.prepare('SELECT source, run_kind, run_id, task_id, project_id, names FROM credential_injections').all()).toEqual([
      { source: 'release_provider_proof', run_kind: null, run_id: null, task_id: taskId, project_id: projectId, names: JSON.stringify([{ name: 'RENDER_API_KEY', scope: 'project' }]) }])
  } finally {
    vi.unstubAllEnvs()
    resetCredentialVaultForTests()
    getDb().$client.exec('DELETE FROM credential_injections; DELETE FROM credential_secrets')
    rmSync(join(root, 'credential-vault'), { recursive: true, force: true })
  }
})

it('proves a single-repository release with no deployment targets without any provider request', async () => {
  const taskId = enrolledTask(), run = commands()
  claims.review = review([])
  const proof = await proveRelease(taskId, 'merge-visit', () => {}, true, { run })
  expect(proof.deployed).toMatchObject({ state: 'success', parts: [{ targets: [] }] })
  expect(proof.versionParts).toEqual([{ canonicalRepo: 'github.com/example-co/shop_backend', commit: merged }])
  expect(checkFixture).not.toHaveBeenCalled()
})

it('keeps an unmerged single PR pending and never reports a deployed version', async () => {
  const taskId = enrolledTask()
  claims.review = review([])
  await expect(proveRelease(taskId, 'merge-visit', () => {}, true, { run: commands('OPEN') })).rejects.toThrow(/尚未合併/)
})

const daemonProof = (): RepositoryDeploymentProof => ({
  repo: '/isolated/atelier', canonicalRepo: 'github.com/acmecorp/atelier', defaultBranch: 'main', kind: 'daemon', commit: merged, reviewedCommit: reviewed,
  publicationMethod: 'direct_push', targets: [{ provider: 'atelier-daemon', label: 'Atelier daemon' }], targetDigest: deploymentTargetDigest([{ provider: 'atelier-daemon', label: 'Atelier daemon' }]),
})

it('verifies an Atelier daemon release from the running bundle, and waits while it is not live', async () => {
  const declared = { decision: 'merged', deploymentTargets: [{ provider: 'atelier-daemon', label: 'Atelier daemon' }] }
  const running = vi.fn(async () => ({ deployments: [{ provider: 'atelier-daemon', label: 'daemon', status: 'success', commit: live, startedAt: 1 }] }) as never)
  const result = await verifyReleaseTargets([daemonProof()], declared, { sourceRepo: '/isolated/atelier', run: commands() }, running)
  expect(result).toMatchObject({ state: 'success', manual: [], parts: [{ canonicalRepo: 'github.com/acmecorp/atelier', commit: merged, targets: ['atelier-daemon:Atelier daemon'] }] })
  expect(result.evidence).toEqual([expect.objectContaining({ repository: 'github.com/acmecorp/atelier', liveCommit: live, status: 'success' })])
  const pending = await verifyReleaseTargets([daemonProof()], declared, { sourceRepo: '/isolated/atelier', run: commands() }, vi.fn(async () => null))
  expect(pending).toMatchObject({ state: 'pending', evidence: [] })
})

it('rejects an empty proof list instead of reporting success', async () => {
  await expect(verifyReleaseTargets([], review(), { sourceRepo: '/isolated/atelier' })).rejects.toThrow()
})
