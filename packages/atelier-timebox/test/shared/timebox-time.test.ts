import { afterEach, describe, expect, it } from 'vitest'
import { activate } from '../../src/index'
import { addDays, instantAt, isTimeboxDate, localDate, minuteOfDay, setTimeZone, timeZone, weekdayOf } from '../../src/shared/timebox-time'

const processZone = Intl.DateTimeFormat().resolvedOptions().timeZone
// A zone other than the process's own, so the helpers cannot pass by reading the process clock.
const zone = processZone === 'America/New_York' ? 'Asia/Tokyo' : 'America/New_York'

afterEach(() => setTimeZone(undefined))

describe('the host time zone', () => {
  it('reads dates and minutes in the set zone and finds the instant of a local minute, across DST', () => {
    setTimeZone('America/New_York')
    expect(timeZone()).toBe('America/New_York')
    const morning = instantAt('2026-11-09', 9 * 60 + 15)
    expect(morning).toBe(Date.UTC(2026, 10, 9, 14, 15))
    // The DST change days: 03:30 after the spring gap, and 01:30 read once in autumn.
    expect(instantAt('2026-03-08', 3 * 60 + 30)).toBe(Date.UTC(2026, 2, 8, 7, 30))
    expect(instantAt('2026-07-01', 23 * 60 + 59)).toBe(Date.UTC(2026, 6, 2, 3, 59))
    for (const [date, minute] of [['2026-11-09', 0], ['2026-11-09', 9 * 60 + 15], ['2026-03-08', 3 * 60 + 30], ['2026-11-01', 12 * 60], ['2026-12-31', 23 * 60 + 59]] as const) {
      const at = instantAt(date, minute)
      expect([localDate(at), minuteOfDay(at)]).toEqual([date, minute])
    }
    expect(localDate(Date.UTC(2026, 10, 10, 3, 0))).toBe('2026-11-09')
  })

  it('differs from the process zone it replaces and goes back to it when unset', () => {
    const at = Date.UTC(2026, 10, 9, 23, 30)
    setTimeZone(zone)
    const zoned = [localDate(at), minuteOfDay(at)]
    expect(instantAt(zoned[0] as string, zoned[1] as number)).toBe(at)
    setTimeZone('Asia/Tokyo')
    expect([localDate(at), minuteOfDay(at)]).toEqual(['2026-11-10', 8 * 60 + 30])
    expect(instantAt('2026-11-10', 0)).toBe(Date.UTC(2026, 10, 9, 15, 0))
    setTimeZone(undefined)
    const local = new Date(at)
    expect(minuteOfDay(at)).toBe(local.getHours() * 60 + local.getMinutes())
    expect(instantAt('2026-11-10', 0)).toBe(new Date(2026, 10, 10).getTime())
    setTimeZone('Not/AZone')
    expect(timeZone()).toBeNull()
  })

  it('keeps calendar math independent of any zone', () => {
    setTimeZone(zone)
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08')
    expect(addDays('2026-11-01', -1)).toBe('2026-10-31')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(weekdayOf('2026-11-09')).toBe(1)
    expect(isTimeboxDate('2026-02-29')).toBe(false)
    expect(isTimeboxDate('2028-02-29')).toBe(true)
  })

  it('takes the zone from the extension context, and leaves the process zone on an older host', () => {
    const registered: Array<[string, { createTimeboxService: unknown }]> = []
    const register = (id: string, implementation: object) => { registered.push([id, implementation as { createTimeboxService: unknown }]) }
    activate({ features: { register }, timeZone: () => zone })
    expect(timeZone()).toBe(zone)
    expect(registered.map(([id]) => id)).toEqual(['timebox'])
    activate({ features: { register } })
    expect(timeZone()).toBeNull()
  })
})
