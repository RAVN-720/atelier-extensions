import type Database from 'better-sqlite3'
import type { EfficiencyMetric } from '@atelier-shared/contracts/owners'
import type { EfficiencyReport } from '@atelier-shared/contracts/efficiency'
import type {OwnerMetricsHost} from '@atelier-main/owner-metrics-host'
export function createEfficiencyMetrics(host:OwnerMetricsHost,modules:{'atelier-owner-scoreboard':ReturnType<typeof import('./atelier-owner-scoreboard').createAtelierOwnerScoreboard>;'work-points-v2':ReturnType<typeof import('./work-points-v2').createWorkPointsV2>}){
const {dayEnd}=modules['atelier-owner-scoreboard']
const {buildTokenEfficiencyReport}=host['__efficiency_report']
const {hasEfficiencyAnalytics}=host['__usage_analytics']
const {workPointsChangedAt,workPointsRecoverable,workPointsSettled}=modules['work-points-v2']
const {modelRequestDiscoveryCompleted,modelRequestScopePending,modelRequestScanBacklog,modelRequestAttributionPending}=host['__model_request_ledger']


/** Protected measurement code (OWNER_METRIC_PATHS): owners cannot edit how these are computed. */
const EFFICIENCY_METRICS: EfficiencyMetric[] = ['eff_tokens_per_task', 'eff_points_v2_per_mtok', 'eff_rework_token_share', 'eff_overhead_token_share', 'eff_ledger_coverage']

const RETIRED_EFFICIENCY_METRICS = ['eff_points_per_pct', 'eff_rework_cost_share', 'eff_overhead_share', 'eff_usage_coverage'] as const

/** Points per million tokens moved to work points v2 as a new metric; the v1 metric is retired with its samples kept. */
const POINTS_V1_METRIC: EfficiencyMetric = 'eff_points_per_mtok'

// The retired v1 metric stays computable so its history reads keep their meaning.
const isEfficiencyMetric = (key: string): key is EfficiencyMetric => (EFFICIENCY_METRICS as string[]).includes(key) || key === POINTS_V1_METRIC


/** Daily samples are immutable, except a provisional points sample (POINTS_PROVISIONAL). Wait for this process to discover the session
 * files and finish their first attribution pass before reserving a sample date.
 * A processed historical unknown is a measured coverage gap, not pending work. */
function efficiencyMetricsReady(db: Database.Database): boolean {
  if (!hasEfficiencyAnalytics() || process.env.ATELIER_MODEL_REQUEST_LEDGER === 'off' || !modelRequestDiscoveryCompleted()) return false
  const discovery = db.prepare("SELECT value FROM efficiency_meta WHERE key='ledger_discovery_pending'").get() as { value: string } | undefined
  if (discovery?.value !== '0') return false
  if (modelRequestScopePending(db)) return false
  const backlog = modelRequestScanBacklog(db)
  if (backlog.bytes > 0 || backlog.error) return false
  return !modelRequestAttributionPending(db)
}


const WINDOW_MS = 7 * 86_400_000

/** Points per MTok also waits for the window's deliveries to be judged. */
function efficiencyMetricReady(db: Database.Database, key: EfficiencyMetric, date: string, now: number): boolean {
  if (!efficiencyMetricsReady(db)) return false
  return key !== 'eff_points_v2_per_mtok' || workPointsSettled(db, dayEnd(date) - WINDOW_MS, dayEnd(date), now)
}


/** The note on a points sample whose window may still gain credit (a failed judgment or a delivery not yet found on its default branch). */
const POINTS_PROVISIONAL = '部分交付尚未計入點數，計入後會更新'

const efficiencyMetricNote = (db: Database.Database, key: EfficiencyMetric, date: string, now: number): string | null =>
  key === 'eff_points_v2_per_mtok' && workPointsRecoverable(db, dayEnd(date) - WINDOW_MS, dayEnd(date), now) ? POINTS_PROVISIONAL : null


/** Dates of provisional samples to measure again: credit changed since they were measured, or their window can gain no more. */
function revisableEfficiencyDates(db: Database.Database, metricId: string, key: EfficiencyMetric, now: number): string[] {
  const changedAt = workPointsChangedAt(db)
  return (db.prepare('SELECT date, measured_at AS measuredAt FROM owner_metric_samples WHERE metric_id=? AND error=? ORDER BY date')
    .all(metricId, POINTS_PROVISIONAL) as Array<{ date: string; measuredAt: number }>)
    .filter(sample => sample.measuredAt <= changedAt || !efficiencyMetricNote(db, key, sample.date, now)).map(sample => sample.date)
}


const reports = new Map<string, EfficiencyReport>()

let sampling = 0

/** Keep one report per date across all metrics in one sampling pass, including asynchronous probes. */
async function withEfficiencyMetricCache<T>(run: () => Promise<T>): Promise<T> {
  sampling++
  try { return await run() }
  finally { if (--sampling === 0) reports.clear() }
}


/** The 7 days ending at the end of the owner date. Outside sampling, the cache lives for one tick. */
function computeEfficiencyMetric(_db: Database.Database, key: EfficiencyMetric, date: string): number | null {
  if (!hasEfficiencyAnalytics()) return null
  let report = reports.get(date)
  if (!report) {
    report = buildTokenEfficiencyReport({ days: 7 }, dayEnd(date))
    reports.set(date, report)
    if (!sampling) queueMicrotask(() => { if (!sampling) reports.clear() })
  }
  switch (key) {
    case 'eff_tokens_per_task': return report.totals.headlinePerTask
    case 'eff_points_per_mtok': return report.totals.pointsPerMTok
    case 'eff_points_v2_per_mtok': return report.totals.pointsV2PerMTok
    case 'eff_rework_token_share': return report.totals.tasksDelivered && report.totals.unclassifiedTokenShare === 0 ? report.totals.reworkTokenShare : null
    case 'eff_overhead_token_share': return report.totals.overheadTokenShare
    case 'eff_ledger_coverage': return report.coverage.coverage
  }
}
return {EFFICIENCY_METRICS,RETIRED_EFFICIENCY_METRICS,POINTS_V1_METRIC,isEfficiencyMetric,efficiencyMetricsReady,efficiencyMetricReady,POINTS_PROVISIONAL,efficiencyMetricNote,revisableEfficiencyDates,withEfficiencyMetricCache,computeEfficiencyMetric}
}
