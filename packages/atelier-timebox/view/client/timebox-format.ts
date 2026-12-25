import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, getLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import type { DayBlock, FocusCandidate, FragmentItem } from '../../src/shared/contracts/timebox'

/** Wording and time arithmetic for timeboxing. Times of day are minutes from local
 * midnight, instants epoch ms, dates local YYYY-MM-DD (see the contract). */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六']

const pad = (value: number) => String(value).padStart(2, '0')

/** 09:30 */
export function clock(minute: number): string {
  const whole = Math.floor(minute)
  return `${pad(Math.floor(whole / 60))}:${pad(whole % 60)}`
}

/** 10:40–12:10 */
export function clockRange(start: number, end: number): string {
  return `${clock(start)}–${clock(end)}`
}

type Period = string
function period(minute: number): { period: Period; hour: number } {
  const hour = Math.floor(minute / 60) % 24
  if (hour < 12) return { period: uiText('上午'), hour: hour === 0 ? 12 : hour }
  if (hour === 12) return { period: uiText('中午'), hour: 12 }
  return { period: uiText('下午'), hour: hour - 12 }
}

/** Calendar hour gutter: 上午9點, 中午12點, 下午1點. */
export function calendarHour(hour: number): string {
  const { period: name, hour: shown } = period(hour * 60)
  if (getLocale() === 'en') return `${shown} ${hour % 24 < 12 ? 'AM' : 'PM'}`
  return msg`${name}${shown}點`
}

/** 上午10:40, 中午12:10, 下午1:00 */
export function calendarTime(minute: number): string {
  const { period: name, hour } = period(minute)
  if (getLocale() === 'en') return `${hour}:${pad(Math.floor(minute) % 60)} ${minute % 1440 < 720 ? 'AM' : 'PM'}`
  return `${name}${hour}:${pad(Math.floor(minute) % 60)}`
}

/** 上午10:40 – 中午12:10; the second period is dropped when it repeats (下午1:10 – 1:40). */
export function calendarRange(start: number, end: number): string {
  if (getLocale() === 'en') return `${calendarTime(start)} – ${calendarTime(end)}`
  const from = period(start), to = period(end)
  const tail = from.period === to.period ? `${to.hour}:${pad(Math.floor(end) % 60)}` : calendarTime(end)
  return `${calendarTime(start)} – ${tail}`
}

/** 55 分, 2 小時, 5 小時 55 分 */
export function duration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  const hours = Math.floor(total / 60), rest = total % 60
  if (!hours) return msg`${rest} 分`
  return rest ? msg`${hours} 小時 ${rest} 分` : msg`${hours} 小時`
}

function parseDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

/** 11/9 週一 */
export function dateLabel(date: string): string {
  const value = parseDate(date)
  if (getLocale() === 'en') return value.toLocaleDateString('en', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
  return `${value.getUTCMonth() + 1}/${value.getUTCDate()} ${WEEKDAYS[value.getUTCDay()]}`
}

/** 11 月 9 日 */
export function longDate(date: string): string {
  const value = parseDate(date)
  if (getLocale() === 'en') return value.toLocaleDateString('en', { timeZone: 'UTC', month: 'long', day: 'numeric' })
  return msg`${value.getUTCMonth() + 1} 月 ${value.getUTCDate()} 日`
}

/** 11 月 9 日（一）: the composer names a day other than today this way. */
export function dayName(date: string): string {
  if (getLocale() === 'en') return dateLabel(date)
  return `${longDate(date)}（${WEEKDAYS[parseDate(date).getUTCDay()].slice(1)}）`
}

export function weekday(date: string): string { return uiText(WEEKDAYS[parseDate(date).getUTCDay()]) }
export function dayOfMonth(date: string): number { return parseDate(date).getUTCDate() }

export function shiftDate(date: string, days: number): string {
  const value = parseDate(date)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

/** The device's local date for an instant. */
export function localDate(at: number): string {
  const value = new Date(at)
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
}

/** Fractional minute of the local day for an instant. */
export function minuteOfDay(at: number): number {
  const value = new Date(at)
  return value.getHours() * 60 + value.getMinutes() + value.getSeconds() / 60 + value.getMilliseconds() / MINUTE
}

export type StaleTone = 'plain' | 'light' | 'strong'
export interface Staleness { tone: StaleTone; label: string }

/** How long an item has waited for the user: under a day is plain text (等你 N 小時),
 * one to two days a light butter chip (等你 N 天), three days or more a strong chip (擱置 N 天). */
export function staleness(waitingSince: number, now: number): Staleness {
  const waited = Math.max(0, now - waitingSince)
  if (waited < HOUR) return { tone: 'plain', label: msg`等你 ${Math.max(1, Math.floor(waited / MINUTE))} 分` }
  if (waited < DAY) return { tone: 'plain', label: msg`等你 ${Math.floor(waited / HOUR)} 小時` }
  const days = Math.floor(waited / DAY)
  return days >= 3 ? { tone: 'strong', label: msg`擱置 ${days} 天` } : { tone: 'light', label: msg`等你 ${days} 天` }
}

/** Most stale first. */
export function byStaleness(fragments: FragmentItem[]): FragmentItem[] {
  return [...fragments].sort((a, b) => a.waitingSince - b.waitingSince)
}

/** Focus work over 90 minutes is planned in parts. */
export const FOCUS_PART_MINUTES = 90
export function partCount(estimateMinutes: number): number {
  return Math.max(1, Math.ceil(estimateMinutes / FOCUS_PART_MINUTES))
}

/** 短片試拍 · 1/2, 零碎 · 今天 3 件 */
export function blockTitle(block: Pick<DayBlock, 'kind' | 'title' | 'part' | 'fragmentIds'>): string {
  if (block.kind === 'fragment' && !block.title) return fragmentCountLabel(block.fragmentIds.length)
  if (block.kind === 'free' && !block.title) return uiText('空檔')
  return block.part && block.part.count > 1 ? `${block.title} · ${block.part.index}/${block.part.count}` : block.title
}

/** In a sentence: 短片試拍 1/2 */
export function blockName(block: Pick<DayBlock, 'kind' | 'title' | 'part' | 'fragmentIds'>): string {
  return blockTitle(block).replace(' · ', ' ')
}

export function fragmentCountLabel(count: number): string { return msg`零碎 · ${count} 件` }

/** Reason line under a focus candidate: 「Atelier 還沒自動做過 · 切成 2 段」. */
export function focusReason(candidate: Pick<FocusCandidate, 'reason' | 'estimateMinutes'>): string {
  const parts = partCount(candidate.estimateMinutes)
  return parts > 1 ? msg`${candidate.reason} · 切成 ${parts} 段` : candidate.reason
}
