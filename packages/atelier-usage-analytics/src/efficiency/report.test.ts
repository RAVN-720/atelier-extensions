// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDb, initDb } from '@atelier-main/db'
import { buildTokenEfficiencyReport as cachedReport, clearEfficiencyReportCache } from '@atelier-main/efficiency-report'
import { setModelTaskProfile } from '@atelier-main/model-routing'
import { scanModelRequests } from '@atelier-main/model-request-ledger'
import { ATELIER_TIER_WORKFLOWS } from '@atelier-shared/workflow-tiers'
import { currentWorkPointsVersion } from '@atelier-main/work-points-v2'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { registerAnalytics, registerReportDependencies } from '../../test/extension'

// Fixture mutations simulate different ledger snapshots at the same wall time.
function buildTokenEfficiencyReport(...args: Parameters<typeof cachedReport>) {
  clearEfficiencyReportCache()
  return cachedReport(...args)
}

const DAY = 86_400_000
const NOW = Date.parse('2026-11-02T12:00:00+08:00')
const AT = NOW - DAY
// Different models keep their exact tokens; prices never enter the read model.
const CLAUDE_RUN = { runtime: 'claude', model: 'claude-opus-5-5', account: 'claude', input: 1_000_000 }
const CODEX_RUN = { runtime: 'codex', model: 'gpt-6-astra', account: 'codex1', input: 400_000 }

describe('buildTokenEfficiencyReport', () => {
  const dir = mkdtempSync(join(tmpdir(), 'efficiency-report-'))
  let seq = 0
  const previousData = process.env.ATELIER_DATA
  const db = () => getDb().$client
  beforeAll(() => { process.env.ATELIER_DATA = dir; initDb(); db().pragma('foreign_keys = OFF'); registerReportDependencies(); registerAnalytics() })
  afterAll(() => {
    resetExtensionsForTest()
    db().close()
    if (previousData === undefined) delete process.env.ATELIER_DATA
    else process.env.ATELIER_DATA = previousData
    rmSync(dir, { recursive: true, force: true })
  })
  beforeEach(async () => {
    await scanModelRequests(NOW, { roots: { codexHomes: [], claudeDir: null, dataDir: dir } })
    for (const t of ['work_units', 'work_points_v2', 'tasks', 'projects', 'workflows', 'workflow_nodes', 'workflow_edges', 'workflow_tokens', 'task_node_visits',
      'task_stage_records', 'token_usage_events', 'conversations', 'owner_conversations', 'quota_calibrations', 'quota_samples', 'model_requests', 'model_request_files', 'model_task_profiles', 'model_routing_assignments', 'model_routing_receipts']) db().prepare(`DELETE FROM ${t}`).run()
  })

  const workflow = (id: string, name: string) =>
    db().prepare("INSERT INTO workflows (id, name, created_at, updated_at) VALUES (?, ?, 0, 0)").run(id, name)
  const node = (id: string, workflowId: string, name: string, assignee = 'codex') =>
    db().prepare('INSERT INTO workflow_nodes (id, workflow_id, name, assignee_type, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)').run(id, workflowId, name, assignee)
  const task = (id: string, o: { workflowId?: string | null; projectId?: string | null; credited?: number | null; creditedAt?: number; status?: string } = {}) => {
    db().prepare("INSERT INTO tasks (id, title, status, workflow_id, project_id, created_at, updated_at, completed_at) VALUES (?, ?, 'done', ?, ?, 0, 0, ?)")
      .run(id, id, o.workflowId ?? null, o.projectId ?? null, o.creditedAt ?? AT)
    db().prepare("INSERT INTO work_units (task_id, points, origin, status, credited_points, credited_at, created_at, updated_at) VALUES (?, 6, 'live', ?, ?, ?, 0, 0)")
      .run(id, o.status ?? 'credited', o.credited ?? null, o.creditedAt ?? AT)
  }
  const usage = (o: { source: string; sourceId: string; refId?: string; label?: string | null; at?: number; runtime: string; model: string; account: string | null; input: number | null }) =>
    db().prepare(`INSERT INTO token_usage_events (id, source, source_id, ref_id, runtime, model, account, input_tokens, output_tokens, label, status, started_at, ended_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', ?, ?, 0, 0)`)
      .run(`u${++seq}`, o.source, o.sourceId, o.refId ?? `r${seq}`, o.runtime, o.model, o.account, o.input, o.input == null ? null : 0, o.label ?? null, o.at ?? AT, o.at ?? AT)
  const visit = (id: string, taskId: string, nodeId: string, round: number) =>
    db().prepare("INSERT INTO task_node_visits (id, task_id, node_id, round, status, arrived_at, created_at) VALUES (?, ?, ?, ?, 'done', ?, ?)").run(id, taskId, nodeId, round, round, round)
  const stage = (id: string, taskId: string, nodeId: string, visitId: string) =>
    db().prepare("INSERT INTO task_stage_records (id, task_id, node_id, visit_id, status, created_at) VALUES (?, ?, ?, ?, 'done', 0)").run(id, taskId, nodeId, visitId)
  const conversation = (id: string, taskId: string | null) =>
    db().prepare('INSERT INTO conversations (id, task_id, created_at, updated_at) VALUES (?, ?, 0, 0)').run(id, taskId)

  /** Task A is large, project Atelier, with a Claude stage and task chat.
   * Task B is small, with Codex and Claude visits; review sends the second visit back. */
  function seed() {
    db().prepare("INSERT INTO projects (id, name, created_at) VALUES ('p1', 'Atelier', 0)").run()
    workflow('wL', ATELIER_TIER_WORKFLOWS.large)
    workflow('wS', ATELIER_TIER_WORKFLOWS.small)
    node('nL', 'wL', 'Build', 'claude')
    node('dev', 'wS', 'Implement')
    node('review', 'wS', 'Review')
    db().prepare("INSERT INTO workflow_edges (id, workflow_id, from_node_id, to_node_id, label, created_at) VALUES ('back', 'wS', 'review', 'dev', '退回', 0)").run()
    task('A', { workflowId: 'wL', projectId: 'p1', credited: 4 })
    task('B', { workflowId: 'wS', credited: 6 })
    visit('vA', 'A', 'nL', 1); stage('sA', 'A', 'nL', 'vA')
    usage({ source: 'task', sourceId: 'A', refId: 'sA', ...CLAUDE_RUN })
    conversation('cA', 'A')
    usage({ source: 'chat', sourceId: 'cA', ...CLAUDE_RUN })
    visit('d1', 'B', 'dev', 1); visit('r1', 'B', 'review', 1); visit('d2', 'B', 'dev', 2)
    stage('s1', 'B', 'dev', 'd1'); stage('s2', 'B', 'review', 'r1'); stage('s3', 'B', 'dev', 'd2')
    db().prepare("INSERT INTO workflow_tokens (id, task_id, edge_id, to_node_id, source_key, source_visit_id, status, consumed_by_visit_id, created_at) VALUES ('k1', 'B', 'back', 'dev', 'r1', 'r1', 'consumed', 'd2', 5)").run()
    usage({ source: 'task', sourceId: 'B', refId: 's1', ...CODEX_RUN })
    usage({ source: 'task', sourceId: 'B', refId: 's3', ...CLAUDE_RUN })
  }

  const request = (o: { id: string; task?: string; stage?: string; visit?: string; attempt?: number; session?: string; kind?: string; parent?: string; model?: string; effort?: string; lane?: string; input?: number; cached?: number; output?: number; write?: number; reasoning?: number; at?: number; purpose?: string }) =>
    db().prepare(`INSERT INTO model_requests (id,runtime,at,home,lane,root_session_id,thread_id,model,reasoning_effort,input_tokens,cached_input_tokens,cache_write_tokens,output_tokens,reasoning_tokens,kind,parent_kind,task_id,stage_record_id,visit_id,attempt,helper_purpose,created_at)
      VALUES (?,'codex',?,'/fixture',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`)
      .run(o.id,o.at??AT,o.lane??'codex2',o.session??o.id,o.id,o.model??'gpt-6.1-sol',o.effort??'high',o.input??1000,o.cached??0,o.write??0,o.output??100,o.reasoning??0,o.kind??'stage',o.parent??null,o.task??null,o.stage??null,o.visit??null,o.attempt??1,o.purpose??null)

  it('replays independent intake estimates, ranks extra usage and separates ongoing work', () => {
    workflow('build', 'Build')
    node('verify', 'build', 'Verify')
    for (let i=0;i<12;i++) {
      const id='job-'+i
      const prior = i<10
      const created = NOW - (prior ? 15 : 2)*DAY
      task(id,{workflowId:'build',creditedAt:created+DAY,credited:4})
      db().prepare('UPDATE tasks SET created_at=? WHERE id=?').run(created,id)
      db().prepare('UPDATE work_units SET assessed_at=?,assessment=? WHERE task_id=?')
        .run(created+100,JSON.stringify({dimensions:{effort:2,uncertainty:1,scope:1,verification:1}}),id)
      stage('stage-'+i,id,'verify','visit-'+i)
      request({id:'first-'+i,task:id,stage:'stage-'+i,at:created+300,input:prior?1000:2000,cached:100})
    }
    db().exec(`UPDATE tasks SET status='in_progress',completed_at=NULL WHERE id='job-11';
      UPDATE work_units SET status='open',credited_at=NULL WHERE task_id='job-11';
      UPDATE model_requests SET is_rework=0;`)
    request({id:'again',task:'job-10',stage:'stage-10',at:AT,attempt:2,input:300})
    request({id:'redo',task:'job-10',stage:'stage-10',at:AT,attempt:2,input:500,kind:'subagent',parent:'stage'})
    // Later conversations must not change peers, forecasts or measured delivery usage.
    for (let i=0;i<=10;i++) request({id:'late-'+i,task:'job-'+i,at:NOW,kind:'task_chat',input:999999})
    request({id:'extra',task:'job-10',at:AT,kind:'helper',input:999999})
    db().exec("UPDATE model_requests SET is_rework=(id='redo') WHERE id IN ('again','redo')")
    const report=buildTokenEfficiencyReport({days:7},NOW)
    expect(report).toMatchObject({calibration:{eligible:1,evaluated:1,actual:3000,expected:1000,wape:null,
      rows:[{title:'job-10',step:'Verify',stepTokens:3000,rework:600,retry:400,unclassified:0,excess:2000}],
      active:[{taskId:'job-11',actual:2000,expected:1000,excess:1000}]}})

    // A cost tie retains the first node by ID. A larger unnamed task-chat
    // cost still contributes to totals but cannot become the displayed step.
    node('early', 'build', 'Review')
    stage('stage-early', 'job-10', 'early', 'visit-early')
    request({id:'tie', task:'job-10', stage:'stage-early', at:AT, input:2900})
    request({id:'unnamed', task:'job-10', kind:'task_chat', at:AT, input:5000})
    db().exec("UPDATE model_requests SET is_rework=0 WHERE id IN ('tie','unnamed')")
    expect(buildTokenEfficiencyReport({days:7},NOW).calibration.rows[0]).toMatchObject({
      title:'job-10',step:'Review',stepTokens:3000,rework:600,retry:400,unclassified:0,
    })
  })

  const assess = (id: string, uncertainty: number, estimatedSteps: number) => db().prepare('UPDATE tasks SET complexity=? WHERE id=?')
    .run(JSON.stringify({reason:'Assessed fixture',dimensions:{uncertainty},estimatedSteps}),id)
  const assignment = (id: string, taskId: string, nodeId: string, recordId: string, visitId: string, complexity: number, workload: number, at = 1) =>
    db().prepare(`INSERT INTO model_routing_assignments
      (id,trial_id,task_id,node_id,record_id,visit_id,cell_json,classifier_version,task_fingerprint,model,status,created_at)
      VALUES (?,?,?,?,?,?,?,'task-vector-v1','fixture','candidate','inconclusive',?)`)
      .run(id,id,taskId,nodeId,recordId,visitId,JSON.stringify({category:'implement',complexity,workload}),at)

  it.each([[0,1,1,1],[0,3,1,1],[1,4,2,2],[1,7,2,2],[2,8,3,3]])('uses shared vector boundaries uncertainty=%i steps=%i', (uncertainty,estimatedSteps,complexity,workload)=>{
    seed(); assess('A',uncertainty,estimatedSteps)
    expect(buildTokenEfficiencyReport({},NOW).stepCells.find(c=>c.nodeId==='nL')).toMatchObject({complexity,workload,visits:1,tasks:1})
  })
  it('groups known vectors by workflow and node over delivered tasks, with exact tokens and rework/retry shares',()=>{
    seed(); assess('A',0,8); assess('B',2,2)
    stage('retry','B','dev','d1')
    task('not-delivered',{workflowId:'wS',status:'pending'}); stage('pending','not-delivered','dev','pending')
    request({id:'retry',task:'B',stage:'retry',visit:'d1',attempt:2,input:100,output:0})
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.stepCells).toHaveLength(3)
    const dev=r.stepCells.find(c=>c.nodeId==='dev')!
    expect(dev).toMatchObject({workflowId:'wS',complexity:3,workload:1,visits:2,tasks:1,thin:true,tokensPerVisit:{requests:2,headline:700050}})
    expect(dev.reworkTokenShare).toBeCloseTo(1_000_000/1_400_100)
    expect(dev.retryTokenShare).toBeCloseTo(100/1_400_100)
    expect(r.stepCells.find(c=>c.nodeId==='nL')).toMatchObject({complexity:1,workload:3})
  })
  it('averages every token component including subagents and retries within the cell',()=>{
    seed(); assess('B',1,4); db().prepare('DELETE FROM token_usage_events').run()
    request({id:'main',task:'B',stage:'s1',visit:'d1',input:1000,cached:600,write:100,output:200,reasoning:150})
    request({id:'child',task:'B',stage:'s1',visit:'d1',kind:'subagent',parent:'stage',input:100,output:100})
    request({id:'retry',task:'B',stage:'s1',visit:'d1',attempt:2,input:100,output:0})
    request({id:'rework',task:'B',stage:'s3',visit:'d2',input:300,output:0})
    const cell=buildTokenEfficiencyReport({},NOW).stepCells.find(c=>c.nodeId==='dev')!
    expect(cell.tokensPerVisit).toEqual({requests:2,uncachedInput:450,cacheWrite:50,cachedInput:300,output:150,reasoning:75,headline:600})
    expect(cell.reworkTokenShare).toBe(0.25)
    expect(cell.retryTokenShare).toBe(1/12)
  })
  it('keeps unknown and malformed assessment vectors separate from known cells',()=>{
    workflow('wf','Fixture'); node('n','wf','Build')
    for(const [id,assessment] of [['known',JSON.stringify({reason:'Assessed fixture',dimensions:{uncertainty:0},estimatedSteps:1})],['missing',null],['broken','{'],['default',JSON.stringify({reason:'',dimensions:{uncertainty:0},estimatedSteps:1})]] as const) {
      task(id,{workflowId:'wf',credited:1}); stage(id,id,'n',id)
      db().prepare('UPDATE tasks SET complexity=? WHERE id=?').run(assessment,id)
    }
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.stepCells).toHaveLength(2)
    expect(r.stepCells.find(c=>c.complexity===null)).toMatchObject({workload:null,visits:3,tasks:3})
    expect(r.stepCells.find(c=>c.complexity===1)).toMatchObject({workload:1,visits:1,tasks:1})
  })
  it('prefers saved assignment vectors over later assessments, scopes them to task and node, and keeps a corrupt one unknown',()=>{
    seed(); assess('A',0,1); assess('B',0,1)
    assignment('a','B','dev','s1','d1',3,3)
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.stepCells.find(c=>c.nodeId==='dev')).toMatchObject({complexity:3,workload:3,visits:2,tasks:1})
    expect(r.stepCells.find(c=>c.nodeId==='review')).toMatchObject({complexity:1,workload:1})
    expect(r.stepCells.find(c=>c.nodeId==='nL')).toMatchObject({complexity:1,workload:1})
    // A corrupt saved vector stays unknown instead of substituting the newer assessment.
    db().prepare("UPDATE model_routing_assignments SET cell_json='{' WHERE id='a'").run()
    expect(buildTokenEfficiencyReport({},NOW).stepCells.find(c=>c.nodeId==='dev')).toMatchObject({complexity:null,workload:null,visits:2})
  })
  it('prefers visit and record assignments over the latest task-node assignment without multiplying cost',()=>{
    seed(); assess('B',0,1)
    assignment('a','B','dev','s1','d1',1,1,1)
    assignment('b','B','dev','other-record','d2',2,2,2)
    assignment('c','B','dev','latest-record','other-visit',3,3,3)
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.stepCells.filter(c=>c.nodeId==='dev').map(c=>[c.complexity,c.visits,c.tokensPerVisit.headline])).toEqual([[1,1,400000],[2,1,1000000]])
    expect(r.steps.find(c=>c.nodeId==='dev')?.tokensPerVisit.headline).toBe(700000)
  })
  it('keeps one cell per visit when another trial saves a different vector during a retry',()=>{
    seed(); assess('B',0,1); stage('retry','B','dev','d1')
    request({id:'retry',task:'B',stage:'retry',visit:'d1',attempt:2,input:100,output:0})
    assignment('a','B','dev','s1','d1',1,1,1)
    assignment('b','B','dev','retry','d1',3,3,2)
    const r=buildTokenEfficiencyReport({},NOW)
    const cells=r.stepCells.filter(c=>c.nodeId==='dev')
    expect(cells.reduce((n,c)=>n+c.visits,0)).toBe(r.steps.find(s=>s.nodeId==='dev')!.visits)
    expect(cells.find(c=>c.complexity===1)).toMatchObject({visits:1,tokensPerVisit:{headline:400100}})
    expect(r.stepCellCoverage.visits).toBe(r.steps.reduce((n,s)=>n+s.visits,0))
  })
  it('uses the frozen profile receipt before a changed assessment and assignment before profile',()=>{
    workflow('wf','Fixture'); node('n','wf','Build'); task('A',{workflowId:'wf',credited:1}); assess('A',0,1)
    setModelTaskProfile(db(),{requestId:'profile',taskId:'A',nodeId:'n',cell:{category:'implement',complexity:2,workload:3},reason:'Reviewed task profile'})
    stage('s','A','n','v')
    expect(buildTokenEfficiencyReport({},NOW).stepCells[0]).toMatchObject({complexity:2,workload:3})
    assignment('a','A','n','s','v',3,1)
    expect(buildTokenEfficiencyReport({},NOW).stepCells[0]).toMatchObject({complexity:3,workload:1})
  })
  it('marks thin cells by distinct delivered tasks, not visits, at the five-task boundary',()=>{
    workflow('wf','Fixture'); node('n','wf','Build')
    for(let i=0;i<5;i++) {
      task(String(i),{workflowId:'wf',credited:1}); assess(String(i),0,1)
      for(let j=0;j<2;j++) stage(`s${i}-${j}`,String(i),'n',`v${i}-${j}`)
      if(i===3) expect(buildTokenEfficiencyReport({},NOW).stepCells[0]).toMatchObject({tasks:4,visits:8,thin:true})
    }
    expect(buildTokenEfficiencyReport({},NOW).stepCells[0]).toMatchObject({tasks:5,visits:10,thin:false})
  })
  it('reports visit and exact headline token coverage on the step population, excluding task chat',()=>{
    seed(); assess('A',0,1)
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.stepCellCoverage).toEqual({visits:4,knownVisits:1,visitShare:0.25,tokens:2400000,knownTokens:1000000,tokenShare:1/2.4})
    expect(r.stepCells.filter(c=>c.complexity===null)).toHaveLength(2)
  })
  it('preserves every existing report field when adding or changing classification evidence',()=>{
    seed()
    const legacy = ({stepCells:_cells,stepCellCoverage:_coverage,...old}: ReturnType<typeof buildTokenEfficiencyReport>)=>old
    const before=legacy(buildTokenEfficiencyReport({},NOW))
    assess('A',0,8); assess('B',2,2); assignment('a','B','dev','s1','d1',2,3)
    expect(legacy(buildTokenEfficiencyReport({},NOW))).toEqual(before)
  })
  it('retains dispatched cells after deletion and legacy cells as unknown',()=>{
    task('gone',{credited:1}); assignment('a','gone','deleted-node','deleted-record','deleted-visit',2,3)
    request({id:'retained',task:'gone',stage:'deleted-record',visit:'deleted-visit',input:100,output:20})
    db().prepare("UPDATE model_requests SET node_id='deleted-node',is_rework=1 WHERE id='retained'").run()
    db().prepare("DELETE FROM tasks WHERE id='gone'").run()
    expect(buildTokenEfficiencyReport({},NOW).stepCells[0]).toMatchObject({complexity:2,workload:3,visits:1,tasks:1,reworkTokenShare:1,tokensPerVisit:{headline:120}})
    db().prepare('DELETE FROM model_routing_assignments').run()
    expect(buildTokenEfficiencyReport({},NOW).stepCells[0]).toMatchObject({complexity:null,workload:null})
  })
  it('reads saved evidence without mutating it: repeated reads, an interrupted attempt and a fresh module agree',async()=>{
    seed(); assess('B',1,4); assignment('a','B','dev','s1','d1',3,3)
    stage('interrupted','B','dev','d1')
    db().prepare("UPDATE task_stage_records SET status='running' WHERE id='interrupted'").run()
    const baseline=buildTokenEfficiencyReport({},NOW)
    const totalChanges=()=>db().prepare('SELECT total_changes() AS n').get()
    const changes=totalChanges()
    const reports=await Promise.all(Array.from({length:2},async()=>buildTokenEfficiencyReport({},NOW)))
    expect(reports).toEqual([baseline,baseline])
    expect(totalChanges()).toEqual(changes)
    expect(baseline.stepCells.find(c=>c.nodeId==='dev')).toMatchObject({visits:2,tasks:1,tokensPerVisit:{headline:700000}})
    // A fresh report module on a reopened database replays the same saved vectors.
    vi.resetModules()
    const reopened=await import('@atelier-main/db')
    reopened.initDb()
    try {
      const freshRegistry=await import('@atelier-main/extensions/registry')
      const freshFixture=await import('../../test/extension')
      freshRegistry.resetExtensionsForTest()
      freshFixture.registerReportDependencies(); freshFixture.registerAnalytics()
      const fresh=await import('@atelier-main/efficiency-report')
      for(const report of [fresh.buildTokenEfficiencyReport({},NOW),buildTokenEfficiencyReport({},NOW)])
        expect(report).toMatchObject({stepCells:baseline.stepCells,stepCellCoverage:baseline.stepCellCoverage,steps:baseline.steps,totals:baseline.totals})
    } finally { reopened.getDb().$client.close() }
  })

  it('reports exact tokens, with cache writes and reasoning as subsets and cached input separate',()=>{
    task('A',{credited:6})
    request({id:'r',task:'A',input:1000,cached:600,write:100,output:200,reasoning:150})
    const r=buildTokenEfficiencyReport({days:7},NOW)
    expect(r.totals.tokens).toEqual({requests:1,uncachedInput:400,cacheWrite:100,cachedInput:600,output:200,reasoning:150,headline:600})
    expect(r.totals.headlinePerTask).toBe(600)
    expect(r.totals.pointsPerMTok).toBeCloseTo(10_000)
    expect(JSON.stringify(r)).not.toMatch(/"[^" ]*(?:usd|pct)[^" ]*":/i)
  })
  it('counts v2 points at their net credit only for live work at the current version, with a covered duplicate\'s tokens and no double count',()=>{
    const v2=(id:string,state:string,points:number|null,credited:number|null,o:{version?:string;liveAt?:number}={})=>db().prepare(`INSERT INTO work_points_v2 (task_id,version,state,points,credited_points,live_at,requested_at,origin_kind,created_at,updated_at)
      VALUES (?,?,?,?,?,?,0,'user',0,0)`).run(id,o.version ?? currentWorkPointsVersion(),state,points,credited,o.liveAt ?? AT)
    for (const id of ['child','parent','duplicate','waiting','old','stale']) { task(id,{credited:5}); request({id:`r-${id}`,task:id,input:100_000,output:0}) }
    // The parent was judged 13 for the whole delivery; its child's 8 are subtracted.
    v2('child','credited',8,8); v2('parent','credited',13,5); v2('duplicate','covered',8,0); v2('waiting','unverified',null,null,{liveAt:undefined})
    v2('old','credited',21,21,{liveAt:NOW-30*DAY}); v2('stale','credited',13,13,{version:'v2/older'})
    const r=buildTokenEfficiencyReport({days:7},NOW)
    expect(r.totals).toMatchObject({pointsV2:13,creditedPoints:30})
    expect(r.totals.pointsV2PerMTok).toBeCloseTo(13/0.3)
  })
  it('splits task points by exact token shares and keeps model/effort separate',()=>{
    task('A',{credited:6})
    request({id:'a',task:'A',input:100,output:0,lane:'codex1',model:'gpt-6-astra'})
    request({id:'b',task:'A',input:300,output:0,lane:'codex2',model:'gpt-6.1-sol',effort:'low'})
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.groups.find(g=>g.dimension==='lane'&&g.key==='codex1')).toMatchObject({tasks:1,points:1.5,tokens:{headline:100}})
    expect(r.groups.find(g=>g.dimension==='lane'&&g.key==='codex2')).toMatchObject({points:4.5})
    expect(r.totals.models.map(m=>m.model).sort()).toEqual(['gpt-6-astra','gpt-6.1-sol'])
    expect(r.groups.find(g=>g.dimension==='model'&&g.label==='gpt-6.1-sol · low')?.points).toBe(4.5)
    expect(r.groups.every(g=>g.thin)).toBe(true)
  })
  it('groups whole tasks by tier and project and uses all-time task tokens',()=>{
    seed()
    request({id:'old',task:'A',at:NOW-40*DAY,input:200,output:0})
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.days).toBe(14)
    expect(r.groups.find(g=>g.dimension==='tier'&&g.key==='large')).toMatchObject({tasks:1,points:4,tokens:{headline:2_000_200}})
    expect(r.groups.filter(g=>g.dimension==='project').map(g=>g.label).sort()).toEqual(['Atelier','未分專案'])
    expect(r.totals.tokens.headline).toBe(3_400_200)
  })
  it('keeps credited work and its model totals when the task has since been deleted',()=>{
    task('gone',{credited:6})
    request({id:'kept',task:'gone',input:100,output:20})
    db().prepare("DELETE FROM tasks WHERE id='gone'").run()
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.totals).toMatchObject({tasksDelivered:1,creditedPoints:6,tokens:{headline:120},headlinePerTask:120})
    expect(r.totals.models.reduce((n,m)=>n+m.tokens.headline,0)).toBe(r.totals.tokens.headline)
    expect(r.groups.find(g=>g.dimension==='project')).toMatchObject({label:'未分專案',points:6,tokens:{headline:120}})
  })
  it('uses legacy run totals only when no requests exist anywhere on their session',()=>{
    seed()
    db().prepare("UPDATE token_usage_events SET session_id='root' WHERE ref_id='sA'").run()
    request({id:'req',session:'root',task:'A',stage:'sA',input:50,output:20})
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.totals.tokens.headline).toBe(2_400_070)
    expect(r.coverage.runTotalTokens).toBe(2_400_000)
    // Request outside the window still suppresses a run-total in the window.
    db().prepare("UPDATE model_requests SET at=? WHERE id='req'").run(NOW-40*DAY)
    expect(buildTokenEfficiencyReport({},NOW).coverage.runTotalTokens).toBe(2_400_000)
  })
  it('recovers the model and lane of old rows from stage records without price aliasing',()=>{
    seed()
    db().prepare("UPDATE task_stage_records SET model='opus',lane='claude' WHERE id='sA'").run()
    db().prepare("UPDATE token_usage_events SET model=NULL,account=NULL WHERE ref_id='sA'").run()
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.groups.find(g=>g.dimension==='lane'&&g.key==='claude')?.tokens.headline).toBe(3_000_000)
    expect(r.models.find(m=>m.model==='opus')?.tokens.headline).toBe(1_000_000)
  })
  it('includes native subagents in visit totals, rework and retries without double counting reasoning, also after the live task is deleted',()=>{
    seed();db().prepare('DELETE FROM token_usage_events').run()
    request({id:'first',task:'B',stage:'s1',visit:'d1',input:100,output:0})
    request({id:'retry',task:'B',stage:'s1',visit:'d1',attempt:2,input:100,output:0})
    request({id:'back',task:'B',stage:'s3',visit:'d2',attempt:2,input:200,output:0})
    request({id:'child',task:'B',stage:'s3',visit:'d2',kind:'subagent',parent:'stage',input:100,output:0})
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.totals.firstPassShare).toBeCloseTo(0.2)
    expect(r.totals).toMatchObject({reworkTokenShare:0.6,retryTokenShare:0.2})
    expect(r.steps.find(s=>s.nodeId==='dev')).toMatchObject({visits:2,attempts:2,tokensPerVisit:{headline:250},subagentShare:0.2,reworkShare:0.5,reworkTokenShare:0.6,retryTokenShare:0.6})
    expect(r.steps.find(s=>s.nodeId==='review')).toMatchObject({rejectionRate:1})
    expect(r.steps[0].nodeId).toBe('dev')
    // Rework classification and stage visits survive deletion of the live task records.
    db().prepare("UPDATE model_requests SET node_id='dev',is_rework=CASE WHEN visit_id='d2' THEN 1 ELSE 0 END").run()
    // Snapshots and work credit have no cascading FK to the deleted task.
    db().prepare("DELETE FROM tasks WHERE id='B'").run()
    db().prepare("DELETE FROM task_stage_records WHERE task_id='B'").run()
    db().prepare("DELETE FROM task_node_visits WHERE task_id='B'").run()
    const kept=buildTokenEfficiencyReport({},NOW)
    expect(kept.totals.firstPassShare).toBeCloseTo(0.2)
    expect(kept.totals).toMatchObject({reworkTokenShare:0.6,retryTokenShare:0.2,unclassifiedTokenShare:0})
    expect(kept.steps.find(s=>s.nodeId==='dev')).toMatchObject({visits:2,attempts:2,tokensPerVisit:{headline:250},subagentShare:0.2,reworkShare:0.5,reworkTokenShare:0.6,unclassifiedTokenShare:0})
  })
  it('keeps missing historical rework evidence unknown and does not invent visits without a node',()=>{
    task('gone',{credited:6})
    request({id:'legacy',task:'gone',stage:'old-stage',visit:'old-visit',input:300,output:0,attempt:2})
    request({id:'no-node',task:'gone',stage:'lost-stage',input:100,output:0})
    request({id:'chat',task:'gone',kind:'task_chat',input:100,output:0})
    db().prepare("UPDATE model_requests SET node_id='deleted-node' WHERE id='legacy'").run()
    db().prepare("DELETE FROM tasks WHERE id='gone'").run()
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.totals.firstPassShare).toBeCloseTo(0.2)
    expect(r.totals).toMatchObject({reworkTokenShare:0,retryTokenShare:0,unclassifiedTokenShare:0.8})
    expect(r.steps).toHaveLength(1)
    expect(r.steps[0]).toMatchObject({nodeId:'deleted-node',nodeName:'deleted-node',visits:1,attempts:1,tokensPerVisit:{headline:300},reworkShare:null,unclassifiedTokenShare:1})
  })
  it('keeps stage-less human emissions out of the rejection-rate population and retained visits from diluting it',()=>{
    seed()
    visit('r2','B','review',2);visit('d3','B','dev',3)
    db().prepare("INSERT INTO workflow_tokens (id,task_id,edge_id,to_node_id,source_key,source_visit_id,status,consumed_by_visit_id,created_at) VALUES ('k2','B','back','dev','r2','r2','consumed','d3',9)").run()
    expect(buildTokenEfficiencyReport({},NOW).steps.find(s=>s.nodeId==='review')).toMatchObject({visits:1,rejectionRate:1})
    task('gone',{workflowId:'wS',credited:4})
    request({id:'retained-review',task:'gone',stage:'gone-review-stage',visit:'gone-review-visit',input:100,output:0})
    db().prepare("UPDATE model_requests SET node_id='review',is_rework=0 WHERE id='retained-review'").run()
    db().prepare("DELETE FROM tasks WHERE id='gone'").run()
    expect(buildTokenEfficiencyReport({},NOW).steps.find(s=>s.nodeId==='review')).toMatchObject({visits:2,rejectionRate:null})
  })
  it('separates every kind, helper purpose and subagent overhead from delivered work',()=>{
    task('A',{credited:6})
    request({id:'stage',task:'A',input:100,output:0})
    request({id:'tc',task:'A',kind:'task_chat',input:100,output:0})
    request({id:'subtask',task:'A',kind:'subagent',parent:'stage',input:100,output:0})
    for(const kind of ['user_chat','owner','helper','schedule']) request({id:kind,kind,input:100,output:0,purpose:'task-routing'})
    request({id:'suboh',task:'A',kind:'subagent',parent:'owner',input:100,output:0})
    request({id:'unknown',kind:'unknown',input:100,output:0})
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.totals.tokens.headline).toBe(300)
    expect(r.totals.overheadTokenShare).toBe(5/8)
    expect(new Set(r.kinds.map(k=>k.kind)).size).toBe(7)
    expect(r.overhead.find(o=>o.label==='task-routing')).toMatchObject({kind:'helper',share:1/8,tokens:{headline:100}})
    expect(r.overhead.find(o=>o.kind==='subagent')).toMatchObject({tokens:{headline:100}})
  })
  it('reports coverage from request tokens including unattributed requests',()=>{
    task('A',{credited:1}); request({id:'yes',task:'A',input:980,output:0}); request({id:'no',kind:'unknown',input:20,output:0})
    expect(buildTokenEfficiencyReport({},NOW).coverage).toMatchObject({coverage:0.98,met:false,scanPending:true})
    // A finalized historical gap has a completed attribution pass; its 2% stays
    // in the denominator without blocking the numeric coverage threshold.
    db().prepare("UPDATE model_requests SET unattributed_reason='no_atelier_run',attributed_at=? WHERE id='no'").run(NOW)
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.coverage).toMatchObject({coverage:0.98,target:0.98,met:true,sessionTokens:1000,attributedTokens:980,deliveredTasks:1,deliveredTasksScored:1})
    expect(r.coverage.unattributed).toContainEqual({reason:'no_atelier_run',tokens:20})
  })
  it('keeps empty denominators null, zero-token task points present and cache-only input out of headline tokens',()=>{
    const r=buildTokenEfficiencyReport({},NOW)
    expect(r.totals).toMatchObject({tasksDelivered:0,headlinePerTask:null,pointsPerMTok:null,pointsV2:0,pointsV2PerMTok:null,overheadTokenShare:null})
    expect(r.coverage.coverage).toBeNull()
    expect(r.stepCellCoverage).toEqual({visits:0,knownVisits:0,visitShare:null,tokens:0,knownTokens:0,tokenShare:null})
    task('empty',{credited:4})
    const next=buildTokenEfficiencyReport({},NOW)
    expect(next.totals).toMatchObject({tasksDelivered:1,headlinePerTask:0,pointsPerMTok:null,creditedPoints:4})
    expect(next.groups.find(g=>g.dimension==='lane')).toMatchObject({key:'unknown',points:4})
    task('A',{credited:4}); stage('s','A','n','v'); assess('A',0,1)
    request({id:'cached',task:'A',stage:'s',input:900,cached:900,output:0})
    const cached=buildTokenEfficiencyReport({},NOW)
    expect(cached.totals.tokens).toMatchObject({headline:0,cachedInput:900})
    expect(cached.groups.find(g=>g.dimension==='lane')).toMatchObject({key:'unknown',points:8,tokens:{headline:0,cachedInput:900}})
    expect(cached.stepCellCoverage).toMatchObject({visits:1,knownVisits:1,visitShare:1,tokens:0,tokenShare:null})
    expect(cached.stepCells[0].tokensPerVisit).toMatchObject({headline:0,cachedInput:900})
  })
})
