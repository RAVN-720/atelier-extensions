// @vitest-environment node
import { describe,expect,it } from 'vitest'
import { parseDuration,parseTimeboxReport } from '../../src/shared/timebox-report'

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
