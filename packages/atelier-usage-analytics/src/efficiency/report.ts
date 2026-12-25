/// <reference types="vite/client" />
/** Exact request tokens vs. delivered work. Prices and quota are never inputs. */
import sampleSql from './samples.sql?raw'
import breakdownSql from './breakdown.sql?raw'
import deliveriesSql from './deliveries.sql?raw'
import { wasm } from '../policy-wasm.json'

import type { Calibration, CalibrationRow, DeliveryDay } from '../../view/efficiency/contracts'
import type { EfficiencyReportHost } from '@atelier-main/efficiency-report-host'
import type { WorkflowTier } from '@atelier-shared/workflow-tiers'
import type { EfficiencyDays, EfficiencyDimension, EfficiencyGroup, EfficiencyReport, EfficiencyReportInput, EfficiencyStep, EfficiencyStepCell, ModelTokens, TokenCounts, UsageKind } from '@atelier-shared/contracts/efficiency'

interface Engine {
  delivery_usage(task: number, lane: number, model: number, requests: number, input: number, write: number,
    cached: number, output: number, reasoning: number, headline: number): boolean
  delivery_task(task: number, points: number, tier: number, project: number): boolean
  step_usage(record: number, model: number, subagent: number, retry: number, requests: number, input: number,
    write: number, cached: number, output: number, reasoning: number, headline: number): boolean
  step_attempt(record: number, step: number, cell: number, visit: number, task: number,
    redo: number, retained: number, known: number): boolean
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

type WindowSummary = [number, Array<[number, boolean, number[], number]>]
function result<T>(guest: Engine, method: number): T {
  const size = guest.evaluate(method)
  if (!size) throw new Error('Invalid usage records')
  return JSON.parse(Buffer.from(guest.memory.buffer, guest.output(), size).toString('utf8'))
}

let instance: Engine | undefined
export function evaluate<T>(method: number, capacity: number, write: (put: (n: number) => void) => void): T {
  // The writer can call a host labeler or classifier which itself needs the
  // module. Only idle instances may be reused during these nested calls.
  const guest = instance ?? createGuest()
  instance = undefined
  const bytes = capacity * 8
  if (bytes > 0x7fffffff) throw new RangeError('Usage history exceeds the Wasm address space')
  const pointer = guest.reserve(bytes)
  const data = new DataView(guest.memory.buffer, pointer, bytes)
  let offset = 0
  write(value => { data.setFloat64(offset, value, true); offset += 8 })
  if (offset < bytes) guest.reserve(offset)
  const value = result<T>(guest, method)
  if (guest.memory.buffer.byteLength <= 8 * 1024 * 1024) instance = guest
  return value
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
type Prediction = Pick<CalibrationRow, 'expected' | 'calibratedPoints' | 'samples'> & { baseline: number }
type RawRow = Pick<CalibrationRow, 'points' | 'calibratedPoints' | 'samples' | 'expected' | 'actual' | 'excess'> & { taskId: number }
type RawReport = Omit<Calibration, 'rows' | 'active' | 'trend' | 'eligible'> & { rows: RawRow[]; active: RawRow[] }

// Rust filters the rows as they arrive. Remap the accepted samples to
// locale order after the cursor closes, without buffering the input objects.
function observations(rows: Iterable<Sample>, from: number, to: number, task?: Sample) {
  const guest = createGuest(), ids = new Map<string, number>(), keys = new Map<string | null, number>()
  function intern<T>(map: Map<T, number>, key: T) {
    if (!map.has(key)) map.set(key, map.size)
    return map.get(key)!
  }
  const score = (x?: number) => typeof x === 'number' ? x : NaN
  const push = (s: Sample) => guest.sample(intern(ids, s.id), intern(keys, s.project), intern(keys, s.workflow),
    s.points, s.created, s.assessed ?? NaN, s.credited ?? NaN, s.lastAt, s.actual,
    score(s.effort), score(s.uncertainty), score(s.scope), score(s.verification))
  const valid = !task || push(task)
  for (const row of rows) push(row)
  const names = Array.from(ids.keys()).sort((a, b) => a.localeCompare(b))
  const size = 16 + 4 * names.length
  if (size > 0x7fffffff) throw new RangeError('Usage history exceeds the Wasm address space')
  const p = guest.reserve(size), data = new DataView(guest.memory.buffer, p, size)
  data.setFloat64(0, from, true)
  data.setFloat64(8, to, true)
  names.forEach((name, i) => data.setUint32(16 + 4 * ids.get(name)!, i, true))
  return { guest, names, valid }
}

export function forecast(task: Sample, history: Iterable<Sample>) {
  const { guest, valid } = observations(history, 0, 0, task)
  return valid ? result<Prediction | null>(guest, 3) : null
}

export function calibrate(samples: Iterable<Sample>, from: number, to: number, eligible: number): Calibration {
  const { guest, names } = observations(samples, from, to)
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

export const DAY = 86_400_000
const THIN = 5
const LABELS: Record<UsageKind, string> = { stage: '階段', subagent: '子代理', task_chat: '任務對話', user_chat: '對話', helper: '輔助呼叫', schedule: '排程', owner: 'Owner' }
const LANES: Record<string, string> = { claude: 'Claude', codex1: 'Codex 1', codex2: 'Codex 2' }
const TIERS: Record<WorkflowTier | 'other', string> = { small: '小型', medium: '中型', large: '大型／前端', other: '其他 workflow' }
const ratio = (a: number, b: number) => b > 0 ? a / b : null
const TASK_KIND = "(kind IN ('stage','task_chat') OR (kind = 'subagent' AND parent_kind IN ('stage','subagent','task_chat')))"
const TOKEN_SUM = `COUNT(*) AS requests, COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)),0) AS uncachedInput,
  COALESCE(SUM(cache_write_tokens),0) AS cacheWrite, COALESCE(SUM(cached_input_tokens),0) AS cachedInput,
  COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(reasoning_tokens),0) AS reasoning,
  COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)+output_tokens),0) AS headline`
const COUNTS = ['requests', 'uncachedInput', 'cacheWrite', 'cachedInput', 'output', 'reasoning', 'headline'] as const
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
  const days: EfficiencyDays = input.days === 7 || input.days === 30 ? input.days : 14
  const from = now - days * DAY, to = now
  const columns = ['runtime','model','reasoning_effort','lane','at','input_tokens','cached_input_tokens','cache_write_tokens','output_tokens','reasoning_tokens',
    'kind','parent_kind','task_id','stage_record_id','visit_id','node_id','attempt','is_rework','helper_purpose']
  // task_ledger filters each branch itself, so SQLite reads delivered tasks' requests by index
  // instead of materializing every request when a statement refers to it twice.
  const cte = `WITH fallback_ledger AS (SELECT ${columns.map(k => `json_extract(value,'$.${k}') AS ${k}`).join(',')} FROM json_each(@fallback)),
    ledger AS (SELECT ${columns.join(',')} FROM model_requests UNION ALL SELECT * FROM fallback_ledger),
    delivered AS (SELECT task_id FROM work_units WHERE status='credited' AND credited_at>=@from AND credited_at<=@to),
    task_ledger AS (SELECT ${columns.join(',')} FROM model_requests WHERE task_id IN (SELECT task_id FROM delivered) AND ${TASK_KIND}
      UNION ALL SELECT * FROM fallback_ledger WHERE task_id IN (SELECT task_id FROM delivered) AND ${TASK_KIND})`
  // SQLite parses this JSON in every statement: send only the columns the ledger reads.
  // Keep every eligible request for task joins, even outside the coverage
  // interval. Encode bounded batches so SQLite receives the exact same array
  // without retaining a full history of attributed objects in the report.
  type Fallback = ReturnType<typeof read.fallbackLedger>[number]
  function ledger() {
    const source: typeof read & { fallbackEntries?(): Iterable<Fallback> } = read
    const chunks: string[] = [], batch: Fallback[] = []
    const append = () => {
      chunks.push(JSON.stringify(batch, columns).slice(1, -1))
      batch.length = 0
    }
    const count = createGuest().fallback_total
    let total = 0
    for (const row of source.fallbackEntries?.() ?? source.fallbackLedger()) {
      total = count(total, from, to, Number(row.at), Number(row.input_tokens), Number(row.cached_input_tokens), Number(row.output_tokens))
      batch.push(row)
      if (batch.length === 128) append()
    }
    if (batch.length) append()
    return { total, json: '[' + chunks.join(',') + ']' }
  }
  const { total: runTotalTokens, json: fallback } = ledger()
  const params = { fallback, from, to }
  const all = <T>(sql: string): T[] => read.all<T>(`${cte} ${sql}`, [params])
  // Older hosts expose only all(). Defer even that call until its
  // consumer runs, so different source arrays never have to overlap.
  function* entries<T>(sql: string, extra?: Record<string, unknown>): Generator<T> {
    const source: { iterate?<R>(query: string, args: unknown[]): Iterable<R> } & typeof read = read
    const query = extra ? cte + sql : `${cte} ${sql}`
    const args = [extra ? { ...params, ...extra } : params]
    yield* source.iterate ? source.iterate<T>(query, args) : read.all<T>(query, args)
  }
  const one = <T>(sql: string): T => read.one<T>(`${cte} ${sql}`, [params])!
  const tasks = all<{ id: string; assessment: string | null; points: number; projectId: string | null; projectName: string | null; workflowName: string | null; forkedFromName: string | null }>(`SELECT d.task_id AS id, t.complexity AS assessment, COALESCE(w.credited_points,0) AS points,
    t.project_id AS projectId,p.name AS projectName,wf.name AS workflowName,f.name AS forkedFromName
    FROM delivered d JOIN work_units w ON w.task_id=d.task_id LEFT JOIN tasks t ON t.id=d.task_id
    LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN workflows wf ON wf.id=t.workflow_id LEFT JOIN workflows f ON f.id=wf.forked_from_workflow_id`)
  // Aggregate requests in SQLite; JS only receives task/model/step groups, never individual requests.
  type Part = TokenCounts & { taskId: string; lane: string; runtime: string; model: string; effort: string | null }
  const parts = entries<Part>(`SELECT task_id AS taskId, CASE WHEN lane IN ('codex1','codex2','claude') OR lane GLOB 'codex-*' OR lane GLOB 'claude-*' THEN lane ELSE 'unknown' END AS lane,
    COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM}
    FROM task_ledger GROUP BY task_id,lane,runtime,model,reasoning_effort`)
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
  type Delivery = { models?: Record<number, number[]>; totals: number[]; points: number; order: number[][]
    buckets: Array<{ tasks: number; points: number; tokens: number[] }> }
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
    for (const task of tasks) {
      const tier = host.tierForWorkflow(task.workflowName, task.forkedFromName)
      if (!engine.delivery_task((costs.get(task.id) ?? -1) + 1, task.points,
        bucket('tier', tier, TIERS[tier]), bucket('project', task.projectId ?? 'none', task.projectName ?? '未分專案'))) {
        throw Error('Invalid delivery record')
      }
    }
  })
  const counts = (values: number[]) => Object.fromEntries(COUNTS.map((key, i) => [key, values[i]])) as unknown as TokenCounts
  const taskModels = Array.from(modelLabels, ([id, model]) => ({ ...model, tokens: counts(delivered.models![id]) }))
  const totals = counts(delivered.totals), creditedPoints = delivered.points
  const groups: EfficiencyGroup[] = delivered.order.flat().map(id => {
    const group = delivered.buckets[id], tokens = counts(group.tokens)
    return { ...metadata[id], tasks: group.tasks, points: group.points, tokens,
      headlinePerTask: ratio(tokens.headline, group.tasks), pointsPerMTok: ratio(group.points, tokens.headline / 1e6), thin: group.tasks < THIN }
  })
  groups.sort((a,b)=>Number(a.thin)-Number(b.thin)||(b.pointsPerMTok ?? -1)-(a.pointsPerMTok ?? -1))
  // A missing historical visit is unknown, never evidence that the work was a
  // first pass. New requests retain the live classification before deletion.
  const rework = `COALESCE(l.is_rework,(SELECT CASE WHEN ${host.reworkVisitSql} THEN 1 ELSE 0 END FROM task_node_visits v WHERE v.id=l.visit_id),
    CASE WHEN l.visit_id IS NULL AND (l.kind='task_chat' OR (l.kind='subagent' AND l.parent_kind='task_chat')) THEN 0 END)`
  const shares = one<{ rework: number; retry: number; unclassified: number }>(`SELECT COALESCE(SUM(CASE WHEN (${rework})=1 THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END),0) AS rework,
    COALESCE(SUM(CASE WHEN attempt>1 AND (${rework})=0 THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END),0) AS retry,
    COALESCE(SUM(CASE WHEN (${rework}) IS NULL THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END),0) AS unclassified FROM task_ledger l`)
  type RecordRow = { taskId: string; id: string; nodeId: string; visitKey: string; rework: number | null; workflowId: string; workflowName: string; nodeName: string; runtime: string; retained: number }
  const records = entries<RecordRow>(`SELECT r.task_id AS taskId,r.id,r.node_id AS nodeId,COALESCE(r.visit_id,r.id) AS visitKey,
    COALESCE((SELECT MAX(l.is_rework) FROM task_ledger l WHERE l.stage_record_id=r.id),
      CASE WHEN v.id IS NOT NULL THEN CASE WHEN ${host.reworkVisitSql} THEN 1 ELSE 0 END END) AS rework,
    COALESCE(n.workflow_id,t.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,
    COALESCE(n.name,r.node_id) AS nodeName,COALESCE(n.assignee_type,'') AS runtime,0 AS retained
    FROM task_stage_records r JOIN delivered d ON d.task_id=r.task_id LEFT JOIN tasks t ON t.id=r.task_id
    LEFT JOIN task_node_visits v ON v.id=r.visit_id LEFT JOIN workflow_nodes n ON n.id=r.node_id LEFT JOIN workflows w ON w.id=COALESCE(n.workflow_id,t.workflow_id)
    UNION ALL
    SELECT l.task_id AS taskId,l.stage_record_id AS id,l.node_id AS nodeId,COALESCE(l.visit_id,l.stage_record_id) AS visitKey,MAX(l.is_rework) AS rework,
      COALESCE(n.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,COALESCE(n.name,l.node_id) AS nodeName,
      COALESCE(n.assignee_type,MAX(CASE WHEN l.kind<>'subagent' THEN l.runtime END),MAX(l.runtime),'') AS runtime,1 AS retained
    FROM task_ledger l LEFT JOIN tasks t ON t.id=l.task_id LEFT JOIN workflow_nodes n ON n.id=l.node_id LEFT JOIN workflows w ON w.id=n.workflow_id
    WHERE l.stage_record_id IS NOT NULL AND l.node_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM task_stage_records r WHERE r.id=l.stage_record_id)
    GROUP BY l.stage_record_id,l.node_id,COALESCE(l.visit_id,l.stage_record_id)`)
  const recordUsage = entries<Part & { stageRecordId: string; subagent: number; retry: number }>(`SELECT stage_record_id AS stageRecordId,COALESCE(runtime,'unknown') AS runtime,
    COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM},
    SUM(CASE WHEN kind='subagent' THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END) AS subagent,
    SUM(CASE WHEN attempt>1 THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END) AS retry
    FROM task_ledger WHERE stage_record_id IS NOT NULL GROUP BY stage_record_id,runtime,model,reasoning_effort`)
  const emissions = new Map<string, number>()
  for (const row of entries<{ nodeId: string; rejections: number }>(`SELECT s.node_id AS nodeId,SUM(CASE WHEN EXISTS
    (SELECT 1 FROM task_node_visits p WHERE p.task_id=k.task_id AND p.node_id=k.to_node_id AND p.created_at<k.created_at) THEN 1 ELSE 0 END) AS rejections
    FROM workflow_tokens k JOIN workflow_edges g ON g.id=k.edge_id JOIN task_node_visits s ON s.id=k.source_visit_id
    WHERE k.task_id IN (SELECT task_id FROM delivered) AND ${host.guardedEmissionSql}
      AND k.source_visit_id IN (SELECT visit_id FROM task_stage_records WHERE task_id IN (SELECT task_id FROM delivered)) GROUP BY s.node_id`)) emissions.set(row.nodeId, row.rejections)
  // Assignment vectors survive retries and deleted tasks. Read only groups for
  // delivered tasks, never join assignments onto requests (which would multiply cost).
  const routedByRecord = new Map<string,string>(), routedByVisit = new Map<string,string>(), routedByNode = new Map<string,string>()
  const vectorKey = (...parts: string[]) => JSON.stringify(parts)
  for (const a of entries<{ taskId: string; nodeId: string; recordId: string; visitId: string; cell: string }>(`SELECT task_id AS taskId,node_id AS nodeId,
    record_id AS recordId,visit_id AS visitId,cell_json AS cell FROM model_routing_assignments
    WHERE task_id IN (SELECT task_id FROM delivered) ORDER BY created_at,id`)) {
    routedByRecord.set(vectorKey(a.taskId,a.nodeId,a.recordId),a.cell)
    // The first dispatch freezes a visit's vector, including every later attempt.
    // A later trial must not split one visit across cells or inflate coverage.
    const visitKey=vectorKey(a.taskId,a.nodeId,a.visitId)
    if(!routedByVisit.has(visitKey)) routedByVisit.set(visitKey,a.cell)
    routedByNode.set(vectorKey(a.taskId,a.nodeId),a.cell)
  }
  // Profiles are the authoritative mirror of the immutable profile receipts.
  const profiles = new Map<string, string>()
  for (const p of entries<{ taskId: string; nodeId: string; cell: string }>(`SELECT task_id AS taskId,node_id AS nodeId,cell_json AS cell
    FROM model_task_profiles WHERE task_id IN (SELECT task_id FROM delivered)`)) profiles.set(vectorKey(p.taskId,p.nodeId),p.cell)
  // Read each assessment once per delivered task. Keep host classification
  // results local to this report, including null for an invalid saved profile.
  const byTask = new Map(tasks.map((t, i) => [t.id, i]))
  type Vector = ReturnType<typeof host.selectedCell>
  const defaults = new Map<string, Vector>(), frozen = new Map<string, Vector>()
  const stepIds = new Map<string, number>(), cellIds = new Map<string, number>()
  const visits = new Map<string, number>(), taskIds = new Map<string, number>(), modelsSeen = new Map<string, number>()
  const stepMeta: RecordRow[] = [], cellMeta: Array<{ row: RecordRow; vector: Vector }> = [], modelMeta: Part[] = []
  const intern = (map: Map<string, number>, key: string) => {
    const found = map.get(key)
    if (found !== undefined) return found
    map.set(key, map.size)
    return map.size - 1
  }
  type Totals = { visits: number; perVisit: number[]; reworkTokenShare: number; retryTokenShare: number }
  type Summary = {
    steps: Array<Totals & { attempts: number; retained: boolean; subagentShare: number; reworkShare: number | null
      unclassifiedTokenShare: number; models: Array<[number, number[]]> }>
    cells: Array<Totals & { tasks: number }>
    coverage: EfficiencyReport['stepCellCoverage']
  }
  const summary = stream<Summary>(7, engine => {
    const recordIds = new Map<string, number>()
    for (const p of recordUsage) {
      const model = intern(modelsSeen, modelKey(p.runtime, p.model, p.effort))
      if (model === modelMeta.length) modelMeta.push(p)
      if (!engine.step_usage(intern(recordIds, p.stageRecordId), model, p.subagent, p.retry, p.requests, p.uncachedInput,
        p.cacheWrite, p.cachedInput, p.output, p.reasoning, p.headline)) throw Error('Invalid step usage')
    }
    for (const row of records) {
      const task = byTask.get(row.taskId)!
      const node = vectorKey(row.taskId, row.nodeId)
      const saved = routedByVisit.get(vectorKey(row.taskId,row.nodeId,row.visitKey))
        ?? routedByRecord.get(vectorKey(row.taskId,row.nodeId,row.id)) ?? routedByNode.get(node) ?? profiles.get(node)
      const cache = saved === undefined ? defaults : frozen
      const key = saved ?? row.taskId
      if (!cache.has(key)) cache.set(key, host.selectedCell(saved, tasks[task]?.assessment ?? null))
      const vector = cache.get(key)!
      const step = intern(stepIds, vectorKey(row.workflowId, row.nodeId))
      const cell = intern(cellIds, vectorKey(String(step), String(vector?.complexity ?? null), String(vector?.workload ?? null)))
      if (step === stepMeta.length) stepMeta.push(row)
      if (cell === cellMeta.length) cellMeta.push({ row, vector })
      // Zero represents a record with no charges. Other handles are one-based.
      if (!engine.step_attempt((recordIds.get(row.id) ?? -1) + 1, step, cell,
        intern(visits, row.visitKey), intern(taskIds, row.taskId), row.rework ?? -1, row.retained,
        Number(vector?.complexity != null && vector?.workload != null))) throw Error('Invalid step attempt')
    }
  })
  const identity = ({ workflowId, workflowName, nodeId, nodeName }: RecordRow) => ({ workflowId, workflowName, nodeId, nodeName })
  const steps: EfficiencyStep[] = summary.steps.map(({ retained, perVisit, models, ...stats }, i) => {
    const row = stepMeta[i]
    return { ...identity(row), runtime: row.runtime, ...stats, tokensPerVisit: counts(perVisit),
      rejectionRate: !retained && emissions.has(row.nodeId) ? emissions.get(row.nodeId)! / stats.visits : null,
      models: models.map(([id, totals]) => {
        const { runtime, model, effort } = modelMeta[id]
        return { runtime, model, effort, tokens: counts(totals) }
      }), thin: stats.visits < THIN }
  }).sort((a,b) => b.reworkTokenShare - a.reworkTokenShare)
  const stepCells: EfficiencyStepCell[] = summary.cells.map(({ perVisit, ...stats }, i) => {
    const { row, vector } = cellMeta[i]
    return { ...identity(row), complexity: vector?.complexity ?? null, workload: vector?.workload ?? null,
      ...stats, tokensPerVisit: counts(perVisit), thin: stats.tasks < THIN }
  })
  const stepCellCoverage = summary.coverage
  const overhead: EfficiencyReport['overhead'] = []
  const [windowHeadline, buckets] = stream<WindowSummary>(8, engine => {
    for (const r of entries<TokenCounts & { kind: UsageKind; task: number; label: string }>(`SELECT kind,CASE WHEN ${TASK_KIND} THEN 1 ELSE 0 END AS task,
    CASE WHEN kind='helper' THEN COALESCE(NULLIF(helper_purpose,''),'輔助呼叫') ELSE kind END AS label,${TOKEN_SUM}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('outside','unknown') GROUP BY kind,task,label`)) {
      engine.window_usage(windowKinds.indexOf(r.kind), !!r.task, r.requests ?? 0, r.uncachedInput ?? 0,
        r.cacheWrite ?? 0, r.cachedInput ?? 0, r.output ?? 0, r.reasoning ?? 0, r.headline ?? 0)
      if (!r.task) overhead.push({ kind: r.kind, label: r.kind === 'helper' ? r.label : LABELS[r.kind], tokens: tokens(r), share: 0 })
    }
  })
  const kinds: EfficiencyReport['kinds'] = buckets.map(([id, task, values, share]) => {
    const kind = windowKinds[id]
    return { kind, label: LABELS[kind], task, tokens: counts(values), share }
  })
  for (const row of overhead) row.share = ratio(row.tokens.headline, windowHeadline) ?? 0
  overhead.sort((a,b) => b.tokens.headline - a.tokens.headline)
  const models: EfficiencyReport['models'] = []
  for (const r of entries<Part>(`SELECT COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('unknown','outside') GROUP BY runtime,model,reasoning_effort`)) {
    models.push({ runtime: r.runtime, model: r.model, effort: r.effort, tokens: tokens(r) })
  }
  const coverage=host.ledgerCoverage(from,to)
  coverage.runTotalTokens = runTotalTokens
  const scored=read.one<{n:number;scored:number}>(`SELECT COUNT(*) AS n,COUNT(w.points) AS scored FROM tasks t LEFT JOIN work_units w ON w.task_id=t.id
    WHERE t.status='done' AND t.completed_at>=? AND t.completed_at<=?`, [from, to])!
  coverage.deliveredTasks=scored.n; coverage.deliveredTasksScored=scored.scored
  // v2 points: tasks that went live in the window at the current judge version, at their net credit
  // (a parent less what its children are credited). A covered duplicate spent tokens on work another
  // task is credited for, so its tokens count and its points are 0.
  const v2=read.one<{points:number;headline:number}>(`${cte}, live AS (SELECT task_id,credited_points,state FROM work_points_v2 WHERE version=@v2 AND state IN ('credited','covered') AND live_at>=@from AND live_at<=@to)
    SELECT (SELECT COALESCE(SUM(credited_points),0) FROM live WHERE state='credited') AS points,
    (SELECT COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)+output_tokens),0) FROM ledger WHERE task_id IN (SELECT task_id FROM live) AND ${TASK_KIND}) AS headline`,
    [{...params,v2:host.workPointsVersion}])!
  // Keep SQL and account labels on the host. Only inject fixed report
  // expressions into the templates. Values remain bound parameters.
  const forecast = <T>(query: string, extra: Record<string, unknown>) => entries<T>(query
    .replaceAll('__HEADLINE__', '(MAX(0,l.input_tokens-l.cached_input_tokens)+l.output_tokens)')
    .replaceAll('__TASK__', () => TASK_KIND)
    .replaceAll('__REWORK__', () => rework), extra)
  const calibration = calibrate(forecast<Sample>(sampleSql, { history: to - 90 * DAY, oldest: to - 60 * DAY }), from, to, tasks.length)
  const selected = new Map([...calibration.rows, ...calibration.active].map(r => [r.taskId, r]))
  if (selected.size) {
    type Breakdown = { id: string; title: string; step: string | null; cost: number; rework: number; retry: number; unknown: number }
    for (const part of forecast<Breakdown>(breakdownSql, { ids: JSON.stringify([...selected.keys()]) })) {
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
  calibration.trend = deliveryTrend(forecast<LiveDelivery>(deliveriesSql, { version: host.workPointsVersion, start: from - 6 * DAY }), days, to)
  return {days,from,to,calibration,totals:{tasksDelivered:tasks.length,creditedPoints,tokens:totals,headlinePerTask:ratio(totals.headline,tasks.length),pointsPerMTok:ratio(creditedPoints,totals.headline/1e6),
    pointsV2:v2.points,pointsV2PerMTok:ratio(v2.points,v2.headline/1e6),firstPassShare:totals.headline>0?1-(shares.rework+shares.retry+shares.unclassified)/totals.headline:0,reworkTokenShare:ratio(shares.rework,totals.headline) ?? 0,
    retryTokenShare:ratio(shares.retry,totals.headline) ?? 0,unclassifiedTokenShare:ratio(shares.unclassified,totals.headline) ?? 0,overheadTokenShare:ratio(overhead.reduce((n,r)=>n+r.tokens.headline,0),windowHeadline),models:taskModels},groups,steps,stepCells,stepCellCoverage,kinds,overhead,models,coverage}
}
