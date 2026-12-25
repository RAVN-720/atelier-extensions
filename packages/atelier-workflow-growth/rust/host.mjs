// WebAssembly boundary. Keep all original identifiers, task content and
// database callbacks in the host. Numeric evidence goes directly into Rust.
import { wasm } from '../src/policy-wasm.json'
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const instance = () => new WebAssembly.Instance(compiled).exports
let scoring = instance()

function read(guest, method, input) {
  try {
    if (input !== undefined) {
      const bytes = Buffer.from(JSON.stringify(input))
      const ptr = guest.reserve(bytes.length)
      new Uint8Array(guest.memory.buffer, ptr, bytes.length).set(bytes)
    }
    const size = guest.evaluate(method)
    if (!size) throw new Error('Invalid workflow evidence')
    return JSON.parse(Buffer.from(guest.memory.buffer, guest.output(), size).toString('utf8'))
  } catch (error) {
    if (guest === scoring) scoring = instance()
    throw error
  } finally {
    if (guest === scoring && guest.memory.buffer.byteLength > 8 * 1024 * 1024) scoring = instance()
  }
}

export function evaluationScore(input) { return read(scoring, 1, input) }
export function skillScore(rows) {
  const [score, samples] = read(scoring, 2, rows.slice(-scoring.sample_limit()).map(row => row.score))
  return { score, samples }
}

function upload(guest, { nodes, records, interactions, observedSince, existing, budgetMap }) {
  const ids = new Map()
  const key = id => {
    let n = ids.get(id)
    if (n === undefined) ids.set(id, n = ids.size + 1)
    return n
  }
  guest.begin(observedSince, records.length)
  const names = new Map()
  for (const node of nodes) if (node.kind === 'stage') {
    guest.stage(key(node.id), budgetMap.get(node.id) ?? NaN)
    names.set(node.id, node.name)
  }
  for (const r of records) {
    guest.record(key(r.id), key(r.taskId), key(r.nodeId), r.status === 'done', r.status === 'failed',
      r.createdAt, r.completedAt ?? NaN, r.visitId ? key(r.visitId) : 0, r.attempt, r.decidedBy === 'human')
  }
  for (const a of interactions)
    guest.answer(a.taskId == null ? 0 : key(a.taskId), a.nodeId == null ? 0 : key(a.nodeId), a.answeredAt ?? NaN)
  for (const e of existing)
    guest.prior(key(e.recordId), key(e.taskId), key(e.nodeId), e.completedAt, !!e.success, e.durationMs ?? NaN)
  const titles = new Map(), missing = Symbol()
  for (let i = 0; i < records.length; i++) {
    if (guest.needs_title(i)) titles.set(records[i].taskId, missing)
  }
  return { names, titles, missing }
}

export function syncGrowthEvidence(input) {
  // Inserts may recursively start another pass. Do not share a cursor.
  const { records, workflowTasks, existing, insert } = input
  const guest = instance(), { names, titles, missing } = upload(guest, input)
  // Capture the latest matching title before the first insert can mutate
  // the input. A present undefined title differs from a missing task.
  for (const task of workflowTasks) if (titles.has(task.id)) titles.set(task.id, task.title)
  let method = 0
  do {
    for (const row of read(guest, method)) {
      const r = records[row.index]
      if (!r || !titles.has(r.taskId) || titles.get(r.taskId) === missing || !names.has(r.nodeId)) throw new Error('Unknown workflow record')
      const snapshot = {
        recordId: r.id, taskId: r.taskId, taskTitle: titles.get(r.taskId), nodeId: r.nodeId, nodeName: names.get(r.nodeId),
        completedAt: r.completedAt, success: row.success, durationMs: row.durationMs, model: r.model,
        interventions: row.interventions, budget: row.budget, retries: row.retries, reworks: row.reworks,
        efficiency: row.efficiency, attention: row.attention, smoothness: row.smoothness,
        score: row.score, coverage: row.coverage, missing: row.missing, ruleVersion: row.ruleVersion
      }
      insert(snapshot)
      existing.push(snapshot)
    }
    method = 3
  } while (guest.more())
}

export function proposal({ source, node, targetTask, goal, evaluations }) {
  const latest = []
  for (let i = evaluations.length - 1; i >= 0 && latest.length < scoring.sample_limit(); i--) {
    const e = evaluations[i]
    if (scoring.proposal_match(!node || e.nodeId === node.id, !targetTask || e.taskId === targetTask.id, latest.length)) latest.push(e)
  }
  const template = read(scoring, 4)
  const fields = { source: source.name, task: targetTask?.title, node: node?.name, all: template.all,
    workflowId: source.id, taskId: targetTask?.id, nodeId: node?.id, goal: goal.trim(), evidence: JSON.stringify(latest.reverse()) }
  const fill = parts => parts.map((part, i) => {
    if (i % 2 === 0) return part
    return fields[Array.isArray(part) ? part.find(k => fields[k] != null) : part]
  }).join('')
  return { name: fill(template.name), title: fill(template.title), notes: fill(template.notes), stage: template.stage }
}

export const workflowGrowth = { syncGrowthEvidence, skillScore, sampleLimit: scoring.sample_limit(),
  validateBudget: n => typeof n === 'number' && !!scoring.valid_budget(n), proposal }
export function activate(context) { context.features.register('workflow-growth', workflowGrowth) }
