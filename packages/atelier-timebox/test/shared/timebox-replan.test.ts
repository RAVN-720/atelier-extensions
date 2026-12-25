// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { newPlanBlock, type PlanBlock } from '../../src/shared/timebox-placement'
import { buildReplan, ReplanError } from '../../rust/replan.mjs'
import type { ReplanEvent } from '../../src/shared/contracts/timebox'
import { DEFAULT_TIMEBOX_SETTINGS } from '../../src/shared/timebox-rules'

const hm = (text: string) => { const [h, m] = text.split(':').map(Number); return h * 60 + m }
const f = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const span = (range: { start: number; end: number } | null) => range ? `${f(range.start)}–${f(range.end)}` : null
const ids = () => { let n = 0; return () => `new${++n}` }

/** The canvas example day. */
function canvasDay(): PlanBlock[] {
  const block = (id: string, kind: PlanBlock['kind'], title: string, from: string, to: string, extra: Partial<PlanBlock> = {}) =>
    newPlanBlock({ id, kind, title, start: hm(from), end: hm(to), ...extra })
  return [
    block('frag1', 'fragment', '零碎工作（2）', '09:30', '09:55', { finishedAt: 1, fragmentIds: ['x', 'y'] }),
    block('standup', 'meeting', '站會', '10:00', '10:30', { fixed: true }),
    block('design', 'focus', '設計時間盒 UI', '10:40', '12:10', { focusItemId: 'task-design' }),
    block('lunch', 'break', '午餐', '12:10', '13:00'),
    block('frag2', 'fragment', '零碎工作（3）', '13:10', '13:40', { fragmentIds: ['a', 'b', 'c'] }),
    block('client', 'meeting', '客戶會議', '14:00', '15:00', { fixed: true }),
    block('film1', 'focus', '短片試拍', '15:10', '16:10', { focusItemId: 'free:film', part: { index: 1, count: 2 } }),
    block('film2', 'focus', '短片試拍', '16:20', '17:20', { focusItemId: 'free:film', part: { index: 2, count: 2 } })
  ]
}

/** The canvas day with these blocks already finished. */
const finished = (...idsDone: string[]) => canvasDay().map(block => idsDone.includes(block.id) ? { ...block, finishedAt: 1 } : block)

const replan = (event: ReplanEvent, at = '12:00', blocks = canvasDay()) =>
  buildReplan({ blocks, now: hm(at), nowAt: 999, event, settings: DEFAULT_TIMEBOX_SETTINGS, newId: ids() })

describe('buildReplan', () => {
  it('canvas: at 12:00 「設計還要 40 分」 extends design, pushes lunch, moves fragments to the evening', () => {
    const outcome = replan({ kind: 'extend', minutes: 40 })
    const at = (id: string) => span(outcome.blocks.find(block => block.id === id) ?? null)
    expect(at('design')).toBe('10:40–12:50')
    expect(at('lunch')).toBe('12:50–13:40')
    expect(at('frag2')).toBe('17:30–18:00')
    expect(at('film1')).toBe('15:10–16:10')
    expect(at('film2')).toBe('16:20–17:20')
    expect(at('client')).toBe('14:00–15:00')
    expect(outcome.changes.map(change => [change.blockId, span(change.before), span(change.after), change.note])).toEqual([
      ['design', '10:40–12:10', '10:40–12:50', '延長 40 分'],
      ['lunch', '12:10–13:00', '12:50–13:40', '往後移 40 分'],
      ['frag2', '13:10–13:40', '17:30–18:00', '13:40–14:00 只剩 20 分，放不下']
    ])
    expect(outcome.unchanged.map(item => [item.title, span(item)])).toEqual([
      ['客戶會議', '14:00–15:00'], ['短片試拍 1/2', '15:10–16:10'], ['短片試拍 2/2', '16:20–17:20']
    ])
    expect(outcome.blocks.find(block => block.id === 'design')!.extendedMinutes).toBe(40)
    expect(outcome.movedToTomorrow).toEqual([])
    expect(outcome.summary).toContain('專注工作和會議不動。')
    expect(outcome.summary).toContain('零碎工作挪到傍晚的空檔，仍在今天內。')
  })

  it('extends an overrun focus block from now, treating it as current so later blocks have not begun', () => {
    const outcome = replan({ kind: 'extend', minutes: 20 }, '12:18')
    expect(span(outcome.blocks.find(block => block.id === 'design')!)).toBe('10:40–12:38')
    expect(outcome.changes[0].note).toBe('延長 28 分')
    expect(span(outcome.blocks.find(block => block.id === 'lunch')!)).toBe('12:38–13:28')
  })

  it('「晚 20 分」 between blocks starts the next block later', () => {
    const outcome = replan({ kind: 'delay', minutes: 20 }, '15:05', finished('design', 'frag2'))
    expect(outcome.changes.map(change => [change.blockId, span(change.after), change.note])).toEqual([
      ['film1', '15:30–16:30', '晚 20 分開始'],
      ['film2', '16:40–17:40', '往後移 20 分']
    ])
  })

  it('moves focus that no longer fits to tomorrow', () => {
    const outcome = replan({ kind: 'extend', minutes: 70 }, '16:30', finished('design', 'frag2', 'film1'))
    expect(span(outcome.blocks.find(block => block.id === 'film2')!)).toBe('16:20–18:30')
    const late = replan({ kind: 'delay', minutes: 90 }, '15:05', finished('design', 'frag2'))
    expect(late.changes.find(change => change.blockId === 'film2')).toMatchObject({ after: null, note: '今天排不下，移到明天' })
    expect(late.movedToTomorrow).toEqual([{ id: 'free:film', title: '短片試拍', estimateMinutes: 60, reason: '今天沒有連續 60 分的空檔' }])
    expect(late.summary).toContain('移到明天')
  })

  it('「這件今天做不完」 stops the block now and sends its rest and later parts to tomorrow', () => {
    const outcome = replan({ kind: 'cantFinish' }, '15:40', finished('design', 'frag2'))
    const film1 = outcome.blocks.find(block => block.id === 'film1')!
    expect(span(film1)).toBe('15:10–15:40')
    expect(film1.closedAt).toBe(999)
    expect(outcome.blocks.some(block => block.id === 'film2')).toBe(false)
    expect(outcome.movedToTomorrow).toEqual([{ id: 'free:film', title: '短片試拍', estimateMinutes: 90, reason: '今天做不完' }])
    expect(outcome.changes.map(change => [change.blockId, span(change.after), change.note])).toEqual([
      ['film1', '15:10–15:40', '今天做不完，剩下的移到明天'],
      ['film2', null, '移到明天']
    ])
  })

  it('「插一件事 1 小時」 inserts after the current block and lets fragments yield first', () => {
    const outcome = replan({ kind: 'insert', minutes: 60, title: '回客戶電話' }, '11:00')
    const added = outcome.changes.find(change => change.added)!
    expect(added).toMatchObject({ title: '回客戶電話', note: '插入 60 分' })
    // Lunch keeps 12:10–13:00 and 13:10 has only 50 minutes before the client meeting.
    expect(span(added.after)).toBe('15:10–16:10')
    expect(span(outcome.blocks.find(block => block.id === 'film1')!)).toBe('16:20–17:20')
    expect(span(outcome.blocks.find(block => block.id === 'film2')!)).toBe('17:30–18:30')
    expect(outcome.blocks.find(block => block.id === added.blockId)!.focusItemId).toBe(`free:${added.blockId}`)
  })

  it('rejects reports that need a current block when there is none', () => {
    expect(() => replan({ kind: 'extend', minutes: 10 }, '13:05', finished('design'))).toThrow(ReplanError)
    expect(() => replan({ kind: 'delay', minutes: 10 }, '17:25', finished('design', 'frag2', 'film1', 'film2'))).toThrow('後面沒有可以延後的時間盒。')
  })
})
