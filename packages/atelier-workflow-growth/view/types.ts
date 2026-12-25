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

export type WorkflowSkillSummaries = {authority:string;skills:Array<{workflow:{id:string;name:string}}>};
export type Target={workflowId:string;nodeId?:string;nodeName?:string};

export type GrowthNode = { id: string; name: string; kind: string }
export type GrowthTask = { id: string; title: string }
export type GrowthRecord = { id: string; taskId: string; nodeId: string; status: string; createdAt: number; completedAt: number | null; visitId: string | null; attempt: number; decidedBy: string | null; model: string | null }
export type GrowthEvidence = Pick<SkillEvaluation, 'recordId' | 'nodeId' | 'taskId' | 'completedAt' | 'success' | 'durationMs'>
export type GrowthInteraction = { taskId: string | null; nodeId: string | null; answeredAt: number | null }

export interface GrowthInput {
  nodes: GrowthNode[]; workflowTasks: GrowthTask[]; records: GrowthRecord[]; interactions: GrowthInteraction[]
  observedSince: number; existing: GrowthEvidence[]; budgetMap: Map<string, number>; insert: (snapshot: SkillEvaluation) => void
}
