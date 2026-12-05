/**
 * Timebox placement: puts today's fragments and focus work into the user's free time.
 * Pure. Rules (docs/timeboxing.md):
 * - Meetings never move. Lunch is a movable break.
 * - Every focus or fragment block starts at least `bufferMinutes` after the block
 *   before it; meetings and breaks may start right after one.
 * - Fragments go first, grouped into blocks: 上午前 ones before 12:00, 今天內 ones
 *   from the end of lunch. Focus work fills the rest in the user's order, each
 *   piece longer than `splitMinutes` split into parts (120 → 60 + 60).
 * - What does not fit is returned with a plain reason.
 */
import type { DayBlock, DayBlockKind, FragmentItem, MovedItem } from './contracts/timebox'
import { MORNING_END, splitFocusMinutes, type TimeboxSettings } from './timebox-rules'
import { formatRange } from './timebox-time'

/** A stored block: the contract's DayBlock plus what the planner itself needs. */
export interface PlanBlock extends DayBlock {
  /** Length when placed, before any replan extension: the estimate actuals are measured against. */
  plannedMinutes: number
  /** Ended by 「這件今天做不完」: past but not done, and never overrun. */
  closedAt: number | null
  /** A fragment block the user pulled into freed time. */
  pulled: boolean
  /** When the user started it early (提前開始); null = at `start`. */
  startedAt: number | null
}

/** `rest`: a 休息 the add planner inserted; the next block may start right at its end. */
export interface Interval { id: string; kind: DayBlockKind; start: number; end: number; rest?: boolean }

export const isWorkBlock = (kind: DayBlockKind) => kind === 'focus' || kind === 'fragment'

/** Gap needed between a block of kind `before` and the next block of kind `after`. */
export function requiredGap(after: DayBlockKind, bufferMinutes: number): number {
  return isWorkBlock(after) ? bufferMinutes : 0
}

/** Gap needed after `before` for a block of `kind`: none after a 休息, which replaces the buffer. */
export const gapAfter = (before: Pick<Interval, 'rest'>, kind: DayBlockKind, bufferMinutes: number) => before.rest ? 0 : requiredGap(kind, bufferMinutes)

export function fitsAt(occupied: readonly Interval[], kind: DayBlockKind, start: number, end: number, bufferMinutes: number, lower: number, upper: number): boolean {
  if (start < lower || end > upper || end <= start) return false
  return occupied.every(other => {
    if (other.end <= start) return start - other.end >= gapAfter(other, kind, bufferMinutes)
    if (other.start >= end) return other.start - end >= requiredGap(other.kind, bufferMinutes)
    return false
  })
}

/** The earliest start in [lower, upper - minutes] where a block of `kind` fits; null when none. */
export function earliestStart(occupied: readonly Interval[], kind: DayBlockKind, minutes: number, bufferMinutes: number, lower: number, upper: number): number | null {
  const candidates = [lower, ...occupied.map(other => other.end + gapAfter(other, kind, bufferMinutes))]
    .filter(start => start >= lower)
    .sort((a, b) => a - b)
  for (const start of candidates) if (fitsAt(occupied, kind, start, start + minutes, bufferMinutes, lower, upper)) return start
  return null
}

/** Free gaps of [from, workEnd] between occupied intervals, without the buffer a work block needs after a block. */
export function freeGaps(occupied: readonly Interval[], bufferMinutes: number, from: number, workEnd: number): Array<{ start: number; end: number }> {
  const sorted = [...occupied].sort((a, b) => a.start - b.start)
  const gaps: Array<{ start: number; end: number }> = []
  let lastEnd: number | null = null
  const opening = () => Math.max(from, lastEnd === null ? from : lastEnd + bufferMinutes)
  for (const other of sorted) {
    if (other.end > from) {
      const start = opening()
      const end = Math.min(other.start, workEnd)
      if (end > start) gaps.push({ start, end })
    }
    lastEnd = Math.max(lastEnd ?? other.end, other.end)
  }
  if (workEnd > opening()) gaps.push({ start: opening(), end: workEnd })
  return gaps
}

export const freeMinutesOf = (gaps: ReadonlyArray<{ start: number; end: number }>) => gaps.reduce((sum, gap) => sum + gap.end - gap.start, 0)

/** The user's own item or a repeat occurrence: labels copied onto its blocks. */
export type FocusLabels = Pick<PlanBlock, 'priority' | 'deadline' | 'complexity' | 'own' | 'seriesId' | 'repeat'>

export interface PlacementFocus {
  id: string
  taskId: string | null
  title: string
  estimateMinutes: number
  labels?: FocusLabels | null
}

export interface PlacementInput {
  settings: TimeboxSettings
  /** Earliest start for new blocks: work start, or now when planning mid-day. */
  from: number
  meetings: ReadonlyArray<{ id: string; title: string; start: number; end: number }>
  /** Blocks that stay where they are (done or closed earlier today). */
  keep?: readonly PlanBlock[]
  fragments: readonly FragmentItem[]
  focus: readonly PlacementFocus[]
  newId: () => string
}

export interface PlacementResult {
  /** The whole day, ordered by start: kept, meetings, lunch, fragments, focus. */
  blocks: PlanBlock[]
  wontFit: MovedItem[]
  /** Free minutes after meetings, lunch, kept blocks and buffers, before placing anything. */
  freeMinutes: number
}

export function newPlanBlock(fields: Pick<DayBlock, 'id' | 'kind' | 'title' | 'start' | 'end'> & Partial<PlanBlock>): PlanBlock {
  return {
    status: 'upcoming', part: null, focusItemId: null, fragmentIds: [], oldestWaitingSince: null, calendarEventId: null,
    fixed: false, finishedAt: null, earlyMinutes: null, extendedMinutes: null,
    plannedMinutes: fields.end - fields.start, closedAt: null, pulled: false, startedAt: null,
    ...fields
  }
}

export const fragmentBlockTitle = (count: number) => `零碎工作（${count}）`

const noRoom = (minutes: number) => `沒有連續 ${minutes} 分的空檔`

export function placeDay(input: PlacementInput): PlacementResult {
  const { settings, newId } = input
  const buffer = settings.bufferMinutes
  const from = Math.max(input.from, settings.workStart)
  const upper = settings.workEnd
  const blocks: PlanBlock[] = [...(input.keep ?? [])]
  const meetings = input.meetings.filter(event => event.end > settings.workStart && event.start < settings.workEnd)
  for (const event of meetings) {
    blocks.push(newPlanBlock({ id: newId(), kind: 'meeting', title: event.title, start: event.start, end: event.end, fixed: true, calendarEventId: event.id }))
  }
  // Lunch stays at its time unless a meeting covers it; then it starts right after.
  if (settings.lunchStart !== null && settings.lunchEnd !== null) {
    const minutes = settings.lunchEnd - settings.lunchStart
    const start = earliestStart(blocks, 'break', minutes, buffer, settings.lunchStart, upper)
    if (start !== null) blocks.push(newPlanBlock({ id: newId(), kind: 'break', title: '午餐', start, end: start + minutes }))
  }
  const freeMinutes = freeMinutesOf(freeGaps(blocks, buffer, from, upper))
  const wontFit: MovedItem[] = []

  /** Packs fragments, oldest first, into blocks between lower and deadline; returns those left over. */
  const packFragments = (items: FragmentItem[], lower: number, deadline: number): FragmentItem[] => {
    let rest = [...items]
    while (rest.length) {
      const start = earliestStart(blocks, 'fragment', rest[0].estimateMinutes, buffer, lower, deadline)
      if (start === null) return rest
      const taken: FragmentItem[] = []
      let end = start
      for (const item of rest) {
        if (!fitsAt(blocks, 'fragment', start, end + item.estimateMinutes, buffer, lower, deadline)) break
        taken.push(item); end += item.estimateMinutes
      }
      blocks.push(newPlanBlock({
        id: newId(), kind: 'fragment', title: fragmentBlockTitle(taken.length), start, end,
        fragmentIds: taken.map(item => item.id), oldestWaitingSince: Math.min(...taken.map(item => item.waitingSince))
      }))
      rest = rest.slice(taken.length)
    }
    return rest
  }
  const oldestFirst = (a: FragmentItem, b: FragmentItem) => a.waitingSince - b.waitingSince
  const morning = input.fragments.filter(item => item.due === 'morning').sort(oldestFirst)
  const today = input.fragments.filter(item => item.due === 'today').sort(oldestFirst)
  const lateMorning = packFragments(morning, from, Math.min(MORNING_END, upper))
  const afternoon = Math.max(from, settings.lunchEnd ?? from)
  let leftover = packFragments([...lateMorning, ...today].sort(oldestFirst), afternoon, upper)
  if (leftover.length) leftover = packFragments(leftover, from, upper)
  for (const item of leftover) wontFit.push({ id: item.id, title: item.title, estimateMinutes: item.estimateMinutes, reason: `今天${noRoom(item.estimateMinutes)}` })

  for (const item of input.focus) {
    const parts = splitFocusMinutes(item.estimateMinutes, settings.splitMinutes)
    let lower = from
    for (let index = 0; index < parts.length; index++) {
      const minutes = parts[index]
      const start = earliestStart(blocks, 'focus', minutes, buffer, lower, upper)
      if (start === null) {
        const remaining = parts.slice(index).reduce((sum, value) => sum + value, 0)
        wontFit.push({ id: item.id, title: parts.length > 1 ? `${item.title} ${index + 1}/${parts.length}` : item.title, estimateMinutes: remaining, reason: noRoom(minutes) })
        break
      }
      blocks.push(newPlanBlock({
        ...item.labels, id: newId(), kind: 'focus', title: item.title, start, end: start + minutes, focusItemId: item.id,
        part: parts.length > 1 ? { index: index + 1, count: parts.length } : null
      }))
      lower = start + minutes
    }
  }
  return { blocks: blocks.sort((a, b) => a.start - b.start || a.end - b.end), wontFit, freeMinutes }
}

/** The free gap a block's original slot sits in, for notes like 「13:40–14:00 只剩 20 分，放不下」. */
export function gapNote(occupied: readonly Interval[], originalStart: number, minutes: number, workEnd: number): string | null {
  const before = occupied.filter(other => other.start <= originalStart).reduce((end, other) => Math.max(end, other.end), -1)
  if (before < 0) return null
  const after = occupied.filter(other => other.start >= before).reduce((start, other) => Math.min(start, other.start), workEnd)
  const room = after - before
  if (room <= 0) return null
  return room < minutes ? `${formatRange(before, after)} 只剩 ${room} 分，放不下` : `${formatRange(before, after)} 扣掉緩衝放不下`
}
