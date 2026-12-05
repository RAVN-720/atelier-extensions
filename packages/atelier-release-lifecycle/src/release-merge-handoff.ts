import { randomUUID } from 'node:crypto'
import { getDb, deploymentTargetDigest, isReleaseRole, readDeploymentClaim, releaseGraphMatches, releasePrSetDigest, releaseReplacement } from './host'

/** Binds the serial handoff after the host confirms merge, images and notice; Deploy Watch's claim reads it back. */
export function recordReleaseMergeHandoff(visitId: string, lifecycleId: string, generation: number): string {
  const sql = getDb().$client, claim = readDeploymentClaim(visitId)
  const visit = sql.prepare('SELECT task_id AS taskId,node_id AS nodeId,status,routed_at AS routedAt FROM task_node_visits WHERE id=?').get(visitId) as
    { taskId: string; nodeId: string; status: string; routedAt: number | null } | undefined
  const node = visit && sql.prepare('SELECT workflow_id AS workflowId,role FROM workflow_nodes WHERE id=?').get(visit.nodeId) as
    { workflowId: string; role: string | null } | undefined
  const mapping = node && releaseReplacement(node.workflowId)
  // A done visit qualifies only in the replay window before its routing commits.
  const open = visit && (visit.status === 'active' || (visit.status === 'done' && visit.routedAt == null))
  if (!claim?.humanMergeApproved || !visit || !open || !isReleaseRole(node?.role, 'merge') || !mapping
    || !Number.isSafeInteger(generation) || generation < 1 || !lifecycleId || lifecycleId.length > 200) throw new Error('合併證據缺少目前任務的因果來源。')
  const graphDigest = mapping.after_digest
  if (!releaseGraphMatches(sql, node.workflowId, graphDigest, mapping.after_json)) throw new Error('合併證據的流程已變更。')
  const human = sql.prepare("SELECT source_visit_id FROM workflow_tokens WHERE consumed_by_visit_id=? AND status='consumed'").all(visitId) as Array<{ source_visit_id: string }>
  const review = sql.prepare('SELECT visit_id FROM task_stage_records WHERE id=? AND task_id=?').get(claim.recordIds[0], visit.taskId) as { visit_id: string } | undefined
  if (human.length !== 1 || !review) throw new Error('合併證據來源不唯一。')
  const releaseMode = sql.prepare('SELECT generation FROM release_control WHERE id=1').get() as { generation: number } | undefined
  if (!releaseMode) throw new Error('發布控制紀錄不存在。')
  const existing = sql.prepare('SELECT * FROM release_merge_handoffs WHERE evidence_visit_id=? AND mode_generation=?').get(visitId, releaseMode.generation) as Record<string, any> | undefined
  const values = { task_id: visit.taskId, evidence_visit_id: visitId, human_visit_id: human[0].source_visit_id, review_visit_id: review.visit_id, generation, mode_generation: releaseMode.generation,
    record_ids: JSON.stringify(claim.recordIds), token_ids: JSON.stringify(claim.tokenIds), target_digest: deploymentTargetDigest(claim.review), pr_set_digest: releasePrSetDigest(claim.review), graph_digest: graphDigest, lifecycle_id: lifecycleId }
  if (existing) {
    if (Object.entries(values).some(([key, value]) => existing[key] !== value)) throw new Error('合併交接收據已存在且內容不符。')
    return existing.id
  }
  const id = randomUUID(), keys = Object.keys(values)
  sql.prepare(`INSERT INTO release_merge_handoffs(id,${keys.join(',')},created_at) VALUES(?,${keys.map(() => '?').join(',')},?)`).run(id, ...Object.values(values), Date.now())
  return id
}
