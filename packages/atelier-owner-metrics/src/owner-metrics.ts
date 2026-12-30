import { intakePolicy, measuredRework, ledgerPages, ledgerPlan } from './owner-kpi'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type Database from 'better-sqlite3'
import type { EfficiencyMetric, OwnerBuiltinMetric, OwnerMetric, OwnerScope, UserBuiltinMetric } from '@atelier-shared/contracts/owners'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'

const RETRY_NOTE = '（當日內會再試）'
const RETRY_MS = 10 * 60_000
const POINTS_WAITING = '有交付尚未評點數，評完後自動重測'
const USAGE_WAITING = '用量資料尚未就緒，備妥後自動重測'
// Core can serve a report built up to 30 minutes before the last credit.
const REPORT_REUSE_MS = 31 * 60_000

function sampleHistory(db: Database.Database, metricId: string, days: number) {
  return db.prepare('SELECT date, value, error FROM owner_metric_samples WHERE metric_id=? ORDER BY date DESC LIMIT ?').all(metricId, days) as Array<{ date: string; value: number | null; error: string | null }>
}

function samplesWithNote(db: Database.Database, metricId: string, note: string) {
  const { sql } = ledgerPlan()
  return ledgerPages<{ date: string; measuredAt: number }>(db, sql.samples, sql.later, 'date', [metricId, note])
}

function retryDue(db: Database.Database, metricId: string, yesterday: string, now: number): boolean {
  const [latest] = sampleHistory(db, metricId, 1)
  if (latest?.date !== yesterday || latest.value !== null || !latest.error?.endsWith(RETRY_NOTE)) return false
  for (const page of samplesWithNote(db, metricId, latest.error)) {
    const row = page.find(sample => sample.date === yesterday)
    if (row) return now - row.measuredAt >= RETRY_MS
  }
  return false
}

export function createOwnerMetrics(host: OwnerMetricsHost, modules: { 'efficiency-metrics':ReturnType<typeof createEfficiencyMetrics>, 'atelier-owner-scoreboard': ReturnType<typeof import('./owner-kpi').createAtelierOwnerScoreboard>, 'user-engagement': ReturnType<typeof import('./user-engagement').createUserServices>['user-engagement'], 'user-mood': ReturnType<typeof import('./user-engagement').createUserServices>['user-mood'] }) {
const { dayEnd, dayStart, shiftDate } = modules["atelier-owner-scoreboard"]
const { computeEfficiencyMetric, efficiencyMetricNote, efficiencyMetricReady, pointsSampleWait, isEfficiencyMetric, revisableEfficiencyDates, withEfficiencyMetricCache } = modules["efficiency-metrics"]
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


const [PROBE_TIMEOUT_MS, PROBE_MAX_BUFFER, ERROR_CHARS, BAD_VALUE_CHARS] = ledgerPlan().sql.probe_limits.split(',').map(Number)
const HOUR_MS = 3_600_000

const isBuiltinMetric = (key: string): key is OwnerBuiltinMetric => Object.prototype.hasOwnProperty.call(BUILTIN_METRICS, key)



/** Value of a builtin for one owner day over the owner's linked tasks (owner_loop_tasks).
 * Counting rules follow the Atelier scoreboard; rates are null on a zero denominator. */
function computeBuiltinMetric(db: Database.Database, ownerId: string, key: OwnerBuiltinMetric, date: string): number | null {
  if (isUserBuiltin(key)) return computeUserMetric(db, key, date)
  if (isEfficiencyMetric(key)) return computeEfficiencyMetric(db, key, date)
  if (isPromptMetric(key)) return computePromptMetric(db, key, date)
  const start = dayStart(date), end = dayEnd(date)
  switch (key) {
    case 'user_asks': case 'tasks_done': case 'comebacks': case 'hours_to_done':
    case 'stage_failure_rate': case 'stage_retry_rate': {
      const sql = ledgerPlan().sql['builtin:' + (key === 'stage_retry_rate' ? 'stage_failure_rate' : key)]
      const row = db.prepare(sql).get(start, end, ownerId) as { n: number; avgMs: number | null; failed: number; retried: number; total: number }
      const hours = key === 'hours_to_done'
      if (!hours && key !== 'stage_failure_rate' && key !== 'stage_retry_rate') return row.n
      const value = hours ? row.avgMs ?? NaN : key === 'stage_failure_rate' ? row.failed : row.retried
      const result = intakePolicy().daily_value(hours, hours ? row.n : row.total, value)
      return Number.isNaN(result) ? null : result
    }
  }
}


const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex')


const run = promisify(execFile)


function probeErrorText(stderr: unknown, message: string | undefined, raw: unknown): string {
  let cause = '', last = '', closed = false
  if (typeof stderr === 'string') {
    const policy = intakePolicy()
    for (let i = 0, end = 0; i < stderr.length; i = end + 1) {
      end = stderr.indexOf('\n', i)
      if (end < 0) end = stderr.length
      const rawLine = stderr.slice(i, end), line = rawLine.trim()
      if (!line || /^Node\.js v\S+$/.test(line) || /^\(Use [`']?node --trace-uncaught/.test(line)) continue
      last = line.slice(0, ERROR_CHARS)
      switch (policy.probe_line(/^\s+at /.test(rawLine), /^\^+$/.test(line) || /^throw\b/.test(line), !!cause, closed)) {
        case 1: return cause
        case 2: closed = true; break
        case 3: cause = ''; break
        case 4: if (cause.length < ERROR_CHARS) cause = (cause ? cause + ' ' + last : last).slice(0, ERROR_CHARS)
      }
    }
  }
  return last || (message || String(raw)).slice(0, ERROR_CHARS)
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
    const end = stdout.trimEnd()
    const last = end.slice(end.lastIndexOf('\n') + 1).trimStart()
    const value = last === '' ? NaN : Number(last)
    if (!Number.isFinite(value)) return { value: null, error: `輸出不是數字：${last.slice(0, BAD_VALUE_CHARS) || '（空）'}` }
    return { value }
  } catch (raw) {
    const error = raw as { killed?: boolean; signal?: string; stderr?: string; message?: string; code?: unknown }
    if (error.killed || error.signal === 'SIGTERM') return { value: null, error: '探針執行逾時' }
    return { value: null, error: probeErrorText(error.stderr, error.message, raw) }
  }
}


interface MetricRow { runOn: 'coordinator' | 'home'; id: string; ownerId: string; ownerScope: OwnerScope; ownerCreatedAt: number; kind: string; key: string; script: string | null; scriptSha256: string | null }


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
  const sampleError = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, ERROR_CHARS) || '測量失敗'
  await withEfficiencyMetricCache(async () => {
  for (const metric of rows) {
    if (metric.kind === 'builtin' && isBuiltinMetric(metric.key)) {
      const key = metric.key
      const efficiency = isEfficiencyMetric(key)
      if (efficiency) {
        let days: string[] = []
        try { days = revisableEfficiencyDates(db, metric.id, key, now) }
        catch (error) { console.error(`[owners] finding revisions for ${key} failed:`, sampleError(error)) }
        for (const day of days) {
          try {
            if (!efficiencyMetricReady(db, key, day, now)) continue
            revise.run(computeBuiltinMetric(db, metric.ownerId, key, day), efficiencyMetricNote(db, key, day, now), now, metric.id, day)
          } catch (error) { console.error(`[owners] revising ${key} ${day} failed:`, sampleError(error)) }
        }
      }
      const existing = has.get(metric.id, yesterday)
      if (existing) {
        if (!efficiency) continue
        try { if (!retryDue(db, metric.id, yesterday, now)) continue }
        catch (error) { console.error(`[owners] checking retry for ${key} failed:`, sampleError(error)); continue }
      }
      const store = (value: number | null, error: string | null) => existing
        ? revise.run(value, error, now, metric.id, yesterday)
        : put.run(metric.id, yesterday, value, error, now)
      // No pre-launch backfill: a personal owner's first complete sample is the next morning.
      if (isUserBuiltin(metric.key) && metric.ownerScope === 'user' && metric.ownerCreatedAt >= dayStart(date)) continue
      if (isUserBuiltin(metric.key) && !moodDone && !noonReached) continue
      try {
        if (key === 'eff_points_v2_per_mtok') {
          const wait = pointsSampleWait(db, yesterday, now)
          if (wait) { store(null, wait); continue }
        } else if (efficiency && !efficiencyMetricReady(db, key, yesterday, now)) continue
        const value = computeBuiltinMetric(db, metric.ownerId, key, yesterday)
        let error: string | null = efficiency ? efficiencyMetricNote(db, key, yesterday, now) : null
        if (isUserBuiltin(metric.key) && !moodDone && (metric.key === 'user_mood' || metric.key === 'user_score')) error = '部分訊息未完成心情判斷'
        if (metric.key === 'user_mood' && value === null) {
          try { assertJudgeAvailable() } catch { error = '心情判斷尚未設定' }
        }
        store(value, error)
      } catch (error) {
        const reason = sampleError(error)
        store(null, efficiency ? reason.slice(0, ERROR_CHARS - RETRY_NOTE.length) + RETRY_NOTE : reason)
      }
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
    samples: sampleHistory(db, metric.id, days)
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

// A processed historical unknown is a measured coverage gap, not pending work.
function efficiencyMetricsReady(db: Database.Database): boolean {
  if (!hasEfficiencyAnalytics() || process.env.ATELIER_MODEL_REQUEST_LEDGER === 'off' || !modelRequestDiscoveryCompleted()) return false
  const discovery = db.prepare(plan.sql.pending).get() as { value: string } | undefined
  if (discovery?.value !== '0') return false
  if (modelRequestScopePending(db)) return false
  const backlog = modelRequestScanBacklog(db)
  if (backlog.bytes > 0 || backlog.error) return false
  return !modelRequestAttributionPending(db)
}

function pointsSampleWait(db: Database.Database, date: string, now: number): string | null {
  if (!efficiencyMetricsReady(db)) return USAGE_WAITING
  const end = dayEnd(date)
  return workPointsSettled(db, end - WINDOW_MS, end, now) ? null : POINTS_WAITING
}

function efficiencyMetricReady(db: Database.Database, key: EfficiencyMetric, date: string, now: number): boolean {
  return key === 'eff_points_v2_per_mtok' ? !pointsSampleWait(db, date, now) : efficiencyMetricsReady(db)
}

/** The note on a points sample whose window may still gain credit (a failed judgment or a delivery not yet found on its default branch). */
function efficiencyMetricNote(db: Database.Database, key: EfficiencyMetric, date: string, now: number): string | null {
  if (key !== 'eff_points_v2_per_mtok') return null
  const end = dayEnd(date)
  return workPointsRecoverable(db, end - WINDOW_MS, end, now) || now - workPointsChangedAt(db) < REPORT_REUSE_MS
    ? POINTS_PROVISIONAL : null
}

/** Limit each read to a page of the unique metric/date key. Close the
 * read before consulting recovery state, including on older DB facades. */
function revisableEfficiencyDates(db: Database.Database, metricId: string, key: EfficiencyMetric, now: number): string[] {
  if (key !== 'eff_points_v2_per_mtok') return []
  const changedAt = workPointsChangedAt(db), dates: string[] = []
  const freshAt = changedAt + REPORT_REUSE_MS
  for (const rows of samplesWithNote(db, metricId, POINTS_PROVISIONAL)) {
    for (const sample of rows) {
      // Even with other recoverable deliveries, refresh a potentially stale number once.
      if (intakePolicy().sample_action(true, sample.measuredAt, changedAt) === 1 ||
          (sample.measuredAt < freshAt && now >= freshAt) ||
          !efficiencyMetricNote(db, key, sample.date, now)) dates.push(sample.date)
    }
  }
  for (const note of [POINTS_WAITING, USAGE_WAITING]) {
    for (const page of samplesWithNote(db, metricId, note)) {
      for (const row of page) dates.push(row.date)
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
return {EFFICIENCY_METRICS,RETIRED_EFFICIENCY_METRICS,POINTS_V1_METRIC,isEfficiencyMetric,efficiencyMetricsReady,efficiencyMetricReady,pointsSampleWait,POINTS_PROVISIONAL,efficiencyMetricNote,revisableEfficiencyDates,withEfficiencyMetricCache,computeEfficiencyMetric}
}
