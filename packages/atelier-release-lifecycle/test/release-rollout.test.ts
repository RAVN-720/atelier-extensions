// @vitest-environment node
import './extension'
import { registerHumanMergeWatch } from '@atelier-test/human-merge-watch'
import { installReleaseGraphs, registerReleasePolicy, RELEASE_PROJECT, RELEASE_SOURCES, releaseGraphDigest, releaseMappings, seedReleaseSources, withApprovedRule } from './release-policy'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
vi.mock('@atelier-main/running-commit', () => ({ resolveRunningCommit: () => 'a'.repeat(40) }))
import { initDb, getDb } from '@atelier-main/db'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { assertReleasePolicy } from '../src/release-runtime'
import { agentDir } from '@atelier-main/paths'
import { readReleaseRolloutArtifact, captureReleaseShadowSample, setReleaseRolloutMode, repairReleaseCircuit, repairReleaseEffect } from '../src/release-rollout'
import { getReleaseLifecycleStore } from '../src/release-lifecycle-store'
import { readDeploymentClaim, deploymentTargetDigest } from '@atelier-main/deployment-watch-routing'
import { deploymentReceipt } from '@atelier-main/deployment-watch-control'
const operatorToken = 'f'.repeat(64), oldOperator = process.env.ATELIER_RELEASE_OPERATOR_TOKEN
const root = mkdtempSync(join(tmpdir(), 'release-rollout-')), old = process.env.ATELIER_DATA
beforeAll(() => { process.env.ATELIER_RELEASE_OPERATOR_TOKEN = operatorToken; process.env.ATELIER_DATA = root; initDb(); mkdirSync(join(agentDir(), 'outputs'), { recursive: true }) })
afterAll(() => { if (oldOperator === undefined) delete process.env.ATELIER_RELEASE_OPERATOR_TOKEN; else process.env.ATELIER_RELEASE_OPERATOR_TOKEN = oldOperator; if (old === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = old; rmSync(root, { recursive: true, force: true }) })
const snake = (name: string) => name.replace(/[A-Z]/g, char => `_${char.toLowerCase()}`)
function insert(table: string, input: Record<string, unknown>) {
  const value = Object.fromEntries(Object.entries(input).map(([key, value]) => [snake(key), typeof value === 'boolean' ? Number(value) : value !== null && typeof value === 'object' ? JSON.stringify(value) : value]))
  const keys = Object.keys(value)
  getDb().$client.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...Object.values(value) as never[])
}
beforeEach(() => {
  const db = getDb().$client
  db.pragma('foreign_keys = OFF')
  for (const table of ['workflows','workflow_nodes','workflow_edges','workflow_project_links','workflow_replacements','workflow_replacement_audit','release_rollout_receipts','release_merge_handoffs','tasks','task_node_visits','task_stage_records','workflow_tokens','deployment_watch_receipts']) db.prepare(`DELETE FROM ${table}`).run()
  db.prepare("UPDATE release_control SET mode='shadow',generation=1,circuit_reason=NULL WHERE id=1").run()
  db.prepare('DELETE FROM projects WHERE id=?').run(RELEASE_PROJECT)
  migrateReleaseLifecycle(db); seedReleaseSources(db); installReleaseGraphs(db)
  db.pragma('foreign_keys = ON')
})
function file(name: string, value: unknown) { const path = join(agentDir(), 'outputs', name); writeFileSync(path, JSON.stringify(value)); return path }
function sample() {
  const source = RELEASE_SOURCES[0], db = getDb().$client
  insert('tasks', { id: 'sample', title: 'sample', workflowId: source.id, status: 'in_progress', createdAt: 1, updatedAt: 1 })
  const review = { decision: 'backend_ready', pullRequestUrl: 'https://github.com/team/repo/pull/1', reviewedCommitSha: 'b'.repeat(40), requiresUat: true, deploymentTargets: [] }
  for (const [id, name, output] of [['review', 'Review', review], ['human', 'Merge Previewed Frontend', { condition: 'merged' }], ['watch', 'Deploy Watch', {}]] as const) {
    insert('task_node_visits', { id, taskId: 'sample', nodeId: source.node(name), status: 'done', arrivedAt: 1, createdAt: 1 })
    insert('task_stage_records', { id: `${id}-record`, taskId: 'sample', nodeId: source.node(name), visitId: id, status: 'done', output, createdAt: 1, completedAt: 2 })
  }
  for (const [from, to, fromName, toName, payload] of [['review', 'human', 'Review', 'Merge Previewed Frontend', review], ['human', 'watch', 'Merge Previewed Frontend', 'Deploy Watch', { condition: 'merged' }]] as const) {
    insert('workflow_tokens', { id: `${from}-${to}`, taskId: 'sample', edgeId: source.edge(fromName, toName), fromNodeId: source.node(fromName), toNodeId: source.node(toName), sourceVisitId: from, sourceKey: from, status: 'consumed', consumedByVisitId: to, payload, createdAt: 2 })
  }
  const claim = readDeploymentClaim('watch')!
  const proof = { verified: true, commit: 'c'.repeat(40), targetDigest: deploymentTargetDigest(claim.review), recordIds: claim.recordIds, tokenIds: claim.tokenIds }
  const receiptId = deploymentReceipt('completion-proof', 'sample', 'watch', proof)
  db.prepare('UPDATE task_stage_records SET output=? WHERE id=?').run(JSON.stringify({ deploymentVerification: { ...proof, receiptId } }), 'watch-record')
  return captureReleaseShadowSample({ actor: 'local-operator', operatorToken, expectedGeneration: 1, sourceVisitId: 'watch' }).receiptId
}
function activation(sampleId: string) {
  const workflows = (getDb().$client.prepare('SELECT new_workflow_id,after_digest FROM workflow_replacements').all() as any[]).map(row => ({ id: row.new_workflow_id, digest: row.after_digest }))
  const artifacts = ['isolated_matrix','history_replay','security_inventory','safety_unknowns'].map(kind => {
    const path = file(`${kind}.json`, { kind, commitSha: 'a'.repeat(40), result: 'pass', workflows, checks: [{ name: 'fixture result', result: 'pass', evidence: 'isolated evidence' }], unresolved: [] })
    return { kind, path, sha256: readReleaseRolloutArtifact(path).sha256 }
  })
  return file('activate.json', { commitSha: 'a'.repeat(40), shadowSampleId: sampleId, artifacts })
}
/** The policy approved this goal change after both graphs were pinned; pins and receipts stay as they are. */
function approvedInsertion(db: ReturnType<typeof getDb>['$client']) {
  for (const node of db.prepare("SELECT id,goal FROM workflow_nodes WHERE kind='stage' AND goal IS NOT NULL AND workflow_id IN (SELECT old_workflow_id FROM workflow_replacements UNION SELECT new_workflow_id FROM workflow_replacements)").all() as Array<{ id: string; goal: string }>)
    db.prepare('UPDATE workflow_nodes SET goal=? WHERE id=?').run(withApprovedRule(node.goal), node.id)
}
const pins = (db: ReturnType<typeof getDb>['$client']) => releaseMappings(db).map(({ old_workflow_id, before_digest, after_digest, before_json, after_json }) => ({ old_workflow_id, before_digest, after_digest, before_json, after_json }))
it.each(['before activation', 'after activation'])('keeps actual rollout and runtime handlers usable when an approved goal change lands %s', timing => {
  const db = getDb().$client, pinned = pins(db)
  if (timing === 'before activation') approvedInsertion(db)
  const sampleId = sample(), path = activation(sampleId)
  expect(setReleaseRolloutMode({ actor: 'local-operator', operatorToken, expectedGeneration: 1, mode: 'active', evidencePath: path })).toMatchObject({ mode: 'active', generation: 2 })
  const receipts = db.prepare('SELECT * FROM release_rollout_receipts ORDER BY id').all()
  if (timing === 'after activation') approvedInsertion(db)
  expect(db.prepare('SELECT * FROM release_rollout_receipts ORDER BY id').all()).toEqual(receipts)
  expect(pins(db)).toEqual(pinned)
  const replacement = `${RELEASE_SOURCES[0].id}:release-v1`
  insert('tasks', { id: 'repaired-runtime', title: 'repaired runtime', workflowId: replacement, status: 'in_progress', createdAt: 1, updatedAt: 1 })
  expect(() => assertReleasePolicy('repaired-runtime')).not.toThrow()
  const activationProofs = db.prepare("SELECT payload FROM release_rollout_receipts WHERE kind='workflow_activation'").all() as Array<{ payload: string }>
  for (const row of activationProofs) {
    const proof = JSON.parse(row.payload)
    expect(db.prepare('SELECT after_digest FROM workflow_replacements WHERE new_workflow_id=?').get(proof.workflowId)).toEqual({ after_digest: proof.graphDigest })
    expect(releaseGraphDigest(db, proof.workflowId)).not.toBe(proof.graphDigest)
  }
  db.prepare("UPDATE workflow_nodes SET goal=goal || ' Unauthorized change.' WHERE workflow_id=? AND name='Review'").run(replacement)
  expect(() => assertReleasePolicy('repaired-runtime')).toThrow(/已變更/)
})
it('rejects an extra source edit when capturing a real shadow sample after an approved goal change', () => {
  const db = getDb().$client
  approvedInsertion(db)
  expect(sample()).toBeTruthy()
  db.prepare("UPDATE workflow_nodes SET goal=goal || ' Unauthorized change.' WHERE workflow_id=? AND name='Review'").run(RELEASE_SOURCES[0].id)
  expect(() => captureReleaseShadowSample({ actor: 'local-operator', operatorToken, expectedGeneration: 1, sourceVisitId: 'watch' })).toThrow(/唯一因果/)
})
it('requires a daemon-owned causal real sample; uploaded booleans never activate', () => {
  const path = activation('invented')
  expect(() => setReleaseRolloutMode({ actor: 'local-operator', operatorToken, expectedGeneration: 1, mode: 'active', evidencePath: path })).toThrow(/真實發布觀測/)
  expect(getReleaseLifecycleStore().control().mode).toBe('shadow')
  expect(() => captureReleaseShadowSample({ actor: 'local-operator', operatorToken, expectedGeneration: 1, sourceVisitId: 'missing' })).toThrow(/唯一因果/)
})
it('activates both exact revisions atomically and off fences core without rewriting existing task bindings', () => {
  const receiptId = sample(), path = activation(receiptId)
  expect(setReleaseRolloutMode({ actor: 'local-operator', operatorToken, expectedGeneration: 1, mode: 'active', evidencePath: path })).toMatchObject({ mode: 'active', generation: 2 })
  expect(getDb().$client.prepare("SELECT COUNT(*) AS n FROM workflow_replacements WHERE mode='active'").get()).toEqual({ n: 2 })
  expect(getDb().$client.prepare("SELECT workflow_id FROM tasks WHERE id='sample'").get()).toEqual({ workflow_id: RELEASE_SOURCES[0].id })
  const off = file('off.json', { reason: 'Canary invariant requires review.' })
  expect(setReleaseRolloutMode({ actor: 'local-operator', operatorToken, expectedGeneration: 2, mode: 'off', evidencePath: off })).toMatchObject({ mode: 'off', generation: 3 })
  expect(() => setReleaseRolloutMode({ actor: 'local-operator', operatorToken, expectedGeneration: 2, mode: 'active', evidencePath: path })).toThrow(/版本/)
})
it('rejects stage spoofing, malformed, huge and escaped evidence', () => {
  const path = file('valid.json', { reason: 'hold' })
  expect(() => setReleaseRolloutMode({ taskId: 'fake', visitId: 'fake', expectedGeneration: 1, mode: 'off', evidencePath: path })).toThrow()
  writeFileSync(path, '{{'); expect(() => readReleaseRolloutArtifact(path)).toThrow(/損毀/)
  writeFileSync(path, ' '.repeat(1024 * 1024 + 1)); expect(() => readReleaseRolloutArtifact(path)).toThrow(/大小/)
  const outside = join(root, 'outside.json'); writeFileSync(outside, '{}')
  const link = join(agentDir(), 'outputs', 'escape.json'); symlinkSync(outside, link)
  expect(() => readReleaseRolloutArtifact(link)).toThrow(/輸出目錄/)
})
it('rolls back every activation write when one graph changed', () => {
  const path = activation(sample())
  getDb().$client.prepare("UPDATE workflow_nodes SET goal='changed' WHERE workflow_id=? AND name='Review'").run(`${RELEASE_SOURCES[1].id}:release-v1`)
  expect(() => setReleaseRolloutMode({ actor: 'local-operator', operatorToken, expectedGeneration: 1, mode: 'active', evidencePath: path })).toThrow(/內容已變更/)
  expect(getReleaseLifecycleStore().control().mode).toBe('shadow')
  expect(getDb().$client.prepare("SELECT COUNT(*) AS n FROM workflow_replacements WHERE mode='active'").get()).toEqual({ n: 0 })
})

it('kill switch still fences the core when a workflow graph has been corrupted', () => {
  getDb().$client.prepare("UPDATE workflow_nodes SET goal='corrupt' WHERE workflow_id=?").run(`${RELEASE_SOURCES[0].id}:release-v1`)
  const path = file('kill-corruption.json', { reason: 'Graph invariant failed.' })
  expect(setReleaseRolloutMode({ actor: 'local-operator', operatorToken, expectedGeneration: 1, mode: 'off', evidencePath: path })).toMatchObject({ mode: 'off', generation: 2 })
})

it('does not accept a caller-supplied operator label without the configured secret', () => {
  const path = file('operator-off.json', { reason: 'hold' })
  expect(() => setReleaseRolloutMode({ actor: 'local-operator', expectedGeneration: 1, mode: 'off', evidencePath: path })).toThrow(/操作憑證/)
  expect(() => setReleaseRolloutMode({ actor: 'local-operator', operatorToken: '0'.repeat(64), expectedGeneration: 1, mode: 'off', evidencePath: path })).toThrow(/操作憑證/)
})
it('repairs a latched circuit only for the local operator with retained evidence and outside active mode', () => {
  const db = getDb().$client, store = getReleaseLifecycleStore()
  const evidence = join(agentDir(), 'outputs', 'circuit-repair.json')
  writeFileSync(evidence, JSON.stringify({ cause: 'Changed source link', repair: 'Link restored to the original issue', verification: 'Read back the issue scope' }))
  expect(() => repairReleaseCircuit({ actor: 'local-operator', operatorToken, expectedGeneration: 1, evidencePath: evidence })).toThrow(/沒有待修復/)
  db.prepare("UPDATE release_control SET circuit_reason='invariant:source_link_changed' WHERE id=1").run()
  expect(() => repairReleaseCircuit({ actor: 'local-operator', operatorToken: '0'.repeat(64), expectedGeneration: 1, evidencePath: evidence })).toThrow(/操作憑證/)
  expect(() => repairReleaseCircuit({ expectedGeneration: 1, evidencePath: evidence } as never)).toThrow(/本機操作者/)
  writeFileSync(join(agentDir(), 'outputs', 'circuit-empty.json'), JSON.stringify({ cause: 'x' }))
  expect(() => repairReleaseCircuit({ actor: 'local-operator', operatorToken, expectedGeneration: 1, evidencePath: join(agentDir(), 'outputs', 'circuit-empty.json') })).toThrow(/原因/)
  db.prepare("UPDATE release_control SET mode='active' WHERE id=1").run()
  expect(() => repairReleaseCircuit({ actor: 'local-operator', operatorToken, expectedGeneration: 1, evidencePath: evidence })).toThrow(/暫停或僅記錄/)
  db.prepare("UPDATE release_control SET mode='off' WHERE id=1").run()
  const result = repairReleaseCircuit({ actor: 'local-operator', operatorToken, expectedGeneration: 1, evidencePath: evidence })
  expect(result.generation).toBe(2)
  expect(store.control()).toMatchObject({ circuitReason: null, recoveryRequired: 1, mode: 'off' })
  expect(db.prepare("SELECT kind FROM release_rollout_receipts WHERE id=?").get(result.receiptId)).toEqual({ kind: 'circuit_repair' })
  expect(() => repairReleaseCircuit({ actor: 'local-operator', operatorToken, expectedGeneration: 1, evidencePath: evidence })).toThrow(/版本已變更/)
})
it('resumes one service-blocked effect only for the local operator with evidence naming that effect', () => {
  const db = getDb().$client, store = getReleaseLifecycleStore()
  db.prepare("DELETE FROM release_effects WHERE id IN ('blocked-effect')").run()
  db.prepare("DELETE FROM release_lifecycles WHERE id='effect-lifecycle'").run()
  db.prepare("INSERT INTO release_lifecycles(id,task_id,generation,workflow_id,subject_digest,subject,created_at) VALUES('effect-lifecycle','effect-task',1,'wf',?,'{}',1)").run('d'.repeat(64))
  db.prepare("INSERT INTO release_effects(id,lifecycle_id,kind,logical_key,payload,payload_hash,state,readback,created_at) VALUES('blocked-effect','effect-lifecycle','image_upload','img','{}',?,'blocked',?,1)").run('p'.repeat(64), JSON.stringify({ blockedDispatch: 'none' }))
  const evidence = file('effect-repair.json', { effectId: 'blocked-effect', cause: 'Issue read returned no issue', repair: 'Provider recovered', verification: 'Issue read returns the original issue' })
  const other = file('effect-repair-other.json', { effectId: 'another-effect', cause: 'x', repair: 'y', verification: 'z' })
  const generation = store.control().generation
  expect(() => repairReleaseEffect({ expectedGeneration: generation, effectId: 'blocked-effect', evidencePath: evidence } as never)).toThrow(/本機操作者/)
  expect(() => repairReleaseEffect({ actor: 'local-operator', operatorToken: '0'.repeat(64), expectedGeneration: generation, effectId: 'blocked-effect', evidencePath: evidence })).toThrow(/操作憑證/)
  expect(() => repairReleaseEffect({ actor: 'local-operator', operatorToken, expectedGeneration: generation, effectId: 'blocked-effect', evidencePath: other })).toThrow(/同一筆/)
  expect(() => repairReleaseEffect({ actor: 'local-operator', operatorToken, expectedGeneration: generation, effectId: 'bad id', evidencePath: evidence })).toThrow(/識別無效/)
  expect(() => repairReleaseEffect({ actor: 'local-operator', operatorToken, expectedGeneration: generation, effectId: 'blocked-effect', evidencePath: file('effect-empty.json', { effectId: 'blocked-effect' }) })).toThrow(/原因/)
  db.prepare("UPDATE release_control SET circuit_reason='auth:http_401' WHERE id=1").run()
  expect(() => repairReleaseEffect({ actor: 'local-operator', operatorToken, expectedGeneration: generation, effectId: 'blocked-effect', evidencePath: evidence })).toThrow(/熔斷仍待修復/)
  // The refused attempt left no receipt behind.
  expect(db.prepare("SELECT COUNT(*) AS n FROM release_rollout_receipts WHERE kind='effect_repair'").get()).toEqual({ n: 0 })
  db.prepare("UPDATE release_control SET circuit_reason=NULL WHERE id=1").run()
  const result = repairReleaseEffect({ actor: 'local-operator', operatorToken, expectedGeneration: generation, effectId: 'blocked-effect', evidencePath: evidence })
  expect(result).toMatchObject({ effectId: 'blocked-effect', state: 'pending', resume: 'safe_retry' })
  expect(db.prepare("SELECT kind FROM release_rollout_receipts WHERE id=?").get(result.receiptId)).toEqual({ kind: 'effect_repair' })
  expect(JSON.parse((db.prepare("SELECT readback FROM release_effects WHERE id='blocked-effect'").get() as { readback: string }).readback).safeRetry).toMatchObject({ repairReceipt: result.receiptId, payloadHash: 'p'.repeat(64) })
  // Repair does not change release control: no generation bump, no reactivation needed for this one effect.
  expect(store.control().generation).toBe(generation)
  expect(() => repairReleaseEffect({ actor: 'local-operator', operatorToken, expectedGeneration: generation, effectId: 'blocked-effect', evidencePath: evidence })).toThrow(/找不到待修復/)
})

it('changes no mode and captures nothing without the release policy', () => {
  const db = getDb().$client, control = () => db.prepare('SELECT * FROM release_control WHERE id=1').get()
  const mappings = () => db.prepare('SELECT * FROM workflow_replacements ORDER BY old_workflow_id').all()
  const before = [control(), mappings()]
  const operator = { actor: 'local-operator' as const, operatorToken, expectedGeneration: 1 }
  const evidencePath = file('no-policy.json', { reason: 'pause' })
  resetExtensionsForTest()
  try {
    for (const mode of ['off', 'shadow', 'active'] as const) expect(() => setReleaseRolloutMode({ ...operator, mode, evidencePath })).toThrow('擴充未載入')
    expect(() => captureReleaseShadowSample({ ...operator, sourceVisitId: 'watch' })).toThrow('擴充未載入')
  } finally { registerHumanMergeWatch(); registerReleasePolicy() }
  expect([control(), mappings()]).toEqual(before)
})
