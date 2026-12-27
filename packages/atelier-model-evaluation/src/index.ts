import type { ModelBenchmarkCell, ModelPresetSummary, ModelBenchmarkResult, ModelBenchmarkCaseResult } from '@atelier-main/model-benchmark-contract'
import { wasm } from './evaluation-wasm.json'
import type { BenchmarkHost } from '@atelier-main/model-evaluation-feature'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type Database from 'better-sqlite3'
import type { ModelTaskCell, ModelTrialStartInput } from '@atelier-shared/contracts/model-routing'
import type { ModelRoutingPolicyHost, Trial, Assignment, Row } from '@atelier-main/model-routing'

interface Evaluation {
  memory: WebAssembly.Memory
  benchmark_input(bytes: number): number
  benchmark(method: number, preset: number, test: number): number
  same_benchmark(passed: boolean, runtime: boolean, different: boolean, preset: boolean): boolean
  route(previous: boolean, probation: boolean, pending: boolean, passed: number): boolean
  promote(probation: boolean, passed: number): boolean
  preflight(canceled: boolean, changed: boolean, reopened: boolean, missing: boolean, age: number, human: boolean, mismatch: boolean, failed: boolean): number
  evidence(accepted: boolean, rejected: boolean, passed: boolean, independent: boolean): number
  resolve(done: boolean, accepted: boolean, reachedEnd: boolean, closed: boolean, unfinished: boolean, pending: boolean): number
  edge(from: number, to: number): void
  downstream(nodes: number, start: number, goal: number): number
  cell(evidence: boolean, uncertainty: number, steps: number): number
  reset(): void
  observe(passed: boolean, input: number, output: number, cached: number): void
  passed(): number
  coverage(): number
  tokens(which: number): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const instance = () => new WebAssembly.Instance(compiled).exports as unknown as Evaluation
const policy = instance()

export function deriveModelCell(assessment: unknown, category: ModelTaskCell['category']): ModelTaskCell | null {
  if (!assessment || typeof assessment !== 'object') return null
  const a = assessment as Record<string, unknown>
  const uncertainty = (a.dimensions as Record<string, unknown> | undefined)?.uncertainty
  // Missing evidence distinguishes legacy parser defaults from an actual assessment.
  const code = policy.cell(typeof a.reason === 'string' && !!a.reason.trim(),
    typeof uncertainty === 'number' ? uncertainty : NaN, typeof a.estimatedSteps === 'number' ? a.estimatedSteps : NaN)
  return code ? { category, complexity: (code >> 2) as 1 | 2 | 3, workload: (code & 3) as 1 | 2 | 3 } : null
}

export function downstream(edges: Iterable<{ from_node_id: string; to_node_id: string }>, start: string, goal: string) {
  const ids = new Map<string, number>()
  function id(key: string) {
    if (!ids.has(key)) ids.set(key, ids.size)
    return ids.get(key)!
  }
  const from = id(start), to = id(goal)
  // The edge array and graph scratch space die with this validation call.
  const guest = instance()
  for (const edge of edges) guest.edge(id(edge.from_node_id), id(edge.to_node_id))
  return !!guest.downstream(ids.size, from, to)
}

export function compareBenchmarks(benchmarks: Array<Record<string, unknown>>) {
  const comparisons: Array<Record<string, unknown>> = []
  for (const b of benchmarks) {
    if (b.status !== 'done' || !b.result_json) continue
    try {
      const r = JSON.parse(String(b.result_json)) as ModelBenchmarkResult
      if (!Array.isArray(r.cases)) continue
      policy.reset()
      let legacyCache = false
      for (const c of r.cases) {
        const usage = c.usage
        if (usage === undefined) throw new Error('Missing benchmark usage')
        const cached = usage?.cachedInputTokens ?? 0
        if (typeof cached !== 'number') legacyCache = true
        policy.observe(!!c.passed, typeof usage?.inputTokens === 'number' ? usage.inputTokens : NaN,
          typeof usage?.outputTokens === 'number' ? usage.outputTokens : NaN, typeof cached === 'number' ? cached : 0)
      }
      const coverage = policy.coverage()
      const cachedInputTokens = coverage !== 1 ? null : legacyCache
        ? r.cases.reduce((n, c) => n + (c.usage?.cachedInputTokens ?? 0), 0) : policy.tokens(2)
      comparisons.push({ benchmarkId: b.id, model: r.model, runtime: r.runtime, cell: r.cell, presetHash: r.presetHash,
        qualityPassed: r.passed, passedCases: policy.passed(), totalCases: r.cases.length,
        elapsedMs: r.completedAt - r.startedAt, inputTokens: coverage === 1 ? policy.tokens(0) : null,
        outputTokens: coverage === 1 ? policy.tokens(1) : null, cachedInputTokens,
        usageCoverage: coverage, limitations: r.limitations, costRank: null })
    } catch { /* Ignore unreadable saved results. */ }
  }
  return comparisons
}

interface Preset {
  index: number; id: string; title: string; version: number; cell: ModelBenchmarkCell
  cases: { id: string; prompt: string }[]; before: string; after: string
}
type Catalog = { items: Preset[]; timeout: number; limit: number; effort: 'high' }
let catalog: Catalog | undefined

// Synchronous, no host imports. Reuse one grader across calls and release it
// on a trap or unusually large heap. Never expose the trial policy to replies.
let grader: Evaluation | undefined
function benchmark<T>(method: number, preset = 0, test = 0, input = ''): T {
  const guest = method === 1 ? grader ?? instance() : policy, bytes = Buffer.byteLength(input)
  if (method === 1) grader = undefined
  const ptr = guest.benchmark_input(bytes)
  if (bytes) Buffer.from(guest.memory.buffer, ptr, bytes).write(input)
  const size = guest.benchmark(method, preset, test)
  if (!size) throw new Error('Invalid model benchmark')
  const result = JSON.parse(Buffer.from(guest.memory.buffer, guest.benchmark_input(size), size).toString())
  if (method === 1 && guest.memory.buffer.byteLength <= 2 * 1024 * 1024) grader = guest
  return result
}

export function createBenchmarks(host: BenchmarkHost) {
  const { runCodex, runClaude, ValidationError } = host
  const { items, timeout, limit, effort } = catalog ??= benchmark<Catalog>(0)
  // The package identity can change. Never reuse a previous identity's hash.
  let hashes: { identity: string | null; values: string[] } | undefined
  function presetHash(preset: Preset) {
    const identity = host.policyIdentity
    if (!hashes || hashes.identity !== identity) {
      const key = JSON.stringify(identity) ?? 'undefined'
      hashes = { identity, values: items.map(p => createHash('sha256').update(p.before).update(key).update(p.after).digest('hex')) }
    }
    return hashes.values[preset.index]
  }
  function listModelPresets(): ModelPresetSummary[] {
    return items.map(p => ({ id: p.id, title: p.title, version: p.version, presetHash: presetHash(p), cell: { ...p.cell }, caseCount: p.cases.length }))
  }

  /** One complete bundle; fresh sessions and no fallback. Qualification applies only to its exact cell and hash. */
  async function runModelBenchmark(input: { runtime: 'codex' | 'claude'; model: string; presetId: string }): Promise<ModelBenchmarkResult> {
    if (!input || !['codex', 'claude'].includes(input.runtime) || typeof input.model !== 'string' || !input.model.trim() || input.model.length > 200) throw new ValidationError('A runtime and explicit model are required')
    if (!host.policyIdentity) throw new ValidationError('Model evaluation provenance is unavailable; install a verified package')
    const preset = items.find(item => item.id === input.presetId)
    if (!preset) throw new ValidationError('Unknown model benchmark preset')
    const model = input.model.trim()
    const result: ModelBenchmarkResult = {
      id: randomUUID(), presetId: preset.id, presetHash: presetHash(preset), cell: { ...preset.cell }, runtime: input.runtime, model,
      reasoningEffort: input.runtime === 'codex' ? effort : null,
      passed: false, cases: [], startedAt: Date.now(), completedAt: 0,
      executionPolicy: { version: 'text-only-v1', freshSession: true, readOnly: true, timeoutMs: timeout, fallback: false }, limitations: []
    }
    for (const [index, test] of preset.cases.entries()) {
      const startedAt = Date.now()
      const cwd = await mkdtemp(join(tmpdir(), 'atelier-model-benchmark-'))
      try {
        const options = { prompt: test.prompt, model, cwd, readOnly: true, timeoutMs: timeout, usage: { purpose: 'model-benchmark', sourceId: `${result.id}:${test.id}` } }
        const answer = input.runtime === 'codex'
          ? await runCodex({ ...options, textOnly: true, includeMcp: false, reasoningEffort: effort })
          : await runClaude({ ...options, sessionId: randomUUID() })
        const observedModel = answer.usage?.model?.trim() || null
        const reply = answer.reply
        let parsed
        if (reply.length <= limit) try { parsed = JSON.parse(reply) } catch { /* invalid JSON */ }
        const edits = parsed?.edits, edit = Array.isArray(edits) && edits.length === 1 ? edits[0] : null
        // Preserve JS duplicate-key and number semantics. Literal fields are
        // separate because extra unrelated fields need not be valid Unicode.
        const literal = (value: unknown) => typeof value === 'string' ? value.toWellFormed() : null
        const header = JSON.stringify([reply.length, observedModel === null || observedModel === model, literal(edit?.find), literal(edit?.replace)])
        const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? JSON.stringify(parsed) : ''
        const verdict = benchmark<Pick<ModelBenchmarkCaseResult, 'checks' | 'passed'>>(1, preset.index, index, header + '\n' + body)
        // A V8 substring can retain the complete response. Copy UTF-16 units
        // so even a surrogate split at the character limit remains exact.
        const saved = reply.length > limit ? Buffer.from(reply.slice(0, limit), 'utf16le').toString('utf16le') : reply
        result.cases.push({ id: test.id, passed: verdict.passed, checks: verdict.checks, reply: saved, error: null, sessionId: answer.sessionId, observedModel, usage: answer.usage, startedAt, completedAt: Date.now() })
      } catch {
        // Raw CLI errors can contain private stderr or environment details; keep a bounded diagnostic category.
        result.cases.push({ id: test.id, passed: false, checks: [{ name: 'runtime_completed', passed: false }], reply: '', error: 'Model runtime failed or exceeded the time limit', sessionId: null, observedModel: null, usage: null, startedAt, completedAt: Date.now() })
      } finally { await rm(cwd, { recursive: true, force: true }) }
    }
    result.completedAt = Date.now()
    const outcomes = result.cases.map(c => [c.passed, c.observedModel !== null])
    return Object.assign(result, benchmark<Pick<ModelBenchmarkResult, 'passed' | 'limitations'>>(2, preset.index, 0, JSON.stringify(outcomes)))
  }

  return { listModelPresets, runModelBenchmark }
}

const enum Outcome { Wait = 0, FailedStage = 7, Rerun = 8, Passed = 10, Verify = 100 }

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
      const b = row(db, "SELECT result_json FROM model_benchmarks WHERE id=? AND status='done'", required(id, 'benchmarkId'))
      if (!b?.result_json) throw new ValidationError('Completed benchmark not found')
      return JSON.parse(String(b.result_json)) as { presetId: string; presetHash: string; passed: boolean; runtime: string; model: string; cell: ModelTaskCell }
    }
    const candidate = load(input.candidateBenchmarkId), incumbent = load(input.incumbentBenchmarkId)
    const cell = validateModelCell(candidate.cell)
    if (!policy.same_benchmark(candidate.passed && incumbent.passed, candidate.runtime === incumbent.runtime, candidate.model !== incumbent.model, candidate.presetHash === incumbent.presetHash) || json(cell) !== json(validateModelCell(incumbent.cell))) throw new ValidationError('Candidate and incumbent must pass the same exact preset and runtime')
    if (!currentPresets.some(p => p.id === candidate.presetId && p.presetHash === candidate.presetHash)) throw new ValidationError('Preset changed; benchmark again')
    const node = row(db, 'SELECT * FROM workflow_nodes WHERE id=?', required(input.nodeId, 'nodeId'))
    const verifier = row(db, 'SELECT * FROM workflow_nodes WHERE id=?', gate.nodeId)
    if (!node || !verifier || node.kind !== 'stage' || verifier.kind !== 'stage' || node.id === verifier.id || node.workflow_id !== verifier.workflow_id || node.assignee_type !== candidate.runtime || (!node.model && !node.model_tier) || (!verifier.model && !verifier.model_tier) || nodeRowModel(verifier) === candidate.model) throw new ValidationError('Explicit incumbent and independent verifier must match this workflow')
    const edges = db.prepare('SELECT from_node_id,to_node_id FROM workflow_edges WHERE workflow_id=?').iterate(node.workflow_id) as Iterable<{ from_node_id: string; to_node_id: string }>
    if (!downstream(edges, input.nodeId, gate.nodeId)) throw new ValidationError('Acceptance gate must be downstream')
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
      const previous = !!row(db, 'SELECT 1 FROM model_routing_assignments WHERE trial_id=? AND task_id=?', trial.id, input.taskId)
      const probation = trial.status === 'probation'
      const pending = !previous && probation && !!row(db, "SELECT 1 FROM model_routing_assignments WHERE trial_id=? AND status='pending'", trial.id)
      if (!policy.route(previous, probation, pending, !previous && probation && !pending ? passedCount(db, trial.id) : 0)) return trial.incumbent
      claimAssignment(db, trial, input, cell, taskFingerprint(task), now)
      return trial.candidate
    }
    return input.model
  }

  const passedCount = (db: Database.Database, id: string) =>
    Number(row(db, "SELECT count(*) AS n FROM model_routing_assignments WHERE trial_id=? AND status='passed'", id)?.n)
  const messages = ['', '任務已刪除或取消。', '任務範圍已變更。', '先前通過的任務重新開啟。', '找不到實際執行紀錄。',
    '候選結果由人工覆寫。', '實際模型或 runtime 不符。', '', '候選階段曾重跑或由其他模型接手，不能算成功。',
    '獨立驗收退件。', '自然任務已完成流程與獨立驗收。', '任務已關閉，但缺少完整流程或獨立驗收證據。']

  function independentCheck(db: Database.Database, trial: Trial, a: Assignment, task: Row, record: Row, gate: ModelTrialStartInput['acceptance']) {
    if (row(db, 'SELECT 1 FROM task_stage_records WHERE task_id=? AND node_id=? AND id<>? AND created_at>=?', a.task_id, a.node_id, a.record_id, a.created_at)) return Outcome.Rerun
    if (record.status !== 'done') return Outcome.Wait
    const since = Number(record.completed_at ?? a.created_at)
    const descendants = new Set(db.prepare(`WITH RECURSIVE chain(id) AS (
      SELECT ? UNION SELECT k.consumed_by_visit_id FROM workflow_tokens k JOIN chain c ON k.source_visit_id=c.id
      WHERE k.task_id=? AND k.status='consumed' AND k.consumed_by_visit_id IS NOT NULL)
      SELECT id FROM chain`).pluck().iterate(a.visit_id, a.task_id) as Iterable<string>)
    // SQLite sorts only identifiers. Decode one routed verifier result at a time.
    const checks = db.prepare("SELECT id,visit_id FROM task_stage_records WHERE task_id=? AND node_id=? AND status='done' AND created_at>=? ORDER BY created_at")
      .iterate(a.task_id, gate.nodeId, since) as Iterable<Row>
    const fetch = db.prepare("SELECT output,model FROM task_stage_records WHERE id=? AND EXISTS (SELECT 1 FROM task_node_visits WHERE id=? AND status='done' AND routed_at IS NOT NULL)")
    let accepted = false
    for (const check of checks) {
      if (!descendants.has(String(check.visit_id))) continue
      const verified = fetch.get(check.id, String(check.visit_id)) as Row | undefined
      if (!verified) continue
      let output: Row = {}
      try { output = JSON.parse(String(verified.output ?? '{}')) as Row } catch { /* malformed evidence never passes */ }
      const decision = output[gate.field]
      const result = policy.evidence(accepted, gate.fail.includes(String(decision)), decision === gate.pass, !!verified.model && verified.model !== trial.candidate)
      if (result < 0) return result
      accepted = !!result
    }
    if (task.status !== 'done') return policy.resolve(false, accepted, false, false, false, false)
    const end = row(db, "SELECT v.id FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND n.kind='end' AND v.status='done' AND v.routed_at IS NOT NULL AND v.completed_at>=?", a.task_id, since)
    const unfinished = row(db, "SELECT 1 FROM task_node_visits WHERE task_id=? AND status='active'", a.task_id)
    const pending = row(db, "SELECT 1 FROM workflow_tokens WHERE task_id=? AND status='pending'", a.task_id)
    return policy.resolve(true, accepted, !!end && descendants.has(String(end.id)), !!task.closure, !!unfinished, !!pending)
  }

  function settleTrial(db: Database.Database, trial: Trial, now: number) {
    if (!currentTrialPolicy(trial)) return
    const spec = JSON.parse(trial.input_json) as ModelTrialStartInput
    // Snapshot assignments before writes. A settlement changes this query's membership.
    const assignments = db.prepare("SELECT * FROM model_routing_assignments WHERE trial_id=? AND status IN ('pending','passed')").all(trial.id) as Assignment[]
    for (const a of assignments) {
      const task = row(db, 'SELECT * FROM tasks WHERE id=?', a.task_id)
      const record = row(db, 'SELECT decided_by,model,lane,status,error,error_code,completed_at FROM task_stage_records WHERE id=?', a.record_id)
      const canceled = !task || task.status === 'canceled'
      const changed = !canceled && taskFingerprint(task) !== a.task_fingerprint
      const reopened = a.status === 'passed' && (task?.status !== 'done' || task.completed_at !== a.completed_at_seen)
      const human = record?.decided_by === 'human'
      const mismatch = !canceled && !changed && !reopened && !human && !!record &&
        (record.model !== trial.candidate || (isAccountId(record.lane) ? accountVendor(record.lane) : 'codex') !== trial.runtime)
      let code = policy.preflight(canceled, changed, reopened, !record, now - a.created_at, human, mismatch, record?.status === 'failed')
      if (code === Outcome.Verify) code = independentCheck(db, trial, a, task!, record!, spec.acceptance)
      if (!code || (code === Outcome.Passed && a.status === 'passed')) continue
      let reason = messages[Math.abs(code)]
      if (code === Outcome.FailedStage) {
        const failure = classifyAgentFailure(String(record!.error ?? ''), typeof record!.error_code === 'string' ? record!.error_code : null)
        if (failure.kind === 'invalid_output') code = -Outcome.FailedStage
        reason = `候選執行未通過：${failure.kind}。`
      }
      const verdict = code === Outcome.Passed ? 'passed' : code < 0 ? 'failed' : 'inconclusive'
      settleAssignment(db, a, verdict, reason, now, verdict === 'passed' ? task?.completed_at ?? null : a.completed_at_seen)
      if (verdict !== 'passed') {
        transition(db, trial, verdict === 'failed' ? 'rolled_back' : 'paused', `${reason} task=${a.task_id}`, now)
        return
      }
    }
    const probation = trial.status === 'probation'
    if (policy.promote(probation, probation ? passedCount(db, trial.id) : 0))
      transition(db, trial, 'promoted', '五個不同自然任務均完成流程並通過獨立驗收；只接替此分類與此節點。五筆不是普遍能力或成本節省的證明。', now)
  }
  return { startModelTrial, selectModelRouting, settleTrial, deriveModelCell }
}

type Context = { features: { register(id: string, feature: object): void } }
export function activate(context: Context): void {
  context.features.register('model-evaluation', { benchmarks: createBenchmarks, trials: createTrialPolicy, compareBenchmarks, deriveModelCell })
}
