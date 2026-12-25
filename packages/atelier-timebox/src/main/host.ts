import type { and, asc, desc, eq, isNull, ne } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { CalendarProvider, CalendarSource } from './calendar-contract'
import type * as tables from './db/schema'

interface DecisionRequest {
  state: unknown
  questions: Record<string, { type: 'choice'; instructions: string; criteria: Record<string, unknown> }>
}

/** Runtime descriptors and operators come from one Drizzle version in the host. */
export interface TimeboxStorage {
  database(): BetterSQLite3Database<typeof tables>
  tables: typeof tables
  operators: { and: typeof and; asc: typeof asc; desc: typeof desc; eq: typeof eq; isNull: typeof isNull; ne: typeof ne }
}

export interface TimeboxHost {
  storage: TimeboxStorage
  observations: TimeboxObservations
  ValidationError: new (message: string, code?: string) => Error & { code?: string }
  now?(): number
  decide(request: DecisionRequest): Promise<Record<string, string>>
  jevEnabled(): boolean
  taskPriorityRank(priority?: string | null): number
  completeTask(taskId: string): unknown
  internalCalendarSource: CalendarSource
  calendarProvider(id: string): CalendarProvider | undefined
  calendarProviderIds(): string[]
  announce(date: string): void
  logErrorBestEffort(...args: unknown[]): void
}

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
