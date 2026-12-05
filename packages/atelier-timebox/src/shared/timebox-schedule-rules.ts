import type { ScheduleRuleEffect, Weekday } from './contracts/timebox'
import { weekdayName, weekdayOf } from './timebox-time'

/**
 * Scheduling rules the user writes as sentences (docs/timeboxing.md § Scheduling
 * rules). Pure: validation, which rule holds an item off a date, and the plain
 * lines the 排程規則 view and held items show.
 */

export const RULE_TEXT_MAX = 300

/** Monday first, the way the week reads. */
const WEEK: Weekday[] = [1, 2, 3, 4, 5, 6, 0]

/** 「週一到週五」「週六、日」「週一、三、五」「每天」. */
export function weekdaysLabel(weekdays: readonly Weekday[]): string {
  const days = WEEK.filter(day => weekdays.includes(day))
  if (days.length === 7) return '每天'
  const positions = days.map(day => WEEK.indexOf(day))
  const consecutive = days.length >= 3 && positions.every((position, index) => index === 0 || position === positions[index - 1] + 1)
  if (consecutive) return `週${weekdayName(days[0])}到週${weekdayName(days[days.length - 1])}`
  return `週${days.map(weekdayName).join('、')}`
}

/** What planning does with a rule; project ids it cannot name read as 「已刪除的專案」. */
export function ruleSummary(effect: ScheduleRuleEffect | null, projectNames: ReadonlyMap<string, string>): string {
  if (!effect) return '只記錄，排程還不會照做'
  const names = effect.projectIds.map(id => projectNames.get(id) ?? '已刪除的專案').join('、')
  return `${names} 只排在${weekdaysLabel(effect.weekdays)}`
}

/** Validates a rule; returns a clean copy or throws a plain Chinese message. */
export function checkScheduleRule(input: { text: unknown; effect: unknown }, knownProjectIds: ReadonlySet<string>): { text: string; effect: ScheduleRuleEffect | null } {
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text || text.length > RULE_TEXT_MAX) throw new Error(`規則要有 1–${RULE_TEXT_MAX} 字的說明。`)
  if (input.effect === null || input.effect === undefined) return { text, effect: null }
  const effect = input.effect as Partial<ScheduleRuleEffect>
  if (effect.kind !== 'projectDays') throw new Error('這種規則 Atelier 還不會照做。')
  const projectIds = Array.isArray(effect.projectIds) ? [...new Set(effect.projectIds)] : []
  if (!projectIds.length || projectIds.some(id => typeof id !== 'string' || !knownProjectIds.has(id))) throw new Error('要選至少一個現有的專案。')
  const weekdays = Array.isArray(effect.weekdays) ? [...new Set(effect.weekdays)] : []
  if (!weekdays.length || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('要選至少一天。')
  if (weekdays.length === 7) throw new Error('七天都排等於沒有限制，請少選幾天。')
  return { text, effect: { kind: 'projectDays', projectIds, weekdays: WEEK.filter(day => weekdays.includes(day)) } }
}

/** The first rule that keeps work of `projectId` off `date`, or null when the date is open to it. Work without a project is never held. */
export function ruleHolding<R extends { effect: ScheduleRuleEffect | null }>(rules: readonly R[], projectId: string | null, date: string): R | null {
  if (!projectId) return null
  const weekday = weekdayOf(date)
  return rules.find(rule => rule.effect?.kind === 'projectDays' && rule.effect.projectIds.includes(projectId) && !rule.effect.weekdays.includes(weekday)) ?? null
}

/** Reason on a held item: 「排程規則：工作專案只排在週一到週五」. */
export const heldReason = (summary: string) => `排程規則：${summary}`
