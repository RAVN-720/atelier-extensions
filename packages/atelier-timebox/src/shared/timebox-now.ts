/**
 * What the overlay badge shows, computed on read from today's blocks and the
 * fragments waiting now. Pure. A focus block past its end stays the user's until they
 * answers 完成 / 還要多久: it never advances on its own.
 */
import type { DayBlock, DayBlockStatus, FragmentItem, TimeboxNow } from './contracts/timebox'
import type { PlanBlock } from './timebox-placement'
import { instantAt, minuteOfDay } from './timebox-time'

/** headsUp when this many minutes or fewer are left in a focus block. */
export const HEADS_UP_MINUTES = 5
/** timeUp lasts this long past the end; after that it reads overrun. */
export const TIME_UP_MINUTES = 2

const open = (block: PlanBlock) => block.finishedAt === null && block.closedAt === null

/**
 * The block the user is in: an unanswered focus block past its end (unless a later
 * block was since started or finished), else the open block covering `now`.
 */
export function activeBlock(blocks: readonly PlanBlock[], now: number): PlanBlock | null {
  const overrun = blocks
    .filter(block => block.kind === 'focus' && open(block) && block.end <= now
      && !blocks.some(other => other !== block && other.start >= block.end && (other.finishedAt !== null || other.startedAt !== null)))
    .sort((a, b) => b.end - a.end)[0]
  if (overrun) return overrun
  return blocks.filter(block => open(block) && block.start <= now && now < block.end).sort((a, b) => a.start - b.start)[0] ?? null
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
  if (block.routineId) { view.routineId = block.routineId; if (block.routineProgress) view.routineProgress = { ...block.routineProgress } }
  return view
}

/** The instant a block started: when the user started it early, else its planned start. */
export const blockStartedAt = (date: string, block: PlanBlock) => block.startedAt ?? instantAt(date, block.start)

/** The freed gap after a focus block finished early: from its finish until the next open block. */
export function earlyGap(blocks: readonly PlanBlock[], now: number, workEnd: number): { block: PlanBlock; freeUntil: number } | null {
  const finished = blocks.filter(block => block.finishedAt !== null).sort((a, b) => b.finishedAt! - a.finishedAt!)[0]
  if (!finished || finished.kind !== 'focus' || !finished.earlyMinutes) return null
  const finishedMinute = minuteOfDay(finished.finishedAt!)
  if (now < finishedMinute) return null
  const next = blocks.filter(block => open(block) && block.start >= finishedMinute).sort((a, b) => a.start - b.start)[0]
  const freeUntil = next ? next.start : workEnd
  return now < freeUntil ? { block: finished, freeUntil } : null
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
  const active = activeBlock(blocks, now)
  const view = (block: PlanBlock) => toDayBlock(block, blockStatus(block, active, now))
  const next = blocks.filter(block => open(block) && block.id !== active?.id && block.start >= now).sort((a, b) => a.start - b.start)[0]
  const result: TimeboxNow = { ...base, state: 'free', next: next ? view(next) : null }
  if (active?.kind === 'focus') {
    const startedAt = blockStartedAt(input.date, active)
    const held = input.fragments.filter(item => item.waitingSince >= startedAt).length
    if (now < active.end) {
      const left = active.end - now
      return { ...result, state: left <= HEADS_UP_MINUTES ? 'headsUp' : 'focus', block: view(active), minutesLeft: left, heldFragmentCount: held }
    }
    const over = now - active.end
    return { ...result, state: over < TIME_UP_MINUTES ? 'timeUp' : 'overrun', block: view(active), minutesLeft: 0, overrunMinutes: over, heldFragmentCount: held }
  }
  if (active?.kind === 'fragment') {
    const waiting = new Map(input.fragments.map(item => [item.id, item]))
    const fragments = active.fragmentIds.flatMap(id => waiting.get(id) ?? [])
    return { ...result, state: 'fragment', block: view(active), minutesLeft: active.end - now, fragments }
  }
  if (active) return { ...result, block: view(active), minutesLeft: active.end - now }
  const gap = earlyGap(blocks, now, input.workEnd)
  if (gap) {
    const staleFragment = [...input.fragments].sort((a, b) => a.waitingSince - b.waitingSince)[0] ?? null
    return { ...result, state: 'earlyDone', block: view(gap.block), freeUntil: gap.freeUntil, staleFragment }
  }
  return result
}
