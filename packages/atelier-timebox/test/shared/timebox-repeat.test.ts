// @vitest-environment node
import { describe,expect,it } from 'vitest'
import type { RepeatRule } from '../../src/shared/contracts/timebox'
import { checkRepeatRule,occursOn,remainingRule,repeatLabel,nextOccurrence,occurrencesThrough,REPEAT_HORIZON_DAYS } from '../../src/shared/timebox-rules'
import { addDays } from '../../src/shared/timebox-time'

const never = { kind: 'never' } as const
/** Dates in [from, from + days) the rule falls on. */
const dates = (rule: RepeatRule, start: string, from: string, days: number) =>
  Array.from({ length: days }, (_, offset) => addDays(from, offset)).filter(date => occursOn(rule, start, date))

describe('occursOn', () => {
  // 2026-11-09 is a Monday.
  it('daily, every N days, never before the start', () => {
    expect(dates({ freq: 'daily', interval: 1, ends: never }, '2026-11-09', '2026-11-08', 4)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11'])
    expect(dates({ freq: 'daily', interval: 3, ends: never }, '2026-11-09', '2026-11-09', 10)).toEqual(['2026-11-09', '2026-11-12', '2026-11-15', '2026-11-18'])
  })

  it('weekly on chosen weekdays, every N weeks counted Monday to Sunday', () => {
    expect(dates({ freq: 'weekly', interval: 1, weekdays: [1, 3, 5], ends: never }, '2026-11-09', '2026-11-09', 7)).toEqual(['2026-11-09', '2026-11-11', '2026-11-13'])
    expect(dates({ freq: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5], ends: never }, '2026-11-09', '2026-11-14', 3)).toEqual(['2026-11-16'])
    // Started on a Wednesday, every 2 weeks on Monday and Wednesday: the Monday of the first week is before the start.
    expect(dates({ freq: 'weekly', interval: 2, weekdays: [1, 3], ends: never }, '2026-11-11', '2026-11-09', 21)).toEqual(['2026-11-11', '2026-11-23', '2026-11-25'])
  })

  it('monthly on a day, skipping months without it', () => {
    const rule: RepeatRule = { freq: 'monthly', interval: 1, monthDay: 31, ends: never }
    const hits = ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'].filter(date => occursOn(rule, '2026-12-01', date))
    expect(hits).toEqual(['2026-12-31', '2027-01-31', '2027-03-31'])
    expect(occursOn({ freq: 'monthly', interval: 2, monthDay: 9, ends: never }, '2026-11-09', '2026-12-09')).toBe(false)
    expect(occursOn({ freq: 'monthly', interval: 2, monthDay: 9, ends: never }, '2026-11-09', '2027-01-09')).toBe(true)
  })

  it('ends on a date or after N occurrences', () => {
    expect(dates({ freq: 'daily', interval: 1, ends: { kind: 'on', date: '2026-11-11' } }, '2026-11-09', '2026-11-09', 5)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11'])
    expect(dates({ freq: 'weekly', interval: 1, weekdays: [1, 5], ends: { kind: 'after', count: 3 } }, '2026-11-09', '2026-11-09', 21)).toEqual(['2026-11-09', '2026-11-13', '2026-11-16'])
  })
})

describe('nextOccurrence and splits', () => {

  it('a 這次和之後 split keeps the remaining count', () => {
    const rule: RepeatRule = { freq: 'daily', interval: 1, ends: { kind: 'after', count: 10 } }
    expect(remainingRule(rule, '2026-11-09', '2026-11-12').ends).toEqual({ kind: 'after', count: 7 })
    expect(remainingRule({ ...rule, ends: never }, '2026-11-09', '2026-11-12').ends).toEqual(never)
  })
})

describe('labels and validation', () => {
  it.each<[RepeatRule, string]>([
  [{ freq: 'daily', interval: 2, ends: never }, '每 2 天']
])('%o → %s', (rule, label) => expect(repeatLabel(rule)).toBe(label))

  it('rejects malformed rules', () => {
    expect(() => checkRepeatRule({ freq: 'weekly', interval: 1, weekdays: [], ends: never }, '2026-11-09')).toThrow('星期幾')
    expect(() => checkRepeatRule({ freq: 'monthly', interval: 1, ends: never }, '2026-11-09')).toThrow('1–31')
    expect(() => checkRepeatRule({ freq: 'daily', interval: 0, ends: never }, '2026-11-09')).toThrow('間隔')
    expect(() => checkRepeatRule({ freq: 'daily', interval: 1, ends: { kind: 'on', date: '2026-11-01' } }, '2026-11-09')).toThrow('結束日期')
    expect(checkRepeatRule({ freq: 'weekly', interval: 1, weekdays: [5, 1, 1], ends: never, extra: 1 }, '2026-11-09')).toEqual({ freq: 'weekly', interval: 1, weekdays: [1, 5], ends: never })
  })
})

it('jumps across distant weekdays and respects the original count limit after a split', () => {
  const rule: RepeatRule = { freq: 'weekly', interval: 2, weekdays: [1, 3], ends: never }
  expect(nextOccurrence(rule, '2026-11-11', '2026-11-12')).toBe('2026-11-23')
  expect(nextOccurrence({ ...rule, ends: { kind: 'after', count: 1 } }, '2026-11-11', '2026-11-12')).toBeNull()
  expect(occurrencesThrough({ freq: 'daily', interval: 1, ends: never }, '2020-01-01', '2100-01-01')).toBe(REPEAT_HORIZON_DAYS + 1)
  expect(nextOccurrence({ freq: 'monthly', interval: 12, monthDay: 29, ends: never }, '2024-02-29', '2024-03-01')).toBe('2028-02-29')
})
