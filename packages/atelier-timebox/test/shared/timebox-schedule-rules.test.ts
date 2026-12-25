// @vitest-environment node
import { describe,expect,it } from 'vitest'
import type { ScheduleRuleEffect } from '../../src/shared/contracts/timebox'
import { ruleHolding, scheduleForDate } from '../../src/shared/timebox-rules'
import { checkScheduleRule, ruleSummary, weekdaysLabel } from '../../src/shared/timebox-time'

const weekdaysOnly: ScheduleRuleEffect = { kind: 'projectDays', projectIds: ['shop'], weekdays: [1, 2, 3, 4, 5] }

describe('ruleHolding', () => {
  // 2026-11-08 is a Sunday, 2026-11-09 a Monday.
  const rules = [{ id: 'note', effect: null }, { id: 'work', effect: weekdaysOnly }]

  it.each([
  ['restricted project on a day it is not allowed', 'shop', '2026-11-08', 'work'],
  ['work without a project', null, '2026-11-08', null]
])('%s', (_case, projectId, date, held) => {
    expect(ruleHolding(rules, projectId, date)?.id ?? null).toBe(held)
  })
})

describe('checkScheduleRule', () => {
  const known = new Set(['shop', 'trip'])

  it('keeps a sentence without an effect as recorded only', () => {
    expect(checkScheduleRule({ text: '  週末想試新東西 ', effect: null }, known)).toEqual({ text: '週末想試新東西', effect: null })
  })

  it('cleans duplicate days into week order', () => {
    expect(checkScheduleRule({ text: 'Shop 只在平日', effect: { kind: 'projectDays', projectIds: ['shop', 'shop'], weekdays: [5, 1, 0, 1] } }, known).effect)
      .toEqual({ kind: 'projectDays', projectIds: ['shop'], weekdays: [1, 5, 0] })
  })

  it.each([
  ['unknown project', { text: 'x', effect: { kind: 'projectDays', projectIds: ['gone'], weekdays: [1] } }],
  ['unknown kind', { text: 'x', effect: { kind: 'other' } }]
])('refuses %s', (_case, input) => {
    expect(() => checkScheduleRule(input, known)).toThrow()
  })
})

describe('ruleSummary', () => {
  it('names the projects and days, or says it is recorded only', () => {
    expect(ruleSummary(weekdaysOnly, new Map([['shop', 'Shop']]))).toBe('Shop 只排在週一到週五')
    expect(ruleSummary(null, new Map())).toBe('只記錄，排程還不會照做')
  })

})

it('preserves the first blocking rule per project across repeated reads', () => {
  const a = { effect: weekdaysOnly }
  const b = { effect: { ...weekdaysOnly, projectIds: ['shop', 'trip'] } }
  const held = scheduleForDate([a, b], '2026-11-08')
  expect(held('trip')).toBe(b)
  expect(held('shop')).toBe(a)
  expect(held(null)).toBeNull()
  expect(held('unrelated')).toBeNull()
  expect(scheduleForDate([a, b], '2026-11-09')('shop')).toBeNull()
})

it('validates every choice, returning independent Monday-first copies', () => {
  const known = new Set(['shop'])
  const days = [1, 2, 3, 4, 5, 6, 0] as const
  for (let mask = 0; mask < 128; mask++) {
    const selected = days.filter(d => mask & (1 << d))
    const input = { text: 'days', effect: { ...weekdaysOnly, weekdays: [...selected, ...selected].reverse() } }
    const read = () => checkScheduleRule(input, known)
    if (!mask || mask === 127) expect(read).toThrow()
    else {
      const clean = read().effect!.weekdays
      expect(clean).toEqual(selected)
      clean.pop()
      expect(read().effect!.weekdays).toEqual(selected)
    }
  }
  expect(weekdaysLabel([0, 6, 5])).toBe('週五到週日')
  expect(weekdaysLabel([0, 6, 1])).toBe('週一、六、日')
  for (const bad of [1.5, true, '2', -1, 7, Infinity, NaN, null]) {
    expect(() => checkScheduleRule({ text: 'days', effect: { ...weekdaysOnly, weekdays: [1, bad] } }, known)).toThrow('要選至少一天。')
  }
})
