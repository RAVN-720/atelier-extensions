/**
 * Timeboxing's maintained rules: settings defaults, classification, fragment
 * estimates and due windows, and estimate learning. Pure and shared by
 * the daemon and clients. Reference: docs/timeboxing.md.
 */
import type { ScheduleRuleEffect, NewItem, ClassSource, FragmentDue, WorkClass, RepeatRule, Weekday } from './contracts/timebox'
import { dayMask, addDays, isTimeboxDate, weekdayName, weekdayOf } from './timebox-time'

import { wasm } from './timebox-wasm.json'

interface CalendarPolicy {
  calendar_step(state: number, linked?: boolean, same?: boolean, internal?: boolean, localDefault?: boolean, removed?: boolean): number
  calendar_keep(focus: boolean, fragment: boolean, deleted: boolean, hasEvent: boolean): number
  calendar_end(start: number, end: number, minute: number): number
}
interface FocusOrder {
  offer_focus(slot: number, saved: boolean, position: number, carried: boolean, due: number, priority: number, updated: number, held: boolean): void
  finish_focus(): number
  focus_slot(index: number): number
}

// A pass may be interrupted by a store exception. Its queue must not be reused.
export const createFocusOrder = () => new WebAssembly.Instance(compiled).exports as unknown as FocusOrder

interface Engine extends CalendarPolicy {
  block_status(done: boolean, current: boolean, closed: boolean, end: number, now: number): number
  settings_error(start: number, end: number, noStart: boolean, noEnd: boolean, lunchStart: number, lunchEnd: number,
    buffer: number, split: number, restAfter: number, rest: number): number
  schema_step(index: number, survey: boolean, installed: number): number
  schema_length(): number
  actions_ptr(): number
  actions_len(): number
  agent_author(stored: boolean, empty: boolean, agent: boolean): number
  day_blocked(mask: number, weekday: number): number
  triage_limit(key: number): number
  blocking(stage: boolean, visit: boolean, running: boolean, awaiting: boolean, same: boolean): number
  morning(blocking: boolean, elapsed: number): number
  ask_again(at: number, lastFailure: number, pending: number): number
  classify(manual: number, steering: number, focus: number, fragment: number, workflow: boolean, automated: boolean, chat: boolean): number
  max_report(): number
  text_input(size: number): number
  text_length(): number
  read_report(method: number): number
  minutes(): number
  horizon(): number
  recurrence(mode: number, kind: number, interval: number, weekdays: number, monthDay: number,
    first: number, target: number, until: number, count: number): number
  memory: WebAssembly.Memory
  reserve(count: number): number
  evaluate(method: number): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
let instance: Engine | undefined
const current = () => instance ??= new WebAssembly.Instance(compiled).exports as unknown as Engine

interface TimeboxMigrationDatabase {
  exec(sql: string): void
  prepare(sql: string): { all(): unknown[] }
}

/** The host owns the transaction. No prepared statements survive a schema change. */
export function migrateTimebox(db: TimeboxMigrationDatabase): void {
  const api = current()
  const read = (index: number, survey: boolean, installed = 0) => {
    const ptr = api.schema_step(index, survey, installed)
    return Buffer.from(api.memory.buffer, ptr, api.schema_length()).toString().split('\0')
  }
  for (let index = 0; ; index++) {
    const [query, ...names] = read(index, true)
    if (!query) return
    if (!names.length) { db.exec(query); continue }
    const columns = db.prepare(query).all() as Array<{ name: string }>
    const installed = names.reduce((mask, name, i) => columns.some(row => row.name === name) ? mask | (1 << i) : mask, 0)
    for (const ddl of read(index, false, installed)) if (ddl) db.exec(ddl)
  }
}

export function timeboxActions() {
  const api = current()
  return Buffer.from(api.memory.buffer, api.actions_ptr(), api.actions_len()).toString().split('\0').filter(Boolean)
}

export function ruleAuthor(stored: boolean, author: unknown): 'user' | 'agent' {
  return current().agent_author(stored, author == null || author === '', author === 'agent') ? 'agent' : 'user'
}

/** Index only blocked projects. Earlier rules have priority, including when
 * two rules cover different groups that contain the same project. */
export function scheduleForDate<R extends { effect: ScheduleRuleEffect | null }>(rules: readonly R[], date: string) {
  const weekday = weekdayOf(date)
  const blocked = new Map<string, R>()
  for (const rule of rules) {
    const effect = rule.effect
    if (effect?.kind !== 'projectDays') continue
    if (Number.isNaN(weekday) ? effect.weekdays.includes(weekday) : !current().day_blocked(dayMask(effect.weekdays, false), weekday)) continue
    for (const project of effect.projectIds) if (!blocked.has(project)) blocked.set(project, rule)
  }
  return (projectId: string | null): R | null => projectId ? blocked.get(projectId) ?? null : null
}

export function ruleHolding<R extends { effect: ScheduleRuleEffect | null }>(rules: readonly R[], projectId: string | null, date: string): R | null {
  return projectId ? scheduleForDate(rules, date)(projectId) : null
}

/** Reason on a held item: 「排程規則：工作專案只排在週一到週五」. */
export const heldReason = (summary: string) => `排程規則：${summary}`

export const statusIndex = (done: boolean, active: boolean, closed: boolean, end: number, now: number) =>
  current().block_status(done, active, closed, end, now)
export const calendarPolicy = (): CalendarPolicy => current()

/** Numeric planner ABI. Read results before calling another method. */
export function schedule(method: number, size: number, write: (data: Float64Array) => void): Float64Array {
  if (size > 0xfffffff) throw new RangeError('Timebox input exceeds Wasm address space')
  const engine = current()
  function buffer(count: number) {
    const offset = engine.reserve(count)
    return new Float64Array(engine.memory.buffer, offset, count)
  }
  try {
    write(buffer(size))
    const n = engine.evaluate(method)
    if (!n) throw new Error('Invalid timebox intervals')
    return buffer(n)
  } catch (error) {
    instance = undefined
    throw error
  } finally {
    if (engine.memory.buffer.byteLength > 8 * 1024 * 1024) instance = undefined
  }
}

// ─── Settings ────────────────────────────────────────────────────────────────

export interface TimeboxSettings {
  /** Minutes of day. */
  workStart: number
  workEnd: number
  /** The movable lunch break; null when the user turns it off. */
  lunchStart: number | null
  lunchEnd: number | null
  /** Gap before every focus or fragment block that follows another block. */
  bufferMinutes: number
  /** Focus work longer than this is split into parts of at most this length. */
  splitMinutes: number
  /** The add planner puts a 休息 after more than this many minutes of continuous work. */
  restAfterMinutes: number
  /** Length of that 休息; it replaces the buffer before the next block. */
  restMinutes: number
}

const settingsErrors = ['',
  '工作時間要是同一天內的開始與結束（分鐘）。',
  '午休的開始與結束要一起設定或一起關閉。',
  '午休時間不正確。',
  '緩衝要是 0–60 分。',
  '拆分門檻要是 15–240 分。',
  '連續工作多久要休息，要是 30–480 分。',
  '休息要是 5–60 分。'
]

export const DEFAULT_TIMEBOX_SETTINGS: TimeboxSettings = Object.freeze({
  workStart: 9 * 60 + 30,
  workEnd: 18 * 60 + 30,
  lunchStart: 12 * 60 + 10,
  lunchEnd: 13 * 60,
  bufferMinutes: 10,
  splitMinutes: 90,
  restAfterMinutes: 120,
  restMinutes: 15
})

/** Fragments due 「上午前」 must end by this minute of day. */
export const MORNING_END = 12 * 60

/** Validates a settings patch; returns the merged settings or throws a Chinese message. */
export function mergeTimeboxSettings(previous: TimeboxSettings, patch: Partial<TimeboxSettings>): TimeboxSettings {
  const allowed = Object.keys(DEFAULT_TIMEBOX_SETTINGS)
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('時間盒設定格式不正確。')
  if (Object.keys(patch).some(key => !allowed.includes(key))) throw new Error('時間盒設定含有不支援的欄位。')
  const next = { ...previous, ...patch }
  const number = (value: unknown) => typeof value === 'number' ? value : NaN
  const error = current().settings_error(number(next.workStart), number(next.workEnd),
    next.lunchStart === null, next.lunchEnd === null, number(next.lunchStart), number(next.lunchEnd),
    number(next.bufferMinutes), number(next.splitMinutes), number(next.restAfterMinutes), number(next.restMinutes))
  if (error) throw new Error(settingsErrors[error])
  return next
}

// ─── Minutes ─────────────────────────────────────────────────────────────────

/** 120 → [60, 60]; 200 → [65, 65, 70]. Parts are multiples of 5 and sum to the rounded total. */
export function splitFocusMinutes(minutes: number, splitMinutes: number): number[] {
  return Array.from(schedule(2, 2, v => v.set([minutes, splitMinutes])))
}

/** Default focus estimate from the task's complexity level (1–5). */
export function defaultFocusEstimate(complexityLevel: number | null | undefined): number {
  const byLevel: Record<number, number> = { 1: 30, 2: 45, 3: 60, 4: 90, 5: 120 }
  return byLevel[Math.round(complexityLevel ?? 0)] ?? 60
}

// ─── Fragments ───────────────────────────────────────────────────────────────

/** What the user does in a fragment; each kind has its own learnable estimate. */
export type FragmentKind = 'question' | 'review' | 'uat' | 'approval'

export const FRAGMENT_ESTIMATES: Readonly<Record<FragmentKind, number>> = Object.freeze({ question: 5, review: 15, uat: 20, approval: 5 })

/** A human stage's kind from its node name: UAT/驗收/驗證 → uat; review/審查/審核/檢查 → review; else approval. */
export function humanStageKind(nodeName: string): FragmentKind {
  return (['approval', 'uat', 'review'] as const)[reportText(nodeName, 4).value]
}

export const blockingInteraction = (stage: boolean, visit: boolean, running: boolean, awaiting: boolean, same: boolean) =>
  !!current().blocking(stage, visit, running, awaiting, same)
export const askAgain = (at: number, lastFailure: number, pending: number) => !!current().ask_again(at, lastFailure, pending)

export const fragmentKindKey = (kind: FragmentKind) => `fragment:${kind}`

/** Waiting this long makes a fragment due 「上午前」. */
export const FRAGMENT_MORNING_AFTER_MS = current().triage_limit(3)

/** Blocking questions and anything waiting ≥ 24 h are due 上午前; everything else 今天內. */
export function fragmentDue(input: { blocking: boolean; waitingSince: number }, now: number): FragmentDue {
  return current().morning(input.blocking, now - input.waitingSince) ? 'morning' : 'today'
}

// ─── Classification ──────────────────────────────────────────────────────────

/** The user's own chat messages on a task in the last week that make it 「邊做邊調」. */
export const USER_STEERING_MIN_MESSAGES = current().triage_limit(0)
export const USER_STEERING_WINDOW_MS = current().triage_limit(2)
/** Matching overrides on the same kind of work before they become the rule for it. */
export const KIND_OVERRIDE_MIN = current().triage_limit(1)

export interface WorkFacts {
  itemId: string
  kindKey: string
  title: string
  hasWorkflow: boolean
  /** The bound workflow has finished at least one task whose work agents did. */
  workflowAutomated: boolean
  /** The user's own messages in the task's chats within USER_STEERING_WINDOW_MS. */
  userSteeringMessages: number
  /** The task has chats an agent worked in. */
  hasAgentChat: boolean
}

export interface ClassDecision {
  workClass: WorkClass
  source: ClassSource
  /** Plain reason shown on focus candidates; null for fragments. */
  reason: string | null
}

export type ClassRuleOutcome =
  | { settled: true; decision: ClassDecision }
  /** The rules cannot tell; ask Jev, and use `fallback` when Jev is unavailable. */
  | { settled: false; fallback: ClassDecision }

export const CLASS_REASONS = Object.freeze({
  userFocus: '你指定為專注工作',
  userFragment: '你指定為零碎工作',
  steering: '要你跟 AI 邊做邊調',
  kindFocus: '你把同類工作設為專注工作',
  notAutomated: 'Atelier 還沒自動做過這類工作',
  noWorkflow: '沒有工作流程，要你親自做',
  undecided: '規則判斷不了，先當專注工作',
  jevFocus: 'Jev 判斷要你親自投入'
})

/**
 * The user's override wins; then the rules; unsettled cases go to Jev. Regular
 * workflow-run development work is a fragment: the user only reviews it.
 */
export function classifyWork(facts: WorkFacts, override: WorkClass | null, kindOverrides: { focus: number; fragment: number }): ClassRuleOutcome {
  const settled = (workClass: WorkClass, source: ClassSource, reason: string | null): ClassRuleOutcome => ({ settled: true, decision: { workClass, source, reason: workClass === 'focus' ? reason : null } })
  const decision = current().classify(override === 'focus' ? 1 : override ? 2 : 0, facts.userSteeringMessages,
    kindOverrides.focus, kindOverrides.fragment, facts.hasWorkflow, facts.workflowAutomated, facts.hasAgentChat)
  switch (decision) {
    case 1: return settled('focus', 'user', CLASS_REASONS.userFocus)
    case 2: return settled('fragment', 'user', CLASS_REASONS.userFragment)
    case 3: return settled('focus', 'rule', CLASS_REASONS.steering)
    case 4: return settled('focus', 'rule', CLASS_REASONS.kindFocus)
    case 5: return settled('fragment', 'rule', null)
    case 6: return settled('focus', 'rule', CLASS_REASONS.notAutomated)
    case 7: return settled('focus', 'rule', CLASS_REASONS.noWorkflow)
  }
  return { settled: false, fallback: { workClass: 'focus', source: 'rule', reason: CLASS_REASONS.undecided } }
}

/** Kind of work for estimate learning and kind overrides. */
export const taskKindKey = (projectId: string | null, workflowId: string | null) => `task:${projectId ?? 'none'}:${workflowId ?? 'none'}`
export const FREE_KIND_KEY = 'free'

// ─── Estimate learning ───────────────────────────────────────────────────────

export const LEARNING_MIN_RECORDS = current().triage_limit(4)
export const LEARNING_RECENT_RECORDS = current().triage_limit(5)
export const LEARNING_SHRINK_AT = current().triage_limit(6)

export interface DurationRecord { estimateMinutes: number; actualMinutes: number }

/** With ≥3 records whose median actual/estimate is ≤ 0.85, shrink the estimate (rounded to 5). Records are newest first. */
export function learnedEstimate(estimateMinutes: number, records: readonly DurationRecord[]): { estimateMinutes: number; note: string | null } {
  const n = Math.min(LEARNING_RECENT_RECORDS, records.length)
  const [minutes, faster] = schedule(6, 1 + 2 * n, buffer => {
    buffer[0] = estimateMinutes
    for (let i = 0; i < n; i++) {
      buffer[2 * i + 1] = records[i].estimateMinutes
      buffer[2 * i + 2] = records[i].actualMinutes
    }
  })
  return { estimateMinutes: minutes, note: faster < 0 ? null : `這類工作通常比預估快 ${faster}%` }
}


// Rust returns a count, a predicate, or a day offset from the first date.
export const REPEAT_HORIZON_DAYS = current().horizon()
const packedDate = (date: string) => Number(date.replaceAll('-', ''))
function recurrence(mode: number, rule: RepeatRule, start: string, date: string) {
  const mask = rule.weekdays?.reduce<number>((bits, day) => bits | (1 << day), 0) ?? 0
  return current().recurrence(mode, ['daily', 'weekly', 'monthly'].indexOf(rule.freq), rule.interval, mask,
    rule.monthDay ?? 0, packedDate(start), packedDate(date), rule.ends.kind === 'on' ? packedDate(rule.ends.date) : 0,
    rule.ends.kind === 'after' ? rule.ends.count : 0)
}
export const occurrencesThrough = (rule: RepeatRule, start: string, date: string) => recurrence(0, rule, start, date)
export const occursOn = (rule: RepeatRule, start: string, date: string) => !!recurrence(1, rule, start, date)
export function nextOccurrence(rule: RepeatRule, start: string, from: string): string | null {
  const offset = recurrence(2, rule, start, from)
  return offset < 0 ? null : addDays(start, offset)
}
export function remainingRule(rule: RepeatRule, start: string, date: string): RepeatRule {
  if (rule.ends.kind !== 'after') return rule
  return { ...rule, ends: { kind: 'after', count: Math.max(1, rule.ends.count - recurrence(3, rule, start, date)) } }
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

export type TimeboxReport =
  | { kind: 'extend'; minutes: number }
  | { kind: 'delay'; minutes: number }
  | { kind: 'insert'; minutes: number; title: string | null }
  | { kind: 'cantFinish' }


export const REPORT_MAX_MINUTES = current().max_report()

// A large report gets temporary Wasm memory. Host display and editor offsets
// stay in UTF-16 units, including an unpaired surrogate at the title limit.
function reportText(input: string, method: number) {
  const engine = input.length > 4096 ? new WebAssembly.Instance(compiled).exports as unknown as Engine : current()
  const offset = engine.text_input(input.length)
  const units = new Uint16Array(engine.memory.buffer, offset, input.length)
  for (let i = 0; i < input.length; i++) units[i] = input.charCodeAt(i)
  const value = engine.read_report(method)
  const output = () => {
    const length = engine.text_length(), start = engine.text_input(length)
    return Buffer.from(engine.memory.buffer, start, length * 2).toString('utf16le')
  }
  return { engine, value, output }
}
export const normalizeReport = (text: string) => reportText(text, 1).output()
export const parseDuration = (text: string) => reportText(text, 2).value || null
export function parseTimeboxReport(text: string): TimeboxReport | null {
  const { engine, value, output } = reportText(text, 3)
  if (value === 1) return { kind: 'cantFinish' }
  if (value === 2) return { kind: 'insert', minutes: engine.minutes(), title: output() || null }
  if (value === 3 || value === 4) return { kind: value === 3 ? 'delay' : 'extend', minutes: engine.minutes() }
  return null
}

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

const NUM = '(\\d{1,2}|[一二兩两三四五六七八九十]{1,3})'
const PERIOD = '(?:(上午|早上|中午|下午|晚上|傍晚)\\s*)?'
/** 「5 點」「5點半」「9 點 15 分」「17:00」, with an optional period word before it. */
const CLOCK = `${PERIOD}${NUM}\\s*(?::(\\d{2})|點(?!點|兒)\\s*(?:(半)|(\\d{1,2}|[一二三四五六七八九十]{1,3})\\s*分(?!鐘)|(\\d{1,2})(?!\\s*(?:分鐘|小時|鐘頭|h|m)))?(?:鐘)?)`
/** Duration phrases, for trimming them off a title's edges once parseDuration has read them. */
const DURATION_NUMBER = '(?:\\d+(?:\\.\\d+)?|[零〇一二兩两三四五六七八九十]{1,3})'
const DURATION_PHRASE = new RegExp(`${DURATION_NUMBER}\\s*個?半?\\s*(?:小時|鐘頭)半?|半\\s*個?\\s*(?:小時|鐘頭)|${DURATION_NUMBER}\\s*(?:hours?|hrs?|h|分鐘|分|minutes?|mins?|m)(?![a-z])`, 'gi')
const BEFORE = '\\s*(?:之|以)?前'
const WEEKDAY_CHARS = '一二三四五六日天'

// Keep the host regex grammar, including its negative lookaheads. Rust owns
// span precedence, capture interpretation, duration masking and title bounds.
const composerPatterns = [
  new RegExp(`每\\s*${NUM}?\\s*個?\\s*月\\s*(?:${NUM}\\s*[號日])?`, 'g'),
  new RegExp(`每\\s*${NUM}?\\s*個?\\s*(?:週|周|星期|禮拜)\\s*([${WEEKDAY_CHARS}](?:\\s*[、,和跟及]?\\s*[${WEEKDAY_CHARS}])*)?`, 'g'),
  /(?:每\s*個?\s*)?(?:工作日|平日)/g,
  new RegExp(`每\\s*${NUM}?\\s*個?\\s*[天日]`, 'g'),
  /(?:上午|中午)(?:之|以)?前/g,
  new RegExp(`${CLOCK}${BEFORE}`, 'g'),
  /今天(?:之?內|以?前)?|今日/g,
  /明天|明日/g,
  new RegExp(CLOCK, 'g'),
  DURATION_PHRASE,
  /不急|不趕|有空再|有空的時候|不重要|慢慢來/g,
  /緊急|急件|很急|急|重要|優先/g
].map(pattern => new RegExp(pattern.source, pattern.flags + 'd'))

export function guessNewItem(input: string, options: { date?: string } = {}): ItemGuess {
  const display = input.replace(/\s+/g, ' ').trim()
  const text = normalizeReport(display)
  const rows: number[] = []
  for (const [kind, pattern] of composerPatterns.entries()) {
    for (const match of text.matchAll(pattern)) {
      rows.push(kind)
      for (let i = 0; i <= 6; i++) {
        const span = match.indices![i]
        rows.push(span?.[0] ?? 0, span?.[1] ?? 0)
      }
    }
  }
  const date = options.date
  const [from, to, minutes, priority, due, minute, fixed, freq, interval, monthDay, mask] =
    schedule(10, 3 + text.length + rows.length, data => {
      data[0] = text.length
      data[1] = date ? Number(date.slice(8)) : 0
      data[2] = date ? 1 : 0
      for (let i = 0; i < text.length; i++) data[i + 3] = text.charCodeAt(i)
      data.set(rows, 3 + text.length)
    })
  const read: GuessField[] = []
  const item: NewItem = {
    title: to ? display.slice(from, to) : display.slice(0, ITEM_TITLE_MAX),
    ...NEW_ITEM_DEFAULTS, deadline: { ...NEW_ITEM_DEFAULTS.deadline },
  }
  if (to) read.push('title')
  if (minutes) { item.estimateMinutes = minutes; read.push('estimateMinutes') }
  if (priority) { item.priority = priority === 1 ? 'low' : 'high'; read.push('priority') }
  if (due) {
    item.deadline = due === 1 ? { kind: 'time', minute } : { kind: due === 2 ? 'today' : 'tomorrow' }
    read.push('deadline')
  }
  if (fixed >= 0) { item.fixedStart = fixed; read.push('fixedStart') }
  if (freq) {
    const ends = { kind: 'never' } as const
    const days: Weekday[] = [0,1,2,3,4,5,6]
    item.repeat = freq === 1 ? { freq: 'monthly', interval, monthDay, ends }
      : freq === 2 ? { freq: 'weekly', interval, weekdays: mask < 0 ? [weekdayOf(date!)] : days.filter(d => mask & (1 << d)), ends }
      : { freq: 'daily', interval, ends }
    read.push('repeat')
  }
  return { item, read }
}
