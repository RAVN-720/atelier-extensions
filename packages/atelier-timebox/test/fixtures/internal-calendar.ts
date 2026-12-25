import { and, eq, isNotNull } from 'drizzle-orm'
import { getDb } from './database'
import { events } from './database'
import type { CalendarBusyEvent as BusyEvent, CalendarBlockWrite, CalendarSource as TimeboxCalendarSource } from '../../src/main/calendar-contract'

/** Internal events Atelier writes carry this id prefix, so they are never read back as meetings. */
export const INTERNAL_BLOCK_PREFIX = 'timebox-'
const internalNote = (kind: CalendarBlockWrite['kind']) => `Atelier 時間盒（${kind === 'focus' ? '專注工作' : '零碎工作'}）`

export const internalCalendarSource: TimeboxCalendarSource = {
  kind: 'internal',
  async busyEvents(date: string): Promise<BusyEvent[]> {
    return getDb().select().from(events).where(and(eq(events.date, date), isNotNull(events.startMinute))).all()
      .filter(row => !row.id.startsWith(INTERNAL_BLOCK_PREFIX) && (row.durationMinutes ?? 0) > 0)
      .map(row => ({ id: row.id, title: row.title, start: row.startMinute!, end: Math.min(24 * 60, row.startMinute! + row.durationMinutes!) }))
      .sort((a, b) => a.start - b.start)
  },
  async createBlock(block) {
    const id = `${INTERNAL_BLOCK_PREFIX}${block.blockId}`
    const now = Date.now()
    const values = { title: block.title, date: block.date, startMinute: block.start, durationMinutes: block.end - block.start, notes: block.description ?? internalNote(block.kind), color: block.kind === 'focus' ? 'lilac' : 'sky', updatedAt: now }
    getDb().insert(events).values({ id, ...values, createdAt: now }).onConflictDoUpdate({ target: events.id, set: values }).run()
    return id
  },
  async updateBlock(eventId, block) {
    getDb().update(events).set({ title: block.title, date: block.date, startMinute: block.start, durationMinutes: block.end - block.start, updatedAt: Date.now() }).where(eq(events.id, eventId)).run()
  },
  async removeBlock(eventId) {
    getDb().delete(events).where(eq(events.id, eventId)).run()
  }
}
