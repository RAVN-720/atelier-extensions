import { expect, it } from 'vitest'
import { reportStream } from '../src/child'

it('matches a full UTF-8 decode across every boundary including partial characters and trailing whitespace', () => {
  for (const text of ['text\r\n{"line":"字🙂"} \n\uFEFF\n', 'x\n\t \n\n', 'x\ny\n z', '\n \n', 'a\u0085  ']) {
    const bytes = Buffer.from(text)
    for (let i = 0; i <= bytes.length; i++) {
      const stream = reportStream(bytes.length)
      expect(stream.write(bytes.subarray(0, i))).toBe(true)
      expect(stream.write(bytes.subarray(i))).toBe(true)
      expect(stream.finish()).toBe(text.trimEnd().split('\n').at(-1))
    }
  }
})

it('preserves malformed input replacement and lines larger than the scratch buffer', () => {
  const bytes = Buffer.concat([Buffer.from('x\n' + 'a'.repeat(8189) + '🙂界'.repeat(18000)), Buffer.from([0xe2, 0x82])])
  const stream = reportStream(bytes.length)
  stream.write(bytes)
  expect(stream.finish()).toBe(bytes.toString().slice(2))
})

it('counts even discarded diagnostics and refuses an incomplete or oversized report', () => {
  const stream = reportStream(6)
  expect(stream.write(Buffer.from('x\n{}\n'))).toBe(true)
  expect(stream.write(Buffer.from('  '))).toBe(false)
  expect(stream.write(Buffer.from('{}'))).toBe(false)
  expect(stream.finish()).toBeNull()
})
