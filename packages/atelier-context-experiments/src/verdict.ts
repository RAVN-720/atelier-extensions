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
  memory: WebAssembly.Memory
  request_sql_ptr(): number
  request_kinds(scope: number): number
  rate_query(key: number, index: number): number
  request_sql(scope: number, owner: boolean, first: boolean, latest: boolean): number
  request_floor(start: number): number
  request_begin(from: number, first: boolean): number
  needs_sample(clean: number, floor: number, count: number): boolean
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

const baselineDays = policy.baseline_days()
const queryText = (size: number) => Buffer.from(policy.memory.buffer, policy.request_sql_ptr(), size).toString()

// Stable IDs shared with rust/rates.rs.
const RATES: Record<ExperimentGuardrail, [number, string]> = {
  stage_failures: [0, 'failed stage records per stage record'],
  stage_retries: [1, 'retry attempts per stage record'],
  task_reworks: [2, 'extra stage visits per finished task'],
  asks: [4, 'asks per stage record'],
  review_rounds: [3, 'guarded send-backs (Dev↔Review rounds) per credited task'],
  chat_asks: [5, 'chat-turn asks per chat turn']
}

// Read counters first, followed by review and chat, even for duplicate keys.
const sourceOrder = Object.keys(RATES) as ExperimentGuardrail[]

type ExperimentSubject = Pick<ContextExperiment, 'scope' | 'filter' | 'primaryMetric' | 'expectedDirection' | 'minRelativeChange' | 'guardrails' | 'startedAt'>

// ─── Primary ─────────────────────────────────────────────────────────────────

interface Moments { n: number; sum: number; squares: number; contaminated?: boolean }
const side = (m: Moments | undefined): ExperimentMeanSide => {
  if (!m || !m.n) return { n: 0, mean: null, sd: null }
  return { n: m.n, mean: m.sum / m.n, sd: policy.sd(m.n, m.sum, m.squares) }
}

// Reuse statements within one metric only. No database, owner ID or
// parameter array is cached on the long-lived controller.
function requests(db: Database.Database, scope: ExperimentScope, filter: ContextExperiment['filter'], metric: ExperimentPrimaryMetric) {
  const first = metric !== 'input_per_request', owner = filter?.ownerId
  const scopeId = ['stage', 'chat', 'owner', 'all'].indexOf(scope)
  const kinds = policy.request_kinds(scopeId)
  if (!kinds) throw new Error('Unknown experiment scope')
  const base = queryText(kinds).split(',')
  if (owner) base.push(owner)
  function prepare(latest: boolean) {
    const size = policy.request_sql(scopeId, !!owner, first, latest)
    return db.prepare(queryText(size))
  }
  function params(from: number, to: number) {
    const begin = policy.request_begin(from, first)
    return first ? [...base, begin, to, from] : [...base, begin, to]
  }
  let grouped: Database.Statement | undefined, sample: Database.Statement | undefined
  function moments(from: number, to: number) {
    const out = new Map<string, Moments>()
    if (to <= from) return out
    const rows = (grouped ??= prepare(false)).iterate(...params(from, to))
    for (const row of rows as Iterable<{ stratum: string; n: number; total: number; squares: number }>) {
      out.set(row.stratum, { n: row.n, sum: row.total, squares: row.squares })
    }
    return out
  }
  function latest(from: number, to: number, key: string) {
    return (sample ??= prepare(true)).all(...params(from, to), key, policy.min_runs()) as Array<{ value: number }>
  }
  return { moments, latest }
}

/** One metric, counted by runs. Baseline = [baselineFrom, start); a group short there takes its
 * latest minRuns runs before the start (at most baselineMaxDays back) and is marked contaminated;
 * a group still short is ignored. After = [start, now). Settles when ready groups (minRuns both
 * sides) hold readyShare of the after runs of groups that have a baseline. */
function primaryResult(db: Database.Database, exp: ExperimentSubject, metric: ExperimentPrimaryMetric, baselineFrom: number | null, now: number): ExperimentPrimaryResult {
  const start = exp.startedAt!
  const floor = policy.request_floor(start)
  const from = baselineFrom === null ? floor : Math.max(baselineFrom, floor)
  const { moments, latest } = requests(db, exp.scope, exp.filter, metric)
  const before = moments(from, start), after = moments(start, now)
  const min = policy.min_runs()
  const strata: ExperimentStratum[] = []
  const keys = [...after.keys()].sort()
  // Finish all database reads before resetting the synchronous accumulator.
  for (const key of keys) {
    const n = before.get(key)?.n ?? 0
    if (!policy.needs_sample(from, floor, n)) continue
    const values = latest(floor, start, key)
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
  if (!primary.settled) return { ...base, decision: 'pending', reason: `Collecting runs (need ${primary.minRuns} per side in groups holding ${pct(policy.ready_share())} of after runs; now ${pct(primary.readyShare)}): ${progress(primary)}.` }
  if (primary.improved) return { ...base, decision: 'keep', reason: `Primary improved >= ${pct(exp.minRelativeChange)} and >= ${policy.standard_errors()} SE: ${summary}.` }
  if (primary.worsened) return { ...base, decision: 'worse', reason: `Primary worse by the same bar: ${summary}.` }
  return { ...base, decision: 'ineffective', reason: `No significant primary improvement: ${summary}.` }
}

// ─── Guardrails ──────────────────────────────────────────────────────────────

/** Per owner date (host zone) counts of each rate guardrail over inclusive dates. Stage counters reuse the
 * owner scoreboard (both origins: a context switch reaches the user's and owners' work alike). */
function dailyCounts(db: Database.Database, keys: ExperimentGuardrail[], from: string, to: string,
  rates: VerdictKernel, days?: Map<string, number>) {
  if (to < from || !keys.length) return
  const slot = (date: string) => date < from || date > to ? undefined : days ? days.get(date) : baselineDays
  const start = dayStart(from), end = dayEnd(to)
  let counted = false
  for (const key of sourceOrder) {
    if (!keys.includes(key)) continue
    const id = RATES[key][0]
    let size = policy.rate_query(id, 0)
    if (!size && !counted) {
      counted = true
      const counters = ownerCounterDays(db, from, to)
      for (const origin of [counters.user, counters.owner]) for (const day of origin) {
        const index = slot(day.date)
        if (index !== undefined) rates.record_counters(index, day.stageRecords, day.stageFailures, day.stageRetries, day.asks, day.taskReworks, day.tasksDone)
      }
    }
    for (let i = 1; size; size = policy.rate_query(id, i++)) {
      const rows = db.prepare(queryText(size)).iterate(start, end)
      // Keep the original projections for core's exact SQL translation.
      for (const row of rows as Iterable<Record<string, number>>) {
        const index = slot(ownerDateOf(row.credited_at ?? row.created_at ?? row.at))
        if (index === undefined) continue
        if ('credited_at' in row) rates.record_rate(id, index, row.rework_rounds, 1)
        else if ('created_at' in row) rates.record_rate(id, index, 1, 0)
        else rates.record_rate(id, index, 0, 1)
      }
    }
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
  const floor = shiftDate(startDate, -baselineDays)
  const boundary = baselineFrom === null ? floor : shiftDate(ownerDateOf(baselineFrom), 1)
  const clean = boundary < floor ? floor : boundary
  const after = { from: shiftDate(ownerDateOf(watchFrom), 1), to: shiftDate(ownerDateOf(now), -1) }
  const dates = Array.from({ length: baselineDays }, (_, i) => shiftDate(floor, i))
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
      minEvents: policy.min_events(), beforeFrom, contaminated: beforeFrom < clean,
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

return { minEvents: policy.min_events(), watchMaxDays: policy.watch_days(), lastChange: policy.last_change, watchExpired: policy.watch_expired, requests, primaryResult, evaluatePrimary, evaluateGuardrails, describe }
}
