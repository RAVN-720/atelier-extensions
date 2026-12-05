// @vitest-environment node
import { expect, it } from 'vitest'
import type { DayBlock, ReplanProposal } from '../../src/shared/contracts/timebox'
import { CallError } from './transport'
import {
  canMoveStart, canResize, createSlot, customRepeatDraft, dragLength, finishCustomRepeat, isStaleProposal,
  previewCounts, previewOut, resizeRange} from './timebox-edit'

const hm = (h: number, m: number) => h * 60 + m
const block = (patch: Partial<DayBlock>): DayBlock => ({ id: 'b', kind: 'focus', title: 'x', start: hm(15, 10), end: hm(16, 10), status: 'upcoming', part: null, focusItemId: null,
  fragmentIds: [], oldestWaitingSince: null, calendarEventId: null, fixed: false, finishedAt: null, earlyMinutes: null, extendedMinutes: null, ...patch })

it('checks the custom repeat form before it becomes a rule', () => {
  const draft = customRepeatDraft(null, '2026-11-09')
  expect(draft).toMatchObject({ freq: 'weekly', interval: 1, weekdays: [1] })
  expect(finishCustomRepeat({ ...draft, weekdays: [5, 1, 3] }, '2026-11-09')).toEqual({ rule: { freq: 'weekly', interval: 1, weekdays: [1, 3, 5], ends: { kind: 'never' } } })
  expect(finishCustomRepeat({ ...draft, weekdays: [] }, '2026-11-09')).toEqual({ error: '至少選一天' })
  expect(finishCustomRepeat({ ...draft, interval: 0 }, '2026-11-09')).toHaveProperty('error')
  expect(finishCustomRepeat({ ...draft, ends: { kind: 'on', date: '2026-11-01' } }, '2026-11-09')).toHaveProperty('error')
  expect(finishCustomRepeat({ ...draft, freq: 'monthly' }, '2026-11-09')).toEqual({ rule: { freq: 'monthly', interval: 1, monthDay: 9, ends: { kind: 'never' } } })
})

it('drags edges in 5-minute steps with a 10-minute minimum; clicks snap to 15 minutes, past time included', () => {
  const origin = { start: hm(15, 10), end: hm(16, 10) }
  const bounds = { start: hm(11, 40), end: hm(19, 0) }
  expect(resizeRange(origin, 'end', 13, bounds)).toEqual({ start: hm(15, 10), end: hm(16, 25) })
  expect(resizeRange(origin, 'end', -300, bounds)).toEqual({ start: hm(15, 10), end: hm(15, 20) })
  expect(resizeRange(origin, 'end', 600, bounds)).toEqual({ start: hm(15, 10), end: hm(19, 0) })
  expect(resizeRange(origin, 'start', -22, bounds)).toEqual({ start: hm(14, 50), end: hm(16, 10) })
  expect(resizeRange(origin, 'start', -600, bounds)).toEqual({ start: hm(11, 40), end: hm(16, 10) })
  expect(resizeRange(origin, 'start', 120, bounds)).toEqual({ start: hm(16, 0), end: hm(16, 10) })
  expect(createSlot(hm(17, 38))).toBe(hm(17, 30))
  // Earlier than now, or any time on a past day: still a slot (past items are records).
  expect(createSlot(hm(10, 5))).toBe(hm(10, 0))
  expect(createSlot(hm(0, 7))).toBe(0)
  expect(createSlot(hm(23, 59))).toBe(hm(23, 45))
  expect(createSlot(24 * 60)).toBeNull()
  expect(createSlot(-1)).toBeNull()
  expect(dragLength(hm(17, 30), hm(18, 2))).toBe(45)
  expect(dragLength(hm(17, 30), hm(17, 31))).toBe(15)
})

it('resizes the user’s own items on any day, past included but never finished; other blocks only while upcoming or current; never meetings', () => {
  expect(canResize(block({ own: true, status: 'past' }))).toBe(true)
  expect(canResize(block({ own: true, status: 'done' }))).toBe(false)
  expect(canResize(block({ own: true, kind: 'break', rest: true, status: 'past' }))).toBe(true)
  expect(canResize(block({ own: true, kind: 'meeting' }))).toBe(false)
  expect(canResize(block({ kind: 'break', status: 'past' }))).toBe(false)
  expect(canResize(block({ kind: 'fragment', status: 'current' }))).toBe(true)
  expect(canResize(block({}))).toBe(true)
  expect(canResize(block({ kind: 'fragment' }))).toBe(true)
  expect(canResize(block({ kind: 'break' }))).toBe(true)
  expect(canResize(block({ kind: 'meeting' }))).toBe(false)
  expect(canResize(block({ status: 'done' }))).toBe(false)
  expect(canResize(block({ status: 'past' }))).toBe(false)
  expect(canResize(block({ kind: 'free' }))).toBe(false)
  expect(canMoveStart(block({ status: 'current' }))).toBe(false)
  expect(canMoveStart(block({}))).toBe(true)
})

it('移到明天 comes from the preview’s list less what was moved before; a cancelled meeting or a lunch is only removed', () => {
  const proposal = {
    changes: [
      { blockId: 'film2', title: '短片試拍 · 2/2', kind: 'focus', before: { start: 980, end: 1040 }, after: null, note: '今天剩下的時間放不下' },
      { blockId: 'standup', title: '站會', kind: 'meeting', before: { start: 600, end: 630 }, after: null, note: '日曆上取消了' },
      { blockId: 'lunch', title: '午餐', kind: 'break', before: { start: 730, end: 780 }, after: null, note: '今天排不下' }
    ],
    preview: { movedToTomorrow: [
      { id: 'mix', title: '新曲混音', estimateMinutes: 90, reason: '沒有連續 90 分的空檔' },
      { id: 'task-short-film', title: '短片試拍 · 2/2', estimateMinutes: 60, reason: '今天剩下的時間放不下' }
    ] }
  } as unknown as ReplanProposal
  const plan = { movedToTomorrow: [{ id: 'mix', title: '新曲混音', estimateMinutes: 90, reason: '沒有連續 90 分的空檔' }] }
  expect(previewOut(proposal, plan)).toEqual({
    moved: [{ key: 'task-short-film', title: '短片試拍 · 2/2', minutes: 60, reason: '今天剩下的時間放不下' }],
    removed: [{ key: 'standup', title: '站會', note: '日曆上取消了' }, { key: 'lunch', title: '午餐', note: '今天排不下' }]
  })
  expect(previewCounts(proposal, plan).tomorrow).toBe(1)
  // An older host without a preview: every `after: null` counts as moved.
  expect(previewOut({ ...proposal, preview: undefined }, plan).moved).toHaveLength(3)
})

it('移到明天 lists a later part of an item already moved today, by the minutes it adds', () => {
  const proposal = {
    changes: [{ blockId: 'film1', title: '短片試拍 · 1/2', kind: 'focus', before: { start: 1015, end: 1075 }, after: null, note: '今天剩下的空檔放不下 60 分' }],
    // A host merges by id; the browser mock appends. Both must show the new 60 minutes.
    preview: { movedToTomorrow: [{ id: 'task-short-film', title: '短片試拍', estimateMinutes: 120, reason: '沒有連續 60 分的空檔' }] }
  } as unknown as ReplanProposal
  const plan = { movedToTomorrow: [{ id: 'task-short-film', title: '短片試拍', estimateMinutes: 60, reason: '今天剩下的時間放不下' }] }
  const expected = [{ key: 'task-short-film', title: '短片試拍', minutes: 60, reason: '沒有連續 60 分的空檔' }]
  expect(previewOut(proposal, plan).moved).toEqual(expected)
  const appended = { ...proposal, preview: { movedToTomorrow: [...plan.movedToTomorrow, { id: 'task-short-film', title: '短片試拍', estimateMinutes: 60, reason: '沒有連續 60 分的空檔' }] } } as unknown as ReplanProposal
  expect(previewOut(appended, plan).moved).toEqual(expected)
  expect(previewCounts(proposal, plan).tomorrow).toBe(1)
})

it('recognizes a stale proposal by the host’s code, not its wording', () => {
  expect(isStaleProposal(new CallError('任何說法', true, 'timebox_stale_proposal'))).toBe(true)
  expect(isStaleProposal(new Error('計畫在這之後有變動，這個調整已經過期，請重新回報。'))).toBe(false)
  expect(isStaleProposal(new CallError('主機沒有回應', false))).toBe(false)
})
