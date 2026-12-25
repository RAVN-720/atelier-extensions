import type { DueCommit, PendingWake } from '@atelier-main/owner-wake-settlement'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { OwnerAutomationHost } from '@atelier-main/owner-automation-host'
import type { OwnerMaintenanceHooks } from '@atelier-main/owners'
import type { OwnerRow } from '@atelier-main/owners-store'
import type { OwnerTaskState as TaskState } from '@atelier-main/owner-task-state'

import type { PromptScoreRun } from '@atelier-main/prompt-score-store'
import { wasm } from './wake-wasm.json'

type WakeKernel = {
  owner_limit(index: number): number
  project_match(count: number, preferred: boolean): number
  monitor_timeout(value: number, min: number, max: number): number
  review_due(hour: number, project: boolean): number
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
export const bootstrapPolicy: Pick<WakeKernel, 'owner_limit' | 'project_match' | 'monitor_timeout'> = policy
export const dialogueSince = (now: number) => policy.dialogue_since(now)
export const wakeTiming: Pick<WakeKernel, 'coverage' | 'remind'> = policy

type OpenSignals = OwnerAutomationHost['atelier']['openOwnerSignals']
type Signals = ReturnType<OpenSignals>
type SignalWindow = {
  total: number; updated: number; latest: number | null; rows: Signals
  untriaged: number; newestUntriaged: Signals
}
type SignalStore = {
  openOwnerSignals: OpenSignals
  ownerSignalWindow?(db: Database.Database, limit: number, after?: number): SignalWindow
}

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
type UserText = ReturnType<OwnerAutomationHost['loop']['userTexts']>[number]
export function moodSummary(moods: MoodRow[], read: (start: number, end: number) => UserText[]) {
  const range = wakeKernel()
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
        snippet: Buffer.from(row.text.slice(0, 80), 'utf16le').toString('utf16le')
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

type OwnerWakeReason = 'daily_review' | 'task_update' | 'user_waiting' | 'user_mood' | 'quota_pace' | 'prompt_score' | 'task_recovery' | 'project_progress'
const NOTABLE: TaskState[] = ['done', 'canceled', 'failed', 'waiting', 'missing']


export function createOwnerLoop(host: OwnerAutomationHost['loop']) {
  const {
    client, dataDir, archiveOwnerChat, createOwnerChat, ensureOpenOwnerChat, listOwnerChats, residentBusy,
    notifyOwner, ownerDateOf, OWNER_TIME_ZONE, readOwnerState, writeOwnerState, upgradeDispatchMetrics,
    seedDispatchOwner, listOwnerRows, getOwnerRow, seedAtelierOwner, isQuietHour, openUserWaits, userTexts,
    userScoreRules, metricsAvailable, classifyUserMoods, sampleOwnerMetrics, admitOwnerRun, OwnerRunLimited,
    ownerQuotaUntil, AUTOMATIC_WAKE_KINDS, noteOwnerWakeFailure, OWNER_WAKE_FAILURE_BACKOFF_MS, hasRunningOwnerRun,
    OWNER_RUN_TITLES, startOwnerRun, DISPATCH_HANDLE, currentLaneQuota, activePaceAlarms, paceCauseSnapshot,
    PROMPTS_HANDLE, seedPromptsOwner, isProjectOwner, seedProjectOwners, latestPromptScoreRun, promptScoreEnabled,
    dueTaskRecoveries, noteTaskRecoveryAttempt, recoveryBrief, taskRecoveries, isChatBusyError,
    ownerTaskState, ownerWakeFacts, serializeOwnerWake, logOwnerWake, sweepOwnerMaintenance, settleOwnerWake, pendingWakeKey
  } = host

  /** Archive and replace one idle long chat, preserving every membership ledger. */
  function rotateOwnerConversation(db: Database.Database, ownerId: string, now: number, conversationId?: string): string {
    const owner = getOwnerRow(db, ownerId)
    if (!owner) throw new Error(`Owner ${ownerId} does not exist`)
    const chatId = conversationId ?? ensureOpenOwnerChat(db, owner, now).conversationId
    const open = listOwnerChats(db, ownerId, { archived: false }).some(chat => chat.conversationId === chatId)
    if (!open) return ensureOpenOwnerChat(db, owner, now).conversationId
    // One row beyond the threshold is enough, regardless of the conversation size.
    const long = db.prepare('SELECT 1 FROM messages WHERE conversation_id=? LIMIT 1 OFFSET ?').get(chatId, OWNER_ROTATE_AFTER_MESSAGES)
    if (!long || residentBusy(db, chatId)) return chatId
    return db.transaction(() => {
      archiveOwnerChat(db, owner, chatId, now)
      return createOwnerChat(db, owner, now).conversationId
    }).immediate()
  }

  // ─── Due reasons ─────────────────────────────────────────────────────────────

  interface Cursor { states: Record<string, TaskState>; lastTaskWake: number }
  const cursorKey = (ownerId: string) => `owners-cursor:${ownerId}`

  interface Due { reason: OwnerWakeReason; detail: string; standalone: boolean; commit: DueCommit }
  const paceCursorKey = (ownerId: string) => `owners-quota-pace:${ownerId}`
  const promptCursorKey = (ownerId: string) => `owners-prompt-score:${ownerId}`
  interface PromptCursor { runId: string | null; finishedAt: number; lastWake: number }

  const ownerHour = (now: number) =>
    Number(new Intl.DateTimeFormat('en-GB', { timeZone: OWNER_TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(now))

  const ownerMinuteOfDay = (now: number) => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: OWNER_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
    const part = (type: string) => Number(parts.find(item => item.type === type)?.value ?? 0)
    return part('hour') * 60 + part('minute')
  }

  function collectDue(db: Database.Database, owner: OwnerRow, now: number): Due[] {
    const extensionReview = host.extensionOwnerDue?.(owner.id, now)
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
    if (policy.review_due(ownerHour(now), projectOwner)
      && !db.prepare("SELECT 1 FROM owner_wake_log w LEFT JOIN owner_runs r ON r.id=w.run_id WHERE w.owner_id=? AND w.date=? AND w.reason='daily_review' AND (w.run_id IS NULL OR r.id IS NULL OR r.status<>'failed')").get(owner.id, today)) {
      const detail = `daily_review: ${today}`
      due.push({ reason: 'daily_review', standalone: true, detail, commit: { reason: 'daily_review' } })
    }
    const links = db.prepare('SELECT task_id AS id FROM owner_loop_tasks WHERE owner_id=? ORDER BY created_at DESC LIMIT ?').all(owner.id, policy.owner_limit(4)) as Array<{ id: string }>
    if (links.length) {
      // Keep only this owner's linked IDs, even with a large recovery history.
      const eligible = new Set(links.map(link => link.id))
      for (const row of taskRecoveries(db)) if (row.resolvedAt === null) eligible.delete(row.taskId)
      const cursor = readOwnerState<Cursor>(db, cursorKey(owner.id)) ?? { states: {}, lastTaskWake: 0 }
      const notable: Array<[string, TaskState]> = [], quiet: Record<string, TaskState> = {}
      for (const { id } of links) {
        if (!eligible.has(id)) continue // the durable recovery wake owns this wait
        const state = ownerTaskState(db, id)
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
      const alarms = activePaceAlarms().filter(alarm => !Object.values(quota).some(lane => lane.sprint && lane.accountKey === alarm.accountKey))
      const episodes = Object.fromEntries(Object.entries(cursor.episodes).filter(([key, since]) => alarms.some(alarm => alarm.key === key && alarm.since === since)))
      if (Object.keys(episodes).length !== Object.keys(cursor.episodes).length) writeOwnerState(db, paceCursorKey(owner.id), { episodes })
      for (const alarm of alarms.filter(alarm => episodes[alarm.key] !== alarm.since)) {
        due.push({ reason: 'quota_pace', standalone: true, detail: `quota_pace: ${paceCauseSnapshot(db, alarm)}`, commit: { reason: 'quota_pace', episodes: { [alarm.key]: alarm.since } } })
      }
    }
    // A low or dropping instruction score wakes @prompts (docs/prompts-owner.md); coalesced like task updates.
    if (owner.handle === PROMPTS_HANDLE && promptScoreEnabled()) {
      const cursor = readOwnerState<PromptCursor>(db, promptCursorKey(owner.id)) ?? { runId: null, finishedAt: 0, lastWake: 0 }
      const run = latestPromptScoreRun(db)
      if (run && run.finishedAt > cursor.finishedAt) {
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
      const openKeys = new Set(open.map(item => item.key))
      const keys = Object.fromEntries(Object.entries(cursor.keys).filter(([key]) => openKeys.has(key)))
      if (Object.keys(keys).length !== Object.keys(cursor.keys).length) writeOwnerState(db, waitKey, { ...cursor, keys })
      const waiting: typeof open = []
      for (const item of open) {
        if (policy.remind(item.activeWaitMs, userScoreRules().remindAfterMs, item.key in keys)) waiting.push(item)
        if (waiting.length === 10) break
      }
      if (waiting.length) due.push({
        reason: 'user_waiting', standalone: !isQuietHour(now) && coalesced(now, cursor.lastWake),
        detail: `user_waiting: ${waiting.map(item => `${item.key} "${item.title}" waiting ${(item.activeWaitMs / 3_600_000).toFixed(1)}h (task ${item.taskId ?? '-'}|conversation ${item.conversationId ?? '-'})`).join('; ')}`,
        commit: { reason: 'user_waiting', keys: waiting.map(item => item.key) }
      })
      const moodKey = `owners-user-mood:${owner.id}`
      const moodCursor = readOwnerState<{ moodAt: number; lastWake: number }>(db, moodKey) ?? { moodAt: owner.createdAt, lastWake: 0 }
      const moods = db.prepare("SELECT source, source_id AS sourceId, occurred_at AS occurredAt, mood, classified_at AS classifiedAt FROM user_message_moods WHERE classified_at>? AND mood IN ('annoyed','upset') ORDER BY classified_at, source, source_id")
        .all(moodCursor.moodAt) as MoodRow[]
      if (moods.length) {
        const summary = moodSummary(moods, (first, until) => userTexts(db, first, until))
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

  /** An automatic wake owns its due cursors until its persisted run settles. */
  function wakeOwner(ownerId: string, now: number): Promise<void> {
    return serializeOwnerWake(async () => {
      const db = client()
      const owner = getOwnerRow(db, ownerId)
      settleOwnerWake(db, ownerId, now)
      if (!owner || owner.status !== 'active' || owner.kind !== 'loop') return
      if (readOwnerState<PendingWake>(db, pendingWakeKey(owner.id))) return
      const due = collectDue(db, owner, now)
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
        run = startOwnerRun({ owner, kind: reasons[0], title: reasons.map(reason => OWNER_RUN_TITLES[reason]).join('、'), content, lane: admission.lane,
          onCreated: created => writeOwnerState(db, pendingWakeKey(owner.id), { runId: created.id, at: now, reasons, commits: due.map(item => item.commit) } satisfies PendingWake) })
        const runId = run.id
        const settle = () => settleOwnerWake(db, owner.id, Date.now(), runId)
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
