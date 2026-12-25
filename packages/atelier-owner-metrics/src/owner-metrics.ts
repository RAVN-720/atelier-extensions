import { intakePolicy, measuredRework, ledgerPages, ledgerPlan } from './owner-kpi'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type Database from 'better-sqlite3'
import type { EfficiencyMetric, OwnerBuiltinMetric, OwnerMetric, OwnerScope, UserBuiltinMetric } from '@atelier-shared/contracts/owners'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'

export function createOwnerMetrics(host: OwnerMetricsHost, modules: { 'efficiency-metrics':ReturnType<typeof createEfficiencyMetrics>, 'atelier-owner-scoreboard': ReturnType<typeof import('./owner-kpi').createAtelierOwnerScoreboard>, 'user-engagement': ReturnType<typeof import('./user-engagement').createUserServices>['user-engagement'], 'user-mood': ReturnType<typeof import('./user-engagement').createUserServices>['user-mood'] }) {
const { dayEnd, dayStart, shiftDate } = modules["atelier-owner-scoreboard"]
const { computeEfficiencyMetric, efficiencyMetricNote, efficiencyMetricReady, isEfficiencyMetric, revisableEfficiencyDates, withEfficiencyMetricCache } = modules["efficiency-metrics"]
const { computeUserMetric } = modules["user-engagement"]
const { classifyUserMoods, userMoodDone, migrateMoodState } = modules["user-mood"]
const { readOwnerState, writeOwnerState } = host["__atelier_owner_store"]
const { assertJudgeAvailable } = host["__jev_router"]
const { agentDir } = host["__paths"]
const { computePromptMetric, isPromptMetric, PROMPT_METRIC_LABELS } = host["__prompt_score_store"]


/** Protected measurement code (see OWNER_METRIC_PATHS in measurement-commit.ts): owners
 * can neither edit how a builtin is computed nor run a probe the user has not approved. */

const BUILTIN_METRICS: Record<OwnerBuiltinMetric, { label: string; direction: 'down' | 'up' }> = {
  user_asks: { label: '需要你介入', direction: 'down' },
  comebacks: { label: '回頭次數', direction: 'down' },
  tasks_done: { label: '完成數', direction: 'up' },
  stage_failure_rate: { label: '失敗率', direction: 'down' },
  stage_retry_rate: { label: '重試率', direction: 'down' },
  hours_to_done: { label: '完成所需小時', direction: 'down' },
  user_score: { label: '綜合分數', direction: 'up' },
  user_sessions: { label: '使用頻次', direction: 'up' },
  user_actions: { label: '投入', direction: 'up' },
  user_response_hours: { label: '處理速度（小時）', direction: 'down' },
  user_mood: { label: '心情', direction: 'up' },
  eff_tokens_per_task: { label: '每件交付 token', direction: 'down' },
  eff_points_per_mtok: { label: '每百萬 token 完成點數（v1）', direction: 'up' },
  eff_points_v2_per_mtok: { label: '每百萬 token 完成點數（v2）', direction: 'up' },
  eff_rework_token_share: { label: '重做 token 佔比', direction: 'down' },
  eff_overhead_token_share: { label: '固定開銷 token 佔比', direction: 'down' },
  eff_ledger_coverage: { label: '用量帳本覆蓋率', direction: 'up' },
  ...PROMPT_METRIC_LABELS
}

const DEFAULT_BUILTIN_METRICS: OwnerBuiltinMetric[] = ['user_asks', 'comebacks', 'tasks_done']


const USER_BUILTIN_METRICS: UserBuiltinMetric[] = ['user_score', 'user_sessions', 'user_actions', 'user_response_hours', 'user_mood']

const defaultMetricsFor = (scope: OwnerScope): OwnerBuiltinMetric[] => scope === 'user' ? [...USER_BUILTIN_METRICS] : [...DEFAULT_BUILTIN_METRICS]

const isUserBuiltin = (key: string): key is UserBuiltinMetric => (USER_BUILTIN_METRICS as string[]).includes(key)


const PROBE_TIMEOUT_MS = 120_000

const PROBE_MAX_BUFFER = 64 * 1024

const ERROR_CHARS = 300

const HOUR_MS = 3_600_000

const OWNER_TASKS = '(SELECT task_id FROM owner_loop_tasks WHERE owner_id=?)'


const isBuiltinMetric = (key: string): key is OwnerBuiltinMetric => Object.prototype.hasOwnProperty.call(BUILTIN_METRICS, key)


const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null


/** Value of a builtin for one owner day over the owner's linked tasks (owner_loop_tasks).
 * Counting rules follow the Atelier scoreboard; rates are null on a zero denominator. */
function computeBuiltinMetric(db: Database.Database, ownerId: string, key: OwnerBuiltinMetric, date: string): number | null {
  if (isUserBuiltin(key)) return computeUserMetric(db, key, date)
  if (isEfficiencyMetric(key)) return computeEfficiencyMetric(db, key, date)
  if (isPromptMetric(key)) return computePromptMetric(db, key, date)
  const start = dayStart(date), end = dayEnd(date)
  switch (key) {
    case 'user_asks':
      return (db.prepare(`SELECT count(*) AS n FROM agent_interactions a LEFT JOIN conversations c ON c.id=a.conversation_id
        WHERE a.created_at>=? AND a.created_at<? AND a.scope_kind IN ('workflow-stage','chat-turn') AND COALESCE(a.task_id, c.task_id) IN ${OWNER_TASKS}`)
        .get(start, end, ownerId) as { n: number }).n
    case 'tasks_done':
      return (db.prepare(`SELECT count(*) AS n FROM tasks WHERE status='done' AND completed_at>=? AND completed_at<? AND id IN ${OWNER_TASKS}`)
        .get(start, end, ownerId) as { n: number }).n
    case 'comebacks':
      // Extra distinct visits per task and stage node, for tasks finished that day.
      return (db.prepare(`SELECT COALESCE(SUM(extra), 0) AS n FROM (
          SELECT MAX(COUNT(DISTINCT visit_id) - 1, 0) AS extra FROM task_stage_records
          WHERE task_id IN (SELECT id FROM tasks WHERE status='done' AND completed_at>=? AND completed_at<? AND id IN ${OWNER_TASKS})
            AND visit_id IS NOT NULL AND completed_at IS NOT NULL
          GROUP BY task_id, node_id)`).get(start, end, ownerId) as { n: number }).n
    case 'stage_failure_rate':
    case 'stage_retry_rate': {
      const row = db.prepare(`SELECT count(*) AS total,
          COALESCE(SUM(CASE WHEN status='failed' AND error_code IS NOT 'awaiting_user' AND error_code IS NOT 'account_removed' THEN 1 ELSE 0 END), 0) AS failed,
          COALESCE(SUM(CASE WHEN attempt>1 THEN 1 ELSE 0 END), 0) AS retried
        FROM task_stage_records WHERE completed_at>=? AND completed_at<? AND status IN ('done','failed') AND decided_by IS NOT 'human'
          AND task_id IN ${OWNER_TASKS}`).get(start, end, ownerId) as { total: number; failed: number; retried: number }
      return ratio(key === 'stage_failure_rate' ? row.failed : row.retried, row.total)
    }
    case 'hours_to_done': {
      const row = db.prepare(`SELECT count(*) AS n, AVG(completed_at - created_at) AS avgMs FROM tasks
        WHERE status='done' AND completed_at>=? AND completed_at<? AND id IN ${OWNER_TASKS}`).get(start, end, ownerId) as { n: number; avgMs: number | null }
      return row.n && row.avgMs !== null ? Math.round(row.avgMs / HOUR_MS * 100) / 100 : null
    }
  }
}


const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex')


const run = promisify(execFile)


function probeErrorText(stderr: unknown, message: string | undefined, raw: unknown): string {
  const lines = (typeof stderr === 'string' ? stderr.split('\n') : [])
    .filter(line => line.trim() && !/^\s*Node\.js v\S+\s*$/.test(line) && !/^\s*\(Use [`']?node --trace-uncaught/.test(line))
  const frame = lines.findIndex(line => /^\s+at /.test(line))
  const cause: string[] = []
  if (frame >= 0) {
    for (let index = frame - 1; index >= 0; index--) {
      const line = lines[index].trim()
      if (/^\^+$/.test(line) || /^throw\b/.test(line)) break
      cause.unshift(line)
    }
  }
  return (cause.join(' ') || lines.map(line => line.trim()).filter(Boolean).pop() || message || String(raw)).slice(0, ERROR_CHARS)
}


/** Runs a probe whose script still matches its pinned hash: cwd is the probe's own directory, 120 s timeout, capped output.
 * The last non-empty stdout line must be a finite number. */
async function runProbe(metric: { id: string; script: string; scriptSha256: string }, opts: { timeoutMs?: number; canLaunch?: () => boolean } = {}): Promise<{ value: number | null; error?: string; skipped?: true }> {
  if (sha256Hex(metric.script) !== metric.scriptSha256) return { value: null, error: '腳本內容與核准版本不符' }
  const dir = join(agentDir(), 'owner-probes', metric.id), file = join(dir, 'probe.mjs')
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(file, metric.script, 'utf8')
    // Placement may have changed during asynchronous file preparation.
    if (opts.canLaunch && !opts.canLaunch()) return { value: null, skipped: true }
    const { stdout } = await run(process.execPath, [file], {
      cwd: dir, timeout: opts.timeoutMs ?? PROBE_TIMEOUT_MS, maxBuffer: PROBE_MAX_BUFFER, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    const last = stdout.split('\n').map(line => line.trim()).filter(Boolean).pop() ?? ''
    const value = last === '' ? NaN : Number(last)
    if (!Number.isFinite(value)) return { value: null, error: `輸出不是數字：${last.slice(0, 80) || '（空）'}` }
    return { value }
  } catch (raw) {
    const error = raw as { killed?: boolean; signal?: string; stderr?: string; message?: string; code?: unknown }
    if (error.killed || error.signal === 'SIGTERM') return { value: null, error: '探針執行逾時' }
    return { value: null, error: probeErrorText(error.stderr, error.message, raw) }
  }
}


interface MetricRow { runOn: 'coordinator' | 'home'; id: string; ownerId: string; ownerScope: OwnerScope; ownerCreatedAt: number; kind: string; key: string; script: string | null; scriptSha256: string | null }

const SAMPLE_ERROR_CHARS = 300


/** Writes today's missing probe samples and yesterday's missing builtin samples, so a builtin
 * value is always for a complete owner day. Idempotent per (metric, date). */
async function sampleOwnerMetricsPass(db: Database.Database, date: string, now = Date.now()): Promise<void> {
  if(!host.isCurrent())return
  const yesterday = shiftDate(date, -1)
  const activeUser = !!db.prepare("SELECT 1 FROM owners WHERE scope='user' AND status='active'").get()
  // Force only the first sampling pass of the day; every later sweep respects normal pacing/backoff.
  if (activeUser) {
    migrateMoodState(db)
    const forceKey = `user-mood:sample-pass:${date}`
    const force = !readOwnerState<boolean>(db, forceKey)
    if (force) writeOwnerState(db, forceKey, true)
    try { await classifyUserMoods(db, now, undefined, { force }) } catch { /* Other metrics must still run. */ }
  }
  if (!host.isCurrent()) return
  const noonReached = now >= dayStart(date) + 12 * HOUR_MS

  const placed = !!db.prepare("SELECT 1 FROM pragma_table_info('owner_metrics') WHERE name='run_on'").get()
  const homeResults = placed && db.prepare("SELECT 1 FROM pragma_table_info('owner_probe_results') WHERE name='final'").get()
    ? db.prepare('SELECT value, error, measured_at FROM owner_probe_results WHERE metric_id=? AND date=? AND final=1') : null
  const rows = db.prepare(`SELECT ${placed ? 'm.run_on' : "'coordinator'"} AS runOn, m.id, m.owner_id AS ownerId, o.scope AS ownerScope, o.created_at AS ownerCreatedAt, m.kind, m.key, m.script, m.script_sha256 AS scriptSha256 FROM owner_metrics m
    JOIN owners o ON o.id=m.owner_id WHERE m.status='active' AND o.status='active' AND o.kind='loop' ORDER BY m.created_at, m.id`).all() as MetricRow[]
  const moodDone = !rows.some(metric => isUserBuiltin(metric.key)) || userMoodDone(db, yesterday)
  const has = db.prepare('SELECT 1 FROM owner_metric_samples WHERE metric_id=? AND date=?')
  const insert = db.prepare('INSERT OR IGNORE INTO owner_metric_samples (metric_id, date, value, error, measured_at) VALUES (?, ?, ?, ?, ?)')
  const put = {run:db.transaction((metricId:string,date:string,value:number|null,error:string|null,at:number)=>{const result=insert.run(metricId,date,value,error,at);if(result.changes)host.recordSampleIdentity(db,metricId,date);return result})}
  // A sweep may spend minutes awaiting other probes. Match the original route again
  // before launch and in the same transaction as the sample and identity stamp.
  const activeProbe = db.prepare(`SELECT 1 FROM owner_metrics m JOIN owners o ON o.id=m.owner_id
    WHERE m.id=? AND m.kind='probe' AND m.status='active' AND o.kind='loop' AND o.status='active'
      AND ${placed ? 'm.run_on' : "'coordinator'"}=?`)
  const currentProbe = (metric: MetricRow) => host.isCurrent() && !!activeProbe.get(metric.id, metric.runOn)
  const putProbe = db.transaction((metric: MetricRow, value: number | null, error: string | null) => {
    if (currentProbe(metric)) put.run(metric.id, date, value, error, now)
  })
  const update = db.prepare('UPDATE owner_metric_samples SET value=?, error=?, measured_at=? WHERE metric_id=? AND date=?')
  const revise = {run:db.transaction((value:number|null,error:string|null,at:number,metricId:string,date:string)=>{const result=update.run(value,error,at,metricId,date);if(result.changes)host.recordSampleIdentity(db,metricId,date);return result})}
  // One metric that throws stores an error sample for its date; the others are still measured.
  const sampleError = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, SAMPLE_ERROR_CHARS) || '測量失敗'
  await withEfficiencyMetricCache(async () => {
  for (const metric of rows) {
    if (metric.kind === 'builtin' && isBuiltinMetric(metric.key)) {
      // A provisional points sample is measured again once credit changed, until its window can gain no more.
      if (isEfficiencyMetric(metric.key)) for (const day of revisableEfficiencyDates(db, metric.id, metric.key, now)) {
        if (!efficiencyMetricReady(db, metric.key, day, now)) continue
        try { revise.run(computeBuiltinMetric(db, metric.ownerId, metric.key, day), efficiencyMetricNote(db, metric.key, day, now), now, metric.id, day) }
        catch (error) { console.error(`[owners] revising ${metric.key} ${day} failed:`, error instanceof Error ? error.message : error) }
      }
      if (has.get(metric.id, yesterday)) continue
      // Do not freeze fallback-only values (including null coverage) while the scanner is
      // discovering, recovering or still attributing request rows, or points still being judged.
      if (isEfficiencyMetric(metric.key) && !efficiencyMetricReady(db, metric.key, yesterday, now)) continue
      // No pre-launch backfill: a personal owner's first complete sample is the next morning.
      if (isUserBuiltin(metric.key) && metric.ownerScope === 'user' && metric.ownerCreatedAt >= dayStart(date)) continue
      if (isUserBuiltin(metric.key) && !moodDone && !noonReached) continue
      try {
        const value = computeBuiltinMetric(db, metric.ownerId, metric.key, yesterday)
        let error: string | null = isEfficiencyMetric(metric.key) ? efficiencyMetricNote(db, metric.key, yesterday, now) : null
        if (isUserBuiltin(metric.key) && !moodDone && (metric.key === 'user_mood' || metric.key === 'user_score')) error = '部分訊息未完成心情判斷'
        if (metric.key === 'user_mood' && value === null) {
          try { assertJudgeAvailable() } catch { error = '心情判斷尚未設定' }
        }
        put.run(metric.id, yesterday, value, error, now)
      }
      catch (error) { put.run(metric.id, yesterday, null, sampleError(error), now) }
    } else if (metric.kind === 'probe' && metric.script && metric.scriptSha256) {
      if (has.get(metric.id, date) || !currentProbe(metric)) continue
      try {
        if (metric.runOn === 'home') {
          const result = homeResults?.get(metric.id, date) as { value: number | null; error: string | null; measured_at: number } | undefined
          if (result) putProbe(metric, result.value, result.error)
          continue
        }
        const result = await runProbe({ id: metric.id, script: metric.script, scriptSha256: metric.scriptSha256 },
          { canLaunch: () => currentProbe(metric) })
        if (!host.isCurrent()) return
        if (!result.skipped) putProbe(metric, result.value, result.error ?? null)
      } catch (error) { if (!host.isCurrent()) return; putProbe(metric, null, sampleError(error)) }
    }
  }
  })
}


async function sampleOwnerMetrics(db:Database.Database,date:string,now=Date.now()):Promise<void>{const release=host.tryBegin(db,'samples');if(!release)return;try{await sampleOwnerMetricsPass(db,date,now)}finally{release()}}

function insertBuiltinMetric(db: Database.Database, ownerId: string, key: OwnerBuiltinMetric, target: number | null, now = Date.now()): string {
  const id = crypto.randomUUID(), { label, direction } = BUILTIN_METRICS[key]
  db.prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, target, status, created_at) VALUES (?, ?, 'builtin', ?, ?, ?, ?, 'active', ?)")
    .run(id, ownerId, key, label, direction, target, now)
  return id
}


/** Current metrics by default; history reads may include retired metrics and their retained samples. */
function listOwnerMetrics(db: Database.Database, ownerId: string, days = 30, includeRetired = false): OwnerMetric[] {
  const rows = db.prepare("SELECT id, owner_id AS ownerId, kind, key, label, direction, target, status, script, script_sha256 AS scriptSha256, approved_at AS approvedAt FROM owner_metrics WHERE owner_id=? AND (status IN ('active','proposed') OR ?) ORDER BY created_at, rowid")
    .all(ownerId, Number(includeRetired)) as Array<Omit<OwnerMetric, 'samples' | 'script' | 'scriptSha256' | 'approvedAt'> & { script: string | null; scriptSha256: string | null; approvedAt: number | null }>
  return rows.map(({ script, scriptSha256, approvedAt, ...metric }) => ({
    ...metric,
    ...(script !== null ? { script } : {}), ...(scriptSha256 !== null ? { scriptSha256 } : {}), ...(approvedAt !== null ? { approvedAt } : {}),
    samples: (db.prepare('SELECT date, value, error FROM owner_metric_samples WHERE metric_id=? ORDER BY date DESC LIMIT ?').all(metric.id, days) as Array<{ date: string; value: number | null; error: string | null }>)
      .reverse().map(sample => ({ date: sample.date, value: sample.value, ...(sample.error ? { error: sample.error } : {}) }))
  }))
}
return { BUILTIN_METRICS, DEFAULT_BUILTIN_METRICS, USER_BUILTIN_METRICS, defaultMetricsFor, isBuiltinMetric, computeBuiltinMetric, sha256Hex, runProbe, sampleOwnerMetrics, insertBuiltinMetric, listOwnerMetrics }
}

export function createEfficiencyMetrics(host:OwnerMetricsHost,modules:{'atelier-owner-scoreboard':ReturnType<typeof import('./owner-kpi').createAtelierOwnerScoreboard>;'work-points-v2':ReturnType<typeof import('./work-points-v2').createWorkPointsV2>}){
const {dayEnd}=modules['atelier-owner-scoreboard']
const {buildTokenEfficiencyReport}=host['__efficiency_report']
const {hasEfficiencyAnalytics}=host['__usage_analytics']
const {workPointsChangedAt,workPointsRecoverable,workPointsSettled}=modules['work-points-v2']
const {modelRequestDiscoveryCompleted,modelRequestScopePending,modelRequestScanBacklog,modelRequestAttributionPending}=host['__model_request_ledger']

const plan = ledgerPlan()
const { POINTS_V1_METRIC, POINTS_PROVISIONAL, WINDOW_MS } = plan
const EFFICIENCY_METRICS = [...plan.EFFICIENCY_METRICS]
const RETIRED_EFFICIENCY_METRICS = [...plan.RETIRED_EFFICIENCY_METRICS]

// The retired v1 metric stays computable so its history reads keep their meaning.
const isEfficiencyMetric = (key: string): key is EfficiencyMetric => (EFFICIENCY_METRICS as string[]).includes(key) || key === POINTS_V1_METRIC

/** Daily samples are immutable, except a provisional points sample (POINTS_PROVISIONAL). Wait for this process to discover the session
 * files and finish their first attribution pass before reserving a sample date.
 * A processed historical unknown is a measured coverage gap, not pending work. */
function efficiencyMetricsReady(db: Database.Database): boolean {
  if (!hasEfficiencyAnalytics() || process.env.ATELIER_MODEL_REQUEST_LEDGER === 'off' || !modelRequestDiscoveryCompleted()) return false
  const discovery = db.prepare(plan.sql.pending).get() as { value: string } | undefined
  if (discovery?.value !== '0') return false
  if (modelRequestScopePending(db)) return false
  const backlog = modelRequestScanBacklog(db)
  if (backlog.bytes > 0 || backlog.error) return false
  return !modelRequestAttributionPending(db)
}

/** Points per MTok also waits for the window's deliveries to be judged. */
function efficiencyMetricReady(db: Database.Database, key: EfficiencyMetric, date: string, now: number): boolean {
  if (!efficiencyMetricsReady(db)) return false
  if (key !== 'eff_points_v2_per_mtok') return true
  const end = dayEnd(date)
  return workPointsSettled(db, end - WINDOW_MS, end, now)
}

/** The note on a points sample whose window may still gain credit (a failed judgment or a delivery not yet found on its default branch). */
function efficiencyMetricNote(db: Database.Database, key: EfficiencyMetric, date: string, now: number): string | null {
  if (key !== 'eff_points_v2_per_mtok') return null
  const end = dayEnd(date)
  return workPointsRecoverable(db, end - WINDOW_MS, end, now) ? POINTS_PROVISIONAL : null
}

/** Limit each read to a page of the unique metric/date key. Close the
 * read before consulting recovery state, including on older DB facades. */
function revisableEfficiencyDates(db: Database.Database, metricId: string, key: EfficiencyMetric, now: number): string[] {
  const changedAt = workPointsChangedAt(db), dates: string[] = []
  type Sample = { date: string; measuredAt: number }
  for (const rows of ledgerPages<Sample>(db, plan.sql.samples, plan.sql.later, 'date', metricId, POINTS_PROVISIONAL)) {
    for (const sample of rows) {
      if (intakePolicy().sample_action(key === 'eff_points_v2_per_mtok', sample.measuredAt, changedAt) === 1 ||
          !efficiencyMetricNote(db, key, sample.date, now)) dates.push(sample.date)
    }
  }
  return dates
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
    const { totals, coverage } = buildTokenEfficiencyReport({ days: WINDOW_MS / 86_400_000 }, dayEnd(date))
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
