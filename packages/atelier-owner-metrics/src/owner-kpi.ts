import type { EfficiencyMetric } from '@atelier-shared/contracts/owners'
import schema from './kpi-keys.json'
import { wasm } from './metrics-wasm.json'
import type Database from 'better-sqlite3'
import type { CurrentMeasurement } from '@atelier-main/atelier-owner-scoreboard'
import type { WorkOrigin } from '@atelier-main/work-points-v2'
import type {
  OwnerBetOverlap, OwnerCounterDay, OwnerCounterId, OwnerScoreboard, OwnerBet, OwnerBetMeasurement, OwnerKpiBoard, OwnerKpiId, OwnerKpiProject, OwnerKpiWindow, OwnerProjectPriorities, OwnerRate
} from '@atelier-shared/contracts/atelier-owner'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'

import type { IncidentAssessment, IncidentEnd } from '@atelier-main/workflow-incident-types'
import type { OwnerMetricsEnv } from './index'

interface Evidence {
  numstat(area: number, fresh: boolean, test: boolean, binary: boolean, added: number, deleted: number): void
  numstat_finish(): void
  numstat_read(index: number): number
  point_check(a: number, b: number): void
  point_drift(index: number): number
}
// One short-lived fold per input. No commit, path or release output crosses this ABI.
export const createEvidence = () => new WebAssembly.Instance(moduleBytes).exports as unknown as Evidence

interface Kernel {
  point_scale(i: number): number
  point_lower(value: number): number
  point_rule(index: number): number
  delivery_state(canceled: boolean, done: boolean, live: boolean, judged: boolean, failed: boolean): number
  delivery_failed(attempts: number): number
  delivery_retry(attempts: number): number
  counter_rule(index: number): number
  counter_days(days: number): number
  counter_history(days: number): number
  counter_sql_ptr(): number
  counter_sql_len(): number
  stage_flags(failed: boolean, awaiting: boolean, removed: boolean, attempt: number): number
  counter_decision(a: number, n: number, b: number, m: number): number
  window_action(changed: boolean, now: number, ready: number, sufficient: boolean, extended: boolean): number
  form_limit(mode: number): number
  form_part(limit: number, used: number, length: number): number
  score_rule(field: number): number
  mood_rule(index: number, penalty: boolean): number
  mood_limit(index: number): number
  mood_probe(state: number, earlier: boolean): number
  mood_cut(context: boolean, units: number): number
  mood_pending(classified: boolean, attempts: number): number
  mood_capacity(now: number, last: number, backoff: number, force: boolean, used: number): number
  delivery_rows_ptr(): number
  delivery_rows_len(): number
  stage_evidence(condition: number, decision: number): number
  evidence_limit(slot: number): number
  delivery_stage(previous: number, commit: boolean, dev: boolean, changed: boolean, deployment: boolean,
    completed: boolean, deployed: boolean, merged: boolean): number
  delivery_time(state: number, latest: number, onMain: boolean, completion: number): number
  dimension(value: number): number
  intake_points(effort: number, uncertainty: number, scope: number, verification: number): number
  intake_credit(points: number, rework: number, reopens: number): number
  next_attempt(now: number, attempts: number): number
  ledger_action(cancel: boolean, done: boolean, canceled: boolean, credited: boolean, assessed: boolean, changed: boolean): number
  memory: WebAssembly.Memory
  reserve(length: number): number
  begin_days(n: number): void
  day_credit(day: number, points: number, size: number, elapsed: number, user: boolean, project: number, rank: number): void
  day_attention(day: number, ms: number): void
  day_window(start: number, end: number, priorities: number): number
  day_samples(metric: number, priorities: number): number
  evaluate(method: number, end: number): number
  slice_ms(): number
  daily_value(hours: boolean, count: number, value: number): number
  probe_line(frame: boolean, marker: boolean, cause: boolean, closed: boolean): number
  sample_action(points: boolean, measured: number, changed: number): number
  ledger_ptr(): number
  ledger_len(): number
  waits_ptr(): number
  waits_len(): number
  quiet_hour(hour: number, sleep: number, wake: number): number
  wait_action(live: boolean, form: boolean, status: number, running: boolean, end: number, stopped: number, from: number, until: number): number
  wait_ms(start: number, end: number, first: number, last: number, days: number, wake: number, sleep: number): number
  project_weight(n: number, rank: number): number
  rate(key: number, lead: number, productivity: number, share: number, progress: number): number
  rework(tasks: number, unknown: number, share: number): number
}
const moduleBytes = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
interface Settlement {
  delivery(id: number, time: number, points: number, code: boolean, state: number, judged: boolean, root: boolean, previous: number): void
  inactive_update(previous: number, covered: boolean): number
  delivery_update(id: number, sameCover: boolean): number
  delivery_order(id: number, priority: number, key: number): void
  commit(id: number, sha: number): void
  parent(id: number, parent: number): void
  settle(): void
  primary(id: number): number
  credit(id: number): number
}
// Keep the attribution graph out of the persistent KPI instance.
export function createSettlement() {
  return new WebAssembly.Instance(moduleBytes).exports as unknown as Settlement
}

let guest: Kernel | undefined
function kernel() { return guest ??= new WebAssembly.Instance(moduleBytes).exports as unknown as Kernel }
// Resolve on demand. Holding a bound Wasm export in an async ledger closure
// would keep a discarded, oversized KPI memory alive after a report.
export function intakePolicy(): Pick<Kernel, 'dimension' | 'intake_points' | 'intake_credit' | 'next_attempt' | 'ledger_action' | 'sample_action' | 'daily_value' | 'probe_line'> {
  return kernel()
}
function readLedgerPlan() {
  const api = kernel()
  const entries = Buffer.from(api.memory.buffer, api.ledger_ptr(), api.ledger_len()).toString().split('\0')
  const fields: Record<string, string> = Object.create(null)
  for (let i = 0; i < entries.length; i += 2) fields[entries[i]] = entries[i + 1]
  const [pageSize, MAX_ATTEMPTS, BATCH, TEXT_LIMIT, ASSESS_TIMEOUT_MS, WINDOW_MS] = fields.limits.split(',').map(Number)
  return {
    sql: fields, WORK_LEDGER_PROMPT: fields.WORK_LEDGER_PROMPT,
    pageSize, MAX_ATTEMPTS, BATCH, TEXT_LIMIT, ASSESS_TIMEOUT_MS, WINDOW_MS,
    EFFICIENCY_METRICS: fields.live.split(',') as EfficiencyMetric[],
    RETIRED_EFFICIENCY_METRICS: fields.retired.split(','),
    POINTS_V1_METRIC: fields.legacy as EfficiencyMetric, POINTS_PROVISIONAL: fields.POINTS_PROVISIONAL
  }
}
let ledger: ReturnType<typeof readLedgerPlan> | undefined
export const ledgerPlan = () => ledger ??= readLedgerPlan()

/** The Rust catalog orders each page by its immutable unique key.
 * Finish each SELECT before running recovery queries or ledger writes. */
export function* ledgerPages<T>(db: Database.Database, first: string, next: string, key: keyof T, ...params: string[]) {
  let page = db.prepare(first).all(...params) as T[]
  let later: Database.Statement | undefined
  while (page.length) {
    yield page
    if (page.length < ledgerPlan().pageSize) return
    later ??= db.prepare(next)
    page = later.all(...params, page[page.length - 1][key]) as T[]
  }
}

let waits: string[][] | undefined
export function waitQueries(live: boolean) {
  if (!waits) {
    const api = kernel()
    const sql = Buffer.from(api.memory.buffer, api.waits_ptr(), api.waits_len()).toString().split('\0')
    waits = [sql.slice(0, 2), sql.slice(2, 4)]
  }
  return waits[Number(live)]
}
export function waitPolicy(): Pick<Kernel, 'wait_action' | 'quiet_hour'> { return kernel() }
export function moodPolicy(): Pick<Kernel, 'form_limit' | 'form_part' | 'score_rule' | 'mood_rule' | 'mood_limit' | 'mood_pending' | 'mood_capacity' | 'mood_cut' | 'mood_probe'> {
  return kernel()
}
function readCounterQueries() {
  const api = kernel()
  const [stages, asks, ends, done, own] = Buffer.from(api.memory.buffer, api.counter_sql_ptr(), api.counter_sql_len()).toString().split('\0')
  return { stages, asks, ends, done, own }
}
let counterSql: ReturnType<typeof readCounterQueries> | undefined
const counterQueries = () => counterSql ??= readCounterQueries()
let stageQuery: string | undefined
export function deliveryRows() {
  const reader = kernel()
  return stageQuery ??= Buffer.from(reader.memory.buffer, reader.delivery_rows_ptr(), reader.delivery_rows_len()).toString()
}
export function pointsPolicy(): Pick<Kernel, 'stage_evidence' | 'evidence_limit' | 'delivery_stage' | 'delivery_time' | 'delivery_state' | 'delivery_retry' | 'delivery_failed' | 'point_rule' | 'point_scale' | 'point_lower'> {
  return kernel()
}
function nullable(n: number) { return Number.isNaN(n) ? null : n }
const keyIndex = (key: OwnerKpiId) => schema.keys.indexOf(key)
function ownerKpiValue(key: OwnerKpiId, w: OwnerKpiWindow) {
  return nullable(kernel().rate(keyIndex(key), w.leadTimeHours ?? NaN, w.pointsPerAttentionHour ?? NaN, w.selfShare ?? NaN, w.progress))
}
export function measuredRework(tasks: number, unknown: number | null, share: number | null) {
  return nullable(kernel().rework(tasks, unknown ?? NaN, share ?? NaN))
}

// Host platforms use little-endian f64. Consume the result synchronously
// before another call can reallocate the guest buffer.
function compute(method: 0 | 1 | 2, size: number, write: (v: Float64Array) => void, end = 0) {
  if (size > 0xfffffff) throw new RangeError('KPI input exceeds Wasm address space')
  const engine = kernel()
  const buffer = (n: number) => {
    const offset = engine.reserve(n)
    return new Float64Array(engine.memory.buffer, offset, n)
  }
  try {
    write(buffer(size))
    const n = engine.evaluate(method, end)
    if (!n) throw new Error('Invalid KPI input')
    return buffer(n)
  } catch (error) {
    guest = undefined
    throw error
  } finally {
    if (engine.memory.buffer.byteLength > 8 * 1024 * 1024) guest = undefined
  }
}

export function createOwnerKpi(host: OwnerMetricsHost, modules: { 'atelier-owner-scoreboard': ReturnType<typeof createAtelierOwnerScoreboard>, 'user-engagement': ReturnType<typeof import('./user-engagement').createUserServices>['user-engagement'], 'work-points-v2': ReturnType<typeof import('./work-points-v2').createWorkPointsV2> }, userAttention: (db: Database.Database, date: string) => number) {
const { dayEnd, dayStart, ownerBetVerdict, ownerDateOf, shiftDate, verdictReadyAt, VERDICT_RULES } = modules["atelier-owner-scoreboard"]
const workPoints = modules["work-points-v2"], { workPointsDrift } = workPoints
const { isOwnerKpi } = host["___shared_atelier_owner"]


/** Measurement code (MEASUREMENT_PATHS): the Atelier Owner's KPI from work
 * points v2 and KPI bet verdicts. Every number is
 * computed from raw tables; the only owner_state input is the user's project
 * order. Docs: docs/atelier-owner.md. */


const OWNER_KPI_RULES = {
  /** Each user action or presence beat counts as this much attention; overlaps merge.
   * Presence is written at most every 5 minutes per surface while Atelier is open. */
  attentionSliceMs: kernel().slice_ms(),
  days: schema.days, weeks: 8,
  /** Credited tasks per side before a KPI verdict; the windows extend once like counter bets. */
  minTasks: 10
} as const


/** Measure of the union of [t, t + slice) over `times` (ascending), cut at `end`. */
function attentionMs(times: number[], end: number): number {
  return compute(0, times.length, v => v.set(times), end)[0]
}

function ownerProjectPriorities(db: Database.Database): OwnerProjectPriorities {
  const row = db.prepare("SELECT body FROM owner_state WHERE id='project-priorities'").get() as { body: string } | undefined
  const value = row ? JSON.parse(row.body) as Partial<OwnerProjectPriorities> : null
  return { projectIds: Array.isArray(value?.projectIds) ? value.projectIds.filter(id => typeof id === 'string') : [], setAt: typeof value?.setAt === 'number' ? value.setAt : null }
}


/** Rank i of n weighs (n - i) / n; an unlisted project 1 / (n + 1), below the
 * last listed one. Without an order every project weighs 1. */
function projectWeight(priorities: OwnerProjectPriorities, projectId: string | null): number {
  return kernel().project_weight(priorities.projectIds.length, projectId === null ? -1 : priorities.projectIds.indexOf(projectId))
}

function datesFrom(from: string, to: string): string[] {
  const dates: string[] = []
  for (let date = from; date <= to; date = shiftDate(date, 1)) dates.push(date)
  return dates
}


function dayStats(db: Database.Database, from: string, to: string, priorities: OwnerProjectPriorities) {
  // Keep the numeric ledger in its own Wasm instance. The long-lived policy
  // never retains a complete board, including after a throwing SQLite iterator.
  const engine = new WebAssembly.Instance(moduleBytes).exports as unknown as Kernel
  const dates = datesFrom(from, to)
  const indices = new Map(dates.map((date, i) => [date, i]))
  const ids = new Map<string | null, number>()
  engine.begin_days(dates.length)
  if (dates.length) {
    const rows = db.prepare(`SELECT credited_points AS points, points AS size, live_at, requested_at, origin_kind, project_id FROM work_points_v2
      WHERE state='credited' AND version=? AND credited_points > 0 AND live_at >= ? AND live_at < ?`)
      .iterate(workPoints.WORK_POINTS_VERSION, dayStart(from), dayEnd(to)) as Iterable<{
        points: number; size: number; live_at: number; requested_at: number; origin_kind: WorkOrigin; project_id: string | null }>
    const ranks: number[] = []
    for (const row of rows) {
      const day = indices.get(ownerDateOf(row.live_at))
      if (day === undefined) continue
      let id = ids.get(row.project_id)
      if (id === undefined) {
        id = ids.size
        ids.set(row.project_id, id)
        ranks.push(row.project_id === null ? -1 : priorities.projectIds.indexOf(row.project_id))
      }
      engine.day_credit(day, row.points, row.size, row.live_at - row.requested_at, row.origin_kind === 'user', id, ranks[id])
    }
  }
  dates.forEach((date, i) => engine.day_attention(i, userAttention(db, date)))
  const keys = [...ids.keys()]
  const projects = priorities.projectIds.length
  function read(size: number) {
    const ptr = engine.reserve(size)
    return new Float64Array(engine.memory.buffer, ptr, size)
  }
  return {
    length: dates.length, keys,
    window(a: string, b: string) {
      const start = dates.length ? indices.get(a)! : 0
      const end = dates.length ? indices.get(b)! + 1 : 0
      return read(engine.day_window(start, end, projects))
    },
    samples(kpi: OwnerKpiId) {
      const index = keyIndex(kpi)
      const metric = index < 0 ? schema.keys.length - 1 : index
      const values = read(engine.day_samples(metric, projects))
      return metric === 0 ? Array.from(values, Math.log) : Array.from(values)
    }
  }
}

function median(values: number[]): number | null {
  return nullable(compute(1, values.length, v => v.set(values))[0])
}

function windowOf(stats: ReturnType<typeof dayStats>, from: string, to: string, names: Map<string, string>): OwnerKpiWindow {
  const out = stats.window(from, to), keys = stats.keys
  const projects: OwnerKpiProject[] = []
  for (let i = 14; i < out.length; i += 4) {
    const projectId = keys[out[i]]
    projects.push({ projectId, name: projectId ? names.get(projectId) ?? projectId : '(no project)',
      points: out[i + 1], weight: out[i + 2], weighted: out[i + 3] })
  }
  const bucket = (i: number) => ({ medianHours: nullable(out[i]), tasks: out[i + 1] })
  return { from, to, points: out[0], tasks: out[1], leadTimeHours: nullable(out[2]), attentionHours: out[3],
    pointsPerAttentionHour: nullable(out[4]), selfPoints: out[5], selfShare: nullable(out[6]), progress: out[7],
    leadTimeBuckets: { small: bucket(8), medium: bucket(10), large: bucket(12) }, projects }
}

const mondayOf = (date: string) => shiftDate(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7))


function context(db: Database.Database) {
  const priorities = ownerProjectPriorities(db)
  const names = new Map<string, string>()
  for (const row of db.prepare('SELECT id, name FROM projects').iterate() as Iterable<{ id: string; name: string }>) names.set(row.id, row.name)
  return { priorities, names }
}


/** The KPI on a 7-day rolling window, the last 30 such windows and the last 8 weeks. */
function buildOwnerKpi(db: Database.Database, now: number): OwnerKpiBoard {
  const today = ownerDateOf(now), yesterday = shiftDate(today, -1)
  const thisWeek = mondayOf(today)
  const from = [shiftDate(yesterday, -(OWNER_KPI_RULES.days - 1) - 6), shiftDate(thisWeek, -7 * (OWNER_KPI_RULES.weeks - 1))].sort()[0]
  const { priorities, names } = context(db)
  const stats = dayStats(db, from, today, priorities)
  const span = (a: string, b: string) => windowOf(stats, a, b, names)
  const coverage = { credited: 0, covered: 0, pending: 0, failed: 0, unverified: 0, waiting: 0 }
  for (const row of db.prepare(`SELECT w.state, COUNT(*) AS n FROM work_points_v2 w JOIN tasks t ON t.id = w.task_id
    WHERE t.completed_at >= ? GROUP BY w.state`).all(dayStart(shiftDate(today, -29))) as Array<{ state: string; n: number }>) {
    if (row.state in coverage) coverage[row.state as keyof typeof coverage] = row.n
  }
  return {
    version: workPoints.WORK_POINTS_VERSION,
    anchors: workPoints.WORK_POINT_ANCHORS.anchors.map(a => ({ points: a.points, title: a.title })),
    rolling7: span(shiftDate(yesterday, -6), yesterday),
    days: Array.from({ length: OWNER_KPI_RULES.days }, (_, i) => {
      const date = shiftDate(yesterday, -i)
      return { ...span(shiftDate(date, -6), date), date }
    }),
    weeks: Array.from({ length: OWNER_KPI_RULES.weeks }, (_, i) => {
      const monday = shiftDate(thisWeek, -7 * i)
      return span(monday, [shiftDate(monday, 6), today].sort()[0])
    }),
    priorities,
    coverage,
    drift: workPointsDrift(db, now)
  }
}


// ─── Bet verdicts ────────────────────────────────────────────────────────────

interface KpiSide { window: OwnerKpiWindow; rate: OwnerRate; samples: number[] }

interface KpiWindow { before: KpiSide; after: KpiSide; measurementChanged: boolean }


function measureKpi(db: Database.Database, bet: OwnerBet & { counter: OwnerKpiId }, days: number, today: string, current: CurrentMeasurement): KpiWindow {
  const landed = ownerDateOf(bet.landedAt!)
  const { priorities, names } = context(db)
  const side = (from: string, to: string): KpiSide => {
    const stats = dayStats(db, from, to, priorities)
    const window = windowOf(stats, from, to, names)
    return { window, rate: { numerator: window.points, denominator: window.tasks, rate: ownerKpiValue(bet.counter, window), days: stats.length }, samples: stats.samples(bet.counter) }
  }
  const before = side(shiftDate(landed, -days), shiftDate(landed, -1))
  const after = side(shiftDate(landed, 1), [shiftDate(landed, days), shiftDate(today, -1)].sort()[0])
  // Reordering projects after landing changes what project progress means.
  const reordered = bet.counter === 'project_progress' && (priorities.setAt ?? 0) > bet.landedAt!
  const measurementChanged = !bet.counterCommit || (current.counter ?? null) !== bet.counterCommit || reordered
  return { before, after, measurementChanged }
}


const kpiSufficient = (w: KpiWindow) => w.before.window.tasks >= OWNER_KPI_RULES.minTasks && w.after.window.tasks >= OWNER_KPI_RULES.minTasks
  && w.before.rate.rate !== null && w.after.rate.rate !== null


const fmtKpi = (side: KpiSide) => `${side.rate.rate === null ? 'n/a' : side.rate.rate.toFixed(3)} (${side.window.points} pts / ${side.window.tasks} tasks)`


function decideKpi(kpi: OwnerKpiId, w: KpiWindow, days: number): Pick<OwnerBetMeasurement, 'verdict' | 'reason'> {
  const v1 = w.before.rate.rate!, v2 = w.after.rate.rate!
  const a = w.before.samples, b = w.after.samples
  const decision = compute(2, 6 + a.length + b.length, v => {
    v.set([keyIndex(kpi), v1, v2, VERDICT_RULES.relativeChange, VERDICT_RULES.standardErrors, a.length])
    v.set(a, 6)
    v.set(b, 6 + a.length)
  })[0]
  const summary = `${kpi} ${fmtKpi(w.before)} -> ${fmtKpi(w.after)} over ${days}-day windows`
  if (decision < 0) return { verdict: 'regressed', reason: `${kpi} worsened: ${summary}. Revert required.` }
  if (decision > 0) return { verdict: 'effective', reason: `Improved >= ${VERDICT_RULES.relativeChange * 100}% and >= ${VERDICT_RULES.standardErrors} standard errors: ${summary}.` }
  return { verdict: 'ineffective', reason: `No significant improvement: ${summary}.` }
}


/**
 * A landed KPI bet's verdict, on all credited work (the user's and self-initiated:
 * the KPI is the whole output). Same windows and thresholds as counter bets
 * (ownerBetVerdict), with >=10 credited tasks per side in place of 20 events
 * and the standard error over log lead times or daily KPI values.
 * inconclusive also when the user reordered projects after a project_progress bet landed.
 */
function ownerKpiBetVerdict(db: Database.Database, bet: OwnerBet & { counter: OwnerKpiId }, now: number, current: CurrentMeasurement): OwnerBetMeasurement {
  if (bet.landedAt === null) throw new Error('Bet has not landed')
  const today = ownerDateOf(now)
  const result = (w: KpiWindow, verdict: OwnerBetMeasurement['verdict'], reason: string): OwnerBetMeasurement =>
    ({ computedAt: now, counter: bet.counter, before: w.before.rate, after: w.after.rate, measurementChanged: w.measurementChanged, verdict, reason })
  const changed = (w: KpiWindow) => result(w, 'inconclusive', `KPI definitions or the user's project order changed since landing (bet counted at ${bet.counterCommit ?? 'unknown'}, now ${current.counter ?? 'unknown'}); before and after are not comparable.`)
  const w7 = measureKpi(db, bet, VERDICT_RULES.window, today, current)
  const ready7 = verdictReadyAt(bet.landedAt, VERDICT_RULES.window)
  const first = kernel().window_action(w7.measurementChanged, now, ready7, kpiSufficient(w7), false)
  if (first === 1) return changed(w7)
  if (first === 2) return result(w7, 'pending', `After window completes at ${new Date(ready7).toISOString()}.`)
  if (first === 3) return { ...result(w7, 'pending', ''), ...decideKpi(bet.counter, w7, VERDICT_RULES.window) }
  const ready14 = verdictReadyAt(bet.landedAt, VERDICT_RULES.extendedWindow)
  const w14 = measureKpi(db, bet, VERDICT_RULES.extendedWindow, today, current)
  const extended = kernel().window_action(w14.measurementChanged, now, ready14, kpiSufficient(w14), true)
  if (extended === 1) return changed(w14)
  if (extended === 2) return result(w14, 'pending', `Fewer than ${OWNER_KPI_RULES.minTasks} credited tasks on a side after 7 days (before ${w7.before.window.tasks}, after ${w7.after.window.tasks}); windows extend to 14 days, complete at ${new Date(ready14).toISOString()}.`)
  if (extended === 4) return result(w14, 'inconclusive', `Insufficient data at day 14: before ${w14.before.window.tasks} credited tasks, after ${w14.after.window.tasks} (need ${OWNER_KPI_RULES.minTasks} each).`)
  return { ...result(w14, 'pending', ''), ...decideKpi(bet.counter, w14, VERDICT_RULES.extendedWindow) }
}


/** KPI bets settle on the KPI; counter bets opened before it on their counter. */
function judgeOwnerBet(db: Database.Database, bet: OwnerBet, now: number, current: CurrentMeasurement): OwnerBetMeasurement {
  const counter = bet.counter
  return isOwnerKpi(counter) ? ownerKpiBetVerdict(db, { ...bet, counter }, now, current) : ownerBetVerdict(db, bet, now, current)
}


/** One line for the owner's wake: the KPI over the last 7 complete days. */
function kpiHeadline(board: OwnerKpiBoard): string {
  const w = board.rolling7, n = (v: number | null, digits = 1) => v === null ? 'n/a' : v.toFixed(digits)
  return `KPI ${w.from}..${w.to} (${board.version}): lead time median ${n(w.leadTimeHours)}h, ${n(w.pointsPerAttentionHour, 2)} points per user attention hour (${w.points} pts / ${n(w.attentionHours)}h), self-initiated ${w.selfShare === null ? 'n/a' : `${Math.round(w.selfShare * 100)}%`}, project progress ${n(w.progress)}; ${w.tasks} credited tasks, ${board.coverage.pending} pending, ${board.coverage.failed} failed to judge, ${board.coverage.unverified} unverified.`
}
return { OWNER_KPI_RULES, attentionMs, ownerProjectPriorities, projectWeight, median, buildOwnerKpi, ownerKpiBetVerdict, judgeOwnerBet, kpiHeadline }
}

// A report owns its counters. Reentrant calls never share deductions.
interface Day {
  memory: WebAssembly.Memory
  missing_points(bucket: number, count: number): number
  sample_wait(stale: boolean, elapsed: number): void
  sample_loss(tag: number): void
  sample_score(actions: number): number
  day_action(at: number): void
  day_start(gap: number, end: number, collect: boolean): void
  day_presence(at: number): void
  day_finish(): number
  day_response(end: number, now: number, elapsed: number, slow: number, verySlow: number): number
  mood_entry(index: number, attempts: number): number
  day_mood(index: number, eligible: boolean): void
  day_pending(): number
  mood_mean(): number
  response_median(): number
  day_times(): number
  sessions(): number
  deduct(bucket: number, points: number, limit: number): number
  score(): number
}
export const createDay = () => new WebAssembly.Instance(moduleBytes).exports as unknown as Day
export function wakingTime(start: number, end: number, first: number, last: number, days: number, wake: number, sleep: number) {
  return kernel().wait_ms(start, end, first, last, days, wake, sleep)
}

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

const VERDICT_RULES = {
  window: kernel().counter_rule(0), extendedWindow: kernel().counter_rule(1),
  minEvents: kernel().counter_rule(2), relativeChange: kernel().counter_rule(3),
  standardErrors: kernel().counter_rule(4), reportGraceMs: kernel().counter_rule(5)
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
  const ids = new Set<string>()
  for (const row of db.prepare(sql).iterate() as Iterable<{ id: string }>) ids.add(row.id)
  return ids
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

  const queries = counterQueries()
  const stages = db.prepare(queries.stages)
    .iterate(start, end) as Iterable<{ task_id: string; status: string; error_code: string | null; attempt: number; completed_at: number }>
  for (const row of stages) {
    const bucket = day(row.completed_at, originOf(row.task_id))
    if (!bucket) continue
    bucket.stageRecords++
    const flags = kernel().stage_flags(row.status === 'failed', row.error_code === 'awaiting_user', row.error_code === 'account_removed', row.attempt)
    bucket.stageFailures += flags & 1
    bucket.stageRetries += flags >> 1
  }

  const asks = db.prepare(queries.asks)
    .iterate(start, end) as Iterable<{ task_id: string | null; conversation_id: string | null; created_at: number; conversation_task_id: string | null }>
  for (const row of asks) {
    if (row.conversation_id && ownerConversations.has(row.conversation_id)) { result.ownerAsks++; continue }
    const origin = row.conversation_id && loopConversations.has(row.conversation_id) ? 'owner' : originOf(row.task_id ?? row.conversation_task_id)
    const bucket = day(row.created_at, origin)
    if (bucket) bucket.asks++
  }

  const ends = db.prepare(queries.ends).iterate(start, end) as Iterable<{ body: string; ended_at: number }>
  for (const row of ends) {
    const assessment = JSON.parse(row.body) as IncidentAssessment
    if (!isAvoidableAsk(assessment.ask)) continue
    const origin = endOrigin(db, assessment.end, ownerTasks, ownerConversations, loopConversations)
    const bucket = origin && day(row.ended_at, origin)
    if (bucket) bucket.avoidableAsks++
  }

  // Aggregate once per completed task. Do not retain a second list of task IDs,
  // a JSON copy of that list or maps of every token and rework total in JS.
  const done = db.prepare(queries.done)
    .iterate(start, end) as Iterable<{ id: string; completed_at: number; extra: number | null; input: number | null }>
  for (const task of done) {
    const bucket = day(task.completed_at, originOf(task.id))
    if (!bucket) continue
    bucket.tasksDone++
    bucket.taskReworks += task.extra ?? 0
    bucket.inputTokens += task.input ?? 0
  }
  return result
}


const countIndex: Record<CountKey, number> = { stageRecords: 0, stageFailures: 1, stageRetries: 2, asks: 3, avoidableAsks: 4, tasksDone: 5, taskReworks: 6 }

function windowRates(days: OwnerCounterDay[]) {
  const guest = new WebAssembly.Instance(moduleBytes).exports as unknown as {
    counter_day(records: number, failures: number, retries: number, asks: number, avoidable: number, done: number, reworks: number): void
    counter_sum(index: number): number
    counter_rate(numerator: number, denominator: number, scale: number): number
  }
  for (const day of days) guest.counter_day(day.stageRecords, day.stageFailures, day.stageRetries, day.asks, day.avoidableAsks, day.tasksDone, day.taskReworks)
  return (counter: OwnerCounterId): OwnerRate => {
    const rule = OWNER_COUNTER_RULES[counter]
    const numerator = guest.counter_sum(countIndex[rule.numerator]), denominator = guest.counter_sum(countIndex[rule.denominator])
    return { numerator, denominator, rate: nullable(guest.counter_rate(numerator, denominator, rule.scale)), days: days.length }
  }
}

function ownerRate(counter: OwnerCounterId, days: OwnerCounterDay[]): OwnerRate {
  return windowRates(days)(counter)
}

function buildOwnerScoreboard(db: Database.Database, options: { now: number; days?: number; counterCommit?: string | null }): OwnerScoreboard {
  const days = kernel().counter_days(options.days ?? 14)
  const today = ownerDateOf(options.now)
  // Even short views need all seven completed days for the rates.
  const from = shiftDate(today, -kernel().counter_history(days))
  const counters = ownerCounterDays(db, from, today)
  const rate = windowRates(counters.user.slice(1, VERDICT_RULES.window + 1))
  counters.user.length = counters.owner.length = days
  return {
    generatedAt: options.now,
    counterCommit: options.counterCommit ?? null,
    counters: { user: counters.user, owner: counters.owner },
    rates: Object.fromEntries(OWNER_COUNTERS.map(counter => [counter, rate(counter)])) as OwnerScoreboard['rates']
  }
}


/** Ask-user forms from the owner's own conversation over the last 7 days. */
function ownerOwnAsks(db: Database.Database, now: number): number {
  const today = ownerDateOf(now)
  const first = shiftDate(today, 1 - VERDICT_RULES.window)
  return db.prepare(counterQueries().own).pluck().get(dayStart(first), dayEnd(today)) as number
}


interface Window {
  before: OwnerRate
  after: OwnerRate
  measurementChanged: boolean
}


const events = (rate: OwnerRate) => rate.numerator + rate.denominator

const decisionFor = (w: Window) => kernel().counter_decision(
  w.before.numerator, w.before.denominator, w.after.numerator, w.after.denominator)
const sufficient = (w: Window) => decisionFor(w) !== 0


/** First instant a window of `days` after landing is complete, including a
 * grace period after its last day. */
function verdictReadyAt(landedAt: number, days: number): number {
  return dayEnd(shiftDate(ownerDateOf(landedAt), days)) + VERDICT_RULES.reportGraceMs
}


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
  const decision = decisionFor(w)
  const summary = `${counter} ${fmt(w.before)} -> ${fmt(w.after)} over ${days}-day windows`
  if (decision < 0) return { verdict: 'regressed', reason: `${counter} worsened: ${summary}. Revert required.` }
  if (decision === 2) return { verdict: 'effective', reason: `Improved >= ${VERDICT_RULES.relativeChange * 100}% and >= ${VERDICT_RULES.standardErrors} standard errors: ${summary}.` }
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
  const ready7 = verdictReadyAt(bet.landedAt, VERDICT_RULES.window)
  const first = kernel().window_action(w7.measurementChanged, now, ready7, sufficient(w7), false)
  if (first === 1) return changed(w7)
  if (first === 2) return result(w7, 'pending', `After window completes at ${new Date(ready7).toISOString()}.`)
  if (first === 3) return { ...result(w7, 'pending', ''), ...decide(bet.counter as OwnerCounterId, w7, VERDICT_RULES.window) }
  const ready14 = verdictReadyAt(bet.landedAt, VERDICT_RULES.extendedWindow)
  const w14 = measureWindow(db, bet, VERDICT_RULES.extendedWindow, today, current)
  const extended = kernel().window_action(w14.measurementChanged, now, ready14, sufficient(w14), true)
  if (extended === 1) return changed(w14)
  if (extended === 2) return result(w14, 'pending', `Fewer than ${VERDICT_RULES.minEvents} events on a side after 7 days (before ${events(w7.before)}, after ${events(w7.after)}); windows extend to 14 days, complete at ${new Date(ready14).toISOString()}.`)
  if (extended === 4) return result(w14, 'inconclusive', `Insufficient data at day 14: before ${events(w14.before)} events, after ${events(w14.after)} (need ${VERDICT_RULES.minEvents} each and a non-zero denominator).`)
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
