// @vitest-environment node
// Moved from core's deployment-watch-routing.test.ts: the serial merge-evidence handoff Deploy Watch reads back.
import './extension'
import { registerProjectProvider } from '@atelier-test/project-provider'
import { registerExtension, resetExtensionsForTest, type ExtensionHooks } from '@atelier-main/extensions/registry'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { HUMAN_MERGE_WATCH_HASH, HUMAN_MERGE_WATCH_SCRIPT, registerHumanMergeWatch } from '@atelier-test/human-merge-watch'
import { APPROVED_ANCHOR, APPROVED_RULE, registerReleasePolicy, RELEASE_POLICY, RELEASE_ROLES, releaseGraphDigest } from './release-policy'
import { eq } from 'drizzle-orm'
import { initDb, getDb } from '@atelier-main/db'
import { tasks, taskNodeVisits, taskStageRecords, workflowNodes, workflows, workflowTokens } from '@atelier-main/db/schema'
import { readDeploymentClaim } from '@atelier-main/deployment-watch-routing'
import { recordReleaseMergeHandoff } from '../src/release-evidence'
const root = mkdtempSync(join(tmpdir(), 'release-merge-handoff-'))
const old = process.env.ATELIER_DATA
beforeAll(() => { process.env.ATELIER_DATA = root; initDb() })
beforeEach(() => { getDb().$client.prepare("UPDATE deployment_watch_control SET mode='shadow',generation=0,circuits='{}' WHERE id=1").run() })
afterAll(() => { if (old === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = old; rmSync(root, {recursive:true,force:true}) })
function previewHandoff(id: string, { between = 'Preview UAT', watchScript = HUMAN_MERGE_WATCH_SCRIPT } = {}) {
  const db = getDb(), head = 'e'.repeat(40)
  const handoff = { decision: 'frontend_preview', reviewedCommitSha: head, pushedCommitSha: head, mergeStatus: 'awaiting_user_approval',
    pullRequestUrl: 'https://github.com/acmecorp/painted-studio/pull/10', deploymentTargets: [{ provider: 'vercel', label: 'Production', url: 'https://example.com/' }], requiresUat: true }
  db.insert(workflows).values({ id, name: id, createdAt: 1, updatedAt: 1 }).run()
  db.insert(tasks).values({ id, title: id, workflowId: id, status: 'in_progress', createdAt: 1, updatedAt: 1 }).run()
  db.insert(workflowNodes).values([
    { id: id + '-review', workflowId: id, name: 'Review', kind: 'stage', assigneeType: 'codex', createdAt: 1, updatedAt: 1 },
    { id: id + '-between', workflowId: id, name: between, kind: 'stage', assigneeType: 'codex', createdAt: 1, updatedAt: 1 },
    { id: id + '-gate', workflowId: id, name: 'Sam 預覽與合併', kind: 'stage', assigneeType: 'human', createdAt: 1, updatedAt: 1 },
    { id, workflowId: id, name: 'Deploy Watch', kind: 'stage', assigneeType: 'script', role: 'repository-deployment', scriptSource: watchScript, createdAt: 1, updatedAt: 1 }
  ]).run()
  db.insert(taskNodeVisits).values([
    { id: id + '-review', taskId: id, nodeId: id + '-review', status: 'done', arrivedAt: 1, createdAt: 1 },
    { id: id + '-between', taskId: id, nodeId: id + '-between', status: 'done', arrivedAt: 2, createdAt: 2 },
    { id: id + '-gate', taskId: id, nodeId: id + '-gate', status: 'done', arrivedAt: 5, createdAt: 5 },
    { id, taskId: id, nodeId: id, arrivedAt: 6, createdAt: 6 }
  ]).run()
  db.insert(taskStageRecords).values([
    { id: id + '-review-record', taskId: id, nodeId: id + '-review', visitId: id + '-review', status: 'done', output: handoff, createdAt: 1, completedAt: 2 },
    { id: id + '-agent-record', taskId: id, nodeId: id + '-between', visitId: id + '-between', status: 'done', output: { condition: 'needs_changes' }, createdAt: 3, completedAt: 3 },
    { id: id + '-human-record', taskId: id, nodeId: id + '-between', visitId: id + '-between', status: 'done', output: { condition: 'approved' }, decidedBy: 'human', createdAt: 4, completedAt: 4 },
    { id: id + '-gate-record', taskId: id, nodeId: id + '-gate', visitId: id + '-gate', status: 'done', output: { condition: 'merged' }, decidedBy: 'human', createdAt: 5, completedAt: 5 }
  ]).run()
  db.insert(workflowTokens).values([
    { id: id + '-t1', fromNodeId: id + '-review', toNodeId: id + '-between', sourceVisitId: id + '-review', consumedByVisitId: id + '-between', payload: handoff },
    { id: id + '-t2', fromNodeId: id + '-between', toNodeId: id + '-gate', sourceVisitId: id + '-between', consumedByVisitId: id + '-gate', payload: { condition: 'approved' } },
    { id: id + '-t3', fromNodeId: id + '-gate', toNodeId: id, sourceVisitId: id + '-gate', consumedByVisitId: id, payload: { condition: 'merged' } }
  ].map(token => ({ ...token, taskId: id, edgeId: token.id, sourceKey: token.id, status: 'consumed' as const, createdAt: 5 }))).run()
  return handoff
}

function withOnly(register: ((hooks: ExtensionHooks) => void) | null, run: () => void) {
  resetExtensionsForTest()
  try {
    if (register) registerExtension({ id: 'other', version: '1.0.0', source: 'installed' }, register)
    run()
  } finally { resetExtensionsForTest(); registerProjectProvider(); registerHumanMergeWatch(); registerReleasePolicy() }
}

it('accepts exactly one receipt-bound serial merge stage and rejects tampering or extra inputs', async () => {
    const id = 'serial-merge', db = getDb()
  previewHandoff(id)
  const mergeId = id + '-merge-evidence'
  db.insert(workflowNodes).values({ id: mergeId, workflowId: id, name: '合併證據與修正回報', kind: 'stage', assigneeType: 'codex', role: RELEASE_ROLES.merge, createdAt: 1, updatedAt: 1 }).run()
  db.insert(taskNodeVisits).values({ id: mergeId, taskId: id, nodeId: mergeId, status: 'active', arrivedAt: 6, createdAt: 6 }).run()
  db.update(workflowTokens).set({ consumedByVisitId: mergeId, toNodeId: mergeId }).where(eq(workflowTokens.id, id + '-t3')).run()
  const digest = releaseGraphDigest(db.$client, id)
  db.$client.prepare('INSERT INTO workflow_replacements(old_workflow_id,new_workflow_id,policy,project_id,before_digest,after_digest,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?,?,1)').run('old-' + id, id, RELEASE_POLICY, 'shop', digest, digest, '{}', '{}')
  const before = readDeploymentClaim(mergeId)
  expect(before?.humanMergeApproved).toBe(true)
  for (const value of [Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1, '1' as unknown as number]) {
    expect(() => recordReleaseMergeHandoff(mergeId, 'lifecycle', value)).toThrow()
  }
  expect(() => recordReleaseMergeHandoff(mergeId, 'x'.repeat(201), 1)).toThrow()
  const receiptId = recordReleaseMergeHandoff(mergeId, 'lifecycle', 1)
  expect(recordReleaseMergeHandoff(mergeId, 'lifecycle', 1)).toBe(receiptId)
  const output = { decision: 'verified', summary: 'Confirmed', receiptId }
  db.update(taskNodeVisits).set({ status: 'done' }).where(eq(taskNodeVisits.id, mergeId)).run()
  db.insert(taskStageRecords).values({ id: mergeId + '-record', taskId: id, nodeId: mergeId, visitId: mergeId, status: 'done', output, createdAt: 6, completedAt: 7 }).run()
  db.insert(workflowTokens).values({ id: id + '-t4', taskId: id, edgeId: id + '-t4', fromNodeId: mergeId, toNodeId: id, sourceVisitId: mergeId, sourceKey: mergeId, status: 'consumed', consumedByVisitId: id, payload: output, createdAt: 7 }).run()
  expect(readDeploymentClaim(id)?.recordIds).toEqual([...before!.recordIds, mergeId + '-record'])
  const { releaseRoleForVisit, releaseReplacement, unservedReplacement } = await import('@atelier-main/workflow-replacement')
  const { releaseOwned, releaseStageBlocker: stageBlocker } = await import('../src/release-runtime')
  withOnly(hooks => hooks.humanMergeWatchHashes([HUMAN_MERGE_WATCH_HASH]), () => {
    // Nothing is enrolled without its policy, and a pinned release graph then grants and accepts nothing.
    expect([releaseReplacement(id), releaseRoleForVisit(mergeId), releaseOwned(id), unservedReplacement(id)]).toEqual([null, null, false, true])
    expect([readDeploymentClaim(id), readDeploymentClaim(mergeId)]).toEqual([null, null])
    expect(() => recordReleaseMergeHandoff(mergeId, 'lifecycle', 1)).toThrow()
    expect(stageBlocker(id, mergeId, mergeId + '-record', output)).toContain('擴充未載入')
  })
  db.$client.prepare("UPDATE release_merge_handoffs SET pr_set_digest='forged' WHERE id=?").run(receiptId)
  expect(readDeploymentClaim(id)).toBeNull()
  db.$client.prepare('UPDATE release_merge_handoffs SET pr_set_digest=? WHERE id=?').run((await import('@atelier-main/deployment-watch-routing')).releasePrSetDigest(before!.review), receiptId)
  db.insert(workflowTokens).values({ id: id + '-extra', taskId: id, edgeId: 'extra', fromNodeId: mergeId, toNodeId: id, sourceVisitId: mergeId, sourceKey: 'extra', status: 'consumed', consumedByVisitId: id, payload: output, createdAt: 7 }).run()
  expect(readDeploymentClaim(id)).toBeNull()
  db.delete(workflowTokens).where(eq(workflowTokens.id, id + '-extra')).run()
  db.$client.prepare('UPDATE release_control SET generation=generation+1 WHERE id=1').run()
  expect(readDeploymentClaim(id)).toBeNull()
  db.$client.prepare('UPDATE release_control SET generation=generation-1 WHERE id=1').run()
  db.update(workflowNodes).set({ goal: 'changed after evidence' }).where(eq(workflowNodes.id, mergeId)).run()
  expect(readDeploymentClaim(id)).toBeNull()
  expect(readDeploymentClaim(mergeId)).toBeNull()
})

it('preserves historical merge receipt identity through an exact approved insertion and rejects other edits', async () => {
    const id = 'serial-approved-rule', db = getDb(), sql = db.$client
  previewHandoff(id)
  const mergeId = id + '-merge-evidence', devId = id + '-dev'
  db.insert(workflowNodes).values([
    { id: mergeId, workflowId: id, name: '合併證據與修正回報', kind: 'stage', assigneeType: 'codex', role: RELEASE_ROLES.merge, createdAt: 1, updatedAt: 1 },
    { id: devId, workflowId: id, name: 'Dev', kind: 'stage', assigneeType: 'codex', goal: `${APPROVED_ANCHOR} ${APPROVED_RULE}`, createdAt: 1, updatedAt: 1 }
  ]).run()
  // Reconstruct the persisted pre-repair graph and pin its historical identity.
  sql.prepare('UPDATE workflow_nodes SET goal=replace(goal,?,?) WHERE id=?').run(` ${APPROVED_RULE}`, '', devId)
  db.insert(taskNodeVisits).values({ id: mergeId, taskId: id, nodeId: mergeId, status: 'active', arrivedAt: 6, createdAt: 6 }).run()
  db.update(workflowTokens).set({ consumedByVisitId: mergeId, toNodeId: mergeId }).where(eq(workflowTokens.id, id + '-t3')).run()
  const digest = releaseGraphDigest(sql, id)
  const snapshot = JSON.stringify({ nodes: sql.prepare('SELECT * FROM workflow_nodes WHERE workflow_id=?').all(id), edges: sql.prepare('SELECT * FROM workflow_edges WHERE workflow_id=?').all(id) })
  sql.prepare('INSERT INTO workflow_replacements(old_workflow_id,new_workflow_id,policy,project_id,before_digest,after_digest,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?,?,1)').run('old-' + id, id, RELEASE_POLICY, 'shop', digest, digest, '{}', snapshot)
  const claim = readDeploymentClaim(mergeId)
  expect(claim?.humanMergeApproved).toBe(true)
  const receiptId = recordReleaseMergeHandoff(mergeId, 'lifecycle', 1)
  const receipt = sql.prepare('SELECT * FROM release_merge_handoffs WHERE id=?').get(receiptId)
  // The approved rule at its anchor is the one change that keeps the receipt identity.
  sql.prepare('UPDATE workflow_nodes SET goal=? WHERE id=?').run(`${APPROVED_ANCHOR} ${APPROVED_RULE}`, devId)
  expect(releaseGraphDigest(sql, id)).not.toBe(digest)
  expect(readDeploymentClaim(mergeId)).toEqual(claim)
  expect(recordReleaseMergeHandoff(mergeId, 'lifecycle', 1)).toBe(receiptId)
  expect(sql.prepare('SELECT * FROM release_merge_handoffs WHERE id=?').get(receiptId)).toEqual(receipt)
  expect(sql.prepare('SELECT graph_digest FROM release_merge_handoffs WHERE id=?').get(receiptId)).toEqual({ graph_digest: digest })
  const output = { decision: 'verified', summary: 'Confirmed', receiptId }
  db.update(taskNodeVisits).set({ status: 'done' }).where(eq(taskNodeVisits.id, mergeId)).run()
  db.insert(taskStageRecords).values({ id: mergeId + '-record', taskId: id, nodeId: mergeId, visitId: mergeId, status: 'done', output, createdAt: 6, completedAt: 7 }).run()
  db.insert(workflowTokens).values({ id: id + '-t4', taskId: id, edgeId: id + '-t4', fromNodeId: mergeId, toNodeId: id, sourceVisitId: mergeId, sourceKey: mergeId, status: 'consumed', consumedByVisitId: id, payload: output, createdAt: 7 }).run()
  expect(readDeploymentClaim(id)?.recordIds).toEqual([...claim!.recordIds, mergeId + '-record'])
  sql.prepare("UPDATE workflow_nodes SET goal=goal || ' Unauthorized change.' WHERE id=?").run(devId)
  expect(readDeploymentClaim(mergeId)).toBeNull()
  expect(readDeploymentClaim(id)).toBeNull()
  expect(() => recordReleaseMergeHandoff(mergeId, 'lifecycle', 1)).toThrow()
})

it.each(['active', 'done-unrouted pending signal', 'done-unrouted consumed signal', 'routed'] as const)('keeps a merge-evidence handoff (%s) usable downstream after an authorized pause and reactivation, re-attested without rewriting or repeating its notice', async (visitState) => {
  const { migrateReleaseLifecycle } = await import('@atelier-main/db/release-lifecycle')
  const { migrateReleaseRuntime } = await import('@atelier-main/db/release-runtime')
  const { migrateReleaseEvidence } = await import('@atelier-main/db/release-evidence')
    const { ReleaseLifecycleStore } = await import('../src/release-lifecycle-store')
  const { executeReleaseEffect } = await import('../src/release-effects')
  const { releaseStageBlocker } = await import('../src/release-runtime')
  const { reattestRelease, recoverReleaseRoute } = await import('../src/release-route-recovery')
  const { agentDir } = await import('@atelier-main/paths')
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const id = `merge-mode-cycle-${visitState.replace(/ /g, '-')}`, db = getDb(), sql = db.$client
  for (const migrate of [migrateReleaseLifecycle, migrateReleaseRuntime, migrateReleaseEvidence]) migrate(sql)
  previewHandoff(id)
  const mergeId = id + '-merge-evidence'
  db.insert(workflowNodes).values({ id: mergeId, workflowId: id, name: '合併證據與修正回報', kind: 'stage', assigneeType: 'codex', role: RELEASE_ROLES.merge, createdAt: 1, updatedAt: 1 }).run()
  db.insert(taskNodeVisits).values({ id: mergeId, taskId: id, nodeId: mergeId, status: 'active', arrivedAt: 6, createdAt: 6 }).run()
  db.update(workflowTokens).set({ consumedByVisitId: mergeId, toNodeId: mergeId }).where(eq(workflowTokens.id, id + '-t3')).run()
  const digest = releaseGraphDigest(sql, id)
  sql.prepare("INSERT INTO workflow_replacements(old_workflow_id,new_workflow_id,policy,mode,project_id,before_digest,after_digest,before_json,after_json,created_at) VALUES(?,?,?,'active',?,?,?,?,?,1)").run('old-' + id, id, RELEASE_POLICY, 'shop', digest, digest, '{}', '{}')
  sql.prepare("UPDATE release_control SET mode='active',circuit_reason=NULL,cooldown_until=0,failures='[]',recovery_required=0 WHERE id=1").run()
  const store = new ReleaseLifecycleStore(sql)
  const subject = { taskId: id, workflowId: id, reviewVisitId: id + '-review', humanVisitId: id + '-gate', subjectDigest: 'd'.repeat(64), sourceIssue: { none: 'No original issue' }, versionParts: [{ canonicalRepo: 'github.com/acmecorp/painted-studio', commit: 'e'.repeat(40) }] }
  const lifecycle = store.enroll(subject)
  store.setProof(id, 1, 'merge', { subjectDigest: subject.subjectDigest })
  const bytes = Buffer.from('merge screenshot'), dir = join(agentDir(), 'outputs', 'release-evidence', id), path = join(dir, 'image.png')
  mkdirSync(dir, { recursive: true }); writeFileSync(path, bytes)
  const sha256 = createHash('sha256').update(bytes).digest('hex'), evidenceId = id + '-image'
  sql.prepare('INSERT INTO release_evidence_assets VALUES(?,?,?,?,?,?,?,?)').run(evidenceId, id, 'preview', 'preview-record', id + '-review-record', JSON.stringify({ id: evidenceId, taskId: id, path, sha256, bytes: bytes.length }), 'm'.repeat(64), 1)
  store.registerEvidence({ id: evidenceId, taskId: id, generation: 1, visitId: 'preview', subjectDigest: subject.subjectDigest, path, sha256, mime: 'image/png', bytes: bytes.length, width: 1, height: 1, capturedAt: new Date().toISOString(), environment: 'preview', scenario: 'Merge', sourceUrl: 'https://example.com', redaction: 'No secrets', relevance: 'Merged change', versionParts: subject.versionParts })
  for (const [kind, logicalKey, payload] of [['image_upload', evidenceId, { evidenceId }], ['merged_notice', 'merged', { body: '已修正並合併。', evidenceIds: [evidenceId] }]] as const)
    expect((await executeReleaseEffect({ taskId: id, generation: 1, kind, logicalKey, payload: payload as Record<string, unknown>, current: () => {} })).state).toBe('confirmed')
  const receiptId = recordReleaseMergeHandoff(mergeId, lifecycle.id, 1)
  const output = { decision: 'verified', summary: 'Confirmed', receiptId }
  db.insert(taskStageRecords).values({ id: mergeId + '-record', taskId: id, nodeId: mergeId, visitId: mergeId, status: 'done', output, createdAt: 6, completedAt: 7 }).run()
  // The engine's finishVisit commit, with the daemon stopping before routeFinishedVisit.
  if (visitState !== 'active') db.update(taskNodeVisits).set({ status: 'done', output, completedAt: 7, routedAt: visitState === 'routed' ? 8 : null }).where(eq(taskNodeVisits.id, mergeId)).run()
  // Signals already on the wire to Deploy Watch (the crash window after emission, or fully routed history).
  if (visitState !== 'active') db.insert(workflowTokens).values({ id: id + '-t4', taskId: id, edgeId: id + '-t4', fromNodeId: mergeId, toNodeId: id, sourceVisitId: mergeId, sourceKey: mergeId, status: 'consumed', consumedByVisitId: id, payload: output, createdAt: 7 }).run()
  expect(releaseStageBlocker(id, mergeId, mergeId + '-record', output)).toBeNull()
  expect(recoverReleaseRoute(id, mergeId)).toBe(false)
  const claimBefore = visitState === 'active' ? null : readDeploymentClaim(id)
  if (visitState !== 'active') expect(claimBefore?.humanMergeApproved).toBe(true)
  if (visitState === 'done-unrouted pending signal') db.update(workflowTokens).set({ status: 'pending', consumedByVisitId: null }).where(eq(workflowTokens.id, id + '-t4')).run()
  const effects = () => sql.prepare('SELECT id,state,payload_hash FROM release_effects WHERE lifecycle_id=? ORDER BY id').all(lifecycle.id)
  const history = () => ({
    records: sql.prepare('SELECT id,status,output FROM task_stage_records WHERE visit_id=? ORDER BY id').all(mergeId),
    visit: sql.prepare('SELECT status,output,routed_at FROM task_node_visits WHERE id=?').get(mergeId),
    tokens: sql.prepare('SELECT id,payload FROM workflow_tokens WHERE source_visit_id=? ORDER BY id').all(mergeId),
    handoffs: sql.prepare('SELECT id FROM release_merge_handoffs WHERE lifecycle_id=?').all(lifecycle.id),
  })
  const before = { effects: effects(), history: history() }
  store.setMode(store.control().generation, 'off', 'operator-pause')
  expect(reattestRelease(id)).toBe(false)
  store.setMode(store.control().generation, 'active', 'verified-reactivation')
  // The old authority is invalid everywhere until the lifecycle is re-read under the current mode.
  expect(releaseStageBlocker(id, mergeId, mergeId + '-record', output)).toMatch(/換代/)
  if (visitState === 'done-unrouted pending signal') db.update(workflowTokens).set({ status: 'consumed', consumedByVisitId: id }).where(eq(workflowTokens.id, id + '-t4')).run()
  if (visitState !== 'active') expect(readDeploymentClaim(id)).toBeNull()
  // A changed screenshot stops it (and latches the circuit) instead of restoring authority.
  writeFileSync(path, 'changed after the notice')
  expect(reattestRelease(id)).toBe(false)
  expect(store.control().circuitReason).toMatch(/^invariant:/)
  writeFileSync(path, bytes)
  sql.prepare("UPDATE release_control SET circuit_reason=NULL,failures='[]',cooldown_until=0 WHERE id=1").run()
  expect(reattestRelease(id)).toBe(true)
  expect(releaseStageBlocker(id, mergeId, mergeId + '-record', output)).toBeNull()
  // Deploy Watch reads the same causal chain it read before: same records, same signals.
  if (visitState !== 'active') expect(readDeploymentClaim(id)).toEqual(claimBefore)
  expect(reattestRelease(id)).toBe(false)
  expect(recoverReleaseRoute(id, mergeId)).toBe(false)
  expect({ effects: effects(), history: history() }).toEqual(before)
})
