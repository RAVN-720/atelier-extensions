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

it('keeps equal copies ambiguous across partial tiles and byte boundaries', () => {
  for (let n = 1; n <= 33; n++) {
    const text = Array<string>(n).fill('repeat')
    expect(align(text, [...text])).toEqual(text.map((_, i) => i))
    expect(align(text, [...text, 'repeat'])).toEqual(text.map(() => 'unsure'))
    expect(align([...text, 'repeat'], text)).toEqual(Array(n + 1).fill('unsure'))
  }
})

it('preserves trimmed edges and considers the unmatched duplicate gone when the new middle is empty', () => {
  const same = Array<string>(1500).fill('repeat')
  expect(align([...same, 'repeat'], same)).toEqual([...same.map((_, i) => i), 'gone'])
  expect(align(['left', ...same], ['right', ...same])).toEqual(['gone', ...same.map((_, i) => i + 1)])
})

it('tracks moved unique sentences outside the comparison budget', () => {
  const input = Array.from({ length: 3000 }, (_, i) => String(i))
  expect(align(input, [...input].reverse())).toEqual(input.map((_, i) => input.length - 1 - i))
})
