// @vitest-environment node
import { expect, it } from 'vitest'
import { calendarHour, calendarRange, calendarTime, clock, clockRange, staleness } from './timebox-format'

const HOUR = 3_600_000, DAY = 24 * HOUR

it('formats times of day for the phone axis and the calendar gutter', () => {
  expect(clock(570)).toBe('09:30')
  expect(clockRange(640, 730)).toBe('10:40–12:10')
  expect([9, 12, 13, 18].map(calendarHour)).toEqual(['上午9點', '中午12點', '下午1點', '下午6點'])
  expect(calendarTime(640)).toBe('上午10:40')
  expect(calendarRange(640, 730)).toBe('上午10:40 – 中午12:10')
  // A repeated period is dropped, as Google Calendar does.
  expect(calendarRange(790, 820)).toBe('下午1:10 – 1:40')
  expect(calendarRange(600, 630)).toBe('上午10:00 – 10:30')
})

it('marks staleness: plain under a day, a light chip for 1–2 days, a strong chip from 3 days', () => {
  const now = Date.UTC(2026, 10, 9, 4)
  expect(staleness(now - 20 * 60_000, now)).toEqual({ tone: 'plain', label: '等你 20 分' })
  expect(staleness(now - 12 * HOUR, now)).toEqual({ tone: 'plain', label: '等你 12 小時' })
  expect(staleness(now - DAY - HOUR, now)).toEqual({ tone: 'light', label: '等你 1 天' })
  expect(staleness(now - 2 * DAY - HOUR, now)).toEqual({ tone: 'light', label: '等你 2 天' })
  expect(staleness(now - 4 * DAY, now)).toEqual({ tone: 'strong', label: '擱置 4 天' })
})
