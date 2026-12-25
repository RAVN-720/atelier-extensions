import { wasm } from './policy-wasm.json'
import type { SkillEvaluation } from './contracts'
export type GrowthNode = { id: string; name: string; kind: string }
export type GrowthTask = { id: string; title: string }
export type GrowthRecord = { id: string; taskId: string; nodeId: string; status: string; createdAt: number; completedAt: number | null; visitId: string | null; attempt: number; decidedBy: string | null; model: string | null }
export type GrowthEvidence = Pick<SkillEvaluation, 'recordId' | 'nodeId' | 'taskId' | 'completedAt' | 'success' | 'durationMs'>
export type GrowthInteraction = { taskId: string | null; nodeId: string | null; answeredAt: number | null }

export interface GrowthInput {
  nodes: GrowthNode[]; workflowTasks: GrowthTask[]; records: GrowthRecord[]; interactions: GrowthInteraction[]
  observedSince: number; existing: GrowthEvidence[]; budgetMap: Map<string, number>; insert: (snapshot: SkillEvaluation) => void
}

interface Engine {
  memory: WebAssembly.Memory
  reserve(length: number): number
  evaluate(method: number): number
  output(): number
  valid_budget(value: number): number
  sample_limit(): number
}

const moduleBytes = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
let instance: Engine | undefined
function engine() {
  return instance ??= new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
}

function evaluate<T>(method: number, input: unknown): T {
  const bytes = Buffer.from(JSON.stringify(input))
  const guest = engine()
  try {
    const ptr = guest.reserve(bytes.length)
    new Uint8Array(guest.memory.buffer, ptr, bytes.length).set(bytes)
    const size = guest.evaluate(method)
    if (!size) throw new Error('Invalid workflow evidence')
    return JSON.parse(Buffer.from(guest.memory.buffer, guest.output(), size).toString('utf8'))
  } catch (error) {
    instance = undefined
    throw error
  } finally {
    // A single historical backfill should not retain a large linear memory.
    if (guest.memory.buffer.byteLength > 8 * 1024 * 1024) instance = undefined
  }
}

export function skillScore(evaluations: SkillEvaluation[]) {
  const [score, samples] = evaluate<[number | null, number]>(2, evaluations.slice(-engine().sample_limit()).map(e => e.score))
  return { score, samples }
}

type Grade = Pick<SkillEvaluation, 'efficiency' | 'attention' | 'smoothness' | 'score' | 'coverage' | 'missing'>
export function evaluationScore(input: Pick<SkillEvaluation, 'durationMs' | 'interventions' | 'budget' | 'retries' | 'reworks' | 'success'> & { baselines: number[]; visitsKnown: boolean }) {
  return evaluate<Grade>(1, input)
}

type Plan = Omit<SkillEvaluation, 'recordId' | 'taskId' | 'taskTitle' | 'nodeId' | 'nodeName' | 'completedAt' | 'model'> & { index: number }

export function syncGrowthEvidence({ nodes, workflowTasks, records, interactions, observedSince, existing, budgetMap, insert }: GrowthInput) {
  // Keep task text, agent output and credentials on the host. Only equality matters for IDs.
  const ids = new Map<string, number>()
  const key = (id: string) => {
    if (!ids.has(id)) ids.set(id, ids.size)
    return ids.get(id)!
  }
  const stages = nodes.filter(n => n.kind === 'stage')
  const plan = evaluate<Plan[]>(0, {
    stages: stages.map(n => [key(n.id), budgetMap.get(n.id)]),
    records: records.map(r => ({
      id: key(r.id), task: key(r.taskId), node: key(r.nodeId), status: r.status, start: r.createdAt, end: r.completedAt,
      visit: r.visitId ? key(r.visitId) : null, attempt: r.attempt, human: r.decidedBy === 'human'
    })),
    answers: interactions.map(i => [i.taskId == null ? null : key(i.taskId), i.nodeId == null ? null : key(i.nodeId), i.answeredAt]),
    since: observedSince,
    existing: existing.map(e => ({ id: key(e.recordId), task: key(e.taskId), node: key(e.nodeId), end: e.completedAt, success: !!e.success, duration: e.durationMs }))
  })
  const byTask = new Map(workflowTasks.map(t => [t.id, t.title]))
  const byNode = new Map(stages.map(n => [n.id, n.name]))
  for (const { index, ...values } of plan) {
    const r = records[index]
    if (!r || !byTask.has(r.taskId) || !byNode.has(r.nodeId)) throw new Error('Unknown workflow record')
    const snapshot = {
      recordId: r.id, taskId: r.taskId, taskTitle: byTask.get(r.taskId)!, nodeId: r.nodeId, nodeName: byNode.get(r.nodeId)!,
      completedAt: r.completedAt!, success: values.success, durationMs: values.durationMs, model: r.model,
      interventions: values.interventions, budget: values.budget, retries: values.retries, reworks: values.reworks,
      efficiency: values.efficiency, attention: values.attention, smoothness: values.smoothness,
      score: values.score, coverage: values.coverage, missing: values.missing, ruleVersion: values.ruleVersion
    }
    insert(snapshot)
    existing.push(snapshot)
  }
}


export function proposal({ source, node, targetTask, goal, evaluations }: {
  source: { id: string; name: string }; node: { id: string; name: string } | null
  targetTask: { id: string; title: string } | null; goal: string; evaluations: SkillEvaluation[]
}) {
  return {
    name: `優化：${source.name}`, title: `優化 ${targetTask?.title ?? node?.name ?? source.name}`,
    notes: `來源 workflow: ${source.id}\n來源 step: ${node?.id ?? '全部'}\n來源 task: ${targetTask?.id ?? '全部'}\n改善目標：${goal.trim()}\n評分規則 v1；注意力為介入次數，耗時為周轉時間。\n評分快照：\n${JSON.stringify(evaluations.filter(e => (!node || e.nodeId === node.id) && (!targetTask || e.taskId === targetTask.id)).slice(-20))}`,
    stage: { name: '分析與改善方案', role: '流程優化工程師', goal: "Read the source task/workflow and the evidence in task notes. Diagnose execution efficiency, human intervention and retry/rework friction. Produce a concrete optimization proposal, verification plan and measurable before/after acceptance criteria. Save long reports under outputs/. Do not mutate the source workflow or production state. Any application of the proposal requires explicit user approval through the durable ask-user helper after presenting a reviewable proposal. Do not create another optimization task. Report the proposal path and evidence honestly.",
      outputSchema: { type: 'object', additionalProperties: false, required: ['summary', 'proposalPath'],
        properties: { summary: { type: 'string' }, proposalPath: { type: 'string' } } } }
  }
}
export const workflowGrowth = { syncGrowthEvidence, skillScore, sampleLimit: engine().sample_limit(),
  validateBudget: (budget: number) => typeof budget === 'number' && !!engine().valid_budget(budget), proposal }
export function activate(context: { features: { register(id: string, feature: object): void } }) {
  context.features.register('workflow-growth', workflowGrowth)
}
