/** Exact request tokens vs. delivered work. Prices and quota are never inputs. */
import { columns, cte, queries, horizon } from '../report-plan.json'
import { wasm } from '../policy-wasm.json'

import type { EfficiencyReportHost } from '@atelier-main/efficiency-report-host'
import type { WorkflowTier } from '@atelier-shared/workflow-tiers'
import type { EfficiencyDays, EfficiencyDimension, EfficiencyGroup, EfficiencyReport, EfficiencyReportInput, EfficiencyStep, EfficiencyStepCell, ModelTokens, TokenCounts, UsageKind } from '@atelier-shared/contracts/efficiency'

// The extension adds calibration to the host's exact-token contract.
// A view can still receive a report from before calibration was available.
export type Report = EfficiencyReport & { calibration?: Calibration }
export interface CalibrationRow {
  taskId: string
  title: string
  points: number
  calibratedPoints: number
  samples: number
  expected: number
  actual: number
  excess: number
  rework: number
  retry: number
  unclassified: number
  step: string | null
  stepTokens: number
}
export interface DeliveryDay { at: number; points: number; tokens: number; tasks: number; perPoint: number | null }
export interface Calibration {
  eligible: number
  evaluated: number
  actual: number
  expected: number
  baselineWape: number | null
  wape: number | null
  overruns: number
  activeOverruns: number
  activeEvaluated: number
  rows: CalibrationRow[]
  active: CalibrationRow[]
  trend: DeliveryDay[]
}

interface Engine {
  report_days(days: number): EfficiencyDays
  record_detail(slot: number, rework: number, retry: number, unknown: number, cost: number): boolean
  details(): number
  report_ratios(headline: number, tasks: number, points: number, v2: number, v2Headline: number, rework: number,
    retry: number, unclassified: number, overhead: number, window: number): number
  run_weight(model: number, input: number, cache: number, output: number): number
  weight_estimated(model: number, input: number, cache: number): number
  delivery_usage(task: number, lane: number, model: number, requests: number, input: number, write: number,
    cached: number, output: number, reasoning: number, headline: number): boolean
  delivery_task(task: number, points: number, tier: number, project: number): boolean
  step_usage(record: number, model: number, subagent: number, retry: number, requests: number, input: number,
    write: number, cached: number, output: number, reasoning: number, headline: number): boolean
  assignment(task: number, node: number, record: number, visit: number, vector: number): void
  profile(task: number, node: number, vector: number): void
  saved_vector(task: number, node: number, record: number, visit: number): number
  remember_vector(task: number, saved: number, complexity: number, workload: number, present: number): number
  step_attempt(record: number, workflow: number, node: number, visit: number, task: number,
    slot: number, redo: number, retained: number, rejections: number): number
  window_order(count: number): number
  window_usage(kind: number, task: boolean, requests: number, input: number, write: number,
    cached: number, output: number, reasoning: number, headline: number): void
  begin_pacing(start: number, end: number, cap: number): boolean
  pace_sample(at: number, used: number, reset: number, gain: number): void
  pace_work(bucket: number, tokens: number, points: number): void
  sample(id: number, project: number, workflow: number, points: number, created: number, assessed: number,
    credited: number, last: number, actual: number, effort: number, uncertainty: number, scope: number, verification: number): boolean
  begin_trend(days: number, to: number): boolean
  delivery_day(at: number, points: number, tokens: number): void
  memory: WebAssembly.Memory
  reserve(length: number): number
  evaluate(method: number): number
  output(): number
  fallback_total(total: number, from: number, to: number, at: number, input: number, cached: number, output: number): number
  rank_run(model: number, input: number, cache: number, output: number, at: number, account: number, group: number): number
}

const moduleBytes = new WebAssembly.Module(Buffer.from(wasm, 'base64'))

const createGuest = () => new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
// Every streaming operation owns its guest, including on nested reads and errors.
export function stream<T>(method: number, feed: (guest: Engine) => void): T {
  const guest = createGuest()
  feed(guest)
  return result<T>(guest, method)
}

type WindowSummary = [number, Array<[number, boolean, number[], number]>, number]
function result<T>(guest: Engine, method: number): T {
  const size = guest.evaluate(method)
  if (!size) throw new Error('Invalid usage records')
  return JSON.parse(Buffer.from(guest.memory.buffer, guest.output(), size).toString('utf8'))
}

// Only pure numeric exports are shared. Streaming reports keep private guests.
let weights: Engine | undefined
export function measureWeight(model: number, input: number, cache: number, output: number) {
  const { run_weight, weight_estimated } = weights ??= createGuest()
  const cost = run_weight(model, input, cache, output)
  // Preserve the old JSON bridge's representation of non-finite results.
  return { weight: Number.isFinite(cost) ? cost : null, estimated: !!weight_estimated(model, input, cache) }
}

export interface Sample {
  effort?: number; uncertainty?: number; scope?: number; verification?: number
  id: string
  project: string | null
  workflow: string | null
  points: number
  created: number
  assessed: number | null
  credited: number | null
  lastAt: number
  actual: number
}
type RawRow = Pick<CalibrationRow, 'points' | 'calibratedPoints' | 'samples' | 'expected' | 'actual' | 'excess'> & { taskId: number }
type RawReport = Omit<Calibration, 'rows' | 'active' | 'trend' | 'eligible'> & { rows: RawRow[]; active: RawRow[] }

// Rust filters the rows as they arrive. Remap the accepted samples to
// locale order after the cursor closes, without buffering the input objects.
export function calibrate(samples: Iterable<Sample>, from: number, to: number, eligible: number): Calibration {
  const guest = createGuest(), ids = new Map<string, number>(), keys = new Map<string | null, number>()
  const score = (x?: number) => typeof x === 'number' ? x : NaN
  for (const s of samples) {
    // Keep the original task insertion order for stable locale ties. Project
    // and workflow labels are only used for equality, so reserve tentative
    // slots and commit them only when Rust accepts this observation.
    const { project, workflow } = s
    const id = ids.get(s.id) ?? ids.size
    if (id === ids.size) ids.set(s.id, id)
    const p = keys.get(project) ?? keys.size
    const w = project === workflow ? p : keys.get(workflow) ?? keys.size + Number(p === keys.size)
    if (!guest.sample(id, p, w, s.points, s.created, s.assessed ?? NaN, s.credited ?? NaN, s.lastAt, s.actual,
      score(s.effort), score(s.uncertainty), score(s.scope), score(s.verification))) continue
    if (p === keys.size) keys.set(project, p)
    if (w === keys.size) keys.set(workflow, w)
  }
  const names = Array.from(ids.keys()).sort((a, b) => a.localeCompare(b))
  const size = 16 + 4 * names.length
  if (size > 0x7fffffff) throw new RangeError('Usage history exceeds the Wasm address space')
  const p = guest.reserve(size), data = new DataView(guest.memory.buffer, p, size)
  data.setFloat64(0, from, true)
  data.setFloat64(8, to, true)
  names.forEach((name, i) => data.setUint32(16 + 4 * ids.get(name)!, i, true))
  const report = result<RawReport>(guest, 4)
  const hydrate = ({ taskId, ...row }: RawRow): CalibrationRow => ({
    ...row, taskId: names[taskId], title: '', rework: 0, retry: 0, unclassified: 0, step: null, stepTokens: 0
  })
  return { ...report, eligible, rows: report.rows.map(hydrate), active: report.active.map(hydrate), trend: [] }
}

export interface LiveDelivery { at: number; points: number; tokens: number }
export function deliveryTrend(live: Iterable<LiveDelivery>, days: number, to: number): DeliveryDay[] {
  return stream(5, guest => {
    if (!guest.begin_trend(days, to)) throw new Error('Invalid usage records')
    for (const row of live) guest.delivery_day(row.at, row.points, row.tokens)
  })
}

export const DAY = horizon.day
const LABELS: Record<UsageKind, string> = { stage: '階段', subagent: '子代理', task_chat: '任務對話', user_chat: '對話', helper: '輔助呼叫', schedule: '排程', owner: 'Owner' }
const LANES: Record<string, string> = { claude: 'Claude', codex1: 'Codex 1', codex2: 'Codex 2' }
const TIERS: Record<WorkflowTier | 'other', string> = { small: '小型', medium: '中型', large: '大型／前端', other: '其他 workflow' }
// Materialize each displayed group once, without per-field entry arrays.
function counts([requests, uncachedInput, cacheWrite, cachedInput, output, reasoning, headline]: number[]): TokenCounts {
  return { requests, uncachedInput, cacheWrite, cachedInput, output, reasoning, headline }
}
function tokens(row: Partial<TokenCounts>): TokenCounts {
  return {
    requests: Number(row.requests ?? 0), uncachedInput: Number(row.uncachedInput ?? 0),
    cacheWrite: Number(row.cacheWrite ?? 0), cachedInput: Number(row.cachedInput ?? 0),
    output: Number(row.output ?? 0), reasoning: Number(row.reasoning ?? 0), headline: Number(row.headline ?? 0)
  }
}
// Numeric ids follow the Rust window counters. Keep labels on the host.
const windowKinds: UsageKind[] = ['stage', 'subagent', 'task_chat', 'user_chat', 'helper', 'schedule', 'owner']
const modelKey = (runtime: string, model: string, effort: string | null) => JSON.stringify([runtime, model, effort])


export function buildTokenEfficiencyReport(host: EfficiencyReportHost, input: EfficiencyReportInput, now: number): EfficiencyReport & { calibration: Calibration } {
  const read = host.reportReads()
  const projection = createGuest()
  const days = projection.report_days(typeof input.days === 'number' ? input.days : NaN)
  const from = now - days * DAY, to = now
  // SQLite parses this JSON in every statement: send only the columns the ledger reads.
  // Keep every eligible request for task joins, even outside the coverage
  // interval. Encode bounded tuples in the same order as the SQL projection
  // without repeating keys or retaining a full history of attributed objects.
  type Fallback = ReturnType<typeof read.fallbackLedger>[number]
  function ledger() {
    const source: typeof read & { fallbackEntries?(): Iterable<Fallback> } = read
    const chunks: string[] = [], batch: unknown[][] = []
    const append = () => {
      chunks.push(JSON.stringify(batch, columns).slice(1, -1))
      batch.length = 0
    }
    const count = projection.fallback_total
    let total = 0
    for (const row of source.fallbackEntries?.() ?? source.fallbackLedger()) {
      total = count(total, from, to, Number(row.at), Number(row.input_tokens), Number(row.cached_input_tokens), Number(row.output_tokens))
      batch.push(columns.map(key => row[key as keyof Fallback]))
      if (batch.length === 128) append()
    }
    if (batch.length) append()
    return { total, json: '[' + chunks.join(',') + ']' }
  }
  const { total: runTotalTokens, json: fallback } = ledger()
  const params = { fallback, from, to }
  // Older hosts expose only all(). Defer even that call until its
  // consumer runs, so different source arrays never have to overlap.
  function* entries<T>(sql: string, extra?: Record<string, unknown>): Generator<T> {
    const source: { iterate?<R>(query: string, args: unknown[]): Iterable<R> } & typeof read = read
    const query = cte + (sql.startsWith(',') ? '' : ' ') + sql
    const args = [extra ? { ...params, ...extra } : params]
    yield* source.iterate ? source.iterate<T>(query, args) : read.all<T>(query, args)
  }
  const assessments = new Map<string, string>()
  const tasks = entries<{ id: string; assessment: string | null; points: number; projectId: string | null; projectName: string | null; workflowName: string | null; forkedFromName: string | null }>(queries.tasks)
  // Aggregate requests in SQLite; JS only receives task/model/step groups, never individual requests.
  type Part = TokenCounts & { taskId: string; lane: string; runtime: string; model: string; effort: string | null }
  const parts = entries<Part>(queries.parts)
  const labels = { ...LANES, ...host.accountLabels() }
  const modelLabels = new Map<number, Omit<ModelTokens, 'tokens'>>()
  const metadata: Array<Pick<EfficiencyGroup, 'dimension' | 'key' | 'label'>> = []
  const ids = new Map<EfficiencyDimension, Map<string, number>>()
  function bucket(dimension: EfficiencyDimension, key: string, label: string) {
    let map = ids.get(dimension)
    if (!map) ids.set(dimension, map = new Map())
    let id = map.get(key)
    if (id === undefined) { id = metadata.length; metadata.push({ dimension, key, label }); map.set(key, id) }
    return id
  }
  // Slots 0 and 1 receive the credit for tasks without headline tokens.
  bucket('lane', 'unknown', '未知')
  bucket('model', 'unknown', '未知')
  type Delivery = { tasks: number; models: Record<number, number[]>; totals: number[]; points: number
    groups: Array<[number, number, number, number[], number, number | null, boolean]> }
  const delivered = stream<Delivery>(6, engine => {
    const costs = new Map<string, number>()
    for (const p of parts) {
      let id = costs.get(p.taskId)
      if (id === undefined) { id = costs.size; costs.set(p.taskId, id) }
      const lane = bucket('lane', p.lane, labels[p.lane] ?? '未知')
      const model = bucket('model', modelKey(p.runtime, p.model, p.effort), p.model + (p.effort ? ' · ' + p.effort : ''))
      if (!modelLabels.has(model)) modelLabels.set(model, { runtime: p.runtime, model: p.model, effort: p.effort })
      if (!engine.delivery_usage(id, lane, model, p.requests, p.uncachedInput, p.cacheWrite, p.cachedInput,
        p.output, p.reasoning, p.headline)) throw Error('Invalid delivery usage')
    }
    // Only the assessment may be needed by later attempts. Drop full task
    // metadata as soon as Rust has assigned credit to the display groups.
    for (const task of tasks) {
      if (task.assessment != null) assessments.set(task.id, task.assessment)
      else assessments.delete(task.id)
      const tier = host.tierForWorkflow(task.workflowName, task.forkedFromName)
      if (!engine.delivery_task((costs.get(task.id) ?? -1) + 1, task.points,
        bucket('tier', tier, TIERS[tier]), bucket('project', task.projectId ?? 'none', task.projectName ?? '未分專案'))) {
        throw Error('Invalid delivery record')
      }
    }
  })
  const taskModels = Array.from(modelLabels, ([id, model]) => ({ ...model, tokens: counts(delivered.models[id]) }))
  const totals = counts(delivered.totals), creditedPoints = delivered.points
  const groups: EfficiencyGroup[] = delivered.groups.map(([id, tasks, points, values, headlinePerTask, pointsPerMTok, thin]) =>
    ({ ...metadata[id], tasks, points, tokens: counts(values), headlinePerTask, pointsPerMTok, thin }))
  // A missing historical visit is unknown, never evidence that the work was a
  // first pass. New requests retain the live classification before deletion.
  // The host owns the rework and guarded-emission predicates. Callback
  // substitution keeps dollar signs literal and does not reparse the predicate.
  const visit = host.reworkVisitSql
  const withVisit = (query: string) => query.replaceAll('__VISIT__', () => visit)
  const shares = read.one<{ rework: number; retry: number; unclassified: number }>(cte + ' ' + withVisit(queries.shares), [params])!
  type RecordRow = { taskId: string; id: string; nodeId: string; visitKey: string; rework: number | null; workflowId: string; workflowName: string; nodeName: string; runtime: string; retained: number }
  const records = entries<RecordRow>(withVisit(queries.records))
  const recordUsage = entries<Part & { stageRecordId: string; subagent: number; retry: number }>(queries.usage)
  const emissions = new Map<string, number>()
  const guarded = queries.emissions.replace('__EMISSION__', () => host.guardedEmissionSql)
  for (const row of entries<{ nodeId: string; rejections: number }>(guarded)) emissions.set(row.nodeId, row.rejections)
  // A cursor may recycle its row and the classifier can reuse its result.
  // Only copy the labels the numeric report will reference.
  const identity = ({ workflowId, workflowName, nodeId, nodeName }: RecordRow) => ({ workflowId, workflowName, nodeId, nodeName })
  const stepMeta: Array<ReturnType<typeof identity> & { runtime: string }> = []
  const cellMeta: Array<ReturnType<typeof identity>> = []
  const modelMeta: Array<Pick<Part, 'runtime' | 'model' | 'effort'>> = []
  const intern = (map: Map<string, number>, key: string) => {
    const found = map.get(key)
    if (found !== undefined) return found
    map.set(key, map.size)
    return map.size - 1
  }
  type Totals = { thin: boolean; visits: number; perVisit: number[]; reworkTokenShare: number; retryTokenShare: number }
  type Summary = {
    steps: Array<Totals & { slot: number; attempts: number; rejectionRate: number | null; subagentShare: number; reworkShare: number | null
      unclassifiedTokenShare: number; models: Array<[number, number[]]> }>
    cells: Array<Totals & Pick<EfficiencyStepCell, 'complexity' | 'workload' | 'tasks'>>
    coverage: EfficiencyReport['stepCellCoverage']
  }
  const summary = stream<Summary>(7, engine => {
    // Composite joins and first-seen groups are local to this Rust report.
    // Atom zero denotes absence. Host text, including malformed vectors, stays opaque.
    const atoms = new Map<string, number>(), savedIds = new Map<string, number>(), values: string[] = []
    const atom = (key: string) => intern(atoms, key) + 1
    const vectorId = (cell: string) => {
      if (cell == null) return 0
      const id = intern(savedIds, cell)
      if (id === values.length) values.push(cell)
      return id + 1
    }
    for (const a of entries<{ taskId: string; nodeId: string; recordId: string; visitId: string; cell: string }>(queries.assignments)) {
      engine.assignment(atom(a.taskId), atom(a.nodeId), atom(a.recordId), atom(a.visitId), vectorId(a.cell))
    }
    for (const p of entries<{ taskId: string; nodeId: string; cell: string }>(queries.profiles))
      engine.profile(atom(p.taskId), atom(p.nodeId), vectorId(p.cell))
    // The ordinal table has frozen the assignment lookup. Retain text
    // only until the first classification of each saved vector.
    savedIds.clear()
    const recordIds = new Map<string, number>(), modelsSeen = new Map<string, number>()
    for (const p of recordUsage) {
      const model = intern(modelsSeen, modelKey(p.runtime, p.model, p.effort))
      if (model === modelMeta.length) modelMeta.push({ runtime: p.runtime, model: p.model, effort: p.effort })
      if (!engine.step_usage(intern(recordIds, p.stageRecordId), model, p.subagent, p.retry, p.requests, p.uncachedInput,
        p.cacheWrite, p.cachedInput, p.output, p.reasoning, p.headline)) throw Error('Invalid step usage')
    }
    modelsSeen.clear()
    for (const row of records) {
      const task = atom(row.taskId), node = atom(row.nodeId), visit = atom(row.visitKey)
      const request = engine.saved_vector(task, node, (atoms.get(row.id) ?? -1) + 1, visit)
      let slot = -request
      if (request >= 0) {
        const cell = host.selectedCell(values[request - 1], assessments.get(row.taskId) ?? null)
        const present = Number(cell?.complexity != null) + 2 * Number(cell?.workload != null)
        slot = engine.remember_vector(task, request, cell?.complexity ?? 0, cell?.workload ?? 0, present)
        if (request) values[request - 1] = ''
      }
      const labels = engine.step_attempt((recordIds.get(row.id) ?? -1) + 1, atom(row.workflowId), node, visit, task,
        slot, row.rework ?? -1, row.retained, emissions.get(row.nodeId) ?? NaN)
      if (!labels) throw Error('Invalid step attempt')
      if (labels & 2) stepMeta.push({ ...identity(row), runtime: row.runtime })
      if (labels & 4) cellMeta.push(identity(row))
    }
    assessments.clear()
    emissions.clear()
  })
  const steps: EfficiencyStep[] = summary.steps.map(({ slot, thin, perVisit, models, ...stats }) => ({
    ...stepMeta[slot], ...stats, tokensPerVisit: counts(perVisit),
    models: models.map(([id, totals]) => ({ ...modelMeta[id], tokens: counts(totals) })), thin
  }))
  const stepCells: EfficiencyStepCell[] = summary.cells.map(({ thin, perVisit, ...stats }, i) => ({
    ...cellMeta[i], ...stats, tokensPerVisit: counts(perVisit), thin
  }))
  const stepCellCoverage = summary.coverage
  // Keep the guest and source order private to this projection. Only display
  // rows survive while the host reads coverage, calibration and trends.
  function summarizeWindow() {
    const overheadRows: EfficiencyReport['overhead'] = []
    const window = createGuest()
    for (const r of entries<TokenCounts & { kind: UsageKind; task: number; label: string }>(queries.window)) {
      window.window_usage(windowKinds.indexOf(r.kind), !!r.task, r.requests ?? 0, r.uncachedInput ?? 0,
        r.cacheWrite ?? 0, r.cachedInput ?? 0, r.output ?? 0, r.reasoning ?? 0, r.headline ?? 0)
      if (!r.task) overheadRows.push({ kind: r.kind, label: r.kind === 'helper' ? r.label : LABELS[r.kind], tokens: tokens(r), share: 0 })
    }
    const [windowHeadline, buckets, overheadHeadline] = result<WindowSummary>(window, 8)
    const kinds: EfficiencyReport['kinds'] = buckets.map(([id, task, values, share]) => {
      const kind = windowKinds[id]
      return { kind, label: LABELS[kind], task, tokens: counts(values), share }
    })
    // Read the Rust permutation in place. No further calls may grow this
    // guest's memory until the host has consumed the borrowed view.
    const ptr = window.window_order(overheadRows.length)
    if (!ptr) throw new Error('Invalid usage records')
    const order = new Float64Array(window.memory.buffer, ptr, 2 * overheadRows.length)
    const overhead = overheadRows.map((_, i) => {
      const row = overheadRows[order[2 * i]], share = order[2 * i + 1]
      row.share = Number.isFinite(share) ? share : null! // JSON compatibility for invalid legacy counters
      return row
    })
    return { windowHeadline, overheadHeadline, kinds, overhead }
  }
  const { windowHeadline, overheadHeadline, kinds, overhead } = summarizeWindow()
  const models: EfficiencyReport['models'] = []
  for (const r of entries<Part>(queries.models)) {
    models.push({ runtime: r.runtime, model: r.model, effort: r.effort, tokens: tokens(r) })
  }
  const coverage = host.ledgerCoverage(from, to)
  coverage.runTotalTokens = runTotalTokens
  const scored = read.one<{ n: number; scored: number }>(queries.scored, [from, to])!
  coverage.deliveredTasks = scored.n
  coverage.deliveredTasksScored = scored.scored
  // v2 points: tasks that went live in the window at the current judge version, at their net credit
  // (a parent less what its children are credited). A covered duplicate spent tokens on work another
  // task is credited for, so its tokens count and its points are 0.
  const v2 = read.one<{ points: number; headline: number }>(cte + queries.v2,
    [{ ...params, v2: host.workPointsVersion }])!
  const calibration = calibrate(entries<Sample>(queries.samples, { history: to - horizon.history, oldest: to - horizon.oldest }), from, to, delivered.tasks)
  const rows = [...calibration.rows, ...calibration.active]
  if (rows.length) {
    const selected = new Map<string, number>()
    rows.forEach((row, i) => selected.set(row.taskId, i))
    type Breakdown = { id: string; title: string; step: string | null; cost: number; rework: number; retry: number; unknown: number }
    for (const part of entries<Breakdown>(withVisit(queries.breakdown), { ids: JSON.stringify([...selected.keys()]) })) {
      const slot = selected.get(part.id)
      if (slot === undefined) throw new Error('Unexpected calibration task')
      const row = rows[slot]
      row.title = part.title
      if (projection.record_detail(slot, part.rework, part.retry, part.unknown, part.step ? part.cost : 0)) row.step = part.step
    }
    const values = new Float64Array(projection.memory.buffer, projection.details(), 4 * rows.length)
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      row.rework = values[4*i]
      row.retry = values[4*i + 1]
      row.unclassified = values[4*i + 2]
      row.stepTokens = values[4*i + 3]
    }
  }
  calibration.trend = deliveryTrend(entries<LiveDelivery>(queries.deliveries, { version: host.workPointsVersion, start: from - horizon.lead }), days, to)
  const address = projection.report_ratios(totals.headline, delivered.tasks, creditedPoints, v2.points, v2.headline,
    shares.rework, shares.retry, shares.unclassified, overheadHeadline, windowHeadline)
  const rates = new Float64Array(projection.memory.buffer, address, 8)
  const rate = (slot: number) => Number.isNaN(rates[slot]) ? null : rates[slot]
  return { days, from, to, calibration,
    totals: { tasksDelivered: delivered.tasks, creditedPoints, tokens: totals, headlinePerTask: rate(0), pointsPerMTok: rate(1),
      pointsV2: v2.points, pointsV2PerMTok: rate(2), firstPassShare: rates[3], reworkTokenShare: rates[4],
      retryTokenShare: rates[5], unclassifiedTokenShare: rates[6], overheadTokenShare: rate(7), models: taskModels },
    groups, steps, stepCells, stepCellCoverage, kinds, overhead, models, coverage }
}
