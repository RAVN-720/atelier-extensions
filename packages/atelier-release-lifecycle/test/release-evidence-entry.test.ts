// @vitest-environment node
// Evidence invariants through the real public handlers: mergedNotice and submitRound adopt screenshots
// before any effect, so the shared evidence recheck must latch the global circuit there too.
import './extension'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
vi.mock('../src/release-provider-proof', async (original) => ({
  ...(await original<typeof import('../src/release-provider-proof')>()),
  enrollRelease: vi.fn(),
  freshReleaseVersion: vi.fn(),
}))
import { getDb, initDb } from '@atelier-main/db'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { migrateReleaseRuntime } from '@atelier-main/db/release-runtime'
import { migrateReleaseEvidence } from '@atelier-main/db/release-evidence'
import { RELEASE_ROLES, RELEASE_POLICY, releaseGraphDigest } from './release-policy'
import { claimReleaseRun, releaseStore } from '../src/release-runtime'
import { releaseHandlers } from '../src/release-handlers'
import { readReleaseEvidence } from '@atelier-main/release-evidence'
import { executeReleaseEffect } from '../src/release-effects'
import { ReleaseInvariantError, ReleaseWait } from '../src/release-lifecycle-store'
import { createStageResultCapability } from '@atelier-main/stage-capability'
import { sessionOwner } from '@atelier-main/session-owner'
import { agentDir } from '@atelier-main/paths'
import { ValidationError } from '@atelier-main/validation'
import { tasks, workflows, workflowNodes, taskNodeVisits, taskStageRecords } from '@atelier-main/db/schema'
import { eq } from 'drizzle-orm'
import type { ReleaseSubject } from '@atelier-shared/release-lifecycle'

const root = mkdtempSync(join(tmpdir(), 'release-evidence-entry-')), old = process.env.ATELIER_DATA
const REPO = 'github.com/team/repo', PR = 'https://github.com/team/repo/pull/7', HEAD = 'a'.repeat(40)
let now = 1800000000000
const network = vi.fn(async () => {
  throw new Error('no network in this fixture')
})
beforeAll(() => {
  process.env.ATELIER_DATA = root
  initDb()
  const sql = getDb().$client
  migrateReleaseLifecycle(sql)
  migrateReleaseRuntime(sql)
  migrateReleaseEvidence(sql)
})
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (old === undefined) delete process.env.ATELIER_DATA
  else process.env.ATELIER_DATA = old
  rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  vi.restoreAllMocks()
  now += 86400000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.stubGlobal('fetch', network)
  network.mockClear()
  getDb().$client.prepare("UPDATE release_control SET mode='active',generation=2,circuit_reason=NULL,cooldown_until=0,failures='[]',recovery_required=0 WHERE id=1").run()
  getDb().$client.prepare('DELETE FROM release_reservations').run()
})

function setup(id: string) {
  const db = getDb(), sql = db.$client
  db.insert(workflows).values({ id, name: id, status: 'active', createdAt: now, updatedAt: now }).run()
  db.insert(tasks).values({ id, title: id, workflowId: id, status: 'in_progress', createdAt: now, updatedAt: now }).run()
  for (const [name, role] of Object.entries({ merge: RELEASE_ROLES.merge, initial: RELEASE_ROLES.initial }))
    db.insert(workflowNodes).values({ id: `${id}-${name}`, workflowId: id, name, role, kind: 'stage', assigneeType: 'codex', createdAt: now, updatedAt: now }).run()
  const digest = releaseGraphDigest(sql, id)
  sql.prepare('INSERT INTO workflow_replacements(old_workflow_id,new_workflow_id,policy,mode,project_id,before_digest,after_digest,before_json,after_json,activation_receipt,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(`old-${id}`, id, RELEASE_POLICY, 'active', 'release-project', digest, digest, '{}', '{}', 'fixture', now)
  const subject: ReleaseSubject = { taskId: id, workflowId: id, reviewVisitId: 'review', humanVisitId: 'human', subjectDigest: 'd'.repeat(64), sourceIssue: { none: 'No original issue' }, versionParts: [{ canonicalRepo: REPO, commit: HEAD }] }
  const store = releaseStore()
  store.enroll(subject)
  store.setProof(id, 1, 'merge', { subjectDigest: subject.subjectDigest, proofs: [{ canonicalRepo: REPO, pullRequestUrl: PR, reviewedCommit: HEAD }] })
  const bytes = Buffer.from(`screenshot of ${id}`), dir = join(agentDir(), 'outputs', 'release-evidence', id)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'image.png')
  writeFileSync(path, bytes)
  const receipt = { id: `${id}-image`, taskId: id, visitId: 'preview', recordId: 'preview-record', reviewRecordId: 'review-record', canonicalRepo: REPO, pullRequestUrl: PR, headSha: HEAD, testedSha: HEAD,
    environment: 'preview', scenario: 'Original failure', result: 'pass', capturedAt: now, path, sha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'image/png', width: 1, height: 1, bytes: bytes.length,
    sourceUrl: 'https://example.com', redaction: 'No secrets', relevance: 'Actual acceptance case' }
  sql.prepare('INSERT INTO release_evidence_assets VALUES(?,?,?,?,?,?,?,?)').run(receipt.id, id, 'preview', 'preview-record', 'review-record', JSON.stringify(receipt), 'm'.repeat(64), now)
  return { store, subject, path, evidenceId: receipt.id }
}
function attempt(id: string, role: 'merge' | 'initial', claim = false) {
  const db = getDb(), visitId = `${id}-${role}-visit`, recordId = `${id}-${role}-record`
  db.insert(taskNodeVisits).values({ id: visitId, taskId: id, nodeId: `${id}-${role}`, status: 'active', arrivedAt: now, createdAt: now }).run()
  if (claim) claimReleaseRun(id, visitId, recordId, () => false)
  db.insert(taskStageRecords).values({ id: recordId, taskId: id, nodeId: `${id}-${role}`, visitId, status: 'running', createdAt: now }).run()
  db.$client.prepare('INSERT INTO work_sessions(visit_id,record_id,owner,paused) VALUES(?,?,?,0)').run(visitId, recordId, sessionOwner())
  return { taskId: id, visitId, recordId, token: createStageResultCapability(recordId), expectedGeneration: 1 }
}
async function expectLatched(reason: string, bystander: string) {
  expect(releaseStore().control().circuitReason).toBe(reason)
  // A restart is a fresh store on the same database; the hold survives it.
  expect(new (releaseStore().constructor as typeof import('../src/release-lifecycle-store').ReleaseLifecycleStore)(getDb().$client).control().circuitReason).toBe(reason)
  // Another release cannot reach any external effect while the circuit holds.
  await expect(executeReleaseEffect({ taskId: bystander, generation: 1, kind: 'image_upload', logicalKey: 'after-latch', payload: { evidenceId: `${bystander}-image` }, current: () => {} })).rejects.toBeInstanceOf(ReleaseWait)
  expect(network).not.toHaveBeenCalled()
}

it('mergedNotice latches the global circuit for a retained screenshot whose bytes changed', async () => {
  const { path } = setup('entry-tampered'), bystander = 'entry-tampered-bystander'
  setup(bystander)
  writeFileSync(path, 'tampered screenshot')
  const input = attempt('entry-tampered', 'merge')
  const error = await releaseHandlers['releaseLifecycle.mergedNotice']({ ...input, evidenceIds: ['entry-tampered-image'] }).catch((e) => e)
  expect(error).toBeInstanceOf(ReleaseInvariantError)
  await expectLatched('invariant:retained_evidence_changed', bystander)
  const failures = getDb().$client.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE kind='request-failure'").get() as { n: number }
  expect(failures.n).toBe(1)
})

it('submitRound latches before any provider read when a retained screenshot changed after merge', async () => {
  const { store, subject, path, evidenceId } = setup('entry-round'), bystander = 'entry-round-bystander'
  setup(bystander)
  store.setProof('entry-round', 1, 'deployment', { subjectDigest: subject.subjectDigest })
  store.submitPlan('entry-round', 1, 0, { required: false, rationale: 'One check is enough', originalProblem: 'Missing rows', criteria: ['Rows present'], slots: [] })
  const input = attempt('entry-round', 'initial', true)
  writeFileSync(path, 'replaced after merge')
  const submission = { result: 'pass' as const, checks: [{ name: 'Rows present', result: 'pass' as const, evidenceIds: [evidenceId] }], evidenceIds: [evidenceId], actualVersionParts: subject.versionParts, versionReceiptId: 'host', windowEvidence: 'Rows present' }
  const error = await releaseHandlers['releaseObservation.submitRound']({ ...input, submission, report: '首輪查驗通過。' }).catch((e) => e)
  expect(error).toBeInstanceOf(ReleaseInvariantError)
  await expectLatched('invariant:retained_evidence_changed', bystander)
})

it('ordinary caller mistakes through the same handlers never latch', async () => {
  setup('entry-ordinary')
  const input = attempt('entry-ordinary', 'merge')
  for (const evidenceIds of [['no-such-image'], [], Array.from({ length: 9 }, (_, i) => `id-${i}`), ['entry-ordinary-image', 'entry-ordinary-image']]) {
    const error = await releaseHandlers['releaseLifecycle.mergedNotice']({ ...input, evidenceIds }).catch((e) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).not.toBeInstanceOf(ReleaseInvariantError)
  }
  expect(releaseStore().control().circuitReason).toBeNull()
  // A display read with a mismatched task is refused but cannot stop releases.
  setup('entry-ordinary-other')
  expect(() => readReleaseEvidence({ taskId: 'entry-ordinary', evidenceId: 'entry-ordinary-other-image' })).toThrow()
  expect(releaseStore().control().circuitReason).toBeNull()
  // The valid screenshot still completes the notice locally (no original issue, so nothing is sent); this
  // fixture has no human merge claim, so only the handoff receipt itself is refused.
  await expect(releaseHandlers['releaseLifecycle.mergedNotice']({ ...input, evidenceIds: ['entry-ordinary-image'] })).rejects.toThrow(/因果來源/)
  const lifecycle = releaseStore().lifecycle('entry-ordinary')!
  expect(getDb().$client.prepare("SELECT state FROM release_effects WHERE lifecycle_id=? AND kind='merged_notice'").get(lifecycle.id)).toEqual({ state: 'confirmed' })
  expect(network).not.toHaveBeenCalled()
  expect(releaseStore().control().circuitReason).toBeNull()
  expect(getDb().select().from(tasks).where(eq(tasks.id, 'entry-ordinary')).get()?.status).toBe('in_progress')
})
