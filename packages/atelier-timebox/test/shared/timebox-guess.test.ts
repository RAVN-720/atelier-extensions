// @vitest-environment node
import { describe,expect,it } from 'vitest'
import type { NewItem } from '../../src/shared/contracts/timebox'
import { guessNewItem,NEW_ITEM_DEFAULTS } from '../../src/shared/timebox-guess'

/** 2026-11-09 is a Monday. */
const DATE = '2026-11-09'
const guess = (text: string) => guessNewItem(text, { date: DATE })
const never = { kind: 'never' } as const

describe('guessNewItem', () => {
  it.each<[string, Partial<NewItem>, string[]]>([
  ['整理客戶提案，5 點前寄出', { title: '整理客戶提案', deadline: { kind: 'time', minute: 17 * 60 } }, ['title', 'deadline']],
  ['寫週報 30 分鐘', { title: '寫週報', estimateMinutes: 30 }, ['title', 'estimateMinutes']],
  ['回客戶電話 中午前', { title: '回客戶電話', deadline: { kind: 'time', minute: 720 } }, ['title', 'deadline']],
  ['整理照片，不急', { title: '整理照片', priority: 'low' }, ['title', 'priority']],
  ['冥想 15 分，每天', { title: '冥想', estimateMinutes: 15, repeat: { freq: 'daily', interval: 1, ends: never } }, ['title', 'estimateMinutes', 'repeat']],
  ['對帳，每月 9 號', { title: '對帳', repeat: { freq: 'monthly', interval: 1, monthDay: 9, ends: never } }, ['title', 'repeat']],
  ['看完一點點文件', { title: '看完一點點文件' }, ['title']]
])('%s', (text, expected, read) => {
    const result = guess(text)
    expect(result.item).toEqual({ ...NEW_ITEM_DEFAULTS, title: expect.any(String), ...expected })
    expect(result.read).toEqual(read)
  })

  it('falls back to defaults and the whole sentence when nothing is recognized', () => {
    expect(guess('買牛奶')).toEqual({ item: { ...NEW_ITEM_DEFAULTS, title: '買牛奶' }, read: ['title'] })
  })

  it('ignores durations outside 5–600 minutes', () => {
    expect(guess('閱讀 2 分').item.estimateMinutes).toBe(60)
    expect(guess('閱讀 12 小時').item.estimateMinutes).toBe(60)
  })

  it('reads full-width digits', () => {
    expect(guess('交稿，１７：００前').item.deadline).toEqual({ kind: 'time', minute: 1020 })
  })
})
