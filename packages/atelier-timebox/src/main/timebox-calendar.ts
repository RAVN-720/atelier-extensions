import type { CalendarBusyEvent as BusyEvent, CalendarBlockWrite, CalendarSource as TimeboxCalendarSource } from './calendar-contract'
import { minuteOfDay } from '../shared/timebox-time'

import type { TimeboxHost } from './host'
import type { TimeboxStore } from './timebox-store'

export function createTimeboxCalendar(host: TimeboxHost, store: TimeboxStore) {
  const { calendarProvider, calendarProviderIds, internalCalendarSource, logErrorBestEffort } = host
  const { calendarLinks, recordCalendarWrite, readStoredDay } = store
  const internalNote = (kind: CalendarBlockWrite['kind']) => `Atelier 時間盒（${kind === 'focus' ? '專注工作' : '零碎工作'}）`

  /** Provider IDs are sorted, so registry load order never determines the default. */
  function timeboxCalendarSource(): TimeboxCalendarSource {
    for (const id of calendarProviderIds()) {
      const source = sourceOfKind(id)
      if (source) return source
    }
    return internalCalendarSource
  }

  function sourceOfKind(kind: string | null): TimeboxCalendarSource | null {
    if (!kind) return null
    if (kind === 'internal') return internalCalendarSource
    try {
      const source = calendarProvider(kind)?.source()
      return source?.kind === kind ? source : null
    } catch {
      logErrorBestEffort(`[timebox] Calendar source ${kind} is unavailable.`)
      return null
    }
  }

  /** The user's meetings for a date. A connected calendar that cannot be read falls back to the internal one, with a warning. */
  async function readBusyEvents(date: string): Promise<{ events: BusyEvent[]; source: string; warning: string | null }> {
    const source = timeboxCalendarSource()
    try {
      return { events: await source.busyEvents(date), source: source.kind, warning: null }
    } catch (error) {
      if (source.kind === 'internal') throw error
      const label = source.displayName ?? '外部日曆'
      const message = error instanceof Error ? `：${error.message}` : '。'
      return { events: await internalCalendarSource.busyEvents(date), source: 'internal', warning: `讀不到${label}，先用 Atelier 內建日曆${message}` }
    }
  }

  const partTitle = (row: { title: string; partIndex: number | null; partCount: number | null }) => row.partIndex && row.partCount ? `${row.title} ${row.partIndex}/${row.partCount}` : row.title

  /** Brings the calendar in line with the stored plan: create, update, or remove each Atelier block's event. */
  async function syncDay(date: string): Promise<boolean> {
    const defaultSource = timeboxCalendarSource()
    const day = readStoredDay(date)
    const finished = new Map((day?.blocks ?? []).map(block => [block.id, block.finishedAt]))
    let changed = false
    for (const link of calendarLinks(date)) {
      try {
        const existing = link.calendarEventId
          ? (link.calendarSource === defaultSource.kind ? defaultSource : sourceOfKind(link.calendarSource))
          : null
        // Preserve a link until its original provider is available. Only move blocks off the internal calendar.
        if (link.calendarEventId && !existing) continue
        const writer = existing && existing.kind !== 'internal' ? existing : defaultSource
        if (link.removed || (existing && existing.kind !== writer.kind)) {
          if (link.calendarEventId && existing) {
            await existing.removeBlock(link.calendarEventId)
            recordCalendarWrite(link.id, { eventId: null, source: null, written: null }); changed = true
          }
          if (link.removed) continue
        }
        const finishedAt = finished.get(link.id) ?? null
        const end = finishedAt ? Math.max(link.start + 1, Math.min(link.end, minuteOfDay(finishedAt))) : link.end
        const write: CalendarBlockWrite = { blockId: link.id, date, kind: link.kind as 'focus' | 'fragment', title: partTitle(link), start: link.start, end, description: internalNote(link.kind as 'focus' | 'fragment') }
        const signature = `${write.start}-${write.end} ${write.title}`
        const current = calendarLinks(date).find(row => row.id === link.id)!
        if (current.calendarEventId && current.calendarSource === writer.kind) {
          if (current.calendarWritten === signature) continue
          if (await writer.updateBlock(current.calendarEventId, write) !== 'not_found') {
            recordCalendarWrite(link.id, { eventId: current.calendarEventId, source: writer.kind, written: signature }); changed = true
            continue
          }
        }
        recordCalendarWrite(link.id, { eventId: await writer.createBlock(write), source: writer.kind, written: signature }); changed = true
      } catch (error) {
        logErrorBestEffort(`[timebox] Calendar sync failed for block ${link.id}:`, error instanceof Error ? error.message : String(error))
      }
    }
    return changed
  }

  const syncs = new Map<string, Promise<void>>()

  /** Queue a calendar sync for a date; serialized per date, never rejects. */
  function scheduleCalendarSync(date: string): Promise<void> {
    const previous = syncs.get(date) ?? Promise.resolve()
    const next = previous.then(async () => {
      try { if (await syncDay(date)) host.announce(date) }
      catch (error) { logErrorBestEffort('[timebox] Calendar sync failed:', error instanceof Error ? error.message : String(error)) }
    })
    syncs.set(date, next)
    void next.finally(() => { if (syncs.get(date) === next) syncs.delete(date) })
    return next
  }

  return {
    timeboxCalendarSource,
    readBusyEvents,
    scheduleCalendarSync
  }
}

export type TimeboxCalendar = ReturnType<typeof createTimeboxCalendar>
