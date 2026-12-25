import { wasm } from './policy-wasm.json'
import type { SkillEvaluation } from '../view/types'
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
  more(): number
  proposal_match(sameNode: boolean, sameTask: boolean, kept: number): number
}

const moduleBytes = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
let instance: Engine | undefined
function engine() {
  return instance ??= new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
}

function evaluate<T>(method: number, input: unknown, write?: (view: DataView) => void, guest = engine()): T {
  const bytes = write ? null : Buffer.from(JSON.stringify(input))
  const sizeIn = bytes?.length ?? Number(input)
  try {
    const ptr = guest.reserve(sizeIn)
    if (bytes) new Uint8Array(guest.memory.buffer, ptr, sizeIn).set(bytes)
    else write!(new DataView(guest.memory.buffer, ptr, sizeIn))
    const size = guest.evaluate(method)
    if (!size) throw new Error('Invalid workflow evidence')
    return JSON.parse(Buffer.from(guest.memory.buffer, guest.output(), size).toString('utf8'))
  } catch (error) {
    if (guest === instance) instance = undefined
    throw error
  } finally {
    // A single historical backfill should not retain a large linear memory.
    if (guest === instance && guest.memory.buffer.byteLength > 8 * 1024 * 1024) instance = undefined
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
    const old = ids.get(id)
    if (old !== undefined) return old
    const next = ids.size + 1
    ids.set(id, next)
    return next
  }
  const stages = nodes.filter(n => n.kind === 'stage')
  // Mirror decode() in Rust. Numeric rows avoid serializing thousands of
  // complete records and allow null timings without losing zero readings.
  const cells = 5 + stages.length * 2 + records.length * 9 + interactions.length * 3 + existing.length * 6
  // The insert callback can run another sync. Keep its cursor independent
  // and release this pass even if the host throws halfway through a page.
  const guest = new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
  let plan = evaluate<Plan[]>(0, cells * 8, view => {
    let pos = 0
    const put = (n: number) => { view.setFloat64(pos, n, true); pos += 8 }
    put(observedSince); put(stages.length); put(records.length); put(interactions.length); put(existing.length)
    for (const n of stages) { put(key(n.id)); put(budgetMap.get(n.id) ?? NaN) }
    for (const r of records) {
      put(key(r.id)); put(key(r.taskId)); put(key(r.nodeId))
      put(r.status === 'done' ? 1 : r.status === 'failed' ? 2 : 0)
      put(r.createdAt); put(r.completedAt ?? NaN); put(r.visitId ? key(r.visitId) : 0); put(r.attempt); put(Number(r.decidedBy === 'human'))
    }
    for (const i of interactions) {
      put(i.taskId == null ? 0 : key(i.taskId)); put(i.nodeId == null ? 0 : key(i.nodeId)); put(i.answeredAt ?? NaN)
    }
    for (const e of existing) {
      put(key(e.recordId)); put(key(e.taskId)); put(key(e.nodeId)); put(e.completedAt); put(Number(!!e.success)); put(e.durationMs ?? NaN)
    }
  }, guest)
  ids.clear()
  const byTask = new Map<string, string>(), byNode = new Map<string, string>()
  for (const task of workflowTasks) byTask.set(task.id, task.title)
  for (const node of stages) byNode.set(node.id, node.name)
  for (;;) {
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
    if (!guest.more()) break
    plan = evaluate<Plan[]>(3, 0, () => {}, guest)
  }
}


export function proposal({ source, node, targetTask, goal, evaluations }: {
  source: { id: string; name: string }; node: { id: string; name: string } | null
  targetTask: { id: string; title: string } | null; goal: string; evaluations: SkillEvaluation[]
}) {
  const policy = engine()
  const latest: SkillEvaluation[] = []
  for (let i = evaluations.length - 1; i >= 0 && latest.length < policy.sample_limit(); i--) {
    const e = evaluations[i]
    if (policy.proposal_match(!node || e.nodeId === node.id, !targetTask || e.taskId === targetTask.id, latest.length)) latest.push(e)
  }
  return {
    name: `優化：${source.name}`, title: `優化 ${targetTask?.title ?? node?.name ?? source.name}`,
    notes: `來源 workflow: ${source.id}\n來源 step: ${node?.id ?? '全部'}\n來源 task: ${targetTask?.id ?? '全部'}\n改善目標：${goal.trim()}\n評分規則 v1；注意力為介入次數，耗時為周轉時間。\n評分快照：\n${JSON.stringify(latest.reverse())}`,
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
