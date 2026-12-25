import { describe, expect, it } from 'vitest'
import { drawInspirationChore, inspirationChoreById, inspirationTicker, INSPIRATION_CHORES } from './Round'

const first = INSPIRATION_CHORES[0]
const last = INSPIRATION_CHORES[INSPIRATION_CHORES.length - 1]

describe('inspiration pool', () => {

  it('resolves a chore by its stable id and rejects an unknown one', () => {
    expect(inspirationChoreById('quick-0')).toBe(first)
    expect(inspirationChoreById('nope')).toBeUndefined()
  })
})

describe('drawInspirationChore', () => {

  it('matches filtered ranks including duplicates, unknown IDs and a full reset', () => {
    const ids = INSPIRATION_CHORES.map(card => card.id)
    for (const excluded of [[], [first.id, first.id, 'missing', last.id], ...ids.map(id => [id]), ids]) {
      const kept = INSPIRATION_CHORES.filter(card => !excluded.includes(card.id))
      const all = kept.length ? kept : INSPIRATION_CHORES
      all.forEach((card, rank) => expect(drawInspirationChore(() => (rank + 0.5) / all.length, excluded)).toBe(card))
    }
    expect(drawInspirationChore(() => -1)).toBe(first)
    expect(drawInspirationChore(() => 1)).toBe(last)
    expect(inspirationTicker(() => 0, 32, first.id).at(-1)).not.toBe(first)
  })

  it('never puts the same label on two neighbouring ticker frames', () => {
    let seed = 3
    const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 }
    const frames = inspirationTicker(random, 40)
    expect(frames).toHaveLength(40)
    frames.forEach((chore, index) => {
      if (index > 0) expect(chore.id).not.toBe(frames[index - 1].id)
    })
  })

})
