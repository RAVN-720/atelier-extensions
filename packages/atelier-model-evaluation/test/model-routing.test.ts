import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { installEvaluation } from './install'
// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { migrateModelRouting } from '@atelier-main/db/model-routing'
import { migrateChangeRecords } from '@atelier-main/db/change-records'
import { modelRoutingRetryModel, reconcileModelRouting, selectModelRouting, setModelTaskProfile, startModelTrial, stopModelTrial } from '@atelier-main/model-routing'
import type { ModelTrialStartInput } from '@atelier-shared/contracts/model-routing'
let db: Database.Database
const cell = { category: 'extract' as const, complexity: 1 as const, workload: 1 as const }
const presets = [{ id: 'p1', presetHash: 'hash1' }]
const base: ModelTrialStartInput = { requestId: 'start', nodeId: 'n', candidateBenchmarkId: 'candidate', incumbentBenchmarkId: 'incumbent', objective: 'cost', rationale: 'Measure the smaller model', acceptance: { nodeId: 'review', field: 'decision', pass: 'approved', fail: ['rejected'] } }
const t0 = 100_000
function benchmark(id: string, model: string, passed = true) {
  db.prepare('INSERT INTO model_benchmarks (id,request_id,input_json,status,result_json,created_at) VALUES (?,?,?,\'done\',?,?)').run(id, id, '{}', JSON.stringify({ presetId: 'p1', presetHash: 'hash1', cell, runtime: 'codex', model, passed }), t0 - 100)
}
beforeEach(() => { installEvaluation();
  db = new Database(':memory:')
  db.exec(`CREATE TABLE workflow_nodes (id TEXT PRIMARY KEY,workflow_id TEXT,kind TEXT,assignee_type TEXT,model TEXT,output_schema TEXT,goal TEXT,model_tier TEXT);
    CREATE TABLE workflow_edges (id TEXT PRIMARY KEY,workflow_id TEXT,from_node_id TEXT,to_node_id TEXT,label TEXT);
    CREATE TABLE tasks (id TEXT PRIMARY KEY,title TEXT,notes TEXT,workflow_id TEXT,status TEXT,complexity TEXT,created_at INTEGER,completed_at INTEGER,closure TEXT);
    CREATE TABLE task_stage_records (id TEXT PRIMARY KEY,task_id TEXT,node_id TEXT,visit_id TEXT,status TEXT,model TEXT,lane TEXT,created_at INTEGER,completed_at INTEGER,error TEXT,error_code TEXT,output TEXT,decided_by TEXT);
    CREATE TABLE task_node_visits (id TEXT PRIMARY KEY,task_id TEXT,node_id TEXT,status TEXT,routed_at INTEGER,completed_at INTEGER);
    CREATE TABLE workflow_tokens (id TEXT PRIMARY KEY,task_id TEXT,status TEXT,source_visit_id TEXT,consumed_by_visit_id TEXT);
    INSERT INTO workflow_nodes (id,workflow_id,kind,assignee_type,model,output_schema,goal) VALUES ('n','wf','stage','codex','old','{}','Extract'),('review','wf','stage','codex','judge','{"properties":{"decision":{"enum":["approved","rejected"]}}}','Review'),('end','wf','end',NULL,NULL,'{}','End');
    INSERT INTO workflow_edges VALUES ('e1','wf','n','review',NULL),('e2','wf','review','end','approved');`)
  migrateModelRouting(db); migrateChangeRecords(db)
  benchmark('candidate', 'new'); benchmark('incumbent', 'old')
})
afterEach(() => db.close())
function start(input = base) { return startModelTrial(db, input, presets, t0) }
function fresh(id: string, options: { runtime?: 'codex' | 'claude'; fresh?: boolean; now?: number; model?: string } = {}) {
  if (!db.prepare('SELECT 1 FROM tasks WHERE id=?').get(id)) db.prepare('INSERT INTO tasks (id,title,notes,workflow_id,status,complexity,created_at) VALUES (?,?,?,?,?,?,?)').run(id, id, 'same scope', 'wf', 'in_progress', JSON.stringify({ reason: 'Explicit bounded fixture', level: 1, dimensions: { uncertainty: 0 }, estimatedSteps: 2 }), t0 + 1)
  return selectModelRouting(db, { taskId: id, nodeId: 'n', visitId: `v-${id}`, recordId: `r-${id}`, runtime: options.runtime ?? 'codex', model: options.model ?? 'old', fresh: options.fresh ?? true, now: options.now ?? t0 + 10 })
}
function executed(id: string, status = 'done', errorCode: string | null = null) {
  db.prepare('INSERT INTO task_stage_records (id,task_id,node_id,visit_id,status,model,lane,created_at,completed_at,error_code) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`r-${id}`, id, 'n', `v-${id}`, status, 'new', 'codex1', t0 + 10, t0 + 20, errorCode)
  db.prepare('INSERT INTO task_node_visits VALUES (?,?,?,?,?,?)').run(`v-${id}`, id, 'n', 'done', t0 + 20, t0 + 20)
}
function accepted(id: string, decision = 'approved', causal = true) {
  executed(id)
  db.prepare('INSERT INTO task_stage_records (id,task_id,node_id,visit_id,status,model,lane,created_at,completed_at,output) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`check-${id}`, id, 'review', `checkv-${id}`, 'done', 'judge', 'codex1', t0 + 30, t0 + 40, JSON.stringify({ decision }))
  db.prepare('INSERT INTO task_node_visits VALUES (?,?,?,?,?,?)').run(`checkv-${id}`, id, 'review', 'done', t0 + 40, t0 + 40)
  db.prepare('INSERT INTO task_node_visits VALUES (?,?,?,?,?,?)').run(`end-${id}`, id, 'end', 'done', t0 + 50, t0 + 50)
  if (causal) db.prepare('INSERT INTO workflow_tokens VALUES (?,?,?,?,?)').run(`k1-${id}`, id, 'consumed', `v-${id}`, `checkv-${id}`)
  db.prepare('INSERT INTO workflow_tokens VALUES (?,?,?,?,?)').run(`k2-${id}`, id, 'consumed', `checkv-${id}`, `end-${id}`)
  db.prepare("UPDATE tasks SET status='done',completed_at=? WHERE id=?").run(t0 + 50, id)
}
function state(id: string) { return (db.prepare('SELECT status FROM model_routing_trials WHERE id=?').get(id) as { status: string }).status }
function passes(id: string) { return (db.prepare("SELECT count(*) n FROM model_routing_assignments WHERE trial_id=? AND status='passed'").get(id) as { n: number }).n }
it('requires both baseline and candidate to pass the same current preset', () => {
  db.prepare("UPDATE model_benchmarks SET result_json=json_set(result_json,'$.passed',json('false')) WHERE id='candidate'").run()
  expect(() => start()).toThrow(/must pass/)
  expect(() => startModelTrial(db, base, [{ id: 'p1', presetHash: 'changed' }], t0)).toThrow()
})
it('rejects self review, nonexistent schema verdicts, and runtime mismatch', () => {
  expect(() => start({ ...base, acceptance: { ...base.acceptance, nodeId: 'n' } })).toThrow(/independent/)
  expect(() => start({ ...base, acceptance: { ...base.acceptance, pass: 'fine' } })).toThrow(/schema/)
  db.prepare("UPDATE workflow_nodes SET assignee_type='claude' WHERE id='n'").run()
  expect(() => start()).toThrow(/incumbent/)
})
it('is idempotent and rejects conflicting request reuse', () => {
  expect(start()).toEqual(start())
  expect(() => start({ ...base, rationale: 'different' })).toThrow(/Request ID/)
})
it('a trial from before tiers goes on once its node has one', () => {
  start(); db.prepare("UPDATE workflow_nodes SET model_tier='main' WHERE id='review'").run()
  expect(fresh('yes')).toBe('new')
})
const OLDER_PAUSE = '工作流程或驗收條件已改變；保留目前設定並暫停試用。'
/** What a release from before tiers does to every active trial it finds; its restored parent is paused right after. */
const rollback = (...ids: string[]) => { for (const id of ids) {
  db.prepare("UPDATE model_routing_trials SET status='paused',reason=? WHERE id=?").run(OLDER_PAUSE, id)
  db.prepare("UPDATE model_routing_assignments SET status='inconclusive',reason=?,settled_at=1 WHERE trial_id=? AND status='pending'").run(`Trial stopped: ${OLDER_PAUSE}`, id)
} }
const resumed = () => db.prepare("SELECT request_id AS id FROM change_records WHERE request_id LIKE '%:resumed:%'").all()
/** An accepted trial and the one built on it. */
function chain() {
  const parent = start().trialId
  db.prepare("UPDATE model_routing_trials SET status='promoted' WHERE id=?").run(parent)
  benchmark('next', 'newest')
  const child = start({ ...base, requestId: 'child', incumbentBenchmarkId: 'candidate', candidateBenchmarkId: 'next' }).trialId
  reconcileModelRouting(db, t0 + 10)
  return { parent, child }
}
it('a trial an older release paused after a rollback goes on, with its pending work; twice as well', () => {
  const id = start().trialId
  fresh('yes'); reconcileModelRouting(db, t0 + 10)
  for (const now of [t0 + 20, t0 + 30]) {
    rollback(id); reconcileModelRouting(db, now)
    expect(state(id)).toBe('probation')
    expect(db.prepare('SELECT status, reason FROM model_routing_assignments').all()).toEqual([{ status: 'pending', reason: null }])
  }
  expect(resumed()).toHaveLength(2)
})
it('one whose stage changed meanwhile stays paused, and says nothing', () => {
  const id = start().trialId; reconcileModelRouting(db, t0 + 10)
  rollback(id); db.prepare("UPDATE workflow_nodes SET goal='else' WHERE id='n'").run()
  for (const now of [t0 + 20, t0 + 30]) reconcileModelRouting(db, now)
  expect(state(id)).toBe('paused'); expect(resumed()).toEqual([])
})
it('one a real edit paused is never resumed: not by undoing the edit, nor on the first start after the deploy', () => {
  const id = start().trialId; reconcileModelRouting(db, t0 + 10)
  db.prepare("UPDATE workflow_nodes SET goal='else' WHERE id='n'").run(); reconcileModelRouting(db, t0 + 20)
  db.prepare("UPDATE workflow_nodes SET goal='Extract' WHERE id='n'").run(); reconcileModelRouting(db, t0 + 30)
  expect(state(id)).toBe('paused')
  // Paused before this release ever saw it active: that release had no rollback to blame.
  db.prepare('DELETE FROM model_routing_seen').run(); rollback(id); reconcileModelRouting(db, t0 + 40)
  expect(state(id)).toBe('paused'); expect(resumed()).toEqual([])
})
it('one trial that cannot be resumed or read stays as it is, is said once, and keeps nothing else from starting', () => {
  const id = start().trialId; reconcileModelRouting(db, t0 + 10)
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  rollback(id); db.prepare("UPDATE model_routing_trials SET input_json='{' WHERE id=?").run(id)
  db.prepare("INSERT INTO model_routing_trials SELECT 'other','other','{','other-node',cell_json,runtime,incumbent,candidate,node_fingerprint,NULL,preset_hash,candidate_benchmark_id,incumbent_benchmark_id,'probation',NULL,created_at,updated_at,policy_identity FROM model_routing_trials WHERE id=?").run(id)
  for (const now of [t0 + 20, t0 + 30]) reconcileModelRouting(db, now)
  expect([state(id), state('other')]).toEqual(['paused', 'probation'])
  expect(error).toHaveBeenCalledTimes(2)
  expect(fresh('anything')).toBe('old')
  db.prepare("UPDATE model_routing_trials SET node_id='n',cell_json='{' WHERE id='other'").run()
  expect(fresh('another')).toBe('old')
  error.mockRestore()
})
it('one that fails half way is not half resumed', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { parent, child } = chain()
  rollback(parent, child)
  db.exec("CREATE TRIGGER no_audit BEFORE INSERT ON change_records WHEN NEW.request_id LIKE '%:resumed:%' BEGIN SELECT RAISE(ABORT, 'no audit'); END")
  reconcileModelRouting(db, t0 + 20)
  expect([state(child), state(parent)]).toEqual(['paused', 'paused'])
  db.exec('DROP TRIGGER no_audit')
  reconcileModelRouting(db, t0 + 30)
  expect([state(child), state(parent)]).toEqual(['probation', 'superseded'])
  error.mockRestore()
})
it('a trial the user stopped, or whose cell has another one by now, stays stopped', () => {
  const id = start().trialId; reconcileModelRouting(db, t0 + 10)
  db.prepare("UPDATE model_routing_trials SET status='paused',reason='user' WHERE id=?").run(id); reconcileModelRouting(db)
  expect(state(id)).toBe('paused')
  rollback(id)
  db.prepare("INSERT INTO model_routing_trials SELECT 'other','other',input_json,node_id,cell_json,runtime,incumbent,candidate,node_fingerprint,parent_trial_id,preset_hash,candidate_benchmark_id,incumbent_benchmark_id,'probation',NULL,created_at,updated_at,policy_identity FROM model_routing_trials WHERE id=?").run(id)
  reconcileModelRouting(db)
  expect(state(id)).toBe('paused')
})
it('only exact cells enroll; retries, runtime fallback and unknown profiles keep incumbent', () => {
  start(); expect(fresh('retry', { fresh: false })).toBe('old'); expect(fresh('runtime', { runtime: 'claude' })).toBe('old')
  fresh('unknown', { fresh: false }); db.prepare("UPDATE tasks SET complexity=NULL WHERE id='unknown'").run()
  expect(fresh('unknown')).toBe('old')
  fresh('large', { fresh: false }); db.prepare("UPDATE tasks SET complexity=? WHERE id='large'").run(JSON.stringify({ reason: 'Assessed fixture', level: 5, dimensions: { uncertainty: 2 }, estimatedSteps: 2 }))
  expect(fresh('large')).toBe('old'); expect(fresh('yes')).toBe('new')
})
it('freezes explicit profiles before dispatch and prohibits later edits', () => {
  start(); fresh('x', { fresh: false })
  const input = { requestId: 'profile', taskId: 'x', nodeId: 'n', cell, reason: 'Known bounded extraction' }
  expect(setModelTaskProfile(db, input)).toEqual(setModelTaskProfile(db, input))
  expect(() => setModelTaskProfile(db, { ...input, requestId: 'again' })).toThrow(/frozen/)
  expect(fresh('x')).toBe('new'); executed('x')
  expect(() => setModelTaskProfile(db, { ...input, requestId: 'late' })).toThrow(/immutable/)
})
it('reserves one in-flight natural task and counts distinct final accepted tasks once', () => {
  const trial = start()
  expect(fresh('one')).toBe('new'); expect(fresh('two')).toBe('old')
  accepted('one'); reconcileModelRouting(db, t0 + 60); reconcileModelRouting(db, t0 + 61)
  expect(passes(trial.trialId)).toBe(1); expect(fresh('one')).toBe('old'); expect(fresh('two')).toBe('new')
})
it('promotes on exactly five final acceptances, withholds sixth while fifth pending', () => {
  const trial = start()
  for (let i = 1; i <= 5; i++) {
    expect(fresh(`t${i}`)).toBe('new')
    if (i === 5) expect(fresh('six')).toBe('old')
    accepted(`t${i}`); reconcileModelRouting(db, t0 + 60 + i)
    expect(state(trial.trialId)).toBe(i === 5 ? 'promoted' : 'probation')
  }
  expect(fresh('six')).toBe('new'); expect(passes(trial.trialId)).toBe(5)
})
it('rejects manual closes and unrelated parallel approvals', () => {
  const trial = start(); fresh('x'); accepted('x', 'approved', false); reconcileModelRouting(db, t0 + 60)
  expect(state(trial.trialId)).toBe('paused'); expect(passes(trial.trialId)).toBe(0)
})
it('does not count human-overridden candidate output', () => {
  const trial = start(); fresh('x'); accepted('x')
  db.prepare("UPDATE task_stage_records SET decided_by='human' WHERE id='r-x'").run()
  reconcileModelRouting(db, t0 + 60); expect(state(trial.trialId)).toBe('paused')
})
it('rolls back immediately on independent rejection before final task completion', () => {
  const trial = start(); fresh('x'); accepted('x', 'rejected')
  db.prepare("UPDATE tasks SET status='in_progress' WHERE id='x'").run()
  reconcileModelRouting(db, t0 + 60); expect(state(trial.trialId)).toBe('rolled_back'); expect(fresh('next')).toBe('old')
})
it('treats invalid output as quality failure but quota as inconclusive', () => {
  const trial = start(); fresh('x'); executed('x', 'failed', 'no_metadata')
  reconcileModelRouting(db, t0 + 60); expect(state(trial.trialId)).toBe('rolled_back')
})
it('pauses on infrastructure failure and preserves the running task', () => {
  const trial = start(); fresh('x'); executed('x', 'failed', 'rate_limit_exceeded')
  reconcileModelRouting(db, t0 + 60); expect(state(trial.trialId)).toBe('paused'); expect(fresh('next')).toBe('old')
  expect(db.prepare("SELECT 1 FROM tasks WHERE id='x'").get()).toBeTruthy()
})
it('does not let rescue or a changed scope count as success', () => {
  const trial = start(); fresh('x'); accepted('x')
  db.prepare("UPDATE tasks SET notes='new scope' WHERE id='x'").run()
  reconcileModelRouting(db, t0 + 60); expect(state(trial.trialId)).toBe('paused')
})
it('withdraws promotion after a fast reopen/reclose that leaves status done', () => {
  const trial = start()
  for (let i = 1; i <= 5; i++) { fresh(`t${i}`); accepted(`t${i}`); reconcileModelRouting(db, t0 + 60 + i) }
  expect(state(trial.trialId)).toBe('promoted')
  db.prepare("UPDATE tasks SET completed_at=? WHERE id='t1'").run(t0 + 100)
  reconcileModelRouting(db, t0 + 110); expect(state(trial.trialId)).toBe('rolled_back')
})
it('does not overwrite a concurrent workflow edit', () => {
  const trial = start(); db.prepare("UPDATE workflow_nodes SET model='human-choice' WHERE id='n'").run()
  expect(fresh('x', { model: 'human-choice' })).toBe('human-choice'); expect(state(trial.trialId)).toBe('paused')
  expect((db.prepare("SELECT model FROM workflow_nodes WHERE id='n'").get() as { model: string }).model).toBe('human-choice')
})
it('tests a successor against the promoted incumbent and restores it on rollback', () => {
  const trial = start()
  for (let i = 1; i <= 5; i++) { fresh(`t${i}`); accepted(`t${i}`); reconcileModelRouting(db, t0 + 60 + i) }
  benchmark('next-model', 'newer')
  const next = start({ ...base, requestId: 'next', candidateBenchmarkId: 'next-model', incumbentBenchmarkId: 'candidate' })
  expect(fresh('trial2')).toBe('newer'); expect(fresh('parallel')).toBe('new')
  stopModelTrial(db, { requestId: 'stop', trialId: next.trialId, reason: 'Stop experiment' }, t0 + 80)
  expect(state(trial.trialId)).toBe('promoted'); expect(fresh('after')).toBe('new')
  expect(modelRoutingRetryModel(db, {recordId:'r-trial2',nodeId:'n',runtime:'codex',model:'old'})).toBe('new')
  expect(modelRoutingRetryModel(db, {recordId:'r-trial2',nodeId:'n',runtime:'codex',model:'explicit-fallback'})).toBe('explicit-fallback')
  db.prepare("INSERT INTO task_stage_records (id,task_id,node_id,visit_id,status,model,lane,created_at) VALUES ('retry-c','trial2','n','v-trial2','failed','new','codex1',?)").run(t0+90)
  expect(modelRoutingRetryModel(db, {recordId:'retry-c',nodeId:'n',runtime:'codex',model:'old'})).toBe('new')
})

it('rechecks a restored parent before dispatch when its old task reopened while superseded', () => {
  const trial = start()
  for (let i = 1; i <= 5; i++) { fresh(`t${i}`); accepted(`t${i}`); reconcileModelRouting(db, t0 + 60 + i) }
  benchmark('next-model', 'newer')
  const next = start({ ...base, requestId: 'next', candidateBenchmarkId: 'next-model', incumbentBenchmarkId: 'candidate' })
  db.prepare("UPDATE tasks SET status='in_progress' WHERE id='t1'").run()
  stopModelTrial(db, { requestId: 'stop-next', trialId: next.trialId, reason: 'Stop' }, t0 + 80)
  expect(state(trial.trialId)).toBe('rolled_back')
  expect(fresh('after-parent-failure')).toBe('old')
})

it.each(['legacy', 'upgraded'])('does not sample or promote a %s policy trial', mode => {
  const trial = start().trialId
  for (let i = 1; i <= 5; i++) {
    expect(fresh(`provenance-${i}`)).toBe('new')
    accepted(`provenance-${i}`)
    if (i < 5) reconcileModelRouting(db, t0 + 60 + i)
  }
  if (mode === 'legacy') db.prepare('UPDATE model_routing_trials SET policy_identity=NULL WHERE id=?').run(trial)
  else installEvaluation('different-package-content')
  expect(fresh('not-sampled')).toBe('old')
  reconcileModelRouting(db, t0 + 100)
  expect(db.prepare('SELECT status FROM model_routing_trials WHERE id=?').get(trial)).toEqual({ status: 'probation' })
  expect(db.prepare('SELECT * FROM model_routing_assignments WHERE trial_id=?').all(trial)).toHaveLength(5)
  expect(start()).toEqual({ trialId: trial, status: 'probation', cell })
})

it('retains assigned incumbent retry after removing the evaluation feature', () => {
  const trial = start().trialId
  expect(fresh('assigned')).toBe('new')
  const before = db.prepare('SELECT * FROM model_routing_assignments WHERE trial_id=?').all(trial)
  resetExtensionsForTest()
  expect(modelRoutingRetryModel(db, { recordId: 'r-assigned', nodeId: 'n', runtime: 'codex', model: 'old' })).toBe('old')
  expect(db.prepare('SELECT * FROM model_routing_assignments WHERE trial_id=?').all(trial)).toEqual(before)
})

it('checks for later independent rejection even after a routed approval', () => {
  const trial = start()
  fresh('x')
  accepted('x')
  db.prepare('INSERT INTO task_node_visits VALUES (?,?,?,?,?,?)')
    .run('second', 'x', 'review', 'done', t0 + 48, t0 + 48)
  db.prepare('INSERT INTO workflow_tokens VALUES (?,?,?,?,?)')
    .run('again', 'x', 'consumed', 'checkv-x', 'second')
  db.prepare('INSERT INTO task_stage_records (id,task_id,node_id,visit_id,status,model,lane,created_at,completed_at,output) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('later', 'x', 'review', 'second', 'done', 'judge', 'codex1', t0 + 45, t0 + 48, JSON.stringify({ decision: 'rejected' }))
  reconcileModelRouting(db, t0 + 60)
  expect(state(trial.trialId)).toBe('rolled_back')
  expect(passes(trial.trialId)).toBe(0)
})
