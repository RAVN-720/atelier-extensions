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
import type { DayBlock, DayBlockKind, DayBlockStatus, FragmentItem, MovedItem, TimeboxNow } from './contracts/timebox'
import { MORNING_END, schedule, type TimeboxSettings } from './timebox-rules'
import { formatRange, instantAt, minuteOfDay } from './timebox-time'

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

function intervals(data: Float64Array, offset: number, occupied: readonly Interval[]) {
  for (const row of occupied) {
    data[offset++] = row.start
    data[offset++] = row.end
    data[offset++] = Number(isWorkBlock(row.kind))
    data[offset++] = Number(!!row.rest)
  }
  return offset
}

function query(method: number, occupied: readonly Interval[], header: number[]) {
  return schedule(method, 6 + 4 * occupied.length, data => {
    data.set(header)
    intervals(data, 6, occupied)
  })
}

export function fitsAt(occupied: readonly Interval[], kind: DayBlockKind, start: number, end: number, bufferMinutes: number, lower: number, upper: number): boolean {
  return !!query(3, occupied, [Number(isWorkBlock(kind)), start, end, lower, upper, bufferMinutes])[0]
}

export function earliestStart(occupied: readonly Interval[], kind: DayBlockKind, minutes: number, bufferMinutes: number, lower: number, upper: number): number | null {
  const start = query(4, occupied, [Number(isWorkBlock(kind)), minutes, 0, lower, upper, bufferMinutes])[0]
  return Number.isNaN(start) ? null : start
}

export function freeGaps(occupied: readonly Interval[], bufferMinutes: number, from: number, workEnd: number) {
  const out = query(5, occupied, [0, 0, 0, from, workEnd, bufferMinutes])
  const gaps: Array<{ start: number; end: number }> = []
  for (let i = 0; i + 1 < out.length; i += 2) gaps.push({ start: out[i], end: out[i + 1] })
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
  const { fragments, focus } = input
  // Copy the result before invoking the caller's id generator.
  const out = schedule(0, 9 + 4 * blocks.length + 3 * fragments.length + focus.length, data => {
    data.set([from, upper, buffer, settings.lunchStart ?? NaN, settings.lunchEnd ?? NaN, MORNING_END, settings.splitMinutes, blocks.length, fragments.length])
    let i = intervals(data, 9, blocks)
    for (const item of fragments) {
      data[i++] = item.estimateMinutes
      data[i++] = item.waitingSince
      data[i++] = item.due === 'morning' ? 1 : item.due === 'today' ? 2 : 0
    }
    for (const item of focus) data[i++] = item.estimateMinutes
  }).slice()
  const freeMinutes = out[0], wontFit: MovedItem[] = []
  for (let i = 1; i < out.length;) {
    const op = out[i++]
    if (op === 1) {
      blocks.push(newPlanBlock({ id: newId(), kind: 'break', title: '午餐', start: out[i++], end: out[i++] }))
    } else if (op === 2) {
      const start = out[i++], end = out[i++], oldestWaitingSince = out[i++], count = out[i++]
      const fragmentIds = Array.from(out.subarray(i, i + count), index => fragments[index].id)
      i += count
      blocks.push(newPlanBlock({ id: newId(), kind: 'fragment', title: fragmentBlockTitle(count), start, end, fragmentIds, oldestWaitingSince }))
    } else if (op === 3) {
      const { id, title, estimateMinutes } = fragments[out[i++]]
      wontFit.push({ id, title, estimateMinutes, reason: `今天${noRoom(estimateMinutes)}` })
    } else {
      const item = focus[out[i++]], index = out[i++], count = out[i++]
      if (op === 4) {
        blocks.push(newPlanBlock({ ...item.labels, id: newId(), kind: 'focus', title: item.title, start: out[i++], end: out[i++],
          focusItemId: item.id, part: count > 1 ? { index, count } : null }))
      } else {
        const reason = noRoom(out[i++])
        wontFit.push({ id: item.id, title: count > 1 ? `${item.title} ${index}/${count}` : item.title, estimateMinutes: out[i++], reason })
      }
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

function clockState(blocks: readonly PlanBlock[], now: number, workEnd = NaN, finishedMinute = NaN) {
  return schedule(1, 3 + 7 * blocks.length, data => {
    data.set([now, finishedMinute, workEnd])
    let i = 3
    for (const block of blocks) {
      data[i++] = block.start
      data[i++] = block.end
      data[i++] = block.kind === 'focus' ? 1 : block.kind === 'fragment' ? 2 : 0
      data[i++] = block.finishedAt ?? NaN
      data[i++] = Number(block.closedAt !== null)
      data[i++] = Number(block.startedAt !== null)
      data[i++] = Number(!!block.earlyMinutes)
    }
  })
}

export function activeBlock(blocks: readonly PlanBlock[], now: number): PlanBlock | null {
  return blocks[clockState(blocks, now)[0]] ?? null
}

export function blockStatus(block: PlanBlock, active: PlanBlock | null, now: number): DayBlockStatus {
  if (block.finishedAt !== null) return 'done'
  if (block.id === active?.id) return 'current'
  if (block.closedAt !== null || block.end <= now) return 'past'
  return 'upcoming'
}

/** The contract shape, without the planner's own fields. Labels appear only on blocks that carry them. */
export function toDayBlock(block: PlanBlock, status: DayBlockStatus): DayBlock {
  const view: DayBlock = {
    id: block.id, kind: block.kind, title: block.title, start: block.start, end: block.end, status, part: block.part,
    focusItemId: block.focusItemId, fragmentIds: block.fragmentIds, oldestWaitingSince: block.oldestWaitingSince,
    calendarEventId: block.calendarEventId, fixed: block.fixed, finishedAt: block.finishedAt,
    earlyMinutes: block.earlyMinutes, extendedMinutes: block.extendedMinutes
  }
  if (block.priority) view.priority = block.priority
  if (block.deadline) view.deadline = block.deadline
  if (block.complexity) view.complexity = block.complexity
  if (block.rest) view.rest = true
  if (block.own) view.own = true
  if (block.seriesId) { view.seriesId = block.seriesId; view.repeat = block.repeat ?? null }
  return view
}

/** The instant a block started: when the user started it early, else its planned start. */
export const blockStartedAt = (date: string, block: PlanBlock) => block.startedAt ?? instantAt(date, block.start)

/** The freed gap after a focus block finished early: from its finish until the next open block. */
export function earlyGap(blocks: readonly PlanBlock[], now: number, workEnd: number, candidate = clockState(blocks, now)[2]): { block: PlanBlock; freeUntil: number } | null {
  const block = blocks[candidate]
  if (!block) return null
  const freeUntil = clockState(blocks, now, workEnd, minuteOfDay(block.finishedAt!))[3]
  return Number.isNaN(freeUntil) ? null : { block, freeUntil }
}

export interface NowInput {
  at: number
  date: string
  /** Today's blocks; null when there is no plan. */
  blocks: readonly PlanBlock[] | null
  workEnd: number
  /** Every fragment waiting for the user now. */
  fragments: readonly FragmentItem[]
}

export function computeTimeboxNow(input: NowInput): TimeboxNow {
  const base: TimeboxNow = {
    at: input.at, date: input.date, state: 'none', block: null, next: null, minutesLeft: null, overrunMinutes: null,
    heldFragmentCount: 0, fragments: [], freeUntil: null, staleFragment: null
  }
  if (!input.blocks) return base
  const blocks = input.blocks
  const now = minuteOfDay(input.at)
  const [current, following, finished, , mode, left, over] = clockState(blocks, now)
  const active = blocks[current] ?? null, next = blocks[following]
  const view = (block: PlanBlock) => toDayBlock(block, blockStatus(block, active, now))
  const state = (['free', 'focus', 'headsUp', 'timeUp', 'overrun', 'fragment'] as const)[mode]
  const result: TimeboxNow = { ...base, state, next: next ? view(next) : null }
  if (active?.kind === 'focus') {
    const startedAt = blockStartedAt(input.date, active)
    let heldFragmentCount = 0
    for (const item of input.fragments) if (item.waitingSince >= startedAt) heldFragmentCount++
    return { ...result, block: view(active), minutesLeft: left, overrunMinutes: Number.isNaN(over) ? null : over, heldFragmentCount }
  }
  if (active?.kind === 'fragment') {
    const waiting = new Map(input.fragments.map(item => [item.id, item]))
    const fragments = active.fragmentIds.flatMap(id => waiting.get(id) ?? [])
    return { ...result, state: 'fragment', block: view(active), minutesLeft: left, fragments }
  }
  if (active) return { ...result, block: view(active), minutesLeft: left }
  const gap = earlyGap(blocks, now, input.workEnd, finished)
  if (gap) {
    const staleFragment = input.fragments.reduce<FragmentItem | null>((best, item) => !best || item.waitingSince < best.waitingSince ? item : best, null)
    return { ...result, state: 'earlyDone', block: view(gap.block), freeUntil: gap.freeUntil, staleFragment }
  }
  return result
}
