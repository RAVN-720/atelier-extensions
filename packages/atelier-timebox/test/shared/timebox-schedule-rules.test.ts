// @vitest-environment node
import { describe,expect,it } from 'vitest'
import type { ScheduleRuleEffect } from '../../src/shared/contracts/timebox'
import { checkScheduleRule,ruleHolding,ruleSummary } from '../../src/shared/timebox-schedule-rules'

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
