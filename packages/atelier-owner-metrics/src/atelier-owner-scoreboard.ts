import type {OwnerBetOverlap} from '@atelier-shared/contracts/atelier-owner'
import type Database from 'better-sqlite3'
import type { IncidentAssessment, IncidentEnd } from '@atelier-main/workflow-incident-types'
import type {
  OwnerBet, OwnerBetMeasurement, OwnerCounterDay, OwnerCounterId, OwnerRate, OwnerScoreboard
} from '@atelier-shared/contracts/atelier-owner'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'
import type { OwnerMetricsEnv } from './index'

export function createAtelierOwnerScoreboard(host: OwnerMetricsHost, modules: {  }, env: OwnerMetricsEnv) {
const { parseDate } = host["_internationalized_date"]
const { collaborationDateOf, collaborationDay } = host["__collaboration_day"]
const { OWNER_COUNTERS } = host["___shared_atelier_owner"]
const { LOOP_OWNER_CONVERSATION_IDS_SQL, OWNER_TASK_IDS_SQL } = host["__system_conversations"]
const { isAvoidableAsk } = host["__workflow_incident_types"]


/** Measurement code (MEASUREMENT_PATHS): counters, rates and bet
 * verdicts. Every number is computed from raw tables; nothing here reads a
 * value the owner wrote. Docs: docs/atelier-owner.md. */

/** Owner days are calendar days in the host's time zone. */
const zone = () => env.timeZone()

const HOUR = 3_600_000


const VERDICT_RULES = {
  /** Days on each side of the landing day; extended once when data is short. */
  window: 7, extendedWindow: 14,
  /** Events per side: numerator + denominator counts (e.g. asks + stage records). */
  minEvents: 20,
  relativeChange: 0.3, standardErrors: 2,
  /** A window day counts as complete this long after it ends. */
  reportGraceMs: 12 * HOUR
} as const


/** Which raw counts a counter divides; `scale` sets the display unit. */
const OWNER_COUNTER_RULES: Record<OwnerCounterId, { numerator: CountKey; denominator: CountKey; scale: number; label: string }> = {
  avoidable_asks: { numerator: 'avoidableAsks', denominator: 'stageRecords', scale: 10, label: 'avoidable asks per 10 stage records' },
  asks: { numerator: 'asks', denominator: 'stageRecords', scale: 10, label: 'asks per 10 stage records' },
  stage_failures: { numerator: 'stageFailures', denominator: 'stageRecords', scale: 1, label: 'failed stage records per stage record' },
  stage_retries: { numerator: 'stageRetries', denominator: 'stageRecords', scale: 1, label: 'retry attempts per stage record' },
  task_reworks: { numerator: 'taskReworks', denominator: 'tasksDone', scale: 1, label: 'extra stage visits per finished task' }
}

type CountKey = 'stageRecords' | 'stageFailures' | 'stageRetries' | 'asks' | 'avoidableAsks' | 'tasksDone' | 'taskReworks'


const shiftDate = (date: string, days: number) => parseDate(date).add({ days }).toString()

const dayStart = (date: string) => collaborationDay(date, zone()).start

const dayEnd = (date: string) => collaborationDay(date, zone()).end

const ownerDateOf = (at: number) => collaborationDateOf(at, zone())


/** Inclusive date range, newest first. */
function datesBetween(from: string, to: string): string[] {
  const dates: string[] = []
  for (let date = to; date >= from; date = shiftDate(date, -1)) dates.push(date)
  return dates
}


const blank = (date: string, origin: 'user' | 'owner'): OwnerCounterDay => ({
  date, origin, stageRecords: 0, stageFailures: 0, stageRetries: 0, asks: 0, avoidableAsks: 0, tasksDone: 0, taskReworks: 0, inputTokens: 0
})


function ids(db: Database.Database, sql: string): Set<string> {
  return new Set((db.prepare(sql).all() as Array<{ id: string }>).map(row => row.id))
}


/** Owner origin when the work belongs to an owner task or a loop owner's
 * resident chat. Null for the Atelier Owner's own conversation: its asks are
 * counted apart (OwnerStatus.ownerAsks). */
function endOrigin(db: Database.Database, end: IncidentEnd, ownerTasks: Set<string>, ownerConversations: Set<string>, loopConversations: Set<string>): 'user' | 'owner' | null {
  let taskId: string | null = null
  if (end.source === 'operator-task') taskId = end.inspectionTaskId ?? null
  else if (end.source === 'atelier-stage') {
    taskId = (db.prepare('SELECT task_id FROM task_stage_records WHERE id=?').get(end.turnId) as { task_id: string } | undefined)?.task_id
      ?? /(?:^|\s)task=(\S+)/.exec(end.locator)?.[1] ?? null
  } else if (end.source === 'atelier-chat') {
    const chat = db.prepare('SELECT c.id, c.task_id FROM chat_turns t JOIN conversations c ON c.id=t.conversation_id WHERE t.id=?')
      .get(end.turnId) as { id: string; task_id: string | null } | undefined
    if (chat && ownerConversations.has(chat.id)) return null
    if (chat && loopConversations.has(chat.id)) return 'owner'
    taskId = chat?.task_id ?? null
  }
  return taskId && ownerTasks.has(taskId) ? 'owner' : 'user'
}


/**
 * Raw daily counts per host-zone date in [from, to], newest first, split by
 * origin. A task in OWNER_TASK_IDS_SQL (bet tasks, loop owners' dispatched
 * tasks) is owner work; everything else is the user's.
 * - stageRecords: agent stage attempts settled done/failed that day (rows a
 *   person wrote, decided_by='human', are decisions, not stage runs).
 * - stageFailures: those failed, except awaiting_user stops.
 * - stageRetries: those with attempt > 1 (each is one extra attempt).
 * - asks: ask-user forms opened that day (workflow-stage and chat-turn scopes).
 * - avoidableAsks: sensor-assessed ends that day whose ask class is avoidable_*.
 * - tasksDone / taskReworks / inputTokens: tasks completed that day; reworks use
 *   workflow-growth's rule (distinct visits per task and stage node, minus one).
 */
function ownerCounterDays(db: Database.Database, from: string, to: string): { user: OwnerCounterDay[]; owner: OwnerCounterDay[]; ownerAsks: number } {
  const dates = to < from ? [] : datesBetween(from, to)
  const buckets = new Map(dates.map(date => [date, { user: blank(date, 'user'), owner: blank(date, 'owner') }]))
  const result = { user: dates.map(date => buckets.get(date)!.user), owner: dates.map(date => buckets.get(date)!.owner), ownerAsks: 0 }
  if (!dates.length) return result
  const start = dayStart(from), end = dayEnd(to)
  const ownerTasks = ids(db, `SELECT task_id AS id FROM (${OWNER_TASK_IDS_SQL})`)
  const ownerConversations = ids(db, 'SELECT conversation_id AS id FROM owner_conversations')
  const loopConversations = ids(db, `SELECT conversation_id AS id FROM (${LOOP_OWNER_CONVERSATION_IDS_SQL})`)
  const originOf = (taskId: string | null | undefined): 'user' | 'owner' => taskId && ownerTasks.has(taskId) ? 'owner' : 'user'
  const day = (at: number, origin: 'user' | 'owner') => buckets.get(ownerDateOf(at))?.[origin]

  const stages = db.prepare(`SELECT task_id, status, error_code, attempt, completed_at FROM task_stage_records
    WHERE completed_at >= ? AND completed_at < ? AND status IN ('done','failed') AND decided_by IS NOT 'human'`)
    .all(start, end) as Array<{ task_id: string; status: string; error_code: string | null; attempt: number; completed_at: number }>
  for (const row of stages) {
    const bucket = day(row.completed_at, originOf(row.task_id))
    if (!bucket) continue
    bucket.stageRecords++
    if (row.status === 'failed' && row.error_code !== 'awaiting_user' && row.error_code !== 'account_removed') bucket.stageFailures++
    if (row.attempt > 1) bucket.stageRetries++
  }

  const asks = db.prepare(`SELECT a.task_id, a.conversation_id, a.created_at, c.task_id AS conversation_task_id
    FROM agent_interactions a LEFT JOIN conversations c ON c.id = a.conversation_id
    WHERE a.created_at >= ? AND a.created_at < ? AND a.scope_kind IN ('workflow-stage','chat-turn')`)
    .all(start, end) as Array<{ task_id: string | null; conversation_id: string | null; created_at: number; conversation_task_id: string | null }>
  for (const row of asks) {
    if (row.conversation_id && ownerConversations.has(row.conversation_id)) { result.ownerAsks++; continue }
    const origin = row.conversation_id && loopConversations.has(row.conversation_id) ? 'owner' : originOf(row.task_id ?? row.conversation_task_id)
    const bucket = day(row.created_at, origin)
    if (bucket) bucket.asks++
  }

  const ends = db.prepare(`SELECT body, ended_at FROM workflow_incident_ends
    WHERE ended_at >= ? AND ended_at < ? AND json_extract(body, '$.ask') IS NOT NULL`).all(start, end) as Array<{ body: string; ended_at: number }>
  for (const row of ends) {
    const assessment = JSON.parse(row.body) as IncidentAssessment
    if (!isAvoidableAsk(assessment.ask)) continue
    const origin = endOrigin(db, assessment.end, ownerTasks, ownerConversations, loopConversations)
    const bucket = origin && day(row.ended_at, origin)
    if (bucket) bucket.avoidableAsks++
  }

  const done = db.prepare("SELECT id, completed_at FROM tasks WHERE status='done' AND completed_at >= ? AND completed_at < ?")
    .all(start, end) as Array<{ id: string; completed_at: number }>
  if (done.length) {
    const list = JSON.stringify(done.map(task => task.id))
    // Same rework rule as syncWorkflowGrowth (workflow-growth.ts): per task and
    // stage node, distinct settled visits beyond the first.
    const reworks = new Map((db.prepare(`SELECT task_id, SUM(extra) AS extra FROM (
        SELECT task_id, MAX(COUNT(DISTINCT visit_id) - 1, 0) AS extra FROM task_stage_records
        WHERE task_id IN (SELECT value FROM json_each(?)) AND visit_id IS NOT NULL AND completed_at IS NOT NULL
        GROUP BY task_id, node_id
      ) GROUP BY task_id`).all(list) as Array<{ task_id: string; extra: number }>).map(row => [row.task_id, row.extra]))
    const tokens = new Map((db.prepare(`SELECT source_id, SUM(COALESCE(input_tokens, 0)) AS input FROM token_usage_events
      WHERE source='task' AND source_id IN (SELECT value FROM json_each(?)) GROUP BY source_id`).all(list) as Array<{ source_id: string; input: number }>)
      .map(row => [row.source_id, row.input]))
    for (const task of done) {
      const bucket = day(task.completed_at, originOf(task.id))
      if (!bucket) continue
      bucket.tasksDone++
      bucket.taskReworks += reworks.get(task.id) ?? 0
      bucket.inputTokens += tokens.get(task.id) ?? 0
    }
  }
  return result
}


function ownerRate(counter: OwnerCounterId, days: OwnerCounterDay[]): OwnerRate {
  const rule = OWNER_COUNTER_RULES[counter]
  const numerator = days.reduce((sum, day) => sum + day[rule.numerator], 0)
  const denominator = days.reduce((sum, day) => sum + day[rule.denominator], 0)
  return { numerator, denominator, rate: denominator ? rule.scale * numerator / denominator : null, days: days.length }
}


function buildOwnerScoreboard(db: Database.Database, options: { now: number; days?: number; counterCommit?: string | null }): OwnerScoreboard {
  const days = Math.min(Math.max(Math.trunc(options.days ?? 14), 1), 90)
  const today = ownerDateOf(options.now)
  const from = shiftDate(today, -(days - 1))
  const counters = ownerCounterDays(db, from, today)
  const recent = ownerCounterDays(db, shiftDate(today, -7), shiftDate(today, -1)).user
  return {
    generatedAt: options.now,
    counterCommit: options.counterCommit ?? null,
    counters: { user: counters.user, owner: counters.owner },
    rates: Object.fromEntries(OWNER_COUNTERS.map(counter => [counter, ownerRate(counter, recent)])) as OwnerScoreboard['rates']
  }
}


/** Ask-user forms from the owner's own conversation over the last 7 days. */
function ownerOwnAsks(db: Database.Database, now: number): number {
  const today = ownerDateOf(now)
  return ownerCounterDays(db, shiftDate(today, -6), today).ownerAsks
}


interface Window {
  before: OwnerRate
  after: OwnerRate
  measurementChanged: boolean
}


const events = (rate: OwnerRate) => rate.numerator + rate.denominator

const sufficient = (w: Window) => w.before.denominator > 0 && w.after.denominator > 0
  && events(w.before) >= VERDICT_RULES.minEvents && events(w.after) >= VERDICT_RULES.minEvents


/** First instant a window of `days` after landing is complete, including a
 * grace period after its last day. */
function verdictReadyAt(landedAt: number, days: number): number {
  return dayEnd(shiftDate(ownerDateOf(landedAt), days)) + VERDICT_RULES.reportGraceMs
}


interface CurrentMeasurement { counter: string | null }


/** Null matches null: an unstamped build compares only with unstamped bets. */
const sameCommit = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null)


function measureWindow(db: Database.Database, bet: OwnerBet, days: number, today: string, current: CurrentMeasurement): Window {
  const landed = ownerDateOf(bet.landedAt!)
  const beforeFrom = shiftDate(landed, -days), beforeTo = shiftDate(landed, -1)
  const afterFrom = shiftDate(landed, 1), afterTo = [shiftDate(landed, days), shiftDate(today, -1)].sort()[0]
  const counter = bet.counter as OwnerCounterId
  const before = ownerRate(counter, ownerCounterDays(db, beforeFrom, beforeTo).user)
  const after = ownerRate(counter, ownerCounterDays(db, afterFrom, afterTo).user)
  const measurementChanged = !bet.counterCommit || !sameCommit(current.counter, bet.counterCommit)
  return { before, after, measurementChanged }
}


const fmt = (rate: OwnerRate) => `${rate.rate === null ? 'n/a' : rate.rate.toFixed(3)} (${rate.numerator}/${rate.denominator})`


function decide(counter: OwnerCounterId, w: Window, days: number): Pick<OwnerBetMeasurement, 'verdict' | 'reason'> {
  const r1 = w.before.numerator / w.before.denominator, r2 = w.after.numerator / w.after.denominator
  // Poisson approximation on the per-unit rate.
  const se = Math.sqrt(w.before.numerator / w.before.denominator ** 2 + w.after.numerator / w.after.denominator ** 2)
  const significant = Math.abs(r1 - r2) >= VERDICT_RULES.standardErrors * se && r1 !== r2
  const improved = r2 < r1 && (r1 - r2) / r1 >= VERDICT_RULES.relativeChange && significant
  const worsened = r2 > r1 && (r1 === 0 || (r2 - r1) / r1 >= VERDICT_RULES.relativeChange) && significant
  const summary = `${counter} ${fmt(w.before)} -> ${fmt(w.after)} over ${days}-day windows`
  if (worsened) return { verdict: 'regressed', reason: `${counter} worsened: ${summary}. Revert required.` }
  if (improved) return { verdict: 'effective', reason: `Improved >= ${VERDICT_RULES.relativeChange * 100}% and >= ${VERDICT_RULES.standardErrors} standard errors: ${summary}.` }
  return { verdict: 'ineffective', reason: `No significant improvement: ${summary}.` }
}


/**
 * A landed counter bet's verdict from user-origin counts (bets opened before the
 * KPI; KPI bets settle in owner-kpi.ts). Before window: the 7 days
 * before the landing day; after window: days +1..+7. When either side has fewer
 * than 20 events both windows extend to 14 days. effective = >=30% relative
 * improvement, >=2 standard errors, >=20 events per side. regressed = the
 * counter worse by the same thresholds. inconclusive = still short of data at
 * day 14, or the counter definitions changed since landing. pending until a
 * window (and its grace period) is complete.
 */
function ownerBetVerdict(db: Database.Database, bet: OwnerBet, now: number, current: CurrentMeasurement): OwnerBetMeasurement {
  if (bet.landedAt === null) throw new Error('Bet has not landed')
  const today = ownerDateOf(now)
  const result = (w: Window, verdict: OwnerBetMeasurement['verdict'], reason: string): OwnerBetMeasurement =>
    ({ computedAt: now, counter: bet.counter, before: w.before, after: w.after, measurementChanged: w.measurementChanged, verdict, reason })
  const changed = (w: Window) => result(w, 'inconclusive', `Counter definitions changed since landing (bet counted at ${bet.counterCommit ?? 'unknown'}, now ${current.counter ?? 'unknown'}); before and after are not comparable.`)
  const w7 = measureWindow(db, bet, VERDICT_RULES.window, today, current)
  if (w7.measurementChanged) return changed(w7)
  const ready7 = verdictReadyAt(bet.landedAt, VERDICT_RULES.window)
  if (now < ready7) return result(w7, 'pending', `After window completes at ${new Date(ready7).toISOString()}.`)
  if (sufficient(w7)) return { ...result(w7, 'pending', ''), ...decide(bet.counter as OwnerCounterId, w7, VERDICT_RULES.window) }
  const ready14 = verdictReadyAt(bet.landedAt, VERDICT_RULES.extendedWindow)
  const w14 = measureWindow(db, bet, VERDICT_RULES.extendedWindow, today, current)
  if (w14.measurementChanged) return changed(w14)
  if (now < ready14) return result(w14, 'pending', `Fewer than ${VERDICT_RULES.minEvents} events on a side after 7 days (before ${events(w7.before)}, after ${events(w7.after)}); windows extend to 14 days, complete at ${new Date(ready14).toISOString()}.`)
  if (!sufficient(w14)) return result(w14, 'inconclusive', `Insufficient data at day 14: before ${events(w14.before)} events, after ${events(w14.after)} (need ${VERDICT_RULES.minEvents} each and a non-zero denominator).`)
  return { ...result(w14, 'pending', ''), ...decide(bet.counter as OwnerCounterId, w14, VERDICT_RULES.extendedWindow) }
}


/** The daemon, never the owner, settles a bet: pending reschedules the check,
 * regressed stays landed until reverted, any other verdict closes it. */
function settleOwnerBet(bet: OwnerBet, measurement: OwnerBetMeasurement, now: number): OwnerBet {
  if (measurement.verdict === 'pending') {
    const ready7 = verdictReadyAt(bet.landedAt!, VERDICT_RULES.window)
    return { ...bet, measurement, checkAt: now < ready7 ? ready7 : verdictReadyAt(bet.landedAt!, VERDICT_RULES.extendedWindow) }
  }
  if (measurement.verdict === 'regressed') return { ...bet, measurement, checkAt: null }
  return { ...bet, measurement, status: 'closed', closedAt: now, checkAt: null }
}
const {landedFixesBetween}=host.__atelier_owner_store
function fixesInBetWindow(db: Database.Database, bet: OwnerBet): OwnerBetOverlap[] {
  if (!bet.landedAt) return []
  const days = bet.measurement?.after.days || VERDICT_RULES.window
  return landedFixesBetween(db, bet.landedAt - (days + 1) * 86_400_000, verdictReadyAt(bet.landedAt, days))
    .map(fix => ({ fixId: fix.id, title: fix.title, landedAt: fix.landedAt!, changeRecordId: fix.changeRecordId }))
}
return { fixesInBetWindow, get OWNER_TIME_ZONE() { return zone() }, VERDICT_RULES, OWNER_COUNTER_RULES, shiftDate, dayStart, dayEnd, ownerDateOf, ownerCounterDays, ownerRate, buildOwnerScoreboard, ownerOwnAsks, verdictReadyAt, ownerBetVerdict, settleOwnerBet }
}
