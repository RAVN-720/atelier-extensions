import type { EfficiencyReportHost } from '@atelier-main/efficiency-report-host'
import { calibrate, DAY_MS, deliveryTrend, type Sample, type LiveDelivery } from './calibration'

interface Inputs {
  read: ReturnType<EfficiencyReportHost['reportReads']>
  params: {fallback:string; from:number; to:number}
  cte: string
  taskKind: string
  rework: string
  version: string
  days: number
  eligible: number
}

/** Bound the retrospective and drill-down independently. Fetch no messages,
 * prompts, or assessment prose. The existing fallback ledger is session-deduplicated. */
export function readForecasts({read, params, cte, taskKind, rework, version, days, eligible}:Inputs) {
  const {from,to} = params
  const headline = '(MAX(0,l.input_tokens-l.cached_input_tokens)+l.output_tokens)'
  const query = <T>(sql:string, extra:Record<string,unknown>={}) =>
    read.all<T>(cte + sql,[{...params,...extra}])
  // A task up to 60 days old has a full 30-day comparison window.
  const samples = query<Sample>(`, candidates AS MATERIALIZED (
    SELECT w.task_id AS id, w.points, w.assessed_at AS assessed, w.credited_at AS credited,
      t.created_at AS created, t.project_id AS project, COALESCE(f.forked_from_workflow_id,t.workflow_id) AS workflow,
      CASE WHEN json_valid(w.assessment) THEN w.assessment END AS score
    FROM work_units w JOIN tasks t ON t.id=w.task_id LEFT JOIN workflows f ON f.id=t.workflow_id
    WHERE w.points BETWEEN 1 AND 9 AND w.assessed_at <= @to AND
      ((w.status='credited' AND w.credited_at BETWEEN @history AND @to)
        OR (w.status='open' AND t.status='in_progress' AND w.credited_at IS NULL AND t.created_at>=@oldest))
  ), costs AS (
    SELECT l.task_id, SUM(${headline}) AS actual, MAX(l.at) AS lastAt
    FROM ledger l
    WHERE l.task_id IN (SELECT id FROM candidates) AND ${taskKind} AND l.at<=COALESCE((SELECT w.credited_at FROM work_units w WHERE w.task_id=l.task_id),@to)
    GROUP BY l.task_id
  ) SELECT id,points,assessed,credited,created,project,workflow,actual,lastAt,
    json_extract(score,'$.dimensions.effort') AS effort, json_extract(score,'$.dimensions.scope') AS scope,
    json_extract(score,'$.dimensions.uncertainty') AS uncertainty, json_extract(score,'$.dimensions.verification') AS verification
    FROM candidates JOIN costs ON costs.task_id=candidates.id`, {history:to-90*DAY_MS, oldest:to-60*DAY_MS})
  const result = calibrate(samples,from,to,eligible)
  const selected = new Map([...result.rows,...result.active].map(r => [r.taskId,r]))
  if (selected.size) {
    // Use the same mutually exclusive categories as the report. Roll visits
    // and child requests into a single step before selecting the largest one.
    const detail = query<{id:string; title:string; step:string|null; cost:number; rework:number; retry:number; unknown:number}>(`,
      detail AS MATERIALIZED (
        SELECT l.task_id AS id, COALESCE(l.node_id,r.node_id) AS node, ${headline} AS cost,
          ${rework} AS redo,l.attempt
        FROM ledger l LEFT JOIN task_stage_records r ON r.id=l.stage_record_id
        WHERE l.task_id IN (SELECT value FROM json_each(@ids)) AND ${taskKind}
          AND l.at<=COALESCE((SELECT w.credited_at FROM work_units w WHERE w.task_id=l.task_id),@to)
      )
      SELECT d.id,substr(t.title,1,240) AS title,n.name AS step,SUM(d.cost) AS cost,
        SUM(CASE WHEN d.redo=1 THEN d.cost ELSE 0 END) AS rework,
        SUM(CASE WHEN d.redo=0 AND d.attempt>1 THEN d.cost ELSE 0 END) AS retry,
        SUM(CASE WHEN d.redo IS NULL THEN d.cost ELSE 0 END) AS unknown
      FROM detail d JOIN tasks t ON t.id=d.id LEFT JOIN workflow_nodes n ON n.id=d.node
      GROUP BY d.id,d.node ORDER BY d.id,d.node`, {ids:JSON.stringify([...selected.keys()])})
    for (const part of detail) {
      const row = selected.get(part.id)!
      row.title = part.title
      row.rework += part.rework
      row.retry += part.retry
      row.unclassified += part.unknown
      if (part.step && part.cost > row.stepTokens) {
        row.step = part.step
        row.stepTokens = part.cost
      }
    }
  }
  const live = query<LiveDelivery>(`, live AS (
    SELECT task_id,live_at AS at,CASE WHEN state='credited' THEN COALESCE(credited_points,0) ELSE 0 END AS points
    FROM work_points_v2 WHERE version=@version AND state IN ('credited','covered') AND live_at BETWEEN @start AND @to
  ), costs AS (
    SELECT l.task_id, SUM(${headline}) AS tokens FROM ledger l
    WHERE l.task_id IN (SELECT task_id FROM live) AND ${taskKind} AND l.at<=@to GROUP BY l.task_id
  ) SELECT live.at,live.points,COALESCE(costs.tokens,0) AS tokens
    FROM live LEFT JOIN costs ON costs.task_id=live.task_id`, {version,start:from-6*DAY_MS})
  result.trend = deliveryTrend(live,days,to)
  return result
}
