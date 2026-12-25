import { createHash, randomUUID } from 'node:crypto'
import { getDb, recovery, recoverySql, RELEASE_POLICY_MISSING, releaseReplacement, releaseRoleForVisit, unservedReplacement, isReleaseRole, RELEASE_ROLE_KEYS, releaseGraphMatches, releaseRoleNames, ValidationError, incidentCompletionAllowed, releaseIssueLinks, releaseTrackerId } from './host'
import { ReleaseInvariantError, ReleaseLifecycleStore, ReleaseWait, latchReleaseFailure } from './release-lifecycle-store'
import type { ReleaseRoundClaim, ReleaseSubject } from '@atelier-shared/release-lifecycle'
import { recheckReleaseEvidence } from './release-evidence'

export const releaseStore = () => new ReleaseLifecycleStore(getDb().$client)
export function releasePolicy(taskId: string) {
  const db = getDb().$client
  const task = db.prepare('SELECT workflow_id,status FROM tasks WHERE id=?').get(taskId) as
    { workflow_id: string | null; status: string } | undefined
  const mapping = task?.workflow_id ? releaseReplacement(task.workflow_id) : null
  const roles = releaseRoleNames(...RELEASE_ROLE_KEYS)
  const enrolled =
    !!mapping ||
    !!(
      task?.workflow_id &&
      roles.length &&
      db
        .prepare('SELECT id FROM workflow_nodes WHERE workflow_id=? AND role IN (?,?,?,?) LIMIT 1')
        .get(task.workflow_id, ...roles)
    )
  // Ownership is a host-side lookup over existing task IDs, whose legacy
  // alphabet is broader than new release mutation inputs. Validate only after
  // a task is known to belong to this policy; unrelated tasks keep their rules.
  const hasLifecycle = !!db
    .prepare("SELECT id FROM release_lifecycles WHERE task_id=? AND state='active' LIMIT 1")
    .get(taskId)
  return { task, mapping, enrolled, hasLifecycle }
}
export function assertReleasePolicy(taskId: string): void {
  const { task, mapping } = releasePolicy(taskId)
  if (
    !task ||
    task.status !== 'in_progress' ||
    !mapping ||
    mapping.mode !== 'active' ||
    !releaseGraphMatches(getDb().$client, mapping.new_workflow_id, mapping.after_digest, mapping.after_json)
  )
    throw new ValidationError('此任務的發布流程未啟用或已變更。')
  const control = releaseStore().control()
  if (control.mode !== 'active' || control.circuitReason)
    throw new ReleaseWait('發布驗證尚未啟用或已暫停。', Date.now() + 60_000)
}
// Materialize only IDs and close the read before a failed recheck can latch the circuit.
export function retainedIds(db: ReleaseLifecycleStore['db'], lifecycleId: string) {
  return db.prepare(recoverySql.evidence).pluck().all(lifecycleId) as string[]
}

/** Every successful task exit shares this predicate, including missing enrollment. */
export function releaseCompletionBlocker(taskId: string, finishingVisitId?: string): string | null {
  const { task, enrolled, hasLifecycle } = releasePolicy(taskId)
  if (!enrolled && !hasLifecycle) return task?.workflow_id && unservedReplacement(task.workflow_id) ? RELEASE_POLICY_MISSING : null
  const store = releaseStore()
  const lifecycle = store.lifecycle(taskId)
  try {
    assertReleasePolicy(taskId)
  } catch (error) {
    return error instanceof Error ? error.message : '發布流程無法確認。'
  }
  const blocker = store.completionBlocker(taskId)
  if (blocker || !lifecycle) return blocker ?? '發布紀錄不存在。'
  const sql = getDb().$client
  if (!incidentCompletionAllowed(sql, taskId)) return '環境事件尚未排除並驗證。'
  if (
    sql.prepare(recoverySql.pending).get(taskId) ||
    sql
      .prepare("SELECT id FROM agent_interactions WHERE (task_id=? OR scope_id=?) AND status='pending'")
      .get(taskId, taskId) ||
    sql
      .prepare(
        "SELECT v.id FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND v.status='active' AND (n.assignee_type='human' OR (n.kind<>'end' AND v.id<>?))",
      )
      .get(taskId, finishingVisitId ?? '') ||
    sql
      .prepare(
        "SELECT id FROM task_stage_records WHERE task_id=? AND status='running' AND (visit_id IS NULL OR visit_id<>?)",
      )
      .get(taskId, finishingVisitId ?? '')
  )
    return '仍有人工確認或其他分支尚未完成。'
  if (!releaseSourceLinkIntact(taskId)) return '原始議題關聯已變更，不能沿用完成證據。'
  try {
    for (const id of retainedIds(getDb().$client, lifecycle.id)) recheckReleaseEvidence(id, taskId)
  } catch {
    return '結案截圖已遺失或變更。'
  }
  return null
}
/**
 * The task's link still names exactly the frozen original issue (or none). The same invariant the
 * effect writer enforces: a change latches the global circuit, holding every release.
 */
export function releaseSourceLinkIntact(taskId: string): boolean {
  const store = releaseStore()
  const lifecycle = store.lifecycle(taskId)
  if (!lifecycle) return false
  const subject = JSON.parse(lifecycle.subject) as ReleaseSubject
  const source = subject.sourceIssue
  const links = releaseIssueLinks(store.db, taskId, 'none' in source ? undefined : [releaseTrackerId(source)])
  if (
    'none' in source
      ? links.length === 0
      : links.length === 1 && links[0].externalId === source.id
  )
    return true
  latchReleaseFailure(store, new ReleaseInvariantError('original_issue_link_changed'))
  return false
}
export function releaseOwned(taskId: string): boolean {
  const { enrolled, hasLifecycle } = releasePolicy(taskId)
  return enrolled || hasLifecycle
}
/**
 * Whether a release task completed (by End, task.close / taskClosure or task.update, each writing a
 * `task-completed` marker with its write) at or after any of these End visits arrived. Such a task that is
 * in progress again was reopened on purpose (a follow-up chat or session), so the engine neither settles
 * nor recovers that End for it. False for a task the release lifecycle does not own.
 */
export function releaseCompletedSinceEnd(taskId: string, endVisitIds: string[]): boolean {
  if (!endVisitIds.length || !releaseOwned(taskId)) return false
  const lifecycle = releaseStore().lifecycle(taskId)
  if (!lifecycle) return false
  const db = getDb().$client
  const arrival = db.prepare('SELECT arrived_at AS arrivedAt FROM task_node_visits WHERE id=? AND task_id=?')
  let earliest = Infinity
  for (const id of endVisitIds) {
    const row = arrival.get(id, taskId) as { arrivedAt: number } | undefined
    earliest = recovery.earliestArrival(earliest, row?.arrivedAt ?? 0)
  }
  return !!db
    .prepare("SELECT 1 FROM release_audit WHERE lifecycle_id=? AND kind='task-completed' AND created_at>=?")
    .get(lifecycle.id, earliest)
}
/**
 * The engine now settles End and completes the task in one transaction. A split left by an earlier,
 * non-atomic commit (every visit done, the latest an End already routed, the task still in progress) is
 * recognized only for a release task that never completed after that End arrived (releaseCompletedSinceEnd;
 * an explicit closure is kept through a reopen too), so a task completed and later reopened is never taken
 * for an interrupted completion. Returns those End visits for the same settlement, or null.
 */
export function releaseEndAwaitingTask(taskId: string): string[] | null {
  if (!releaseOwned(taskId)) return null
  const lifecycle = releaseStore().lifecycle(taskId)
  if (!lifecycle) return null
  const db = getDb().$client
  const task = db.prepare('SELECT status,escalation,pending_extension AS pendingExtension,closure FROM tasks WHERE id=?').get(taskId) as
    { status: string; escalation: string | null; pendingExtension: string | null; closure: string | null } | undefined
  if (!task || task.status !== 'in_progress' || task.escalation || task.pendingExtension || task.closure) return null
  if (db.prepare("SELECT 1 FROM task_node_visits WHERE task_id=? AND status<>'done'").get(taskId)) return null
  if (db.prepare("SELECT 1 FROM workflow_tokens WHERE task_id=? AND status='pending'").get(taskId)) return null
  const visits = db
    .prepare(
      'SELECT v.id,n.kind,v.completed_at AS completedAt,v.routed_at AS routedAt FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=?',
    )
    .iterate(taskId) as Iterable<{ id: string; kind: string; completedAt: number | null; routedAt: number | null }>
  // SQL has no ordering guarantee. Only hold plausible End IDs and their times,
  // then recheck against the final watermark before querying completion markers.
  let latest = 0
  const ids: string[] = [], times: number[] = []
  for (const visit of visits) {
    const end = visit.kind === 'end', completed = visit.completedAt ?? 0
    latest = recovery.latestNonEnd(latest, end, completed)
    if (recovery.eligibleEnd(end, visit.routedAt != null, completed, latest)) {
      ids.push(visit.id)
      times.push(completed)
    }
  }
  let kept = 0
  for (let i = 0; i < ids.length; i++) {
    if (recovery.eligibleEnd(true, true, times[i], latest)) ids[kept++] = ids[i]
  }
  if (!kept) return null
  ids.length = kept
  return releaseCompletedSinceEnd(taskId, ids) ? null : ids
}
/**
 * Joins the write of every path that completes a release task (End settlement, task.close, task.update);
 * see releaseEndAwaitingTask. `endVisitIds` names the End visits settled with it, if any.
 */
export function recordReleaseTaskCompleted(taskId: string, via: 'end' | 'close' | 'update', endVisitIds: string[] = []): void {
  if (!releaseOwned(taskId)) return
  const store = releaseStore()
  const lifecycle = store.lifecycle(taskId)
  if (!lifecycle) return
  store.audit('task-completed', lifecycle.id, { via, endVisitIds, generation: lifecycle.generation })
}
export function releaseSubject(taskId: string): ReleaseSubject {
  const lifecycle = releaseStore().lifecycle(taskId)
  if (!lifecycle) throw new ValidationError('發布紀錄尚未建立。')
  return JSON.parse(lifecycle.subject)
}
export function releaseReceipt(
  taskId: string,
  visitId: string,
  recordId: string,
  generation: number,
  kind: string,
  payload: Record<string, unknown>,
): string {
  const id = randomUUID()
  const planRevision = releaseStore().lifecycle(taskId)?.plan_revision ?? 0
  getDb()
    .$client.prepare('INSERT INTO release_stage_receipts VALUES(?,?,?,?,?,?,?,?)')
    .run(
      id,
      taskId,
      visitId,
      recordId,
      generation,
      kind,
      JSON.stringify({ ...payload, planRevision, modeGeneration: releaseStore().control().generation }),
      Date.now(),
    )
  return id
}
export function releaseStageBlocker(
  taskId: string,
  visitId: string,
  recordId: string,
  output: Record<string, unknown>,
): string | null {
  const role = releaseRoleForVisit(visitId)
  if (!role) {
    if (Object.hasOwn(output, 'releaseWait')) return '此階段不能提交發布等待。'
    const stage = getDb()
      .$client.prepare('SELECT n.workflow_id AS workflowId FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?')
      .get(visitId) as { workflowId: string } | undefined
    return stage && unservedReplacement(stage.workflowId) ? RELEASE_POLICY_MISSING : null
  }
  // Reserved explicit cancellation/stop still use their existing validation and never mean success.
  if (
    Object.hasOwn(output, 'workflowStop') ||
    (output.taskClosure as { status?: string } | undefined)?.status === 'canceled'
  )
    return null
  if ((output.taskClosure as { status?: string } | undefined)?.status === 'done')
    return releaseCompletionBlocker(taskId, visitId)
  try {
    assertReleasePolicy(taskId)
  } catch (error) {
    return String(error instanceof Error ? error.message : error)
  }
  const store = releaseStore(),
    lifecycle = store.lifecycle(taskId)
  const wait = output.releaseWait as { receiptId?: string } | undefined
  const receiptId = wait?.receiptId ?? output.receiptId
  if (typeof receiptId !== 'string' || receiptId.length > 160) return '缺少主機驗證收據。'
  if (wait) {
    const receipt = getDb()
      .$client.prepare(
        "SELECT generation,payload FROM release_stage_receipts WHERE id=? AND task_id=? AND visit_id=? AND record_id=? AND kind='wait'",
      )
      .get(receiptId, taskId, visitId, recordId) as { generation: number; payload: string } | undefined
    return receipt &&
      receipt.generation === (lifecycle?.generation ?? 0) &&
      JSON.parse(receipt.payload).modeGeneration === store.control().generation &&
      Object.keys(output).length === 1 &&
      Object.keys(wait).length === 1
      ? null
      : '等待收據無效。'
  }
  if (!lifecycle) return '發布紀錄尚未建立。'
  if (isReleaseRole(role, 'merge') && !wait) {
    const handoff = getDb()
      .$client.prepare(
        'SELECT mode_generation FROM release_merge_handoffs WHERE id=? AND task_id=? AND evidence_visit_id=? AND lifecycle_id=? AND generation=?',
      )
      .get(receiptId, taskId, visitId, lifecycle.id, lifecycle.generation) as { mode_generation: number } | undefined
    if (!handoff) return '缺少合併截圖及修正通知的有效交接。'
    return store.authorityCurrent(lifecycle.id, lifecycle.generation, handoff.mode_generation)
      ? null
      : '發布控制已換代，合併交接待重新確認。'
  }
  const receipt = getDb()
    .$client.prepare(
      'SELECT kind,generation,payload FROM release_stage_receipts WHERE id=? AND task_id=? AND visit_id=? AND record_id=?',
    )
    .get(receiptId, taskId, visitId, recordId) as { kind: string; generation: number; payload: string } | undefined
  if (!receipt || receipt.generation !== lifecycle.generation) return '驗證收據不屬於本次執行。'
  const payload = JSON.parse(receipt.payload)
  if (
    receipt.kind !== role ||
    payload.decision !== output.decision ||
    payload.planRevision !== lifecycle.plan_revision
  )
    return '驗證結果或計畫已變更，請重新確認交接。'
  if (!store.authorityCurrent(lifecycle.id, lifecycle.generation, payload.modeGeneration))
    return '發布控制已換代，驗證結果待重新確認。'
  if (isReleaseRole(role, 'finalize')) return releaseCompletionBlocker(taskId, visitId)
  if (store.readyForRound(taskId, 'initial')) return '首輪上線查驗尚未通過。'
  if (
    isReleaseRole(role, 'initial') &&
    output.decision !== (store.readyForRound(taskId, 'observation') ? 'observe' : 'ready')
  )
    return '觀察計畫與出口不符。'
  if (isReleaseRole(role, 'observation') && store.readyForRound(taskId, 'observation'))
    return '尚有必要觀察未完成。'
  return null
}
export function releaseWaitOutput(output: Record<string, unknown> | null): boolean {
  return !!output && Object.hasOwn(output, 'releaseWait')
}

/** Pure durable due check: idle tickets consume no agent execution. */
export function releaseVisitReady(taskId: string, visitId: string): boolean {
  if (!releaseOwned(taskId)) return true
  try {
    assertReleasePolicy(taskId)
  } catch {
    return false
  }
  const wait = getDb()
    .$client.prepare('SELECT due_at FROM release_visit_waits WHERE visit_id=? AND task_id=?')
    .get(visitId, taskId) as { due_at: number } | undefined
  if (wait && wait.due_at > Date.now()) return false
  const lifecycle = releaseStore().lifecycle(taskId)
  if (
    lifecycle &&
    getDb()
      .$client.prepare(
        "SELECT id FROM release_effects WHERE lifecycle_id=? AND (state IN ('sending','uncertain','blocked') OR (state='pending' AND json_valid(readback) AND (json_extract(readback,'$.safeRetry.modeGeneration')=? OR json_type(readback,'$.safeRetry.repairReceipt')='text'))) LIMIT 1",
      )
      .get(lifecycle.id, releaseStore().control().generation)
  )
    return false
  const role = releaseRoleForVisit(visitId)
  if (!isReleaseRole(role, 'initial', 'observation')) return true
  if (pendingReleaseReport(taskId, visitId)) return true
  const ready = releaseStore().readyForRound(taskId, isReleaseRole(role, 'initial') ? 'initial' : 'observation')
  return ready === null || (ready.dueAt <= Date.now() && !['fail', 'blocked'].includes(ready.status))
}
/** Called after general quota admission, before allocating the runner record. */
export function claimReleaseRun(
  taskId: string,
  visitId: string,
  recordId: string,
  runnerAlive: (visitId: string) => boolean,
): void {
  const role = releaseRoleForVisit(visitId)
  if (!releaseOwned(taskId)) return
  assertReleasePolicy(taskId)
  if (!releaseVisitReady(taskId, visitId)) throw new ReleaseWait('等待排定的查驗時間。', Date.now() + 60_000)
  if (!isReleaseRole(role, 'initial', 'observation')) return
  const store = releaseStore(),
    lifecycle = store.lifecycle(taskId)
  if (!lifecycle) throw new ValidationError('發布紀錄尚未建立。')
  const kind = isReleaseRole(role, 'initial') ? 'initial' : 'observation'
  if (pendingReleaseReport(taskId, visitId)) {
    store.reserveRecovery(taskId, lifecycle.generation, visitId, runnerAlive)
    return
  }
  if (!store.readyForRound(taskId, kind)) {
    store.reserveRecovery(taskId, lifecycle.generation, visitId, runnerAlive)
    return
  }
  const claim = store.claimDue(taskId, lifecycle.generation, visitId, runnerAlive, kind)
  if (!claim) throw new ReleaseWait('此輪仍由原執行處理，保留等待。', Date.now() + 60_000)
  getDb().$client.prepare('INSERT INTO release_round_owners VALUES(?,?)').run(recordId, JSON.stringify(claim))
}
export function acceptedReleaseRound(taskId: string, visitId: string) {
  const store = releaseStore(),
    lifecycle = store.lifecycle(taskId)
  if (!lifecycle) return null
  // A PASS carried into the current plan keeps the visit and attempt that accepted it; it resolves only
  // through verified provenance, so the current route recovers without a new check, report or count.
  const row = getDb()
    .$client.prepare(
      `SELECT r.plan_revision,r.slot_id,r.fence,r.result,r.status,c.slot_id IS NOT NULL AS carried FROM release_rounds r
    LEFT JOIN release_round_carries c ON c.lifecycle_id=r.lifecycle_id AND c.plan_revision=r.plan_revision AND c.slot_id=r.slot_id
    WHERE r.lifecycle_id=? AND r.visit_id=? AND r.result IS NOT NULL AND r.status IN ('pass','fail','blocked')
    AND (r.slot_id='initial' OR r.plan_revision=?) ORDER BY json_extract(r.result,'$.completedAt') DESC,
      (SELECT MAX(a.rowid) FROM release_attempts a WHERE a.lifecycle_id=r.lifecycle_id AND a.plan_revision=COALESCE(c.origin_revision,r.plan_revision) AND a.slot_id=r.slot_id AND a.fence=COALESCE(c.origin_fence,r.fence)) DESC, r.slot_id DESC LIMIT 1`,
    )
    .get(lifecycle.id, visitId, lifecycle.plan_revision) as
    | { plan_revision: number; slot_id: string; fence: number; result: string; status: string; carried: number }
    | undefined
  if (!row || (row.carried && !store.carriedRound(lifecycle.id, row.plan_revision, row.slot_id))) return null
  const { carried: _carried, ...round } = row
  return round
}
export function pendingReleaseReport(taskId: string, visitId: string): boolean {
  const store = releaseStore(),
    lifecycle = store.lifecycle(taskId),
    round = acceptedReleaseRound(taskId, visitId)
  if (!lifecycle || !round) return false
  return !getDb()
    .$client.prepare(
      "SELECT id FROM release_effects WHERE lifecycle_id=? AND kind='round_report' AND logical_key=? AND state='confirmed'",
    )
    .get(lifecycle.id, store.roundReportKey(taskId, round.slot_id))
}
export function releaseClaim(recordId: string): ReleaseRoundClaim {
  const row = getDb().$client.prepare('SELECT claim FROM release_round_owners WHERE record_id=?').get(recordId) as
    { claim: string } | undefined
  if (!row) throw new ValidationError('目前執行沒有取得查驗輪次。')
  return JSON.parse(row.claim)
}
export function releasePrompt(taskId: string, recordId: string): string | null {
  if (!releaseOwned(taskId)) return null
  const row = getDb().$client.prepare('SELECT claim FROM release_round_owners WHERE record_id=?').get(recordId) as
    { claim: string } | undefined
  return `Release lifecycle: use the capability-bound release handlers documented in docs/release-verification.md in the Atelier source checkout. Never post lifecycle comments directly. Current status: ${JSON.stringify(releaseStore().status(taskId))}. ${row ? `Assigned round: ${row.claim}` : ''}`
}
export function releaseDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
