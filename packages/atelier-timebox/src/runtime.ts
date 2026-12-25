import type { CalendarBusyEvent as BusyEvent, CalendarBlockWrite, CalendarSource as TimeboxCalendarSource } from './main/calendar-contract'
import { randomUUID } from 'node:crypto'
import { checkScheduleRule, ruleSummary, localDate, minuteOfDay } from './shared/timebox-time'
import { createTimeboxStore } from './main/timebox-store'
import { createTimeboxCommands } from './main/timebox'
import type { TimeboxHost, TimeboxObservations } from './main/host'
import type { FragmentItem, ScheduleRule, ScheduleRuleEffect, ScheduleRules, TimeboxProcedures } from './shared/contracts/timebox'
import {
  blockingInteraction, FRAGMENT_ESTIMATES, fragmentDue, fragmentKindKey, humanStageKind, learnedEstimate, USER_STEERING_WINDOW_MS, taskKindKey,
  type FragmentKind, type WorkFacts, type TimeboxSettings, heldReason, scheduleForDate, ruleAuthor, timeboxActions, calendarPolicy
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

export function createTimeboxCalendar(host: TimeboxHost, store: TimeboxStore) {
  const { calendarProvider, calendarProviderIds, internalCalendarSource, logErrorBestEffort } = host
  const internalNote = (kind: CalendarBlockWrite['kind']) => `Atelier 時間盒（${kind === 'focus' ? '專注工作' : '零碎工作'}）`

  /** Provider IDs are sorted, so registry load order never determines the default. */
  function timeboxCalendarSource(): TimeboxCalendarSource {
    for (const id of calendarProviderIds()) {
      const source = sourceOfKind(id)
      if (source) return source
    }
    return internalCalendarSource
  }

  function sourceOfKind(kind: string | null): TimeboxCalendarSource | null {
    if (!kind) return null
    if (kind === 'internal') return internalCalendarSource
    try {
      const source = calendarProvider(kind)?.source()
      return source?.kind === kind ? source : null
    } catch {
      logErrorBestEffort(`[timebox] Calendar source ${kind} is unavailable.`)
      return null
    }
  }

  /** The user's meetings for a date. A connected calendar that cannot be read falls back to the internal one, with a warning. */
  async function readBusyEvents(date: string): Promise<{ events: BusyEvent[]; source: string; warning: string | null }> {
    const source = timeboxCalendarSource()
    try {
      return { events: await source.busyEvents(date), source: source.kind, warning: null }
    } catch (error) {
      if (source.kind === 'internal') throw error
      const label = source.displayName ?? '外部日曆'
      const message = error instanceof Error ? `：${error.message}` : '。'
      return { events: await internalCalendarSource.busyEvents(date), source: 'internal', warning: `讀不到${label}，先用 Atelier 內建日曆${message}` }
    }
  }

  // Advance only after each provider call succeeds. Keep every operation
  // bound to the date and original provider even if a setting changes.
  async function syncDay(date: string): Promise<boolean> {
    const { calendar_step: step, calendar_end: endMinute } = calendarPolicy()
    const SKIP = 0, EXISTING = 2, REMOVE = 3, MOVE = 4, UPDATE = 5, CREATE = 6, RECORD = 7
    const target = timeboxCalendarSource()
    const { finished, links } = store.calendarSnapshot(date)
    let changed = false
    for (const link of links) {
      try {
        const existing = !link.calendarEventId ? null : link.calendarSource === target.kind ? target : sourceOfKind(link.calendarSource)
        let action = step(0, !!link.calendarEventId, !!existing, existing?.kind === 'internal', target.kind === 'internal', link.removed)
        if (action === REMOVE || action === MOVE) {
          await existing!.removeBlock(link.calendarEventId!)
          store.recordCalendarWrite(link.id, { eventId: null, source: null, written: null })
          changed = true
          action = step(action)
        }
        if (action === SKIP) continue
        const writer = action === EXISTING ? existing! : target
        const finishedAt = finished.get(link.id)
        const end = finishedAt ? endMinute(link.start, link.end, minuteOfDay(finishedAt)) : link.end
        const title = link.partIndex && link.partCount ? `${link.title} ${link.partIndex}/${link.partCount}` : link.title
        const kind = link.kind as CalendarBlockWrite['kind']
        const write = { blockId: link.id, date, kind, title, start: link.start, end, description: internalNote(kind) }
        const written = `${link.start}-${end} ${title}`
        const [current] = store.calendarLinks(date, link.id)
        let eventId = current.calendarEventId
        action = step(action, !!eventId, current.calendarSource === writer.kind, current.calendarWritten === written)
        if (action === UPDATE) action = step(action, await writer.updateBlock(eventId!, write) !== 'not_found')
        if (action === CREATE) {
          eventId = await writer.createBlock(write)
          action = step(action)
        }
        if (action === RECORD) {
          store.recordCalendarWrite(link.id, { eventId, source: writer.kind, written })
          changed = true
        }
      } catch (error) {
        logErrorBestEffort(`[timebox] Calendar sync failed for block ${link.id}:`, error instanceof Error ? error.message : String(error))
      }
    }
    return changed
  }

  const syncs = new Map<string, Promise<void>>()

  /** Queue a calendar sync for a date; serialized per date, never rejects. */
  function scheduleCalendarSync(date: string): Promise<void> {
    const previous = syncs.get(date) ?? Promise.resolve()
    const next = previous.then(async () => {
      try { if (await syncDay(date)) host.announce(date) }
      catch (error) { logErrorBestEffort('[timebox] Calendar sync failed:', error instanceof Error ? error.message : String(error)) }
    })
    syncs.set(date, next)
    void next.finally(() => { if (syncs.get(date) === next) syncs.delete(date) })
    return next
  }

  return { timeboxCalendarSource, readBusyEvents, scheduleCalendarSync }
}

export type TimeboxCalendar = ReturnType<typeof createTimeboxCalendar>
