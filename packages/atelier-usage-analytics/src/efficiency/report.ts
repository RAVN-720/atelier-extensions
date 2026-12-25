/** Exact request tokens vs. delivered work. Prices and quota are never inputs. */
import { readForecasts } from './forecast-reads'
import { evaluate, type Calibration } from './calibration'
import type { EfficiencyReportHost } from '@atelier-main/efficiency-report-host'
import type { WorkflowTier } from '@atelier-shared/workflow-tiers'
import type { EfficiencyDays, EfficiencyDimension, EfficiencyGroup, EfficiencyReport, EfficiencyReportInput, EfficiencyStep, EfficiencyStepCell, ModelTokens, TokenCounts, UsageKind } from '@atelier-shared/contracts/efficiency'

const DAY = 86_400_000
const THIN = 5
const LABELS: Record<UsageKind, string> = { stage: '階段', subagent: '子代理', task_chat: '任務對話', user_chat: '對話', helper: '輔助呼叫', schedule: '排程', owner: 'Owner' }
const LANES: Record<string, string> = { claude: 'Claude', codex1: 'Codex 1', codex2: 'Codex 2' }
const TIERS: Record<WorkflowTier | 'other', string> = { small: '小型', medium: '中型', large: '大型／前端', other: '其他 workflow' }
const empty = (): TokenCounts => ({ requests: 0, uncachedInput: 0, cacheWrite: 0, cachedInput: 0, output: 0, reasoning: 0, headline: 0 })
const add = (a: TokenCounts, b: TokenCounts) => { for (const key of Object.keys(a) as Array<keyof TokenCounts>) a[key] += b[key] }
const ratio = (a: number, b: number) => b > 0 ? a / b : null
const TASK_KIND = "(kind IN ('stage','task_chat') OR (kind = 'subagent' AND parent_kind IN ('stage','subagent','task_chat')))"
const TOKEN_SUM = `COUNT(*) AS requests, COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)),0) AS uncachedInput,
  COALESCE(SUM(cache_write_tokens),0) AS cacheWrite, COALESCE(SUM(cached_input_tokens),0) AS cachedInput,
  COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(reasoning_tokens),0) AS reasoning,
  COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)+output_tokens),0) AS headline`
const COUNTS = ['requests', 'uncachedInput', 'cacheWrite', 'cachedInput', 'output', 'reasoning', 'headline'] as const
function tokens(row: Partial<TokenCounts>): TokenCounts { return Object.fromEntries(COUNTS.map(k => [k, Number(row[k] ?? 0)])) as unknown as TokenCounts }
const modelKey = (runtime: string, model: string, effort: string | null) => JSON.stringify([runtime, model, effort])


export function buildTokenEfficiencyReport(host: EfficiencyReportHost, input: EfficiencyReportInput, now: number): EfficiencyReport & { calibration: Calibration } {
  const read = host.reportReads()
  const days: EfficiencyDays = input.days === 7 || input.days === 30 ? input.days : 14
  const from = now - days * DAY, to = now
  const fallback = read.fallbackLedger()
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
  const params = { fallback: JSON.stringify(fallback, columns), from, to }
  const all = <T>(sql: string): T[] => read.all<T>(`${cte} ${sql}`, [params])
  const one = <T>(sql: string): T => read.one<T>(`${cte} ${sql}`, [params])!
  const tasks = all<{ id: string; points: number; projectId: string | null; projectName: string | null; workflowName: string | null; forkedFromName: string | null }>(`SELECT d.task_id AS id, COALESCE(w.credited_points,0) AS points,
    t.project_id AS projectId,p.name AS projectName,wf.name AS workflowName,f.name AS forkedFromName
    FROM delivered d JOIN work_units w ON w.task_id=d.task_id LEFT JOIN tasks t ON t.id=d.task_id
    LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN workflows wf ON wf.id=t.workflow_id LEFT JOIN workflows f ON f.id=wf.forked_from_workflow_id`)
  // Aggregate requests in SQLite; JS only receives task/model/step groups, never individual requests.
  type Part = TokenCounts & { taskId: string; lane: string; runtime: string; model: string; effort: string | null }
  const parts = all<Part>(`SELECT task_id AS taskId, CASE WHEN lane IN ('codex1','codex2','claude') OR lane GLOB 'codex-*' OR lane GLOB 'claude-*' THEN lane ELSE 'unknown' END AS lane,
    COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM}
    FROM task_ledger GROUP BY task_id,lane,runtime,model,reasoning_effort`)
  const labels = { ...LANES, ...host.accountLabels() }
  const taskModels = new Map<string, ModelTokens>()
  const mergeModel = (map: Map<string, ModelTokens>, p: Part) => {
    const key = modelKey(p.runtime,p.model,p.effort)
    let m = map.get(key); if (!m) { m = { runtime: p.runtime,model: p.model,effort: p.effort,tokens: empty() }; map.set(key,m) }
    add(m.tokens,tokens(p))
  }
  // Preserve input order without retaining an array and a Set per task or bucket.
  for (const part of parts) mergeModel(taskModels, part)
  const first = new Map<string, number>(), next = new Int32Array(parts.length)
  for (let i = parts.length - 1; i >= 0; i--) {
    next[i] = first.get(parts[i].taskId) ?? -1
    first.set(parts[i].taskId, i)
  }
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
  type Delivery = { totals: number[]; points: number; order: number[][]
    buckets: Array<{ tasks: number; points: number; tokens: number[] }> }
  const delivered = evaluate<Delivery>(6, tasks.length * 4 + parts.length * 9, put => {
    for (const task of tasks) {
      const tier = host.tierForWorkflow(task.workflowName, task.forkedFromName)
      put(task.points)
      put(bucket('tier', tier, TIERS[tier]))
      put(bucket('project', task.projectId ?? 'none', task.projectName ?? '未分專案'))
      const start = first.get(task.id) ?? -1
      let count = 0
      for (let i = start; i >= 0; i = next[i]) count++
      put(count)
      for (let i = start; i >= 0; i = next[i]) {
        const p = parts[i]
        put(bucket('lane', p.lane, labels[p.lane] ?? '未知'))
        put(bucket('model', modelKey(p.runtime, p.model, p.effort), p.model + (p.effort ? ' · ' + p.effort : '')))
        for (const key of COUNTS) put(Number(p[key] ?? 0))
      }
    }
  })
  const counts = (values: number[]) => Object.fromEntries(COUNTS.map((key, i) => [key, values[i]])) as unknown as TokenCounts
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
  type RecordRow = { taskId: string; assessment: string | null; id: string; nodeId: string; visitKey: string; rework: number | null; workflowId: string; workflowName: string; nodeName: string; runtime: string; retained: number }
  const records = all<RecordRow>(`SELECT r.task_id AS taskId,t.complexity AS assessment,r.id,r.node_id AS nodeId,COALESCE(r.visit_id,r.id) AS visitKey,
    COALESCE((SELECT MAX(l.is_rework) FROM task_ledger l WHERE l.stage_record_id=r.id),
      CASE WHEN v.id IS NOT NULL THEN CASE WHEN ${host.reworkVisitSql} THEN 1 ELSE 0 END END) AS rework,
    COALESCE(n.workflow_id,t.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,
    COALESCE(n.name,r.node_id) AS nodeName,COALESCE(n.assignee_type,'') AS runtime,0 AS retained
    FROM task_stage_records r JOIN delivered d ON d.task_id=r.task_id LEFT JOIN tasks t ON t.id=r.task_id
    LEFT JOIN task_node_visits v ON v.id=r.visit_id LEFT JOIN workflow_nodes n ON n.id=r.node_id LEFT JOIN workflows w ON w.id=COALESCE(n.workflow_id,t.workflow_id)
    UNION ALL
    SELECT l.task_id AS taskId,t.complexity AS assessment,l.stage_record_id AS id,l.node_id AS nodeId,COALESCE(l.visit_id,l.stage_record_id) AS visitKey,MAX(l.is_rework) AS rework,
      COALESCE(n.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,COALESCE(n.name,l.node_id) AS nodeName,
      COALESCE(n.assignee_type,MAX(CASE WHEN l.kind<>'subagent' THEN l.runtime END),MAX(l.runtime),'') AS runtime,1 AS retained
    FROM task_ledger l LEFT JOIN tasks t ON t.id=l.task_id LEFT JOIN workflow_nodes n ON n.id=l.node_id LEFT JOIN workflows w ON w.id=n.workflow_id
    WHERE l.stage_record_id IS NOT NULL AND l.node_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM task_stage_records r WHERE r.id=l.stage_record_id)
    GROUP BY l.stage_record_id,l.node_id,COALESCE(l.visit_id,l.stage_record_id)`)
  const recordUsage = all<Part & { stageRecordId: string; subagent: number; retry: number }>(`SELECT stage_record_id AS stageRecordId,COALESCE(runtime,'unknown') AS runtime,
    COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM},
    SUM(CASE WHEN kind='subagent' THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END) AS subagent,
    SUM(CASE WHEN attempt>1 THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END) AS retry
    FROM task_ledger WHERE stage_record_id IS NOT NULL GROUP BY stage_record_id,runtime,model,reasoning_effort`)
  const emissions = new Map(all<{ nodeId: string; rejections: number }>(`SELECT s.node_id AS nodeId,SUM(CASE WHEN EXISTS
    (SELECT 1 FROM task_node_visits p WHERE p.task_id=k.task_id AND p.node_id=k.to_node_id AND p.created_at<k.created_at) THEN 1 ELSE 0 END) AS rejections
    FROM workflow_tokens k JOIN workflow_edges g ON g.id=k.edge_id JOIN task_node_visits s ON s.id=k.source_visit_id
    WHERE k.task_id IN (SELECT task_id FROM delivered) AND ${host.guardedEmissionSql}
      AND k.source_visit_id IN (SELECT visit_id FROM task_stage_records WHERE task_id IN (SELECT task_id FROM delivered)) GROUP BY s.node_id`).map(r=>[r.nodeId,r.rejections]))
  const usageByRecord = new Map<string, typeof recordUsage>()
  for (const p of recordUsage) { const list=usageByRecord.get(p.stageRecordId) ?? []; list.push(p); usageByRecord.set(p.stageRecordId,list) }
  interface StepAcc { meta: RecordRow; visits: Set<string>; reworkVisits: Set<string>; unknownVisits: Set<string>; retained: boolean; attempts: number; tokens: TokenCounts; subagent: number; retry: number; rework: number; unclassified: number; models: Map<string,ModelTokens> }
  const stepAccs = new Map<string,StepAcc>()
  for (const r of records) {
    const key=JSON.stringify([r.workflowId,r.nodeId])
    let s=stepAccs.get(key); if (!s) { s={meta:r,visits:new Set(),reworkVisits:new Set(),unknownVisits:new Set(),retained:false,attempts:0,tokens:empty(),subagent:0,retry:0,rework:0,unclassified:0,models:new Map()}; stepAccs.set(key,s) }
    s.retained ||= Boolean(r.retained)
    s.visits.add(r.visitKey); s.attempts++; if(r.rework===1) s.reworkVisits.add(r.visitKey); if(r.rework===null)s.unknownVisits.add(r.visitKey)
    for (const p of usageByRecord.get(r.id) ?? []) { add(s.tokens,tokens(p)); s.subagent+=p.subagent; s.retry+=p.retry; if(r.rework===1)s.rework+=p.headline; if(r.rework===null)s.unclassified+=p.headline; mergeModel(s.models,p) }
  }
  const steps: EfficiencyStep[]=[...stepAccs.values()].map(s=>({workflowId:s.meta.workflowId,workflowName:s.meta.workflowName,nodeId:s.meta.nodeId,nodeName:s.meta.nodeName,runtime:s.meta.runtime,
    visits:s.visits.size,attempts:s.attempts,tokensPerVisit:Object.fromEntries(COUNTS.map(k=>[k,Math.round(s.tokens[k]/s.visits.size)])) as unknown as TokenCounts,
    subagentShare:ratio(s.subagent,s.tokens.headline) ?? 0,reworkShare:s.unknownVisits.size ? null : s.reworkVisits.size/s.visits.size,reworkTokenShare:ratio(s.rework,s.tokens.headline) ?? 0,
    retryTokenShare:ratio(s.retry,s.tokens.headline) ?? 0,unclassifiedTokenShare:ratio(s.unclassified,s.tokens.headline) ?? 0,rejectionRate:!s.retained && emissions.has(s.meta.nodeId) ? emissions.get(s.meta.nodeId)!/s.visits.size : null,
    models:[...s.models.values()],thin:s.visits.size<THIN})).sort((a,b)=>b.reworkTokenShare-a.reworkTokenShare)
  // Assignment vectors survive retries and deleted tasks. Read only groups for
  // delivered tasks, never join assignments onto requests (which would multiply cost).
  const routedByRecord = new Map<string,string>(), routedByVisit = new Map<string,string>(), routedByNode = new Map<string,string>()
  const vectorKey = (...parts: string[]) => JSON.stringify(parts)
  for (const a of all<{ taskId: string; nodeId: string; recordId: string; visitId: string; cell: string }>(`SELECT task_id AS taskId,node_id AS nodeId,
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
  const profiles = new Map(all<{ taskId: string; nodeId: string; cell: string }>(`SELECT task_id AS taskId,node_id AS nodeId,cell_json AS cell
    FROM model_task_profiles WHERE task_id IN (SELECT task_id FROM delivered)`)
    .map(p=>[vectorKey(p.taskId,p.nodeId),p.cell]))
  interface CellAcc { meta: RecordRow; complexity: EfficiencyStepCell['complexity']; workload: EfficiencyStepCell['workload']; visits: Set<string>; tasks: Set<string>; tokens: TokenCounts; rework: number; retry: number }
  const cellAccs = new Map<string,CellAcc>()
  for (const r of records) {
    const saved = routedByVisit.get(vectorKey(r.taskId,r.nodeId,r.visitKey)) ?? routedByRecord.get(vectorKey(r.taskId,r.nodeId,r.id))
      ?? routedByNode.get(vectorKey(r.taskId,r.nodeId)) ?? profiles.get(vectorKey(r.taskId,r.nodeId))
    const vector = host.selectedCell(saved, r.assessment)
    const complexity = vector?.complexity ?? null, workload = vector?.workload ?? null
    const key = vectorKey(r.workflowId,r.nodeId,String(complexity),String(workload))
    let c = cellAccs.get(key)
    if (!c) { c={meta:r,complexity,workload,visits:new Set(),tasks:new Set(),tokens:empty(),rework:0,retry:0}; cellAccs.set(key,c) }
    c.visits.add(r.visitKey); c.tasks.add(r.taskId)
    for (const p of usageByRecord.get(r.id) ?? []) { add(c.tokens,tokens(p)); c.retry+=p.retry; if(r.rework===1)c.rework+=p.headline }
  }
  const stepCells: EfficiencyStepCell[] = [...cellAccs.values()].map(c=>({workflowId:c.meta.workflowId,workflowName:c.meta.workflowName,nodeId:c.meta.nodeId,nodeName:c.meta.nodeName,
    complexity:c.complexity,workload:c.workload,visits:c.visits.size,tasks:c.tasks.size,
    tokensPerVisit:Object.fromEntries(COUNTS.map(k=>[k,Math.round(c.tokens[k]/c.visits.size)])) as unknown as TokenCounts,
    reworkTokenShare:ratio(c.rework,c.tokens.headline) ?? 0,retryTokenShare:ratio(c.retry,c.tokens.headline) ?? 0,thin:c.tasks.size<THIN}))
  const stepCellCoverage: EfficiencyReport['stepCellCoverage'] = {visits:0,knownVisits:0,visitShare:null,tokens:0,knownTokens:0,tokenShare:null}
  for (const c of cellAccs.values()) {
    stepCellCoverage.visits+=c.visits.size; stepCellCoverage.tokens+=c.tokens.headline
    if(c.complexity!==null && c.workload!==null) { stepCellCoverage.knownVisits+=c.visits.size; stepCellCoverage.knownTokens+=c.tokens.headline }
  }
  stepCellCoverage.visitShare=ratio(stepCellCoverage.knownVisits,stepCellCoverage.visits)
  stepCellCoverage.tokenShare=ratio(stepCellCoverage.knownTokens,stepCellCoverage.tokens)
  const windowRows = all<TokenCounts & { kind: UsageKind; task: number; label: string }>(`SELECT kind,CASE WHEN ${TASK_KIND} THEN 1 ELSE 0 END AS task,
    CASE WHEN kind='helper' THEN COALESCE(NULLIF(helper_purpose,''),'輔助呼叫') ELSE kind END AS label,${TOKEN_SUM}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('outside','unknown') GROUP BY kind,task,label`)
  const windowHeadline=windowRows.reduce((n,r)=>n+r.headline,0)
  const kinds: EfficiencyReport['kinds']=[]
  const overhead: EfficiencyReport['overhead']=[]
  for (const kind of Object.keys(LABELS) as UsageKind[]) {
    const rows=windowRows.filter(r=>r.kind===kind)
    // A subagent kind can contain both task work and overhead; keep the flag accurate for each population.
    for (const task of kind==='subagent' ? [true,false] : [kind==='stage'||kind==='task_chat']) {
      const tt=empty(); for(const r of rows.filter(r=>Boolean(r.task)===task))add(tt,tokens(r))
      if(kind==='subagent' && !tt.requests && task===false)continue
      kinds.push({kind,label:LABELS[kind],task,tokens:tt,share:ratio(tt.headline,windowHeadline) ?? 0})
    }
  }
  for(const r of windowRows.filter(r=>!r.task)) overhead.push({kind:r.kind,label:r.kind==='helper'?r.label:LABELS[r.kind],tokens:tokens(r),share:ratio(r.headline,windowHeadline) ?? 0})
  overhead.sort((a,b)=>b.tokens.headline-a.tokens.headline)
  const models=all<Part>(`SELECT COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('unknown','outside') GROUP BY runtime,model,reasoning_effort`)
    .map(r=>({runtime:r.runtime,model:r.model,effort:r.effort,tokens:tokens(r)}))
  const coverage=host.ledgerCoverage(from,to)
  coverage.runTotalTokens=fallback.reduce((n,r)=>Number(r.at)>=from&&Number(r.at)<=to
    ? n+Math.max(0,Number(r.input_tokens)-Number(r.cached_input_tokens))+Number(r.output_tokens) : n,0)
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
  const calibration = readForecasts({read,params,cte,taskKind:TASK_KIND,rework,version:host.workPointsVersion,days,eligible:tasks.length})
  return {days,from,to,calibration,totals:{tasksDelivered:tasks.length,creditedPoints,tokens:totals,headlinePerTask:ratio(totals.headline,tasks.length),pointsPerMTok:ratio(creditedPoints,totals.headline/1e6),
    pointsV2:v2.points,pointsV2PerMTok:ratio(v2.points,v2.headline/1e6),firstPassShare:totals.headline>0?1-(shares.rework+shares.retry+shares.unclassified)/totals.headline:0,reworkTokenShare:ratio(shares.rework,totals.headline) ?? 0,
    retryTokenShare:ratio(shares.retry,totals.headline) ?? 0,unclassifiedTokenShare:ratio(shares.unclassified,totals.headline) ?? 0,overheadTokenShare:ratio(overhead.reduce((n,r)=>n+r.tokens.headline,0),windowHeadline),models:[...taskModels.values()]},groups,steps,stepCells,stepCellCoverage,kinds,overhead,models,coverage}
}
