import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { getDb, agentDir, ValidationError, deploymentActor, assertStageAttemptCapability, readDeploymentClaim, deploymentTargetDigest, releasePrSetDigest, registeredReleasePolicy, releaseGraphMatches, RELEASE_POLICY_MISSING, setReleaseWorkflowMode, resolveRunningCommit, hostOperatorSecret } from './host'
import { openSync, readFileSync, realpathSync, fstatSync, closeSync, constants } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import type { DeploymentActor } from '@atelier-main/deployment-watch-actor'
import { getReleaseLifecycleStore } from './release-lifecycle-store'

type Input = { taskId?: string; visitId?: string; recordId?: string; token?: string; actor?: 'local-operator'; operatorToken?: string; expectedGeneration: number }
type Artifact = { path: string; sha256: string; value: Record<string, any> }
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
function invalid(message: string): never { throw new ValidationError(message) }
function actor(input: Input, pin?: DeploymentActor): DeploymentActor | null {
  if (!input || !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 1 || input.expectedGeneration !== getReleaseLifecycleStore().control().generation) invalid('發布控制版本已變更。')
  if (input.actor === 'local-operator') {
    const expected = hostOperatorSecret('ATELIER_RELEASE_OPERATOR_TOKEN')
    if (!expected || !/^[a-f0-9]{64}$/.test(expected) || typeof input.operatorToken !== 'string'
      || !/^[a-f0-9]{64}$/.test(input.operatorToken) || !timingSafeEqual(Buffer.from(expected), Buffer.from(input.operatorToken))) invalid('本機控制缺少有效的操作憑證。')
    return null
  }
  if (input.actor !== undefined || typeof input.taskId !== 'string' || input.taskId.length > 200 || typeof input.visitId !== 'string' || input.visitId.length > 200) invalid('請提供目前審查階段。')
  assertStageAttemptCapability({ taskId: input.taskId, visitId: input.visitId, recordId: input.recordId!, token: input.token! })
  const current = deploymentActor(input.taskId, input.visitId, pin)
  const node = getDb().$client.prepare('SELECT n.name,n.role,n.assignee_type FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?').get(input.visitId) as { name: string; role: string | null; assignee_type: string }
  if (!['codex', 'claude'].includes(node.assignee_type) || !['Review', 'Release Verify'].includes(node.name)) invalid('只有目前審查或發布驗證階段可以操作啟用控制。')
  return current
}
/** Bounded, regular retained files only; descriptors avoid a symlink swap after realpath. */
export function readReleaseRolloutArtifact(path: unknown): Artifact {
  if (typeof path !== 'string' || path.length > 4096 || !isAbsolute(path)) invalid('啟用證據路徑無效。')
  let fd: number | undefined
  try {
    const root = realpathSync(join(agentDir(), 'outputs')), full = realpathSync(path), rel = relative(root, full)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) invalid('啟用證據必須保存在輸出目錄。')
    fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size < 2 || stat.size > 1024 * 1024) invalid('啟用證據必須是可讀取且大小有限的 JSON 檔案。')
    const content = readFileSync(fd, 'utf8'), value = JSON.parse(content)
    if (Buffer.byteLength(content) !== stat.size || !value || typeof value !== 'object' || Array.isArray(value)) invalid('啟用證據格式無效。')
    return { path: full, sha256: digest(content), value }
  } catch (error) {
    if (error instanceof ValidationError) throw error
    return invalid('啟用證據遺失、無法讀取或 JSON 損毀。')
  } finally { if (fd !== undefined) closeSync(fd) }
}
function receipt(kind: string, payload: Record<string, unknown>): string {
  const id = randomUUID()
  getDb().$client.prepare('INSERT INTO release_rollout_receipts VALUES(?,?,?,?)').run(id, kind, JSON.stringify(payload), Date.now())
  return id
}
export function captureReleaseShadowSample(input: Input & { sourceVisitId: string }): { receiptId: string } {
  const pin = actor(input), db = getDb().$client, policy = registeredReleasePolicy()
  if (!policy) invalid(RELEASE_POLICY_MISSING)
  if (getReleaseLifecycleStore().control().mode !== 'shadow' || typeof input.sourceVisitId !== 'string' || input.sourceVisitId.length > 200) invalid('僅記錄模式才能採集發布觀測。')
  const source = db.prepare(`SELECT v.task_id,n.workflow_id,n.name,t.status FROM task_node_visits v JOIN tasks t ON t.id=v.task_id JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?`).get(input.sourceVisitId) as { task_id: string; workflow_id: string; name: string; status: string } | undefined
  const mapping = source && db.prepare('SELECT before_digest,before_json,after_digest,new_workflow_id FROM workflow_replacements WHERE old_workflow_id=? AND policy=?').get(source.workflow_id, policy.policy) as { before_digest: string; before_json: string; after_digest: string; new_workflow_id: string } | undefined
  const claim = source && readDeploymentClaim(input.sourceVisitId)
  if (!source || source.status !== 'in_progress' || source.name !== 'Deploy Watch' || !mapping || !claim || !claim.humanMergeApproved
    || !releaseGraphMatches(db, source.workflow_id, mapping.before_digest, mapping.before_json)) invalid('缺少目前發布的唯一因果觀測，維持僅記錄模式。')
  // The actual daemon provider receipt proves this is a real observed transition, not an uploaded fixture.
  const records = db.prepare('SELECT output FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1').get(input.sourceVisitId) as { output: string } | undefined
  let proof: any
  try { proof = records ? JSON.parse(records.output)?.deploymentVerification : null } catch { /* Invalid source is a gap. */ }
  const stored = proof?.receiptId ? db.prepare("SELECT payload FROM deployment_watch_receipts WHERE id=? AND task_id=? AND visit_id=? AND kind='completion-proof'").get(proof.receiptId, source.task_id, input.sourceVisitId) as { payload: string } | undefined : undefined
  let provider: any
  try { provider = stored ? JSON.parse(stored.payload) : null } catch { /* Invalid source is a gap. */ }
  if (!provider || provider.verified !== true || proof.verified !== true || provider.commit !== proof.commit || provider.targetDigest !== deploymentTargetDigest(claim.review)
    || JSON.stringify(provider.recordIds) !== JSON.stringify(claim.recordIds) || JSON.stringify(provider.tokenIds) !== JSON.stringify(claim.tokenIds)) invalid('發布觀測尚無主機確認的實際版本證據。')
  actor(input, pin ?? undefined)
  return { receiptId: receipt('shadow_sample', { sourceTaskId: source.task_id, sourceVisitId: input.sourceVisitId, sourceWorkflowId: source.workflow_id, sourceGraphDigest: mapping.before_digest,
    newWorkflowId: mapping.new_workflow_id, targetDigest: deploymentTargetDigest(claim.review), prSetDigest: releasePrSetDigest(claim.review), recordIds: claim.recordIds, tokenIds: claim.tokenIds,
    providerReceiptId: proof.receiptId, providerPayloadHash: digest(stored!.payload), modeGeneration: input.expectedGeneration }) }
}
function validateProofArtifact(artifact: Artifact, kind: string, commit: string, mappings: any[]): void {
  const value = artifact.value
  if (value.kind !== kind || value.commitSha !== commit || value.result !== 'pass' || !Array.isArray(value.workflows) || value.workflows.length !== mappings.length
    || mappings.some(row => value.workflows.filter((item: any) => item?.id === row.new_workflow_id && item?.digest === row.after_digest).length !== 1)
    || !Array.isArray(value.checks) || value.checks.length < 1 || value.checks.length > 10000
    || value.checks.some((check: any) => !check || typeof check.name !== 'string' || check.name.length < 1 || check.name.length > 300 || check.result !== 'pass'
      || typeof check.evidence !== 'string' || check.evidence.length < 1 || check.evidence.length > 8000)) invalid('啟用證據尚未涵蓋兩套流程、目前版本及全部通過結果。')
  if (kind === 'safety_unknowns' && (!Array.isArray(value.unresolved) || value.unresolved.length)) invalid('影響安全的未知項目尚未釐清。')
}
export function setReleaseRolloutMode(input: Input & { mode: 'shadow' | 'active' | 'off'; evidencePath: string }): { mode: string; generation: number; receiptId: string } {
  const pin = actor(input), artifact = readReleaseRolloutArtifact(input.evidencePath), db = getDb().$client, policy = registeredReleasePolicy()
  if (!policy) invalid(RELEASE_POLICY_MISSING)
  if (!['shadow', 'active', 'off'].includes(input.mode)) invalid('發布控制模式無效。')
  const mappings = db.prepare('SELECT * FROM workflow_replacements WHERE policy=? ORDER BY old_workflow_id').all(policy.policy) as any[]
  if (input.mode === 'active' && mappings.length !== policy.expectedMappings) invalid('發布流程尚未完整安裝。')
  const evidence = artifact.value, attachments: Artifact[] = []
  let sample: { id: string; payload: string } | undefined
  if (input.mode === 'active') {
    const commit = resolveRunningCommit({ entryPath: process.argv[1], runtimeCurrent: process.env.ATELIER_RUNTIME_CURRENT, sourceRepo: process.env.ATELIER_SOURCE_REPO })
    if (!commit || evidence.commitSha !== commit || !Array.isArray(evidence.artifacts) || evidence.artifacts.length !== 4 || typeof evidence.shadowSampleId !== 'string') invalid('啟用證據必須對應目前執行版本與完整測試資料。')
    for (const kind of ['isolated_matrix', 'history_replay', 'security_inventory', 'safety_unknowns']) {
      const entries = evidence.artifacts.filter((entry: any) => entry?.kind === kind)
      if (entries.length !== 1) invalid('啟用證據種類缺漏或重複。')
      const item = readReleaseRolloutArtifact(entries[0].path)
      if (item.sha256 !== entries[0].sha256) invalid('啟用證據內容已變更。')
      validateProofArtifact(item, kind, commit, mappings); attachments.push(item)
    }
    sample = db.prepare("SELECT id,payload FROM release_rollout_receipts WHERE id=? AND kind='shadow_sample'").get(evidence.shadowSampleId) as { id: string; payload: string } | undefined
    let payload: any
    try { payload = sample ? JSON.parse(sample.payload) : null } catch { /* Missing sample fails closed. */ }
    const mapping = payload && mappings.find(row => row.old_workflow_id === payload.sourceWorkflowId)
    const provider = payload && db.prepare('SELECT payload FROM deployment_watch_receipts WHERE id=?').get(payload.providerReceiptId) as { payload: string } | undefined
    if (!payload || payload.modeGeneration !== input.expectedGeneration || !mapping || payload.sourceGraphDigest !== mapping.before_digest || !provider || digest(provider.payload) !== payload.providerPayloadHash) invalid('缺少本次模式版本的真實發布觀測，維持僅記錄模式。')
  } else if (typeof evidence.reason !== 'string' || !evidence.reason.trim() || evidence.reason.length > 8000) invalid('暫停或僅記錄模式需要可查核的原因。')
  return db.transaction(() => {
    actor(input, pin ?? undefined)
    if (readReleaseRolloutArtifact(input.evidencePath).sha256 !== artifact.sha256 || attachments.some(item => readReleaseRolloutArtifact(item.path).sha256 !== item.sha256)) invalid('啟用證據在確認期間已變更。')
    const controlReceipt = receipt('control', { mode: input.mode, expectedGeneration: input.expectedGeneration, evidencePath: artifact.path, evidenceSha256: artifact.sha256,
      artifacts: attachments.map(({ path, sha256 }) => ({ path, sha256 })), shadowSampleId: sample?.id ?? null, actor: pin ? { taskId: input.taskId, visitId: input.visitId } : { kind: 'local-operator' } })
    for (const mapping of mappings) {
      const activation = input.mode === 'active' ? receipt('workflow_activation', { policy: policy.policy, workflowId: mapping.new_workflow_id, graphDigest: mapping.after_digest,
        generation: mapping.generation, isolatedMatrixPassed: true, historyReplayPassed: true, shadowSamplePassed: true, securityInventoryPassed: true, safetyUnknownsResolved: true, controlReceipt }) : undefined
      setReleaseWorkflowMode(db, mapping.old_workflow_id, mapping.generation, input.mode, activation)
    }
    const control = getReleaseLifecycleStore().setMode(input.expectedGeneration, input.mode, controlReceipt)
    return { mode: control.mode, generation: control.generation, receiptId: controlReceipt }
  }).immediate()
}
/** Operator-only: a latched invariant needs a person to name the repaired cause; reactivation still needs full evidence. */
export function repairReleaseCircuit(input: Input & { evidencePath: string }): { generation: number; receiptId: string } {
  if (input?.actor !== 'local-operator') invalid('只有本機操作者可以修復熔斷。')
  actor(input)
  const artifact = readReleaseRolloutArtifact(input.evidencePath), value = artifact.value
  for (const key of ['cause', 'repair', 'verification'])
    if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 8000) invalid('熔斷修復證據需寫明原因、修復方式與查核結果。')
  return getDb().$client.transaction(() => {
    actor(input)
    if (readReleaseRolloutArtifact(input.evidencePath).sha256 !== artifact.sha256) invalid('修復證據在確認期間已變更。')
    const receiptId = receipt('circuit_repair', { expectedGeneration: input.expectedGeneration, evidencePath: artifact.path, evidenceSha256: artifact.sha256 })
    const control = getReleaseLifecycleStore().repairCircuit(input.expectedGeneration, receiptId)
    return { generation: control.generation, receiptId }
  }).immediate()
}
/** Operator-only: one service-blocked report resumes under its original identity; possibly sent work reads back first. */
export function repairReleaseEffect(input: Input & { effectId: string; evidencePath: string }): { effectId: string; state: string; resume: string; receiptId: string } {
  if (input?.actor !== 'local-operator') invalid('只有本機操作者可以修復外部回報。')
  actor(input)
  if (typeof input.effectId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(input.effectId)) invalid('外部回報識別無效。')
  const artifact = readReleaseRolloutArtifact(input.evidencePath), value = artifact.value
  for (const key of ['cause', 'repair', 'verification'])
    if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 8000) invalid('外部回報修復證據需寫明原因、修復方式與查核結果。')
  if (value.effectId !== input.effectId) invalid('修復證據必須指明同一筆外部回報。')
  return getDb().$client.transaction(() => {
    actor(input)
    if (readReleaseRolloutArtifact(input.evidencePath).sha256 !== artifact.sha256) invalid('修復證據在確認期間已變更。')
    const receiptId = receipt('effect_repair', { effectId: input.effectId, expectedGeneration: input.expectedGeneration, evidencePath: artifact.path, evidenceSha256: artifact.sha256 })
    return { ...getReleaseLifecycleStore().repairBlockedEffect(input.effectId, receiptId), receiptId }
  }).immediate()
}
export const releaseRolloutHandlers = {
  'releaseLifecycle.captureShadowSample': captureReleaseShadowSample,
  'releaseLifecycle.setMode': setReleaseRolloutMode,
  'releaseLifecycle.repairCircuit': repairReleaseCircuit,
  'releaseLifecycle.repairEffect': repairReleaseEffect
}
