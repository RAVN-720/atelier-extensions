import type { RepeatRule, Weekday } from '../src/contracts/repeat'

const MINUTE = 60_000
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六']

const pad = (value: number) => String(value).padStart(2, '0')

/** 09:30 */
export function clock(minute: number): string {
  const whole = Math.floor(minute)
  return `${pad(Math.floor(whole / 60))}:${pad(whole % 60)}`
}

function parseDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

/** 11 月 9 日 */
export function longDate(date: string): string {
  const value = parseDate(date)
  return `${value.getUTCMonth() + 1} 月 ${value.getUTCDate()} 日`
}

export function weekday(date: string): string { return WEEKDAYS[parseDate(date).getUTCDay()] }
export function shiftDate(date: string, days: number): string {
  const value = parseDate(date)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

/** Fractional minute of the local day for an instant. */
export function minuteOfDay(at: number): number {
  const value = new Date(at)
  return value.getHours() * 60 + value.getMinutes() + value.getSeconds() / 60 + value.getMilliseconds() / MINUTE
}

const DAY_CHARS = ['日', '一', '二', '三', '四', '五', '六'] as const
export const weekdayChar = (day: Weekday) => DAY_CHARS[day]
const sortedDays = (days: readonly Weekday[] | undefined) => [...new Set(days ?? [])].sort((a, b) => a - b)

/** The short value on the repeat button: 每天, 每個工作日, 每週一, 每週一三五, 每 2 週二, 每月 9 日. */
export function repeatLabel(rule: RepeatRule | null): string {
  if (!rule) return '不重複'
  const interval = Math.max(1, rule.interval)
  if (rule.freq === 'daily') return interval > 1 ? `每 ${interval} 天` : '每天'
  if (rule.freq === 'weekly') {
    const days = sortedDays(rule.weekdays)
    if (interval === 1 && days.length === 7) return '每天'
    if (interval === 1 && days.join() === '1,2,3,4,5') return '每個工作日'
    return `${interval > 1 ? `每 ${interval} 週` : '每週'}${days.map(weekdayChar).join('')}`
  }
  return `${interval > 1 ? `每 ${interval} 個月` : '每月'} ${rule.monthDay ?? 1} 日`
}

