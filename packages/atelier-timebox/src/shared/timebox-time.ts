import type { ScheduleRuleEffect, Weekday } from './contracts/timebox'
import schedule from './schedule.json'

/**
 * Local-time helpers for timeboxing. Dates are local `YYYY-MM-DD`, times of day
 * are minutes from local midnight, instants are epoch ms. "Local" is the host's
 * time zone: the daemon sets it from the extension context (setTimeZone), and
 * without one (the views) it is the process's own zone.
 */

export const MINUTE_MS = 60_000
export const DAY_MS = 86_400_000

const pad = (value: number) => String(value).padStart(2, '0')

interface WallClock { year: number; month: number; day: number; hour: number; minute: number; second: number }

let zoneFormat: Intl.DateTimeFormat | null = null

/** Sets the IANA zone `localDate`, `minuteOfDay` and `instantAt` use; unset or unknown falls back to the process's zone. */
export function setTimeZone(timeZone: string | null | undefined): void {
  zoneFormat = null
  if (!timeZone) return
  try {
    zoneFormat = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
    })
  } catch { zoneFormat = null }
}

/** The zone set with setTimeZone, or null for the process's zone. */
export const timeZone = (): string | null => zoneFormat?.resolvedOptions().timeZone ?? null

function wallClock(at: number): WallClock {
  if (!zoneFormat) {
    const date = new Date(at)
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes(), second: date.getSeconds() }
  }
  const parts: Record<string, number> = {}
  for (const part of zoneFormat.formatToParts(at)) if (part.type !== 'literal') parts[part.type] = Number(part.value)
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute, second: parts.second }
}

/** How far the zone's wall clock is ahead of UTC at `at`, in ms. */
function zoneOffset(at: number): number {
  const wall = wallClock(at)
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second) - Math.floor(at / 1000) * 1000
}

export function isTimeboxDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

export function localDate(at: number): string {
  const { year, month, day } = wallClock(at)
  return `${year}-${pad(month)}-${pad(day)}`
}

/** Minutes since local midnight, rounded down. */
export function minuteOfDay(at: number): number {
  const { hour, minute } = wallClock(at)
  return hour * 60 + minute
}

/** The instant of a minute of day on a local date (minutes may exceed one day). */
export function instantAt(date: string, minute: number): number {
  const [y, m, d] = date.split('-').map(Number)
  if (!zoneFormat) return new Date(y, m - 1, d, 0, minute).getTime()
  // Read the wall clock as UTC, shift by the zone's offset there, and correct once when DST changed it.
  const guess = Date.UTC(y, m - 1, d, 0, minute)
  const first = guess - zoneOffset(guess)
  const offset = zoneOffset(first)
  return offset === zoneOffset(guess) ? first : guess - offset
}

const utcDate = (date: Date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return utcDate(new Date(Date.UTC(y, m - 1, d + days)))
}

/** `HH:MM` for a minute of day, e.g. 610 → 10:10. */
export function formatMinute(minute: number): string {
  const clamped = Math.max(0, Math.round(minute))
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`
}

export function formatRange(start: number, end: number): string {
  return `${formatMinute(start)}–${formatMinute(end)}`
}

/** Sunday = 0 … Saturday = 6, for a local date. */
export function weekdayOf(date: string): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const at = (date: string) => { const [y, m, d] = date.split('-').map(Number); return Date.UTC(y, m - 1, d) }
  return Math.round((at(to) - at(from)) / DAY_MS)
}

const PERIODS = ['上午', '中午', '下午'] as const
const periodOf = (minute: number) => PERIODS[minute < 12 * 60 ? 0 : minute < 13 * 60 ? 1 : 2]
const twelve = (minute: number) => { const hour = Math.floor(minute / 60) % 12 || 12; return `${hour}:${pad(minute % 60)}` }

/** 「下午5:30」, the day panel's clock: 上午 before 12:00, 中午 12:00–12:59, 下午 after. */
export function formatClock(minute: number): string {
  const clamped = Math.max(0, Math.round(minute))
  return `${periodOf(clamped)}${twelve(clamped)}`
}

/** 「下午5:30 – 6:30」「中午12:10 – 下午1:00」: the end drops its period when it is the same. */
export function formatClockRange(start: number, end: number): string {
  return `${formatClock(start)} – ${periodOf(start) === periodOf(end) ? twelve(end) : formatClock(end)}`
}

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'] as const
export const weekdayName = (weekday: number) => WEEKDAY_NAMES[weekday]

/** 「11/10 週一」. */
export function formatShortDate(date: string): string {
  const [, m, d] = date.split('-').map(Number)
  return `${m}/${d} 週${weekdayName(weekdayOf(date))}`
}

// Rust emits all 128 week selections for the daemon and offline views.
// Keep unknown values out of bitwise coercion, including booleans and strings.
export const RULE_TEXT_MAX = schedule.maxText
function dayMask(days: readonly unknown[], strict: boolean): number {
  let mask = 0
  for (const day of days) {
    if (typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6) mask |= 1 << day
    else if (strict) return 0
  }
  return mask
}

export function weekdaysLabel(weekdays: readonly Weekday[]): string {
  return schedule.labels[dayMask(weekdays, false)]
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
  const mask = Array.isArray(effect.weekdays) ? dayMask(effect.weekdays, true) : 0
  const error = (schedule.errors as Record<number, string>)[mask]
  if (error) throw new Error(error)
  return { text, effect: { kind: 'projectDays', projectIds, weekdays: schedule.days[mask].slice() as Weekday[] } }
}

/** Index only blocked projects. Earlier rules have priority, including when
 * two rules cover different groups that contain the same project. */
export function scheduleForDate<R extends { effect: ScheduleRuleEffect | null }>(rules: readonly R[], date: string) {
  const weekday = weekdayOf(date)
  const blocked = new Map<string, R>()
  for (const rule of rules) {
    const effect = rule.effect
    if (effect?.kind !== 'projectDays' || effect.weekdays.includes(weekday)) continue
    for (const project of effect.projectIds) if (!blocked.has(project)) blocked.set(project, rule)
  }
  return (projectId: string | null): R | null => projectId ? blocked.get(projectId) ?? null : null
}

export function ruleHolding<R extends { effect: ScheduleRuleEffect | null }>(rules: readonly R[], projectId: string | null, date: string): R | null {
  return projectId ? scheduleForDate(rules, date)(projectId) : null
}

/** Reason on a held item: 「排程規則：工作專案只排在週一到週五」. */
export const heldReason = (summary: string) => `排程規則：${summary}`
