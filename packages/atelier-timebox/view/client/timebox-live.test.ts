import { expect, it } from 'vitest'
import type { DayPlan, TimeboxNow } from '../../src/shared/contracts/timebox'
import { createTimeboxMock, type TimeboxScenario } from './timebox-mock'
import { liveNow, nextBoundary, overlapColumns, placeBlocks, type PlacedBlock } from './timebox-live'
import { minuteOfDay } from './timebox-format'

const MINUTE = 60_000
async function read(scenario: TimeboxScenario) {
  const mock = createTimeboxMock({ scenario, realNow: () => 0 })
  const now = await mock.call('timebox.now') as TimeboxNow
  const plan = await mock.call('timebox.day', { date: '2026-11-09' }) as DayPlan | null
  return { mock, now, plan }
}

it('runs the focus countdown forward between reads: focus → 剩 5 分 → 時間到 → 超時', async () => {
  const { now } = await read('focus')
  expect(liveNow(now, now.at)).toMatchObject({ state: 'focus', minutesLeft: 33 })
  expect(liveNow(now, now.at + 28 * MINUTE)).toMatchObject({ state: 'headsUp', minutesLeft: 5 })
  expect(liveNow(now, now.at + 33 * MINUTE)).toMatchObject({ state: 'timeUp', minutesLeft: 0, overrunMinutes: null })
  // 時間到 lasts two minutes past the end, as on the host.
  expect(liveNow(now, now.at + 34.5 * MINUTE).state).toBe('timeUp')
  expect(liveNow(now, now.at + 35 * MINUTE)).toMatchObject({ state: 'overrun', overrunMinutes: 2 })
  expect(liveNow(now, now.at + 41 * MINUTE)).toMatchObject({ state: 'overrun', overrunMinutes: 8 })
})

it('changes countdown phase on the exact millisecond', async () => {
  const { now } = await read('focus')
  for (const [elapsed, before, after] of [[28, 'focus', 'headsUp'], [33, 'headsUp', 'timeUp'], [35, 'timeUp', 'overrun']] as const) {
    const at = now.at + elapsed * MINUTE
    expect([-1, 0, 1].map(offset => liveNow(now, at + offset).state)).toEqual([before, after, after])
  }
})

it('never steps back from what the host said', async () => {
  const { now } = await read('overrun')
  expect(liveNow(now, now.at)).toMatchObject({ state: 'overrun', overrunMinutes: 8 })
  // A stale local clock behind the host still shows the host's overrun.
  expect(liveNow(now, now.at - 20 * MINUTE).state).toBe('overrun')
})

it('counts a fragment block down and asks again at block boundaries', async () => {
  const fragment = (await read('fragment')).now
  expect(liveNow(fragment, fragment.at + 2 * MINUTE).minutesLeft).toBe(20)
  expect(nextBoundary(fragment, fragment.at)).toBe(Math.round((fragment.at + 22 * MINUTE) / 1000) * 1000)
  const free = (await read('free')).now
  expect(minuteOfDay(nextBoundary(free, free.at)!)).toBeCloseTo(13 * 60 + 10, 1)
  const early = (await read('earlyDone')).now
  expect(minuteOfDay(nextBoundary(early, early.at)!)).toBeCloseTo(16 * 60 + 20, 1)
})

it('draws an early finish where it ended and leaves the freed gap to the user', async () => {
  const { now, plan } = await read('earlyDone')
  const placed = placeBlocks(plan!, minuteOfDay(now.at))
  const film = placed.find(entry => entry.block.title === '短片試拍' && entry.block.part?.index === 1)!
  expect([film.start, film.end]).toEqual([15 * 60 + 10, 15 * 60 + 50])
  const freed = placed.filter(entry => entry.freed)
  expect(freed.map(entry => [entry.start, entry.end])).toEqual([[15 * 60 + 50, 16 * 60 + 20]])
  // Past free time is not drawn; the evening gap is.
  expect(placed.filter(entry => entry.block.kind === 'free' && !entry.freed).map(entry => entry.start)).toEqual([18 * 60])
})

it('puts overlapping blocks side by side; blocks that only touch, and free time, keep the full width', () => {
  const entry = (id: string, start: number, end: number, kind: 'focus' | 'meeting' | 'free' = 'focus'): PlacedBlock => ({
    block: { id, kind, title: id, start, end, status: 'past', part: null, focusItemId: null, fragmentIds: [], oldestWaitingSince: null, calendarEventId: null,
      fixed: false, finishedAt: null, earlyMinutes: null, extendedMinutes: null }, start, end, freed: false })
  const columns = overlapColumns([
    entry('fragments', 570, 595), entry('writing', 570, 615), entry('standup', 600, 630, 'meeting'),
    entry('touching', 630, 660), entry('gap', 560, 700, 'free'), entry('alone', 720, 780)
  ])
  expect(Object.fromEntries(columns)).toEqual({
    writing: { index: 0, count: 2 }, fragments: { index: 1, count: 2 }, standup: { index: 1, count: 2 }
  })
  const three = overlapColumns([entry('a', 0, 60), entry('b', 10, 50), entry('c', 20, 40)])
  expect([...three.values()].map(column => column.count)).toEqual([3, 3, 3])
})
