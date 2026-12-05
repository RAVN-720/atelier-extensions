/** Parent plan state (docs/parent-plan.md). Type-only. */

export type TaskPlanPhase = 'planning' | 'paused' | 'waiting' | 'attention' | 'summarizing' | 'done'
export interface TaskPlanRef { label: string; target: string }
export interface TaskPlanChild { id: string; state: 'held' | 'open' | 'running' | 'failed' | 'done' | 'canceled' }
export interface TaskPlanState {
  phase: TaskPlanPhase
  hold: 'plan' | 'user' | null
  scope: string | null
  acceptance: string[]
  refs: TaskPlanRef[]
  releasedAt: number | null
  children: TaskPlanChild[]   // side children, in childTasks order
  acceptanceResults: { criterion: string; met: boolean; note?: string }[] | null  // latest summary
}

/** The ancestor whose plan keeps this task from starting. */
export interface TaskPlanHolder { id: string; title: string; hold: 'plan' | 'user' }
