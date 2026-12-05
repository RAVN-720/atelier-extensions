import type Database from 'better-sqlite3'
import type { ExperimentVerdictHost } from '@atelier-main/context-experiment-feature'
import type {
  ContextExperiment, ExperimentGuardrail, ExperimentGuardrailClass, ExperimentGuardrailEvaluation, ExperimentGuardrailResult, ExperimentMeanSide,
  ExperimentPrimaryEvaluation, ExperimentPrimaryMetric, ExperimentPrimaryResult, ExperimentRateGuardrail, ExperimentRateSide,
  ExperimentScope, ExperimentStratum
} from '@atelier-shared/contracts/context-experiments'

/** Measurement code (MEASUREMENT_PATHS, stamped by EXPERIMENT_STAMP_PATHS): token metrics,
 * guardrails and the keep/revert decision for context experiments. Decisions depend on data
 * volume, never on elapsed time. Every number comes from raw tables (model_requests depth 0,
 * the owner counters, work_units). Docs: docs/experiments.md. */

const VERDICT_RULES = { standardErrors: 2, minEvents: 20, relativeChange: 0.3 } as const
export function createVerdict(host: ExperimentVerdictHost) {
const { dayEnd, dayStart, ownerCounterDays, ownerDateOf, shiftDate } = host
const DAY = 86_400_000

const EXPERIMENT_RULES = {
  /** Runs per side a runtime×kind group needs before it enters the primary comparison. */
  minRuns: 20,
  /** The primary settles once ready groups hold this share of the after-window runs, so a rare group cannot hold the decision. */
  readyShare: 0.9,
  /** Default smallest relative primary change that counts as an improvement. */
  minRelativeChange: 0.05,
  standardErrors: VERDICT_RULES.standardErrors,
  /** Guardrail events (numerator + denominator) per side. */
  minEvents: VERDICT_RULES.minEvents,
  /** Farthest a baseline reaches back before the start when it is short since the last switch change. */
  baselineMaxDays: 30,
  /** Longest a kept experiment's guardrails are watched before it is kept with what it has. */
  watchMaxDays: 30,
  /** Hard guardrails revert on regression while watching; soft ones (noisy week to week) only notify. */
  guardrailClass: {
    stage_failures: 'hard', stage_retries: 'hard', asks: 'hard', chat_asks: 'hard',
    review_rounds: 'soft', task_reworks: 'soft'
  } satisfies Record<ExperimentGuardrail, ExperimentGuardrailClass>
} as const

const SCOPE_KINDS: Record<ExperimentScope, string[]> = {
  stage: ['stage'],
  chat: ['user_chat', 'task_chat', 'schedule'],
  owner: ['owner'],
  all: ['stage', 'user_chat', 'task_chat', 'schedule', 'owner']
}

const DEFAULT_GUARDRAILS: Record<ExperimentScope, ExperimentGuardrail[]> = {
  stage: ['stage_failures', 'stage_retries', 'task_reworks', 'review_rounds', 'asks'],
  chat: ['chat_asks'],
  /** No counter covers owner runs alone; a kept owner experiment ends its watch at once. */
  owner: [],
  all: ['stage_failures', 'stage_retries', 'task_reworks', 'review_rounds', 'asks', 'chat_asks']
}

const RATE_LABELS: Record<ExperimentGuardrail, string> = {
  stage_failures: 'failed stage records per stage record',
  stage_retries: 'retry attempts per stage record',
  task_reworks: 'extra stage visits per finished task',
  review_rounds: 'guarded send-backs (Dev↔Review rounds) per credited task',
  asks: 'asks per stage record',
  chat_asks: 'chat-turn asks per chat turn'
}

type ExperimentSubject = Pick<ContextExperiment, 'scope' | 'filter' | 'primaryMetric' | 'expectedDirection' | 'minRelativeChange' | 'guardrails' | 'startedAt'>

// ─── Primary ─────────────────────────────────────────────────────────────────

interface Moments { n: number; sum: number; squares: number }
const side = (m: Moments | undefined): ExperimentMeanSide => {
  if (!m || !m.n) return { n: 0, mean: null, sd: null }
  const mean = m.sum / m.n
  const variance = m.n > 1 ? Math.max(0, (m.squares - m.n * mean * mean) / (m.n - 1)) : 0
  return { n: m.n, mean, sd: Math.sqrt(variance) }
}
const momentsOf = (values: number[]): Moments => ({ n: values.length, sum: values.reduce((a, b) => a + b, 0), squares: values.reduce((a, b) => a + b * b, 0) })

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

function latestValues(db: Database.Database, exp: ExperimentSubject, metric: ExperimentPrimaryMetric, stratum: string, from: number, to: number, limit: number): number[] {
  const q = valuesSql(exp.scope, exp.filter, metric, from, to)
  return (db.prepare(`SELECT value FROM (${q.sql}) WHERE stratum = ? ORDER BY at DESC LIMIT ?`).all(...q.params, stratum, limit) as Array<{ value: number }>).map(row => row.value)
}

/** Stratified comparison of the given groups, means standardized to their pooled run mix so a
 * shift between runtimes or kinds does not read as an effect. */
function compareGroups(before: Map<string, Moments>, after: Map<string, Moments>, direction: 'down' | 'up', minRelativeChange: number) {
  const keys = [...before.keys()].filter(key => after.has(key))
  const none = { before: null, after: null, relativeChange: null, standardError: null, improved: false, worsened: false }
  if (!keys.length) return none
  const total = keys.reduce((sum, key) => sum + before.get(key)!.n + after.get(key)!.n, 0)
  let base = 0, treated = 0, variance = 0
  for (const key of keys) {
    const b = side(before.get(key)), a = side(after.get(key))
    const w = (b.n + a.n) / total
    base += w * b.mean!; treated += w * a.mean!
    variance += w * w * (b.sd! ** 2 / b.n + a.sd! ** 2 / a.n)
  }
  const diff = treated - base, se = Math.sqrt(variance)
  const relative = base ? diff / base : null
  const significant = Math.abs(diff) >= EXPERIMENT_RULES.standardErrors * se && diff !== 0
  const better = direction === 'down' ? diff < 0 : diff > 0
  const large = relative !== null && Math.abs(relative) >= minRelativeChange
  return { before: base, after: treated, relativeChange: relative, standardError: se, improved: better && large && significant, worsened: !better && large && significant }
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
  const readyBefore = new Map<string, Moments>(), readyAfter = new Map<string, Moments>()
  for (const key of [...after.keys()].sort()) {
    let b = before.get(key), contaminated = false
    if ((b?.n ?? 0) < min && from > floor) {
      const values = latestValues(db, exp, metric, key, floor, start, min)
      if (values.length > (b?.n ?? 0)) { b = momentsOf(values); contaminated = true }
    }
    const a = after.get(key)!
    const noBaseline = (b?.n ?? 0) < min
    const ready = !noBaseline && a.n >= min
    if (ready) { readyBefore.set(key, b!); readyAfter.set(key, a) }
    strata.push({ key, before: side(b), after: side(a), ready, noBaseline, contaminated })
  }
  const eligible = strata.filter(s => !s.noBaseline).reduce((sum, s) => sum + s.after.n, 0)
  const readyRuns = strata.filter(s => s.ready).reduce((sum, s) => sum + s.after.n, 0)
  const readyShare = eligible ? readyRuns / eligible : null
  const settled = readyRuns > 0 && readyShare! >= EXPERIMENT_RULES.readyShare
  return {
    metric, strata, minRuns: min, readyShare, settled,
    baselineContaminated: strata.some(s => s.ready && s.contaminated),
    ...compareGroups(readyBefore, readyAfter, exp.expectedDirection, exp.minRelativeChange)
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

const rate = (numerator: number, denominator: number): ExperimentRateSide => ({ numerator, denominator, rate: denominator ? numerator / denominator : null })
type Counts = { numerator: number; denominator: number }

/** Per owner date (host zone) counts of each rate guardrail over inclusive dates. Stage counters reuse the
 * owner scoreboard (both origins: a context switch reaches the user's and owners' work alike). */
function dailyCounts(db: Database.Database, keys: ExperimentGuardrail[], from: string, to: string): Map<string, Map<string, Counts>> {
  const out = new Map<string, Map<string, Counts>>(keys.map(key => [key, new Map<string, Counts>()]))
  if (to < from || !keys.length) return out
  const add = (key: string, date: string, numerator: number, denominator: number) => {
    const day = out.get(key)?.get(date) ?? { numerator: 0, denominator: 0 }
    day.numerator += numerator; day.denominator += denominator
    out.get(key)?.set(date, day)
  }
  const start = dayStart(from), end = dayEnd(to)
  if (keys.some(key => key === 'stage_failures' || key === 'stage_retries' || key === 'asks' || key === 'task_reworks')) {
    const counters = ownerCounterDays(db, from, to)
    for (const day of [...counters.user, ...counters.owner]) {
      add('stage_failures', day.date, day.stageFailures, day.stageRecords)
      add('stage_retries', day.date, day.stageRetries, day.stageRecords)
      add('asks', day.date, day.asks, day.stageRecords)
      add('task_reworks', day.date, day.taskReworks, day.tasksDone)
    }
  }
  if (out.has('review_rounds')) {
    for (const row of db.prepare("SELECT credited_at, rework_rounds FROM work_units WHERE status = 'credited' AND credited_at >= ? AND credited_at < ?").all(start, end) as Array<{ credited_at: number; rework_rounds: number }>) {
      add('review_rounds', ownerDateOf(row.credited_at), row.rework_rounds, 1)
    }
  }
  if (out.has('chat_asks')) {
    for (const row of db.prepare("SELECT created_at FROM agent_interactions WHERE scope_kind = 'chat-turn' AND created_at >= ? AND created_at < ?").all(start, end) as Array<{ created_at: number }>) add('chat_asks', ownerDateOf(row.created_at), 1, 0)
    for (const row of db.prepare(`SELECT MIN(at) AS at FROM model_requests WHERE depth = 0 AND kind IN ('user_chat','task_chat') AND chat_turn_id IS NOT NULL AND at >= ? AND at < ? GROUP BY chat_turn_id`).all(start, end) as Array<{ at: number }>) add('chat_asks', ownerDateOf(row.at), 0, 1)
  }
  return out
}

/** The owner bets' bar (VERDICT_RULES): >= 20 events (numerator + denominator) and a non-zero
 * denominator per side; regressed = >= 30% relatively worse and >= 2 Poisson standard errors. */
function judgeRate(before: ExperimentRateSide, after: ExperimentRateSide): { sufficient: boolean; regressed: boolean } {
  const sufficient = before.denominator > 0 && after.denominator > 0
    && before.numerator + before.denominator >= VERDICT_RULES.minEvents && after.numerator + after.denominator >= VERDICT_RULES.minEvents
  if (!sufficient) return { sufficient, regressed: false }
  const r1 = before.numerator / before.denominator, r2 = after.numerator / after.denominator
  const se = Math.sqrt(before.numerator / before.denominator ** 2 + after.numerator / after.denominator ** 2)
  const significant = r1 !== r2 && Math.abs(r1 - r2) >= VERDICT_RULES.standardErrors * se
  return { sufficient, regressed: r2 > r1 && (r1 === 0 || (r2 - r1) / r1 >= VERDICT_RULES.relativeChange) && significant }
}

const sum = (days: Map<string, Counts>, from: string, to: string) => {
  let numerator = 0, denominator = 0
  for (const [date, c] of days) if (date >= from && date <= to) { numerator += c.numerator; denominator += c.denominator }
  return rate(numerator, denominator)
}

/**
 * Guardrails of a kept experiment. Dates are whole days in the host zone; the start day (or the watch
 * restart day) is left out. Before: from the day after the last overlapping switch change to the
 * day before the start; when short of events it reaches back day by day (contaminated), at most
 * baselineMaxDays. After: from the day after watchFrom to yesterday.
 */
function evaluateGuardrails(db: Database.Database, exp: ExperimentSubject, baselineFrom: number | null, watchFrom: number, now: number): ExperimentGuardrailEvaluation {
  const startDate = ownerDateOf(exp.startedAt!), beforeTo = shiftDate(startDate, -1)
  const floor = shiftDate(startDate, -EXPERIMENT_RULES.baselineMaxDays)
  const clean = baselineFrom === null ? floor : [shiftDate(ownerDateOf(baselineFrom), 1), floor].sort().reverse()[0]
  const after = { from: shiftDate(ownerDateOf(watchFrom), 1), to: shiftDate(ownerDateOf(now), -1) }
  const beforeDays = dailyCounts(db, exp.guardrails, floor, beforeTo), afterDays = dailyCounts(db, exp.guardrails, after.from, after.to)
  const guardrails: ExperimentGuardrailResult[] = exp.guardrails.map(key => {
    const cls = EXPERIMENT_RULES.guardrailClass[key]
    const a = sum(afterDays.get(key)!, after.from, after.to)
    // Reach back day by day until the before side has enough events.
    let from = clean, b = sum(beforeDays.get(key)!, from, beforeTo)
    while (b.numerator + b.denominator < EXPERIMENT_RULES.minEvents && from > floor) { from = shiftDate(from, -1); b = sum(beforeDays.get(key)!, from, beforeTo) }
    return { key, class: cls, label: RATE_LABELS[key], before: b, after: a, minEvents: EXPERIMENT_RULES.minEvents, beforeFrom: from, contaminated: from < clean, ...judgeRate(b, a) } satisfies ExperimentRateGuardrail
  })
  const named = (cls: ExperimentGuardrailClass) => guardrails.filter(g => g.regressed && g.class === cls).map(describe)
  return { computedAt: now, after, guardrails, allSufficient: guardrails.every(g => g.sufficient), hardRegressed: named('hard'), softRegressed: named('soft') }
}

const num = (value: number | null, digits: number) => value === null ? 'n/a' : value.toFixed(digits)
/** A guardrail with its numbers, for reasons and notices. */
function describe(g: ExperimentGuardrailResult): string {
  return `${g.key} ${num(g.before.rate, 3)} (${g.before.numerator}/${g.before.denominator}) -> ${num(g.after.rate, 3)} (${g.after.numerator}/${g.after.denominator})`
}

return { EXPERIMENT_RULES, SCOPE_KINDS, DEFAULT_GUARDRAILS, inputMoments, compareGroups, primaryResult, evaluatePrimary, judgeRate, evaluateGuardrails, describe }
}
