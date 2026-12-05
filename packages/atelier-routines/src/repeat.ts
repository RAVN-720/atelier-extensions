import type { RepeatRule, Weekday } from './contracts/repeat'
import { addDays, daysBetween, isTimeboxDate, weekdayOf } from './time'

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
