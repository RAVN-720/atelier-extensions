import {ownerKpiValue,OWNER_KPI_BETTER} from './kpi-policy'
import type Database from 'better-sqlite3'
import type { CurrentMeasurement } from '@atelier-main/atelier-owner-scoreboard'
import type { WorkOrigin } from '@atelier-main/work-points-v2'
import type {
  OwnerBet, OwnerBetMeasurement, OwnerKpiBoard, OwnerKpiId, OwnerKpiProject, OwnerKpiWindow, OwnerProjectPriorities, OwnerRate
} from '@atelier-shared/contracts/atelier-owner'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'

export function createOwnerKpi(host: OwnerMetricsHost, modules: { 'atelier-owner-scoreboard': ReturnType<typeof import('./atelier-owner-scoreboard').createAtelierOwnerScoreboard>, 'user-engagement': ReturnType<typeof import('./user-engagement').createUserEngagement>, 'work-points-v2': ReturnType<typeof import('./work-points-v2').createWorkPointsV2> }) {
const { dayEnd, dayStart, ownerBetVerdict, ownerDateOf, shiftDate, verdictReadyAt, VERDICT_RULES } = modules["atelier-owner-scoreboard"]
const { userActivityTimes } = modules["user-engagement"]
const workPoints = modules["work-points-v2"], { workPointsDrift } = workPoints
const { isOwnerKpi } = host["___shared_atelier_owner"]


/** Measurement code (MEASUREMENT_PATHS): the Atelier Owner's KPI from work
 * points v2 and KPI bet verdicts. Every number is
 * computed from raw tables; the only owner_state input is the user's project
 * order. Docs: docs/atelier-owner.md. */

const HOUR = 3_600_000

const OWNER_KPI_RULES = {
  /** Each user action or presence beat counts as this much attention; overlaps merge.
   * Presence is written at most every 5 minutes per surface while Atelier is open. */
  attentionSliceMs: 5 * 60_000,
  days: 30, weeks: 8,
  /** Credited tasks per side before a KPI verdict; the windows extend once like counter bets. */
  minTasks: 10
} as const


/** `points` is the task's own credit (work it carries is credited to those tasks); `size` the judged size of its delivery. */
interface Credit { date: string; points: number; size: number; leadHours: number; origin: WorkOrigin; projectId: string | null }

interface DayStat { date: string; credits: Credit[]; attentionMs: number }


/** Measure of the union of [t, t + slice) over `times` (ascending), cut at `end`. */
function attentionMs(times: number[], end: number): number {
  let total = 0
  for (let i = 0; i < times.length; i++) {
    const stop = Math.min(times[i] + OWNER_KPI_RULES.attentionSliceMs, times[i + 1] ?? Infinity, end)
    if (stop > times[i]) total += stop - times[i]
  }
  return total
}


function ownerProjectPriorities(db: Database.Database): OwnerProjectPriorities {
  const row = db.prepare("SELECT body FROM owner_state WHERE id='project-priorities'").get() as { body: string } | undefined
  const value = row ? JSON.parse(row.body) as Partial<OwnerProjectPriorities> : null
  return { projectIds: Array.isArray(value?.projectIds) ? value.projectIds.filter(id => typeof id === 'string') : [], setAt: typeof value?.setAt === 'number' ? value.setAt : null }
}


/** Rank i of n weighs (n - i) / n; an unlisted project 1 / (n + 1), below the
 * last listed one. Without an order every project weighs 1. */
function projectWeight(priorities: OwnerProjectPriorities, projectId: string | null): number {
  const n = priorities.projectIds.length
  if (!n) return 1
  const rank = projectId === null ? -1 : priorities.projectIds.indexOf(projectId)
  return rank < 0 ? 1 / (n + 1) : (n - rank) / n
}


function datesFrom(from: string, to: string): string[] {
  const dates: string[] = []
  for (let date = from; date <= to; date = shiftDate(date, 1)) dates.push(date)
  return dates
}


function dayStats(db: Database.Database, from: string, to: string): Map<string, DayStat> {
  const stats = new Map(datesFrom(from, to).map(date => [date, { date, credits: [] as Credit[], attentionMs: 0 }]))
  const rows = db.prepare(`SELECT credited_points AS points, points AS size, live_at, requested_at, origin_kind, project_id FROM work_points_v2
    WHERE state='credited' AND version=? AND credited_points > 0 AND live_at >= ? AND live_at < ?`).all(workPoints.WORK_POINTS_VERSION, dayStart(from), dayEnd(to)) as Array<{
      points: number; size: number; live_at: number; requested_at: number; origin_kind: WorkOrigin; project_id: string | null }>
  for (const row of rows) {
    const date = ownerDateOf(row.live_at)
    stats.get(date)?.credits.push({ date, points: row.points, size: row.size, leadHours: Math.max(0, row.live_at - row.requested_at) / HOUR, origin: row.origin_kind, projectId: row.project_id })
  }
  // All of the user's attention counts, their own Atelier chats and forms included.
  for (const stat of stats.values()) stat.attentionMs = attentionMs(userActivityTimes(db, stat.date, 'all'), dayEnd(stat.date))
  return stats
}


function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}


const BUCKETS = { small: (p: number) => p <= 3, medium: (p: number) => p >= 5 && p <= 8, large: (p: number) => p >= 13 } as const


function windowOf(days: DayStat[], from: string, to: string, priorities: OwnerProjectPriorities, names: Map<string, string>): OwnerKpiWindow {
  const credits = days.flatMap(day => day.credits)
  const points = credits.reduce((sum, c) => sum + c.points, 0)
  const attentionHours = days.reduce((sum, day) => sum + day.attentionMs, 0) / HOUR
  const selfPoints = credits.filter(c => c.origin !== 'user').reduce((sum, c) => sum + c.points, 0)
  const byProject = new Map<string | null, number>()
  for (const c of credits) byProject.set(c.projectId, (byProject.get(c.projectId) ?? 0) + c.points)
  const projects: OwnerKpiProject[] = [...byProject].map(([projectId, sum]) => {
    const weight = projectWeight(priorities, projectId)
    return { projectId, name: projectId ? names.get(projectId) ?? projectId : '(no project)', points: sum, weight, weighted: sum * weight }
  }).sort((a, b) => b.weighted - a.weighted || b.points - a.points)
  const bucket = (match: (p: number) => boolean) => {
    const list = credits.filter(c => match(c.size))
    return { medianHours: median(list.map(c => c.leadHours)), tasks: list.length }
  }
  return {
    from, to, points, tasks: credits.length,
    leadTimeHours: median(credits.map(c => c.leadHours)),
    leadTimeBuckets: { small: bucket(BUCKETS.small), medium: bucket(BUCKETS.medium), large: bucket(BUCKETS.large) },
    attentionHours,
    pointsPerAttentionHour: attentionHours > 0 ? points / attentionHours : null,
    selfPoints,
    selfShare: points ? selfPoints / points : null,
    progress: projects.reduce((sum, p) => sum + p.weighted, 0),
    projects
  }
}


const mondayOf = (date: string) => shiftDate(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7))


function context(db: Database.Database) {
  const priorities = ownerProjectPriorities(db)
  const names = new Map((db.prepare('SELECT id, name FROM projects').all() as Array<{ id: string; name: string }>).map(row => [row.id, row.name]))
  return { priorities, names }
}


/** The KPI on a 7-day rolling window, the last 30 such windows and the last 8 weeks. */
function buildOwnerKpi(db: Database.Database, now: number): OwnerKpiBoard {
  const today = ownerDateOf(now), yesterday = shiftDate(today, -1)
  const thisWeek = mondayOf(today)
  const from = [shiftDate(yesterday, -(OWNER_KPI_RULES.days - 1) - 6), shiftDate(thisWeek, -7 * (OWNER_KPI_RULES.weeks - 1))].sort()[0]
  const stats = dayStats(db, from, today)
  const { priorities, names } = context(db)
  const span = (a: string, b: string) => windowOf(datesFrom(a, b).map(date => stats.get(date)!), a, b, priorities, names)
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

/** Per-sample values a KPI's standard error is taken over: log lead hours per
 * task, otherwise the KPI's daily values. */
function samples(kpi: OwnerKpiId, days: DayStat[], priorities: OwnerProjectPriorities): number[] {
  if (kpi === 'lead_time') return days.flatMap(day => day.credits.map(c => Math.log(Math.max(c.leadHours, 0.1))))
  return days.flatMap(day => {
    const points = day.credits.reduce((sum, c) => sum + c.points, 0)
    if (kpi === 'points_per_attention_hour') return day.attentionMs > 0 ? [points / (day.attentionMs / HOUR)] : []
    if (kpi === 'self_initiated_share') return points ? [day.credits.filter(c => c.origin !== 'user').reduce((sum, c) => sum + c.points, 0) / points] : []
    return [day.credits.reduce((sum, c) => sum + c.points * projectWeight(priorities, c.projectId), 0)]
  })
}


function meanVar(values: number[]) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  return { mean, variance: values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / Math.max(values.length - 1, 1) }
}


interface KpiSide { window: OwnerKpiWindow; rate: OwnerRate; samples: number[] }

interface KpiWindow { before: KpiSide; after: KpiSide; measurementChanged: boolean }


function measureKpi(db: Database.Database, bet: OwnerBet & { counter: OwnerKpiId }, days: number, today: string, current: CurrentMeasurement): KpiWindow {
  const landed = ownerDateOf(bet.landedAt!)
  const { priorities, names } = context(db)
  const side = (from: string, to: string): KpiSide => {
    const stats = to < from ? [] : [...dayStats(db, from, to).values()]
    const window = windowOf(stats, from, to, priorities, names)
    return { window, rate: { numerator: window.points, denominator: window.tasks, rate: ownerKpiValue(bet.counter, window), days: stats.length }, samples: samples(bet.counter, stats, priorities) }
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
  const sign = OWNER_KPI_BETTER[kpi] === 'lower' ? -1 : 1
  // Positive gain is better; relative to the before value.
  const gain = sign * (v2 - v1), relative = v1 === 0 ? (gain === 0 ? 0 : Infinity * Math.sign(gain)) : gain / Math.abs(v1)
  const a = w.before.samples, b = w.after.samples
  let significant = false
  if (a.length >= 2 && b.length >= 2) {
    const x = meanVar(a), y = meanVar(b)
    const se = Math.sqrt(x.variance / a.length + y.variance / b.length)
    significant = x.mean !== y.mean && Math.abs(y.mean - x.mean) >= VERDICT_RULES.standardErrors * se
  }
  const improved = relative >= VERDICT_RULES.relativeChange && significant
  const worsened = relative <= -VERDICT_RULES.relativeChange && significant
  const summary = `${kpi} ${fmtKpi(w.before)} -> ${fmtKpi(w.after)} over ${days}-day windows`
  if (worsened) return { verdict: 'regressed', reason: `${kpi} worsened: ${summary}. Revert required.` }
  if (improved) return { verdict: 'effective', reason: `Improved >= ${VERDICT_RULES.relativeChange * 100}% and >= ${VERDICT_RULES.standardErrors} standard errors: ${summary}.` }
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
  if (w7.measurementChanged) return changed(w7)
  const ready7 = verdictReadyAt(bet.landedAt, VERDICT_RULES.window)
  if (now < ready7) return result(w7, 'pending', `After window completes at ${new Date(ready7).toISOString()}.`)
  if (kpiSufficient(w7)) return { ...result(w7, 'pending', ''), ...decideKpi(bet.counter, w7, VERDICT_RULES.window) }
  const ready14 = verdictReadyAt(bet.landedAt, VERDICT_RULES.extendedWindow)
  const w14 = measureKpi(db, bet, VERDICT_RULES.extendedWindow, today, current)
  if (w14.measurementChanged) return changed(w14)
  if (now < ready14) return result(w14, 'pending', `Fewer than ${OWNER_KPI_RULES.minTasks} credited tasks on a side after 7 days (before ${w7.before.window.tasks}, after ${w7.after.window.tasks}); windows extend to 14 days, complete at ${new Date(ready14).toISOString()}.`)
  if (!kpiSufficient(w14)) return result(w14, 'inconclusive', `Insufficient data at day 14: before ${w14.before.window.tasks} credited tasks, after ${w14.after.window.tasks} (need ${OWNER_KPI_RULES.minTasks} each).`)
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
