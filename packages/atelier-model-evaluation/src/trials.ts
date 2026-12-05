import { deriveModelCell } from './classifier'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ModelTaskCell, ModelTrialStartInput } from '@atelier-shared/contracts/model-routing'
import type { ModelRoutingPolicyHost, Trial, Assignment, Row } from '@atelier-main/model-routing'
export function createTrialPolicy(host: ModelRoutingPolicyHost) {
  const { currentTrialPolicy, required, validateModelCell, reconcileModelRouting, row, nodeRowModel, fingerprint, sameNode, readable, available, taskFingerprint, classifyAgentFailure, isAccountId, accountVendor, ValidationError, commitTrial, claimAssignment, settleAssignment, transition } = host
  const json = (value: unknown) => JSON.stringify(value)
function taskCell(db: Database.Database, task: Row, nodeId: string, category: ModelTaskCell['category']): ModelTaskCell | null {
  const fixed = row(db, 'SELECT cell_json FROM model_task_profiles WHERE task_id=? AND node_id=?', String(task.id), nodeId)
  if (fixed) return JSON.parse(String(fixed.cell_json)) as ModelTaskCell
  try { return deriveModelCell(typeof task.complexity === 'string' ? JSON.parse(task.complexity) : task.complexity, category) } catch { return null }
}
function startModelTrial(db: Database.Database, input: ModelTrialStartInput, currentPresets: Array<{ id: string; presetHash: string }>, now = Date.now()) {
  required(input.rationale, 'rationale', 1000)
  if (!['quality', 'cost', 'latency'].includes(input.objective)) throw new ValidationError('Invalid objective')
  const gate = input.acceptance
  if (!gate || !gate.nodeId || !gate.field || !gate.pass || !Array.isArray(gate.fail) || !gate.fail.length || gate.fail.includes(gate.pass) || gate.fail.some(x => typeof x !== 'string' || !x)) throw new ValidationError('An independent explicit acceptance gate is required')
    reconcileModelRouting(db, now)
    const load = (id: string) => {
      const b = row(db, "SELECT * FROM model_benchmarks WHERE id=? AND status='done'", required(id, 'benchmarkId'))
      if (!b?.result_json) throw new ValidationError('Completed benchmark not found')
      return JSON.parse(String(b.result_json)) as { presetId: string; presetHash: string; passed: boolean; runtime: string; model: string; cell: ModelTaskCell }
    }
    const candidate = load(input.candidateBenchmarkId), incumbent = load(input.incumbentBenchmarkId)
    const cell = validateModelCell(candidate.cell)
    if (!candidate.passed || !incumbent.passed || candidate.runtime !== incumbent.runtime || candidate.model === incumbent.model || candidate.presetHash !== incumbent.presetHash || json(cell) !== json(validateModelCell(incumbent.cell))) throw new ValidationError('Candidate and incumbent must pass the same exact preset and runtime')
    if (!currentPresets.some(p => p.id === candidate.presetId && p.presetHash === candidate.presetHash)) throw new ValidationError('Preset changed; benchmark again')
    const node = row(db, 'SELECT * FROM workflow_nodes WHERE id=?', required(input.nodeId, 'nodeId'))
    const verifier = row(db, 'SELECT * FROM workflow_nodes WHERE id=?', gate.nodeId)
    if (!node || !verifier || node.kind !== 'stage' || verifier.kind !== 'stage' || node.id === verifier.id || node.workflow_id !== verifier.workflow_id || node.assignee_type !== candidate.runtime || (!node.model && !node.model_tier) || (!verifier.model && !verifier.model_tier) || nodeRowModel(verifier) === candidate.model) throw new ValidationError('Explicit incumbent and independent verifier must match this workflow')
    const edges = db.prepare('SELECT from_node_id,to_node_id FROM workflow_edges WHERE workflow_id=?').all(node.workflow_id) as Array<{ from_node_id: string; to_node_id: string }>
    const reached = new Set([input.nodeId]); let grew = true
    while (grew) { grew = false; for (const e of edges) if (reached.has(e.from_node_id) && !reached.has(e.to_node_id)) { reached.add(e.to_node_id); grew = true } }
    if (!reached.has(gate.nodeId)) throw new ValidationError('Acceptance gate must be downstream')
    const schema = JSON.parse(String(verifier.output_schema ?? '{}')) as { properties?: Record<string, { enum?: unknown[] }> }
    const values = schema.properties?.[gate.field]?.enum
    if (!values || ![gate.pass, ...gate.fail].every(v => values.includes(v))) throw new ValidationError('Acceptance values must be declared in the verifier output schema')
    // Category is a stage role, so a node cannot silently change category across cells.
    const others = db.prepare("SELECT cell_json FROM model_routing_trials WHERE node_id=? AND status IN ('probation','promoted')").all(input.nodeId) as Array<{ cell_json: string }>
    if (others.some(t => JSON.parse(t.cell_json).category !== cell.category)) throw new ValidationError('Node category conflicts with an active route')
    const parent = db.prepare("SELECT * FROM model_routing_trials WHERE node_id=? AND cell_json=? AND status IN ('probation','promoted')").get(input.nodeId, json(cell)) as Trial | undefined
    if (parent?.status === 'probation') throw new ValidationError('This exact cell already has a trial')
    if ((parent?.candidate ?? nodeRowModel(node)) !== incumbent.model) throw new ValidationError('Benchmark incumbent differs from current effective model')
    const trial: Trial = { id: randomUUID(), node_id: input.nodeId, cell_json: json(cell), runtime: candidate.runtime, incumbent: incumbent.model, candidate: candidate.model,
      parent_trial_id: parent?.id ?? null, node_fingerprint: fingerprint(db, input.nodeId, gate.nodeId), preset_hash: candidate.presetHash, input_json: json(input), status: 'probation', created_at: now }
    commitTrial(db, trial, input, now)
    return { trialId: trial.id, status: trial.status, cell }
}
function selectModelRouting(db: Database.Database, input: { taskId: string; nodeId: string; visitId: string; recordId: string; runtime: 'codex' | 'claude'; model: string | null; fresh: boolean; now?: number }): string | null {
  if (!input.fresh || !available(db)) return input.model
  const now = input.now ?? Date.now()
    reconcileModelRouting(db, now)
    const task = row(db, 'SELECT * FROM tasks WHERE id=?', input.taskId)
    if (!task || task.status !== 'in_progress') return input.model
    const trials = db.prepare("SELECT * FROM model_routing_trials WHERE node_id=? AND runtime=? AND status IN ('probation','promoted') ORDER BY created_at DESC").all(input.nodeId, input.runtime) as Trial[]
    for (const trial of trials.filter(trial => readable(trial) && currentTrialPolicy(trial))) {
      const node = row(db, 'SELECT assignee_type, model_tier, model FROM workflow_nodes WHERE id=?', input.nodeId)
      if (!node || nodeRowModel(node) !== input.model || Number(task.created_at) < trial.created_at) continue
      const trialSpec = JSON.parse(trial.input_json) as ModelTrialStartInput
      if (!sameNode(db, trial, trialSpec.acceptance.nodeId)) continue
      const cell = taskCell(db, task, input.nodeId, (JSON.parse(trial.cell_json) as ModelTaskCell).category)
      if (!cell || json(cell) !== trial.cell_json) continue
      if (row(db, 'SELECT 1 FROM model_routing_assignments WHERE trial_id=? AND task_id=?', trial.id, input.taskId)) return trial.incumbent
      if (trial.status === 'probation' && (row(db, "SELECT 1 FROM model_routing_assignments WHERE trial_id=? AND status='pending'", trial.id) || Number(row(db, "SELECT count(*) AS n FROM model_routing_assignments WHERE trial_id=? AND status='passed'", trial.id)?.n) >= 5)) return trial.incumbent
      claimAssignment(db, trial, input, cell, taskFingerprint(task), now)
      return trial.candidate
    }
    return input.model
}
function settleTrial(db: Database.Database, trial: Trial, now: number) {
 if (!currentTrialPolicy(trial)) return
 const spec = JSON.parse(trial.input_json) as ModelTrialStartInput
      const assignments = db.prepare("SELECT * FROM model_routing_assignments WHERE trial_id=? AND status IN ('pending','passed')").all(trial.id) as Assignment[]
      let stopped = false
      for (const a of assignments) {
        const task = row(db, 'SELECT * FROM tasks WHERE id=?', a.task_id)
        const record = row(db, 'SELECT * FROM task_stage_records WHERE id=?', a.record_id)
        let verdict: 'passed' | 'failed' | 'inconclusive' | null = null, reason = ''
        if (!task || task.status === 'canceled') { verdict = 'inconclusive'; reason = '任務已刪除或取消。' }
        else if (taskFingerprint(task) !== a.task_fingerprint) { verdict = 'inconclusive'; reason = '任務範圍已變更。' }
        else if (a.status === 'passed' && (task.status !== 'done' || task.completed_at !== a.completed_at_seen)) { verdict = 'failed'; reason = '先前通過的任務重新開啟。' }
        else if (!record) { if (now - a.created_at > 120_000) { verdict = 'inconclusive'; reason = '找不到實際執行紀錄。' } }
        else if (record.decided_by === 'human') { verdict = 'inconclusive'; reason = '候選結果由人工覆寫。' }
        else if (record.model !== trial.candidate || (isAccountId(record.lane) ? accountVendor(record.lane) : 'codex') !== trial.runtime) { verdict = 'inconclusive'; reason = '實際模型或 runtime 不符。' }
        else if (record.status === 'failed') {
          const failure = classifyAgentFailure(String(record.error ?? ''), typeof record.error_code === 'string' ? record.error_code : null)
          verdict = failure.kind === 'invalid_output' ? 'failed' : 'inconclusive'; reason = `候選執行未通過：${failure.kind}。`
        } else if (row(db, 'SELECT 1 FROM task_stage_records WHERE task_id=? AND node_id=? AND id<>? AND created_at>=?', a.task_id, a.node_id, a.record_id, a.created_at)) {
          verdict = 'inconclusive'; reason = '候選階段曾重跑或由其他模型接手，不能算成功。'
        } else if (record.status === 'done') {
          const checks = db.prepare("SELECT * FROM task_stage_records WHERE task_id=? AND node_id=? AND status='done' AND created_at>=? ORDER BY created_at").all(a.task_id, spec.acceptance.nodeId, Number(record.completed_at ?? a.created_at)) as Row[]
          const descendants = new Set((db.prepare(`WITH RECURSIVE chain(id) AS (
            SELECT ? UNION SELECT k.consumed_by_visit_id FROM workflow_tokens k JOIN chain c ON k.source_visit_id=c.id
            WHERE k.task_id=? AND k.status='consumed' AND k.consumed_by_visit_id IS NOT NULL)
            SELECT id FROM chain`).all(a.visit_id, a.task_id) as Array<{ id: string }>).map(v => v.id))
          let accepted = false
          for (const check of checks) {
            if (!descendants.has(String(check.visit_id))) continue
            const verifierVisit = row(db, "SELECT 1 FROM task_node_visits WHERE id=? AND status='done' AND routed_at IS NOT NULL", String(check.visit_id))
            if (!verifierVisit) continue
            let output: Row = {}; try { output = JSON.parse(String(check.output ?? '{}')) as Row } catch { /* malformed evidence never passes */ }
            const decision = output[spec.acceptance.field]
            if (spec.acceptance.fail.includes(String(decision))) { verdict = 'failed'; reason = '獨立驗收退件。'; break }
            if (decision === spec.acceptance.pass && check.model && check.model !== trial.candidate) accepted = true
          }
          if (!verdict && task.status === 'done') {
            const end = row(db, "SELECT v.id FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND n.kind='end' AND v.status='done' AND v.routed_at IS NOT NULL AND v.completed_at>=?", a.task_id, Number(record.completed_at ?? a.created_at))
            const unfinished = row(db, "SELECT 1 FROM task_node_visits WHERE task_id=? AND status='active'", a.task_id)
            const pending = row(db, "SELECT 1 FROM workflow_tokens WHERE task_id=? AND status='pending'", a.task_id)
            if (accepted && end && descendants.has(String(end.id)) && !task.closure && !unfinished && !pending) { verdict = 'passed'; reason = '自然任務已完成流程與獨立驗收。' }
            else { verdict = 'inconclusive'; reason = '任務已關閉，但缺少完整流程或獨立驗收證據。' }
          }
        }
        if (!verdict || (verdict === 'passed' && a.status === 'passed')) continue
        settleAssignment(db, a, verdict, reason, now, verdict === 'passed' ? task?.completed_at ?? null : a.completed_at_seen)
        if (verdict !== 'passed') { transition(db, trial, verdict === 'failed' ? 'rolled_back' : 'paused', `${reason} task=${a.task_id}`, now); stopped = true; break }
      }
      if (!stopped && trial.status === 'probation' && Number(row(db, "SELECT count(*) AS n FROM model_routing_assignments WHERE trial_id=? AND status='passed'", trial.id)?.n) === 5) {
        transition(db, trial, 'promoted', '五個不同自然任務均完成流程並通過獨立驗收；只接替此分類與此節點。五筆不是普遍能力或成本節省的證明。', now)
      }
}
return { startModelTrial, selectModelRouting, settleTrial, deriveModelCell }
}
