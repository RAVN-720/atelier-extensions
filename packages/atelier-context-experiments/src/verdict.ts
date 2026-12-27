import wasm from './verdict-wasm.json'
import type Database from 'better-sqlite3'
import type { ExperimentVerdictHost } from '@atelier-main/context-experiment-feature'
import type {
  ContextExperiment, ExperimentGuardrail, ExperimentGuardrailEvaluation, ExperimentGuardrailResult, ExperimentMeanSide,
  ExperimentPrimaryEvaluation, ExperimentPrimaryMetric, ExperimentPrimaryResult, ExperimentRateSide,
  ExperimentScope, ExperimentStratum
} from '@atelier-shared/contracts/context-experiments'

/** Measurement code (MEASUREMENT_PATHS, stamped by EXPERIMENT_STAMP_PATHS): token metrics,
 * guardrails and the keep/revert decision for context experiments. Decisions depend on data
 * volume, never on elapsed time. Every number comes from raw tables (model_requests depth 0,
 * the owner counters, work_units). Docs: docs/experiments.md. */

type VerdictKernel = {
  watch_days(): number
  watch_expired(kept: number, now: number): boolean
  last_change(at: number, last: number, started: number, reverted: number): number
  baseline_days(): number
  baseline_sample(first: boolean, value: number): void
  baseline_sum(squares: boolean): number
  record_rate(key: number, day: number, n: number, d: number): void
  pool_rate(key: number, clean: number): number
  rate_value(index: number): number
  include(before: number, after: number, extended: boolean): number
  share(): number
  extended(): boolean
  complete(): boolean
  change(): number
  standard_errors(): number
  min_events(): number
  min_runs(): number
  ready_share(): number
  sd(n: number, sum: number, squares: number): number
  reset(): void
  add(n: number, sum: number, squares: number, m: number, treated: number, treatedSquares: number): void
  before(): number
  after(): number
  error(): number
  decision(down: number, minimum: number): number
  reset_rates(): void
  record_counters(day: number, records: number, failures: number, retries: number, asks: number, reworks: number, tasks: number): void
  rate_status(): number
  soft(key: number): boolean
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
export function createVerdict(host: ExperimentVerdictHost) {
const { dayEnd, dayStart, ownerCounterDays, ownerDateOf, shiftDate } = host
const kernel = () => new WebAssembly.Instance(compiled).exports as unknown as VerdictKernel
const policy = kernel()
const DAY = 86_400_000

const EXPERIMENT_RULES = {
  /** Runs per side a runtime×kind group needs before it enters the primary comparison. */
  minRuns: policy.min_runs(),
  /** The primary settles once ready groups hold this share of the after-window runs, so a rare group cannot hold the decision. */
  readyShare: policy.ready_share(),
  standardErrors: policy.standard_errors(),
  /** Guardrail events (numerator + denominator) per side. */
  minEvents: policy.min_events(),
  /** Farthest a baseline reaches back before the start when it is short since the last switch change. */
  baselineMaxDays: policy.baseline_days(),
  /** Longest a kept experiment's guardrails are watched before it is kept with what it has. */
  watchMaxDays: policy.watch_days()
} as const

const SCOPE_KINDS: Record<ExperimentScope, string[]> = {
  stage: ['stage'],
  chat: ['user_chat', 'task_chat', 'schedule'],
  owner: ['owner'],
  all: ['stage', 'user_chat', 'task_chat', 'schedule', 'owner']
}

// Stable IDs shared with rust/rates.rs.
const RATES: Record<ExperimentGuardrail, [number, string]> = {
  stage_failures: [0, 'failed stage records per stage record'],
  stage_retries: [1, 'retry attempts per stage record'],
  task_reworks: [2, 'extra stage visits per finished task'],
  review_rounds: [3, 'guarded send-backs (Dev↔Review rounds) per credited task'],
  asks: [4, 'asks per stage record'],
  chat_asks: [5, 'chat-turn asks per chat turn']
}

type ExperimentSubject = Pick<ContextExperiment, 'scope' | 'filter' | 'primaryMetric' | 'expectedDirection' | 'minRelativeChange' | 'guardrails' | 'startedAt'>

// ─── Primary ─────────────────────────────────────────────────────────────────

interface Moments { n: number; sum: number; squares: number; contaminated?: boolean }
const side = (m: Moments | undefined): ExperimentMeanSide => {
  if (!m || !m.n) return { n: 0, mean: null, sd: null }
  return { n: m.n, mean: m.sum / m.n, sd: policy.sd(m.n, m.sum, m.squares) }
}

/** (stratum, at, value) rows of one input metric in [from, to). first_request_input: the first
 * depth-0 request of each run (stage record, or chat turn), skipping runs begun before `from`;
 * input_per_request: every depth-0 request. Input includes cached input: the context sent. */
function valuesSql(scope: ExperimentScope, filter: ContextExperiment['filter'], metric: ExperimentPrimaryMetric, from: number, to: number): { sql: string; params: unknown[] } {
  const kinds = SCOPE_KINDS[scope]
  let where = `depth = 0 AND kind IN (${kinds.map(() => '?').join(',')})`
  const base: unknown[] = [...kinds]
  if (filter?.ownerId) { where += ' AND owner_id = ?'; base.push(filter.ownerId) }
  if (metric === 'input_per_request') {
    return { sql: `SELECT runtime || '/' || kind AS stratum, at, input_tokens AS value FROM model_requests WHERE ${where} AND at >= ? AND at < ?`, params: [...base, from, to] }
  }
  return {
    sql: `SELECT stratum, at, value FROM (
        SELECT runtime || '/' || kind AS stratum, at, input_tokens AS value,
          ROW_NUMBER() OVER (PARTITION BY kind, CASE WHEN kind = 'stage' THEN stage_record_id ELSE chat_turn_id END ORDER BY at, id) AS rn
        FROM model_requests WHERE ${where} AND at >= ? AND at < ? AND (CASE WHEN kind = 'stage' THEN stage_record_id ELSE chat_turn_id END) IS NOT NULL
      ) WHERE rn = 1 AND at >= ?`,
    params: [...base, from - DAY, to, from]
  }
}

/** Per runtime×kind moments of one input metric in [from, to). */
function inputMoments(db: Database.Database, scope: ExperimentScope, filter: ContextExperiment['filter'], metric: ExperimentPrimaryMetric, from: number, to: number): Map<string, Moments> {
  const out = new Map<string, Moments>()
  if (to <= from) return out
  const q = valuesSql(scope, filter, metric, from, to)
  const rows = db.prepare(`SELECT stratum, COUNT(*) AS n, SUM(value) AS total, SUM(CAST(value AS REAL) * value) AS squares FROM (${q.sql}) GROUP BY stratum`).all(...q.params)
  for (const row of rows as Array<{ stratum: string; n: number; total: number; squares: number }>) out.set(row.stratum, { n: row.n, sum: row.total, squares: row.squares })
  return out
}

function latestValues(db: Database.Database, exp: ExperimentSubject, metric: ExperimentPrimaryMetric, stratum: string, from: number, to: number, limit: number): Array<{ value: number }> {
  const q = valuesSql(exp.scope, exp.filter, metric, from, to)
  return db.prepare(`SELECT value FROM (${q.sql}) WHERE stratum = ? ORDER BY at DESC LIMIT ?`).all(...q.params, stratum, limit) as Array<{ value: number }>
}

/** One metric, counted by runs. Baseline = [baselineFrom, start); a group short there takes its
 * latest minRuns runs before the start (at most baselineMaxDays back) and is marked contaminated;
 * a group still short is ignored. After = [start, now). Settles when ready groups (minRuns both
 * sides) hold readyShare of the after runs of groups that have a baseline. */
function primaryResult(db: Database.Database, exp: ExperimentSubject, metric: ExperimentPrimaryMetric, baselineFrom: number | null, now: number): ExperimentPrimaryResult {
  const start = exp.startedAt!
  const floor = start - EXPERIMENT_RULES.baselineMaxDays * DAY
  const from = baselineFrom === null ? floor : Math.max(baselineFrom, floor)
  const before = inputMoments(db, exp.scope, exp.filter, metric, from, start)
  const after = inputMoments(db, exp.scope, exp.filter, metric, start, now)
  const min = EXPERIMENT_RULES.minRuns
  const strata: ExperimentStratum[] = []
  const keys = [...after.keys()].sort()
  // Finish all database reads before resetting the synchronous accumulator.
  if (from > floor) for (const key of keys) {
    const n = before.get(key)?.n ?? 0
    if (n >= min) continue
    const values = latestValues(db, exp, metric, key, floor, start, min)
    if (values.length > n) {
      for (let i = 0; i < values.length; i++) policy.baseline_sample(i === 0, values[i].value)
      before.set(key, { n: values.length, sum: policy.baseline_sum(false), squares: policy.baseline_sum(true), contaminated: true })
    }
  }
  policy.reset()
  for (const key of keys) {
    const b = before.get(key), a = after.get(key)!, contaminated = !!b?.contaminated
    const volume = policy.include(b?.n ?? 0, a.n, contaminated)
    strata.push({ key, before: side(b), after: side(a), ready: volume === 2, noBaseline: volume === 0, contaminated })
  }
  // Preserve the original pooled-weight order without duplicate maps.
  for (const { key, ready } of strata) if (ready) {
    const b = before.get(key)!, a = after.get(key)!
    policy.add(b.n, b.sum, b.squares, a.n, a.sum, a.squares)
  }
  const share = policy.share(), change = policy.change()
  const decision = policy.decision(Number(exp.expectedDirection === 'down'), exp.minRelativeChange)
  return {
    metric, strata, minRuns: min, readyShare: Number.isNaN(share) ? null : share,
    settled: !!policy.complete(), baselineContaminated: !!policy.extended(),
    before: share > 0 ? policy.before() : null, after: share > 0 ? policy.after() : null,
    relativeChange: Number.isNaN(change) ? null : change, standardError: share > 0 ? policy.error() : null,
    improved: decision === 1, worsened: decision === -1
  }
}

const pct = (value: number | null) => value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`
const progress = (p: ExperimentPrimaryResult) => p.strata.map(s => `${s.key} ${s.before.n}/${s.after.n}${s.ready ? '' : s.noBaseline ? ' (no baseline)' : ''}`).join(', ') || 'no runs yet'

/** The primary decision for a running experiment: pending until enough runs, then keep when
 * improved (>= minRelativeChange and >= 2 SE), otherwise revert as worse or ineffective. */
function evaluatePrimary(db: Database.Database, exp: ExperimentSubject, baselineFrom: number | null, now: number): ExperimentPrimaryEvaluation {
  if (exp.startedAt === null) throw new Error('Experiment has not started')
  const primary = primaryResult(db, exp, exp.primaryMetric, baselineFrom, now)
  const secondary = primaryResult(db, exp, exp.primaryMetric === 'first_request_input' ? 'input_per_request' : 'first_request_input', baselineFrom, now)
  const base = { computedAt: now, baselineFrom, primary, secondary }
  const summary = `${primary.metric} ${primary.before?.toFixed(0) ?? 'n/a'} -> ${primary.after?.toFixed(0) ?? 'n/a'} (${pct(primary.relativeChange)}); runs before/after: ${progress(primary)}${primary.baselineContaminated ? '; baseline reached past the last switch change' : ''}`
  if (!primary.settled) return { ...base, decision: 'pending', reason: `Collecting runs (need ${primary.minRuns} per side in groups holding ${pct(EXPERIMENT_RULES.readyShare)} of after runs; now ${pct(primary.readyShare)}): ${progress(primary)}.` }
  if (primary.improved) return { ...base, decision: 'keep', reason: `Primary improved >= ${pct(exp.minRelativeChange)} and >= ${EXPERIMENT_RULES.standardErrors} SE: ${summary}.` }
  if (primary.worsened) return { ...base, decision: 'worse', reason: `Primary worse by the same bar: ${summary}.` }
  return { ...base, decision: 'ineffective', reason: `No significant primary improvement: ${summary}.` }
}

// ─── Guardrails ──────────────────────────────────────────────────────────────

/** Per owner date (host zone) counts of each rate guardrail over inclusive dates. Stage counters reuse the
 * owner scoreboard (both origins: a context switch reaches the user's and owners' work alike). */
function dailyCounts(db: Database.Database, keys: ExperimentGuardrail[], from: string, to: string,
  rates: VerdictKernel, days?: Map<string, number>) {
  if (to < from || !keys.length) return
  const slot = (date: string) => date < from || date > to ? undefined : days ? days.get(date) : EXPERIMENT_RULES.baselineMaxDays
  const add = (key: ExperimentGuardrail, date: string, numerator: number, denominator: number) => {
    const index = slot(date)
    if (index !== undefined) rates.record_rate(RATES[key][0], index, numerator, denominator)
  }
  const start = dayStart(from), end = dayEnd(to)
  if (keys.some(key => key === 'stage_failures' || key === 'stage_retries' || key === 'asks' || key === 'task_reworks')) {
    const counters = ownerCounterDays(db, from, to)
    for (const days of [counters.user, counters.owner]) for (const day of days) {
      const index = slot(day.date)
      if (index !== undefined) rates.record_counters(index, day.stageRecords, day.stageFailures, day.stageRetries, day.asks, day.taskReworks, day.tasksDone)
    }
  }
  if (keys.includes('review_rounds')) {
    for (const row of db.prepare("SELECT credited_at, rework_rounds FROM work_units WHERE status = 'credited' AND credited_at >= ? AND credited_at < ?").iterate(start, end) as Iterable<{ credited_at: number; rework_rounds: number }>) {
      add('review_rounds', ownerDateOf(row.credited_at), row.rework_rounds, 1)
    }
  }
  if (keys.includes('chat_asks')) {
    for (const row of db.prepare("SELECT created_at FROM agent_interactions WHERE scope_kind = 'chat-turn' AND created_at >= ? AND created_at < ?").iterate(start, end) as Iterable<{ created_at: number }>) add('chat_asks', ownerDateOf(row.created_at), 1, 0)
    for (const row of db.prepare(`SELECT MIN(at) AS at FROM model_requests WHERE depth = 0 AND kind IN ('user_chat','task_chat') AND chat_turn_id IS NOT NULL AND at >= ? AND at < ? GROUP BY chat_turn_id`).iterate(start, end) as Iterable<{ at: number }>) add('chat_asks', ownerDateOf(row.at), 0, 1)
  }
}

// Reuse this controller's buckets for sequential reads. A synchronous host
// callback may request another report before the outer read is complete.
let reading = false
function evaluateGuardrails(db: Database.Database, exp: ExperimentSubject, baselineFrom: number | null, watchFrom: number, now: number): ExperimentGuardrailEvaluation {
  if (reading) return readGuardrails(kernel(), db, exp, baselineFrom, watchFrom, now)
  reading = true
  try { return readGuardrails(policy, db, exp, baselineFrom, watchFrom, now) }
  finally { policy.reset_rates(); reading = false }
}

/**
 * Guardrails of a kept experiment. Dates are whole days in the host zone; the start day (or the watch
 * restart day) is left out. Before: from the day after the last overlapping switch change to the
 * day before the start; when short of events it reaches back day by day (contaminated), at most
 * baselineMaxDays. After: from the day after watchFrom to yesterday.
 */
function readGuardrails(rates: VerdictKernel, db: Database.Database, exp: ExperimentSubject, baselineFrom: number | null, watchFrom: number, now: number): ExperimentGuardrailEvaluation {
  const startDate = ownerDateOf(exp.startedAt!), beforeTo = shiftDate(startDate, -1)
  const floor = shiftDate(startDate, -EXPERIMENT_RULES.baselineMaxDays)
  const boundary = baselineFrom === null ? floor : shiftDate(ownerDateOf(baselineFrom), 1)
  const clean = boundary < floor ? floor : boundary
  const after = { from: shiftDate(ownerDateOf(watchFrom), 1), to: shiftDate(ownerDateOf(now), -1) }
  const dates = Array.from({ length: EXPERIMENT_RULES.baselineMaxDays }, (_, i) => shiftDate(floor, i))
  const slots = new Map<string, number>()
  dates.forEach((date, i) => slots.set(date, i))
  dailyCounts(db, exp.guardrails, floor, beforeTo, rates, slots)
  dailyCounts(db, exp.guardrails, after.from, after.to, rates)
  const side = (offset: 0 | 2): ExperimentRateSide => {
    const rate = rates.rate_value(offset === 0 ? 4 : 5)
    return { numerator: rates.rate_value(offset), denominator: rates.rate_value(offset + 1), rate: Number.isNaN(rate) ? null : rate }
  }
  const hardRegressed: string[] = [], softRegressed: string[] = []
  const guardrails: ExperimentGuardrailResult[] = []
  let allSufficient = true
  for (const key of exp.guardrails) {
    const [id, label] = RATES[key]
    const beforeFrom = dates[rates.pool_rate(id, slots.get(clean) ?? dates.length)]
    const status = rates.rate_status(), soft = rates.soft(id)
    const result: ExperimentGuardrailResult = {
      key, class: soft ? 'soft' : 'hard', label, before: side(0), after: side(2),
      minEvents: EXPERIMENT_RULES.minEvents, beforeFrom, contaminated: beforeFrom < clean,
      sufficient: status !== 0, regressed: status === 2
    }
    guardrails.push(result)
    if (!result.sufficient) allSufficient = false
    if (result.regressed) (soft ? softRegressed : hardRegressed).push(describe(result))
  }
  return { computedAt: now, after, guardrails, allSufficient, hardRegressed, softRegressed }
}

const num = (value: number | null, digits: number) => value === null ? 'n/a' : value.toFixed(digits)
/** A guardrail with its numbers, for reasons and notices. */
function describe(g: ExperimentGuardrailResult): string {
  return `${g.key} ${num(g.before.rate, 3)} (${g.before.numerator}/${g.before.denominator}) -> ${num(g.after.rate, 3)} (${g.after.numerator}/${g.after.denominator})`
}

return { EXPERIMENT_RULES, lastChange: policy.last_change, watchExpired: policy.watch_expired, inputMoments, primaryResult, evaluatePrimary, evaluateGuardrails, describe }
}
