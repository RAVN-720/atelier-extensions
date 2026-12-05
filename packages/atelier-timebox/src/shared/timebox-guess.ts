/**
 * Reads one sentence from the day panel's composer into a NewItem. Pure and
 * deterministic; the daemon asks Jev only for the priority and complexity this
 * leaves unread. Reference: docs/timeboxing.md, design brief 「Adding and editing」.
 */
import type { ItemDeadline, ItemPriority, NewItem, RepeatRule, Weekday } from './contracts/timebox'
import { normalizeReport, parseDuration, toNumber } from './timebox-report'
import { weekdayOf } from './timebox-time'

export type GuessField = 'title' | 'estimateMinutes' | 'priority' | 'deadline' | 'complexity' | 'fixedStart' | 'repeat'

export interface ItemGuess {
  item: NewItem
  /** Fields the sentence set; the rest are defaults. */
  read: GuessField[]
}

/** 60 分、中、今天內、中、自動排、不重複. */
export const NEW_ITEM_DEFAULTS: Readonly<Omit<NewItem, 'title'>> = Object.freeze({
  estimateMinutes: 60, priority: 'normal', deadline: { kind: 'today' as const }, complexity: 'medium', fixedStart: null, repeat: null
})

export const GUESS_TEXT_MAX = 200
export const ITEM_TITLE_MAX = 120
export const ITEM_MINUTES_MIN = 5
export const ITEM_MINUTES_MAX = 600

type SpanKind = 'repeat' | 'deadline' | 'time' | 'duration' | 'priority'
interface Span { start: number; end: number; kind: SpanKind }

const NUM = '(\\d{1,2}|[一二兩两三四五六七八九十]{1,3})'
const PERIOD = '(?:(上午|早上|中午|下午|晚上|傍晚)\\s*)?'
/** 「5 點」「5點半」「9 點 15 分」「17:00」, with an optional period word before it. */
const CLOCK = `${PERIOD}${NUM}\\s*(?::(\\d{2})|點(?!點|兒)\\s*(?:(半)|(\\d{1,2}|[一二三四五六七八九十]{1,3})\\s*分(?!鐘)|(\\d{1,2})(?!\\s*(?:分鐘|小時|鐘頭|h|m)))?(?:鐘)?)`
/** Duration phrases, for trimming them off a title's edges once parseDuration has read them. */
const DURATION_NUMBER = '(?:\\d+(?:\\.\\d+)?|[零〇一二兩两三四五六七八九十]{1,3})'
const DURATION_PHRASE = new RegExp(`${DURATION_NUMBER}\\s*個?半?\\s*(?:小時|鐘頭)半?|半\\s*個?\\s*(?:小時|鐘頭)|${DURATION_NUMBER}\\s*(?:hours?|hrs?|h|分鐘|分|minutes?|mins?|m)(?![a-z])`, 'gi')
const BEFORE = '\\s*(?:之|以)?前'
const WEEKDAY_CHARS = '一二三四五六日天'
const WEEKDAY_OF: Record<string, Weekday> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

/** Minute of day for a clock phrase; hours 1–7 without a period word are afternoon. */
function clockMinute(period: string | undefined, hourRaw: string, minuteRaw: string | undefined, half: string | undefined): number | null {
  const hour = toNumber(hourRaw)
  const minute = half ? 30 : minuteRaw ? toNumber(minuteRaw) : 0
  if (hour === null || minute === null || !Number.isInteger(hour) || hour > 23 || minute > 59) return null
  let h = hour
  if (period === '下午' || period === '晚上' || period === '傍晚') { if (h < 12) h += 12 }
  else if (period === '中午') { if (h < 6) h += 12 }
  else if (!period && h >= 1 && h <= 7) h += 12
  return h > 23 ? null : h * 60 + minute
}

/** A Chinese-numeral hour needs a clear start (「三點對稿」), so 「快一點」 is not 13:00. */
function clearStart(text: string, index: number): boolean {
  const before = text[index - 1]
  return before === undefined || !/[一-鿿]/.test(before) || '在於從到約'.includes(before)
}

export function guessNewItem(input: string, options: { date?: string } = {}): ItemGuess {
  // Same length as `text` (the normalization past whitespace is 1:1), so titles keep the user's own characters.
  const display = input.replace(/[\s　]+/g, ' ').trim()
  const text = normalizeReport(display)
  const spans: Span[] = []
  const free = (start: number, end: number) => spans.every(span => end <= span.start || start >= span.end)
  const claim = (pattern: RegExp, kind: SpanKind, read: (match: RegExpExecArray) => boolean) => {
    for (const match of text.matchAll(pattern)) {
      const start = match.index!
      const end = start + match[0].length
      if (!match[0].trim() || !free(start, end)) continue
      if (read(match as RegExpExecArray)) spans.push({ start, end, kind })
    }
  }
  const read = new Set<GuessField>()
  const item: NewItem = { title: '', ...NEW_ITEM_DEFAULTS, deadline: { ...NEW_ITEM_DEFAULTS.deadline } }
  const today = options.date

  // Repeat: 每月 N 號 → 每週一三五 → 每個工作日 → 每天.
  const repeat = (rule: Omit<RepeatRule, 'ends'>) => { if (item.repeat) return false; item.repeat = { ...rule, ends: { kind: 'never' } }; read.add('repeat'); return true }
  const interval = (raw: string | undefined) => { const value = raw ? toNumber(raw) : 1; return value && value >= 1 && value <= 99 ? value : null }
  claim(new RegExp(`每\\s*${NUM}?\\s*個?\\s*月\\s*(?:${NUM}\\s*[號日])?`, 'g'), 'repeat', match => {
    const every = interval(match[1])
    const day = match[2] ? toNumber(match[2]) : today ? Number(today.slice(8)) : null
    if (!every || !day || day < 1 || day > 31) return false
    return repeat({ freq: 'monthly', interval: every, monthDay: day })
  })
  claim(new RegExp(`每\\s*${NUM}?\\s*個?\\s*(?:週|周|星期|禮拜)\\s*([${WEEKDAY_CHARS}](?:\\s*[、,和跟及]?\\s*[${WEEKDAY_CHARS}])*)?`, 'g'), 'repeat', match => {
    const every = interval(match[1])
    const days = match[2]
      ? [...new Set([...match[2]].flatMap(char => WEEKDAY_OF[char] ?? []))].sort((a, b) => a - b)
      : today ? [weekdayOf(today)] : []
    if (!every || !days.length) return false
    return repeat({ freq: 'weekly', interval: every, weekdays: days })
  })
  claim(/(?:每\s*個?\s*)?(?:工作日|平日)/g, 'repeat', () => repeat({ freq: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5] }))
  claim(new RegExp(`每\\s*${NUM}?\\s*個?\\s*[天日]`, 'g'), 'repeat', match => {
    const every = interval(match[1])
    return every ? repeat({ freq: 'daily', interval: every }) : false
  })

  // Deadline: 「5 點前」「17:00 前」「下午5點前」「中午前」, then 今天 / 明天.
  const deadline = (value: ItemDeadline) => {
    if (read.has('deadline') && item.deadline.kind === 'time') return true
    item.deadline = value; read.add('deadline'); return true
  }
  claim(/(?:上午|中午)(?:之|以)?前/g, 'deadline', () => deadline({ kind: 'time', minute: 12 * 60 }))
  claim(new RegExp(`${CLOCK}${BEFORE}`, 'g'), 'deadline', match => {
    if (/^[一二兩两三四五六七八九十]/.test(match[2]) && !match[1] && !clearStart(text, match.index!)) return false
    const minute = clockMinute(match[1], match[2], match[3] ?? match[5] ?? match[6], match[4])
    return minute === null ? false : deadline({ kind: 'time', minute })
  })
  claim(/今天(?:之?內|以?前)?|今日/g, 'deadline', () => read.has('deadline') ? true : deadline({ kind: 'today' }))
  claim(/明天|明日/g, 'deadline', () => read.has('deadline') ? true : deadline({ kind: 'tomorrow' }))

  // A set time: a clock phrase without 前.
  claim(new RegExp(CLOCK, 'g'), 'time', match => {
    if (item.fixedStart !== null) return false
    const hasClockMark = /[:點]/.test(match[0])
    if (!hasClockMark) return false
    if (/^[一二兩两三四五六七八九十]/.test(match[2]) && !match[1] && !clearStart(text, match.index!)) return false
    const minute = clockMinute(match[1], match[2], match[3] ?? match[5] ?? match[6], match[4])
    if (minute === null) return false
    item.fixedStart = minute; read.add('fixedStart'); return true
  })

  // Duration, read from what is left so 「9 點 15 分」 is not 15 minutes.
  const masked = [...text].map((char, index) => spans.some(span => index >= span.start && index < span.end) ? ' ' : char).join('')
  const minutes = parseDuration(masked)
  if (minutes !== null && minutes >= ITEM_MINUTES_MIN && minutes <= ITEM_MINUTES_MAX) {
    item.estimateMinutes = minutes; read.add('estimateMinutes')
    claim(DURATION_PHRASE, 'duration', () => true)
  }

  // Priority: 不急 / 有空再 → low; 急 / 緊急 / 重要 → high. Low first: 不急 contains 急.
  const priority = (value: ItemPriority) => { if (read.has('priority')) return true; item.priority = value; read.add('priority'); return true }
  claim(/不急|不趕|有空再|有空的時候|不重要|慢慢來/g, 'priority', () => priority('low'))
  claim(/緊急|急件|很急|急|重要|優先/g, 'priority', () => priority('high'))

  item.title = titleOf(text, display, spans)
  if (item.title) read.add('title')
  else item.title = display.slice(0, ITEM_TITLE_MAX)
  const order: GuessField[] = ['title', 'estimateMinutes', 'priority', 'deadline', 'complexity', 'fixedStart', 'repeat']
  return { item, read: order.filter(field => read.has(field)) }
}

const EDGE = /[\s:：、。!！?？~～\-—]/

/** The first clause that is more than recognized phrases, with phrases at its edges trimmed. */
function titleOf(text: string, display: string, spans: readonly Span[]): string {
  const clauses: Array<{ start: number; end: number }> = []
  let start = 0
  for (let index = 0; index <= text.length; index++) {
    if (index === text.length || /[，,;；。!！?？\n]/.test(text[index])) { clauses.push({ start, end: index }); start = index + 1 }
  }
  const inSpan = (index: number) => spans.find(span => index >= span.start && index < span.end)
  for (const clause of clauses) {
    const residue = [...text.slice(clause.start, clause.end)].filter((char, offset) => !inSpan(clause.start + offset) && !EDGE.test(char))
    if (!residue.length) continue
    let from = clause.start
    let to = clause.end
    for (let changed = true; changed && from < to;) {
      changed = false
      while (from < to && EDGE.test(text[from])) { from++; changed = true }
      while (to > from && EDGE.test(text[to - 1])) { to--; changed = true }
      const head = inSpan(from)
      if (head && head.kind !== 'priority' && head.end <= to) { from = head.end; changed = true }
      const tail = inSpan(to - 1)
      if (tail && tail.kind !== 'priority' && tail.start >= from) { to = tail.start; changed = true }
    }
    const title = (from < to ? display.slice(from, to) : display.slice(clause.start, clause.end)).trim()
    if (title) return title.slice(0, ITEM_TITLE_MAX)
  }
  return ''
}
