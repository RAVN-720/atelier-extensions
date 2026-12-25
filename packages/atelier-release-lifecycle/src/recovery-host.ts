import { getDb, recovery, recoveryPosition, recoverySql as sql, isReleaseRole, releaseRoleForVisit,
  ValidationError, releaseTrackerProviderIds, ReleaseTrackerUnavailable, releaseReportProse, legacyReleaseTrackerId } from './host'
import { randomUUID } from 'node:crypto'
import { recheckReleaseEvidence } from './release-evidence'
import { acceptedReleaseRound, pendingReleaseReport, releaseReceipt, releaseSourceLinkIntact, retainedIds,
  assertReleasePolicy, releaseCompletedSinceEnd, releaseCompletionBlocker, releaseEndAwaitingTask, releaseOwned, releaseStore } from './release-runtime'
import { executeReleaseEffect } from './release-effects'
import type Database from 'better-sqlite3'
import type { ReleaseEffectKind } from '@atelier-shared/release-lifecycle'

type RecoverableEffect = {
  id: string
  task_id: string
  generation: number
  kind: ReleaseEffectKind
  logical_key: string
  payload: string
  scope: string
  state: string
}
const recovering = new Set<string>()
const scanAfterByDb = new WeakMap<Database.Database, string>()

function storedInput(effect: RecoverableEffect): Record<string, unknown> {
  const payload = JSON.parse(effect.payload) as Record<string, unknown>
  if (effect.kind === 'image_upload') return { evidenceId: payload.evidenceId }
  if (effect.kind === 'complete_issue') return {}
  if (typeof payload.body !== 'string') throw new ValidationError('已保存的回報內容損毀，不能自動查證。')
  // The writer owns these embeds; reconstruction must reproduce the frozen hash.
  const body = releaseReportProse(payload.body)
  return { body, evidenceIds: payload.evidenceIds }
}

/** Existing pickup cadence calls this; idle waits and remote reconciliation launch no model. */
export async function reconcileStoredReleaseEffects(
  currentForTask: (taskId: string) => void,
  onSettled: (taskId: string) => void,
): Promise<{ checked: number; confirmed: number }> {
  const store = releaseStore()
  const control = store.control()
  if (!recovery.scanOpen(control.mode === 'active', !!control.circuitReason, control.cooldownUntil > Date.now(), recovering.size)) {
    return { checked: 0, confirmed: 0 }
  }
  let scanAfter = scanAfterByDb.get(store.db) ?? ''
  const query = store.db.prepare(sql.candidates)
  const defer = (id: string) => store.db.prepare(sql.defer).run(Date.now() + 60000, id)
  const trackers = JSON.stringify(releaseTrackerProviderIds())
  const dueAfter = (id: string) => query.all(control.generation, Date.now(), id, legacyReleaseTrackerId, trackers) as Array<Omit<RecoverableEffect, 'payload'>>
  let candidates = dueAfter(scanAfter)
  if (!candidates.length && scanAfter) {
    scanAfter = ''
    candidates = dueAfter(scanAfter)
  }
  const selected: RecoverableEffect[] = [],
    scopes = new Set<string>()
  for (const candidate of candidates) {
    if (!recovery.hasCapacity(selected.length + recovering.size)) break
    scanAfter = candidate.id
    if (recovering.has(candidate.id) || scopes.has(candidate.scope)) continue
    try {
      currentForTask(candidate.task_id)
    } catch {
      continue
    }
    const row = store.db.prepare(sql.payload).get(candidate.id) as
      { payload: string } | undefined
    if (!row || Buffer.byteLength(row.payload) > 65536) {
      store.audit('effect-recovery-invalid', null, {
        taskId: candidate.task_id,
        effectId: candidate.id,
        outcome: 'missing-or-oversized-payload',
      })
      defer(candidate.id)
      continue
    }
    selected.push({ ...candidate, payload: row.payload })
    scopes.add(candidate.scope)
  }
  scanAfterByDb.set(store.db, scanAfter)
  // Reserve before the first await so overlapping pickup sweeps cannot double-admit.
  for (const effect of selected) recovering.add(effect.id)
  let confirmed = 0
  await Promise.all(
    selected.map(async (effect) => {
      try {
        const current = () => {
          currentForTask(effect.task_id)
          const row = store.db
            .prepare(sql.current)
            .get(effect.id) as { state: string; readback: string | null; payload_hash: string } | undefined
          const marker = row?.readback ? JSON.parse(row.readback)?.safeRetry : null
          const sameMode = store.control().generation === control.generation
          if (!row || !recovery.effectCurrent(
            sameMode, row.state === 'sending', row.state === 'uncertain', row.state === 'confirmed',
            effect.state === 'pending', row.state === 'pending', marker?.kind === 'no_mutation_dispatched',
            marker?.modeGeneration === control.generation, typeof marker?.repairReceipt === 'string',
            marker?.payloadHash === row.payload_hash,
          )) throw new ValidationError('此操作已不是待查證的既有回報。')
          store.scope(effect.task_id, effect.generation)
        }
        current()
        const result = await executeReleaseEffect({
          taskId: effect.task_id,
          generation: effect.generation,
          kind: effect.kind,
          logicalKey: effect.logical_key,
          payload: storedInput(effect),
          current,
        })
        if (result.state === 'confirmed') {
          confirmed++
          try {
            onSettled(effect.task_id)
          } catch {
            store.audit('effect-route-pending', null, { taskId: effect.task_id, effectId: effect.id })
          }
        }
      } catch (error) {
        if (error instanceof ReleaseTrackerUnavailable) return
        // Preserve a visible, paced hold even if malformed input failed before entering the writer.
        defer(effect.id)
        store.audit('effect-recovery-held', null, {
          taskId: effect.task_id,
          effectId: effect.id,
          outcome: 'unconfirmed',
        })
      } finally {
        recovering.delete(effect.id)
      }
    }),
  )
  return { checked: selected.length, confirmed }
}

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
  const open = (query: string) => db.prepare(query).all(taskId) as Array<{ id: string; kind: string; status: string }>
  const active = open(sql.active), unrouted = open(sql.unrouted), unmarked = open(sql.unmarked)
  if (db.prepare(sql.pending).get(taskId)) return null
  const position = recoveryPosition(active.length, unrouted.length, unmarked.length, active[0]?.kind === 'end')
  if (position === 'blocked') return null
  // A previously completed task may have been reopened on purpose.
  if (active[0]?.kind === 'end' && releaseCompletedSinceEnd(taskId, [active[0].id])) return null
  if (position === 'settled') {
    const settled = releaseEndAwaitingTask(taskId)
    return settled ? { visitId: settled[0], kind: 'end', settled: true } : null
  }
  if (position === 'emitted') {
    const signals = db.prepare(sql.signals).get(active[0].id, unmarked[0].id) as { total: number; invalid: number | null }
    if (!recovery.signalsValid(!!signals.total, signals.invalid === 0)) return null
    return finalizeResult(taskId, unmarked[0], lifecycle)
  }
  const visit = position === 'active' ? active[0] : unrouted[0]
  if (visit.kind === 'end') return { visitId: visit.id, kind: 'end' }
  return finalizeResult(taskId, visit, lifecycle)
}

/** The finalize visit's own committed, host-receipted `verified` result for the current plan, or null. */
function finalizeResult(
  taskId: string,
  visit: { id: string; kind: string; status: string },
  lifecycle: { generation: number; plan_revision: number },
): Position | null {
  const db = getDb().$client
  if (visit.kind !== 'stage' || !isReleaseRole(releaseRoleForVisit(visit.id), 'finalize')) return null
  if (
    db
      .prepare(sql.paused)
      .get(visit.id)
  )
    return null
  const record = db
    .prepare(sql.record)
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
      const committed = db.prepare(sql.committed)
        .pluck().get(visit.id, taskId) as string | null | undefined
      if (JSON.stringify(JSON.parse(committed ?? '')) !== JSON.stringify(output)) return null
    } catch {
      return null
    }
  }
  // The original result keeps its identity: only its own finalize receipt for this lifecycle and plan qualifies.
  const receipt = db
    .prepare(sql.receipt)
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
  if (!recovery.receiptMatches(payload.decision === 'verified', payload.planRevision === lifecycle.plan_revision,
    typeof payload.modeGeneration === 'number')) return null
  if ((payload.modeGeneration as number) > releaseStore().control().generation) return null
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
    const after = getDb().$client.prepare(sql.state).get(due.effectId) as
      { state: string } | undefined
    if (after?.state === 'confirmed' && store.completionReadbackDue(taskId)?.effectId === due.effectId)
      return 'skipped'
  } finally {
    refreshing.delete(taskId)
  }
  const db = getDb().$client
  const update = [position.visitId, position.settled ? 1 : 0] as const
  if (settled) {
    db.prepare(sql.clear).run(...update)
    store.audit('completion-readback-refreshed', lifecycle.id, { visitId: position.visitId, effectId: due.effectId })
    onSettled(taskId)
    return 'refreshed'
  }
  const reason =
    releaseCompletionBlocker(taskId, position.kind === 'finalize' ? position.visitId : undefined) ??
    '最終完成狀態尚未回讀確認。'
  db.prepare(sql.hold).run(reason, ...update)
  store.audit('completion-readback-held', lifecycle.id, { visitId: position.visitId, effectId: due.effectId, reason })
  return 'held'
}

type Store = ReturnType<typeof releaseStore>
type Lifecycle = NonNullable<ReturnType<Store['lifecycle']>>
type Previous = { status: string; created_at: number; user_paused_at: number | null }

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
  const observation = isReleaseRole(role, 'observation')
  const initial = !(observation && pending) && isReleaseRole(role, 'initial')
  return [null, 'observe', 'ready', 'all_pass'][recovery.roundRoute(observation, initial, !!pending)] ?? null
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
  const staleHandoffs = db.prepare(sql.handoffs)
    .get(lifecycle.id, lifecycle.generation, modeGeneration) as { n: number }
  const staleReceipts = db.prepare(sql.receipts)
    .get(taskId, lifecycle.generation, modeGeneration) as { n: number }
  const checks = recovery.attestationChecks(!!staleHandoffs.n, !!staleReceipts.n)
  if (!checks) return false
  try {
    store.scope(taskId, lifecycle.generation)
  } catch {
    return false
  }
  // An operation whose outcome is unknown or blocked is resolved by readback or repair first.
  if (db.prepare(sql.holding).get(lifecycle.id)) return false
  if (checks === 2 && (!db.prepare(sql.proof).get(lifecycle.id) || !db.prepare(sql.notice).get(lifecycle.id))) return false
  // A changed source link or screenshot latches the circuit and stops here.
  if (!releaseSourceLinkIntact(taskId)) return false
  const evidence = retainedIds(db, lifecycle.id)
  try {
    for (const id of evidence) recheckReleaseEvidence(id, taskId)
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
  if (!isReleaseRole(role, 'initial', 'observation', 'finalize')) return false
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
    db.prepare(sql.running).get(visitId) || db.prepare(sql.paused).get(visitId)
  )
    return false
  const visit = db.prepare(sql.visit)
    .get(visitId, taskId) as { node_id: string } | undefined
  // Never load a failed attempt's output just to check its routing metadata.
  const previous = db.prepare(sql.previous)
    .get(visitId) as Previous | undefined
  if (!visit || !previous || !recovery.routeOpen(previous.user_paused_at != null, previous.status === 'done', previous.status === 'running'))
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
    db.prepare(sql.route).run(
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
