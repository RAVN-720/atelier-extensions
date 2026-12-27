// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { FragmentItem } from '../../src/shared/contracts/timebox'
import { computeTimeboxNow, describeGap, newPlanBlock, placeDay, type PlanBlock } from '../../src/shared/timebox-placement'
import { DEFAULT_TIMEBOX_SETTINGS } from '../../src/shared/timebox-rules'
import { instantAt } from '../../src/shared/timebox-time'

const hm = (text: string) => { const [h, m] = text.split(':').map(Number); return h * 60 + m }
const span = (block: { start: number; end: number }) => {
  const f = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
  return `${f(block.start)}–${f(block.end)}`
}
const ids = () => { let n = 0; return () => `b${++n}` }
const fragment = (id: string, minutes: number, due: FragmentItem['due'], waitingSince = 1): FragmentItem => ({
  id, sourceKind: 'interaction', sourceId: id, title: id, projectId: null, projectName: null, taskId: null, conversationId: null,
  estimateMinutes: minutes, due, waitingSince, blocking: false
})
const meetings = [
  { id: 'standup', title: '站會', start: hm('10:00'), end: hm('10:30') },
  { id: 'client', title: '客戶會議', start: hm('14:00'), end: hm('15:00') }
]

describe('placeDay', () => {
  it('reproduces the canvas day: morning fragments, focus around meetings, split film shoot', () => {
    const result = placeDay({
      settings: DEFAULT_TIMEBOX_SETTINGS, from: hm('09:30'), meetings, newId: ids(),
      fragments: [fragment('a', 10, 'morning'), fragment('b', 10, 'morning'), fragment('c', 5, 'morning'), fragment('d', 10, 'today'), fragment('e', 10, 'today'), fragment('f', 10, 'today')],
      focus: [{ id: 'design', taskId: 't1', title: '設計時間盒 UI', estimateMinutes: 90 }, { id: 'free:film', taskId: null, title: '短片試拍', estimateMinutes: 120 }]
    })
    expect(result.blocks.map(block => [block.kind, block.title, span(block), block.part ? `${block.part.index}/${block.part.count}` : ''])).toEqual([
      ['fragment', '零碎工作（3）', '09:30–09:55', ''],
      ['meeting', '站會', '10:00–10:30', ''],
      ['focus', '設計時間盒 UI', '10:40–12:10', ''],
      ['break', '午餐', '12:10–13:00', ''],
      ['fragment', '零碎工作（3）', '13:10–13:40', ''],
      ['meeting', '客戶會議', '14:00–15:00', ''],
      ['focus', '短片試拍', '15:10–16:10', '1/2'],
      ['focus', '短片試拍', '16:20–17:20', '2/2']
    ])
    expect(result.wontFit).toEqual([])
    expect(result.blocks.filter(block => block.kind === 'meeting').every(block => block.fixed)).toBe(true)
    expect(result.blocks[0]).toMatchObject({ fragmentIds: ['a', 'b', 'c'], oldestWaitingSince: 1 })
  })

  it('names what does not fit with a plain reason', () => {
    const result = placeDay({
      settings: { ...DEFAULT_TIMEBOX_SETTINGS, workEnd: hm('13:00') }, from: hm('09:30'), meetings, newId: ids(), fragments: [],
      focus: [{ id: 'x', taskId: null, title: '長工作', estimateMinutes: 90 }, { id: 'y', taskId: null, title: '第二件', estimateMinutes: 90 }]
    })
    expect(result.wontFit).toEqual([{ id: 'y', title: '第二件', estimateMinutes: 90, reason: '沒有連續 90 分的空檔' }])
  })

  it('moves only the parts that do not fit and keeps the placed ones', () => {
    const result = placeDay({
      settings: { ...DEFAULT_TIMEBOX_SETTINGS, workEnd: hm('17:20') }, from: hm('09:30'), meetings, newId: ids(), fragments: [],
      focus: [{ id: 'design', taskId: null, title: '設計', estimateMinutes: 90 }, { id: 'film', taskId: null, title: '短片試拍', estimateMinutes: 180 }]
    })
    const film = result.blocks.filter(block => block.focusItemId === 'film')
    expect(film.map(span)).toEqual(['15:10–16:40'])
    expect(film[0].part).toEqual({ index: 1, count: 2 })
    expect(result.wontFit).toEqual([{ id: 'film', title: '短片試拍 2/2', estimateMinutes: 90, reason: '沒有連續 90 分的空檔' }])
  })

  it('places morning fragments before noon and today fragments after lunch; late morning ones still go today', () => {
    const busyMorning = [{ id: 'm', title: '整早會議', start: hm('09:30'), end: hm('11:55') }]
    const result = placeDay({ settings: DEFAULT_TIMEBOX_SETTINGS, from: hm('09:30'), meetings: busyMorning, newId: ids(), focus: [],
      fragments: [fragment('late', 10, 'morning'), fragment('t', 10, 'today', 5)] })
    const blocks = result.blocks.filter(block => block.kind === 'fragment')
    expect(blocks.map(span)).toEqual(['13:10–13:30'])
    expect(blocks[0].fragmentIds).toEqual(['late', 't'])
  })

  it('starts no earlier than now when planning mid-day and moves lunch off a meeting', () => {
    const result = placeDay({ settings: DEFAULT_TIMEBOX_SETTINGS, from: hm('11:03'), newId: ids(), fragments: [],
      meetings: [{ id: 'lunchMeeting', title: '午餐會', start: hm('12:00'), end: hm('12:30') }],
      focus: [{ id: 'x', taskId: null, title: 'X', estimateMinutes: 45 }] })
    expect(result.blocks.map(block => `${block.title} ${span(block)}`)).toEqual(['X 11:03–11:48', '午餐會 12:00–12:30', '午餐 12:30–13:20'])
  })

  it('reports free minutes after meetings, lunch and buffers', () => {
    const result = placeDay({ settings: DEFAULT_TIMEBOX_SETTINGS, from: hm('09:30'), meetings, newId: ids(), fragments: [], focus: [] })
    // 09:30–10:00 (30) + 10:40–12:10 (90) + 13:10–14:00 (50) + 15:10–18:30 (200)
    expect(result.freeMinutes).toBe(370)
  })

  it('keeps done blocks when re-planning', () => {
    const done = newPlanBlock({ id: 'done', kind: 'focus', title: '早上做完', start: hm('09:30'), end: hm('10:00'), finishedAt: 1 })
    const result = placeDay({ settings: DEFAULT_TIMEBOX_SETTINGS, from: hm('10:35'), meetings, keep: [done], newId: ids(), fragments: [], focus: [{ id: 'x', taskId: null, title: 'X', estimateMinutes: 30 }] })
    expect(result.blocks.find(block => block.id === 'done')).toBe(done)
    expect(span(result.blocks.find(block => block.title === 'X')!)).toBe('10:40–11:10')
  })
})

describe('placement helpers', () => {
  const occupied: PlanBlock[] = [
    newPlanBlock({ id: 'm', kind: 'meeting', title: 'm', start: hm('14:00'), end: hm('15:00') }),
    newPlanBlock({ id: 'l', kind: 'break', title: '午餐', start: hm('12:50'), end: hm('13:40') })
  ]
  it('uses the midday buffer when placing focus work in the actual plan', () => {
    const result = placeDay({ settings: { ...DEFAULT_TIMEBOX_SETTINGS, bufferMinutes: 10, workEnd: hm('15:30'), lunchStart: null, lunchEnd: null },
      from: hm('13:00'), meetings: [], keep: occupied, fragments: [], focus: [{ id: 'x', taskId: null, title: 'X', estimateMinutes: 20 }], newId: ids() })
    expect(span(result.blocks.find(block => block.title === 'X')!)).toBe('15:10–15:30')
    expect(result.freeMinutes).toBe(30)
    expect(describeGap(hm('13:40'), hm('14:00'), 30)).toBe('13:40–14:00 只剩 20 分，放不下')
  })
  it('returns only the active fragments, resolving duplicates in the same order', () => {
    const date = '2026-11-09'
    const block = newPlanBlock({ id: 'f', kind: 'fragment', title: 'f', start: 720, end: 760, fragmentIds: ['b', 'missing', 'a', 'b'] })
    const first = fragment('a', 10, 'today'), last = fragment('b', 15, 'today')
    const result = computeTimeboxNow({ date, at: instantAt(date, 730), workEnd: 1000, blocks: [block],
      fragments: [fragment('b', 1, 'today'), first, fragment('unused', 1, 'today'), last] })
    expect(result.fragments).toEqual([last, first, last])
  })
})
