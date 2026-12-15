import { expect, it } from 'vitest'
import { scriptTimeout } from '../src/monitors'

it('uses zero for unlimited watches only on capable hosts', () => {
  const legacy = { timeoutMinutes: 360 }
  const current = { minTimeoutMinutes: 0, timeoutMinutes: Number.MAX_SAFE_INTEGER }
  expect(scriptTimeout(360, legacy, Error)).toBe(360)
  for (const value of [0, 361]) expect(() => scriptTimeout(value, legacy, Error)).toThrow('1 to 360')
  for (const value of [0, 360, 361, 1440]) expect(scriptTimeout(value, current, Error)).toBe(value)
  for (const value of [-1, 0.5, '0', null, undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => scriptTimeout(value, current, Error)).toThrow('script.timeoutMinutes')
  }
})
