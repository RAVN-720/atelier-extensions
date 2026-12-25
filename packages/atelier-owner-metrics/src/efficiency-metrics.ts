import type Database from 'better-sqlite3'
import type { EfficiencyMetric } from '@atelier-shared/contracts/owners'
import { measuredRework, intakePolicy } from './owner-kpi'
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


const samples = new Map<string, Record<EfficiencyMetric, number | null>>()

let sampling = 0

/** Keep one numeric snapshot per date across all metrics in one sampling pass, including asynchronous probes. */
async function withEfficiencyMetricCache<T>(run: () => Promise<T>): Promise<T> {
  sampling++
  try { return await run() }
  finally { if (--sampling === 0) samples.clear() }
}


/** The 7 days ending at the end of the owner date. Outside sampling, the cache lives for one tick. */
function computeEfficiencyMetric(_db: Database.Database, key: EfficiencyMetric, date: string): number | null {
  if (!hasEfficiencyAnalytics()) return null
  let values = samples.get(date)
  if (!values) {
    // Do not pin the full report and its task detail across async probes.
    const { totals, coverage } = buildTokenEfficiencyReport({ days: 7 }, dayEnd(date))
    values = {
      eff_tokens_per_task: totals.headlinePerTask,
      eff_points_per_mtok: totals.pointsPerMTok,
      eff_points_v2_per_mtok: totals.pointsV2PerMTok,
      eff_rework_token_share: measuredRework(totals.tasksDelivered, totals.unclassifiedTokenShare, totals.reworkTokenShare),
      eff_overhead_token_share: totals.overheadTokenShare,
      eff_ledger_coverage: coverage.coverage
    }
    samples.set(date, values)
    if (!sampling) queueMicrotask(() => { if (!sampling) samples.clear() })
  }
  return values[key]
}
return {EFFICIENCY_METRICS,RETIRED_EFFICIENCY_METRICS,POINTS_V1_METRIC,isEfficiencyMetric,efficiencyMetricsReady,efficiencyMetricReady,POINTS_PROVISIONAL,efficiencyMetricNote,revisableEfficiencyDates,withEfficiencyMetricCache,computeEfficiencyMetric}
}

export function createWorkLedger(host: OwnerMetricsHost) {
  const { getDb } = host["__db"]
  const { helperCallDir } = host["__helper_call"]
  const { smallDecision } = host["__model_resolver"]
  const { runSmallTask } = host["__helper_route"]
  const { REWORK_VISIT_SQL } = host["__work_rework"]
  const { lastJsonValue } = host["___shared_model_json"]

  /**
   * The work ledger: one row per task, scored once from its title and notes,
   * credited when the task is delivered and discounted by rework. It is a
   * reconciler over `tasks` run on the owners sweep, not a hook at the places
   * that write a task's status.
   */

  interface WorkAssessment { dimensions: { effort: number; uncertainty: number; scope: number; verification: number }; reason: string; model: string }

  const WORK_LEDGER_PROMPT = 'Assess the work a task needs on four dimensions, each an integer 0–2: effort = amount of work; uncertainty = unknowns/research; scope = affected systems/people; verification = cost of proving it works. Judge the task as written, not how it went. Return exactly one JSON object: {"dimensions":{"effort":0,"uncertainty":0,"scope":0,"verification":0},"reason":"one short sentence"}.'

  const DIMENSIONS = ['effort', 'uncertainty', 'scope', 'verification'] as const

  const MAX_ATTEMPTS = 5

  const BATCH = 2

  const TEXT_LIMIT = 2000

  const ASSESS_TIMEOUT_MS = 180_000

  const clamp = (x: number) => intakePolicy().dimension(x)
  const creditOf = (points: number, rework: number, reopens: number) => intakePolicy().intake_credit(points, rework, reopens)

  const pointsOf = ({ dimensions: d }: WorkAssessment) => intakePolicy().intake_points(d.effort, d.uncertainty, d.scope, d.verification)

  function parseWorkAssessment(text: string, model = smallDecision('intake').model!): WorkAssessment | null {
    const value = lastJsonValue(text, '{')
    const raw = value && typeof value === 'object' ? (value as Record<string, unknown>).dimensions : null
    if (!raw || typeof raw !== 'object') return null
    const dims = raw as Record<string, unknown>
    if (!DIMENSIONS.every(key => typeof dims[key] === 'number' && Number.isFinite(dims[key]))) return null
    const reason = (value as Record<string, unknown>).reason
    return {
      dimensions: { effort: clamp(dims.effort as number), uncertainty: clamp(dims.uncertainty as number), scope: clamp(dims.scope as number), verification: clamp(dims.verification as number) },
      reason: typeof reason === 'string' ? reason.trim().slice(0, 500) : '',
      model
    }
  }

  /** Rework rounds of a task: its visits that are rework (`REWORK_VISIT_SQL`). */
  function reworkRoundsOf(taskId: string): number {
    const row = getDb().$client.prepare(`SELECT COUNT(*) AS n FROM task_node_visits v WHERE v.task_id = ? AND ${REWORK_VISIT_SQL}`).get(taskId) as { n: number }
    return row.n
  }

  type Assess = (taskText: string) => Promise<WorkAssessment>

  /** The task's project, whose account rule picks the helper account (core's legacy-account-scope taskProjectId). */
  function taskProjectId(taskId: string): string | null {
    const task = getDb().$client.prepare('SELECT project_id AS projectId FROM tasks WHERE id = ?').get(taskId) as { projectId: string | null } | undefined
    return task?.projectId ?? null
  }

  async function assessWithCodex(taskId: string, taskText: string): Promise<WorkAssessment> {
    const result = await runSmallTask('intake', {
      usage: { purpose: 'work-ledger', sourceId: taskId },
      projectId: taskProjectId(taskId),
      prompt: `${WORK_LEDGER_PROMPT}\n\nTask:\n${taskText}`,
      cwd: helperCallDir(),
      textOnly: true,
      includeMcp: false,
      readOnly: true,
      // A hung call would hold the single-flight slot and stop all scoring.
      timeoutMs: ASSESS_TIMEOUT_MS
    })
    const parsed = parseWorkAssessment(result.reply, result.model)
    if (!parsed) throw new Error('work ledger: assessment reply was not valid JSON')
    return parsed
  }

  function ensureUnits(now: number): void {
    const db = getDb().$client
    const meta = db.prepare("SELECT value FROM efficiency_meta WHERE key='installed_at'").get() as { value: string } | undefined
    const installedAt = meta ? Number(meta.value) : now
    db.prepare(`INSERT OR IGNORE INTO work_units (task_id, origin, status, created_at, updated_at)
      SELECT id, CASE WHEN created_at < ? THEN 'backfill' ELSE 'live' END, 'open', ?, ? FROM tasks`).run(installedAt, now, now)
  }

  enum Action { Keep, Cancel, Restore, Reopen, Credit, Recredit }
  interface Joined {
    taskId: string; points: number | null; reopens: number; completedAt: number | null
    current: string; previous: string; changed: number
  }

  function applyCredits(now: number): void {
    const db = getDb().$client
    // Finish each read before writing to its table. A task's key never changes,
    // and the transaction keeps successive pages on a single snapshot.
    const page = (after: boolean) => db.prepare(`SELECT w.task_id AS taskId, w.points, w.reopens,
      t.completed_at AS completedAt, t.status AS current, w.status AS previous,
      t.completed_at IS NOT w.completed_at_seen AS changed
      FROM work_units w JOIN tasks t ON t.id=w.task_id
      WHERE ${after ? 'w.task_id > ? AND' : ''} (
        (t.status='canceled')<>(w.status='canceled') OR
        (w.status='credited' AND w.points IS NOT NULL AND (t.status<>'done' OR t.completed_at IS NOT w.completed_at_seen)) OR
        (w.status='open' AND w.points IS NOT NULL AND t.status='done'))
      ORDER BY w.task_id LIMIT 256`)
    const cancel = db.prepare("UPDATE work_units SET status='canceled', credited_points=0, credited_at=?, updated_at=? WHERE task_id=?")
    const open = db.prepare("UPDATE work_units SET status='open', credited_points=NULL, credited_at=NULL, reopens=?, updated_at=? WHERE task_id=?")
    const credit = db.prepare(`UPDATE work_units SET status='credited', credited_points=?, credited_at=?, completed_at_seen=?,
      rework_rounds=?, reopens=?, updated_at=? WHERE task_id=?`)
    db.transaction(() => {
      let rows = page(false).all() as Joined[]
      if (!rows.length) return
      const next = page(true)
      while (rows.length) {
        for (const row of rows) {
          const { taskId, current, previous, points, completedAt } = row
          const action = intakePolicy().ledger_action(current === 'canceled', current === 'done', previous === 'canceled',
            previous === 'credited', points !== null, !!row.changed)
          const reopens = row.reopens + Number(action === Action.Reopen || action === Action.Recredit)
          if (action === Action.Cancel) cancel.run(completedAt ?? now, now, taskId)
          else if (action === Action.Restore || action === Action.Reopen) open.run(reopens, now, taskId)
          else if (action === Action.Credit || action === Action.Recredit) {
            const rework = reworkRoundsOf(taskId)
            credit.run(creditOf(points!, rework, reopens), completedAt ?? now, completedAt, rework, reopens, now, taskId)
          }
        }
        if (rows.length < 256) break
        rows = next.all(rows[rows.length - 1].taskId) as Joined[]
      }
    })()
  }

  let assessing: Promise<void> | null = null

  async function assessBatch(now: number, assess: Assess | undefined): Promise<void> {
    const db = getDb().$client
    const rows = db.prepare(`SELECT w.task_id AS taskId, w.assess_attempts AS attempts, t.title,
      CASE WHEN instr(t.notes,char(0))>0 THEN t.notes ELSE substr(t.notes,1,${TEXT_LIMIT}) END AS notes
      FROM work_units w JOIN tasks t ON t.id = w.task_id
      WHERE w.points IS NULL AND w.status <> 'canceled' AND w.assess_attempts < ? AND (w.next_assess_at IS NULL OR w.next_assess_at <= ?)
      ORDER BY t.created_at DESC LIMIT ?`).all(MAX_ATTEMPTS, now, BATCH) as Array<{ taskId: string; attempts: number; title: string; notes: string | null }>
    for (const row of rows) {
      const text = `${row.title}\n\n${(row.notes ?? '').slice(0, TEXT_LIMIT)}`
      try {
        const a = await (assess ? assess(text) : assessWithCodex(row.taskId, text))
        if (!host.isCurrent()) return
        // The score is frozen on first success.
        db.prepare('UPDATE work_units SET points=?, assessment=?, assessed_at=?, updated_at=? WHERE task_id=? AND points IS NULL')
          .run(pointsOf(a), JSON.stringify({...a,policyIdentity:host.policyIdentity}), now, now, row.taskId)
      } catch (error) {
        if (!host.isCurrent()) return
        const attempts = row.attempts + 1
        db.prepare('UPDATE work_units SET assess_attempts=?, next_assess_at=?, updated_at=? WHERE task_id=?')
          .run(attempts, intakePolicy().next_attempt(now, attempts), now, row.taskId)
        console.error(`[work-ledger] assessing ${row.taskId} failed:`, error instanceof Error ? error.message : error)
      }
    }
    // A task delivered before it was scored is credited as soon as it is.
    if (rows.length) applyCredits(now)
  }

  /**
   * One ledger pass: add rows for new tasks, settle credits, and start scoring
   * up to two unscored tasks in the background (single-flight). Resolves
   * without waiting for the scoring.
   */
  async function reconcileWorkLedger(now: number, deps: { assess?: Assess } = {}): Promise<void> {
    ensureUnits(now)
    applyCredits(now)
    if (assessing) return
    const release = host.tryBegin(getDb().$client, 'work-ledger')
    if (!release) return
    assessing = assessBatch(now, deps.assess)
      .catch(error => console.error('[work-ledger] assessment failed:', error))
      .finally(() => { assessing = null; release() })
  }
  return { WORK_LEDGER_PROMPT, pointsOf, creditOf, parseWorkAssessment, reworkRoundsOf, reconcileWorkLedger }
}
