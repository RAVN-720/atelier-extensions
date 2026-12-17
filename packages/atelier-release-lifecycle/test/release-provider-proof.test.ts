// @vitest-environment node
import './extension'
import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const mock = vi.hoisted(() => ({ images: new Map<string, any>() }))
vi.mock('../src/release-evidence', () => ({ recheckReleaseEvidence: (id: string, taskId: string) => {
  const image = mock.images.get(id)
  if (!image || image.taskId !== taskId) throw Error('Missing evidence')
  return image
} }))
import { initDb, getDb } from '@atelier-main/db'
import * as releaseRuntime from '../src/release-runtime'
import * as deploymentControl from '@atelier-main/deployment-watch-control'
import * as deploymentRouting from '@atelier-main/deployment-watch-routing'
import * as mergeProof from '@atelier-main/merge-proof'
import * as repositoryProof from '@atelier-main/repository-deployment-proof'
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { registerRepositoryPublicationForTest } from '@atelier-test/repository-publication'
import { adoptReleaseEvidence, enrollRelease, proveRelease, verifyRoundImages } from '../src/release-provider-proof'
import { externalLinks, tasks, taskStageRecords, workflows, workflowTokens } from '@atelier-main/db/schema'
const root = mkdtempSync(join(tmpdir(), 'release-proof-')), old = process.env.ATELIER_DATA
const repo = 'github.com/team/service', companion = 'github.com/team/docs', commit = 'a'.repeat(40), head = 'b'.repeat(40), live = 'c'.repeat(40)
let id = 0
beforeAll(() => { process.env.ATELIER_DATA = root; initDb(); migrateReleaseLifecycle(getDb().$client) })
afterAll(() => { if (old === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = old; rmSync(root, { recursive: true, force: true }) })
beforeEach(() => { mock.images.clear(); getDb().$client.prepare("UPDATE release_control SET mode='active',generation=2,circuit_reason=NULL WHERE id=1").run() })
function seedTask() {
  const taskId = `proof-${++id}`, db = getDb()
  db.insert(workflows).values({ id: taskId, name: taskId, createdAt: 1, updatedAt: 1 }).run()
  db.insert(tasks).values({ id: taskId, title: taskId, workflowId: taskId, status: 'in_progress', createdAt: 1, updatedAt: 1 }).run()
  return taskId
}
function setup(targets: unknown[] = [{ provider: 'render' }], withCompanion = false) {
  const taskId = seedTask(), store = releaseRuntime.releaseStore()
  store.enroll({ taskId, workflowId: taskId, reviewVisitId: 'review', humanVisitId: 'human', subjectDigest: 'd'.repeat(64), sourceIssue: { none: 'No issue' }, versionParts: [{ canonicalRepo: repo, commit }, ...(withCompanion ? [{ canonicalRepo: companion, commit }] : [])] })
  const proofs = [{ canonicalRepo: repo, pullRequestUrl: 'https://github.com/team/service/pull/1', reviewedCommit: head, targets }, ...(withCompanion ? [{ canonicalRepo: companion, pullRequestUrl: 'https://github.com/team/docs/pull/2', reviewedCommit: head, targets: [] }] : [])]
  store.setProof(taskId, 1, 'merge', { subjectDigest: 'd'.repeat(64), proofs })
  store.setProof(taskId, 1, 'deployment', { subjectDigest: 'd'.repeat(64), proof: { parts: proofs.map(part => ({ canonicalRepo: part.canonicalRepo, commit, targets: part.targets.map((_, i) => `render:service-${i}`) })) } })
  const image = { id: `${taskId}-image`, taskId, visitId: 'uat', path: '/isolated/image.png', sha256: 'e'.repeat(64), mimeType: 'image/png', bytes: 4, width: 1, height: 1, capturedAt: Date.now(), environment: 'production', scenario: 'Rows present', sourceUrl: 'https://example.com', redaction: 'No secrets', relevance: 'Actual case', canonicalRepo: repo, pullRequestUrl: 'https://github.com/team/service/pull/1', headSha: head, testedSha: live, result: 'pass' }
  mock.images.set(image.id, image)
  return { taskId, image, actual: [{ canonicalRepo: repo, commit: live }, ...(withCompanion ? [{ canonicalRepo: companion, commit }] : [])] }
}
it('holds a first tracker scope read when the extension is absent and reuses the pinned scope after removal', async () => {
  const taskId = seedTask(), db = getDb(), store = releaseRuntime.releaseStore()
  const issueId = '11111111-2222-4333-8444-555555555555'
  const visitId = `${taskId}-merge`, recordId = `${taskId}-review-record`, tokenId = `${taskId}-human-token`
  db.insert(taskStageRecords).values({ id: recordId, taskId, nodeId: 'review-node', visitId: 'review-visit', status: 'done', createdAt: 1 }).run()
  db.insert(workflowTokens).values({ id: tokenId, taskId, edgeId: 'merge-edge', toNodeId: 'merge-node', sourceKey: 'human-visit', sourceVisitId: 'human-visit',
    status: 'consumed', consumedByVisitId: visitId, createdAt: 1 }).run()
  db.insert(externalLinks).values([
    { id: `${taskId}-issue`, source: 'linear', externalId: issueId, outcome: 'task', taskId, createdAt: 1, updatedAt: 1 },
    { id: `${taskId}-feedback`, source: 'gleap', externalId: 'unrelated-feedback', outcome: 'task', taskId, createdAt: 1, updatedAt: 1 }
  ]).run()

  const spies = [
    vi.spyOn(releaseRuntime, 'assertReleasePolicy').mockImplementation(() => {}),
    vi.spyOn(mergeProof, 'resolveSourceRepo').mockReturnValue('/fixture-core'),
    vi.spyOn(deploymentRouting, 'readDeploymentClaim').mockReturnValue({ humanMergeApproved: true, requiresUat: true,
      review: { decision: 'merged_needs_uat', deploymentTargets: [] }, recordIds: [recordId], tokenIds: [tokenId] }),
    vi.spyOn(deploymentControl, 'reserveDeploymentProbe').mockReturnValue(() => {}),
    vi.spyOn(repositoryProof, 'verifyRepositoryDeployment').mockResolvedValue({ repo: '/fixture-repo', canonicalRepo: repo, defaultBranch: 'main', kind: 'external',
      commit, reviewedCommit: head, publicationMethod: 'pull_request', targetDigest: 'fixture', targets: [] })
  ]
  vi.stubEnv('LINEAR_API_KEY', 'fixture-linear-key')
  const bootstrap = () => db.$client.prepare('SELECT scope, kind FROM release_reservations WHERE scope=?').all(issueId)
  const enroll = () => enrollRelease(taskId, visitId, () => {})
  try {
    await expect(enroll()).rejects.toMatchObject({ code: 'release_tracker_missing', providerId: 'linear' })
    expect(store.lifecycle(taskId)).toBeUndefined()
    expect(bootstrap()).toEqual([])

    const scope = { issueId, teamId: 'fixture-team', workspaceId: 'fixture-workspace', stateType: 'started' }
    const issue = vi.fn(async (_issueId: string) => scope)
    const unexpected = () => { throw new Error('Enrollment may read the issue only') }
    registerExtension({ id: 'tracker-fixture', version: '1.0.0', source: 'installed' }, hooks => {
      hooks.releaseTrackerProvider('linear', () => ({
        acceptsIssueId: value => value === issueId,
        assetUrl: unexpected,
        createClient: ({ key, current, reserve }) => ({
          async issue(value) {
            expect(key).toBe('fixture-linear-key')
            current()
            reserve(false)
            return issue(value)
          },
          comment: unexpected, createComment: unexpected, complete: unexpected, readAsset: unexpected, upload: unexpected
        })
      }))
    })
    const first = await enroll()
    expect(JSON.parse(first.subject).sourceIssue).toEqual({ id: issueId, teamId: scope.teamId, workspaceId: scope.workspaceId })
    expect(bootstrap()).toEqual([{ scope: issueId, kind: 'read' }])

    resetExtensionsForTest()
    const resumed = await enroll()
    expect({ id: resumed.id, subject: resumed.subject }).toEqual({ id: first.id, subject: first.subject })
    expect(issue).toHaveBeenCalledExactlyOnceWith(issueId)
    expect(bootstrap()).toHaveLength(1)
  } finally {
    resetExtensionsForTest()
    vi.unstubAllEnvs()
    for (const spy of spies) spy.mockRestore()
  }
})

it.each([6, 16, 60])('uses one admission and verifies the last of %i companions through UAT', async count => {
  const taskId = seedTask(), visit = taskId + '-merge', db = getDb().$client
  const repos = Array.from({ length: count + 1 }, (_, i) => `github.com/team/service-${i}`)
  const parts = repos.map((name, i) => ({ url: `https://${name}/pull/1`, repositoryPath: `/fixture/service-${i}`,
    reviewedCommitSha: head, pushedCommitSha: head }))
  const review = { decision: 'merged_needs_uat', pullRequestUrl: parts[0].url, repositoryPath: parts[0].repositoryPath,
    reviewedCommitSha: head, pushedCommitSha: head, companionPullRequests: parts.slice(1), deploymentTargets: [] }
  const spies = [
    vi.spyOn(releaseRuntime, 'assertReleasePolicy').mockImplementation(() => {}),
    vi.spyOn(mergeProof, 'resolveSourceRepo').mockReturnValue('/fixture/core'),
    vi.spyOn(deploymentRouting, 'readDeploymentClaim').mockReturnValue({ humanMergeApproved: true, requiresUat: true,
      review, recordIds: ['review'], tokenIds: ['token'] }),
  ]
  registerRepositoryPublicationForTest()
  let open = true
  const run: repositoryProof.DeploymentCommand = async (repo, program, args) => {
    const i = parts.findIndex(part => part.repositoryPath === repo)
    if (program === 'git' && args[0] === 'remote') return repo === '/fixture/core' ? 'https://github.com/team/atelier.git' : `https://${repos[i]}.git`
    if (program === 'git' && args[0] === 'ls-remote') return `ref: refs/heads/main\tHEAD\n${commit}\tHEAD`
    if (program === 'git' && ['fetch', 'merge-base'].includes(args[0])) return ''
    if (program === 'git' && args[0] === 'rev-parse') return args[2].startsWith(head) ? head : commit
    if (program === 'gh' && args[0] === 'pr') return JSON.stringify({ state: open && i === count ? 'OPEN' : 'MERGED',
      url: parts[i].url, baseRefName: 'main', mergeCommit: { oid: commit }, headRefOid: head })
    throw Error('Unexpected proof command')
  }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  const prove = () => proveRelease(taskId, visit, () => {}, true, { run })
  const resume = async () => {
    if (count === 60) {
      await expect(prove()).rejects.toMatchObject({ nextCheckAt: Date.now() + 3_600_001 })
      expect(deploymentControl.deploymentControl().reservations.filter(r => r.kind === 'git')).toHaveLength(60)
      clock.mockReturnValue(Date.now() + 3_600_001)
    }
    return prove()
  }
  const reservations = Array.from({ length: 120 }, () => ({ kind: 'http', at: Date.now(), visit, scope: repos[0] }))
  db.prepare("UPDATE deployment_watch_control SET mode='shadow',reservations=?,circuits='{}' WHERE id=1").run(JSON.stringify(reservations))
  try {
    await expect(resume()).rejects.toThrow(parts[count].url)
    // Advance past visit and git spacing, retaining the hourly reservations.
    const elapsed = deploymentControl.deploymentControl().reservations.map(r => ({ ...r, at: r.at - 61_000 }))
    db.prepare('UPDATE deployment_watch_control SET reservations=? WHERE id=1').run(JSON.stringify(elapsed))
    if (count === 60) clock.mockReturnValue(Date.now() + 3_600_001)
    open = false
    const proof = await resume()
    const expected = repos.map(canonicalRepo => ({ canonicalRepo, commit }))
    expect(proof.versionParts).toEqual(expected)
    expect(proof.deployed?.parts.map(part => part.pullRequestUrl)).toEqual(parts.map(part => part.url))
    const store = releaseRuntime.releaseStore(), subjectDigest = 'd'.repeat(64)
    store.enroll({ taskId, workflowId: taskId, reviewVisitId: 'review', humanVisitId: 'human', subjectDigest,
      sourceIssue: { none: 'No issue' }, versionParts: proof.versionParts })
    store.setProof(taskId, 1, 'deployment', { subjectDigest, proof: proof.deployed })
    const actual = releaseRuntime.releaseSubject(taskId).versionParts
    expect(actual).toEqual(expected)
    const image = { taskId, canonicalRepo: repos[count], environment: 'production', testedSha: live, result: 'pass' }
    mock.images.set('last', image)
    expect(() => verifyRoundImages(taskId, ['last'], actual)).toThrow(parts[count].url)
    image.testedSha = commit
    expect(() => verifyRoundImages(taskId, ['last'], actual)).not.toThrow()
  } finally {
    clock.mockRestore()
    for (const spy of spies) spy.mockRestore()
    resetExtensionsForTest()
  }
})

it('requires production screenshots of the actual live version for deployed code', () => {
  const { taskId, image, actual } = setup()
  adoptReleaseEvidence(taskId, [image.id])
  expect(() => verifyRoundImages(taskId, [image.id], actual)).not.toThrow()
  image.environment = 'preview'; expect(() => verifyRoundImages(taskId, [image.id], actual)).toThrow(/環境/)
  image.environment = 'production'; image.testedSha = head
  expect(() => verifyRoundImages(taskId, [image.id], actual)).toThrow(/版本/)
})
it('allows a real local check for an authoritative no-deployment subject and rejects missing/cross-task evidence', () => {
  const { taskId, image, actual } = setup([])
  image.environment = 'local'; image.testedSha = head
  adoptReleaseEvidence(taskId, [image.id])
  expect(() => verifyRoundImages(taskId, [image.id], actual)).not.toThrow()
  expect(() => verifyRoundImages(taskId, ['missing'], actual)).toThrow()
  image.taskId = 'another'; expect(() => adoptReleaseEvidence(taskId, [image.id])).toThrow()
})
it('binds screenshot adoption to the exact declared PR head and repository, never just its SHA', () => {
  const { taskId, image } = setup()
  image.pullRequestUrl = 'https://github.com/team/other/pull/1'
  expect(() => adoptReleaseEvidence(taskId, [image.id])).toThrow(/受審版本/)
  image.pullRequestUrl = 'https://github.com/team/service/pull/1'; image.headSha = 'f'.repeat(40)
  expect(() => adoptReleaseEvidence(taskId, [image.id])).toThrow(/受審版本/)
  expect(() => adoptReleaseEvidence(taskId, Array(9).fill(image.id))).toThrow()
})
it('validates each repository environment independently when a companion has no deployment', () => {
  const { taskId, image, actual } = setup([{ provider: 'render' }], true)
  image.canonicalRepo = companion; image.pullRequestUrl = 'https://github.com/team/docs/pull/2'; image.environment = 'local'; image.testedSha = head
  adoptReleaseEvidence(taskId, [image.id])
  expect(() => verifyRoundImages(taskId, [image.id], actual)).not.toThrow()
})
it('rejects a failed screenshot as evidence of a passing production round', () => {
  const { taskId, image, actual } = setup()
  image.result = 'fail'
  expect(() => verifyRoundImages(taskId, [image.id], actual, true)).toThrow()
  expect(() => verifyRoundImages(taskId, [image.id], actual, false)).not.toThrow()
})
