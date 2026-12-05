import { describe, expect, it } from 'vitest'
import { emptyInspirationState, endOfLocalDay, localDayKey, normalizeInspirationState } from './state'

const NOW = new Date('2026-09-06T14:30:00').getTime()

describe('inspiration state', () => {
  it('falls back for missing and partially written values', () => {
    expect(normalizeInspirationState(null, NOW)).toEqual(emptyInspirationState(NOW))
    expect(normalizeInspirationState('not a state', NOW)).toEqual(emptyInspirationState(NOW))
    expect(normalizeInspirationState([], NOW).hiddenUntil).toBe(0)
    expect(normalizeInspirationState({ hiddenUntil: 'soon' }, NOW).hiddenUntil).toBe(0)
  })

  it('keeps today’s counter and drops yesterday’s', () => {
    const today = { hiddenUntil: NOW + 1000, doneDayKey: localDayKey(NOW), doneCount: 3 }
    expect(normalizeInspirationState(today, NOW)).toEqual(today)
    expect(normalizeInspirationState({ ...today, doneDayKey: '2026-09-05' }, NOW)).toEqual({ ...today, doneCount: 0 })
  })

  it('snoozes to the next local midnight', () => {
    expect(endOfLocalDay(NOW)).toBe(new Date('2026-09-07T00:00:00').getTime())
  })
})
