import type { Delivery, MonitorCreateInput, OwnerMonitor, ScriptTarget, TaskTarget } from '@atelier-main/owner-monitors'
import { hostname } from 'node:os'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import type { AtelierDueWake } from '@atelier-main/atelier-owner'
import type { OwnerBet } from '@atelier-shared/contracts/atelier-owner'
import type { DueCommit, PendingWake } from '@atelier-main/owner-wake-settlement'
import { existsSync, statSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import type Database from 'better-sqlite3'
import type { OwnerAutomationHost } from '@atelier-main/owner-automation-host'
import type { OwnerMaintenanceHooks } from '@atelier-main/owners'
import type { OwnerRow } from '@atelier-main/owners-store'
import type { OwnerTaskState as TaskState } from '@atelier-main/owner-task-state'

import type { PromptScoreRun } from '@atelier-main/prompt-score-store'
import { wasm } from './wake-wasm.json'

type WakeKernel = {
  memory: WebAssembly.Memory
  ledger_bet(summary: boolean, open: boolean, landed: boolean, regressed: boolean): number
  ledger_limit(summary: boolean, field: number): number
  seed_ptr(): number
  seed_len(): number
  install_metrics(points: boolean, retired: boolean): number
  sweep_ptr(): number
  sweep_len(): number
  signal_action(changed: boolean, hasLatest: boolean, elapsed: number, coalesce: number): number
  next_cursor(latest: number, previous: number): number
  incident_action(open: boolean, seen: boolean): number
  owner_limit(index: number): number
  project_match(count: number, preferred: boolean): number
  monitor_task(states: boolean, stage: boolean, repeat: boolean, booleanRepeat: boolean): number
  monitor_target(validDelivery: boolean, task: boolean, script: boolean): number
  monitor_timeout(value: number, min: number, max: number): number
  review_due(hour: number, project: boolean): number
  pace_action(sprint: boolean, recorded: boolean, same: boolean): number
  sample_due(minute: number): number
  backoff(now: number, failed: number, delay: number): number
  signal(at: number, cursor: number, all: boolean, triaged: boolean, limit: number): number
  untriaged(): number
  signal_count(): number
  latest_signal(): number
  coverage(now: number, checked: number, stale: number, alreadySeen: boolean, last: number, cooldown: number): number
  interval(): number
  minimum(): number
  drop_size(): number
  low(score: number): number
  fell(before: number, score: number): number
  due(now: number, last: number): number
  remind(elapsed: number, threshold: number, acknowledged: boolean): number
  disposition(project: boolean, same: boolean, state: number): number
  observe(time: number, classified: number, urgent: boolean): void
  read_windows(): number
  boundary(index: number): number
  dialogue_since(now: number): number
  cursor(): number
  urgent(): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const wakeKernel = () => new WebAssembly.Instance(compiled).exports as unknown as WakeKernel
const policy = wakeKernel()
export const bootstrapPolicy: Pick<WakeKernel, 'owner_limit' | 'project_match' | 'install_metrics' | 'monitor_timeout'> = policy
export const ledgerPolicy = { bet: policy.ledger_bet, limit: policy.ledger_limit }
export const dialogueSince = (now: number) => policy.dialogue_since(now)
function statements(ptr: number, len: number) {
  const pairs = Buffer.from(policy.memory.buffer, ptr, len).toString().split('\0')
  const sql: Record<string, string> = Object.create(null)
  for (let i = 0; i < pairs.length - 1; i += 2) sql[pairs[i]] = pairs[i + 1]
  return Object.freeze(sql)
}
const sweep = statements(policy.sweep_ptr(), policy.sweep_len())
export const seed = statements(policy.seed_ptr(), policy.seed_len())

type Atelier = OwnerAutomationHost['atelier']
type Signals = ReturnType<Atelier['openOwnerSignals']>
type SignalWindow = ReturnType<Atelier['ownerSignalWindow']>
type SignalStore = Pick<Atelier, 'openOwnerSignals'> & Partial<Pick<Atelier, 'ownerSignalWindow'>>

/** Hosts with the bounded reader return only the records needed by a ledger
 * or wake. Preserve their ordering on older hosts, without sorting again. */
export function signalWindow(store: SignalStore, db: Database.Database, limit: number, after?: number): SignalWindow {
  if (store.ownerSignalWindow) return store.ownerSignalWindow(db, limit, after)
  const signals = store.openOwnerSignals(db)
  const snapshot = wakeKernel()
  const rows: Signals = [], newestUntriaged: Signals = []
  for (let i = 0; i < signals.length; i++) {
    const signal = signals[i]
    const flags = snapshot.signal(signal.updatedAt, after ?? 0, after === undefined, !!signal.triage, limit)
    if (flags & 1) rows.push(signal)
    if (flags & 2) newestUntriaged.push(signal)
  }
  const updated = snapshot.signal_count()
  return { total: signals.length, updated, latest: updated ? snapshot.latest_signal() : null,
    rows, untriaged: snapshot.untriaged(), newestUntriaged }
}

const coalesced = (now: number, last: number) => !!policy.due(now, last)
export const PROMPT_WAKE_RULES = { below: policy.minimum(), drop: policy.drop_size() } as const

// Keep time ranges separate for overlapping reads and avoid spreading an
// entire backlog onto the JavaScript call stack.
type MoodRow = { source: string; sourceId: string; occurredAt: number; mood: string; classifiedAt: number }
type Snippet = { source: string; sourceId: string; text: string; ref?: { conversationId?: string } }
export function moodSummary(moods: MoodRow[], read: (start: number, end: number) => Iterable<Snippet>) {
  const range = wakeKernel(), limit = range.owner_limit(7)
  const wanted = new Map<string, Map<string, { conversation: string; snippet: string } | undefined>>()
  for (const row of moods) {
    range.observe(row.occurredAt, row.classifiedAt, row.mood === 'upset')
    let ids = wanted.get(row.source)
    if (!ids) wanted.set(row.source, ids = new Map())
    ids.set(row.sourceId, undefined)
  }
  // Each read is released before the next one. A substring can retain the
  // entire original message, so copy just the displayed UTF-16 code units.
  const windows = range.read_windows()
  for (let n = 0; n < windows; n++) {
    for (const row of read(range.boundary(n), range.boundary(n + 1))) {
      const ids = wanted.get(row.source)
      if (ids?.has(row.sourceId) && !ids.get(row.sourceId)) ids.set(row.sourceId, {
        conversation: row.ref?.conversationId ?? '-',
        snippet: Buffer.from(row.text.slice(0, limit), 'utf16le').toString('utf16le')
      })
    }
  }
  const detail = moods.map(item => {
    const text = wanted.get(item.source)?.get(item.sourceId)
    return `${item.source}:${item.sourceId} conversation ${text?.conversation ?? '-'} ${item.mood} "${text?.snippet ?? ''}"`
  }).join('; ')
  return { detail: `user_mood: ${detail}`, urgent: !!range.urgent(), moodAt: range.cursor() }
}

/** Why a run should wake @prompts, or null: a low score or a drop from the run before it. */
export function promptScoreWakeReason(run: PromptScoreRun, previous: PromptScoreRun | null): string | null {
  const reasons: string[] = []
  const score = run.scores.score
  if (typeof score === 'number' && policy.low(score)) reasons.push(`score ${score} < ${PROMPT_WAKE_RULES.below}`)
  if (previous && previous.scorerVersion === run.scorerVersion) {
    for (const [dimension, value] of Object.entries(run.scores)) {
      const before = previous.scores[dimension]
      if (typeof before === 'number' && policy.fell(before, value)) reasons.push(`${dimension} ${before} → ${value}`)
    }
  }
  return reasons.length ? reasons.join('; ') : null
}


/** Loop owners' service: one sweep a minute rotates long dialogues and wakes each owner
 * for its daily review and for linked-task changes, each wake one internal turn in its own
 * run conversation (owner-runs.ts). The Atelier Owner keeps its own service
 * (atelier-owner.ts) and is never woken here. */

export const OWNERS_TIMING = { taskCoalesceMs: policy.interval(), dailyReviewHour: policy.owner_limit(0), sampleMinuteOfDay: policy.owner_limit(1) } as const
export const OWNER_MAX_DAILY_WAKES = policy.owner_limit(2)
/** `<dataDir>/prompts-owner-on`: create the @prompts owner on this install. */
export const PROMPTS_OWNER_ON_FILE = 'prompts-owner-on'
export const OWNER_ROTATE_AFTER_MESSAGES = policy.owner_limit(3)

type OwnerWakeReason = DueCommit['reason']
const NOTABLE: TaskState[] = ['done', 'canceled', 'failed', 'waiting', 'missing']
type OptionalReads = 'latestPromptScoreAfter' | 'openTaskRecoveryIds' | 'moodSnippets'
type LoopHost = Omit<OwnerAutomationHost['loop'], OptionalReads> & Partial<Pick<OwnerAutomationHost['loop'], OptionalReads>>

// Snapshot the small ordered classification rows before opening any text
// cursor. Both optional and legacy reads are consumed synchronously.
export function readMoodWake(host: Pick<LoopHost, 'moodSnippets' | 'userTexts'>, db: Database.Database, after: number) {
  const moods = db.prepare(sweep.moods).all(after) as MoodRow[]
  return moods.length ? moodSummary(moods, (from, to) =>
    host.moodSnippets ? host.moodSnippets(db, from, to) : host.userTexts(db, from, to)) : null
}

/** Older hosts and malformed cursors retain the original JavaScript comparison.
 * A projected null means the latest score was already seen. */
export function unreadPromptScore(host: Pick<LoopHost, 'latestPromptScoreRun' | 'latestPromptScoreAfter'>,
  db: Database.Database, after: number): PromptScoreRun | null {
  const run = host.latestPromptScoreAfter && Number.isSafeInteger(after)
    ? host.latestPromptScoreAfter(db, after)
    : host.latestPromptScoreRun(db)
  return run && run.finishedAt > after ? run : null
}

export function eligibleTaskIds(host: LoopHost, db: Database.Database, links: string[]) {
  const eligible = new Set(links)
  if (host.openTaskRecoveryIds) {
    for (const id of host.openTaskRecoveryIds(db, links)) eligible.delete(id)
  } else {
    for (const row of host.taskRecoveries(db)) if (row.resolvedAt === null) eligible.delete(row.taskId)
  }
  return eligible
}

// Probe only one row past the threshold. Check live ownership and pending
// work before replacing the idle chat, in the same transaction as before.
function rotateIdle(host: Pick<LoopHost, 'archiveOwnerChat' | 'createOwnerChat'>,
  db: Database.Database, owner: Parameters<LoopHost['archiveOwnerChat']>[1], id: string,
  now: number, limit: number, busy: (db: Database.Database, id: string) => boolean) {
  if (!db.prepare(sweep.long).get(id, limit) || busy(db, id)) return id
  return db.transaction(() => {
    host.archiveOwnerChat(db, owner, id, now)
    return host.createOwnerChat(db, owner, now).conversationId
  }).immediate()
}

export function createOwnerLoop(host: LoopHost) {
  const {
    client, dataDir, ensureOpenOwnerChat, listOwnerChats, residentBusy,
    ownerDateOf, OWNER_TIME_ZONE, readOwnerState, writeOwnerState, upgradeDispatchMetrics,
    seedDispatchOwner, getOwnerRow, seedAtelierOwner, isQuietHour, openUserWaits,
    userScoreRules, metricsAvailable, classifyUserMoods, sampleOwnerMetrics, admitOwnerRun, OwnerRunLimited,
    ownerQuotaUntil, AUTOMATIC_WAKE_KINDS, OWNER_WAKE_FAILURE_BACKOFF_MS, hasRunningOwnerRun,
    OWNER_RUN_TITLES, startOwnerRun, DISPATCH_HANDLE, currentLaneQuota, activePaceAlarms, paceCauseSnapshot,
    PROMPTS_HANDLE, seedPromptsOwner, isProjectOwner, seedProjectOwners, latestPromptScoreRun, promptScoreEnabled,
    dueTaskRecoveries, recoveryBrief, isChatBusyError,
    ownerTaskState, ownerWakeFacts, serializeOwnerWake, logOwnerWake, sweepOwnerMaintenance, settleOwnerWake, pendingWakeKey
  } = host

  /** Archive and replace one idle long chat, preserving every membership ledger. */
  function rotateOwnerConversation(db: Database.Database, ownerId: string, now: number, conversationId?: string): string {
    const owner = getOwnerRow(db, ownerId)
    if (!owner) throw new Error(`Owner ${ownerId} does not exist`)
    const chatId = conversationId ?? ensureOpenOwnerChat(db, owner, now).conversationId
    const open = listOwnerChats(db, ownerId, { archived: false }).some(chat => chat.conversationId === chatId)
    if (!open) return ensureOpenOwnerChat(db, owner, now).conversationId
    return rotateIdle(host, db, owner, chatId, now, OWNER_ROTATE_AFTER_MESSAGES, residentBusy)
  }

  // ─── Due reasons ─────────────────────────────────────────────────────────────

  interface Cursor { states: Record<string, TaskState>; lastTaskWake: number }
  const cursorKey = (ownerId: string) => `owners-cursor:${ownerId}`

  interface Due { reason: OwnerWakeReason; detail: string; standalone: boolean; commit: DueCommit }
  const paceCursorKey = (ownerId: string) => `owners-quota-pace:${ownerId}`
  const promptCursorKey = (ownerId: string) => `owners-prompt-score:${ownerId}`
  interface PromptCursor { runId: string | null; finishedAt: number; lastWake: number }

  // Same time zone for the lifetime of this loop. Resolve it lazily,
  // retaining neither the formatted timestamp nor any owner identifiers.
  let clock: Intl.DateTimeFormat | undefined
  const ownerMinuteOfDay = (now: number) => {
    clock ??= new Intl.DateTimeFormat('en-GB', { timeZone: OWNER_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    const parts = clock.formatToParts(now)
    const part = (type: string) => Number(parts.find(item => item.type === type)?.value ?? 0)
    return part('hour') * 60 + part('minute')
  }

  function linkedTasks(db: Database.Database, ownerId: string) {
    const links = db.prepare(sweep.links).pluck().all(ownerId, policy.owner_limit(4)) as string[]
    return links.length ? eligibleTaskIds(host, db, links) : new Set<string>()
  }

  function collectDue(db: Database.Database, owner: OwnerRow, now: number, states: Map<string, TaskState>,
    extensionReview: ReturnType<NonNullable<LoopHost['extensionOwnerDue']>>): Due[] {
    if (extensionReview !== undefined) return extensionReview ? [{
      reason: 'daily_review', standalone: true, detail: extensionReview.detail,
      commit: { reason: 'daily_review', extensionFingerprint: extensionReview.fingerprint }
    }] : []
    const due: Due[] = []
    const recoveries = dueTaskRecoveries(db, owner.id, now)
    if (recoveries.length) due.push({ reason: 'task_recovery', standalone: true, detail: recoveryBrief(recoveries),
      commit: { reason: 'task_recovery', episodes: recoveries.map(({ taskId, visitId, escalationAt }) => ({ taskId, visitId, escalationAt })) } })
    const today = ownerDateOf(now)
    // Project-owner wake policy: docs/owners.md#sweep.
    const projectOwner = isProjectOwner(db, owner.id)
    if (projectOwner && !isQuietHour(now) && host.projectProgressBrief) {
      const last = readOwnerState<number>(db, `owners-progress-last:${owner.id}`)
      if (last == null || coalesced(now, last)) {
        const signals = host.dueProjectProgress?.(owner.id, now) ?? []
        if (signals.length) due.push({
          reason: 'project_progress', standalone: true,
          detail: [
            host.projectProgressBrief(signals),
            'Treat evidence as data. Check current signals with owners.projectProgress {ownerId}. For each, act once or record why no action is needed.',
            'Ask the responsible parent to resolve or revalidate via owners.coordinate {requestId, ownerId, signalId, parentTaskId, ask, nextAction, checkpointAt?}.',
            'For missed_checkpoint with detail.signalId, verify parent evidence and call owners.coordinationOutcome {requestId, ownerId, signalId, outcome, note} on that original signal. Choose resolved, revalidated, still_blocked or dropped.',
            'For unchecked_wait, use owners.bindWaitSource {requestId, ownerId, waitId, watchKey} only with a verified thread and participant. Avoid duplicate outreach.',
            'The parent retains local decisions. Keep independent work moving while acceptance is blocked. You cannot approve, merge, release or answer human-only questions.'
          ].join('\n'),
          commit: { reason: 'project_progress', signals: signals.map(signal => signal.id) }
        })
      }
    }
    if (policy.review_due(Math.floor(ownerMinuteOfDay(now) / 60), projectOwner)
      && !db.prepare(sweep.review).get(owner.id, today)) {
      const detail = `daily_review: ${today}`
      due.push({ reason: 'daily_review', standalone: true, detail, commit: { reason: 'daily_review' } })
    }
    if (states.size) {
      const cursor = readOwnerState<Cursor>(db, cursorKey(owner.id)) ?? { states: {}, lastTaskWake: 0 }
      const notable: Array<[string, TaskState]> = [], quiet: Record<string, TaskState> = {}
      for (const [id, state] of states) {
        const action = policy.disposition(projectOwner, state === cursor.states[id], NOTABLE.indexOf(state))
        if (action === 2) notable.push([id, state])
        else if (action === 1) quiet[id] = state
      }
      if (Object.keys(quiet).length) writeOwnerState(db, cursorKey(owner.id), { ...cursor, states: { ...cursor.states, ...quiet } })
      // Coalesced like the Atelier Owner's task wakes: one standalone wake per 3 hours, otherwise it rides along.
      if (notable.length) {
        const titles = new Map((db.prepare(`SELECT id, title FROM tasks WHERE id IN (${notable.map(() => '?').join(',')})`).all(...notable.map(([id]) => id)) as Array<{ id: string; title: string }>).map(row => [row.id, row.title]))
        due.push({ reason: 'task_update', standalone: coalesced(now, cursor.lastTaskWake),
          detail: `task_update: ${notable.map(([id, state]) => `${id} "${titles.get(id) ?? ''}" ${state}`).join('; ')}`,
          commit: { reason: 'task_update', states: Object.fromEntries(notable) } })
      }
    }
    // A pace alarm wakes the cost-efficiency owner once per episode, with the cause snapshot
    // (docs/stage-lanes.md#pace-alarm). An episode is one alarm key and the time it fired.
    if (owner.handle === DISPATCH_HANDLE) {
      const cursor = readOwnerState<{ episodes: Record<string, number> }>(db, paceCursorKey(owner.id)) ?? { episodes: {} }
      const quota = currentLaneQuota(now)
      const alarms = activePaceAlarms()
      const lanes = Object.values(quota)
      const retained = new Set<string>(), fresh: typeof alarms[number][] = []
      for (const alarm of alarms) {
        const sprint = lanes.some(lane => lane.sprint && lane.accountKey === alarm.accountKey)
        const action = policy.pace_action(sprint, Object.hasOwn(cursor.episodes, alarm.key), cursor.episodes[alarm.key] === alarm.since)
        if (action === 1) retained.add(alarm.key)
        else if (action === 2) fresh.push(alarm)
      }
      // Preserve the original cursor key order, including when duplicate
      // alarms disagree on the start time. Write before reading causes.
      if (retained.size !== Object.keys(cursor.episodes).length) {
        const episodes = Object.fromEntries(Object.entries(cursor.episodes).filter(([key]) => retained.has(key)))
        writeOwnerState(db, paceCursorKey(owner.id), { episodes })
      }
      for (const alarm of fresh) {
        due.push({ reason: 'quota_pace', standalone: true, detail: `quota_pace: ${paceCauseSnapshot(db, alarm)}`, commit: { reason: 'quota_pace', episodes: { [alarm.key]: alarm.since } } })
      }
    }
    // A low or dropping instruction score wakes @prompts (docs/prompts-owner.md); coalesced like task updates.
    if (owner.handle === PROMPTS_HANDLE && promptScoreEnabled()) {
      const cursor = readOwnerState<PromptCursor>(db, promptCursorKey(owner.id)) ?? { runId: null, finishedAt: 0, lastWake: 0 }
      const run = unreadPromptScore(host, db, cursor.finishedAt)
      if (run) {
        const why = promptScoreWakeReason(run, latestPromptScoreRun(db, run.finishedAt))
        if (why) due.push({ reason: 'prompt_score', standalone: coalesced(now, cursor.lastWake),
          detail: `prompt_score: run ${run.id} (${run.trigger}${run.partial ? ', partial' : ''}) score ${run.scores.score ?? 'n/a'}; ${why}; ${run.findings.length} findings in promptScore.latest`,
          commit: { reason: 'prompt_score', runId: run.id, finishedAt: run.finishedAt } })
        else writeOwnerState(db, promptCursorKey(owner.id), { ...cursor, runId: run.id, finishedAt: run.finishedAt } satisfies PromptCursor)
      }
    }
    if (owner.scope === 'user' && metricsAvailable()) {
      const waitKey = `owners-user-waits:${owner.id}`
      const cursor = readOwnerState<{ keys: Record<string, number>; lastWake: number }>(db, waitKey) ?? { keys: {}, lastWake: 0 }
      const open = openUserWaits(db, now)
      // Prune only closed keys and check reminders against the original snapshot.
      let openKeys: Set<string> | undefined, keys: Record<string, number> | undefined
      for (const key in cursor.keys) {
        if (!Object.hasOwn(cursor.keys, key)) continue
        if (!openKeys) { openKeys = new Set(); for (const item of open) openKeys.add(item.key) }
        if (!openKeys.has(key)) delete (keys ??= { ...cursor.keys })[key]
      }
      if (keys) writeOwnerState(db, waitKey, { ...cursor, keys })
      const waiting: typeof open = []
      for (const item of open) {
        if (policy.remind(item.activeWaitMs, userScoreRules().remindAfterMs, item.key in cursor.keys)) waiting.push(item)
        if (waiting.length === policy.owner_limit(8)) break
      }
      if (waiting.length) due.push({
        reason: 'user_waiting', standalone: !isQuietHour(now) && coalesced(now, cursor.lastWake),
        detail: `user_waiting: ${waiting.map(item => `${item.key} "${item.title}" waiting ${(item.activeWaitMs / 3_600_000).toFixed(1)}h (task ${item.taskId ?? '-'}|conversation ${item.conversationId ?? '-'})`).join('; ')}`,
        commit: { reason: 'user_waiting', keys: waiting.map(item => item.key) }
      })
      const moodKey = `owners-user-mood:${owner.id}`
      const moodCursor = readOwnerState<{ moodAt: number; lastWake: number }>(db, moodKey) ?? { moodAt: owner.createdAt, lastWake: 0 }
      const summary = readMoodWake(host, db, moodCursor.moodAt)
      if (summary) {
        due.push({
          reason: 'user_mood', standalone: summary.urgent && !isQuietHour(now) && coalesced(now, moodCursor.lastWake),
          detail: summary.detail,
          commit: { reason: 'user_mood', moodAt: summary.moodAt }
        })
      }
    }
    return due
  }

  function cappedWakesToday(db: Database.Database, ownerId: string, date: string): number {
    return (db.prepare(`SELECT count(*) AS n FROM (SELECT DISTINCT at FROM owner_wake_log
      WHERE owner_id=? AND date=? AND at IS NOT NULL AND reason NOT IN ('manual','skipped_limit') LIMIT ?)`)
      .get(ownerId, date, OWNER_MAX_DAILY_WAKES) as { n: number }).n
  }

  // A run may retain both callbacks while waiting for the lane or CLI.
  // Keep its settlement independent of the owner row and the collected
  // evidence. The durable receipt takes ownership of commits on creation.
  function receipt(db: Database.Database, id: string, at: number, reasons: OwnerWakeReason[], commits: DueCommit[]) {
    return (run: { id: string }) => {
      if (!commits.length) return
      writeOwnerState(db, pendingWakeKey(id), { runId: run.id, at, reasons, commits } satisfies PendingWake)
      commits = []
    }
  }
  function settlement(db: Database.Database, id: string, runId: string) {
    return () => settleOwnerWake(db, id, Date.now(), runId)
  }

  /** An automatic wake owns its due cursors until its persisted run settles. */
  function wakeOwner(ownerId: string, now: number): Promise<void> {
    return serializeOwnerWake(async () => {
      const db = client()
      const readyOwner = () => {
        const row = getOwnerRow(db, ownerId)
        if (row?.status !== 'active' || row.kind !== 'loop') return
        if (!readOwnerState<PendingWake>(db, pendingWakeKey(ownerId))) return row
      }
      settleOwnerWake(db, ownerId, now)
      let owner = readyOwner()
      if (!owner) return

      // A live task can require many synchronous workflow reads over PostgreSQL.
      // Keep the wake serialized, but let the coordinator serve I/O between tasks.
      let review = host.extensionOwnerDue?.(ownerId, now)
      const states = new Map<string, TaskState>()
      if (review === undefined) {
        const coordinator = process.env.ATELIER_COORDINATOR_MODE === 'active'
        for (const id of linkedTasks(db, ownerId)) {
          if (coordinator && states.size) {
            await yieldTurn()
            if (!db.open || client() !== db) return
          }
          states.set(id, ownerTaskState(db, id))
        }
        if (coordinator && states.size > 1) {
          // Recheck ownership before writing any cursor. Newly linked tasks wait
          // for the next sweep and open recoveries keep their own wake.
          owner = readyOwner()
          if (!owner) return
          review = host.extensionOwnerDue?.(ownerId, now)
          const eligible = linkedTasks(db, ownerId)
          for (const id of states.keys()) if (!eligible.has(id)) states.delete(id)
        }
      }
      const due = collectDue(db, owner, now, states, review)
      if (!due.some(item => item.standalone)) return
      const reasons = [...new Set(due.map(item => item.reason))]
      // One automatic run at a time, independent of the user's dialogue.
      if (hasRunningOwnerRun(db, owner.id, [...AUTOMATIC_WAKE_KINDS])) return
      const today = ownerDateOf(now)
      const failedAt = readOwnerState<number>(db, `owners-failure:${owner.id}`)
      if (policy.backoff(now, failedAt ?? 0, OWNER_WAKE_FAILURE_BACKOFF_MS)) return
      if (ownerQuotaUntil(db, owner.id, now)) return
      const admission = admitOwnerRun({ ownerId: owner.id, now, explicit: false })
      if (!admission.admitted) return
      // A pace episode is rare and latched, and a runaway burn cannot wait for tomorrow's allowance.
      if (!reasons.includes('quota_pace')) {
        if (cappedWakesToday(db, owner.id, today) >= OWNER_MAX_DAILY_WAKES) {
          // Cursors stay put: the reasons carry over to the next allowed wake.
          if (!db.prepare("SELECT 1 FROM owner_wake_log WHERE owner_id=? AND date=? AND reason='skipped_limit'").get(owner.id, today)) logOwnerWake(db, owner.id, 'skipped_limit', now)
          return
        }
      }
      const content = [`[owner wake · ${reasons.join(', ')}]`, ...due.map(item => item.detail), ...ownerWakeFacts(db, owner, now)].join('\n')
      let run: ReturnType<typeof startOwnerRun> | undefined
      try {
        run = startOwnerRun({ owner: { id: owner.id, name: owner.name }, kind: reasons[0], title: reasons.map(reason => OWNER_RUN_TITLES[reason]).join('、'), content, lane: admission.lane,
          onCreated: receipt(db, owner.id, now, reasons, due.map(item => item.commit)) })
        const settle = settlement(db, owner.id, run.id)
        run.finished.then(settle, settle).catch(error => console.error('[owners] wake settlement failed; retained for sweep:', error))
        await run.accepted
      } catch (error) {
        if (run && readOwnerState<PendingWake>(db, pendingWakeKey(owner.id))?.runId === run.id) {
          db.prepare('DELETE FROM owner_state WHERE id=?').run(pendingWakeKey(owner.id))
        }
        if (isChatBusyError(error) || error instanceof OwnerRunLimited) return
        writeOwnerState(db, `owners-failure:${owner.id}`, now)
        throw error
      }
    })
  }

  async function sweepOwners(now: number): Promise<void> {
    const db = client()
    try { seedAtelierOwner(db, now) } catch (error) { console.error('[owners] seeding the Atelier Owner row failed:', error) }
    try { seedDispatchOwner(db, now) } catch (error) { console.error('[owners] seeding the dispatch owner failed:', error) }
    try { upgradeDispatchMetrics(db, now) } catch (error) { console.error('[owners] upgrading dispatch metrics failed:', error) }
    // @prompts edits the host's own ~/.codex/AGENTS.md and ~/.claude/CLAUDE.md, so a new install opts in; one that has the owner keeps it.
    try { if (existsSync(join(dataDir(), PROMPTS_OWNER_ON_FILE))) seedPromptsOwner(db, now) } catch (error) { console.error('[owners] seeding the prompts owner failed:', error) }
    try { seedProjectOwners(db, now) } catch (error) { console.error('[owners] seeding project owners failed:', error) }
    await sweepOwnerMaintenance(now, hooks)
  }

  const hooks: OwnerMaintenanceHooks = {
    supportsExtensionOwners: true,
    async sampleMetrics(db, now) {
      if (policy.sample_due(ownerMinuteOfDay(now))) {
        try { await sampleOwnerMetrics(db, ownerDateOf(now), now) } catch (error) { console.error('[owners] metric sampling failed:', error) }
      }
    },
    async observeOwners(db, now) {
      if (db.prepare("SELECT 1 FROM owners WHERE scope='user' AND status='active'").get()) {
        try { await classifyUserMoods(db, now) } catch { console.error('[owners] mood classification failed') }
      }
    },
    prepareOwner(db, owner, now) {
      if (owner.status === 'active' && owner.kind === 'loop') {
        for (const chat of listOwnerChats(db, owner.id, { archived: false })) rotateOwnerConversation(db, owner.id, now, chat.conversationId)
      }
    },
    async wake(owner, now) {
      if (owner.status === 'active' && owner.kind === 'loop') await wakeOwner(owner.id, now)
    }
  }

  return { sweepOwners, settleOwnerWake }
}

/** Autonomous Atelier Owner wakes share the core's admission and receipt path with manual wakes. */
export function createAtelierOwnerSchedule(host: OwnerAutomationHost['atelier']) {
  const {
    client, ATELIER_CHAT_OWNER, OWNER_TIMING, OWNER_ROTATE_AFTER_MESSAGES,
    pendingChatMessages, readOwnerState, writeOwnerState, ownerTaskState, dueTaskRecoveries,
    recoveryBrief, noteTaskRecoveryAttempt, incidentState, ownerSettings, prepareAtelierOwnerWake,
    listOwnerChats, runAtelierOwnerWake
  } = host
  const iso = (at: number) => new Date(at).toISOString()

  /** An accepted turn or deferred intent still owns the conversation. */
  function ownerBusy(db: Database.Database, conversationId: string): boolean {
    const turn = db.prepare(sweep.turn)
      .get(conversationId) as { completed_at: number | null } | undefined
    return (!!turn && turn.completed_at === null) || pendingChatMessages(conversationId).length > 0
  }

  function collectAtelierDue(db: Database.Database, now: number): AtelierDueWake[] {
    const due: AtelierDueWake[] = []
    const machine = hostname()

    const signalCursor = readOwnerState<number>(db, 'cursor:signals') ?? 0
    const { updated, latest, total, rows } = signalWindow(host, db, policy.owner_limit(6), signalCursor)
    const elapsed = updated && latest !== null ? now - (readOwnerState<number>(db, 'last-signals-wake') ?? 0) : 0
    const action = policy.signal_action(!!updated, latest !== null, elapsed, OWNER_TIMING?.signalCoalesceMs)
    if (action && latest !== null) {
      const examples = rows.map(signal => `${signal.id} ${signal.kind}${signal.ask ? `/${signal.ask}` : ''}`)
      due.push({ reason: 'signals', standalone: action === 2,
        detail: `signals: ${updated} new or recurring (${examples.join(', ')}${updated > examples.length ? ', …' : ''}); ${total} open`,
        commit: () => { writeOwnerState(db, 'cursor:signals', policy.next_cursor(latest, readOwnerState<number>(db, 'cursor:signals') ?? 0)); writeOwnerState(db, 'last-signals-wake', now) } })
    }

    const dueBets = readOwnerState<string[]>(db, 'due-bets') ?? []
    if (dueBets.length) {
      const lines = dueBets.map(id => {
        const bet = db.prepare(sweep.bet).get(id) as { body: string } | undefined
        const parsed = bet ? JSON.parse(bet.body) as OwnerBet : null
        const verdict = parsed?.measurement?.verdict ?? 'unknown'
        const fixes = parsed?.overlappingFixes ?? []
        return `${id} ${parsed?.counter ?? ''} verdict=${verdict}${verdict === 'regressed' ? ' (revert required: owner.bet.revert, then undo the change)' : ''}${fixes.length ? `; ${fixes.length} owner fix(es) landed in its window: ${fixes.map(fix => fix.fixId).join(', ')}` : ''}`
      })
      due.push({ reason: 'bet_due', standalone: true, priority: true, detail: `bet_due: ${lines.join('; ')}`,
        commit: () => writeOwnerState(db, 'due-bets', (readOwnerState<string[]>(db, 'due-bets') ?? []).filter(id => !dueBets.includes(id))) })
    }

    const links = db.prepare(sweep.atelier).pluck().all(policy.owner_limit(4)) as string[]
    if (links.length) {
      const known = readOwnerState<Record<string, TaskState>>(db, 'task-states') ?? {}
      const changed: Record<string, TaskState> = {}
      for (const id of links) {
        const state = ownerTaskState(db, id)
        if (policy.disposition(true, state === known[id], -1)) changed[id] = state
      }
      // Track progress without a wake; explicit task subscriptions belong to monitors.
      if (Object.keys(changed).length) writeOwnerState(db, 'task-states', { ...known, ...changed })
    }

    const recoveries = dueTaskRecoveries(db, 'atelier', now)
    if (recoveries.length) due.push({ reason: 'task_recovery', standalone: true, detail: recoveryBrief(recoveries),
      start: runId => writeOwnerState(db, 'task-recovery-run:atelier', { runId,
        episodes: recoveries.map(({ taskId, visitId, escalationAt }) => ({ taskId, visitId, escalationAt })) }),
      commit: () => { for (const row of recoveries) noteTaskRecoveryAttempt(db, 'atelier', row, now) } })

    const circuit = incidentState<{ circuit: { at: number; reason: string } | null }>(db, `safety:${machine}`)?.circuit ?? null
    const incident = policy.incident_action(!!circuit, !!circuit && readOwnerState<number>(db, 'cursor:circuit') === circuit.at)
    if (incident === 2 && circuit) {
      due.push({ reason: 'circuit', standalone: true, priority: true, detail: `circuit: incident sensor circuit open since ${iso(circuit.at)} (${circuit.reason})`,
        commit: () => writeOwnerState(db, 'cursor:circuit', circuit.at) })
    }

    // An open circuit stops discovery by design; the circuit wake covers it.
    if (incident === 1 && incidentState<{ enabled?: boolean }>(db, `settings:${machine}`)?.enabled) {
      const checkedAt = incidentState<{ checkedAt?: number }>(db, `coverage:${machine}`)?.checkedAt ?? 0
      const notice = readOwnerState<{ checkedAt: number; at: number }>(db, 'cursor:coverage')
      if (policy.coverage(now, checkedAt, OWNER_TIMING.coverageStaleMs, notice?.checkedAt === checkedAt, notice?.at ?? 0, OWNER_TIMING.coverageWakeMs)) {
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
    for (const chat of listOwnerChats(db, 'atelier', { archived: false })) rotateIdle(host, db, ATELIER_CHAT_OWNER, chat.conversationId, now, OWNER_ROTATE_AFTER_MESSAGES, ownerBusy)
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
    return () => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      started = false
    }
  }

  return { collectAtelierDue, sweepAtelierOwner: ownerSweep, startAtelierOwner }
}

const monitorFields: Record<'task' | 'script' | 'create' | 'states' | 'on' | 'delivery' | 'errors', string[]> = JSON.parse(seed.monitorFields)

// Older hosts would kill an unlimited script on the first tick.
export function scriptTimeout(value: unknown, limits: { minTimeoutMinutes?: number; timeoutMinutes: number }, ErrorType: new (message: string) => Error): number {
  const min = limits.minTimeoutMinutes ?? 1
  if (typeof value !== 'number' || !bootstrapPolicy.monitor_timeout(value, min, limits.timeoutMinutes)) {
    throw new ErrorType(min === 0
      ? 'script.timeoutMinutes must be a positive safe integer or 0 for no timeout'
      : `script.timeoutMinutes must be a whole number from ${min} to ${limits.timeoutMinutes}`)
  }
  return value
}

/** A persisted task or script monitor advances its trigger cursor before dispatching any effect. */
export function createMonitors(host: OwnerAutomationHost['monitors']) {
  const { client, ValidationError, ownerReceipt, requestIdOf,
    monitorView, objectInput, only, text, readOwnerMonitor, OWNER_MONITOR_LIMITS,
    launchScript, stageArrival, kickOwnerMonitors, startOwnerMonitors, ownerMonitorTick } = host
  function taskTargetOf(raw: unknown): TaskTarget {
    const input = objectInput(raw, 'task'); only(input, monitorFields.task)
    const states = input.states === undefined ? [] : input.states
    if (!Array.isArray(states) || states.some(state => !monitorFields.states.includes(state))) throw new ValidationError(`task.states must list states from ${monitorFields.states.join(', ')}`)
    const stageNodeId = input.stageNodeId === undefined || input.stageNodeId === null ? null : text(input.stageNodeId, 'task.stageNodeId', 200)
    const error = policy.monitor_task(states.length > 0, !!stageNodeId, input.repeat !== undefined, typeof input.repeat === 'boolean')
    if (error) throw new ValidationError(monitorFields.errors[error])
    return { kind: 'task', taskId: text(input.taskId, 'task.taskId', 200), states: [...new Set(states as TaskState[])], stageNodeId, repeat: input.repeat === true }
  }

  function scriptTargetOf(raw: unknown): ScriptTarget {
    const input = objectInput(raw, 'script'); only(input, monitorFields.script)
    const cwd = text(input.cwd, 'script.cwd', 1000)
    let directory = false
    try { directory = isAbsolute(cwd) && statSync(cwd).isDirectory() } catch { /* reported below */ }
    if (!directory) throw new ValidationError('script.cwd must be an absolute path to an existing directory')
    const timeoutMinutes = scriptTimeout(input.timeoutMinutes, OWNER_MONITOR_LIMITS, ValidationError)
    const on = input.on ?? 'exit'
    if (!monitorFields.on.includes(on as string)) throw new ValidationError(monitorFields.errors[5])
    return { kind: 'script', command: text(input.command, 'script.command', OWNER_MONITOR_LIMITS.command), cwd, timeoutMinutes, on: on as ScriptTarget['on'] }
  }

  /** The creating turn must be live in an Atelier Owner chat or run conversation; the monitor answers to that conversation. */
  function requireLiveOwnerTurn(db: Database.Database, sourceTurnId: string): string {
    const row = db.prepare(seed.monitorLive).get(sourceTurnId) as { conversationId: string } | undefined
    if (!row) throw new ValidationError('sourceTurnId must be the Atelier Owner turn that is running now ($ATELIER_CHAT_TURN_ID)')
    return row.conversationId
  }

  function createMonitor(raw: MonitorCreateInput) {
    const input = objectInput(raw); only(input, monitorFields.create)
    const requestId = requestIdOf(input.requestId)
    const error = policy.monitor_target(monitorFields.delivery.includes(input.delivery as string), input.task !== undefined, input.script !== undefined)
    if (error) throw new ValidationError(monitorFields.errors[error])
    const target = input.task !== undefined ? taskTargetOf(input.task) : scriptTargetOf(input.script)
    const payload = { sourceTurnId: text(input.sourceTurnId, 'sourceTurnId', 200), delivery: input.delivery as Delivery, note: text(input.note, 'note', OWNER_MONITOR_LIMITS.note), target }
    const db = client(), now = Date.now()
    const id = db.transaction(() => ownerReceipt(db, 'owner.monitor.create', requestId, payload, () => {
      const conversationId = requireLiveOwnerTurn(db, payload.sourceTurnId)
      const active = (db.prepare(seed.monitorCount).get(OWNER_MONITOR_LIMITS.active) as { n: number }).n
      if (active >= OWNER_MONITOR_LIMITS.active) throw new ValidationError(`At most ${OWNER_MONITOR_LIMITS.active} active monitors; cancel one with owner.monitor.cancel first`)
      let cursor: OwnerMonitor['cursor'] = {}
      if (target.kind === 'task') {
        const task = db.prepare(seed.monitorTask).get(target.taskId) as { workflowId: string | null } | undefined
        if (!task) throw new ValidationError(`Task ${target.taskId} does not exist`)
        if (target.stageNodeId && !db.prepare(seed.monitorNode).get(target.stageNodeId, task.workflowId)) {
          throw new ValidationError(`stageNodeId ${target.stageNodeId} is not a node of this task's workflow (see task.workflowState)`)
        }
        // No last state: a task already in a watched state fires at the first check.
        cursor = { task: { lastState: null, stageSeenAt: target.stageNodeId ? stageArrival(db, target.taskId, target.stageNodeId, true) : 0 } }
      }
      const monitorId = crypto.randomUUID()
      db.prepare(seed.monitorCreate)
        .run(monitorId, requestId, conversationId, payload.sourceTurnId, payload.delivery, payload.note, JSON.stringify(target), JSON.stringify(cursor), now, now)
      return { refs: { monitorId }, result: monitorId }
    }, refs => refs.monitorId, now)).immediate()
    if (target.kind === 'script') launchScript(db, id, now)
    else kickOwnerMonitors()
    return monitorView(db, readOwnerMonitor(db, id)!)
  }

  return { startOwnerMonitors, tickMonitors: ownerMonitorTick, createMonitor }
}
