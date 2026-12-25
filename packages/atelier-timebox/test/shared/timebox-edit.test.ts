// @vitest-environment node
import { describe,expect,it } from 'vitest'
import type { EditAction,FragmentItem,NewItem } from '../../src/shared/contracts/timebox'
import { newPlanBlock,type PlanBlock } from '../../src/shared/timebox-placement'
import { planEdit } from '../../rust/edit.mjs'
import { DEFAULT_TIMEBOX_SETTINGS,type TimeboxSettings } from '../../src/shared/timebox-rules'

const hm = (text: string) => { const [h, m] = text.split(':').map(Number); return h * 60 + m }
const f = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const span = (range: { start: number; end: number } | null | undefined) => range ? `${f(range.start)}–${f(range.end)}` : null
const ids = () => { let n = 0; return () => `new${++n}` }
const DAY = 86_400_000
const NOW_AT = Date.UTC(2026, 10, 9, 3, 37)

const block = (id: string, kind: PlanBlock['kind'], title: string, from: string, to: string, extra: Partial<PlanBlock> = {}) =>
  newPlanBlock({ id, kind, title, start: hm(from), end: hm(to), ...extra })
const fragment = (id: string, minutes: number, waitingSince: number, due: FragmentItem['due'] = 'today'): FragmentItem => ({
  id, sourceKind: 'interaction', sourceId: id, title: id, projectId: null, projectName: null, taskId: null, conversationId: null, estimateMinutes: minutes, due, waitingSince, blocking: false
})
const item = (fields: Partial<NewItem> = {}): NewItem => ({
  title: '新的事', estimateMinutes: 60, priority: 'normal', deadline: { kind: 'today' }, complexity: 'medium', fixedStart: null, repeat: null, ...fields
})

/** Canvas board 9: Monday 11/9 at 11:37. */
function canvasDay(): PlanBlock[] {
  return [
    block('morning', 'fragment', '零碎工作（2）', '09:30', '09:55', { finishedAt: 1, fragmentIds: ['x', 'y'] }),
    block('standup', 'meeting', '站會', '10:00', '10:30', { fixed: true, calendarEventId: 'ev-standup' }),
    block('design', 'focus', '設計時間盒 UI', '10:40', '12:10', { focusItemId: 'task-design' }),
    block('lunch', 'break', '午餐', '12:10', '13:00'),
    block('frag2', 'fragment', '零碎工作（3）', '13:10', '13:40', { fragmentIds: ['a', 'b', 'c'], oldestWaitingSince: NOW_AT - 4 * DAY }),
    block('client', 'meeting', '客戶會議', '14:00', '15:00', { fixed: true, calendarEventId: 'ev-client' }),
    block('film1', 'focus', '短片試拍', '15:10', '16:10', { focusItemId: 'free:film', part: { index: 1, count: 2 } }),
    block('film2', 'focus', '短片試拍', '16:20', '17:20', { focusItemId: 'free:film', part: { index: 2, count: 2 } })
  ]
}
const planned = [fragment('a', 10, NOW_AT - 4 * DAY), fragment('b', 10, NOW_AT - DAY), fragment('c', 10, NOW_AT - DAY)]

const add = (value: NewItem): EditAction => ({ kind: 'add', item: value, blockId: 'item', focusItemId: 'free:item' })
const edit = (action: EditAction, options: { blocks?: PlanBlock[]; at?: string; live?: boolean; fragments?: FragmentItem[]; settings?: TimeboxSettings; meetings?: Array<{ id: string; title: string; start: number; end: number }> } = {}) =>
  planEdit({ blocks: options.blocks ?? canvasDay(), now: hm(options.at ?? '11:37'), live: options.live, settings: options.settings ?? DEFAULT_TIMEBOX_SETTINGS, action, fragments: options.fragments ?? planned, meetings: options.meetings, newId: ids() })
const spans = (outcome: ReturnType<typeof planEdit>) => outcome.blocks.map(candidate => [candidate.id, span(candidate)])
const at = (outcome: ReturnType<typeof planEdit>, id: string) => span(outcome.blocks.find(candidate => candidate.id === id))

describe('planEdit: adding', () => {
  it('golden (canvas board 9): the proposal goes after the meeting, a rest follows, film 1/2 moves, 2/2 goes to tomorrow, +1 fragment', () => {
    const outcome = edit(add(item({ title: '整理客戶提案', estimateMinutes: 90, priority: 'high', deadline: { kind: 'time', minute: hm('17:00') } })), {
      fragments: [...planned, fragment('d', 10, NOW_AT - 3600_000)]
    })
    expect(outcome.blocks.map(candidate => [candidate.title, span(candidate), candidate.rest ?? false])).toEqual([
      ['零碎工作（2）', '09:30–09:55', false],
      ['站會', '10:00–10:30', false],
      ['設計時間盒 UI', '10:40–12:10', false],
      ['午餐', '12:10–13:00', false],
      ['零碎工作（4）', '13:10–13:50', false],
      ['客戶會議', '14:00–15:00', false],
      ['整理客戶提案', '15:10–16:40', false],
      ['休息', '16:40–16:55', true],
      ['短片試拍', '16:55–17:55', false]
    ])
    expect(outcome.changes.map(change => [change.title, span(change.before), span(change.after), change.note, change.added ?? false])).toEqual([
      ['零碎工作（3）', '13:10–13:40', '13:10–13:50', '+1 件剛進來的零碎工作', false],
      ['整理客戶提案', '15:10–15:10', '15:10–16:40', '會議後第一個放得下 90 分的位置', true],
      ['休息', '16:40–16:40', '16:40–16:55', '連續 2.5 小時後', true],
      ['短片試拍 1/2', '15:10–16:10', '16:55–17:55', '往後移 105 分', false],
      ['短片試拍 2/2', '16:20–17:20', null, '今天剩下的時間放不下', false]
    ])
    expect(outcome.movedToTomorrow).toEqual([{ id: 'free:film', title: '短片試拍', estimateMinutes: 60, reason: '今天剩下的時間放不下' }])
    expect(outcome.arrivedFragmentIds).toEqual(['d'])
    expect(outcome.warnings).toEqual([])
    expect(outcome.onlyTouched).toBe(false)
    expect(outcome.touched).toMatchObject({ id: 'item', own: true, priority: 'high', complexity: 'medium', deadline: { kind: 'time', minute: 1020 } })
    expect(outcome.unchanged.map(entry => entry.title)).toEqual(['設計時間盒 UI', '午餐', '客戶會議'])
    expect(outcome.summary).toBe('「整理客戶提案」排在 下午3:10 – 4:40。連續 2.5 小時後插 15 分休息。「短片試拍 1/2」往後移。「短片試拍 2/2」移到明天。剛進來的 1 件零碎工作排進下午1:10。')
  })

  it('a free gap is applied at once: only the new block changes', () => {
    const blocks = canvasDay().filter(candidate => ['design', 'lunch', 'client'].includes(candidate.id))
    const outcome = edit(add(item({ title: '回信', estimateMinutes: 30 })), { blocks, fragments: [] })
    expect(at(outcome, 'item')).toBe('13:10–13:40')
    expect(outcome.changes).toEqual([{ blockId: 'item', title: '回信', kind: 'focus', before: { start: hm('13:10'), end: hm('13:10') }, after: { start: hm('13:10'), end: hm('13:40') }, note: '午餐後第一個放得下 30 分的位置', added: true }])
    expect(outcome.onlyTouched).toBe(true)
    expect(outcome.summary).toBe('「回信」排在 下午1:10 – 1:40。其他不動。')
  })

  it('a set-time item over a meeting keeps both and warns', () => {
    const outcome = edit(add(item({ title: '電話', fixedStart: hm('14:30'), estimateMinutes: 15 })), { fragments: planned })
    expect(outcome.warnings).toEqual(['和「客戶會議」時間重疊'])
    expect(at(outcome, 'client')).toBe('14:00–15:00')
    expect(outcome.onlyTouched).toBe(false)
  })

  it('an impossible deadline warns 「趕不上」 and takes the earliest slot after; nothing moves silently', () => {
    const outcome = edit(add(item({ title: '報價', estimateMinutes: 90, priority: 'high', deadline: { kind: 'time', minute: hm('13:00') } })), { fragments: planned })
    expect(outcome.warnings).toEqual(['趕不上 13:00'])
    expect(at(outcome, 'item')).toBe('15:10–16:40')
    expect(outcome.changes.find(change => change.blockId === 'item')?.note).toBe('13:00 前放不下 90 分，最早只能排在這裡')
    expect(outcome.onlyTouched).toBe(false)
    expect(outcome.summary).toContain('趕不上 13:00，你決定要不要這樣排。')
  })

  it('places a deadline item at the earliest slot that ends by the deadline, before lower-ranked work', () => {
    const outcome = edit(add(item({ title: '寄合約', estimateMinutes: 20, priority: 'low', deadline: { kind: 'time', minute: hm('14:00') } })), { fragments: planned })
    // 13:10–13:40 is the fragments' slot; a deadline item outranks them, and they take the next gap.
    expect(at(outcome, 'item')).toBe('13:10–13:30')
    expect(outcome.warnings).toEqual([])
  })

  it('does not put two high-complexity blocks next to each other', () => {
    const blocks = [...canvasDay().filter(candidate => ['design', 'lunch'].includes(candidate.id)), block('b', 'focus', '剪輯', '13:10', '14:00', { focusItemId: 'task-b' })]
    const high = edit(add(item({ title: '寫企劃', complexity: 'high' })), { blocks, fragments: [] })
    expect(at(high, 'item')).toBe('14:20–15:20')
    expect(high.onlyTouched).toBe(true)
    const medium = edit(add(item({ title: '寫企劃', complexity: 'medium' })), { blocks, fragments: [] })
    expect(at(medium, 'item')).toBe('14:10–15:10')
  })

  it('among equal priority, an item due 明天 goes to tomorrow before one due 今天內', () => {
    const settings = { ...DEFAULT_TIMEBOX_SETTINGS, workEnd: hm('11:00'), lunchStart: null, lunchEnd: null }
    const blocks = [block('later', 'focus', '整理照片', '09:30', '10:30', { focusItemId: 'free:later', deadline: { kind: 'tomorrow' }, complexity: 'medium', own: true })]
    const outcome = edit(add(item({ title: '報稅' })), { blocks, at: '09:00', settings, fragments: [] })
    expect(at(outcome, 'item')).toBe('09:30–10:30')
    expect(outcome.movedToTomorrow.map(moved => moved.id)).toEqual(['free:later'])
  })

  it('reads the calendar as it is now: a new meeting is fixed and what it covers moves; a cancelled one leaves', () => {
    const meetings = [
      { id: 'ev-standup', title: '站會', start: hm('10:00'), end: hm('10:30') },
      { id: 'ev-client', title: '客戶會議', start: hm('14:00'), end: hm('15:00') },
      { id: 'ev-new', title: '面試', start: hm('13:00'), end: hm('13:30') }
    ]
    const outcome = edit(add(item({ title: '回信', estimateMinutes: 15, fixedStart: hm('18:10') })), { meetings, fragments: planned })
    expect(outcome.changes.find(change => change.title === '面試')).toMatchObject({ added: true, kind: 'meeting', note: '日曆上新增', after: { start: hm('13:00'), end: hm('13:30') } })
    const frag2 = outcome.changes.find(change => change.blockId === 'frag2')!
    expect(frag2.after === null || frag2.after.start >= hm('13:30')).toBe(true)
    expect(outcome.summary).toContain('日曆有變動。')
    const cancelled = edit(add(item({ title: '回信', estimateMinutes: 15, fixedStart: hm('18:10') })), { meetings: meetings.filter(event => event.id === 'ev-standup'), fragments: planned })
    expect(cancelled.changes.find(change => change.blockId === 'client')).toMatchObject({ after: null, note: '日曆上取消了' })
    expect(cancelled.blocks.some(candidate => candidate.id === 'client')).toBe(false)
    expect(cancelled.movedToTomorrow).toEqual([])
  })

  it('a set time that runs past now makes room after now by the usual rules', () => {
    const blocks = [
      block('standup', 'meeting', '站會', '10:00', '10:30', { fixed: true, calendarEventId: 'ev-standup' }),
      block('film', 'focus', '短片試拍', '10:40', '11:40', { focusItemId: 'free:film' })
    ]
    const outcome = edit(add(item({ title: '補記電話', fixedStart: hm('10:00') })), { blocks, at: '10:30', fragments: [] })
    expect(at(outcome, 'item')).toBe('10:00–11:00')
    expect(at(outcome, 'film')).toBe('11:10–12:10')
    expect(at(outcome, 'standup')).toBe('10:00–10:30')
    // The meeting it covers is over: no overlap warning for the past.
    expect(outcome.warnings).toEqual([])
    expect(outcome.onlyTouched).toBe(false)
    expect(outcome.changes.find(change => change.blockId === 'film')).toMatchObject({ before: { start: hm('10:40'), end: hm('11:40') }, note: '往後移 30 分' })
  })

  it('on a planned day before today nothing moves: a set time is recorded as-is and applied at once', () => {
    // An unanswered focus block (b) would count as overrun on today; on a past day nothing is current, so c stays.
    const blocks = [
      block('a', 'focus', 'A', '09:30', '10:30', { focusItemId: 'task-a' }),
      block('b', 'focus', 'B', '13:10', '14:10', { focusItemId: 'task-b' }),
      block('c', 'fragment', '零碎工作（1）', '15:00', '15:10', { fragmentIds: ['a'] })
    ]
    const outcome = edit(add(item({ title: '補記', fixedStart: hm('09:45'), estimateMinutes: 45, deadline: { kind: 'time', minute: hm('10:00') } })), { blocks, at: '24:00', live: false, fragments: [planned[0]] })
    expect(spans(outcome)).toEqual([['a', '09:30–10:30'], ['item', '09:45–10:30'], ['b', '13:10–14:10'], ['c', '15:00–15:10']])
    expect(outcome.warnings).toEqual([])
    expect(outcome.movedToTomorrow).toEqual([])
    expect(outcome.onlyTouched).toBe(true)
  })

  it('on a planned day after today nothing counts as past: the morning and early set times are open', () => {
    const blocks = [block('standup', 'meeting', '站會', '10:00', '10:30', { fixed: true, calendarEventId: 'ev-standup' }), block('lunch', 'break', '午餐', '12:10', '13:00')]
    const placed = edit(add(item({ title: '回信' })), { blocks, at: '00:00', live: false, fragments: [] })
    expect(at(placed, 'item')).toBe('10:40–11:40')
    expect(placed.onlyTouched).toBe(true)
    const early = edit(add(item({ title: '晨跑', fixedStart: hm('07:00') })), { blocks, at: '00:00', live: false, fragments: [] })
    expect(early).toMatchObject({ onlyTouched: true, warnings: [], touched: { start: hm('07:00'), end: hm('08:00') } })
    expect(edit({ kind: 'resize', blockId: 'lunch', start: hm('12:10'), end: hm('12:40') }, { blocks, at: '00:00', live: false, fragments: [] }).onlyTouched).toBe(true)
  })
})

describe('planEdit: resizing', () => {
  const resize = (blockId: string, from: string, to: string): EditAction => ({ kind: 'resize', blockId, start: hm(from), end: hm(to) })

  it('growing film 1/2 to 75 minutes pushes 2/2: a proposal', () => {
    const outcome = edit(resize('film1', '15:10', '16:25'))
    expect(outcome.onlyTouched).toBe(false)
    expect(at(outcome, 'film1')).toBe('15:10–16:25')
    expect(outcome.changes.find(change => change.blockId === 'film2')?.after?.start).toBeGreaterThanOrEqual(hm('16:35'))
  })

  it('the current block keeps its start; a later end counts as an extension and pushes lunch', () => {
    expect(() => edit(resize('design', '10:45', '12:10'))).toThrow('只能拉下緣')
    expect(() => edit(resize('design', '10:40', '11:40'))).toThrow('至少 5 分')
    const outcome = edit(resize('design', '10:40', '12:30'))
    expect(outcome.touched).toMatchObject({ end: hm('12:30'), extendedMinutes: 20, plannedMinutes: 90 })
    expect(at(outcome, 'lunch')).toBe('12:30–13:20')
    expect(outcome.changes.find(change => change.blockId === 'design')?.note).toBe('延長 20 分')
    expect(outcome.onlyTouched).toBe(false)
  })

  it('lunch and rests are the user’s own and resize; meetings, done and past blocks do not', () => {
    expect(edit(resize('lunch', '12:10', '12:40')).onlyTouched).toBe(true)
    expect(() => edit(resize('client', '14:00', '14:30'))).toThrow('會議')
    expect(() => edit(resize('morning', '09:30', '09:45'))).toThrow('已經結束')
    expect(() => edit(resize('standup', '10:00', '10:20'))).toThrow('會議')
  })

  it("the user's own items resize in the past too, recorded as-is; dragged past now they are under way again", () => {
    const blocks = [...canvasDay(), block('own', 'focus', '補記', '09:00', '09:25', { focusItemId: 'free:own', own: true, fixed: true, closedAt: 1 })]
    const past = edit(resize('own', '08:50', '09:30'), { blocks })
    expect(past).toMatchObject({ onlyTouched: true, warnings: [], touched: { start: hm('08:50'), end: hm('09:30'), closedAt: 1 } })
    expect(past.changes).toEqual([expect.objectContaining({ blockId: 'own', note: '改成 40 分' })])
    const live = edit(resize('own', '09:00', '11:45'), { blocks })
    expect(live.touched).toMatchObject({ end: hm('11:45'), closedAt: null })
    // Only the part after now counts: the current block, not the meeting that is over.
    expect(live.warnings).toEqual(['和「設計時間盒 UI」時間重疊'])
  })

  it('needs 5-minute steps, at least 10 minutes, and no past time', () => {
    expect(() => edit(resize('film2', '16:20', '16:27'))).toThrow('對齊 5 分')
    expect(() => edit(resize('film2', '16:20', '16:25'))).toThrow('最短 10 分')
    expect(() => edit(resize('lunch', '11:30', '13:00'))).toThrow('已經過去')
  })
})

it('keeps edit results independent when allocating a meeting ID re-enters the planner', () => {
  const input = { settings: DEFAULT_TIMEBOX_SETTINGS, now: 0, live: false, blocks: [], fragments: [],
    action: add(item({ estimateMinutes: 40 })), meetings: [{ id: 'meeting', title: 'Fixture', start: 600, end: 630 }] }
  const expected = planEdit({ ...input, newId: ids() })
  const next = ids()
  let calls = 0
  const actual = planEdit({ ...input, newId: () => {
    calls++
    edit(add(item({ fixedStart: 720 })), { blocks: canvasDay() })
    return next()
  } })
  expect(calls).toBeGreaterThan(0)
  expect(actual).toEqual(expected)
})
