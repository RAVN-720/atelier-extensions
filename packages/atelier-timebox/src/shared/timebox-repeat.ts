/**
 * Repeating timeboxes: Google Calendar's rules (daily / weekly / monthly, every
 * N, ends never / on a date / after N). Pure. A series starts on its first
 * occurrence; weeks run Monday–Sunday (RFC 5545's default WKST) for intervals;
 * a month without the day is skipped. Reference: docs/timeboxing.md.
 */
import type { RepeatRule, Weekday } from './contracts/timebox'
import { addDays, daysBetween, isTimeboxDate, weekdayName, weekdayOf } from './timebox-time'

/** How far ahead a first occurrence is looked for, and how far 「after N」 is counted. */
export const REPEAT_HORIZON_DAYS = 5 * 366

const mondayOf = (date: string) => addDays(date, -((weekdayOf(date) + 6) % 7))
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1

/** The rule's own pattern, ignoring its end. */
function matches(rule: RepeatRule, startDate: string, date: string): boolean {
  switch (rule.freq) {
    case 'daily': return daysBetween(startDate, date) % rule.interval === 0
    case 'weekly': return (rule.weekdays ?? []).includes(weekdayOf(date)) && (daysBetween(mondayOf(startDate), mondayOf(date)) / 7) % rule.interval === 0
    case 'monthly': return Number(date.slice(8)) === (rule.monthDay ?? Number(startDate.slice(8))) && (monthIndex(date) - monthIndex(startDate)) % rule.interval === 0
  }
}

/** Occurrences from `startDate` through `date`, inclusive. */
export function occurrencesThrough(rule: RepeatRule, startDate: string, date: string): number {
  let count = 0
  const days = Math.min(daysBetween(startDate, date), REPEAT_HORIZON_DAYS)
  for (let offset = 0; offset <= days; offset++) if (matches(rule, startDate, addDays(startDate, offset))) count++
  return count
}

export function occursOn(rule: RepeatRule, startDate: string, date: string): boolean {
  if (date < startDate || !matches(rule, startDate, date)) return false
  if (rule.ends.kind === 'on') return date <= rule.ends.date
  if (rule.ends.kind === 'after') return occurrencesThrough(rule, startDate, date) <= rule.ends.count
  return true
}

/** The first date ≥ `from` the series falls on; null when it never does again. */
export function nextOccurrence(rule: RepeatRule, startDate: string, from: string): string | null {
  let count = 0
  const days = Math.max(0, daysBetween(startDate, from)) + REPEAT_HORIZON_DAYS
  for (let offset = 0; offset <= days; offset++) {
    const date = addDays(startDate, offset)
    if (rule.ends.kind === 'on' && date > rule.ends.date) return null
    if (!matches(rule, startDate, date)) continue
    count++
    if (rule.ends.kind === 'after' && count > rule.ends.count) return null
    if (date >= from) return date
  }
  return null
}

/** The rule for the part of a series from `date` on, after 這次和之後 splits it. */
export function remainingRule(rule: RepeatRule, startDate: string, date: string): RepeatRule {
  if (rule.ends.kind !== 'after') return rule
  const before = date > startDate ? occurrencesThrough(rule, startDate, addDays(date, -1)) : 0
  return { ...rule, ends: { kind: 'after', count: Math.max(1, rule.ends.count - before) } }
}

const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 0]

/** 「每天」「每個工作日」「每週一三五」「每 2 週一」「每月 9 日」. */
export function repeatLabel(rule: RepeatRule): string {
  const every = (unit: string) => rule.interval === 1 ? `每${unit}` : `每 ${rule.interval} ${unit}`
  switch (rule.freq) {
    case 'daily': return rule.interval === 1 ? '每天' : `每 ${rule.interval} 天`
    case 'weekly': {
      const days = WEEKDAYS.filter(day => rule.weekdays?.includes(day))
      if (rule.interval === 1 && days.length === 5 && days.every(day => day >= 1 && day <= 5)) return '每個工作日'
      if (rule.interval === 1 && days.length === 7) return '每天'
      return `${every('週')}${days.map(weekdayName).join('')}`
    }
    case 'monthly': return `${rule.interval === 1 ? '每月' : `每 ${rule.interval} 個月`} ${rule.monthDay} 日`
  }
}

/** Validates a rule's shape; returns a clean copy or throws a plain Chinese message. `from`: the day the series is created on. */
export function checkRepeatRule(value: unknown, from: string): RepeatRule {
  const rule = value as Partial<RepeatRule> | null
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error('重複規則格式不正確。')
  if (rule.freq !== 'daily' && rule.freq !== 'weekly' && rule.freq !== 'monthly') throw new Error('重複只能是每天、每週或每月。')
  if (!Number.isInteger(rule.interval) || rule.interval! < 1 || rule.interval! > 99) throw new Error('重複間隔要是 1–99。')
  const ends = rule.ends as RepeatRule['ends'] | undefined
  let cleanEnds: RepeatRule['ends']
  if (ends?.kind === 'never') cleanEnds = { kind: 'never' }
  else if (ends?.kind === 'on') {
    if (!isTimeboxDate(ends.date) || ends.date < from) throw new Error('結束日期要在開始那天或之後。')
    cleanEnds = { kind: 'on', date: ends.date }
  } else if (ends?.kind === 'after') {
    if (!Number.isInteger(ends.count) || ends.count < 1 || ends.count > 999) throw new Error('重複次數要是 1–999。')
    cleanEnds = { kind: 'after', count: ends.count }
  } else throw new Error('重複要設定結束方式。')
  const clean: RepeatRule = { freq: rule.freq, interval: rule.interval!, ends: cleanEnds }
  if (rule.freq === 'weekly') {
    const days = rule.weekdays
    if (!Array.isArray(days) || !days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('每週重複要選星期幾。')
    clean.weekdays = [...new Set(days)].sort((a, b) => a - b) as Weekday[]
  }
  if (rule.freq === 'monthly') {
    if (!Number.isInteger(rule.monthDay) || rule.monthDay! < 1 || rule.monthDay! > 31) throw new Error('每月重複要選 1–31 日。')
    clean.monthDay = rule.monthDay
  }
  return clean
}
