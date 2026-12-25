import { expect, it } from 'vitest'
import { pageLocale, pageMessages } from '../view/client/screens/workflows/pages/messages'

it('keeps every combination of counts in the reader’s language', () => {
  for (const [locale, sep, fields] of [
    ['zh-Hant', '，', ['2 項照你的決定', '3 項自動', '4 項要你決定']],
    ['en-US', ', ', ['2 as you decided', '3 automatic', '4 for you to decide']]
  ] as const) {
    const messages = pageMessages([locale])
    for (let mask = 0; mask < 8; mask++) {
      const counts = { mine: mask & 1 ? 2 : 0, automatic: mask & 2 ? 3 : 0, waiting: mask & 4 ? 4 : 0 }
      expect(messages.plan(counts)).toBe(fields.filter((_, i) => mask & (1 << i)).join(sep))
    }
  }
})

it('keeps literal inserted values, language fallback, null scores and quote limits', () => {
  expect(pageLocale([])).toBe('zh-Hant')
  const en = pageMessages(['en-GB'])
  const zh = pageMessages(['zh-TW'])
  expect(pageMessages(['en'])).toBe(en)
  expect(en.skillLabel('a{0}$&', null)).toBe('a{0}$&')
  expect(en.rescue('{1}', '$1', 'ask')).toBe('"{1}": $1')
  expect(zh.boundBy(['a', 'b'])).toBe('a、b綁定')
  expect(en.apply(null, 5)).toBe('Apply')
  expect(zh.apply(3, 5)).toBe('套用（3 → 5）')
  expect(en.dropped('A', 'a'.repeat(49), 'why')).toBe('A of "' + 'a'.repeat(48) + '…" was not kept: why')
  expect(zh.dropped('A', 'b'.repeat(28), 'why')).toBe('「' + 'b'.repeat(28) + '」的A沒有留下：why')
})
