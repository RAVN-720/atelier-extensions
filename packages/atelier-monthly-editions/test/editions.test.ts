import { describe, expect, it } from 'vitest'
import { resolve } from '../src/index'
import { EDITION_CHIMES } from '../src/chimes'
describe('monthly edition policy', () => {
  it('owns all twelve palettes and their voices', () => { const value = resolve({ calendarMonth: 9, pinned: null }); expect(value.month).toBe(9); expect(value.editions[9].name).toBe('陶火'); expect(value.editions).toHaveLength(12); expect(value.editions[9].chime).toEqual(EDITION_CHIMES[9]) })
  it.each([[null, 9], ['11', 11], ['0', 0], ['-1', 9], ['12', 9], [' 3', 9], ['1.5', 9]])('resolves legacy pin %s without rewriting it', (pinned, expected) => { expect(resolve({ calendarMonth: 9, pinned }).month).toBe(expected) })
})
