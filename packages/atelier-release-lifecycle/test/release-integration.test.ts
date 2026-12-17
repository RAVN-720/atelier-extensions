// @vitest-environment node
import './extension'
import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
vi.mock('../src/release-provider-proof', () => ({ enrollRelease: vi.fn(), freshReleaseVersion: vi.fn(), adoptReleaseEvidence: vi.fn(), verifyRoundImages: vi.fn() }))
vi.mock('../src/release-evidence', () => ({ registerReleaseEvidence: vi.fn(), readReleaseEvidence: vi.fn(), recheckReleaseEvidence: vi.fn((id: string) => ({ id, sha256: 'e'.repeat(64) })) }))
import { getDb, initDb } from '@atelier-main/db'
import * as deploymentControl from '@atelier-main/deployment-watch-control'
import * as deploymentRouting from '@atelier-main/deployment-watch-routing'
import * as mergeProof from '@atelier-main/merge-proof'
import * as repositoryProof from '@atelier-main/repository-deployment-proof'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { migrateReleaseRuntime } from '@atelier-main/db/release-runtime'
import { RELEASE_ROLES, RELEASE_POLICY, releaseGraphDigest } from './release-policy'
import { claimReleaseRun, releaseStore, releaseClaim, acceptedReleaseRound, releaseStageBlocker, releaseVisitReady, releaseCompletionBlocker } from '../src/release-runtime'
import { releaseHandlers } from '../src/release-handlers'
import { freshReleaseVersion } from '../src/release-provider-proof'
import { executeReleaseEffect } from '../src/release-effects'
import { createStageResultCapability } from '@atelier-main/stage-capability'
import { sessionOwner } from '@atelier-main/session-owner'
import { tasks, workflows, workflowNodes, taskNodeVisits, taskStageRecords, workSessions } from '@atelier-main/db/schema'
import { eq } from 'drizzle-orm'
import type { ReleaseSubject, ReleaseRoundSubmission } from '@atelier-shared/release-lifecycle'
import { closeTask } from '@atelier-main/task-closure'
import { reattestRelease, recoverReleaseRoute } from '../src/release-route-recovery'
const root = mkdtempSync(join(tmpdir(), 'release-integration-')), old = process.env.ATELIER_DATA
let now = 1800000000000
beforeAll(() => { process.env.ATELIER_DATA = root; initDb(); migrateReleaseLifecycle(getDb().$client); migrateReleaseRuntime(getDb().$client) })
afterAll(() => { vi.restoreAllMocks(); if (old === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = old; rmSync(root, { recursive: true, force: true }) })
beforeEach(() => {
  vi.restoreAllMocks(); now += 86400000; vi.spyOn(Date, 'now').mockImplementation(() => now)
  getDb().$client.prepare("UPDATE release_control SET mode='active',generation=2,circuit_reason=NULL,cooldown_until=0 WHERE id=1").run()
  getDb().$client.prepare('DELETE FROM release_reservations').run()
})
async function setup(id: string, count = 0, versionParts = [{ canonicalRepo: 'github.com/team/repo', commit: 'a'.repeat(40) }]) {
  const db = getDb(), sql = db.$client
  db.insert(workflows).values({ id, name: id, status: 'active', createdAt: now, updatedAt: now }).run()
  db.insert(tasks).values({ id, title: id, workflowId: id, status: 'in_progress', createdAt: now, updatedAt: now }).run()
  for (const [name, role] of Object.entries({ initial: RELEASE_ROLES.initial, observation: RELEASE_ROLES.observation, finalize: RELEASE_ROLES.finalize })) db.insert(workflowNodes).values({ id: `${id}-${name}`, workflowId: id, name, role, kind: 'stage', assigneeType: 'codex', createdAt: now, updatedAt: now }).run()
  const digest = releaseGraphDigest(sql, id)
  sql.prepare('INSERT INTO workflow_replacements(old_workflow_id,new_workflow_id,policy,mode,project_id,before_digest,after_digest,before_json,after_json,activation_receipt,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(`old-${id}`, id, RELEASE_POLICY, 'active', 'release-project', digest, digest, '{}', '{}', 'fixture', now)
  const subject: ReleaseSubject = { taskId: id, workflowId: id, reviewVisitId: 'review', humanVisitId: 'human', subjectDigest: 'd'.repeat(64), sourceIssue: { none: 'No original issue' }, versionParts }
  const store = releaseStore(); store.enroll(subject)
  store.registerEvidence({ id: `${id}-image`, taskId: id, generation: 1, visitId: 'preview', subjectDigest: subject.subjectDigest, path: '/isolated/image.png', sha256: 'e'.repeat(64), mime: 'image/png', bytes: 4, width: 1, height: 1, capturedAt: new Date(now).toISOString(), environment: 'preview', scenario: 'Original failure', sourceUrl: 'https://example.com', redaction: 'No secrets', relevance: 'Actual acceptance case', versionParts: subject.versionParts })
  for (const kind of ['merge', 'deployment'] as const) store.setProof(id, 1, kind, { subjectDigest: subject.subjectDigest, ...(kind === 'merge' ? { mergeVisitId: id + '-merge' } : {}) })
  store.submitPlan(id, 1, 0, { required: count > 0, rationale: 'Data windows', originalProblem: 'Missing rows', criteria: ['Rows present'], slots: Array.from({ length: count }, (_, i) => ({ slotId: `slot-${i}`, dueAt: new Date(now + (i + 1) * 3600000).toISOString(), window: `window-${i}`, latePolicy: 'Use historical data', method: 'Read-only rows', passCriteria: ['Rows present'] })) })
  await executeReleaseEffect({ taskId: id, generation: 1, kind: 'merged_notice', logicalKey: 'merged', payload: { body: '已修正並合併，待上線驗證。', evidenceIds: [`${id}-image`] }, current: () => {} })
  vi.mocked(freshReleaseVersion).mockImplementation(async () => ({ versionReceiptId: store.setProof(id, 1, 'version', { subjectDigest: subject.subjectDigest, versionParts: subject.versionParts }), actualVersionParts: subject.versionParts }))
  return { subject, submission: (): ReleaseRoundSubmission => ({ result: 'pass', checks: [{ name: 'Rows present', result: 'pass', evidenceIds: [`${id}-image`] }], evidenceIds: [`${id}-image`], actualVersionParts: subject.versionParts, versionReceiptId: 'replaced-by-host', windowEvidence: 'Historical rows prove this distinct window.' }) }
}
function attempt(id: string, role: 'initial' | 'observation' | 'finalize', suffix: string, claim = true) {
  const db = getDb(), visitId = `${id}-${role}-visit`, recordId = `${id}-${suffix}`
  if (!db.select().from(taskNodeVisits).where(eq(taskNodeVisits.id, visitId)).get()) db.insert(taskNodeVisits).values({ id: visitId, taskId: id, nodeId: `${id}-${role}`, status: 'active', arrivedAt: now, createdAt: now }).run()
  db.update(taskStageRecords).set({ status: 'waiting' }).where(eq(taskStageRecords.visitId, visitId)).run()
  if (claim) claimReleaseRun(id, visitId, recordId, () => false)
  db.insert(taskStageRecords).values({ id: recordId, taskId: id, nodeId: `${id}-${role}`, visitId, status: 'running', createdAt: now }).run()
  db.$client.prepare('INSERT INTO work_sessions(visit_id,record_id,owner,paused) VALUES(?,?,?,0) ON CONFLICT(visit_id) DO UPDATE SET record_id=excluded.record_id,owner=excluded.owner,paused=0').run(visitId, recordId, sessionOwner())
  return { taskId: id, visitId, recordId, token: createStageResultCapability(recordId), expectedGeneration: 1 }
}
it.each(['merge', 'round'])('blocks a changed last %s version and identifies its verified PR', async phase => {
  const id = `last-${phase}`, head = 'b'.repeat(40), changed = 'c'.repeat(40)
  const versions = Array.from({ length: 7 }, (_, i) => ({ canonicalRepo: `github.com/team/service-${i}`, commit: 'a'.repeat(40) }))
  const fixture = await setup(id, 0, versions), input = attempt(id, 'initial', 'first')
  const parts = versions.map(({ canonicalRepo }, i) => ({ url: `https://${canonicalRepo}/pull/1`, repositoryPath: `/fixture/service-${i}`,
    reviewedCommitSha: head, pushedCommitSha: head }))
  const review = { decision: 'merged_needs_uat', pullRequestUrl: parts[0].url, repositoryPath: parts[0].repositoryPath,
    reviewedCommitSha: head, pushedCommitSha: head, companionPullRequests: parts.slice(1), deploymentTargets: [] }
  const provider = await vi.importActual<typeof import('../src/release-provider-proof')>('../src/release-provider-proof')
  vi.mocked(freshReleaseVersion).mockImplementation(provider.freshReleaseVersion)
  vi.spyOn(mergeProof, 'resolveSourceRepo').mockReturnValue('/fixture/core')
  vi.spyOn(deploymentRouting, 'readDeploymentClaim').mockReturnValue({ humanMergeApproved: true, requiresUat: true,
    review, recordIds: ['review'], tokenIds: ['token'] })
  vi.spyOn(deploymentControl, 'reserveDeploymentProbe').mockReturnValue(() => {})
  getDb().$client.prepare("UPDATE deployment_watch_control SET mode='shadow' WHERE id=1").run()
  vi.spyOn(repositoryProof, 'verifyRepositoryDeployment').mockImplementation(async part => {
    const i = parts.findIndex(candidate => candidate.url === part.pullRequestUrl)
    return { repo: parts[i].repositoryPath, canonicalRepo: versions[i].canonicalRepo, defaultBranch: 'main', kind: 'external',
      commit: phase === 'merge' && i === 6 ? changed : versions[i].commit, reviewedCommit: head,
      pullRequestUrl: parts[i].url, publicationMethod: 'pull_request', targetDigest: 'fixture', targets: [] }
  })
  const submission = structuredClone(fixture.submission())
  if (phase === 'round') submission.actualVersionParts[6].commit = changed
  const result = phase === 'merge'
    ? releaseHandlers['releaseLifecycle.verifyVersion'](input)
    : releaseHandlers['releaseObservation.submitRound']({ ...input, submission, report: '首輪查驗。' })
  await expect(result).rejects.toThrow(parts[6].url)
  expect(releaseStore().passedCount(id)).toBe(0)
  expect(getDb().$client.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='version'")
    .get(releaseStore().lifecycle(id)!.id)).toBeUndefined()
})
it('persists initial evidence wait and resumes the same logical round after restart without a pass', async () => {
  const id = 'initial-wait', fixture = await setup(id), first = attempt(id, 'initial', 'first')
  const output = releaseHandlers['releaseLifecycle.wait']({ ...first, dueAt: new Date(now + 3600000).toISOString(), reason: 'Wait for the natural data window.' })
  expect(releaseStageBlocker(id, first.visitId, first.recordId, output)).toBeNull()
  expect(releaseVisitReady(id, first.visitId)).toBe(false)
  expect(releaseStore().passedCount(id)).toBe(0)
  now += 3600001
  expect(releaseVisitReady(id, first.visitId)).toBe(true)
  const next = attempt(id, 'initial', 'resumed')
  const accepted = await releaseHandlers['releaseObservation.submitRound']({ ...next, submission: fixture.submission(), report: '資料已完整，唯讀查驗通過。' })
  expect(accepted).toMatchObject({ decision: 'ready' })
  expect(releaseStore().passedCount(id)).toBe(1)
  expect(releaseCompletionBlocker(id)).not.toBeNull()
})
it('runs four delayed slots on one observation visit and counts only five actual checks', async () => {
  const id = 'four-slots', fixture = await setup(id, 4), initial = attempt(id, 'initial', 'first')
  expect(await releaseHandlers['releaseObservation.submitRound']({ ...initial, submission: fixture.submission(), report: '首輪通過。' })).toMatchObject({ decision: 'observe' })
  for (let i = 0; i < 4; i++) {
    now += 3600001
    const input = attempt(id, 'observation', `round-${i}`)
    expect(releaseClaim(input.recordId).slotId).toBe(`slot-${i}`)
    const output = await releaseHandlers['releaseObservation.submitRound']({ ...input, submission: { ...fixture.submission(), windowEvidence: `Historical rows independently prove window-${i}.` }, report: `第 ${i + 1} 輪自然資料窗口通過。` })
    if (i < 3) expect(output).toMatchObject({ pending: true }); else expect(output).toMatchObject({ decision: 'all_pass' })
  }
  expect(releaseStore().passedCount(id)).toBe(5)
  expect(getDb().$client.prepare('SELECT COUNT(*) AS n FROM task_node_visits WHERE task_id=? AND node_id=?').get(id, `${id}-observation`)).toEqual({ n: 1 })
})
it('rejects wrong capability, missing lifecycle, premature completion and malformed caller input', async () => {
  const id = 'fail-closed', fixture = await setup(id), input = attempt(id, 'initial', 'first')
  await expect(releaseHandlers['releaseObservation.submitRound']({ ...input, token: '0'.repeat(64), submission: fixture.submission(), report: '通過。' })).rejects.toThrow(/capability/)
  await expect(releaseHandlers['releaseObservation.submitRound']({ ...input, submission: { ...fixture.submission(), evidenceIds: [] }, report: '通過。' })).rejects.toThrow()
  expect(() => closeTask({ taskId: id, status: 'done', summary: 'Premature' }, input.visitId)).toThrow()
  expect(releaseStore().passedCount(id)).toBe(0)
  getDb().$client.prepare('DELETE FROM release_lifecycles WHERE task_id=?').run('missing')
  const other = 'missing'; getDb().insert(tasks).values({ id: other, title: other, workflowId: id, status: 'in_progress', createdAt: now, updatedAt: now }).run()
  expect(releaseCompletionBlocker(other)).not.toBeNull()
})
it('recovers a committed final round after interruption without counting or submitting it again', async () => {
  const id = 'recover-pass', fixture = await setup(id), input = attempt(id, 'initial', 'first'), store = releaseStore()
  const version = await freshReleaseVersion(id, () => {})
  store.completeRound(releaseClaim(input.recordId), { ...fixture.submission(), ...version })
  now += 1
  const next = attempt(id, 'initial', 'restart')
  const recovery = await (releaseHandlers as Record<string, any>)['releaseObservation.recover']({ ...next, report: '已回復保存的通過結果。' })
  expect(recovery).toMatchObject({ decision: 'ready' })
  expect(store.passedCount(id)).toBe(1)
  expect(getDb().$client.prepare('SELECT COUNT(*) AS n FROM release_attempts WHERE lifecycle_id=?').get(store.lifecycle(id)!.id)).toEqual({ n: 1 })
})
it('reschedules an accepted blocked initial round and never counts missing data as a pass', async () => {
  const id = 'blocked-initial', fixture = await setup(id), input = attempt(id, 'initial', 'first')
  const blocked = { ...fixture.submission(), result: 'blocked' as const, checks: [{ name: 'Rows present', result: 'blocked' as const, evidenceIds: [`${id}-image`] }] }
  await expect(releaseHandlers['releaseObservation.submitRound']({ ...input, submission: blocked, report: '自然資料窗口尚未完整，受阻。' })).rejects.toThrow(/未通過/)
  expect(releaseStore().passedCount(id)).toBe(0)
  releaseHandlers['releaseLifecycle.wait']({ ...input, dueAt: new Date(now + 3600000).toISOString(), reason: 'Resume after the scheduled ingestion completes naturally.' })
  now += 3600001
  expect(releaseVisitReady(id, input.visitId)).toBe(true)
  const next = attempt(id, 'initial', 'resumed')
  expect(releaseClaim(next.recordId).slotId).toBe('initial')
  expect(await releaseHandlers['releaseObservation.submitRound']({ ...next, submission: fixture.submission(), report: '資料已完整，通過。' })).toMatchObject({ decision: 'ready' })
  expect(releaseStore().passedCount(id)).toBe(1)
})
it('invalidates an initial ready receipt after the observation plan adds required work', async () => {
  const id = 'stale-ready', fixture = await setup(id), input = attempt(id, 'initial', 'first')
  const output = await releaseHandlers['releaseObservation.submitRound']({ ...input, submission: fixture.submission(), report: '首輪通過。' })
  expect(output).toMatchObject({ decision: 'ready' })
  releaseHandlers['releaseObservation.submitPlan']({ ...input, expectedPlanRevision: 1, decision: { required: true, rationale: 'A natural window is still needed', originalProblem: 'Missing rows', criteria: ['Rows present'], supersessionReason: 'Initial read does not prove next scheduled cycle.', slots: [{ slotId: 'later', dueAt: new Date(now + 3600000).toISOString(), window: 'Next scheduled cycle', latePolicy: 'Historical data required', method: 'Read-only rows', passCriteria: ['Rows present'] }] } })
  expect(releaseStageBlocker(id, input.visitId, input.recordId, output)).not.toBeNull()
  expect(releaseCompletionBlocker(id)).not.toBeNull()
})

it('recovers the latest accepted round deterministically when two rounds finish in the same millisecond', async () => {
  const id = 'same-millisecond', fixture = await setup(id, 2), first = attempt(id, 'initial', 'first')
  await releaseHandlers['releaseObservation.submitRound']({ ...first, submission: fixture.submission(), report: '首輪通過。' })
  now += 7200001
  const one = attempt(id, 'observation', 'one')
  await releaseHandlers['releaseObservation.submitRound']({ ...one, submission: { ...fixture.submission(), windowEvidence: 'Historical rows for first independent window.' }, report: '第一個窗口通過。' })
  const two = attempt(id, 'observation', 'two')
  const version = await freshReleaseVersion(id, () => {})
  releaseStore().completeRound(releaseClaim(two.recordId), { ...fixture.submission(), ...version, windowEvidence: 'Historical rows for second independent window.' })
  expect(acceptedReleaseRound(id, two.visitId)?.slot_id).toBe('slot-1')
  const recovered = attempt(id, 'observation', 'recovery')
  expect(await releaseHandlers['releaseObservation.recover']({ ...recovered, report: '第二個窗口結果已保存。' })).toMatchObject({ decision: 'all_pass' })
  expect(releaseStore().passedCount(id)).toBe(3)
  expect(releaseStore().verificationBlocker(id)).toBeNull()
})

it('recovers a confirmed route without a model by appending one host-owned result and matching receipt', async () => {
  const id = 'host-route', fixture = await setup(id), input = attempt(id, 'initial', 'first')
  await releaseHandlers['releaseObservation.submitRound']({ ...input, submission: fixture.submission(), report: '首輪結果已確認。' })
  getDb().update(taskStageRecords).set({ status: 'waiting' }).where(eq(taskStageRecords.id, input.recordId)).run()
  expect(recoverReleaseRoute(id, input.visitId)).toBe(true)
  const record = getDb().$client.prepare("SELECT id,output FROM task_stage_records WHERE visit_id=? AND status='done'").get(input.visitId) as { id: string; output: string }
  const output = JSON.parse(record.output)
  expect(output.decision).toBe('ready')
  expect(releaseStageBlocker(id, input.visitId, record.id, output)).toBeNull()
  expect(recoverReleaseRoute(id, input.visitId)).toBe(false)
  expect(releaseStore().passedCount(id)).toBe(1)
  expect(getDb().$client.prepare('SELECT COUNT(*) AS n FROM release_attempts WHERE lifecycle_id=?').get(releaseStore().lifecycle(id)!.id)).toEqual({ n: 1 })
})
it('never recovers a route before its report is confirmed or while a same-millisecond runner still owns it', async () => {
  const id = 'host-route-blocked', fixture = await setup(id), input = attempt(id, 'initial', 'first')
  const version = await freshReleaseVersion(id, () => {})
  releaseStore().completeRound(releaseClaim(input.recordId), { ...fixture.submission(), ...version })
  getDb().update(taskStageRecords).set({ status: 'waiting' }).where(eq(taskStageRecords.id, input.recordId)).run()
  expect(recoverReleaseRoute(id, input.visitId)).toBe(false)
  getDb().update(taskStageRecords).set({ status: 'running' }).where(eq(taskStageRecords.id, input.recordId)).run()
  await releaseHandlers['releaseObservation.recover']({ ...input, report: '先前結果已保存。' })
  getDb().insert(taskStageRecords).values({ id: `${id}-zz-wait`, taskId: id, nodeId: `${id}-initial`, visitId: input.visitId, status: 'waiting', createdAt: now }).run()
  expect(recoverReleaseRoute(id, input.visitId)).toBe(false)
  expect(getDb().$client.prepare("SELECT COUNT(*) AS n FROM task_stage_records WHERE visit_id=? AND status='done'").get(input.visitId)).toEqual({ n: 0 })
})
it('keeps an explicitly enrolled graph blocked when its replacement mapping and lifecycle are missing', async () => {
  const id = 'missing-mapping', fixture = await setup(id)
  const other = `${id}-orphan`, visitId = `${other}-visit`, db = getDb()
  db.insert(tasks).values({ id: other, title: other, workflowId: id, status: 'in_progress', createdAt: now, updatedAt: now }).run()
  db.insert(taskNodeVisits).values({ id: visitId, taskId: other, nodeId: `${id}-initial`, status: 'active', arrivedAt: now, createdAt: now }).run()
  db.$client.prepare('DELETE FROM workflow_replacements WHERE new_workflow_id=?').run(id)
  expect(releaseStore().lifecycle(other)).toBeUndefined()
  expect(releaseCompletionBlocker(other)).not.toBeNull()
  expect(releaseVisitReady(other, visitId)).toBe(false)
  expect(() => closeTask({ taskId: other, status: 'done', summary: 'Missing data is not success.' }, visitId)).toThrow()
  expect(() => claimReleaseRun(other, visitId, `${other}-record`, () => false)).toThrow()
  expect(fixture.subject.taskId).toBe(id)
})
it('finishes a no-observation no-issue release only after independent finalization and preserves cancellation', async () => {
  const id = 'complete-no-delay', fixture = await setup(id), initial = attempt(id, 'initial', 'first')
  const ready = await releaseHandlers['releaseObservation.submitRound']({ ...initial, submission: fixture.submission(), report: '首輪實際查驗已通過，不需要延後觀察。' })
  expect(ready).toMatchObject({ decision: 'ready' })
  expect(() => closeTask({ taskId: id, status: 'done', summary: 'Premature' }, initial.visitId)).toThrow()
  getDb().update(taskStageRecords).set({ status: 'done' }).where(eq(taskStageRecords.visitId, initial.visitId)).run()
  getDb().update(taskNodeVisits).set({ status: 'done' }).where(eq(taskNodeVisits.id, initial.visitId)).run()
  const final = attempt(id, 'finalize', 'final', false)
  await expect(releaseHandlers['releaseLifecycle.finalize']({ ...final, report: '詳細流程'.repeat(301) })).rejects.toThrow(/1,200/)
  const output = await releaseHandlers['releaseLifecycle.finalize']({ ...final, report: '缺漏資料已修正，原始案例通過。' })
  const finalEffect = getDb().$client.prepare("SELECT payload FROM release_effects WHERE lifecycle_id=? AND kind='final_report'").get(releaseStore().lifecycle(id)!.id) as { payload: string }
  expect(JSON.parse(finalEffect.payload)).toEqual({
    body: '已完成，本次成果：\n\n缺漏資料已修正，原始案例通過。\n\n驗證：1 次查驗全部通過。',
    evidenceIds: [`${id}-image`],
  })
  // A resumed finalizer reuses the frozen conclusion, evidence and effect identity.
  await releaseHandlers['releaseLifecycle.finalize']({ ...final, report: '重試時產生的新文字，不應新增留言。' })
  const finalEffects = getDb().$client.prepare("SELECT payload FROM release_effects WHERE lifecycle_id=? AND kind='final_report'").all(releaseStore().lifecycle(id)!.id)
  expect(finalEffects).toEqual([finalEffect])
  expect(releaseStageBlocker(id, final.visitId, final.recordId, { ...output, summary: '上線查驗通過。' })).toBeNull()
  expect(closeTask({ taskId: id, status: 'done', summary: '驗證完成。' }, final.visitId).status).toBe('done')
  const cancelId = 'explicit-cancel', canceled = await setup(cancelId), owner = attempt(cancelId, 'initial', 'first')
  expect(releaseStageBlocker(cancelId, owner.visitId, owner.recordId, { taskClosure: { status: 'canceled', summary: '不再需要。' } })).toBeNull()
  expect(closeTask({ taskId: cancelId, status: 'canceled', summary: '不再需要。' }, owner.visitId).status).toBe('canceled')
  expect(releaseStore().lifecycle(cancelId)).toBeUndefined()
  expect(canceled.subject.taskId).toBe(cancelId)
})

async function finalObservationPassThenRationaleRevision(id: string) {
  const fixture = await setup(id, 1), initial = attempt(id, 'initial', 'first')
  await releaseHandlers['releaseObservation.submitRound']({ ...initial, submission: fixture.submission(), report: '首輪通過。' })
  now += 3600001
  const obs = attempt(id, 'observation', 'obs')
  const output = await releaseHandlers['releaseObservation.submitRound']({ ...obs, submission: { ...fixture.submission(), windowEvidence: 'Independent observation window.' }, report: '觀察通過。' })
  expect(output).toMatchObject({ decision: 'all_pass' })
  const store = releaseStore(), lifecycle = store.lifecycle(id)!, sql = getDb().$client
  const counts = () => ({
    reports: sql.prepare("SELECT COUNT(*) AS n FROM release_effects WHERE lifecycle_id=? AND kind='round_report'").get(lifecycle.id),
    attempts: sql.prepare('SELECT COUNT(*) AS n FROM release_attempts WHERE lifecycle_id=?').get(lifecycle.id),
    passed: store.passedCount(id)
  })
  const before = counts()
  const old = JSON.parse((sql.prepare('SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=1').get(lifecycle.id) as { decision: string }).decision)
  releaseHandlers['releaseObservation.submitPlan']({ ...obs, expectedPlanRevision: 1, decision: { ...old, rationale: 'Clarified after checking final window.', supersessionReason: 'Clarify rationale without changing requirements.' } })
  expect(store.lifecycle(id)!.plan_revision).toBe(2)
  expect(store.verificationBlocker(id)).toBeNull()
  // The old receipt names the superseded plan and must not route.
  expect(releaseStageBlocker(id, obs.visitId, obs.recordId, output)).not.toBeNull()
  return { obs, output, store, lifecycle, counts, before, sql }
}

it('recovers the route of a carried final observation PASS after a rationale-only plan revision', async () => {
  const id = 'carry-route', { obs, store, lifecycle, counts, before, sql } = await finalObservationPassThenRationaleRevision(id)
  const accepted = acceptedReleaseRound(id, obs.visitId)
  expect(accepted).toMatchObject({ plan_revision: 2, slot_id: 'slot-0', status: 'pass' })
  // Provenance names the original accepted attempt and visit, not the revision that carried it.
  const original = sql.prepare("SELECT id,fence FROM release_attempts WHERE lifecycle_id=? AND slot_id='slot-0'").get(lifecycle.id) as { id: string; fence: number }
  expect(store.carriedRound(lifecycle.id, 2, 'slot-0')).toEqual({ sourceRevision: 1, originRevision: 1, originFence: original.fence, originAttemptId: original.id, visitId: obs.visitId })
  getDb().update(taskStageRecords).set({ status: 'waiting' }).where(eq(taskStageRecords.id, obs.recordId)).run()
  expect(recoverReleaseRoute(id, obs.visitId)).toBe(true)
  const record = sql.prepare("SELECT id,output FROM task_stage_records WHERE visit_id=? AND status='done'").get(obs.visitId) as { id: string; output: string }
  const recovered = JSON.parse(record.output)
  expect(recovered.decision).toBe('all_pass')
  expect(releaseStageBlocker(id, obs.visitId, record.id, recovered)).toBeNull()
  expect(recoverReleaseRoute(id, obs.visitId)).toBe(false)
  expect(counts()).toEqual(before)
  expect(before.passed).toBe(2)
})

it('lets the agent recovery endpoint resume a carried PASS once without a new check, report or count', async () => {
  const id = 'carry-agent', { obs, store, lifecycle, counts, before, sql } = await finalObservationPassThenRationaleRevision(id)
  getDb().update(taskStageRecords).set({ status: 'waiting' }).where(eq(taskStageRecords.id, obs.recordId)).run()
  const resumed = attempt(id, 'observation', 'resumed')
  const output = await releaseHandlers['releaseObservation.recover']({ ...resumed })
  expect(output).toMatchObject({ decision: 'all_pass' })
  expect(releaseStageBlocker(id, resumed.visitId, resumed.recordId, output)).toBeNull()
  expect(counts()).toEqual(before)
  // A tampered carry no longer resolves; the visit has nothing recoverable rather than a guessed PASS.
  sql.prepare("UPDATE release_round_carries SET result_digest=? WHERE lifecycle_id=? AND slot_id='slot-0'").run('0'.repeat(64), lifecycle.id)
  expect(store.carriedRound(lifecycle.id, 2, 'slot-0')).toBeNull()
  expect(acceptedReleaseRound(id, obs.visitId)).toBeNull()
})

it('keeps provenance through a second revision and never carries a PASS whose slot definition changed', async () => {
  const id = 'carry-chain', { obs, store, lifecycle, sql } = await finalObservationPassThenRationaleRevision(id)
  const plan = () => JSON.parse((sql.prepare('SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=?').get(lifecycle.id, store.lifecycle(id)!.plan_revision) as { decision: string }).decision)
  releaseHandlers['releaseObservation.submitPlan']({ ...obs, expectedPlanRevision: 2, decision: { ...plan(), rationale: 'Second clarification.', supersessionReason: 'Wording only.' } })
  expect(store.carriedRound(lifecycle.id, 3, 'slot-0')).toMatchObject({ sourceRevision: 2, originRevision: 1, visitId: obs.visitId })
  expect(acceptedReleaseRound(id, obs.visitId)).toMatchObject({ plan_revision: 3, slot_id: 'slot-0', status: 'pass' })
  expect(store.passedCount(id)).toBe(2)
  const changed = plan()
  changed.slots[0].method = 'A different read-only method'
  releaseHandlers['releaseObservation.submitPlan']({ ...obs, expectedPlanRevision: 3, decision: { ...changed, supersessionReason: 'Method changed; recheck.' } })
  expect(store.carriedRound(lifecycle.id, 4, 'slot-0')).toBeNull()
  expect(store.readyForRound(id, 'observation')).toMatchObject({ slotId: 'slot-0', planRevision: 4 })
  expect(store.passedCount(id)).toBe(1)
  expect(acceptedReleaseRound(id, obs.visitId)).toBeNull()
})

it.each([
  ['initial', 'active'], ['observation', 'active'], ['initial', 'done-unrouted'], ['observation', 'done-unrouted'],
] as const)('restores a committed %s route (%s visit) after an authorized pause and reactivation by re-attesting, without rewriting or recounting', async (role, visitState) => {
  const id = `mode-cycle-${role}-${visitState}`
  const fixture = await setup(id, role === 'observation' ? 1 : 0)
  const first = attempt(id, 'initial', 'first')
  const initialOutput = await releaseHandlers['releaseObservation.submitRound']({ ...first, submission: fixture.submission(), report: '首輪通過。' })
  let input = first
  let output = initialOutput
  if (role === 'observation') {
    getDb().update(taskStageRecords).set({ status: 'done', output: initialOutput }).where(eq(taskStageRecords.id, first.recordId)).run()
    getDb().update(taskNodeVisits).set({ status: 'done', completedAt: now, routedAt: now }).where(eq(taskNodeVisits.id, first.visitId)).run()
    now += 3600001
    input = attempt(id, 'observation', 'observation')
    output = await releaseHandlers['releaseObservation.submitRound']({ ...input, submission: { ...fixture.submission(), windowEvidence: 'Distinct observation window' }, report: '觀察通過。' })
  }
  getDb().update(taskStageRecords).set({ status: 'done', output }).where(eq(taskStageRecords.id, input.recordId)).run()
  // The engine's finishVisit commit, with the daemon stopping before routeFinishedVisit.
  if (visitState === 'done-unrouted') getDb().update(taskNodeVisits).set({ status: 'done', output, completedAt: now, routedAt: null }).where(eq(taskNodeVisits.id, input.visitId)).run()
  const store = releaseStore(), sql = getDb().$client, lifecycle = store.lifecycle(id)!
  const counts = () => ({
    passed: store.passedCount(id),
    effects: (sql.prepare('SELECT COUNT(*) AS n FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE l.task_id=?').get(id) as { n: number }).n,
    attempts: (sql.prepare('SELECT COUNT(*) AS n FROM release_attempts a JOIN release_lifecycles l ON l.id=a.lifecycle_id WHERE l.task_id=?').get(id) as { n: number }).n,
    records: sql.prepare('SELECT id,status,output FROM task_stage_records WHERE visit_id=? ORDER BY id').all(input.visitId),
    receipts: (sql.prepare('SELECT COUNT(*) AS n FROM release_stage_receipts WHERE task_id=?').get(id) as { n: number }).n,
  })
  const before = counts()
  expect(releaseStageBlocker(id, input.visitId, input.recordId, output)).toBeNull()
  // Nothing is stale yet: no attestation is needed or written.
  expect(reattestRelease(id)).toBe(false)
  expect(recoverReleaseRoute(id, input.visitId)).toBe(false)
  store.setMode(store.control().generation, 'off', 'operator-pause')
  expect(reattestRelease(id)).toBe(false)
  store.setMode(store.control().generation, 'active', 'verified-reactivation')
  expect(releaseStageBlocker(id, input.visitId, input.recordId, output)).toMatch(/換代/)
  // An operation whose outcome is unknown holds the attestation until it is read back.
  const effect = sql.prepare('SELECT e.id,e.state FROM release_effects e WHERE e.lifecycle_id=? LIMIT 1').get(lifecycle.id) as { id: string; state: string } | undefined
  if (effect) {
    sql.prepare("UPDATE release_effects SET state='uncertain' WHERE id=?").run(effect.id)
    expect(reattestRelease(id)).toBe(false)
    sql.prepare('UPDATE release_effects SET state=? WHERE id=?').run(effect.state, effect.id)
  }
  expect(reattestRelease(id)).toBe(true)
  // The original record and receipt are valid again as they are.
  expect(releaseStageBlocker(id, input.visitId, input.recordId, output)).toBeNull()
  // Exactly once, and nothing was rewritten, checked, reported or counted again.
  expect(reattestRelease(id)).toBe(false)
  expect(recoverReleaseRoute(id, input.visitId)).toBe(false)
  expect(counts()).toEqual(before)
  expect(before.passed).toBe(role === 'observation' ? 2 : 1)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE lifecycle_id=? AND kind='release-reattested'").get(lifecycle.id)).toEqual({ n: 1 })
  // A later mode change needs its own attestation; the earlier one does not carry over.
  store.setMode(store.control().generation, 'shadow', 'operator-pause')
  store.setMode(store.control().generation, 'active', 'verified-reactivation')
  expect(releaseStageBlocker(id, input.visitId, input.recordId, output)).toMatch(/換代/)
  expect(reattestRelease(id)).toBe(true)
  expect(releaseStageBlocker(id, input.visitId, input.recordId, output)).toBeNull()
  expect(counts()).toEqual(before)
})
