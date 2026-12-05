import type { Workflow, WorkflowNode, WorkflowEdge } from './contracts/workflows'
import { analyseWorkflowStepTree, TREE_START, TREE_END } from './workflow-step-tree'

export interface SkillEvaluation {
  recordId: string
  taskId: string
  taskTitle: string
  nodeId: string
  nodeName: string
  completedAt: number
  success: boolean
  durationMs: number | null
  model: string | null
  efficiency: number | null
  attention: number | null
  smoothness: number | null
  interventions: number | null
  budget: number
  retries: number
  reworks: number
  score: number | null
  coverage: number
  missing: string[]
  ruleVersion: 1
}
/** Mean score of the latest 20 scored evaluations; `samples` counts those scored ones. */
export interface SkillScore {
  score: number | null
  samples: number
}
export interface WorkflowSkill extends SkillScore {
  workflow: Workflow
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
}
export interface WorkflowSummaryStep {
  id: string
  kind: 'agent' | 'human' | 'script'
  position: { row: number; column: number }
  /** Numeric references index this same steps array; string ids remain accepted by older fixtures. */
  parent: string | number | null
}
export interface WorkflowSkillSummary extends SkillScore {
  workflow: Pick<Workflow, 'id' | 'name' | 'description' | 'icon' | 'status' | 'texts'>
  /** Optional while clients can still connect to a daemon predating the compact list. */
  projectIds?: string[]
  appliesToAllProjects?: boolean
  uses30d?: number
  lastUsedAt?: number | null
  running?: number
  steps?: WorkflowSummaryStep[]
  live?: string[]
}
/** Project the page's tree into compact stages; editor instructions never cross this boundary. */
export function workflowSummarySteps(
  nodes: readonly Pick<WorkflowNode, 'id' | 'kind' | 'assigneeType'>[],
  edges: readonly Pick<WorkflowEdge, 'fromNodeId' | 'toNodeId' | 'label'>[]
): WorkflowSummaryStep[] {
  const stages = nodes.filter(node => node.kind === 'stage')
  if (!stages.length) return []
  const ids = new Map(stages.map((node, index) => [node.id, index]))
  const cap = new Map(nodes.map(node => [node.id, node.kind === 'start' ? TREE_START : node.kind === 'end' ? TREE_END : node.id]))
  let links = edges.flatMap(edge => {
    const from = cap.get(edge.fromNodeId), to = cap.get(edge.toNodeId)
    return from && to && from !== TREE_END ? [{ from, to, label: edge.label ?? '' }] : []
  })
  if (!links.some(edge => edge.from === TREE_START)) {
    const entered = new Set(links.map(edge => edge.to))
    links = [...stages.filter(node => !entered.has(node.id)).map(node => ({ from: TREE_START, to: node.id, label: '' })), ...links]
  }
  const { tree } = analyseWorkflowStepTree(stages, links)
  const firstColumn = Math.min(...stages.map(node => tree.position.get(node.id)!.column))
  const firstRow = Math.min(...stages.map(node => tree.position.get(node.id)!.row))
  return stages.map(node => {
    const position = tree.position.get(node.id)!, parent = tree.parent.get(node.id)
    return { id: node.id, kind: node.assigneeType === 'human' || node.assigneeType === 'script' ? node.assigneeType : 'agent',
      position: { row: position.row - firstRow, column: position.column - firstColumn }, parent: parent ? ids.get(parent) ?? null : null }
  })
}

export interface WorkflowSkillSummaries {
  skills: WorkflowSkillSummary[]
  authority: string
}
export interface WorkflowGrowthDetail {
  /** False when optional policy is absent; persisted evaluations remain readable. */
  available?: boolean
  workflowId: string
  progress: SkillScore
  stages: Array<SkillScore & { nodeId: string; budget: number }>
  evaluations: SkillEvaluation[]
  tasks: Array<{ id: string; title: string }>
}
export interface OptimizationIntent {
  requestId: string
  authority: string
  workflowId: string
  nodeId?: string
  taskId?: string
  goal: string
}
export interface OptimizationReceipt {
  requestId: string
  taskId: string
  workflowId: string
  createdAt: number
}
export interface WorkflowSkillLibrary {
  skills: WorkflowSkill[]
  authority: string
}
