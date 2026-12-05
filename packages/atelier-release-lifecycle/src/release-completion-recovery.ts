import { getDb, isReleaseRole, releaseRoleForVisit } from './host'
import { assertReleasePolicy, releaseCompletedSinceEnd, releaseCompletionBlocker, releaseEndAwaitingTask, releaseOwned, releaseStore } from './release-runtime'
import { executeReleaseEffect } from './release-effects'

export type CompletionReadbackOutcome = 'refreshed' | 'held' | 'skipped'
/** `settled`: an End an earlier, non-atomic commit already marked done while its task stayed open. */
type Position = { visitId: string; kind: 'finalize' | 'end'; settled?: boolean }
const refreshing = new Set<string>()

/**
 * The task is parked at its last step. The frontier is causal, matching the engine's two-step commit
 * (visit done, then signals emitted, then `routed_at`): a done visit whose signals already left is past the
 * frontier even when its `routed_at` marker is missing. Recognized shapes:
 * - the finalize visit active, or done and not yet emitted, with its committed host-receipted result;
 * - the finalize visit done with its signal emitted but unmarked, that signal consumed by the active End
 *   (a pending signal is consumed by the next pump first);
 * - the End gate alone, waiting to settle;
 * - an End an earlier, non-atomic commit settled while its task stayed open (see releaseEndAwaitingTask).
 * Any other active visit, pending signal or interaction, or an End the task completed after and was then
 * reopened from (releaseCompletedSinceEnd), is not this recovery's business.
 */
function finalPosition(taskId: string, lifecycle: { generation: number; plan_revision: number }): Position | null {
  const db = getDb().$client
  const open = (where: string) =>
    db
      .prepare(
        `SELECT v.id,n.kind,v.status,v.output FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND ${where}`,
      )
      .all(taskId) as Array<{ id: string; kind: string; status: string; output: string | null }>
  const emitted = "EXISTS (SELECT 1 FROM workflow_tokens t WHERE t.source_visit_id=v.id)"
  const active = open("v.status='active'"),
    unrouted = open(`v.status='done' AND v.routed_at IS NULL AND n.kind<>'end' AND NOT ${emitted}`),
    unmarked = open(`v.status='done' AND v.routed_at IS NULL AND n.kind<>'end' AND ${emitted}`)
  if (db.prepare("SELECT id FROM workflow_tokens WHERE task_id=? AND status='pending'").get(taskId)) return null
  // An End the task completed after (then was reopened on purpose) is not waiting on this recovery.
  if (releaseCompletedSinceEnd(taskId, active.filter((visit) => visit.kind === 'end').map((visit) => visit.id))) return null
  if (!active.length && !unrouted.length && !unmarked.length) {
    const settled = releaseEndAwaitingTask(taskId)
    return settled ? { visitId: settled[0], kind: 'end', settled: true } : null
  }
  if (unmarked.length) {
    // Emitted but unmarked: only the finalize result handing straight to the active End qualifies.
    if (unmarked.length !== 1 || unrouted.length || active.length !== 1 || active[0].kind !== 'end') return null
    const signals = db
      .prepare('SELECT status,consumed_by_visit_id AS consumer FROM workflow_tokens WHERE source_visit_id=?')
      .all(unmarked[0].id) as Array<{ status: string; consumer: string | null }>
    if (!signals.length || signals.some((signal) => signal.status !== 'consumed' || signal.consumer !== active[0].id))
      return null
    return finalizeResult(taskId, unmarked[0], lifecycle)
  }
  // Either the one active visit, or the engine committed the finalize visit as done and stopped before routing it.
  const parked = active.length === 1 && !unrouted.length ? active : !active.length && unrouted.length === 1 ? unrouted : null
  if (!parked) return null
  const [visit] = parked
  if (visit.kind === 'end') return { visitId: visit.id, kind: 'end' }
  return finalizeResult(taskId, visit, lifecycle)
}

/** The finalize visit's own committed, host-receipted `verified` result for the current plan, or null. */
function finalizeResult(
  taskId: string,
  visit: { id: string; kind: string; status: string; output: string | null },
  lifecycle: { generation: number; plan_revision: number },
): Position | null {
  const db = getDb().$client
  if (visit.kind !== 'stage' || !isReleaseRole(releaseRoleForVisit(visit.id), 'finalize')) return null
  if (
    db
      .prepare('SELECT visit_id FROM work_sessions WHERE visit_id=? AND (paused<>0 OR dialogue_id IS NOT NULL)')
      .get(visit.id)
  )
    return null
  const record = db
    .prepare(
      'SELECT id,status,output,user_paused_at FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1',
    )
    .get(visit.id) as { id: string; status: string; output: string | null; user_paused_at: number | null } | undefined
  if (!record || record.status !== 'done' || record.user_paused_at != null || !record.output) return null
  let output: { decision?: unknown; receiptId?: unknown }
  try {
    output = JSON.parse(record.output)
  } catch {
    return null
  }
  if (output?.decision !== 'verified' || typeof output.receiptId !== 'string') return null
  if (visit.status === 'done') {
    // The engine routes the visit's committed output; it must be this record's result.
    try {
      if (JSON.stringify(JSON.parse(visit.output ?? '')) !== JSON.stringify(output)) return null
    } catch {
      return null
    }
  }
  // The original result keeps its identity: only its own finalize receipt for this lifecycle and plan qualifies.
  const receipt = db
    .prepare(
      'SELECT kind,generation,payload FROM release_stage_receipts WHERE id=? AND task_id=? AND visit_id=? AND record_id=?',
    )
    .get(output.receiptId, taskId, visit.id, record.id) as
    { kind: string; generation: number; payload: string } | undefined
  if (!receipt || !isReleaseRole(receipt.kind, 'finalize') || receipt.generation !== lifecycle.generation)
    return null
  let payload: { decision?: unknown; planRevision?: unknown; modeGeneration?: unknown }
  try {
    payload = JSON.parse(receipt.payload)
  } catch {
    return null
  }
  // A receipt from an earlier mode generation still parks here: the read-only refresh runs under the
  // current active mode, and the engine's re-attestation restores the original receipt's authority.
  if (
    payload.decision !== 'verified' ||
    payload.planRevision !== lifecycle.plan_revision ||
    typeof payload.modeGeneration !== 'number' ||
    payload.modeGeneration > releaseStore().control().generation
  )
    return null
  return { visitId: visit.id, kind: 'finalize' }
}

/**
 * Host-owned and read-only. A release whose final report and issue completion were already confirmed, but
 * whose completed-state readback aged out before the engine routed it (for example across a restart), is
 * re-read through the existing effect reconciliation: one tracker issue read, never a comment or state write.
 * Success re-pumps the task so the engine routes the original record; anything else stays visibly waiting.
 */
export async function recoverReleaseCompletionReadback(
  taskId: string,
  current: (taskId: string) => void,
  onSettled: (taskId: string) => void,
): Promise<CompletionReadbackOutcome> {
  if (refreshing.has(taskId) || !releaseOwned(taskId)) return 'skipped'
  const store = releaseStore()
  let lifecycle: NonNullable<ReturnType<typeof store.lifecycle>>,
    due: NonNullable<ReturnType<typeof store.completionReadbackDue>>,
    position: Position
  try {
    assertReleasePolicy(taskId)
    if (store.control().cooldownUntil > Date.now()) return 'skipped'
    const found = store.lifecycle(taskId)
    const readback = found && store.completionReadbackDue(taskId)
    const parked = found && readback && finalPosition(taskId, found)
    if (!found || !readback || !parked) return 'skipped'
    current(taskId)
    lifecycle = found
    due = readback
    position = parked
  } catch {
    return 'skipped'
  }
  refreshing.add(taskId)
  let settled = false
  try {
    const effect = await executeReleaseEffect({
      taskId,
      generation: lifecycle.generation,
      kind: 'complete_issue',
      logicalKey: due.logicalKey,
      payload: {},
      current: () => current(taskId),
    })
    settled =
      effect.state === 'confirmed' &&
      !releaseCompletionBlocker(taskId, position.kind === 'finalize' ? position.visitId : undefined)
  } catch {
    // An untouched confirmation means another runner holds the readback; nothing changed here.
    const after = getDb().$client.prepare('SELECT state FROM release_effects WHERE id=?').get(due.effectId) as
      { state: string } | undefined
    if (after?.state === 'confirmed' && store.completionReadbackDue(taskId)?.effectId === due.effectId)
      return 'skipped'
  } finally {
    refreshing.delete(taskId)
  }
  const db = getDb().$client
  if (settled) {
    db.prepare(
      "UPDATE task_node_visits SET merge_handoff_reason=NULL WHERE id=? AND (status='active' OR routed_at IS NULL OR ?)",
    ).run(position.visitId, position.settled ? 1 : 0)
    store.audit('completion-readback-refreshed', lifecycle.id, { visitId: position.visitId, effectId: due.effectId })
    onSettled(taskId)
    return 'refreshed'
  }
  const reason =
    releaseCompletionBlocker(taskId, position.kind === 'finalize' ? position.visitId : undefined) ??
    '最終完成狀態尚未回讀確認。'
  db.prepare(
    "UPDATE task_node_visits SET merge_handoff_reason=? WHERE id=? AND (status='active' OR routed_at IS NULL OR ?)",
  ).run(reason, position.visitId, position.settled ? 1 : 0)
  store.audit('completion-readback-held', lifecycle.id, { visitId: position.visitId, effectId: due.effectId, reason })
  return 'held'
}
