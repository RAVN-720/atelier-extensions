import { describe,expect,it } from 'vitest'
import {
inspirationChoreById,
inspirationTicker,INSPIRATION_CHORES
} from './pool'

const first = INSPIRATION_CHORES[0]
const last = INSPIRATION_CHORES[INSPIRATION_CHORES.length - 1]

describe('inspiration pool', () => {

  it('resolves a chore by its stable id and rejects an unknown one', () => {
    expect(inspirationChoreById('quick-0')).toBe(first)
    expect(inspirationChoreById('nope')).toBeUndefined()
  })
})

describe('drawInspirationChore', () => {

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
