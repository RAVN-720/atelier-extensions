import { randomUUID } from 'node:crypto'
import { getDb, isReleaseRole, releaseRoleForVisit } from './host'
import { recheckReleaseEvidence } from './release-evidence'
import {
  acceptedReleaseRound,
  assertReleasePolicy,
  pendingReleaseReport,
  releaseCompletionBlocker,
  releaseReceipt,
  releaseSourceLinkIntact,
  releaseStore,
} from './release-runtime'

type Store = ReturnType<typeof releaseStore>
type Lifecycle = NonNullable<ReturnType<Store['lifecycle']>>
type Previous = { id: string; status: string; output: string | null; created_at: number; user_paused_at: number | null }

/** The route the saved results and confirmed effects determine now, or null; never a new check. */
function currentDecision(taskId: string, visitId: string, role: string, store: Store, lifecycle: Lifecycle): string | null {
  if (isReleaseRole(role, 'finalize')) return releaseCompletionBlocker(taskId, visitId) ? null : 'verified'
  const accepted = acceptedReleaseRound(taskId, visitId)
  if (
    !accepted ||
    accepted.status !== 'pass' ||
    pendingReleaseReport(taskId, visitId) ||
    store.readyForRound(taskId, 'initial') ||
    !lifecycle.plan_revision
  )
    return null
  const pending = store.readyForRound(taskId, 'observation')
  if (isReleaseRole(role, 'observation') && pending) return null
  return isReleaseRole(role, 'initial') ? (pending ? 'observe' : 'ready') : 'all_pass'
}

/**
 * Host-owned and local. Release control changing mode (pause, repair, reactivation) advances its generation,
 * and every committed result, receipt and merge handoff issued earlier loses authority. Rather than rewriting
 * any of them (tokens already on the wire, routed history and deployment claims all reference them), this
 * re-reads the lifecycle once under the current active mode: graph policy, lifecycle and task scope, the
 * original issue link, every retained screenshot, no unsettled external operation, and for a merge handoff
 * its proof and confirmed notice. When all hold, one attestation for this mode generation restores the
 * authority of the earlier artifacts; each consumer still applies its own live checks (decision, plan
 * revision, due observations, completion). Nothing is checked remotely, reported, uploaded or counted.
 * Returns true only when it wrote a new attestation.
 */
export function reattestRelease(taskId: string): boolean {
  try {
    assertReleasePolicy(taskId)
  } catch {
    return false
  }
  const db = getDb().$client,
    store = releaseStore(),
    lifecycle = store.lifecycle(taskId)
  if (!lifecycle || store.reattested(lifecycle.id, lifecycle.generation)) return false
  const modeGeneration = store.control().generation
  const staleHandoffs = db
    .prepare('SELECT COUNT(*) AS n FROM release_merge_handoffs WHERE lifecycle_id=? AND generation=? AND mode_generation<?')
    .get(lifecycle.id, lifecycle.generation, modeGeneration) as { n: number }
  const staleReceipts = db
    .prepare(
      "SELECT COUNT(*) AS n FROM release_stage_receipts WHERE task_id=? AND generation=? AND kind<>'wait' AND json_valid(payload) AND json_extract(payload,'$.modeGeneration')<?",
    )
    .get(taskId, lifecycle.generation, modeGeneration) as { n: number }
  if (!staleHandoffs.n && !staleReceipts.n) return false
  try {
    store.scope(taskId, lifecycle.generation)
  } catch {
    return false
  }
  // An operation whose outcome is unknown or blocked is resolved by readback or repair first.
  if (
    db
      .prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state IN ('sending','uncertain','blocked') LIMIT 1")
      .get(lifecycle.id)
  )
    return false
  if (
    staleHandoffs.n &&
    (!db.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='merge'").get(lifecycle.id) ||
      !db
        .prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND kind='merged_notice' AND state='confirmed'")
        .get(lifecycle.id))
  )
    return false
  // A changed source link or screenshot latches the circuit and stops here.
  if (!releaseSourceLinkIntact(taskId)) return false
  const evidence = db.prepare('SELECT id FROM release_evidence WHERE lifecycle_id=?').all(lifecycle.id) as Array<{ id: string }>
  try {
    for (const row of evidence) recheckReleaseEvidence(row.id, taskId)
  } catch {
    return false
  }
  try {
    return store.recordReattestation(taskId, lifecycle.generation, modeGeneration, {
      staleHandoffs: staleHandoffs.n,
      staleReceipts: staleReceipts.n,
      evidence: evidence.length,
    })
  } catch {
    return false
  }
}

/**
 * Recover only a deterministic route from accepted results and confirmed effects; never invent checks.
 * Covers an active visit with no committed result. A committed result keeps its own record and receipt;
 * its authority after a mode change comes from `reattestRelease`, never from a rewritten copy.
 */
export function recoverReleaseRoute(taskId: string, visitId: string): boolean {
  const role = releaseRoleForVisit(visitId)
  if (
    !isReleaseRole(role, 'initial', 'observation', 'finalize')
  )
    return false
  try {
    assertReleasePolicy(taskId)
  } catch {
    return false
  }
  const db = getDb().$client,
    store = releaseStore(),
    lifecycle = store.lifecycle(taskId)
  if (!lifecycle) return false
  if (
    db.prepare("SELECT id FROM task_stage_records WHERE visit_id=? AND status='running'").get(visitId) ||
    db
      .prepare('SELECT visit_id FROM work_sessions WHERE visit_id=? AND (paused<>0 OR dialogue_id IS NOT NULL)')
      .get(visitId)
  )
    return false
  const visit = db
    .prepare("SELECT node_id FROM task_node_visits WHERE id=? AND task_id=? AND status='active'")
    .get(visitId, taskId) as { node_id: string } | undefined
  const previous = db
    .prepare(
      'SELECT id,status,output,created_at,user_paused_at FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1',
    )
    .get(visitId) as Previous | undefined
  if (!visit || !previous || previous.user_paused_at != null || previous.status === 'done' || previous.status === 'running')
    return false
  const decision = currentDecision(taskId, visitId, role!, store, lifecycle)
  if (!decision) return false
  db.transaction(() => {
    const recordId = randomUUID(),
      now = Math.max(Date.now(), previous.created_at + 1)
    const receiptId = releaseReceipt(taskId, visitId, recordId, lifecycle.generation, role!, {
      decision,
      recovered: true,
    })
    db.prepare(
      `INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,output,created_at,completed_at)
      VALUES(?,?,?,?,'done',?,?,?)`,
    ).run(
      recordId,
      taskId,
      visit.node_id,
      visitId,
      JSON.stringify({ decision, receiptId, summary: '已回讀保存的查驗與回報結果，接續原流程。' }),
      now,
      now,
    )
    store.audit('route-recovered', lifecycle.id, { visitId, recordId, decision })
  })()
  return true
}
