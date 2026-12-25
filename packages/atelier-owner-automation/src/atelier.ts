import { wakeKernel } from './owners'
import type Database from 'better-sqlite3'
import { hostname } from 'node:os'
import type { OwnerAutomationHost } from '@atelier-main/owner-automation-host'
import type { AtelierDueWake } from '@atelier-main/atelier-owner'
import type { OwnerTaskState } from '@atelier-main/owner-task-state'
import type { OwnerBet } from '@atelier-shared/contracts/atelier-owner'

/** Autonomous Atelier Owner wakes share the core's admission and receipt path with manual wakes. */
export function createAtelierOwnerSchedule(host: OwnerAutomationHost['atelier']) {
  const {
    client, ATELIER_CHAT_OWNER, OWNER_TIMING, OWNER_ROTATE_AFTER_MESSAGES, archiveOwnerChat, createOwnerChat,
    pendingChatMessages, openOwnerSignals, readOwnerState, writeOwnerState, ownerTaskState, dueTaskRecoveries,
    recoveryBrief, noteTaskRecoveryAttempt, incidentState, ownerSettings, prepareAtelierOwnerWake,
    listOwnerChats, runAtelierOwnerWake
  } = host
  const iso = (at: number) => new Date(at).toISOString()

  /** Rotate only this idle chat; other open chats retain their history and sessions. */
  function rotateOwnerConversation(db: Database.Database, conversationId: string, now: number): string {
    const count = (db.prepare('SELECT count(*) AS n FROM messages WHERE conversation_id=?').get(conversationId) as { n: number }).n
    if (count <= OWNER_ROTATE_AFTER_MESSAGES || ownerBusy(db, conversationId)) return conversationId
    return db.transaction(() => {
      archiveOwnerChat(db, ATELIER_CHAT_OWNER, conversationId, now)
      return createOwnerChat(db, ATELIER_CHAT_OWNER, now).conversationId
    }).immediate()
  }

  /** An accepted turn or deferred intent still owns the conversation. */
  function ownerBusy(db: Database.Database, conversationId: string): boolean {
    const turn = db.prepare('SELECT completed_at FROM chat_turns WHERE conversation_id=? ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .get(conversationId) as { completed_at: number | null } | undefined
    return (!!turn && turn.completed_at === null) || pendingChatMessages(conversationId).length > 0
  }

  function collectAtelierDue(db: Database.Database, now: number): AtelierDueWake[] {
    const due: AtelierDueWake[] = []
    const host = hostname()

    const signals = openOwnerSignals(db)
    const signalCursor = readOwnerState<number>(db, 'cursor:signals') ?? 0
    const snapshot = wakeKernel()
    const examples: string[] = []
    for (let i = 0; i < signals.length; i++) {
      const signal = signals[i]
      if (snapshot.signal(signal.updatedAt, signalCursor)) {
        examples.push(`${signal.id} ${signal.kind}${signal.ask ? `/${signal.ask}` : ''}`)
      }
    }
    const updated = snapshot.signal_count()
    if (updated) {
      const latest = snapshot.latest_signal()
      due.push({ reason: 'signals', standalone: !!snapshot.remind(now - (readOwnerState<number>(db, 'last-signals-wake') ?? 0), OWNER_TIMING.signalCoalesceMs, false),
        detail: `signals: ${updated} new or recurring (${examples.join(', ')}${updated > examples.length ? ', …' : ''}); ${signals.length} open`,
        commit: () => { writeOwnerState(db, 'cursor:signals', Math.max(latest, readOwnerState<number>(db, 'cursor:signals') ?? 0)); writeOwnerState(db, 'last-signals-wake', now) } })
    }

    const dueBets = readOwnerState<string[]>(db, 'due-bets') ?? []
    if (dueBets.length) {
      const lines = dueBets.map(id => {
        const bet = db.prepare('SELECT body FROM owner_bets WHERE id=?').get(id) as { body: string } | undefined
        const parsed = bet ? JSON.parse(bet.body) as OwnerBet : null
        const verdict = parsed?.measurement?.verdict ?? 'unknown'
        const fixes = parsed?.overlappingFixes ?? []
        return `${id} ${parsed?.counter ?? ''} verdict=${verdict}${verdict === 'regressed' ? ' (revert required: owner.bet.revert, then undo the change)' : ''}${fixes.length ? `; ${fixes.length} owner fix(es) landed in its window: ${fixes.map(fix => fix.fixId).join(', ')}` : ''}`
      })
      due.push({ reason: 'bet_due', standalone: true, priority: true, detail: `bet_due: ${lines.join('; ')}`,
        commit: () => writeOwnerState(db, 'due-bets', (readOwnerState<string[]>(db, 'due-bets') ?? []).filter(id => !dueBets.includes(id))) })
    }

    const links = db.prepare('SELECT task_id FROM owner_task_links ORDER BY created_at DESC LIMIT 200').all() as Array<{ task_id: string }>
    if (links.length) {
      const known = readOwnerState<Record<string, OwnerTaskState>>(db, 'task-states') ?? {}
      const changed: Record<string, OwnerTaskState> = {}
      for (const { task_id: id } of links) {
        const state = ownerTaskState(db, id)
        if (state !== known[id]) changed[id] = state
      }
      // Track progress without a wake; explicit task subscriptions belong to monitors.
      if (Object.keys(changed).length) writeOwnerState(db, 'task-states', { ...known, ...changed })
    }

    const recoveries = dueTaskRecoveries(db, 'atelier', now)
    if (recoveries.length) due.push({ reason: 'task_recovery', standalone: true, detail: recoveryBrief(recoveries),
      start: runId => writeOwnerState(db, 'task-recovery-run:atelier', { runId,
        episodes: recoveries.map(({ taskId, visitId, escalationAt }) => ({ taskId, visitId, escalationAt })) }),
      commit: () => { for (const row of recoveries) noteTaskRecoveryAttempt(db, 'atelier', row, now) } })

    const circuit = incidentState<{ circuit: { at: number; reason: string } | null }>(db, `safety:${host}`)?.circuit ?? null
    if (circuit && readOwnerState<number>(db, 'cursor:circuit') !== circuit.at) {
      due.push({ reason: 'circuit', standalone: true, priority: true, detail: `circuit: incident sensor circuit open since ${iso(circuit.at)} (${circuit.reason})`,
        commit: () => writeOwnerState(db, 'cursor:circuit', circuit.at) })
    }

    // An open circuit stops discovery by design; the circuit wake covers it.
    if (!circuit && incidentState<{ enabled?: boolean }>(db, `settings:${host}`)?.enabled) {
      const checkedAt = incidentState<{ checkedAt?: number }>(db, `coverage:${host}`)?.checkedAt ?? 0
      const notice = readOwnerState<{ checkedAt: number; at: number }>(db, 'cursor:coverage')
      if (snapshot.coverage(now, checkedAt, OWNER_TIMING.coverageStaleMs, notice?.checkedAt === checkedAt, notice?.at ?? 0, OWNER_TIMING.coverageWakeMs)) {
        due.push({ reason: 'coverage_stale', standalone: true, detail: `coverage_stale: incident sensor coverage last checked ${checkedAt ? iso(checkedAt) : 'never'}`,
          commit: () => writeOwnerState(db, 'cursor:coverage', { checkedAt, at: now }) })
      }
    }
    return due
  }

  /** One sweep: bookkeeping first, then at most one combined wake. */
  async function ownerSweep(now: number): Promise<void> {
    const db = client()
    if (!ownerSettings(db).enabled) return
    await prepareAtelierOwnerWake(db, now)
    for (const chat of listOwnerChats(db, 'atelier', { archived: false })) rotateOwnerConversation(db, chat.conversationId, now)
    await runAtelierOwnerWake({ manual: false, now })
  }

  let started = false
  /** Periodic, single-flight, unref'd; starts only the sweep, which itself does
   * nothing until owner.configure {enabled:true}. */
  function startAtelierOwner(): () => void {
    if (started) return () => {}
    started = true
    let stopped = false, busy = false, timer: ReturnType<typeof setTimeout> | undefined
    const loop = async () => {
      if (stopped || busy) return
      busy = true
      try {
        await ownerSweep(Date.now())
        writeOwnerState(client(), 'service-error', null)
      } catch (error) {
        try { writeOwnerState(client(), 'service-error', { at: Date.now(), error: error instanceof Error ? error.message.slice(0, 500) : String(error) }) } catch { /* reported next sweep */ }
      } finally {
        busy = false
        if (!stopped) { timer = setTimeout(() => void loop(), OWNER_TIMING.sweepMs); timer.unref() }
      }
    }
    timer = setTimeout(() => void loop(), OWNER_TIMING.firstSweepMs); timer.unref()
    return () => { stopped = true; clearTimeout(timer); started = false }
  }

  return { collectAtelierDue, sweepAtelierOwner: ownerSweep, startAtelierOwner }
}
