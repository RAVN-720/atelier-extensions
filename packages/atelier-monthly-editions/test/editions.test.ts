import { describe, expect, it } from 'vitest'
import { resolve } from '../dist/index.cjs'
import months from '../view/months.json'
describe('monthly edition policy', () => {
  it('owns all twelve palettes and their voices', () => { const value = resolve({ calendarMonth: 9, pinned: null }); expect(value.month).toBe(9); expect(value.editions[9].name).toBe('陶火'); expect(value.editions).toHaveLength(12); expect(value.editions[9].chime).toEqual([523.25, 698.46, 880]) })
  it.each([[null, 9], ['11', 11], ['0011', 11], ['000', 0], ['00012', 9], ['', 9], ['1\n', 9], ['１１', 9], ['0', 0], ['-1', 9], ['12', 9], [' 3', 9], ['1.5', 9]])('resolves legacy pin %s without rewriting it', (pinned, expected) => { expect(resolve({ calendarMonth: 9, pinned }).month).toBe(expected) })
  it('keeps settings labels in calendar order without copying the chimes', () => {
    const { editions, labels } = resolve({ calendarMonth: 9, pinned: null })
    expect(months).toEqual(editions.map(({ name, style }) => ({ name, label: labels[style as keyof typeof labels] })))
    for (let i = 0; i < 12; ++i) {
      expect(resolve({ calendarMonth: 7, pinned: String(i) })).toMatchObject({ month: i, pinned: i })
    }
  })
})
