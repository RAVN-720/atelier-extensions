import type * as tables from './db/schema'
import type { TimeboxHost } from './host'
import type { ProposalBasis, ProposalEdit, SeriesException, SeriesFields, SeriesOp } from './db/schema'
import type { DayPlan, MovedItem, ReplanProposal, ScheduleRuleEffect, WorkClass } from '../shared/contracts/timebox'
import { blockStatus, activeBlock, toDayBlock, type FocusLabels, type PlanBlock } from '../shared/timebox-placement'
import { calendarPolicy, DEFAULT_TIMEBOX_SETTINGS, mergeTimeboxSettings, type DurationRecord, type TimeboxSettings } from '../shared/timebox-rules'
import { addDays, minuteOfDay } from '../shared/timebox-time'

// ─── Scheduling rules ────────────────────────────────────────────────────────

export type StoredScheduleRule = typeof tables.timeboxScheduleRules.$inferSelect

// ─── Day plans ───────────────────────────────────────────────────────────────

type BlockRow = typeof tables.timeboxBlocks.$inferSelect

export interface StoredDay {
  date: string
  workStart: number
  workEnd: number
  revision: number
  movedToTomorrow: MovedItem[]
  calendarSource: string
  blocks: PlanBlock[]
  updatedAt: number
}

export class TimeboxRevisionConflict extends Error {}

// ─── Calendar links ──────────────────────────────────────────────────────────

export interface CalendarLinkRow { id: string; date: string; kind: BlockRow['kind']; title: string; start: number; end: number; partIndex: number | null; partCount: number | null; calendarEventId: string | null; calendarSource: string | null; calendarWritten: string | null; removed: boolean }

// ─── Focus items ─────────────────────────────────────────────────────────────

export interface StoredFocusItem {
  itemId: string; taskId: string | null; title: string; estimateMinutes: number; selected: boolean; kindKey: string; position: number
  /** Own items and repeat occurrences. */
  labels?: FocusLabels | null
  /** An own item saved with a set time for a day not planned yet: planning makes it a fixed block there. */
  fixedStart?: number | null
}

// ─── Replan proposals ────────────────────────────────────────────────────────

export type StoredProposal = typeof tables.timeboxProposals.$inferSelect

// ─── Repeat series ───────────────────────────────────────────────────────────

export interface StoredSeries extends SeriesFields {
  id: string
  startDate: string
  endDate: string | null
  exceptions: Record<string, SeriesException>
  removedAt: number | null
}

type SeriesRow = typeof tables.timeboxSeries.$inferSelect

export function createTimeboxStore(host: Pick<TimeboxHost, 'storage'>) {
  const { database: getDb, operators, tables } = host.storage
  const { and, asc, desc, eq, isNull, ne } = operators
  const {
    timeboxActuals, timeboxBlocks, timeboxClassCache, timeboxClassOverrides, timeboxDays,
    timeboxFocusItems, timeboxProposals, timeboxScheduleRules, timeboxSeries, timeboxSettings
  } = tables

  /**
   * DB-only timebox persistence and projection. Nothing here broadcasts, calls a model or touches a calendar.
   */

  // One settings row is shared across dates.
  const SETTINGS_ID = 'default'

  function readTimeboxSettings(): TimeboxSettings {
    const row = getDb().select().from(timeboxSettings).where(eq(timeboxSettings.id, SETTINGS_ID)).get()
    if (!row) return { ...DEFAULT_TIMEBOX_SETTINGS }
    return {
      workStart: row.workStart, workEnd: row.workEnd, lunchStart: row.lunchStart, lunchEnd: row.lunchEnd, bufferMinutes: row.bufferMinutes,
      splitMinutes: row.splitMinutes, restAfterMinutes: row.restAfterMinutes, restMinutes: row.restMinutes
    }
  }

  function saveTimeboxSettings(patch: Partial<TimeboxSettings>, now = Date.now()): TimeboxSettings {
    const next = mergeTimeboxSettings(readTimeboxSettings(), patch)
    getDb().insert(timeboxSettings).values({ id: SETTINGS_ID, ...next, updatedAt: now })
      .onConflictDoUpdate({ target: timeboxSettings.id, set: { ...next, updatedAt: now } }).run()
    return next
  }

  function listScheduleRules(): StoredScheduleRule[] {
    return getDb().select().from(timeboxScheduleRules).orderBy(asc(timeboxScheduleRules.createdAt)).all()
  }

  /** Inserts, or replaces the text and effect of an existing rule; false when `id` names no rule. */
  function writeScheduleRule(rule: { id: string; text: string; effect: ScheduleRuleEffect | null; author: 'user' | 'agent' }, isNew: boolean, now = Date.now()): boolean {
    if (isNew) { getDb().insert(timeboxScheduleRules).values({ ...rule, createdAt: now, updatedAt: now }).run(); return true }
    const { text, effect, author } = rule
    return getDb().update(timeboxScheduleRules).set({ text, effect, author, updatedAt: now }).where(eq(timeboxScheduleRules.id, rule.id)).run().changes > 0
  }

  /** Additive and idempotent: rule authors stored under the user's former name become `user`. */
  function migrateScheduleRuleAuthors(): number {
    const { author } = timeboxScheduleRules
    return getDb().update(timeboxScheduleRules).set({ author: 'user' }).where(and(ne(author, 'user'), ne(author, 'agent'))).run().changes
  }

  function deleteScheduleRule(id: string): boolean {
    return getDb().delete(timeboxScheduleRules).where(eq(timeboxScheduleRules.id, id)).run().changes > 0
  }

  function toPlanBlock(row: BlockRow): PlanBlock {
    const block: PlanBlock = {
      id: row.id, kind: row.kind, title: row.title, start: row.start, end: row.end, status: 'upcoming',
      part: row.partIndex !== null && row.partCount !== null ? { index: row.partIndex, count: row.partCount } : null,
      focusItemId: row.focusItemId, fragmentIds: row.fragmentIds ?? [], oldestWaitingSince: row.oldestWaitingSince,
      calendarEventId: row.calendarEventId, fixed: row.fixed, finishedAt: row.finishedAt, earlyMinutes: row.earlyMinutes,
      extendedMinutes: row.extendedMinutes, plannedMinutes: row.plannedMinutes, closedAt: row.closedAt, pulled: row.pulled, startedAt: row.startedAt
    }
    // Labels only on the blocks that carry them, so older blocks read as before.
    if (row.priority) block.priority = row.priority
    if (row.deadline) block.deadline = row.deadline
    if (row.complexity) block.complexity = row.complexity
    if (row.rest) block.rest = true
    if (row.own) block.own = true
    if (row.seriesId) { block.seriesId = row.seriesId; block.repeat = row.repeat ?? null }
    return block
  }

  function readStoredDay(date: string): StoredDay | null {
    const db = getDb()
    const day = db.select().from(timeboxDays).where(eq(timeboxDays.date, date)).get()
    if (!day) return null
    // Older stores can retain retired block kinds. Only expose supported blocks.
    const blocks = db.select().from(timeboxBlocks).where(and(eq(timeboxBlocks.date, date), isNull(timeboxBlocks.removedAt)))
      .orderBy(asc(timeboxBlocks.start), asc(timeboxBlocks.end)).all().filter(row => timeboxBlocks.kind.enumValues.includes(row.kind)).map(toPlanBlock)
    return { date, workStart: day.workStart, workEnd: day.workEnd, revision: day.revision, movedToTomorrow: day.movedToTomorrow ?? [], calendarSource: day.calendarSource, blocks, updatedAt: day.updatedAt }
  }

  /** The most recent plan before `date`, for what it moved to tomorrow. */
  function previousStoredDay(date: string): StoredDay | null {
    const row = getDb().select({ date: timeboxDays.date }).from(timeboxDays).where(and(ne(timeboxDays.date, date))).orderBy(desc(timeboxDays.date)).all()
      .find(candidate => candidate.date < date)
    return row ? readStoredDay(row.date) : null
  }

  /** The contract view of a stored day at `at`. */
  function projectDay(day: StoredDay, at: number, today: string): DayPlan {
    const now = day.date === today ? minuteOfDay(at) : day.date < today ? 24 * 60 : -1
    const active = day.date === today ? activeBlock(day.blocks, now) : null
    return {
      date: day.date, workStart: day.workStart, workEnd: day.workEnd, revision: day.revision,
      blocks: day.blocks.map(block => toDayBlock(block, blockStatus(block, active, now))),
      movedToTomorrow: day.movedToTomorrow, updatedAt: day.updatedAt
    }
  }

  /**
   * Replace the day's blocks and bump its revision, in one transaction. Blocks
   * missing from `blocks` are marked removed (their calendar events are removed
   * by the next sync). `expectedRevision` rejects a write built on an older plan.
   */
  function writeStoredDay(input: {
    date: string
    workStart: number
    workEnd: number
    blocks: readonly PlanBlock[]
    movedToTomorrow: MovedItem[]
    calendarSource: string
    expectedRevision?: number
    now?: number
    /** Extra writes that must commit with the plan. */
    alsoWrite?: () => void
  }): StoredDay {
    const db = getDb()
    const now = input.now ?? Date.now()
    db.transaction(tx => {
      const existing = tx.select().from(timeboxDays).where(eq(timeboxDays.date, input.date)).get()
      if (input.expectedRevision !== undefined && (existing?.revision ?? 0) !== input.expectedRevision) throw new TimeboxRevisionConflict('stale')
      const revision = (existing?.revision ?? 0) + 1
      if (existing) {
        tx.update(timeboxDays).set({ workStart: input.workStart, workEnd: input.workEnd, revision, movedToTomorrow: input.movedToTomorrow, calendarSource: input.calendarSource, updatedAt: now }).where(eq(timeboxDays.date, input.date)).run()
      } else {
        tx.insert(timeboxDays).values({ date: input.date, workStart: input.workStart, workEnd: input.workEnd, revision, movedToTomorrow: input.movedToTomorrow, calendarSource: input.calendarSource, createdAt: now, updatedAt: now }).run()
      }
      const blocks = input.blocks
      const keep = new Set(blocks.map(block => block.id))
      const current = tx.select({ id: timeboxBlocks.id }).from(timeboxBlocks).where(and(eq(timeboxBlocks.date, input.date), isNull(timeboxBlocks.removedAt))).all()
      for (const row of current) if (!keep.has(row.id)) tx.update(timeboxBlocks).set({ removedAt: now, updatedAt: now }).where(eq(timeboxBlocks.id, row.id)).run()
      for (const block of blocks) {
        const values = {
          date: input.date, kind: block.kind, title: block.title, start: block.start, end: block.end, plannedMinutes: block.plannedMinutes,
          partIndex: block.part?.index ?? null, partCount: block.part?.count ?? null, focusItemId: block.focusItemId, fragmentIds: block.fragmentIds,
          oldestWaitingSince: block.oldestWaitingSince, calendarEventId: block.calendarEventId, fixed: block.fixed, startedAt: block.startedAt,
          finishedAt: block.finishedAt, closedAt: block.closedAt, earlyMinutes: block.earlyMinutes, extendedMinutes: block.extendedMinutes,
          pulled: block.pulled, priority: block.priority ?? null, deadline: block.deadline ?? null, complexity: block.complexity ?? null,
          rest: block.rest === true, own: block.own === true, seriesId: block.seriesId ?? null, repeat: block.repeat ?? null,
          removedAt: null, updatedAt: now
        }
        tx.insert(timeboxBlocks).values({ id: block.id, ...values, createdAt: now }).onConflictDoUpdate({ target: timeboxBlocks.id, set: values }).run()
      }
      input.alsoWrite?.()
    })
    return readStoredDay(input.date)!
  }

  /** Focus and fragment blocks of a day, including removed ones whose event still exists. */
  function calendarLinks(date: string, id?: string): CalendarLinkRow[] {
    // Refresh a single link after awaiting the provider. An event may have
    // moved to a different date or disappeared while the request was in flight.
    const sameDay = eq(timeboxBlocks.date, date)
    const where = id === undefined ? sameDay : and(eq(timeboxBlocks.id, id), sameDay)
    const { id: blockId, date: day, kind, title, start, end, partIndex, partCount, calendarEventId, calendarSource, calendarWritten, removedAt } = timeboxBlocks
    const policy = calendarPolicy()
    const links: CalendarLinkRow[] = []
    for (const row of getDb().select({ id: blockId, date: day, kind, title, start, end, partIndex, partCount, calendarEventId, calendarSource, calendarWritten, removedAt })
      .from(timeboxBlocks).where(where).all()) {
      const removed = row.removedAt !== null
      if (!policy.calendar_keep(row.kind === 'focus', row.kind === 'fragment', removed, row.calendarEventId !== null)) continue
      const { removedAt: _, ...link } = row
      links.push({ ...link, removed })
    }
    return links
  }

  /** Read completion times without retaining a second copy of every plan
   * block through provider calls. Keep decoding the historical JSON columns:
   * a corrupt plan must still stop sync before the first provider write. */
  function calendarSnapshot(date: string) {
    const db = getDb(), finished = new Map<string, number>()
    if (db.select().from(timeboxDays).where(eq(timeboxDays.date, date)).get()) {
      const { id, kind, finishedAt, fragmentIds, deadline, repeat } = timeboxBlocks
      for (const row of db.select({ id, kind, finishedAt, fragmentIds, deadline, repeat }).from(timeboxBlocks)
        .where(and(eq(timeboxBlocks.date, date), isNull(timeboxBlocks.removedAt)))
        .orderBy(asc(timeboxBlocks.start), asc(timeboxBlocks.end)).all()) {
        if (row.finishedAt && kind.enumValues.includes(row.kind)) finished.set(row.id, row.finishedAt)
      }
    }
    return { finished, links: calendarLinks(date) }
  }

  function recordCalendarWrite(blockId: string, link: { eventId: string | null; source: string | null; written: string | null }): void {
    getDb().update(timeboxBlocks).set({ calendarEventId: link.eventId, calendarSource: link.source, calendarWritten: link.written }).where(eq(timeboxBlocks.id, blockId)).run()
  }

  function listFocusItems(date: string): StoredFocusItem[] {
    return getDb().select().from(timeboxFocusItems).where(eq(timeboxFocusItems.date, date)).orderBy(asc(timeboxFocusItems.position)).all()
      .map(row => ({ itemId: row.itemId, taskId: row.taskId, title: row.title, estimateMinutes: row.estimateMinutes, selected: row.selected, kindKey: row.kindKey, position: row.position, labels: row.labels ?? null, fixedStart: row.fixedStart ?? null }))
  }

  /** Replaces the day's focus items. Call inside the plan's transaction (writeStoredDay.alsoWrite). */
  function replaceFocusItems(date: string, items: readonly StoredFocusItem[], now = Date.now()): void {
    const db = getDb()
    db.delete(timeboxFocusItems).where(eq(timeboxFocusItems.date, date)).run()
    for (const item of items) db.insert(timeboxFocusItems).values({ id: `${date}|${item.itemId}`, date, ...item, labels: item.labels ?? null, fixedStart: item.fixedStart ?? null, createdAt: now, updatedAt: now }).run()
  }

  /** Adds or updates one focus item; an absent `fixedStart` leaves a stored one as it is. */
  function addFocusItem(date: string, item: Omit<StoredFocusItem, 'position'>, now = Date.now()): void {
    const last = getDb().select({ position: timeboxFocusItems.position }).from(timeboxFocusItems)
      .where(eq(timeboxFocusItems.date, date)).orderBy(desc(timeboxFocusItems.position)).limit(1).get()
    const position = last ? Math.max(0, last.position + 1) : 0
    const labels = item.labels ?? null
    const fixedStart = item.fixedStart === undefined ? {} : { fixedStart: item.fixedStart }
    getDb().insert(timeboxFocusItems).values({ id: `${date}|${item.itemId}`, date, ...item, labels, fixedStart: item.fixedStart ?? null, position, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: timeboxFocusItems.id, set: { title: item.title, estimateMinutes: item.estimateMinutes, selected: item.selected, labels, ...fixedStart, updatedAt: now } }).run()
  }

  function removeFocusItem(date: string, itemId: string): void {
    getDb().delete(timeboxFocusItems).where(eq(timeboxFocusItems.id, `${date}|${itemId}`)).run()
  }

  // ─── Classification ──────────────────────────────────────────────────────────

  function readOverride(itemId: string): WorkClass | null {
    return getDb().select().from(timeboxClassOverrides).where(eq(timeboxClassOverrides.itemId, itemId)).get()?.workClass ?? null
  }

  function kindOverrideCounts(kindKey: string, exceptItemId: string, limit?: number): { focus: number; fragment: number } {
    const count = (value: WorkClass) => {
      const query = getDb().select({ itemId: timeboxClassOverrides.itemId }).from(timeboxClassOverrides)
        .where(and(eq(timeboxClassOverrides.kindKey, kindKey), ne(timeboxClassOverrides.itemId, exceptItemId), eq(timeboxClassOverrides.workClass, value)))
      return (limit == null ? query : query.limit(limit)).all().length
    }
    return { focus: count('focus'), fragment: count('fragment') }
  }

  function saveOverride(itemId: string, kindKey: string, workClass: WorkClass, now = Date.now()): void {
    getDb().insert(timeboxClassOverrides).values({ itemId, kindKey, workClass, updatedAt: now })
      .onConflictDoUpdate({ target: timeboxClassOverrides.itemId, set: { kindKey, workClass, updatedAt: now } }).run()
  }

  function readClassCache(itemId: string): { factsDigest: string; workClass: WorkClass | null; decidedAt: number } | null {
    return getDb().select().from(timeboxClassCache).where(eq(timeboxClassCache.itemId, itemId)).get() ?? null
  }

  function writeClassCache(itemId: string, factsDigest: string, workClass: WorkClass | null, now = Date.now()): void {
    getDb().insert(timeboxClassCache).values({ itemId, factsDigest, workClass, decidedAt: now })
      .onConflictDoUpdate({ target: timeboxClassCache.itemId, set: { factsDigest, workClass, decidedAt: now } }).run()
  }

  // ─── Estimate learning ───────────────────────────────────────────────────────

  function recordActual(input: { blockId: string; kindKey: string; estimateMinutes: number; actualMinutes: number; date: string; now?: number }): void {
    const now = input.now ?? Date.now()
    getDb().insert(timeboxActuals).values({ id: `${input.blockId}|${input.kindKey}`, blockId: input.blockId, kindKey: input.kindKey, estimateMinutes: input.estimateMinutes, actualMinutes: input.actualMinutes, date: input.date, recordedAt: now })
      .onConflictDoNothing().run()
  }

  /** Newest first. */
  function recentActuals(kindKey: string, limit = 10): DurationRecord[] {
    return getDb().select().from(timeboxActuals).where(eq(timeboxActuals.kindKey, kindKey)).orderBy(desc(timeboxActuals.recordedAt)).limit(limit).all()
      .map(row => ({ estimateMinutes: row.estimateMinutes, actualMinutes: row.actualMinutes }))
  }

  function insertProposal(row: Omit<StoredProposal, 'status' | 'decidedAt' | 'basis' | 'edit'> & { basis?: ProposalBasis | null; edit?: ProposalEdit | null }): void {
    getDb().insert(timeboxProposals).values({ ...row, basis: row.basis ?? null, edit: row.edit ?? null, status: 'pending', decidedAt: null }).run()
  }

  function readProposal(id: string): StoredProposal | null {
    return getDb().select().from(timeboxProposals).where(eq(timeboxProposals.id, id)).get() ?? null
  }

  function decideProposal(id: string, status: 'applied' | 'discarded', now = Date.now()): boolean {
    return getDb().update(timeboxProposals).set({ status, decidedAt: now }).where(and(eq(timeboxProposals.id, id), eq(timeboxProposals.status, 'pending'))).run().changes === 1
  }

  const toSeries = (row: SeriesRow): StoredSeries => ({
    id: row.id, title: row.title, estimateMinutes: row.estimateMinutes, priority: row.priority, complexity: row.complexity, deadline: row.deadline,
    fixedStart: row.fixedStart, rule: row.rule, startDate: row.startDate, endDate: row.endDate, exceptions: row.exceptions ?? {}, removedAt: row.removedAt
  })

  function readSeries(id: string): StoredSeries | null {
    const row = getDb().select().from(timeboxSeries).where(eq(timeboxSeries.id, id)).get()
    return row ? toSeries(row) : null
  }

  /** Series not removed whose range can still include `date`. */
  function listSeriesFor(date: string): StoredSeries[] {
    return getDb().select().from(timeboxSeries).where(isNull(timeboxSeries.removedAt)).all().map(toSeries)
      .filter(series => series.startDate <= date && (series.endDate === null || series.endDate >= date))
  }

  function fieldsSet(changes: Partial<SeriesFields>) {
    const set: Partial<SeriesRow> = {}
    if (changes.title !== undefined) set.title = changes.title
    if (changes.estimateMinutes !== undefined) set.estimateMinutes = changes.estimateMinutes
    if (changes.priority !== undefined) set.priority = changes.priority
    if (changes.complexity !== undefined) set.complexity = changes.complexity
    if (changes.deadline !== undefined) set.deadline = changes.deadline
    if (changes.fixedStart !== undefined) set.fixedStart = changes.fixedStart
    if (changes.rule !== undefined) set.rule = changes.rule
    return set
  }

  /** Applies series writes; call inside the plan's transaction. */
  function applySeriesOps(ops: readonly SeriesOp[], now = Date.now()): void {
    const db = getDb()
    const previousDay = (date: string) => addDays(date, -1)
    for (const op of ops) {
      if (op.kind === 'create') {
        db.insert(timeboxSeries).values({ id: op.id, ...op.fields, startDate: op.startDate, endDate: null, exceptions: {}, removedAt: null, createdAt: now, updatedAt: now }).run()
        continue
      }
      const series = readSeries(op.seriesId)
      if (!series) continue
      if (op.kind === 'exception') {
        db.update(timeboxSeries).set({ exceptions: { ...series.exceptions, [op.date]: op.exception }, updatedAt: now }).where(eq(timeboxSeries.id, series.id)).run()
      } else if (op.kind === 'update') {
        db.update(timeboxSeries).set({ ...fieldsSet(op.changes), updatedAt: now }).where(eq(timeboxSeries.id, series.id)).run()
      } else if (op.kind === 'remove') {
        db.update(timeboxSeries).set({ removedAt: now, updatedAt: now }).where(eq(timeboxSeries.id, series.id)).run()
      } else {
        db.update(timeboxSeries).set({ endDate: previousDay(op.date), updatedAt: now }).where(eq(timeboxSeries.id, series.id)).run()
        if (op.newSeriesId) {
          const { id: _id, startDate: _start, endDate, exceptions, removedAt: _removed, ...fields } = series
          const later = Object.fromEntries(Object.entries(exceptions).filter(([date]) => date > op.date))
          db.insert(timeboxSeries).values({ id: op.newSeriesId, ...fields, ...fieldsSet(op.changes), startDate: op.date, endDate, exceptions: later, removedAt: null, createdAt: now, updatedAt: now }).run()
        }
      }
    }
  }

  return {
    readTimeboxSettings,
    saveTimeboxSettings,
    listScheduleRules,
    // Planning never consumes text, attribution, or modification history.
    ruleEffects: () => getDb().select({ effect: timeboxScheduleRules.effect }).from(timeboxScheduleRules)
      .orderBy(asc(timeboxScheduleRules.createdAt)).all(),
    writeScheduleRule,
    migrateScheduleRuleAuthors,
    deleteScheduleRule,
    readStoredDay,
    previousStoredDay,
    projectDay,
    writeStoredDay,
    calendarLinks, calendarSnapshot,
    recordCalendarWrite,
    listFocusItems,
    replaceFocusItems,
    addFocusItem,
    removeFocusItem,
    readOverride,
    kindOverrideCounts,
    saveOverride,
    readClassCache,
    writeClassCache,
    recordActual,
    recentActuals,
    insertProposal,
    readProposal,
    decideProposal,
    readSeries,
    listSeriesFor,
    applySeriesOps
  }
}

export type TimeboxStore = ReturnType<typeof createTimeboxStore>
export type { ReplanProposal, ProposalBasis, ProposalEdit, SeriesOp, SeriesException, SeriesFields }
