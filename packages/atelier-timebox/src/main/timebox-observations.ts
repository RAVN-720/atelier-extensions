export interface InteractionRow {
  id: string; scope_kind: 'workflow-stage' | 'chat-turn'; scope_id: string; scope_version: string
  task_id: string | null; conversation_id: string | null; node_id: string | null; title: string; created_at: number
  task_title: string | null; task_status: string | null; task_project: string | null; conv_project: string | null
  task_project_id: string | null; conv_project_id: string | null
  rail_state: string | null; rail_turn_id: string | null; visit_active: number | null
}

export interface HumanStageRow { visit_id: string; task_id: string; arrived_at: number; node_name: string; task_title: string; project_id: string | null; project_name: string | null }

export interface OpenTaskRow {
  id: string; title: string; notes: string | null; project_id: string | null; project_name: string | null; workflow_id: string | null
  workflow_status: string | null; priority: string; due_date: string | null; complexity: string | null; updated_at: number
  user_messages: number; agent_messages: number
}

export interface TimeboxObservations {
  pendingInteractions(): InteractionRow[]
  humanStages(): HumanStageRow[]
  humanStageNames(visitIds: readonly string[]): Array<{ id: string; name: string }>
  openTasks(steeringSince: number): { rows: OpenTaskRow[]; automatedWorkflowIds: string[] }
  readTask(taskId: string): { id: string; title: string; status: string; projectId: string | null; workflowId: string | null } | null
  listProjectNames(): Array<{ id: string; name: string }>
}
