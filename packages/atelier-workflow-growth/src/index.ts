import { syncGrowthEvidence, skillScore } from './policy'
import type { SkillEvaluation } from './contracts'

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
export const workflowGrowth = { syncGrowthEvidence, skillScore, sampleLimit: 20,
  validateBudget: (budget: number) => Number.isInteger(budget) && budget >= 0 && budget <= 100, proposal }
export function activate(context: { features: { register(id: string, feature: object): void } }) {
  context.features.register('workflow-growth', workflowGrowth)
}
