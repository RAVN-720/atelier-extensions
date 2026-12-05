/**
 * The day panel's add and resize planner (design brief, 「Adding and editing
 * from the day panel」). Pure and deterministic: AI only reads the sentence;
 * this script decides where things go. Nothing is applied here. Rules, in order:
 * 1. Meetings, set-time items, done and current blocks stay.
 * 2. Deadline items go first, at the earliest slot that ends by the deadline;
 *    when none exists the outcome warns 「趕不上 17:00」 and places it at the
 *    earliest slot after.
 * 3. The rest by priority high → low; equal priority, the longest-waiting first.
 * 4. Blocks move only for a more urgent or more important item; breaks keep
 *    their place unless a fixed block covers them.
 * 5. More than `restAfterMinutes` of continuous work gets a `restMinutes` 休息
 *    (it replaces the buffer); two high-complexity blocks are not made adjacent.
 *    Unlabelled: focus = high, meetings = medium, fragments = low.
 * 6. What no longer fits moves to tomorrow: lowest priority, then latest deadline
 *    (明天 after 不限 after 今天內), placed last and so dropped first, each with a reason.
 * 7. Waiting fragments not yet in the plan join today's fragment blocks.
 * Past time is recorded as-is: a set time before now, or a dragged own item, is
 * placed where the user put it; nothing in the past moves and overlapping there is
 * allowed; only the part after now makes room. On a day before today nothing
 * moves at all; on a day after it nothing counts as past.
 */
import type { DayBlockKind, FragmentItem, ItemComplexity, ItemPriority, MovedItem, NewItem, ReplanChange, ReplanProposal } from './contracts/timebox'
import { fitsAt, fragmentBlockTitle, gapAfter, newPlanBlock, requiredGap, type Interval, type PlanBlock } from './timebox-placement'
import { displayTitle } from './timebox-replan'
import { activeBlock } from './timebox-now'
import { MORNING_END, type TimeboxSettings } from './timebox-rules'
import { formatClock, formatClockRange, formatMinute } from './timebox-time'

export class EditError extends Error {}

export const RESIZE_STEP = 5
export const RESIZE_MIN_MINUTES = 10
/** The current block's new end is at least this many minutes from now. */
export const CURRENT_END_LEAD = 5
export const REST_TITLE = '休息'
export const NO_ROOM_TODAY = '今天剩下的時間放不下'
const MAX_PASSES = 6

export type EditAction =
  /** A new own focus item; `fixedStart` pins it, else the planner places it. */
  | { kind: 'add'; item: NewItem; blockId: string; focusItemId: string; seriesId?: string | null }
  /** Dragged edges of an existing block, minutes of day. */
  | { kind: 'resize'; blockId: string; start: number; end: number }

export interface EditInput {
  blocks: readonly PlanBlock[]
  /** Minute of day: the clock on today, 24 * 60 on a day before today, 0 on a day after it. */
  now: number
  /** False on any day but today: no block is current or overrun. Default true. */
  live?: boolean
  settings: TimeboxSettings
  action: EditAction
  /** Every fragment waiting for the user now. */
  fragments: readonly FragmentItem[]
  /** The user's meetings as the calendar has them now; omitted = keep the plan's snapshot. */
  meetings?: ReadonlyArray<{ id: string; title: string; start: number; end: number }> | null
  newId: () => string
}

export interface EditOutcome {
  /** The whole day after the edit, ordered by start. */
  blocks: PlanBlock[]
  movedToTomorrow: MovedItem[]
  changes: ReplanChange[]
  unchanged: ReplanProposal['unchanged']
  summary: string
  warnings: string[]
  /** Waiting fragments this edit put into fragment blocks. */
  arrivedFragmentIds: string[]
  /** Only the touched block changed: nothing else moved, nothing went to tomorrow, no 休息, no arrival, no warning. */
  onlyTouched: boolean
  /** The touched block after the edit; null when it went to tomorrow. */
  touched: PlanBlock | null
}

const PRIORITY_ORDER: Record<ItemPriority, number> = { high: 0, normal: 1, low: 2 }

export const complexityOf = (block: Pick<PlanBlock, 'kind' | 'complexity'>): ItemComplexity =>
  block.complexity ?? (block.kind === 'focus' ? 'high' : block.kind === 'meeting' ? 'medium' : 'low')
export const priorityOf = (block: Pick<PlanBlock, 'priority'>): ItemPriority => block.priority ?? 'normal'

/** 150 → 「2.5 小時」, 130 → 「2 小時 10 分」. */
export function hoursText(minutes: number): string {
  if (minutes % 30 === 0) return `${minutes / 60} 小時`
  return `${Math.floor(minutes / 60)} 小時 ${minutes % 60} 分`
}

const clone = (block: PlanBlock): PlanBlock => ({ ...block, fragmentIds: [...block.fragmentIds] })
const compareKeys = (a: readonly number[], b: readonly number[]) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0 }
const pairKey = (a: string, b: string) => a < b ? `${a}|${b}` : `${b}|${a}`

/**
 * Validates a dragged resize against the block's own rules; throws EditError with a plain message.
 * The user's own items (`own`) resize in the past too, recorded as-is; other blocks only while upcoming or current.
 */
export function checkResize(block: PlanBlock | undefined, start: number, end: number, now: number, isCurrent: boolean): asserts block is PlanBlock {
  if (!block) throw new EditError('找不到這個時段，或它不是這一天的。')
  if (block.kind === 'meeting') throw new EditError('會議屬於日曆，不能在這裡拖。')
  if (block.kind !== 'focus' && block.kind !== 'fragment' && block.kind !== 'break') throw new EditError('這個時段不能調整長度。')
  const record = block.own === true
  if (block.finishedAt !== null || (block.closedAt !== null && !record)) throw new EditError('已經結束的時段不能調整。')
  if (!isCurrent && block.end <= now && !record) throw new EditError('已經過去的時段不能調整。')
  if (![start, end].every(value => Number.isInteger(value) && value % RESIZE_STEP === 0 && value >= 0 && value <= 24 * 60)) throw new EditError('時間要對齊 5 分。')
  if (end - start < RESIZE_MIN_MINUTES) throw new EditError(`最短 ${RESIZE_MIN_MINUTES} 分。`)
  if (isCurrent) {
    if (start !== block.start) throw new EditError('進行中的時段只能拉下緣。')
    if (end < now + CURRENT_END_LEAD) throw new EditError(`進行中的時段要到現在之後至少 ${CURRENT_END_LEAD} 分。`)
  } else if (start < now && !record) throw new EditError('不能拉到已經過去的時間。')
}

export function planEdit(input: EditInput): EditOutcome {
  const { settings, now, action, newId } = input
  const buffer = settings.bufferMinutes
  /** Free time beyond the required buffer that ends a run of continuous work. */
  const pause = Math.max(5, buffer)
  const lower = Math.max(settings.workStart, Math.ceil(now / RESIZE_STEP) * RESIZE_STEP)
  const workEnd = Math.max(settings.workEnd, lower)
  const originals = input.blocks.map(clone)
  const original = new Map(originals.map(block => [block.id, block]))
  const current = input.live === false ? null : activeBlock(originals, now)
  const overrun = current !== null && current.end <= now
  const settled = (block: PlanBlock) => block.finishedAt !== null || block.closedAt !== null
  // Under way: started by the clock. While the user is still in an overrun block, later blocks have not begun.
  const underWay = (block: PlanBlock) => block.start < now && block.id !== current?.id && (!overrun || block.start < current!.start)
  const notes = new Map<string, string>()
  const added = new Set<string>()
  const anchors = new Set<string>()
  const cancelled: PlanBlock[] = []
  let base = originals.map(clone)

  // Rule 1 input: the calendar's meetings as they are now.
  if (input.meetings) {
    const events = input.meetings.filter(event => event.end > settings.workStart && event.start < settings.workEnd && event.end > now)
    const byEvent = new Map(base.filter(block => block.kind === 'meeting' && block.calendarEventId).map(block => [block.calendarEventId!, block]))
    const seen = new Set<string>()
    for (const event of events) {
      seen.add(event.id)
      const block = byEvent.get(event.id)
      if (!block) {
        const id = newId()
        base.push(newPlanBlock({ id, kind: 'meeting', title: event.title, start: event.start, end: event.end, fixed: true, calendarEventId: event.id }))
        added.add(id); notes.set(id, '日曆上新增')
        continue
      }
      block.title = event.title
      if (block.start >= now && (block.start !== event.start || block.end !== event.end)) {
        block.start = event.start; block.end = event.end; block.plannedMinutes = event.end - event.start
        notes.set(block.id, '日曆上改了時間')
      }
    }
    base = base.filter(block => {
      const gone = block.kind === 'meeting' && block.calendarEventId !== null && !seen.has(block.calendarEventId) && block.start >= now
      if (gone) { cancelled.push(block); notes.set(block.id, '日曆上取消了') }
      return !gone
    })
  }

  // The edit itself.
  let touchedId: string
  const pending: PlanBlock[] = []
  if (action.kind === 'resize') {
    const target = base.find(block => block.id === action.blockId)
    checkResize(target, action.start, action.end, now, target?.id === current?.id)
    const before = original.get(target.id)!
    if (target.id === current?.id) {
      if (action.end > before.end) target.extendedMinutes = (target.extendedMinutes ?? 0) + (action.end - before.end)
    } else target.plannedMinutes = action.end - action.start
    // A recorded own item dragged past now is under way again.
    if (target.closedAt !== null && action.end > now) target.closedAt = null
    target.start = action.start; target.end = action.end
    anchors.add(target.id)
    notes.set(target.id, target.id === current?.id && action.end > before.end ? `延長 ${action.end - before.end} 分` : `改成 ${action.end - action.start} 分`)
    touchedId = target.id
  } else {
    const { item } = action
    const fixed = item.fixedStart !== null
    const start = fixed ? item.fixedStart! : lower
    if (start + item.estimateMinutes > 24 * 60) throw new EditError('超過這一天了。')
    const block = newPlanBlock({
      id: action.blockId, kind: 'focus', title: item.title, start, end: start + item.estimateMinutes, focusItemId: action.focusItemId,
      fixed, priority: item.priority, deadline: item.deadline, complexity: item.complexity, own: true,
      ...(action.seriesId ? { seriesId: action.seriesId, repeat: item.repeat } : {})
    })
    added.add(block.id)
    if (fixed) { base.push(block); anchors.add(block.id); notes.set(block.id, '你指定的時間') }
    else pending.push(block)
    touchedId = block.id
  }

  const frozen = (block: PlanBlock) => anchors.has(block.id) || settled(block) || block.kind === 'meeting' || block.fixed || block.id === current?.id || underWay(block)

  // Rule 7: waiting fragments outside the plan join the first fragment block still to come.
  const inPlan = new Set(base.flatMap(block => block.fragmentIds))
  const arrived = input.fragments.filter(fragment => !inPlan.has(fragment.id)).sort((a, b) => a.waitingSince - b.waitingSince)
  let arrivalBlockId: string | null = null
  if (arrived.length) {
    const minutes = arrived.reduce((sum, fragment) => sum + fragment.estimateMinutes, 0)
    const oldest = Math.min(...arrived.map(fragment => fragment.waitingSince))
    const join = base.filter(block => block.kind === 'fragment' && !frozen(block)).sort((a, b) => a.start - b.start)[0]
    if (join) {
      join.fragmentIds.push(...arrived.map(fragment => fragment.id))
      join.end += minutes; join.plannedMinutes += minutes
      join.title = fragmentBlockTitle(join.fragmentIds.length)
      join.oldestWaitingSince = Math.min(join.oldestWaitingSince ?? oldest, oldest)
      notes.set(join.id, `+${arrived.length} 件剛進來的零碎工作`)
      arrivalBlockId = join.id
    } else {
      const block = newPlanBlock({
        id: newId(), kind: 'fragment', title: fragmentBlockTitle(arrived.length), start: lower, end: lower + minutes,
        fragmentIds: arrived.map(fragment => fragment.id), oldestWaitingSince: oldest
      })
      added.add(block.id); notes.set(block.id, `${arrived.length} 件剛進來的零碎工作`)
      pending.push(block)
      arrivalBlockId = block.id
    }
  }

  // Ranking (rules 2–4).
  const dueOf = new Map(input.fragments.map(fragment => [fragment.id, fragment.due]))
  const deadlineMinute = (block: PlanBlock) => {
    if (block.deadline?.kind === 'time') return block.deadline.minute
    if (block.kind === 'fragment' && block.fragmentIds.some(id => dueOf.get(id) === 'morning')) return MORNING_END
    return Infinity
  }
  const newItemId = action.kind === 'add' && action.item.fixedStart === null ? touchedId : null
  const waitKey = (block: PlanBlock) => block.id === newItemId ? Infinity : block.kind === 'fragment' ? block.oldestWaitingSince ?? 0 : 0
  /** Among equal priority, the later a soft deadline the later it is placed (and the sooner it goes to tomorrow). Unlabelled work was planned for today. */
  const softDeadline = (block: PlanBlock) => ({ today: 0, none: 1, tomorrow: 2, time: 0 })[block.deadline?.kind ?? 'today']
  const rankKey = (block: PlanBlock) => [deadlineMinute(block), PRIORITY_ORDER[priorityOf(block)], softDeadline(block), waitKey(block), original.get(block.id)?.start ?? Infinity]

  // Pairs adjacent in the plan as it was: keeping them is not a new adjacency.
  const adjacentBefore = new Set<string>()
  const sortedOriginal = [...originals].sort((a, b) => a.start - b.start)
  for (let i = 1; i < sortedOriginal.length; i++) {
    const [a, b] = [sortedOriginal[i - 1], sortedOriginal[i]]
    if (a.kind !== 'break' && b.kind !== 'break' && b.start - a.end - requiredGap(b.kind, buffer) < pause) adjacentBefore.add(pairKey(a.id, b.id))
  }

  interface Pass { blocks: PlanBlock[]; removed: Map<string, PlanBlock>; tomorrow: Map<string, MovedItem>; notes: Map<string, string>; warnings: string[] }

  const runPass = (rests: readonly PlanBlock[]): Pass => {
    const working = base.map(clone)
    const queued = pending.map(clone)
    const byId = new Map([...working, ...queued].map(block => [block.id, block]))
    const occupied: PlanBlock[] = [...working.filter(frozen), ...rests.map(clone)]
    const unplaced = new Set(working.filter(block => !frozen(block)).map(block => block.id))
    const removed = new Map<string, PlanBlock>()
    const tomorrow = new Map<string, MovedItem>()
    const passNotes = new Map<string, string>()
    const warnings: string[] = []
    const dropped = new Set<string>()
    /** A later part starts after the earlier parts already placed. */
    const afterEarlierParts = (block: PlanBlock) => occupied
      .filter(other => other.kind === 'focus' && block.focusItemId && other.focusItemId === block.focusItemId && (other.part?.index ?? 0) < (block.part?.index ?? 0))
      .reduce((end, other) => Math.max(end, other.end), lower)
    // The block the user is in holds its time at least until now.
    const view = (): Interval[] => occupied.map(block => block.id === current?.id && block.end < lower ? { ...block, end: lower } : block)
    const commit = (block: PlanBlock) => { occupied.push(block); unplaced.delete(block.id) }
    const drop = (block: PlanBlock, reason: string) => {
      removed.set(block.id, block); unplaced.delete(block.id); passNotes.set(block.id, reason)
      if (block.kind === 'break') return
      const key = block.kind === 'focus' ? block.focusItemId ?? block.id : block.id
      const existing = tomorrow.get(key)
      if (existing) existing.estimateMinutes += block.end - block.start
      else tomorrow.set(key, { id: key, title: block.title, estimateMinutes: block.end - block.start, reason })
      if (block.kind === 'focus' && block.focusItemId) dropped.add(block.focusItemId)
    }
    const adjacencyOk = (block: PlanBlock, start: number, end: number) => {
      if (complexityOf(block) !== 'high') return true
      const pool = [...occupied, ...[...unplaced].map(id => byId.get(id)!)].filter(other => other.id !== block.id)
      const prev = pool.filter(other => other.end <= start).sort((a, b) => b.end - a.end)[0]
      const next = pool.filter(other => other.start >= end).sort((a, b) => a.start - b.start)[0]
      const clash = (other: PlanBlock | undefined, slack: number) => !!other && other.kind !== 'break' && slack < pause && complexityOf(other) === 'high'
        && !(block.focusItemId && other.focusItemId === block.focusItemId) && !adjacentBefore.has(pairKey(block.id, other.id))
      return !clash(prev, prev ? start - prev.end - requiredGap(block.kind, buffer) : 0) && !clash(next, next ? next.start - end - requiredGap(next.kind, buffer) : 0)
    }
    const findStart = (block: PlanBlock, minutes: number, from: number, to: number, strict: boolean): number | null => {
      const occupiedNow = view()
      const candidates = new Set([from])
      for (const other of occupiedNow) { const start = other.end + gapAfter(other, block.kind, buffer); candidates.add(start); candidates.add(start + pause) }
      for (const start of [...candidates].filter(value => value >= from).sort((a, b) => a - b)) {
        if (start + minutes > to) break
        if (fitsAt(occupiedNow, block.kind, start, start + minutes, buffer, from, to) && (!strict || adjacencyOk(block, start, start + minutes))) return start
      }
      return null
    }
    const placeExisting = (block: PlanBlock) => {
      const minutes = block.end - block.start
      const itemKey = block.kind === 'focus' ? block.focusItemId : null
      if (itemKey && dropped.has(itemKey)) return drop(block, NO_ROOM_TODAY)
      const minStart = itemKey ? afterEarlierParts(block) : lower
      const keepUpper = Math.max(workEnd, original.get(block.id)?.end ?? block.end)
      if (fitsAt(view(), block.kind, block.start, block.end, buffer, minStart, keepUpper)) return commit(block)
      const from = block.kind === 'fragment' ? minStart : Math.max(minStart, block.start)
      const start = findStart(block, minutes, from, workEnd, true) ?? findStart(block, minutes, from, workEnd, false)
      if (start === null) return drop(block, block.kind === 'break' ? '今天排不下' : NO_ROOM_TODAY)
      block.start = start; block.end = start + minutes
      commit(block)
    }
    const placeNew = (block: PlanBlock) => {
      const minutes = block.end - block.start
      const due = deadlineMinute(block)
      let start: number | null = null
      if (due !== Infinity) {
        const by = Math.min(workEnd, due)
        start = findStart(block, minutes, lower, by, true) ?? findStart(block, minutes, lower, by, false)
        if (start === null && block.id === touchedId) warnings.push(`趕不上 ${formatMinute(due)}`)
      }
      start ??= findStart(block, minutes, lower, workEnd, true) ?? findStart(block, minutes, lower, workEnd, false)
      if (start === null) return drop(block, NO_ROOM_TODAY)
      block.start = start; block.end = start + minutes
      commit(block)
    }
    // A block the user pinned (set time, dragged edge) stays; say what it misses or covers after now. The past is recorded as-is.
    if (anchors.has(touchedId)) {
      const block = working.find(candidate => candidate.id === touchedId)!
      const deadline = deadlineMinute(block)
      if (block.end > now && block.end > deadline) warnings.push(`趕不上 ${formatMinute(deadline)}`)
      for (const other of working) {
        const overlapsAfterNow = Math.min(block.end, other.end) > Math.max(now, block.start, other.start)
        if (other.id !== block.id && frozen(other) && other.kind !== 'break' && overlapsAfterNow && !settled(other)) warnings.push(`和「${displayTitle(other)}」時間重疊`)
      }
    }
    const movable = working.filter(block => !frozen(block))
    for (const block of movable.filter(candidate => candidate.kind === 'break').sort((a, b) => a.start - b.start)) placeExisting(block)
    const ranked = [...movable.filter(candidate => candidate.kind !== 'break'), ...queued].sort((a, b) => compareKeys(rankKey(a), rankKey(b)))
    for (const block of ranked) (queued.includes(block) ? placeNew : placeExisting)(block)
    return { blocks: occupied.sort((a, b) => a.start - b.start || a.end - b.end), removed, tomorrow, notes: passNotes, warnings }
  }

  /** The first junction where a run that the edit touched passes `restAfterMinutes` and work continues straight on. */
  const restNeeded = (pass: Pass): { start: number; end: number; minutes: number } | null => {
    const changed = new Set<string>([...added, ...anchors, ...(arrivalBlockId ? [arrivalBlockId] : [])])
    for (const block of pass.blocks) {
      const before = original.get(block.id)
      if (!before || before.start !== block.start || before.end !== block.end || block.rest) changed.add(block.id)
    }
    const list = pass.blocks
    let run: PlanBlock[] = []
    let runEnd = -Infinity
    let minutes = 0
    for (let i = 0; i < list.length; i++) {
      const block = list[i]
      if (block.kind === 'break' || block.kind === 'free') { run = []; runEnd = -Infinity; minutes = 0; continue }
      if (run.length && block.start - runEnd - requiredGap(block.kind, buffer) >= pause) { run = []; runEnd = -Infinity; minutes = 0 }
      minutes += Math.max(0, block.end - Math.max(block.start, runEnd))
      runEnd = Math.max(runEnd, block.end)
      run.push(block)
      if (minutes <= settings.restAfterMinutes) continue
      const next = list[i + 1]
      if (!next || next.kind === 'break' || next.kind === 'free') continue
      if (next.start - runEnd - requiredGap(next.kind, buffer) >= pause) continue
      if (!run.some(member => changed.has(member.id)) && !changed.has(next.id)) continue
      const rest = { start: runEnd, end: runEnd + settings.restMinutes }
      if (rest.start < lower || rest.end > workEnd) continue
      if (list.some(other => (frozen(other) || other.rest) && other.start < rest.end && rest.start < other.end)) continue
      return { ...rest, minutes }
    }
    return null
  }

  const rests: PlanBlock[] = []
  let pass = runPass(rests)
  for (let round = 0; round < MAX_PASSES; round++) {
    const need = restNeeded(pass)
    if (!need) break
    const rest = newPlanBlock({ id: newId(), kind: 'break', title: REST_TITLE, start: need.start, end: need.end, rest: true })
    rests.push(rest); added.add(rest.id); notes.set(rest.id, `連續 ${hoursText(need.minutes)}後`)
    pass = runPass(rests)
  }

  return describe()

  function describe(): EditOutcome {
    const after = new Map(pass.blocks.map(block => [block.id, block]))
    const noteOf = (id: string) => pass.notes.get(id) ?? notes.get(id) ?? null
    const changes: ReplanChange[] = []
    const unchanged: ReplanProposal['unchanged'] = []
    const restOfToday = originals
      .filter(block => block.id === current?.id || block.id === touchedId || (!settled(block) && (block.end > now || !frozen(block))))
      .sort((a, b) => a.start - b.start)
    for (const before of restOfToday) {
      const now_ = after.get(before.id)
      if (now_ && now_.start === before.start && now_.end === before.end && !notes.has(before.id)) {
        unchanged.push({ blockId: before.id, title: displayTitle(before), kind: before.kind, start: before.start, end: before.end })
        continue
      }
      let note = noteOf(before.id)
      if (!note && now_) note = now_.start > before.start ? `往後移 ${now_.start - before.start} 分` : now_.start < before.start ? `提前 ${before.start - now_.start} 分` : null
      changes.push({ blockId: before.id, title: displayTitle(before), kind: before.kind, before: { start: before.start, end: before.end }, after: now_ ? { start: now_.start, end: now_.end } : null, note })
    }
    for (const block of [...pending, ...base.filter(candidate => added.has(candidate.id)), ...rests]) {
      const placed = after.get(block.id)
      const at = placed ?? block
      const note = block.id === newItemId && placed ? newItemNote(placed) : noteOf(block.id)
      changes.push({ blockId: block.id, title: displayTitle(at), kind: at.kind, before: { start: at.start, end: at.start }, after: placed ? { start: placed.start, end: placed.end } : null, note, added: true })
    }
    // A fixed new item was pushed into `base`; a resize target is already in restOfToday.
    const seen = new Set<string>()
    const unique = changes.filter(change => !seen.has(change.blockId) && seen.add(change.blockId))
    unique.sort((a, b) => (a.after ? 0 : 1) - (b.after ? 0 : 1) || (a.after?.start ?? a.before.start) - (b.after?.start ?? b.before.start))

    const moved = [...pass.tomorrow.values()]
    const touched = after.get(touchedId) ?? null
    const arrivedIds = arrivalBlockId && after.has(arrivalBlockId) ? arrived.map(fragment => fragment.id) : []
    const onlyTouched = touched !== null && unique.every(change => change.blockId === touchedId) && moved.length === 0 && pass.warnings.length === 0 && arrived.length === 0
    return {
      blocks: pass.blocks, movedToTomorrow: moved, changes: unique, unchanged, warnings: pass.warnings, arrivedFragmentIds: arrivedIds, onlyTouched, touched,
      summary: summarize(unique, touched, arrivedIds.length, pass.warnings)
    }
  }

  /** 「會議後第一個放得下 90 分的位置」, or why it sits later. */
  function newItemNote(block: PlanBlock): string {
    const minutes = block.end - block.start
    const due = deadlineMinute(block)
    if (pass.warnings.length && due !== Infinity && block.end > due) return `${formatMinute(due)} 前放不下 ${minutes} 分，最早只能排在這裡`
    const prev = pass.blocks.filter(other => other.id !== block.id && other.end <= block.start).sort((a, b) => b.end - a.end)[0]
    if (!prev || prev.end <= now) return `最早放得下 ${minutes} 分的位置`
    const after = prev.kind === 'meeting' ? '會議' : prev.kind === 'break' ? prev.title : prev.kind === 'fragment' ? '零碎工作' : `「${displayTitle(prev)}」`
    return `${after}後第一個放得下 ${minutes} 分的位置`
  }

  function summarize(changes: ReplanChange[], touched: PlanBlock | null, arrivedCount: number, warnings: string[]): string {
    const sentences: string[] = []
    const lead = changes.find(change => change.blockId === touchedId)
    if (action.kind === 'add') {
      sentences.push(touched ? `「${action.item.title}」排在 ${formatClockRange(touched.start, touched.end)}。` : `「${action.item.title}」今天放不下，移到明天。`)
    } else if (lead && touched) sentences.push(`「${lead.title}」改成 ${touched.end - touched.start} 分。`)
    if (warnings.length) sentences.push(`${warnings.join('；')}，你決定要不要這樣排。`)
    const rest = changes.filter(change => change.added && change.kind === 'break' && change.after)
    if (rest.length) sentences.push(`${rest.map(change => change.note).join('、')}插 ${settings.restMinutes} 分休息。`)
    const later = changes.filter(change => !change.added && change.blockId !== touchedId && change.after && change.kind !== 'meeting' && change.after.start !== change.before.start)
    const quoted = (list: ReplanChange[]) => list.map(change => `「${change.title}」`).join('、')
    if (later.length) sentences.push(`${quoted(later)}${later.every(change => change.after!.start > change.before.start) ? '往後移' : '調整時間'}。`)
    const gone = changes.filter(change => !change.added && change.after === null && change.kind !== 'meeting')
    if (gone.length) sentences.push(`${quoted(gone)}移到明天。`)
    if (arrivedCount) {
      const block = changes.find(change => change.blockId === arrivalBlockId)
      sentences.push(`剛進來的 ${arrivedCount} 件零碎工作排進${block?.after ? formatClock(block.after.start) : '今天'}。`)
    }
    if (changes.some(change => change.kind === 'meeting')) sentences.push('日曆有變動。')
    if (sentences.length === 1 && action.kind === 'add' && touched) sentences.push('其他不動。')
    return sentences.join('')
  }
}

export type { DayBlockKind }
