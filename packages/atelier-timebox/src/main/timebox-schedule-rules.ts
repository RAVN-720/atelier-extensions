import { randomUUID } from 'node:crypto'
import type { ScheduleRule, ScheduleRuleEffect, ScheduleRules } from '../shared/contracts/timebox'
import { checkScheduleRule, heldReason, ruleHolding, ruleSummary } from '../shared/timebox-schedule-rules'
import { localDate } from '../shared/timebox-time'

import type { TimeboxHost } from './host'
import type { StoredScheduleRule, TimeboxStore } from './timebox-store'

/** The author column only ever held the user's former name or `agent`, so anything but `agent` reads as the user. */
export const storedAuthor = (author: string): 'user' | 'agent' => author === 'agent' ? 'agent' : 'user'

/** Absent or `agent` is an agent; `user`, and any other name (older clients sent the user's former name), is the user. */
export const inputAuthor = (author: unknown): 'user' | 'agent' =>
  author === undefined || author === null || author === '' || author === 'agent' ? 'agent' : 'user'

export function createTimeboxScheduleRules(host: TimeboxHost, store: TimeboxStore) {
  const { ValidationError, observations } = host
  const { listProjectNames } = observations
  const { deleteScheduleRule, listScheduleRules, writeScheduleRule } = store
  /**
   * The user's scheduling rules (docs/timeboxing.md § Scheduling rules): the 排程規則
   * view, agent edits over /call, and the per-date check planning applies.
   */

  const projectNames = () => new Map(listProjectNames().map(project => [project.id, project.name]))

  const toRule = (row: StoredScheduleRule, names: ReadonlyMap<string, string>): ScheduleRule => ({
    id: row.id, text: row.text, effect: row.effect ?? null, summary: ruleSummary(row.effect ?? null, names), author: storedAuthor(row.author), createdAt: row.createdAt, updatedAt: row.updatedAt
  })

  function timeboxScheduleRules(): ScheduleRules {
    const projects = listProjectNames()
    const names = new Map(projects.map(project => [project.id, project.name]))
    return { rules: listScheduleRules().map(row => toRule(row, names)), projects }
  }

  /** Open plans and drafts read again; a day already planned keeps its blocks until it is planned or edited next. */
  const changed = () => { host.announce(localDate(Date.now())); return timeboxScheduleRules() }

  function timeboxSaveScheduleRule(input: { id?: string; text: string; effect: ScheduleRuleEffect | null; author?: string }): ScheduleRules {
    let clean: { text: string; effect: ScheduleRuleEffect | null }
    try { clean = checkScheduleRule({ text: input?.text, effect: input?.effect }, new Set(listProjectNames().map(project => project.id))) }
    catch (error) { throw new ValidationError(error instanceof Error ? error.message : '規則格式不正確。') }
    const author = inputAuthor(input.author)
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
    const rules = listScheduleRules().filter(rule => rule.effect)
    if (!rules.length) return () => null
    let names: Map<string, string> | null = null
    return projectId => {
      const rule = ruleHolding(rules, projectId, date)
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
