import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, getLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import type {
  DayBlock, DayPlan, ItemComplexity, ItemDeadline, ItemPriority, MovedItem, NewItem, RepeatRule, ReplanChange, ReplanProposal, Weekday
} from '../../src/shared/contracts/timebox'
import { calendarTime, clock, dayOfMonth, weekday } from './timebox-format'

/** Rules and wording for adding and editing from the overlay day panel (desktop screens 8–11).
 * Times of day are minutes from local midnight, as in the contract. */

/** Everything the composer's icon row sets; the sentence becomes the title. */
export type ItemFields = Omit<NewItem, 'title'>
export type ItemField = keyof ItemFields

/** 60 分、中、今天內、中、自動排、不重複. */
export const DEFAULT_FIELDS: ItemFields = {
  estimateMinutes: 60, priority: 'normal', deadline: { kind: 'today' }, complexity: 'medium', fixedStart: null, repeat: null
}
export const ITEM_FIELDS: readonly ItemField[] = ['estimateMinutes', 'priority', 'deadline', 'complexity', 'fixedStart', 'repeat']

export const DURATION_CHOICES = [15, 30, 45, 60, 90, 120, 180] as const
export const PRIORITY_LABEL: Record<ItemPriority, string> = { get high() { return uiText('高') }, get normal() { return uiText('中') }, get low() { return uiText('低') } }
export const COMPLEXITY_LABEL: Record<ItemComplexity, string> = { get high() { return uiText('高') }, get medium() { return uiText('中') }, get low() { return uiText('低') } }
/** Menu wording under each complexity level. */
export const COMPLEXITY_HINT: Record<ItemComplexity, string | null> = { get high() { return uiText('要整段專心') }, medium: null, get low() { return uiText('隨時能停') } }

/** Click-create: a 60-minute ghost on a 15-minute grid. */
export const CREATE_STEP = 15
export const CREATE_MINUTES = 60
/** Dragged edges: 5-minute steps, at least 10 minutes. */
export const RESIZE_STEP = 5
export const RESIZE_MIN = 10
/** Set times in the composer move in 5-minute steps. */
export const TIME_STEP = 5

export const snapDown = (minute: number, step: number) => Math.floor(minute / step) * step
export const snapUp = (minute: number, step: number) => Math.ceil(minute / step) * step
export const snapNearest = (minute: number, step: number) => Math.round(minute / step) * step
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** 3:10 — the calendar's time without 上午/下午, for short marks (原 3:10, 📌 5:30). */
export function shortTime(minute: number): string {
  return calendarTime(minute).replace(/^(上午|中午|下午)/, '')
}

export const minutesLabel = (minutes: number) => msg`${minutes} 分`

/** 17:00, 今天, 明天, 沒有. On another day (`onToday` false) the day is 當天 and the next one 隔天. */
export function deadlineLabel(deadline: ItemDeadline, onToday = true): string {
  switch (deadline.kind) {
    case 'time': return clock(deadline.minute)
    case 'today': return onToday ? uiText('今天') : uiText('當天')
    case 'tomorrow': return onToday ? uiText('明天') : uiText('隔天')
    default: return uiText('沒有')
  }
}

/** For screen readers and titles: 截止 今天 17:00 (another day: 當天 17:00). */
export function deadlineSentence(deadline: ItemDeadline, onToday = true): string {
  const day = onToday ? uiText('今天') : uiText('當天')
  return deadline.kind === 'time' ? `${day} ${clock(deadline.minute)}` : deadline.kind === 'today' ? msg`${day}內` : deadlineLabel(deadline, onToday)
}

// ─── Repeat ──────────────────────────────────────────────────────────────────

const DAY_CHARS = ['日', '一', '二', '三', '四', '五', '六'] as const
export const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6]
export const weekdayChar = (day: Weekday) => getLocale() === 'en' ? ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][day] : DAY_CHARS[day]
export function dateWeekday(date: string): Weekday {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay() as Weekday
}
const sortedDays = (days: readonly Weekday[] | undefined) => [...new Set(days ?? [])].sort((a, b) => a - b)

/** The short value on the repeat button: 每天, 每個工作日, 每週一, 每週一三五, 每 2 週二, 每月 9 日. */
export function repeatLabel(rule: RepeatRule | null): string {
  if (!rule) return uiText('不重複')
  const interval = Math.max(1, rule.interval)
  if (rule.freq === 'daily') return interval > 1 ? msg`每 ${interval} 天` : uiText('每天')
  if (rule.freq === 'weekly') {
    const days = sortedDays(rule.weekdays)
    if (interval === 1 && days.length === 7) return uiText('每天')
    if (interval === 1 && days.join() === '1,2,3,4,5') return uiText('每個工作日')
    const every = interval > 1 ? msg`每 ${interval} 週` : uiText('每週')
    return getLocale() === 'en' ? [every, days.map(weekdayChar).join(', ')].filter(Boolean).join(' · ') : every + days.map(weekdayChar).join('')
  }
  return msg`${interval > 1 ? msg`每 ${interval} 個月` : uiText('每月')} ${rule.monthDay ?? 1} 日`
}

/** How a series ends, for the block card: 到 12/31, 共 10 次; never → ''. */
export function repeatEnds(rule: RepeatRule): string {
  if (rule.ends.kind === 'on') {
    const [, month, day] = rule.ends.date.split('-').map(Number)
    return msg`到 ${month}/${day}`
  }
  return rule.ends.kind === 'after' ? msg`共 ${rule.ends.count} 次` : ''
}

export function repeatSentence(rule: RepeatRule): string {
  const ends = repeatEnds(rule)
  return ends ? `${repeatLabel(rule)} · ${ends}` : repeatLabel(rule)
}

export type RepeatPresetKey = 'none' | 'daily' | 'workdays' | 'weekly' | 'monthly'
export interface RepeatPreset { key: RepeatPresetKey; label: string; rule: RepeatRule | null }

/** Google Calendar's menu for a date: 不重複、每天、每個工作日、每週{that weekday}、每月{that date} 日. */
export function repeatPresets(date: string): RepeatPreset[] {
  const never = { kind: 'never' } as const
  return [
    { key: 'none', label: uiText('不重複'), rule: null },
    { key: 'daily', label: uiText('每天'), rule: { freq: 'daily', interval: 1, ends: never } },
    { key: 'workdays', label: uiText('每個工作日（週一到週五）'), rule: { freq: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5], ends: never } },
    { key: 'weekly', label: msg`每${weekday(date)}`, rule: { freq: 'weekly', interval: 1, weekdays: [dateWeekday(date)], ends: never } },
    { key: 'monthly', label: msg`每月 ${dayOfMonth(date)} 日`, rule: { freq: 'monthly', interval: 1, monthDay: dayOfMonth(date), ends: never } }
  ]
}

function normalRule(rule: RepeatRule | null): string {
  if (!rule) return 'none'
  return JSON.stringify({
    freq: rule.freq, interval: Math.max(1, rule.interval),
    weekdays: rule.freq === 'weekly' ? sortedDays(rule.weekdays) : null,
    monthDay: rule.freq === 'monthly' ? rule.monthDay ?? null : null,
    ends: rule.ends
  })
}
export const sameRule = (a: RepeatRule | null, b: RepeatRule | null) => normalRule(a) === normalRule(b)

/** Which menu entry is checked; anything else is 自訂. */
export function repeatPresetKey(rule: RepeatRule | null, date: string): RepeatPresetKey | 'custom' {
  return repeatPresets(date).find(preset => sameRule(preset.rule, rule))?.key ?? 'custom'
}

/** 自訂 starts from the current rule, else weekly on the plan's weekday. */
export function customRepeatDraft(rule: RepeatRule | null, date: string): RepeatRule {
  if (rule) return { ...rule, weekdays: rule.weekdays ? [...rule.weekdays] : [dateWeekday(date)], monthDay: rule.monthDay ?? dayOfMonth(date) }
  return { freq: 'weekly', interval: 1, weekdays: [dateWeekday(date)], monthDay: dayOfMonth(date), ends: { kind: 'never' } }
}

/** The custom form's result as a contract rule; null with a reason when it cannot be saved. */
export function finishCustomRepeat(draft: RepeatRule, date: string): { rule: RepeatRule } | { error: string } {
  if (!Number.isInteger(draft.interval) || draft.interval < 1) return { error: uiText('「每」要是 1 以上的整數') }
  const ends = draft.ends
  if (ends.kind === 'after' && (!Number.isInteger(ends.count) || ends.count < 1)) return { error: uiText('重複次數要是 1 以上的整數') }
  if (ends.kind === 'on' && !(ends.date >= date)) return { error: uiText('結束日期要在開始那天或之後') }
  const base = { freq: draft.freq, interval: draft.interval, ends }
  if (draft.freq === 'weekly') {
    const days = sortedDays(draft.weekdays)
    return days.length ? { rule: { ...base, weekdays: days } } : { error: uiText('至少選一天') }
  }
  if (draft.freq === 'monthly') return { rule: { ...base, monthDay: draft.monthDay ?? dayOfMonth(date) } }
  return { rule: base }
}

/** Default end date for 自訂: the last day of the next month (11/9 → 12/31). */
export function defaultRepeatEnd(date: string): string {
  const [year, month] = date.split('-').map(Number)
  const last = new Date(Date.UTC(year, month + 1, 0))
  return last.toISOString().slice(0, 10)
}

// ─── Calendar edits ──────────────────────────────────────────────────────────

/** The user's own items resize on any day, past included (a finished one never); focus, fragment and break blocks while upcoming or current; meetings never. */
export function canResize(block: DayBlock): boolean {
  if (block.kind === 'meeting' || block.kind === 'free') return false
  if (block.own === true) return block.status !== 'done'
  if (block.status !== 'upcoming' && block.status !== 'current') return false
  return block.kind === 'focus' || block.kind === 'fragment' || block.kind === 'break'
}

/** The current block resizes from its bottom edge only (same as 還要多久). */
export const canMoveStart = (block: DayBlock) => block.status !== 'current'

export type Edge = 'start' | 'end'
export interface Range { start: number; end: number }

/** An edge dragged by `delta` minutes: 5-minute steps, at least 10 minutes, inside `bounds`. */
export function resizeRange(origin: Range, edge: Edge, delta: number, bounds: Range): Range {
  if (edge === 'end') {
    const end = clamp(snapNearest(origin.end + delta, RESIZE_STEP), origin.start + RESIZE_MIN, Math.max(origin.start + RESIZE_MIN, bounds.end))
    return { start: origin.start, end }
  }
  const start = clamp(snapNearest(origin.start + delta, RESIZE_STEP), Math.min(bounds.start, origin.end - RESIZE_MIN), origin.end - RESIZE_MIN)
  return { start, end: origin.end }
}

/** Click-create: the 15-minute slot under the pointer, past time included; null outside the day. */
export function createSlot(minute: number, dayEnd = 24 * 60): number | null {
  const start = snapDown(minute, CREATE_STEP)
  return start < 0 || start >= dayEnd ? null : start
}

/** Press-and-drag on empty space: the ghost's length, 15-minute steps, at least 15. */
export function dragLength(start: number, minute: number): number {
  return Math.max(CREATE_STEP, snapUp(minute - start, CREATE_STEP))
}

/** Blocks a range would cover, other than the block itself and free time. */
export function overlapping(plan: Pick<DayPlan, 'blocks'>, range: Range, except?: string): DayBlock[] {
  return plan.blocks.filter(block => block.id !== except && block.kind !== 'free' && block.start < range.end && range.start < block.end)
}

/** The plan with one block drawn at a new range (a drag in progress); nothing else moves. */
export function withRange(plan: DayPlan, blockId: string, range: Range): DayPlan {
  return { ...plan, blocks: plan.blocks.map(block => block.id === blockId ? { ...block, ...range } : block) }
}

// ─── Placement preview (screen 9) ────────────────────────────────────────────

export type PreviewMarkKind = 'added' | 'rest' | 'moved' | 'changed'
export interface PreviewMark { kind: PreviewMarkKind; note: string | null; from: number | null }

const isAdded = (change: ReplanChange) => change.added ?? change.before.start === change.before.end

/** Marks drawn on the preview: new (⊕ + reason), inserted rest, moved (↶ 原 3:10), resized. */
export function previewMarks(proposal: ReplanProposal): Map<string, PreviewMark> {
  const marks = new Map<string, PreviewMark>()
  const blocks = new Map((proposal.preview?.blocks ?? []).map(block => [block.id, block]))
  for (const change of proposal.changes) {
    if (!change.after) continue
    if (isAdded(change)) {
      const rest = blocks.get(change.blockId)?.rest ?? change.kind === 'break'
      marks.set(change.blockId, { kind: rest ? 'rest' : 'added', note: change.note, from: null })
    } else if (change.after.start !== change.before.start) marks.set(change.blockId, { kind: 'moved', note: change.note, from: change.before.start })
    else if (change.after.end !== change.before.end) marks.set(change.blockId, { kind: 'changed', note: change.note, from: null })
  }
  return marks
}

export interface PreviewOut {
  /** What this proposal moves to tomorrow, with the reason. */
  moved: Array<{ key: string; title: string; minutes: number; reason: string }>
  /** Leaves today without moving to tomorrow: a meeting the calendar cancelled, a lunch with no room left. */
  removed: Array<{ key: string; title: string; note: string | null }>
}

/**
 * 「移到明天」 comes from `preview.movedToTomorrow`, less what today's plan had already moved. A change with
 * `after: null` is not always a move: a cancelled meeting or a lunch with no room leaves today, shown as removed.
 * Without a preview (an older host) every `after: null` change counts as moved.
 */
export function previewOut(proposal: ReplanProposal, plan: Pick<DayPlan, 'movedToTomorrow'> | null | undefined): PreviewOut {
  const gone = proposal.changes.filter(change => !change.after)
  if (!proposal.preview) {
    return { moved: gone.map(change => ({ key: change.blockId, title: change.title, minutes: change.before.end - change.before.start, reason: change.note ?? '' })), removed: [] }
  }
  // The host merges a later part of an item already moved today into the same entry, so compare minutes per id.
  const before = minutesById(plan?.movedToTomorrow ?? [])
  const moved = [...minutesById(proposal.preview.movedToTomorrow).values()].flatMap(({ item, minutes }) => {
    const added = minutes - (before.get(item.id)?.minutes ?? 0)
    return added > 0 ? [{ ...item, estimateMinutes: added }] : []
  })
  const listed = new Set(moved.flatMap(item => [item.id, item.title]))
  const removed = gone.filter(change => (change.kind === 'meeting' || change.kind === 'break') && !listed.has(change.blockId) && !listed.has(change.title))
  return {
    moved: moved.map(item => ({ key: item.id, title: item.title, minutes: item.estimateMinutes, reason: item.reason })),
    removed: removed.map(change => ({ key: change.blockId, title: change.title, note: change.note }))
  }
}

function minutesById(items: readonly MovedItem[]): Map<string, { item: MovedItem; minutes: number }> {
  const byId = new Map<string, { item: MovedItem; minutes: number }>()
  for (const item of items) {
    const entry = byId.get(item.id)
    if (entry) { entry.minutes += item.estimateMinutes; entry.item = item } else byId.set(item.id, { item, minutes: item.estimateMinutes })
  }
  return byId
}

/** ⊕ n, ↶ n, → 明天 n */
export function previewCounts(proposal: ReplanProposal, plan?: Pick<DayPlan, 'movedToTomorrow'> | null): { added: number; moved: number; tomorrow: number } {
  let added = 0, moved = 0
  for (const change of proposal.changes) {
    if (!change.after) continue
    if (isAdded(change)) added++
    else if (change.after.start !== change.before.start) moved++
  }
  return { added, moved, tomorrow: previewOut(proposal, plan).moved.length }
}

/** Waiting fragments this proposal puts into a fragment block (「+1」). */
export function arrivedIn(block: DayBlock, proposal: ReplanProposal): number {
  const arrived = new Set(proposal.arrivedFragmentIds ?? [])
  return block.fragmentIds.filter(id => arrived.has(id)).length
}


/** The day as it would be after 套用. The host sends it; an older host gets it rebuilt from the changes. */
export function previewPlan(plan: DayPlan, proposal: ReplanProposal): DayPlan {
  if (proposal.preview) return proposal.preview
  const changes = new Map(proposal.changes.map(change => [change.blockId, change]))
  const blocks: DayBlock[] = []
  for (const block of plan.blocks) {
    const change = changes.get(block.id)
    if (block.kind === 'free') continue
    if (!change) blocks.push(block)
    else if (change.after) blocks.push({ ...block, ...change.after })
  }
  for (const change of proposal.changes) {
    if (!change.after || plan.blocks.some(block => block.id === change.blockId)) continue
    blocks.push({ id: change.blockId, kind: change.kind, title: change.title, ...change.after, status: 'upcoming', part: null, focusItemId: null, fragmentIds: [],
      oldestWaitingSince: null, calendarEventId: null, fixed: false, finishedAt: null, earlyMinutes: null, extendedMinutes: null, rest: change.kind === 'break' || undefined })
  }
  return { ...plan, blocks: blocks.sort((a, b) => a.start - b.start || a.end - b.end) }
}

// ─── Errors ──────────────────────────────────────────────────────────────────

export const STALE_PROPOSAL = 'timebox_stale_proposal'
/** A series occurrence was edited without 只有這次 / 這次和之後 / 全部. */
export const SCOPE_REQUIRED = 'timebox_scope_required'

/** The host refused 套用 because the day changed under the proposal. Matched on the host's code, never its wording. */
export function isStaleProposal(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === STALE_PROPOSAL)
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error ?? '')
