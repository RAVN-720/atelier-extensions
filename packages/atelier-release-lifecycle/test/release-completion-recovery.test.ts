// @vitest-environment node
import './extension'
import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { budgetSnapshot } from '@atelier-main/test-support/budget-fixture'

const linear = vi.hoisted(() => ({
  state: 'started',
  comments: new Map<string, string>(),
  issue: vi.fn(),
  comment: vi.fn(),
  createComment: vi.fn(),
  readAsset: vi.fn(),
  upload: vi.fn(),
  complete: vi.fn(),
  mutations: 0,
  evidence: new Map<string, { id: string; sha256: string; path: string; mimeType: string }>(),
}))
vi.mock('@atelier-main/budget', () => ({ getCachedBudgetSnapshot: () => null, getBudgetSnapshot: async () => budgetSnapshot() }))
// The follow-up chat runs for real up to the CLI boundary.
vi.mock('@atelier-main/chat-run', async (original) => ({
  ...(await original<typeof import('@atelier-main/chat-run')>()),
  runChatCli: vi.fn(async () => ({ reply: 'Follow-up accepted', sessionId: 'test-session', usage: null })),
}))
vi.mock('@atelier-main/stage-runner', async (original) => {
  const actual = await original<typeof import('@atelier-main/stage-runner')>()
  return {
    ...actual,
    pidAlive: vi.fn(() => false),
    spawnStageRun: vi.fn(() => {
      throw new Error('Completion recovery must not start an agent')
    }),
    awaitStageRun: vi.fn(),
    terminateStageRun: vi.fn(),
  }
})
vi.mock('@atelier-main/project-env', async (original) => ({
  ...(await original<typeof import('@atelier-main/project-env')>()),
  loadProjectEnvironment: () => ({ LINEAR_API_KEY: 'local-test' }),
}))
vi.mock('../src/release-provider-proof', () => ({
  enrollRelease: vi.fn(),
  freshReleaseVersion: vi.fn(),
  adoptReleaseEvidence: vi.fn(),
  verifyRoundImages: vi.fn(),
}))
vi.mock('../src/release-evidence', () => ({
  registerReleaseEvidence: vi.fn(),
  readReleaseEvidence: vi.fn(),
  recheckReleaseEvidence: vi.fn((id: string) => linear.evidence.get(id) ?? { id, sha256: 'e'.repeat(64) }),
}))
import { getDb, initDb } from '@atelier-main/db'
import { failExtension, registerExtension } from '@atelier-main/extensions/registry'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { migrateReleaseRuntime } from '@atelier-main/db/release-runtime'
import { RELEASE_ROLES, RELEASE_POLICY, releaseGraphDigest } from './release-policy'
import { claimReleaseRun, releaseStore, releaseStageBlocker, releaseCompletionBlocker } from '../src/release-runtime'
import { releaseHandlers } from '../src/release-handlers'
import { freshReleaseVersion } from '../src/release-provider-proof'
import { executeReleaseEffect } from '../src/release-effects'
import { createStageResultCapability } from '@atelier-main/stage-capability'
import { sessionOwner } from '@atelier-main/session-owner'
import { tasks, workflows, workflowNodes, workflowEdges, taskNodeVisits, taskStageRecords, conversations } from '@atelier-main/db/schema'
import { eq } from 'drizzle-orm'
import type { ReleaseSubject, ReleaseRoundSubmission } from '@atelier-shared/release-lifecycle'
import { pump } from '@atelier-main/ticket-engine'
import { recoverReleaseCompletionReadback } from '../src/release-completion-recovery'
import { reattestRelease, recoverReleaseRoute } from '../src/release-route-recovery'
import { closeTask } from '@atelier-main/task-closure'
import { taskHandlers } from '@atelier-main/task-handlers'
import { runChatTurn } from '@atelier-main/chat-turn'
import { recheckReleaseEvidence } from '../src/release-evidence'
import { migrateReleaseEvidence } from '@atelier-main/db/release-evidence'
import { agentDir } from '@atelier-main/paths'

const root = mkdtempSync(join(tmpdir(), 'release-completion-')),
  old = process.env.ATELIER_DATA,
  oldSource = process.env.ATELIER_SOURCE_REPO
let now = 1800000000000
const ISSUE = { teamId: 'team-1', workspaceId: 'workspace-1' }
beforeAll(() => {
  process.env.ATELIER_DATA = root
  process.env.ATELIER_SOURCE_REPO = root
  initDb()
  migrateReleaseLifecycle(getDb().$client)
  migrateReleaseRuntime(getDb().$client)
  registerExtension({ id: 'test-release-tracker', version: '1.0.0', source: 'installed' }, hooks => {
    hooks.releaseTrackerProvider('linear', () => ({
      assetUrl: value => new URL(value),
      createClient(options) {
        // Each fixture call uses the host reservation and keeps mutations visible to the recovery assertions.
        const wrap = (mutation: boolean, fn: (...args: any[]) => any) => (...args: unknown[]) => {
          options.current()
          options.reserve(mutation)
          if (mutation) linear.mutations++
          return fn(...args)
        }
        return {
          issue: wrap(false, linear.issue), comment: wrap(false, linear.comment), readAsset: wrap(false, linear.readAsset),
          createComment: wrap(true, linear.createComment), upload: wrap(true, linear.upload), complete: wrap(true, linear.complete)
        }
      }
    }))
  })
})
afterAll(() => {
  failExtension('test-release-tracker', 'not_enabled')
  vi.restoreAllMocks()
  if (old === undefined) delete process.env.ATELIER_DATA
  else process.env.ATELIER_DATA = old
  if (oldSource === undefined) delete process.env.ATELIER_SOURCE_REPO
  else process.env.ATELIER_SOURCE_REPO = oldSource
  rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  now += 86400000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const sql = getDb().$client
  sql
    .prepare(
      "UPDATE release_control SET mode='active',generation=2,circuit_reason=NULL,cooldown_until=0,failures='[]',recovery_required=0 WHERE id=1",
    )
    .run()
  sql.prepare('DELETE FROM release_reservations').run()
  sql.prepare('DELETE FROM release_effect_locks').run()
  vi.mocked(recheckReleaseEvidence).mockImplementation(
    (id: string) => (linear.evidence.get(id) ?? { id, sha256: 'e'.repeat(64) }) as never,
  )
  linear.state = 'started'
  linear.comments.clear()
  linear.mutations = 0
  linear.issue.mockImplementation(async (issueId: string) => ({
    issueId,
    teamId: ISSUE.teamId,
    workspaceId: ISSUE.workspaceId,
    stateId: `state-${linear.state}`,
    stateType: linear.state,
    completedStateId: 'state-completed',
  }))
  linear.comment.mockImplementation(async (id: string, _scope: unknown, body: string) => linear.comments.get(id) === body)
  linear.createComment.mockImplementation(async (id: string, _scope: unknown, body: string) => {
    linear.comments.set(id, body)
  })
  linear.readAsset.mockImplementation(async () => true)
  linear.upload.mockImplementation(async (_bytes: unknown, _mime: unknown, checkpoint: (url: string) => void) => {
    checkpoint('https://uploads.linear.app/example/image.png')
    return 'https://uploads.linear.app/example/image.png'
  })
  linear.complete.mockImplementation(async () => {
    linear.state = 'completed'
  })
})

async function setup(id: string, withIssue: boolean) {
  const db = getDb(),
    sql = db.$client
  db.insert(workflows).values({ id, name: id, status: 'active', createdAt: now, updatedAt: now }).run()
  db.insert(tasks).values({ id, title: id, workflowId: id, status: 'in_progress', createdAt: now, updatedAt: now }).run()
  for (const [name, role] of Object.entries({
    initial: RELEASE_ROLES.initial,
    finalize: RELEASE_ROLES.finalize,
  }))
    db.insert(workflowNodes)
      .values({ id: `${id}-${name}`, workflowId: id, name, role, kind: 'stage', assigneeType: 'codex', createdAt: now, updatedAt: now })
      .run()
  db.insert(workflowNodes).values({ id: `${id}-end`, workflowId: id, name: 'End', kind: 'end', createdAt: now, updatedAt: now }).run()
  db.insert(workflowEdges)
    .values({ id: `${id}-edge`, workflowId: id, fromNodeId: `${id}-finalize`, toNodeId: `${id}-end`, createdAt: now })
    .run()
  const digest = releaseGraphDigest(sql, id)
  sql
    .prepare(
      'INSERT INTO workflow_replacements(old_workflow_id,new_workflow_id,policy,mode,project_id,before_digest,after_digest,before_json,after_json,activation_receipt,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(`old-${id}`, id, RELEASE_POLICY, 'active', 'release-project', digest, digest, '{}', '{}', 'fixture', now)
  if (withIssue)
    sql
      .prepare(
        "INSERT INTO external_links(id,source,external_id,outcome,task_id,created_at,updated_at) VALUES(?,'linear',?,'task',?,?,?)",
      )
      .run(`${id}-link`, `${id}-issue`, id, now, now)
  const subject: ReleaseSubject = {
    taskId: id,
    workflowId: id,
    reviewVisitId: 'review',
    humanVisitId: 'human',
    subjectDigest: 'd'.repeat(64),
    sourceIssue: withIssue ? { id: `${id}-issue`, ...ISSUE } : { none: 'No original issue' },
    versionParts: [{ canonicalRepo: 'github.com/team/repo', commit: 'a'.repeat(40) }],
  }
  const bytes = Buffer.from(`image-${id}`),
    sha256 = createHash('sha256').update(bytes).digest('hex'),
    path = join(root, `${id}.png`)
  writeFileSync(path, bytes)
  linear.evidence.set(`${id}-image`, { id: `${id}-image`, sha256, path, mimeType: 'image/png' })
  const store = releaseStore()
  store.enroll(subject)
  store.registerEvidence({
    id: `${id}-image`, taskId: id, generation: 1, visitId: 'preview', subjectDigest: subject.subjectDigest, path,
    sha256, mime: 'image/png', bytes: bytes.length, width: 1, height: 1, capturedAt: new Date(now).toISOString(),
    environment: 'preview', scenario: 'Original failure', sourceUrl: 'https://example.com', redaction: 'No secrets',
    relevance: 'Actual acceptance case', versionParts: subject.versionParts,
  })
  for (const kind of ['merge', 'deployment'] as const) store.setProof(id, 1, kind, { subjectDigest: subject.subjectDigest })
  store.submitPlan(id, 1, 0, { required: false, rationale: 'Data windows', originalProblem: 'Missing rows', criteria: ['Rows present'], slots: [] })
  const current = () => {}
  if (withIssue)
    await executeReleaseEffect({ taskId: id, generation: 1, kind: 'image_upload', logicalKey: `${id}-image`, payload: { evidenceId: `${id}-image` }, current })
  await executeReleaseEffect({ taskId: id, generation: 1, kind: 'merged_notice', logicalKey: 'merged', payload: { body: '已修正並合併，待上線驗證。', evidenceIds: [`${id}-image`] }, current })
  vi.mocked(freshReleaseVersion).mockImplementation(async () => ({
    versionReceiptId: store.setProof(id, 1, 'version', { subjectDigest: subject.subjectDigest, versionParts: subject.versionParts }),
    actualVersionParts: subject.versionParts,
  }))
  const submission = (): ReleaseRoundSubmission => ({
    result: 'pass', checks: [{ name: 'Rows present', result: 'pass', evidenceIds: [`${id}-image`] }], evidenceIds: [`${id}-image`],
    actualVersionParts: subject.versionParts, versionReceiptId: 'replaced-by-host', windowEvidence: 'Historical rows prove this distinct window.',
  })
  return { submission }
}
function attempt(id: string, role: 'initial' | 'finalize', suffix: string, claim = true) {
  const db = getDb(),
    visitId = `${id}-${role}-visit`,
    recordId = `${id}-${suffix}`
  if (!db.select().from(taskNodeVisits).where(eq(taskNodeVisits.id, visitId)).get())
    db.insert(taskNodeVisits).values({ id: visitId, taskId: id, nodeId: `${id}-${role}`, status: 'active', arrivedAt: now, createdAt: now }).run()
  if (claim) claimReleaseRun(id, visitId, recordId, () => false)
  db.insert(taskStageRecords).values({ id: recordId, taskId: id, nodeId: `${id}-${role}`, visitId, status: 'running', createdAt: now }).run()
  db.$client
    .prepare('INSERT INTO work_sessions(visit_id,record_id,owner,paused) VALUES(?,?,?,0) ON CONFLICT(visit_id) DO UPDATE SET record_id=excluded.record_id,owner=excluded.owner,paused=0')
    .run(visitId, recordId, sessionOwner())
  return { taskId: id, visitId, recordId, token: createStageResultCapability(recordId), expectedGeneration: 1 }
}

/** Finalization confirms both Linear effects and commits its done record, then the daemon stops before routing. */
async function committedFinalThenRestart(id: string, withIssue = true) {
  const fixture = await setup(id, withIssue),
    initial = attempt(id, 'initial', 'first')
  await releaseHandlers['releaseObservation.submitRound']({ ...initial, submission: fixture.submission(), report: '首輪通過。' })
  const db = getDb()
  db.update(taskStageRecords).set({ status: 'done', completedAt: now }).where(eq(taskStageRecords.id, initial.recordId)).run()
  db.update(taskNodeVisits).set({ status: 'done', completedAt: now, routedAt: now }).where(eq(taskNodeVisits.id, initial.visitId)).run()
  const final = attempt(id, 'finalize', 'final', false)
  const output = await releaseHandlers['releaseLifecycle.finalize']({ ...final, report: '已獨立確認所有結果。' })
  expect(releaseStageBlocker(id, final.visitId, final.recordId, output)).toBeNull()
  db.update(taskStageRecords).set({ status: 'done', output, completedAt: now }).where(eq(taskStageRecords.id, final.recordId)).run()
  if (withIssue) expect(linear.state).toBe('completed')
  const sql = db.$client,
    lifecycle = releaseStore().lifecycle(id)!
  const snapshot = () => ({
    effects: sql.prepare('SELECT id,kind,logical_key,payload_hash FROM release_effects WHERE lifecycle_id=? ORDER BY kind,logical_key').all(lifecycle.id),
    records: sql.prepare('SELECT id,status,output FROM task_stage_records WHERE visit_id=? ORDER BY id').all(final.visitId),
    passed: releaseStore().passedCount(id),
  })
  const before = snapshot()
  now += 300001
  for (const fn of [linear.issue, linear.comment, linear.createComment, linear.readAsset, linear.upload, linear.complete]) fn.mockClear()
  linear.mutations = 0
  // The original result is now rejected only because its completion readback aged out.
  expect(releaseStageBlocker(id, final.visitId, final.recordId, output)).toMatch(/回讀已過期/)
  expect(recoverReleaseRoute(id, final.visitId)).toBe(false)
  return { final, output, lifecycle, snapshot, before, sql }
}
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve))
}
const visit = (id: string) => getDb().select().from(taskNodeVisits).where(eq(taskNodeVisits.id, id)).get()!
const task = (id: string) => getDb().select().from(tasks).where(eq(tasks.id, id)).get()!
const completion = (sql: ReturnType<typeof getDb>['$client'], lifecycleId: string) =>
  sql.prepare("SELECT state,readback FROM release_effects WHERE lifecycle_id=? AND kind='complete_issue'").get(lifecycleId) as
    { state: string; readback: string }

it('routes a committed final stage after restart beyond readback freshness with one read and no writes', async () => {
  const id = 'final-restart', { final, lifecycle, snapshot, before, sql } = await committedFinalThenRestart(id)
  pump(id)
  await settle()
  expect(linear.issue).toHaveBeenCalled()
  expect(linear.mutations).toBe(0)
  for (const write of [linear.createComment, linear.complete, linear.upload]) expect(write).not.toHaveBeenCalled()
  expect(JSON.parse(completion(sql, lifecycle.id).readback).confirmedAt).toBe(now)
  expect(sql.prepare("SELECT remote_id FROM release_effects WHERE lifecycle_id=? AND kind='complete_issue'").get(lifecycle.id)).toEqual({ remote_id: `${id}-issue` })
  // The original record routed; nothing new was recorded, posted or counted.
  expect(visit(final.visitId)).toMatchObject({ status: 'done', mergeHandoffReason: null })
  expect(visit(final.visitId).routedAt).not.toBeNull()
  expect(task(id).status).toBe('done')
  expect(snapshot()).toEqual(before)
  const reads = linear.issue.mock.calls.length
  // Repeated sweeps are no-ops.
  pump(id)
  expect(await recoverReleaseCompletionReadback(id, () => {}, () => { throw new Error('must not settle twice') })).toBe('skipped')
  await settle()
  expect(linear.issue.mock.calls.length).toBe(reads)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE lifecycle_id=? AND kind='completion-readback-refreshed'").get(lifecycle.id)).toEqual({ n: 1 })
})

it('keeps a committed final stage waiting with a visible reason when the issue is no longer completed', async () => {
  const id = 'final-reopened', { final, lifecycle, snapshot, before, sql } = await committedFinalThenRestart(id)
  linear.state = 'started'
  pump(id)
  await settle()
  expect(linear.issue).toHaveBeenCalled()
  expect(linear.mutations).toBe(0)
  expect(linear.complete).not.toHaveBeenCalled()
  expect(visit(final.visitId).status).toBe('active')
  expect(visit(final.visitId).mergeHandoffReason).toMatch(/尚未回讀確認/)
  expect(task(id).status).toBe('in_progress')
  expect(completion(sql, lifecycle.id).state).toBe('uncertain')
  expect(releaseCompletionBlocker(id, final.visitId)).not.toBeNull()
  expect(snapshot()).toEqual(before)
  // A second sweep inside the paced retry window reads nothing and still does not route.
  const reads = linear.issue.mock.calls.length
  pump(id)
  await settle()
  expect(linear.issue.mock.calls.length).toBe(reads)
  expect(visit(final.visitId).status).toBe('active')  // Retire the fixture so its paced reconciliation does not run inside later tests.
  getDb().update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, id)).run()
})

it('respects the release kill switch and circuit before reading anything', async () => {
  const id = 'final-fenced', { final, sql } = await committedFinalThenRestart(id)
  for (const fence of ["mode='shadow'", "circuit_reason='authorization'"]) {
    sql.prepare("UPDATE release_control SET mode='active',circuit_reason=NULL WHERE id=1").run()
    sql.prepare(`UPDATE release_control SET ${fence} WHERE id=1`).run()
    expect(await recoverReleaseCompletionReadback(id, () => {}, () => {})).toBe('skipped')
    pump(id)
    await settle()
    expect(linear.issue).not.toHaveBeenCalled()
    expect(visit(final.visitId).status).toBe('active')
  }
})

it('refreshes an End gate parked past readback freshness without a new write', async () => {
  const id = 'end-restart', { final, snapshot, before } = await committedFinalThenRestart(id)
  const db = getDb()
  // The engine routed the final stage, then stopped before End settled.
  db.update(taskNodeVisits).set({ status: 'done', completedAt: now, routedAt: now }).where(eq(taskNodeVisits.id, final.visitId)).run()
  db.insert(taskNodeVisits).values({ id: `${id}-end-visit`, taskId: id, nodeId: `${id}-end`, status: 'active', arrivedAt: now, createdAt: now }).run()
  pump(id)
  await settle()
  expect(linear.issue).toHaveBeenCalled()
  expect(linear.mutations).toBe(0)
  expect(task(id).status).toBe('done')
  expect(visit(`${id}-end-visit`)).toMatchObject({ status: 'done', mergeHandoffReason: null })
  expect(snapshot()).toEqual(before)
})

it('routes a no-issue final stage after restart from its local completion receipt', async () => {
  const id = 'final-no-issue', { final, snapshot, before } = await committedFinalThenRestart(id, false)
  pump(id)
  await settle()
  expect(linear.issue.mock.calls.filter(([issueId]) => String(issueId).startsWith(id))).toEqual([])
  expect(linear.mutations).toBe(0)
  expect(visit(final.visitId).status).toBe('done')
  expect(task(id).status).toBe('done')
  expect(snapshot()).toEqual(before)
})

const reattestations = (sql: ReturnType<typeof getDb>['$client'], lifecycleId: string) =>
  sql.prepare('SELECT generation,mode_generation AS modeGeneration FROM release_reattestations WHERE lifecycle_id=?').all(lifecycleId)

it('resumes a committed final result after an authorized pause and reactivation by re-attesting, keeping its record and no writes', async () => {
  const id = 'final-mode-cycle'
  const { final, sql, snapshot, before, lifecycle } = await committedFinalThenRestart(id)
  const store = releaseStore()
  const original = JSON.parse((sql.prepare('SELECT output FROM task_stage_records WHERE id=?').get(final.recordId) as { output: string }).output)
  store.setMode(store.control().generation, 'off', 'operator-pause')
  // While paused nothing reads, writes, routes or re-attests, and the old receipt does not become valid again.
  pump(id)
  await settle()
  expect(linear.issue).not.toHaveBeenCalled()
  expect(recoverReleaseRoute(id, final.visitId)).toBe(false)
  expect(reattestRelease(id)).toBe(false)
  expect(reattestations(sql, lifecycle.id)).toEqual([])
  expect(visit(final.visitId).status).toBe('active')
  store.setMode(store.control().generation, 'active', 'verified-reactivation')
  expect(releaseStageBlocker(id, final.visitId, final.recordId, original)).toMatch(/換代/)
  pump(id)
  await settle()
  expect(task(id).status).toBe('done')
  // Only the read-only completion refresh ran; never a comment, upload or state write.
  expect(linear.mutations).toBe(0)
  for (const write of [linear.createComment, linear.complete, linear.upload]) expect(write).not.toHaveBeenCalled()
  // The original record and receipt routed: nothing was rewritten, recorded, posted or counted again.
  expect(snapshot()).toEqual(before)
  expect(visit(final.visitId).output).toEqual(original)
  expect(reattestations(sql, lifecycle.id)).toEqual([{ generation: 1, modeGeneration: store.control().generation }])
  expect(reattestRelease(id)).toBe(false)
})

it('never routes a final receipt whose plan changed or while release control is not active, even once re-attested', async () => {
  const id = 'final-mode-plan'
  const { final, sql, lifecycle } = await committedFinalThenRestart(id)
  const store = releaseStore()
  store.setMode(store.control().generation, 'shadow', 'operator-pause')
  expect(recoverReleaseRoute(id, final.visitId)).toBe(false)
  store.setMode(store.control().generation, 'active', 'verified-reactivation')
  // A different plan revision is not a mode-only change: the old authorization cannot be carried.
  const receiptId = JSON.parse((sql.prepare('SELECT output FROM task_stage_records WHERE id=?').get(final.recordId) as { output: string }).output).receiptId
  const payload = JSON.parse((sql.prepare('SELECT payload FROM release_stage_receipts WHERE id=?').get(receiptId) as { payload: string }).payload)
  sql.prepare('UPDATE release_stage_receipts SET payload=? WHERE id=?').run(JSON.stringify({ ...payload, planRevision: payload.planRevision + 7 }), receiptId)
  expect(recoverReleaseRoute(id, final.visitId)).toBe(false)
  // Re-attestation restores only mode authority; the plan check still refuses the result.
  expect(reattestRelease(id)).toBe(true)
  expect(releaseStageBlocker(id, final.visitId, final.recordId, JSON.parse((sql.prepare('SELECT output FROM task_stage_records WHERE id=?').get(final.recordId) as { output: string }).output))).toMatch(/計畫已變更/)
  pump(id)
  await settle()
  expect(task(id).status).toBe('in_progress')
  expect(reattestations(sql, lifecycle.id)).toHaveLength(1)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM task_stage_records WHERE visit_id=? AND status='done'").get(final.visitId)).toEqual({ n: 1 })
  expect(linear.mutations).toBe(0)
  getDb().update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, id)).run()
})

/** The engine's finishVisit commit (visit done, output, routed_at NULL), then the daemon stops before routing. */
function doneUnrouted(visitId: string, output: unknown) {
  getDb().update(taskNodeVisits).set({ status: 'done', output: output as Record<string, unknown>, completedAt: now, routedAt: null }).where(eq(taskNodeVisits.id, visitId)).run()
}
const latestDone = (sql: ReturnType<typeof getDb>['$client'], visitId: string) =>
  sql.prepare("SELECT id,output FROM task_stage_records WHERE visit_id=? AND status='done' ORDER BY created_at DESC,id DESC LIMIT 1").get(visitId) as { id: string; output: string }

it('routes a final visit committed as done but not routed once its aged-out readback is refreshed, with no writes', async () => {
  const id = 'final-done-unrouted', { final, output, snapshot, before, sql, lifecycle } = await committedFinalThenRestart(id)
  doneUnrouted(final.visitId, output)
  pump(id)
  await settle()
  expect(linear.issue).toHaveBeenCalled()
  expect(linear.mutations).toBe(0)
  for (const write of [linear.createComment, linear.complete, linear.upload]) expect(write).not.toHaveBeenCalled()
  expect(JSON.parse(completion(sql, lifecycle.id).readback).confirmedAt).toBe(now)
  expect(visit(final.visitId).routedAt).not.toBeNull()
  expect(task(id).status).toBe('done')
  // The original record and visit output routed; nothing new was recorded, posted or counted.
  expect(snapshot()).toEqual(before)
  const reads = linear.issue.mock.calls.length
  pump(id)
  await settle()
  expect(linear.issue.mock.calls.length).toBe(reads)
})

it('routes a done, unrouted final visit after a mode change from its original record once re-attested', async () => {
  const id = 'final-done-mode', { final, output, sql, lifecycle, before, snapshot } = await committedFinalThenRestart(id)
  // Fresh completion proof isolates the mode-generation invalidation.
  const row = completion(sql, lifecycle.id)
  sql.prepare("UPDATE release_effects SET readback=? WHERE lifecycle_id=? AND kind='complete_issue'").run(JSON.stringify({ ...JSON.parse(row.readback), confirmedAt: now }), lifecycle.id)
  doneUnrouted(final.visitId, output)
  const store = releaseStore()
  store.setMode(store.control().generation, 'off', 'operator-pause')
  // While paused nothing reads, writes or routes.
  pump(id)
  await settle()
  expect(visit(final.visitId).routedAt).toBeNull()
  expect(task(id).status).toBe('in_progress')
  store.setMode(store.control().generation, 'active', 'verified-reactivation')
  pump(id)
  await settle()
  expect(linear.mutations).toBe(0)
  expect(linear.issue).not.toHaveBeenCalled()
  expect(visit(final.visitId).routedAt).not.toBeNull()
  expect(task(id).status).toBe('done')
  expect(latestDone(sql, final.visitId).id).toBe(final.recordId)
  expect(visit(final.visitId).output).toEqual(output)
  expect(snapshot()).toEqual(before)
  expect(reattestations(sql, lifecycle.id)).toHaveLength(1)
})

it('refreshes then routes a done, unrouted final visit whose readback aged out across a mode change', async () => {
  const id = 'final-done-mode-expired', { final, output, sql, before, snapshot, lifecycle } = await committedFinalThenRestart(id)
  doneUnrouted(final.visitId, output)
  const store = releaseStore()
  store.setMode(store.control().generation, 'off', 'operator-pause')
  store.setMode(store.control().generation, 'active', 'verified-reactivation')
  pump(id)
  await settle()
  // One read-only refresh (its issue scope and state reads), never a second one.
  expect(sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE lifecycle_id=? AND kind='completion-readback-refreshed'").get(lifecycle.id)).toEqual({ n: 1 })
  expect(linear.mutations).toBe(0)
  expect(task(id).status).toBe('done')
  expect(visit(final.visitId).output).toEqual(output)
  expect(snapshot()).toEqual(before)
  expect(reattestations(sql, lifecycle.id)).toHaveLength(1)
})

it('keeps a done, unrouted final visit waiting with a visible reason when the issue was reopened', async () => {
  const id = 'final-done-reopened', { final, output } = await committedFinalThenRestart(id)
  doneUnrouted(final.visitId, output)
  linear.state = 'started'
  pump(id)
  await settle()
  expect(linear.mutations).toBe(0)
  expect(visit(final.visitId)).toMatchObject({ status: 'done', routedAt: null })
  expect(visit(final.visitId).mergeHandoffReason).toMatch(/尚未回讀確認/)
  expect(task(id).status).toBe('in_progress')
  getDb().update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, id)).run()
})

/** The engine emitted the finalize signal to End, then stopped before writing the visit's `routed_at`. */
function emittedUnmarked(id: string, visitId: string, output: unknown, consumed: boolean) {
  doneUnrouted(visitId, output)
  const sql = getDb().$client
  if (consumed) {
    getDb().insert(taskNodeVisits).values({ id: `${id}-end-visit`, taskId: id, nodeId: `${id}-end`, status: 'active', arrivedAt: now, createdAt: now }).run()
  }
  sql
    .prepare(
      'INSERT INTO workflow_tokens(id,task_id,edge_id,from_node_id,to_node_id,round,source_key,source_visit_id,status,payload,consumed_by_visit_id,created_at) VALUES(?,?,?,?,?,1,?,?,?,?,?,?)',
    )
    .run(`${id}-token`, id, `${id}-edge`, `${id}-finalize`, `${id}-end`, visitId, visitId, consumed ? 'consumed' : 'pending', JSON.stringify(output), consumed ? `${id}-end-visit` : null, now)
}

it.each([
  ['pending', false, false],
  ['consumed', true, false],
  ['consumed, across a mode change', true, true],
] as const)('completes a final result whose %s signal left before its routing marker, after the readback aged out, with one read and no writes', async (_label, consumed, modeChange) => {
  const id = `final-emitted-${consumed ? 'consumed' : 'pending'}${modeChange ? '-mode' : ''}`
  const { final, output, sql, lifecycle, snapshot, before } = await committedFinalThenRestart(id)
  emittedUnmarked(id, final.visitId, output, consumed)
  if (modeChange) {
    const store = releaseStore()
    store.setMode(store.control().generation, 'off', 'operator-pause')
    pump(id)
    await settle()
    expect(linear.issue).not.toHaveBeenCalled()
    expect(task(id).status).toBe('in_progress')
    store.setMode(store.control().generation, 'active', 'verified-reactivation')
  }
  pump(id)
  await settle()
  expect(sql.prepare('SELECT status FROM workflow_tokens WHERE id=?').get(`${id}-token`)).toEqual({ status: 'consumed' })
  expect(sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE lifecycle_id=? AND kind='completion-readback-refreshed'").get(lifecycle.id)).toEqual({ n: 1 })
  expect(linear.mutations).toBe(0)
  for (const write of [linear.createComment, linear.complete, linear.upload]) expect(write).not.toHaveBeenCalled()
  expect(visit(final.visitId).routedAt).not.toBeNull()
  expect(visit(final.visitId).output).toEqual(output)
  expect(task(id).status).toBe('done')
  // Re-emission is bounded by the existing signal; nothing was recorded, posted or counted again.
  expect(sql.prepare('SELECT COUNT(*) AS n FROM workflow_tokens WHERE source_visit_id=?').get(final.visitId)).toEqual({ n: 1 })
  expect(snapshot()).toEqual(before)
  expect(reattestations(sql, lifecycle.id)).toHaveLength(modeChange ? 1 : 0)
  const reads = linear.issue.mock.calls.length
  pump(id)
  await settle()
  expect(linear.issue.mock.calls.length).toBe(reads)
})

it('keeps an emitted-but-unmarked final result waiting when the issue was reopened, and never reads past an unrelated branch', async () => {
  const id = 'final-emitted-reopened', { final, output } = await committedFinalThenRestart(id)
  emittedUnmarked(id, final.visitId, output, true)
  linear.state = 'started'
  pump(id)
  await settle()
  expect(linear.mutations).toBe(0)
  expect(visit(final.visitId)).toMatchObject({ status: 'done', routedAt: null })
  expect(visit(final.visitId).mergeHandoffReason).toMatch(/尚未回讀確認/)
  expect(task(id).status).toBe('in_progress')

  const other = 'final-emitted-branch', fixture = await committedFinalThenRestart(other)
  emittedUnmarked(other, fixture.final.visitId, fixture.output, true)
  // Another live branch of the same task: the frontier is not the final step, so nothing is read.
  getDb().insert(taskNodeVisits).values({ id: `${other}-side`, taskId: other, nodeId: `${other}-initial`, round: 2, status: 'active', arrivedAt: now, createdAt: now }).run()
  linear.issue.mockClear()
  expect(await recoverReleaseCompletionReadback(other, () => {}, () => { throw new Error('must not settle') })).toBe('skipped')
  expect(linear.issue).not.toHaveBeenCalled()
  // A signal consumed by anything other than the End visit is not the finalize handoff either.
  getDb().update(taskNodeVisits).set({ status: 'done', routedAt: now }).where(eq(taskNodeVisits.id, `${other}-side`)).run()
  getDb().$client.prepare('UPDATE workflow_tokens SET consumed_by_visit_id=? WHERE id=?').run(`${other}-side`, `${other}-token`)
  expect(await recoverReleaseCompletionReadback(other, () => {}, () => { throw new Error('must not settle') })).toBe('skipped')
  expect(linear.issue).not.toHaveBeenCalled()
  for (const taskId of [id, other]) getDb().update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, taskId)).run()
})

/** A finalized release whose retained screenshot is then altered on disk, checked by the real evidence boundary. */
async function tamperedFinal(id: string) {
  const { final, sql } = await committedFinalThenRestart(id, false)
  // Back inside the completion readback window, so only the screenshot can block closure.
  now -= 300001
  getDb().update(taskNodeVisits).set({ status: 'done', routedAt: now, completedAt: now }).where(eq(taskNodeVisits.id, final.visitId)).run()
  migrateReleaseEvidence(sql)
  const directory = join(agentDir(), 'outputs', id)
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'evidence.png'), bytes = Buffer.from('retained original evidence')
  const receipt = { id: `${id}-image`, taskId: id, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  sql.prepare('INSERT INTO release_evidence_assets VALUES(?,?,?,?,?,?,?,?)').run(receipt.id, id, 'preview', 'preview-record', 'review-record', JSON.stringify(receipt), 'm'.repeat(64), now)
  writeFileSync(path, 'tampered after finalization')
  const actual = await vi.importActual<typeof import('../src/release-evidence')>('../src/release-evidence')
  vi.mocked(recheckReleaseEvidence).mockImplementation(actual.recheckReleaseEvidence)
  return { final, sql }
}
const durableCircuit = (sql: ReturnType<typeof getDb>['$client']) =>
  (sql.prepare('SELECT circuit_reason FROM release_control WHERE id=1').get() as { circuit_reason: string | null }).circuit_reason
const failureAudits = (sql: ReturnType<typeof getDb>['$client'], reason: string) =>
  (sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE kind='request-failure' AND json_extract(payload,'$.reason')=? AND created_at=?").get(reason, now) as { n: number }).n

it('keeps the screenshot circuit latched and audited once after a refused closure rolls back', async () => {
  const other = 'close-circuit-other'
  await setup(other, false)
  const id = 'close-circuit', { sql } = await tamperedFinal(id)
  expect(() => closeTask({ taskId: id, status: 'done', summary: 'Verified release' })).toThrow(/截圖/)
  // Held in this process at once, before the rollback's replay lands.
  expect(releaseStore().control().circuitReason).toBe('invariant:retained_evidence_changed')
  await settle()
  // Durable: a restarted daemon reads it from the table, and the one failure is recorded once.
  expect(durableCircuit(sql)).toBe('invariant:retained_evidence_changed')
  expect(failureAudits(sql, 'retained_evidence_changed')).toBe(1)
  expect(task(id).status).toBe('in_progress')
  // Every other release is held too.
  expect(() => releaseStore().scope(other, 1)).toThrow(/暫停/)
})

it('latches the circuit once when the engine route of a final result meets a changed screenshot', async () => {
  const id = 'route-circuit', { final, sql } = await tamperedFinal(id)
  // The engine committed the result; routing it re-runs the shared completion boundary.
  getDb().update(taskNodeVisits).set({ routedAt: null }).where(eq(taskNodeVisits.id, final.visitId)).run()
  pump(id)
  await settle()
  expect(durableCircuit(sql)).toBe('invariant:retained_evidence_changed')
  expect(failureAudits(sql, 'retained_evidence_changed')).toBe(1)
  expect(task(id).status).toBe('in_progress')
  expect(linear.mutations).toBe(0)
})

it('latches the circuit when the original issue link changes at the completion boundary, also through closure', async () => {
  const id = 'close-source', { final, sql } = await committedFinalThenRestart(id, false)
  now -= 300001
  getDb().update(taskNodeVisits).set({ status: 'done', routedAt: now, completedAt: now }).where(eq(taskNodeVisits.id, final.visitId)).run()
  sql.prepare("INSERT INTO external_links(id,source,external_id,outcome,task_id,created_at,updated_at) VALUES(?,'linear',?,'task',?,?,?)").run('foreign-source-link', 'unexpected-issue', id, now, now)
  expect(() => closeTask({ taskId: id, status: 'done', summary: 'Verified release' })).toThrow(/議題關聯已變更/)
  await settle()
  expect(durableCircuit(sql)).toBe('invariant:original_issue_link_changed')
  expect(failureAudits(sql, 'original_issue_link_changed')).toBe(1)
  // Further checks while held report the hold and add nothing.
  expect(releaseCompletionBlocker(id)).not.toBeNull()
  expect(failureAudits(sql, 'original_issue_link_changed')).toBe(1)
})

it('never latches for a canceled closure or an unknown screenshot id', async () => {
  const id = 'close-ordinary', { sql } = await tamperedFinal(id)
  vi.mocked(recheckReleaseEvidence).mockImplementation((value: string) => (linear.evidence.get(value) ?? { id: value, sha256: 'e'.repeat(64) }) as never)
  const actual = await vi.importActual<typeof import('../src/release-evidence')>('../src/release-evidence')
  expect(() => actual.recheckReleaseEvidence('no-such-image', id)).toThrow()
  closeTask({ taskId: id, status: 'canceled', summary: 'No longer needed' })
  await settle()
  expect(durableCircuit(sql)).toBeNull()
})

const completedMarkers = (sql: ReturnType<typeof getDb>['$client'], lifecycleId: string) =>
  (sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE lifecycle_id=? AND kind='task-completed'").get(lifecycleId) as { n: number }).n

it.each([false, true])('commits End and task completion together, so a failed final task write leaves both open and the next pump completes once (aged readback: %s)', async (aged) => {
  const id = `end-task-atomic-${aged}`
  const { final, output, sql, lifecycle, snapshot, before } = await committedFinalThenRestart(id)
  now -= 300001
  emittedUnmarked(id, final.visitId, output, true)
  // A real fault at the engine's final task write, after End's own write in the same settlement.
  sql.exec(`CREATE TRIGGER interrupt_task_close BEFORE UPDATE OF status ON tasks
    WHEN NEW.id='${id}' AND NEW.status='done'
    BEGIN SELECT RAISE(ABORT, 'task_close_interrupted'); END`)
  expect(() => pump(id)).toThrow('task_close_interrupted')
  expect(visit(`${id}-end-visit`)).toMatchObject({ status: 'active', completedAt: null })
  expect(task(id).status).toBe('in_progress')
  expect(completedMarkers(sql, lifecycle.id)).toBe(0)
  sql.exec('DROP TRIGGER interrupt_task_close')
  if (aged) now += 300001
  pump(id)
  await settle()
  expect(linear.mutations).toBe(0)
  // One readback is two issue reads (scope, then state); a fresh one needs none.
  expect(linear.issue.mock.calls.length).toBe(aged ? 2 : 0)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE lifecycle_id=? AND kind='completion-readback-refreshed'").get(lifecycle.id)).toEqual({ n: aged ? 1 : 0 })
  expect(task(id).status).toBe('done')
  expect(visit(`${id}-end-visit`).status).toBe('done')
  expect(completedMarkers(sql, lifecycle.id)).toBe(1)
  expect(sql.prepare('SELECT COUNT(*) AS n FROM workflow_tokens WHERE source_visit_id=?').get(final.visitId)).toEqual({ n: 1 })
  expect(snapshot()).toEqual(before)
})

/** What the earlier, non-atomic engine left: End committed done and routed, the task write lost. */
async function settledEndTaskOpen(id: string) {
  const fixture = await committedFinalThenRestart(id)
  emittedUnmarked(id, fixture.final.visitId, fixture.output, true)
  getDb().update(taskNodeVisits).set({ routedAt: now }).where(eq(taskNodeVisits.id, fixture.final.visitId)).run()
  getDb().update(taskNodeVisits).set({ status: 'done', completedAt: now, routedAt: now }).where(eq(taskNodeVisits.id, `${id}-end-visit`)).run()
  expect(task(id).status).toBe('in_progress')
  return fixture
}

it('completes a task an earlier commit left open behind a settled End, re-reading the aged readback once and writing nothing', async () => {
  const id = 'end-settled-task-open', { sql, lifecycle, snapshot, before } = await settledEndTaskOpen(id)
  const endCompletedAt = visit(`${id}-end-visit`).completedAt
  pump(id)
  await settle()
  // One readback: the issue's scope, then its state.
  expect(linear.issue).toHaveBeenCalledTimes(2)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE lifecycle_id=? AND kind='completion-readback-refreshed'").get(lifecycle.id)).toEqual({ n: 1 })
  expect(linear.mutations).toBe(0)
  for (const write of [linear.createComment, linear.complete, linear.upload]) expect(write).not.toHaveBeenCalled()
  expect(task(id).status).toBe('done')
  expect(visit(`${id}-end-visit`)).toMatchObject({ status: 'done', mergeHandoffReason: null, completedAt: endCompletedAt })
  expect(completedMarkers(sql, lifecycle.id)).toBe(1)
  expect(snapshot()).toEqual(before)
  pump(id)
  await settle()
  expect(linear.issue).toHaveBeenCalledTimes(2)
  expect(completedMarkers(sql, lifecycle.id)).toBe(1)
})

it('keeps a task behind a settled End open with a visible reason when the issue was reopened, and never reads past a held task', async () => {
  const id = 'end-settled-reopened', { sql, lifecycle } = await settledEndTaskOpen(id)
  linear.state = 'started'
  pump(id)
  await settle()
  expect(linear.mutations).toBe(0)
  expect(task(id).status).toBe('in_progress')
  expect(visit(`${id}-end-visit`).mergeHandoffReason).toMatch(/尚未回讀確認/)
  expect(completedMarkers(sql, lifecycle.id)).toBe(0)
  getDb().update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, id)).run()

  const held = 'end-settled-held'
  await settledEndTaskOpen(held)
  getDb().update(tasks).set({ escalation: { reason: 'operator_hold' } as never }).where(eq(tasks.id, held)).run()
  pump(held)
  await settle()
  expect(linear.issue.mock.calls.filter(([issueId]) => String(issueId).startsWith(held))).toEqual([])
  expect(task(held).status).toBe('in_progress')
  getDb().update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, held)).run()
})

/** Every release check passed with End reached and active: the state every completion path closes from. */
async function completableRelease(id: string) {
  const fixture = await committedFinalThenRestart(id)
  now -= 300001
  emittedUnmarked(id, fixture.final.visitId, fixture.output, true)
  getDb().update(taskNodeVisits).set({ routedAt: now }).where(eq(taskNodeVisits.id, fixture.final.visitId)).run()
  expect(releaseCompletionBlocker(id)).toBeNull()
  return fixture
}
async function followUpChat(id: string) {
  getDb().insert(conversations).values({ id, title: 'Follow up', taskId: id, createdAt: now, updatedAt: now }).run()
  await runChatTurn({ conversationId: id, content: 'Please continue with my follow-up' })
  expect(task(id).status).toBe('in_progress')
}

const completionExits: Array<[string, (id: string) => void | Promise<void>]> = [
  ['End', async (id) => { now += 300001; pump(id); await settle() }],
  ['task.close', (id) => void closeTask({ taskId: id, status: 'done', summary: 'All required release checks passed' })],
  ['taskClosure', (id) => void closeTask({ taskId: id, status: 'done', summary: 'All required release checks passed' }, `${id}-end-visit`)],
  ['task.update', (id) => void taskHandlers['task.update']({ id, status: 'done' })],
]
it.each(completionExits)('never re-closes a release task completed through %s and reopened by a follow-up chat', async (via, complete) => {
  const id = `completed-${via.replace('.', '-')}-reopened`, { sql, lifecycle } = await completableRelease(id)
  await complete(id)
  expect(task(id).status).toBe('done')
  expect(completedMarkers(sql, lifecycle.id)).toBe(1)
  await followUpChat(id)
  linear.issue.mockClear()
  now += 300001
  pump(id)
  await settle()
  expect(linear.issue).not.toHaveBeenCalled()
  expect(linear.mutations).toBe(0)
  expect(task(id).status).toBe('in_progress')
  expect(completedMarkers(sql, lifecycle.id)).toBe(1)
  getDb().update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, id)).run()
})

it('recovers a settled-End split even when the task was completed and reopened before that End arrived', async () => {
  const id = 'end-settled-after-earlier-completion', { sql, lifecycle } = await settledEndTaskOpen(id)
  // A completion before this End arrived says nothing about this End.
  releaseStore().audit('task-completed', lifecycle.id, { via: 'update', endVisitIds: [], generation: lifecycle.generation })
  sql.prepare("UPDATE release_audit SET created_at=? WHERE lifecycle_id=? AND kind='task-completed'").run(visit(`${id}-end-visit`).arrivedAt - 1, lifecycle.id)
  pump(id)
  await settle()
  expect(linear.issue).toHaveBeenCalledTimes(2)
  expect(linear.mutations).toBe(0)
  expect(task(id).status).toBe('done')
  expect(completedMarkers(sql, lifecycle.id)).toBe(2)
})
