import { createTimeboxCalendar } from './main/timebox-calendar'
import { randomUUID } from 'node:crypto'
import { checkScheduleRule, ruleSummary, localDate } from './shared/timebox-time'
import { createTimeboxStore } from './main/timebox-store'
import { createTimeboxCommands } from './main/timebox'
import type { TimeboxHost, TimeboxObservations } from './main/host'
import type { FragmentItem, ScheduleRule, ScheduleRuleEffect, ScheduleRules, TimeboxProcedures } from './shared/contracts/timebox'
import {
  blockingInteraction, FRAGMENT_ESTIMATES, fragmentDue, fragmentKindKey, humanStageKind, learnedEstimate, USER_STEERING_WINDOW_MS, taskKindKey,
  type FragmentKind, type WorkFacts, type TimeboxSettings, heldReason, scheduleForDate, ruleAuthor, timeboxActions
} from './shared/timebox-rules'
import type { StoredScheduleRule, TimeboxStore } from './main/timebox-store'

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

export function createTimeboxScheduleRules(host: TimeboxHost, store: TimeboxStore) {
  const { ValidationError, observations } = host
  const { listProjectNames } = observations
  const { deleteScheduleRule, listScheduleRules, writeScheduleRule } = store
  /**
   * The user's scheduling rules (docs/timeboxing.md § Scheduling rules): the 排程規則
   * view, agent edits over /call, and the per-date check planning applies.
   */

  function projectNames(projects = listProjectNames()) {
    const result = new Map<string, string>()
    for (const project of projects) result.set(project.id, project.name)
    return result
  }

  const toRule = (row: StoredScheduleRule, names: ReadonlyMap<string, string>): ScheduleRule => ({
    id: row.id, text: row.text, effect: row.effect ?? null, summary: ruleSummary(row.effect ?? null, names), author: ruleAuthor(true, row.author), createdAt: row.createdAt, updatedAt: row.updatedAt
  })

  function timeboxScheduleRules(): ScheduleRules {
    const projects = listProjectNames()
    const names = projectNames(projects)
    return { rules: listScheduleRules().map(row => toRule(row, names)), projects }
  }

  /** Open plans and drafts read again; a day already planned keeps its blocks until it is planned or edited next. */
  const changed = () => { host.announce(localDate(Date.now())); return timeboxScheduleRules() }

  function timeboxSaveScheduleRule(input: { id?: string; text: string; effect: ScheduleRuleEffect | null; author?: string }): ScheduleRules {
    let clean: { text: string; effect: ScheduleRuleEffect | null }
    try { clean = checkScheduleRule({ text: input?.text, effect: input?.effect }, new Set(listProjectNames().map(project => project.id))) }
    catch (error) { throw new ValidationError(error instanceof Error ? error.message : '規則格式不正確。') }
    const author = ruleAuthor(false, input.author)
    if (input.id !== undefined && typeof input.id !== 'string') throw new ValidationError('規則編號格式不正確。')
    const isNew = input.id === undefined
    if (!writeScheduleRule({ id: input.id ?? `rule-${randomUUID()}`, ...clean, author }, isNew)) throw new ValidationError('這條規則已經不存在，請重新整理。')
    return changed()
  }

  function timeboxRemoveScheduleRule(input: { id: string }): ScheduleRules {
    if (typeof input?.id !== 'string' || !deleteScheduleRule(input.id)) throw new ValidationError('這條規則已經不存在，請重新整理。')
    return changed()
  }

  /** For one date: the reason a rule keeps work of a project off it, or null when the date is open to it. */
  function scheduleRulesOn(date: string): (projectId: string | null) => string | null {
    const holding = scheduleForDate(store.ruleEffects(), date)
    let names: Map<string, string> | null = null
    return projectId => {
      const rule = holding(projectId)
      if (!rule) return null
      names ??= projectNames()
      return heldReason(ruleSummary(rule.effect ?? null, names))
    }
  }

  return {
    timeboxScheduleRules,
    timeboxSaveScheduleRule,
    timeboxRemoveScheduleRule,
    scheduleRulesOn
  }
}

export type TimeboxScheduleRules = ReturnType<typeof createTimeboxScheduleRules>

type HandlerMap = {
  [K in Exclude<keyof TimeboxProcedures, 'timebox.calendarSources' | 'timebox.selectCalendars' | 'timebox.googleAuthStart' | 'timebox.googleAuthFinish'>]: (...args: undefined extends TimeboxProcedures[K]['input']
    ? [input?: TimeboxProcedures[K]['input']] : [input: TimeboxProcedures[K]['input']]) =>
      TimeboxProcedures[K]['output'] | Promise<TimeboxProcedures[K]['output']>
}

export function createTimeboxHandlers(host: TimeboxHost, commands: ReturnType<typeof createTimeboxCommands>, store: TimeboxStore, rules: TimeboxScheduleRules) {
  const { ValidationError } = host
  const { saveTimeboxSettings } = store
  const handlers = Object.fromEntries(timeboxActions().map(action => {
    const [source, mode, name, method] = action.split(' ')
    const methods = source === 'rule' ? rules : commands
    const call = (methods as Record<string, (...args: never[]) => unknown>)[method]
    if (typeof call !== 'function') throw new Error(`Missing timebox action: ${method}`)
    return [`timebox.${name}`, mode === 'empty' ? () => call() : (input: never) => call(input)]
  })) as HandlerMap
  // Rejected settings are caller errors. Keep the asynchronous boundary.
  return { ...handlers, 'timebox.saveSettings': async (input: Partial<TimeboxSettings>) => {
    try { return await saveTimeboxSettings(input) }
    catch (error) {
      if (error instanceof ValidationError) throw error
      throw new ValidationError(error instanceof Error ? error.message : '時間盒設定失敗。')
    }
  } }
}
