// @vitest-environment node
import { describe,expect,it } from 'vitest'
import { parseDuration,parseTimeboxReport } from '../../src/shared/timebox-rules'

describe('parseTimeboxReport', () => {
  it.each([
  ['晚 20 分', { kind: 'delay', minutes: 20 }],
  ['遲到１５分鐘', { kind: 'delay', minutes: 15 }],
  ['還需要一個半小時', { kind: 'extend', minutes: 90 }],
  ['臨時要開會 30 分', { kind: 'insert', minutes: 30, title: '開會' }]
])('%s', (text, expected) => {
    expect(parseTimeboxReport(text)).toEqual(expected)
  })

  it.each([
  ''
])('leaves %s to Jev', text => {
    expect(parseTimeboxReport(text)).toBeNull()
  })
})

describe('parseDuration', () => {
  it.each([
  ['20分', 20],
  ['十五分', 15],
  ['等一下', null]
])('%s → %s', (text, minutes) => expect(parseDuration(text)).toBe(minutes))
})

it('preserves half hours, command precedence, title limits and fallback boundaries', () => {
  expect(parseDuration('2.5HRS 兩分')).toBe(152)
  expect(parseDuration('五分鐘Min')).toBe(5)
  expect(parseDuration('60months')).toBeNull()
  expect(parseTimeboxReport('來不及做完，臨時要多一件 30 分')).toEqual({ kind: 'cantFinish' })
  expect(parseTimeboxReport('遲到 481 分鐘')).toBeNull()
  expect(parseTimeboxReport('加個 30m：甲:乙')).toEqual({ kind: 'insert', minutes: 30, title: '甲:乙' })
  const long = '甲'.repeat(119) + '🪁' + '乙'.repeat(5000)
  expect(parseTimeboxReport('插入半個小時：' + long)).toEqual({ kind: 'insert', minutes: 30, title: long.slice(0, 120) })
})
