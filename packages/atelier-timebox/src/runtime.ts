import { createTimeboxCalendar } from './main/timebox-calendar'
import { createTimeboxHandlers } from './main/timebox-handlers'
import { createTimeboxScheduleRules } from './main/timebox-schedule-rules'
import { createTimeboxStore } from './main/timebox-store'
import { createTimeboxCommands } from './main/timebox'
import type { TimeboxHost, TimeboxObservations } from './main/host'
import type { FragmentItem } from './shared/contracts/timebox'
import {
  blockingInteraction, FRAGMENT_ESTIMATES, fragmentDue, fragmentKindKey, humanStageKind, learnedEstimate, USER_STEERING_WINDOW_MS, taskKindKey,
  type FragmentKind, type WorkFacts
} from './shared/timebox-rules'
import type { TimeboxStore } from './main/timebox-store'

export interface OpenTask {
  id: string; title: string; notes: string | null; projectId: string | null; projectName: string | null; workflowId: string | null
  priority: string; dueDate: string | null; complexityLevel: number | null; updatedAt: number
}

export function createTimeboxSources(observations: TimeboxObservations, { recentActuals }: TimeboxStore) {
  /** Default estimate per fragment kind, shrunk by recorded durations for that kind. */
  function fragmentEstimate(kind: FragmentKind): number {
    return learnedEstimate(FRAGMENT_ESTIMATES[kind], recentActuals(fragmentKindKey(kind))).estimateMinutes
  }

  /** Every fragment waiting for the user now, oldest first. */
  function listWaitingFragments(now = Date.now()): FragmentItem[] {
    const estimates = new Map<FragmentKind, number>()
    const estimate = (kind: FragmentKind) => { if (!estimates.has(kind)) estimates.set(kind, fragmentEstimate(kind)); return estimates.get(kind)! }
    const items: FragmentItem[] = []
    for (const row of observations.pendingInteractions()) {
      const blocking = blockingInteraction(row.scope_kind === 'workflow-stage', row.visit_active === 1,
        row.task_status === 'in_progress', row.rail_state === 'awaiting_user', row.rail_turn_id === row.scope_version)
      items.push({
        id: `interaction:${row.id}`, sourceKind: 'interaction', sourceId: row.id, title: row.title,
        projectId: row.task_project_id ?? row.conv_project_id ?? null,
        projectName: row.task_project ?? row.conv_project ?? null, taskId: row.task_id, conversationId: row.conversation_id,
        estimateMinutes: estimate('question'), due: fragmentDue({ blocking, waitingSince: row.created_at }, now), waitingSince: row.created_at, blocking
      })
    }
    for (const row of observations.humanStages()) {
      items.push({
        id: `human-stage:${row.visit_id}`, sourceKind: 'human-stage', sourceId: row.visit_id, title: `${row.node_name}：${row.task_title}`,
        projectId: row.project_id, projectName: row.project_name, taskId: row.task_id, conversationId: null,
        estimateMinutes: estimate(humanStageKind(row.node_name)), due: fragmentDue({ blocking: false, waitingSince: row.arrived_at }, now),
        waitingSince: row.arrived_at, blocking: false
      })
    }
    return items.sort((a, b) => a.waitingSince - b.waitingSince)
  }

  /** Kind of each human-stage fragment, by visit id, for recording actual minutes. */
  function humanStageKinds(visitIds: readonly string[]): Map<string, FragmentKind> {
    if (!visitIds.length) return new Map()
    const rows = observations.humanStageNames(visitIds)
    return new Map(rows.map(row => [row.id, humanStageKind(row.name)]))
  }

  // ─── Focus candidates ────────────────────────────────────────────────────────

  /** Open tasks with the facts the classification rules read. */
  function openTaskFacts(now = Date.now(), projectNotes: (notes: string | null) => string | null = value => value): Array<{ task: OpenTask; facts: WorkFacts }> {
    const { rows, automatedWorkflowIds } = observations.openTasks(now - USER_STEERING_WINDOW_MS)
    const automated = new Set(automatedWorkflowIds)
    return rows.map(row => {
      let complexityLevel: number | null = null
      try { complexityLevel = row.complexity ? (JSON.parse(row.complexity) as { level?: number }).level ?? null : null } catch { /* unreadable assessment: default estimate */ }
      const hasWorkflow = row.workflow_id !== null && row.workflow_status !== null && row.workflow_status !== 'archived'
      return {
        task: { id: row.id, title: row.title, notes: projectNotes(row.notes), projectId: row.project_id, projectName: row.project_name, workflowId: row.workflow_id, priority: row.priority, dueDate: row.due_date, complexityLevel, updatedAt: row.updated_at },
        facts: {
          itemId: row.id, kindKey: taskKindKey(row.project_id, row.workflow_id), title: row.title, hasWorkflow,
          workflowAutomated: hasWorkflow && automated.has(row.workflow_id!), userSteeringMessages: row.user_messages, hasAgentChat: row.agent_messages > 0
        }
      }
    })
  }

  return {
    humanStageKinds,
    listWaitingFragments,
    openTaskFacts
  }
}

export type TimeboxSources = ReturnType<typeof createTimeboxSources>

export function createTimeboxRuntime(host: TimeboxHost) {
  const store = createTimeboxStore(host)
  store.migrateScheduleRuleAuthors()
  const sources = createTimeboxSources(host.observations, store)
  const calendar = createTimeboxCalendar(host, store)
  const rules = createTimeboxScheduleRules(host, store)
  const commands = createTimeboxCommands(host, store, sources, calendar, rules)
  const handlers = createTimeboxHandlers(host, commands, store, rules)
  return { handlers, store, rules, calendar, commands }
}
