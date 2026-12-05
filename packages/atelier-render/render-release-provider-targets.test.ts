import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import './integration-setup'

const claims = vi.hoisted(() => ({ review: null as Record<string, unknown> | null }))
vi.mock('@atelier-main/deployment-watch-routing', () => ({
  readDeploymentClaim: () =>
    claims.review ? { review: claims.review, recordIds: ['review-record'], tokenIds: ['token'], humanMergeApproved: true } : null,
}))
vi.mock('@atelier-main/merge-proof', () => ({ resolveSourceRepo: () => '/isolated/atelier' }))
import { getDb, initDb } from '@atelier-main/db'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { migrateReleaseRuntime } from '@atelier-main/db/release-runtime'
import { RELEASE_POLICY, RELEASE_ROLES, registerReleasePolicy, releaseGraphDigest } from '@atelier-test/release-policy'
import { proveRelease } from '@atelier-main/release-provider-proof'
import { type DeploymentCommand } from '@atelier-main/repository-deployment-proof'
import { tasks, workflows, workflowNodes } from '@atelier-main/db/schema'

const root = mkdtempSync(join(tmpdir(), 'release-targets-')), old = process.env.ATELIER_DATA
const merged = '6bdc4ef7913ab62478c766cbba7044826bdc4ef7', reviewed = 'b6c7087dddd829d199dac7ea0adc0ba5b6c7087d'
const live = 'a'.repeat(40), service = 'srv-f7p0i6vpri8l49t2pbap', pr = 'https://github.com/example-co/shop_backend/pull/1770'
const target = { provider: 'render', label: `shop_backend (${service})` }
const review = (targets: unknown[] = [target]): Record<string, unknown> => ({
  decision: 'merged_needs_uat', pullRequestUrl: pr, repositoryPath: '/isolated/backend', reviewedCommitSha: reviewed, deploymentTargets: targets,
})
let id = 0
beforeAll(() => {
  registerReleasePolicy()
  process.env.ATELIER_DATA = root
  initDb(); migrateReleaseLifecycle(getDb().$client); migrateReleaseRuntime(getDb().$client)
})
afterAll(() => { if (old === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = old; rmSync(root, { recursive: true, force: true }) })
beforeEach(() => {
  getDb().$client.prepare("UPDATE release_control SET mode='active',generation=2,circuit_reason=NULL,cooldown_until=0 WHERE id=1").run()
  getDb().$client.prepare("UPDATE deployment_watch_control SET mode='shadow',reservations='[]',circuits='{}' WHERE id=1").run()
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); claims.review = null })

function renderFetch(commit = live) {
  const fetcher = vi.fn(async (url: string) => {
    const match = /^https:\/\/api.render.com\/v1\/services\/(srv-[a-z0-9]+)(.*)$/.exec(url)
    if (!match || match[1] !== service) throw new Error(`Unexpected URL: ${url}`)
    const deploys = [{ id: 'dep-live', status: 'live', commit: { id: commit }, createdAt: '2026-11-02T01:00:00Z' }]
    const suffix = match[2]
    const result = !suffix
      ? { id: service, repo: 'https://github.com/example-co/shop_backend', branch: 'main', suspended: 'not_suspended', serviceDetails: { url: 'https://shop.onrender.com' } }
      : suffix.startsWith('/deploys?') ? deploys.map((deploy) => ({ deploy })) : deploys.find((deploy) => suffix === `/deploys/${deploy.id}`)
    if (!result) throw new Error(`Unexpected Render route: ${url}`)
    return { ok: true, status: 200, json: async () => structuredClone(result) }
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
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

it('proves a single-repository Render release through the real verifiers, without companion declarations', async () => {
  const taskId = enrolledTask(), run = commands(), fetcher = renderFetch()
  vi.stubEnv('RENDER_API_KEY', 'local-test')
  claims.review = review()
  const proof = await proveRelease(taskId, 'merge-visit', () => {}, true, { run })
  expect(proof.deployed).toMatchObject({ state: 'success', manual: [] })
  expect(proof.deployed!.parts).toEqual([{ canonicalRepo: 'github.com/example-co/shop_backend', commit: merged, reviewedCommit: reviewed, pullRequestUrl: pr, targets: [`render:${target.label}`] }])
  expect(proof.versionParts).toEqual([{ canonicalRepo: 'github.com/example-co/shop_backend', commit: live }])
  expect(fetcher).toHaveBeenCalled()
  vi.unstubAllEnvs()
})

