import { describe, expect, it, vi } from 'vitest'
import type { DayPlan, PlanningDraft, ReplanProposal, TimeboxNow } from '../../src/shared/contracts/timebox'
import { createTimeboxMock, type TimeboxScenario } from './timebox-mock'

const MINUTE = 60_000
const at = (h: number, m: number) => new Date(2026, 10, 9, h, m).getTime()
const hm = (h: number, m: number) => h * 60 + m

/** A mock on a frozen real clock; `tick` advances it. */
function setup(scenario: TimeboxScenario) {
  let real = 1_000_000
  const mock = createTimeboxMock({ scenario, realNow: () => real })
  const tick = (ms: number) => { real += ms }
  const now = () => mock.call('timebox.now') as Promise<TimeboxNow>
  const day = () => mock.call('timebox.day') as Promise<DayPlan>
  const block = async (title: string, part?: number) => (await day()).blocks.find(b => b.title === title && (part === undefined || b.part?.index === part))!
  return { mock, tick, now, day, block }
}

describe('timebox preview mock', () => {

  it('applies a replan, bumps the revision and rejects stale or unknown proposals', async () => {
    const { mock, block, day, now } = setup('focus')
    const listener = vi.fn()
    mock.subscribe(listener)
    const design = await block('設計時間盒 UI')
    const first = await mock.call('timebox.extend', { blockId: design.id, minutes: 40 }) as ReplanProposal
    const second = await mock.call('timebox.report', { text: '晚 20 分' }) as ReplanProposal
    expect(listener).not.toHaveBeenCalled()
    const applied = await mock.call('timebox.applyReplan', { proposalId: first.id }) as DayPlan
    expect(listener).toHaveBeenCalledOnce()
    expect(applied.revision).toBe(first.baseRevision + 1)
    expect(applied.blocks.map(b => [b.title, b.start, b.end])).toEqual([
      ['零碎 · 上午 2 件', hm(9, 30), hm(9, 55)],
      ['站會', hm(10, 0), hm(10, 30)],
      ['設計時間盒 UI', hm(10, 40), hm(12, 50)],
      ['午餐', hm(12, 50), hm(13, 40)],
      ['客戶會議', hm(14, 0), hm(15, 0)],
      ['短片試拍', hm(15, 10), hm(16, 10)],
      ['短片試拍', hm(16, 20), hm(17, 20)],
      ['零碎 · 今天 3 件', hm(17, 30), hm(18, 0)],
      ['空檔', hm(18, 0), hm(18, 30)]
    ])
    expect(applied.blocks[2].extendedMinutes).toBe(40)
    expect(await day()).toEqual(applied)
    expect(await now()).toMatchObject({ state: 'focus', minutesLeft: 73 })
    await expect(mock.call('timebox.applyReplan', { proposalId: second.id })).rejects.toThrow('行程已經變了，請重新回報。')
    await expect(mock.call('timebox.applyReplan', { proposalId: first.id })).rejects.toThrow('找不到')
    await expect(mock.call('timebox.applyReplan', { proposalId: 'nope' })).rejects.toThrow('找不到')
    const third = await mock.call('timebox.report', { text: '還要 10 分' }) as ReplanProposal
    expect(await mock.call('timebox.discardReplan', { proposalId: third.id })).toEqual({ discarded: true })
    await expect(mock.call('timebox.applyReplan', { proposalId: third.id })).rejects.toThrow('找不到')
    await expect(mock.call('timebox.discardReplan', { proposalId: third.id })).rejects.toThrow('找不到')
  })

  it('commits the morning plan from the planning draft', async () => {
    const { mock, now } = setup('planning')
    expect(await mock.call('timebox.day')).toBeNull()
    const draft = await mock.call('timebox.planningDraft') as PlanningDraft
    expect(draft).toMatchObject({ date: '2026-11-09', workStart: 570, workEnd: 1110, freeMinutes: 340 })
    expect(draft.focus.map(c => [c.title, c.estimateMinutes, c.reason, c.selected])).toEqual([
      ['設計時間盒 UI', 90, '要你跟 AI 邊做邊調', true], ['短片試拍', 120, 'Atelier 還沒自動做過', true], ['新曲混音', 90, '還沒有自動化流程', true]
    ])
    expect(draft.fragments.map(f => [f.title, f.projectName, f.estimateMinutes, f.due])).toEqual([
      ['Review Shop 報表修正 PR', 'Shop', 10, 'morning'], ['TestFlight 驗收', 'Atelier', 15, 'morning'],
      ['確認字幕重構的交付畫面', 'Atelier', 10, 'today'], ['Owner 週報打分', 'Atelier', 10, 'today'], ['Review 書坊 SA 文件', '書坊專案', 10, 'today']
    ])
    expect(draft.wontFit).toEqual([{ id: draft.focus[2].id, title: '新曲混音', estimateMinutes: 90, reason: '沒有連續 90 分的空檔' }])
    const listener = vi.fn()
    mock.subscribe(listener)
    const plan = await mock.call('timebox.commitPlan', { date: '2026-11-09', focus: draft.focus.map(c => ({ id: c.id, selected: c.selected, estimateMinutes: c.estimateMinutes })) }) as DayPlan
    expect(listener).toHaveBeenCalledOnce()
    expect(plan.revision).toBe(1)
    expect(plan.blocks.map(b => [b.title, b.start, b.end])).toEqual((await setup('focus').day()).blocks.map(b => [b.title, b.start, b.end]))
    expect(plan.movedToTomorrow.map(m => m.title)).toEqual(['新曲混音'])
    expect(await now()).toMatchObject({ state: 'free', block: null, next: { title: '零碎 · 上午 2 件', start: hm(9, 30) } })
  })

  it('switches scenarios from scratch and notifies', async () => {
    const { mock, tick, now, block } = setup('focus')
    const listener = vi.fn()
    const stop = mock.subscribe(listener)
    const design = await block('設計時間盒 UI')
    await mock.call('timebox.complete', { blockId: design.id })
    tick(10 * MINUTE)
    mock.setScenario('overrun')
    expect(mock.scenario()).toBe('overrun')
    expect(mock.now()).toBe(at(12, 18))
    expect(await now()).toMatchObject({ state: 'overrun', overrunMinutes: 8 })
    expect(listener).toHaveBeenCalledTimes(2)
    stop()
    mock.setScenario('focus')
    expect(listener).toHaveBeenCalledTimes(2)
    expect(() => mock.setScenario('nope' as TimeboxScenario)).toThrow()
    expect(mock.handles('timebox.now')).toBe(true)
    expect(mock.handles('task.list')).toBe(false)
    await expect(mock.call('timebox.unknown')).rejects.toThrow('預覽沒有')
    expect(await mock.call('timebox.day', { date: '2026-11-10' })).toBeNull()
    expect(await mock.call('timebox.reclassify', { itemId: 'task-short-film', workClass: 'fragment' })).toEqual({ ok: true })
    await expect(mock.call('timebox.reclassify', { itemId: 'nope', workClass: 'focus' })).rejects.toThrow('找不到')
  })

})
