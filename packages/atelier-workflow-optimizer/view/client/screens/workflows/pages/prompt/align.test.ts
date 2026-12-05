import { expect, it } from 'vitest'
import { align } from './align'

const of = (text: string) => text.split(' ')
it.each([
  ['a b c', 'a c', [0, 'gone', 1]],
  ['a b c', 'c a b', [1, 2, 0]],
  ['r a b r', 'a b r', ['gone', 0, 1, 2]],
  ['r a r b', 'b z r a r', [2, 3, 4, 0]],
  ['r a r', 'r a', [0, 1, 'gone']]
] as const)('%s → %s', (before, after, spots) => expect(align(of(before), of(after))).toEqual(spots))
