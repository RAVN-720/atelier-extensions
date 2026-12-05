/**
 * Replanning the rest of today after the user reports a change. Pure: builds the
 * after-plan and the before/after comparison; nothing is applied here.
 * - Only blocks that have not ended (and the one the user is in) can change.
 * - Meetings, done blocks and blocks already under way never move.
 * - Focus blocks and breaks keep their place when they still fit, otherwise
 *   move later; fragment blocks yield first and take the earliest gap left.
 * - What no longer fits today moves to tomorrow.
 */
import type { DayBlockKind, MovedItem, ReplanChange, ReplanProposal } from './contracts/timebox'
import { earliestStart, fitsAt, gapNote, isWorkBlock, newPlanBlock, type Interval, type PlanBlock } from './timebox-placement'
import { round5, type TimeboxSettings } from './timebox-rules'
import { activeBlock } from './timebox-now'
import { formatMinute, formatRange } from './timebox-time'

export type ReplanEvent =
  /** 「還要 40 分」/ 完成或還要多久: the block (default: the one the user is in) ends N minutes later. */
  | { kind: 'extend'; minutes: number; blockId?: string | null }
  /** 「晚 20 分」: the block the user is in runs N minutes long; between blocks, the next one starts N later. */
  | { kind: 'delay'; minutes: number }
  /** 「插一件事 1 小時」: a new focus item after the current block. */
  | { kind: 'insert'; minutes: number; title: string }
  /** 「這件今天做不完」: stop the block now; what is left of it goes to tomorrow. */
  | { kind: 'cantFinish'; blockId?: string | null }

export class ReplanError extends Error {}

export interface ReplanInput {
  blocks: readonly PlanBlock[]
  /** Minute of day. */
  now: number
  /** Instant, stamped on a block that 「今天做不完」 closes. */
  nowAt: number
  event: ReplanEvent
  settings: TimeboxSettings
  newId: () => string
}

export interface ReplanOutcome {
  blocks: PlanBlock[]
  movedToTomorrow: MovedItem[]
  changes: ReplanChange[]
  unchanged: ReplanProposal['unchanged']
  summary: string
}

export const displayTitle = (block: Pick<PlanBlock, 'title' | 'part'>) => block.part ? `${block.title} ${block.part.index}/${block.part.count}` : block.title

const partOfDay = (minute: number) => minute < 12 * 60 ? '上午' : minute < 13 * 60 + 30 ? '中午' : minute < 17 * 60 ? '下午' : '傍晚'

export function buildReplan(input: ReplanInput): ReplanOutcome {
  const { now, settings, event } = input
  const buffer = settings.bufferMinutes
  const workEnd = Math.max(settings.workEnd, now)
  const original = new Map(input.blocks.map(block => [block.id, block]))
  const working = input.blocks.map(block => ({ ...block }))
  const active = activeBlock(working, now)
  const activeWork = active && isWorkBlock(active.kind) ? active : null
  const notes = new Map<string, string>()
  const removed = new Set<string>()
  const tomorrow = new Map<string, MovedItem>()
  const toTomorrow = (id: string, title: string, minutes: number, reason: string) => {
    const existing = tomorrow.get(id)
    if (existing) existing.estimateMinutes += minutes
    else tomorrow.set(id, { id, title, estimateMinutes: minutes, reason })
  }
  const settled = (block: PlanBlock) => block.finishedAt !== null || block.closedAt !== null
  // Under way: started by the clock before now. While the user is still in an overrun block, later blocks have not begun.
  const underWay = (block: PlanBlock) => block.start < now && block.id !== activeWork?.id && (!activeWork || block.start < activeWork.start)
  // Routine blocks are fixed like meetings (docs/routines.md).
  const frozen = (block: PlanBlock) => settled(block) || block.kind === 'meeting' || block.kind === 'routine' || underWay(block)
  const workBlock = (id: string | null | undefined): PlanBlock => {
    const block = id ? working.find(candidate => candidate.id === id) : activeWork
    if (!block || !isWorkBlock(block.kind) || settled(block)) throw new ReplanError(id ? '這個時間盒已經結束或不存在。' : '現在沒有進行中的時間盒。')
    return block
  }
  let anchor: PlanBlock | null = null
  let added: { block: PlanBlock; placed: boolean } | null = null
  let lead: string | null = null

  if (event.kind === 'extend' || (event.kind === 'delay' && activeWork)) {
    const target = workBlock(event.kind === 'extend' ? event.blockId : null)
    const before = target.end
    target.end = Math.max(target.end, target.start < now ? now : target.end) + event.minutes
    target.extendedMinutes = (target.extendedMinutes ?? 0) + (target.end - before)
    notes.set(target.id, event.kind === 'extend' ? `延長 ${target.end - before} 分` : `晚 ${event.minutes} 分`)
    anchor = target
  } else if (event.kind === 'delay') {
    const next = working.filter(block => isWorkBlock(block.kind) && !frozen(block)).sort((a, b) => a.start - b.start)[0]
    if (!next) throw new ReplanError('後面沒有可以延後的時間盒。')
    next.start += event.minutes; next.end += event.minutes
    notes.set(next.id, `晚 ${event.minutes} 分開始`)
    anchor = next
  } else if (event.kind === 'cantFinish') {
    const target = workBlock(event.blockId)
    const laterParts = target.focusItemId && target.part
      ? working.filter(block => block.focusItemId === target.focusItemId && block.part && block.part.index > target.part!.index && !settled(block))
      : []
    const left = target.end - Math.max(now, target.start)
    if (target.start >= now) {
      removed.add(target.id); notes.set(target.id, '今天做不完，移到明天')
    } else {
      target.end = now; target.closedAt = input.nowAt
      notes.set(target.id, '今天做不完，剩下的移到明天')
      anchor = target
    }
    for (const part of laterParts) { removed.add(part.id); notes.set(part.id, '移到明天') }
    if (target.kind === 'focus') {
      toTomorrow(target.focusItemId ?? target.id, target.title, round5(left + laterParts.reduce((sum, part) => sum + part.end - part.start, 0)), '今天做不完')
    }
    lead = `${displayTitle(target)}${target.start < now ? `今天先停在 ${formatMinute(now)}` : '今天不做'}，剩下的移到明天。`
  } else {
    const lower = Math.max(now, activeWork ? activeWork.end : now)
    // The insert takes the first free slot after the current block; it does not take lunch.
    const fixed: Interval[] = working.filter(block => frozen(block) || block.id === activeWork?.id || block.kind === 'break')
    const start = earliestStart(fixed, 'focus', event.minutes, buffer, lower, workEnd)
    const id = input.newId()
    const block = newPlanBlock({ id, kind: 'focus', title: event.title, start: start ?? lower, end: (start ?? lower) + event.minutes, focusItemId: `free:${id}` })
    if (start === null) {
      toTomorrow(block.focusItemId!, event.title, event.minutes, `今天沒有連續 ${event.minutes} 分的空檔`)
      added = { block, placed: false }
      lead = `「${event.title}」今天排不下，移到明天。`
    } else {
      working.push(block); anchor = block
      added = { block, placed: true }
      notes.set(id, `插入 ${event.minutes} 分`)
      lead = `插入「${event.title}」${formatRange(block.start, block.end)}。`
    }
  }

  // Re-flow what can still move around the fixed blocks and the anchor.
  // The block the user is in stays put unless it is the anchor itself.
  const held = (block: PlanBlock) => frozen(block) || block === anchor || block.id === activeWork?.id
  const occupied: PlanBlock[] = working.filter(block => !removed.has(block.id) && held(block))
  const movable = working.filter(block => !removed.has(block.id) && !held(block)).sort((a, b) => a.start - b.start)
  const partEnds = new Map<string, number>()
  if (anchor?.focusItemId) partEnds.set(anchor.focusItemId, anchor.end)
  const place = (block: PlanBlock, lowerBound: number) => {
    const minutes = block.end - block.start
    const lower = Math.max(now, lowerBound)
    if (fitsAt(occupied, block.kind, block.start, block.end, buffer, lower, workEnd)) return true
    const start = earliestStart(occupied, block.kind, minutes, buffer, Math.max(lower, block.kind === 'fragment' ? now : block.start), workEnd)
    if (start === null) return false
    block.start = start; block.end = start + minutes
    return true
  }
  for (const block of movable.filter(candidate => candidate.kind !== 'fragment')) {
    const before = original.get(block.id)!
    const prevPartEnd = block.focusItemId ? partEnds.get(block.focusItemId) ?? now : now
    if (!place(block, prevPartEnd)) {
      removed.add(block.id)
      notes.set(block.id, block.kind === 'focus' ? '今天排不下，移到明天' : '今天排不下')
      if (block.kind === 'focus') toTomorrow(block.focusItemId ?? block.id, block.title, block.end - block.start, `今天沒有連續 ${block.end - block.start} 分的空檔`)
      continue
    }
    if (block.start !== before.start) notes.set(block.id, `往後移 ${block.start - before.start} 分`)
    if (block.focusItemId) partEnds.set(block.focusItemId, block.end)
    occupied.push(block)
  }
  for (const block of movable.filter(candidate => candidate.kind === 'fragment')) {
    const before = original.get(block.id)!
    const minutes = block.end - block.start
    const note = gapNote(occupied, before.start, minutes, workEnd)
    if (!place(block, now)) {
      removed.add(block.id)
      notes.set(block.id, note ? `${note}，今天也沒有別的空檔，移到明天` : '今天排不下，移到明天')
      toTomorrow(block.id, block.title, minutes, '今天排不下')
      continue
    }
    if (block.start !== before.start) notes.set(block.id, note ?? (block.start > before.start ? `往後移 ${block.start - before.start} 分` : `提前 ${before.start - block.start} 分`))
    occupied.push(block)
  }

  // Compare the rest of today, before and after.
  const changes: ReplanChange[] = []
  const unchanged: ReplanProposal['unchanged'] = []
  const restOfToday = input.blocks
    .filter(block => block.id === activeWork?.id || (!settled(block) && block.end > now))
    .sort((a, b) => a.start - b.start)
  for (const before of restOfToday) {
    const after = working.find(block => block.id === before.id)!
    const gone = removed.has(before.id)
    if (!gone && after.start === before.start && after.end === before.end) {
      unchanged.push({ blockId: before.id, title: displayTitle(before), kind: before.kind, start: before.start, end: before.end })
      continue
    }
    changes.push({ blockId: before.id, title: displayTitle(before), kind: before.kind, before: { start: before.start, end: before.end }, after: gone ? null : { start: after.start, end: after.end }, note: notes.get(before.id) ?? null })
  }
  if (added) {
    const { block, placed } = added
    changes.push({ blockId: block.id, title: block.title, kind: 'focus', before: { start: block.start, end: block.start }, after: placed ? { start: block.start, end: block.end } : null, note: placed ? notes.get(block.id) ?? null : '今天排不下，移到明天', added: true })
  }
  changes.sort((a, b) => (a.after?.start ?? a.before.start) - (b.after?.start ?? b.before.start))

  return {
    blocks: working.filter(block => !removed.has(block.id)).sort((a, b) => a.start - b.start || a.end - b.end),
    movedToTomorrow: [...tomorrow.values()],
    changes,
    unchanged,
    summary: summarize(changes, anchor?.id ?? null, lead, [...tomorrow.values()])
  }
}

function summarize(changes: ReplanChange[], anchorId: string | null, lead: string | null, tomorrow: MovedItem[]): string {
  const sentences: string[] = lead ? [lead] : []
  const moved = (kind: DayBlockKind) => changes.filter(change => change.kind === kind && change.blockId !== anchorId && !change.added)
  const focus = moved('focus')
  sentences.push(focus.length ? `會議不動；${focus.length} 段專注工作${focus.every(change => change.after) ? '往後移' : '調整'}。` : '專注工作和會議不動。')
  const fragment = moved('fragment').find(change => change.after)
  if (fragment?.after) sentences.push(`零碎工作挪到${partOfDay(fragment.after.start)}的空檔，仍在今天內。`)
  const lunch = moved('break').find(change => change.after)
  if (lunch?.after) sentences.push(`${lunch.title}改到 ${formatRange(lunch.after.start, lunch.after.end)}。`)
  const later = tomorrow.filter(item => !lead?.includes(item.title))
  if (later.length) sentences.push(`${later.map(item => item.title).join('、')} 移到明天。`)
  return sentences.join('')
}
