import viewCatalog from '../../messages.compiled.json'
import { compiledMessages } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import type { DayBlock, DayPlan, MovedItem, PlanningDraft, TimeboxNow, TimeboxNowState } from '../../src/shared/contracts/timebox'
import { minuteOfDay } from './timebox-format'

/** Pure rules the screens share: the live countdown between reads, the planning
 * capacity and where blocks sit on the day axis. */

export const HEADS_UP_MINUTES = 5
/** 時間到 lasts this long past the end, then it reads 超時 (the host's rule). */
export const TIME_UP_MINUTES = 2
const FOCUS_ORDER: TimeboxNowState[] = ['focus', 'headsUp', 'timeUp', 'overrun']

/**
 * `timebox.now` is computed on read; between reads the countdown runs locally.
 * Time only moves forward, so the local state may advance a focus block
 * (focus → headsUp → timeUp → overrun) but never takes a step back from what the
 * host said. Everything else waits for the next read.
 */
export function liveNow(now: TimeboxNow, at: number): TimeboxNow {
  const block = now.block
  if (!block) return { ...now, at }
  const left = block.end - minuteOfDay(at)
  if (block.kind === 'focus' && FOCUS_ORDER.includes(now.state)) {
    const local: TimeboxNowState = left > HEADS_UP_MINUTES ? 'focus' : left > 0 ? 'headsUp' : left > -TIME_UP_MINUTES ? 'timeUp' : 'overrun'
    const state = FOCUS_ORDER[Math.max(FOCUS_ORDER.indexOf(now.state), FOCUS_ORDER.indexOf(local))]
    const counting = state === 'focus' || state === 'headsUp'
    return {
      ...now, at, state,
      minutesLeft: counting ? Math.max(0, Math.ceil(left)) : 0,
      overrunMinutes: state === 'overrun' ? Math.max(now.overrunMinutes ?? 0, Math.floor(-left)) : null
    }
  }
  if (block.kind === 'fragment' && now.state === 'fragment') return { ...now, at, minutesLeft: Math.max(0, Math.ceil(left)) }
  return { ...now, at }
}

/** The next moment a fresh read would answer differently: the current block ending,
 * the next one starting or the freed gap closing. Epoch ms, or null. */
export function nextBoundary(now: TimeboxNow, at: number): number | null {
  const minute = minuteOfDay(at)
  const candidates = [
    now.state === 'fragment' ? now.block?.end : undefined,
    now.state === 'free' ? now.next?.start : undefined,
    now.state === 'earlyDone' ? now.freeUntil ?? undefined : undefined
  ].filter((value): value is number => typeof value === 'number' && value > minute)
  if (!candidates.length) return null
  // Whole seconds keep the value stable between renders.
  return Math.round((at + (Math.min(...candidates) - minute) * 60_000) / 1000) * 1000
}

export interface FocusEdit { selected: boolean; estimateMinutes: number }
export interface AddedFocus { id: string; title: string; estimateMinutes: number }
export interface PlanningEdits { focus: Record<string, FocusEdit>; added: AddedFocus[] }
export const NO_EDITS: PlanningEdits = { focus: {}, added: [] }

export interface PlanningItem { id: string; title: string; reason: string; estimateMinutes: number; selected: boolean; added: boolean; estimateNote: string | null }

export function planningItems(draft: PlanningDraft, edits: PlanningEdits): PlanningItem[] {
  return [
    ...draft.focus.map(item => {
      const edit = edits.focus[item.id]
      return { id: item.id, title: item.title, reason: item.reason, estimateNote: item.estimateNote, added: false,
        selected: edit?.selected ?? item.selected, estimateMinutes: edit?.estimateMinutes ?? item.estimateMinutes }
    }),
    ...edits.added.map(item => ({ ...item, reason: uiText('你今天加的'), estimateNote: null, selected: true, added: true }))
  ]
}

export interface PlanningCapacity {
  fragmentMinutes: number
  /** Selected focus work that fits today. */
  focusMinutes: number
  /** Selected work that would not fit. */
  overflowMinutes: number
  selectedMinutes: number
  wontFit: MovedItem[]
}

/**
 * Fragments are placed first, focus work fills the rest. The host's verdict holds
 * for the selection it suggested; once the user edits, items it ruled out stay out
 * unless the total demand dropped, and the rest are counted against free time.
 * `timebox.commitPlan` makes the real placement.
 */
export function planningCapacity(draft: PlanningDraft, edits: PlanningEdits): PlanningCapacity {
  const items = planningItems(draft, edits)
  const selected = items.filter(item => item.selected)
  const fragmentMinutes = draft.fragments.reduce((sum, item) => sum + item.estimateMinutes, 0)
  const suggested = draft.focus.filter(item => item.selected).reduce((sum, item) => sum + item.estimateMinutes, 0)
  const demand = selected.reduce((sum, item) => sum + item.estimateMinutes, 0)
  const unchanged = !edits.added.length && draft.focus.every(item => {
    const edit = edits.focus[item.id]
    return !edit || (edit.selected === item.selected && edit.estimateMinutes === item.estimateMinutes)
  })
  const ruled = new Map(draft.wontFit.map(item => [item.id, item]))
  let wontFit: MovedItem[]
  if (unchanged) wontFit = draft.wontFit.filter(item => selected.some(entry => entry.id === item.id) || !items.some(entry => entry.id === item.id))
  else {
    wontFit = []
    let room = draft.freeMinutes - fragmentMinutes
    for (const item of selected) {
      const verdict = ruled.get(item.id)
      const original = draft.focus.find(entry => entry.id === item.id)?.estimateMinutes ?? item.estimateMinutes
      if (verdict && demand >= suggested && item.estimateMinutes >= original) { wontFit.push({ ...verdict, estimateMinutes: item.estimateMinutes }); continue }
      if (item.estimateMinutes <= room) { room -= item.estimateMinutes; continue }
      wontFit.push({ id: item.id, title: item.title, estimateMinutes: item.estimateMinutes, reason: uiText('今天剩下的空檔放不下') })
    }
  }
  const out = new Set(wontFit.map(item => item.id))
  const overflowMinutes = selected.filter(item => out.has(item.id)).reduce((sum, item) => sum + item.estimateMinutes, 0)
  return { fragmentMinutes, focusMinutes: demand - overflowMinutes, overflowMinutes, selectedMinutes: fragmentMinutes + demand, wontFit }
}

export interface Axis { start: number; end: number }
export const DAY_MINUTES = 24 * 60
/** How much of the day the axis spans: the working day and its blocks (phone, default), or 0:00–24:00 (overlay day panel). */
export type AxisRange = 'plan' | 'day'
/** Whole hours around the working day and every block. `roundEnd` closes on the next hour (calendar view); `range: 'day'` spans the whole day. */
export function dayAxis(plan: Pick<DayPlan, 'workStart' | 'workEnd' | 'blocks'>, roundEnd = false, range: AxisRange = 'plan'): Axis {
  const last = Math.max(plan.workEnd, ...plan.blocks.map(block => block.end))
  if (range === 'day') return { start: 0, end: Math.max(DAY_MINUTES, Math.ceil(last / 60) * 60) }
  const start = Math.floor(Math.min(plan.workStart, ...plan.blocks.map(block => block.start)) / 60) * 60
  return { start, end: roundEnd ? Math.ceil(last / 60) * 60 : last }
}

export interface PlacedBlock {
  block: DayBlock
  start: number
  end: number
  /** The gap an early finish left; it stays the user's. */
  freed: boolean
}

/** A block finished early ends where it finished, which opens the freed gap up to the next block. */
function shownEnd(block: DayBlock): number {
  if (block.status === 'done' && block.finishedAt && (block.earlyMinutes ?? 0) > 0) return Math.min(block.end, Math.round(minuteOfDay(block.finishedAt)))
  return block.end
}

/** Blocks as drawn on the axis. Past free time is dropped; `minute` is the clock on today's axis, null otherwise. */
export function placeBlocks(plan: DayPlan, minute: number | null): PlacedBlock[] {
  const blocks = [...plan.blocks].sort((a, b) => a.start - b.start)
  const placed: PlacedBlock[] = []
  for (const block of blocks) {
    if (block.kind === 'free') continue
    placed.push({ block, start: block.start, end: shownEnd(block), freed: false })
  }
  const solid = [...placed]
  for (const block of blocks) {
    if (block.kind !== 'free') continue
    const after = solid.filter(entry => entry.end <= block.start + 10 && (entry.block.earlyMinutes ?? 0) > 0 && entry.block.status === 'done').at(-1)
    const freed = Boolean(after && !solid.some(entry => entry.start >= after.end && entry.start < block.start))
    placed.push({ block, start: freed ? after!.end : block.start, end: block.end, freed })
  }
  for (const entry of solid) {
    if (entry.block.status !== 'done' || (entry.block.earlyMinutes ?? 0) <= 0) continue
    if (placed.some(other => other.freed && other.start === entry.end)) continue
    const next = solid.find(other => other.start >= entry.end && other !== entry)
    const end = next ? next.start : plan.workEnd
    if (end - entry.end < 5) continue
    placed.push({
      block: { id: `freed:${entry.block.id}`, kind: 'free', title: uiText('空檔'), start: entry.end, end, status: 'upcoming', part: null, focusItemId: null, fragmentIds: [], oldestWaitingSince: null, calendarEventId: null, fixed: false, finishedAt: null, earlyMinutes: null, extendedMinutes: null },
      start: entry.end, end, freed: true
    })
  }
  return placed
    .filter(entry => entry.block.kind !== 'free' || minute === null || entry.end > minute)
    .sort((a, b) => a.start - b.start || a.end - b.end)
}

/** Side-by-side columns for blocks that overlap (past items may): each entry of a group of overlapping blocks gets
 * its column and the group's column count. Blocks that overlap nothing, and free time, are left out (full width). */
export function overlapColumns(placed: readonly PlacedBlock[]): Map<string, { index: number; count: number }> {
  const solid = placed.filter(entry => entry.block.kind !== 'free' && entry.end > entry.start)
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const columns = new Map<string, { index: number; count: number }>()
  let group: Array<{ id: string; index: number }> = [], ends: number[] = [], groupEnd = -Infinity
  const close = () => {
    if (ends.length > 1) for (const entry of group) columns.set(entry.id, { index: entry.index, count: ends.length })
    group = []; ends = []
  }
  for (const entry of solid) {
    if (entry.start >= groupEnd) { close(); groupEnd = entry.end } else groupEnd = Math.max(groupEnd, entry.end)
    let index = ends.findIndex(end => end <= entry.start)
    if (index < 0) { index = ends.length; ends.push(entry.end) } else ends[index] = entry.end
    group.push({ id: entry.block.id, index })
  }
  close()
  return columns
}

/** Header line: 2 件專注工作 · 2 段零碎 · 1 件移到明天 */
export function planSummary(plan: DayPlan): string {
  const focus = new Set(plan.blocks.filter(block => block.kind === 'focus').map(block => block.focusItemId ?? block.id)).size
  const fragments = plan.blocks.filter(block => block.kind === 'fragment').length
  return [msg`${focus} 件專注工作`, msg`${fragments} 段零碎`, ...(plan.movedToTomorrow.length ? [msg`${plan.movedToTomorrow.length} 件移到明天`] : [])].join(' · ')
}
