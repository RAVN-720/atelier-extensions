import { describe, expect, it } from 'vitest'
import type { DayPlan, DayView, NewItem, ReplanProposal, TimeboxEditResult } from '../../src/shared/contracts/timebox'
import { STALE_PROPOSAL } from './timebox-edit'
import { createTimeboxMock } from './timebox-mock'

const hm = (h: number, m: number) => h * 60 + m

/** The focus scenario (11/9 週一 11:37) on a frozen clock. */
function setup() {
  const mock = createTimeboxMock({ scenario: 'focus', realNow: () => 1_000_000 })
  const call = <T>(path: string, input?: unknown) => mock.call(path, input) as Promise<T>
  const day = () => call<DayPlan>('timebox.day')
  const guess = (text: string) => call<NewItem>('timebox.guessItem', { text })
  const add = (item: NewItem, replaces?: string) => call<TimeboxEditResult>('timebox.addItem', { item, ...(replaces ? { replaces } : {}) })
  const view = (date: string) => call<DayView>('timebox.dayView', { date })
  const addOn = (date: string, item: NewItem) => call<TimeboxEditResult>('timebox.addItem', { item, date })
  return { mock, call, day, guess, add, view, addOn }
}
const proposalOf = (result: TimeboxEditResult): ReplanProposal => {
  if (result.kind !== 'proposal') throw new Error(`expected a proposal, got ${result.kind}`)
  return result.proposal
}

describe('timebox preview mock: adding and editing from the day panel', () => {

  it('a fragment arriving while the preview is open makes 套用 stale; the rebuilt proposal names it in a banner', async () => {
    const { mock, call, add, guess, day } = setup()
    const first = proposalOf(await add(await guess('整理客戶提案，5 點前寄出')))
    mock.arriveFragment()
    const refused = await call('timebox.applyReplan', { proposalId: first.id }).catch((error: Error & { code?: string }) => error)
    expect(refused).toBeInstanceOf(Error)
    expect((refused as { code?: string }).code).toBe(STALE_PROPOSAL)
    const rebuilt = proposalOf(await add(await guess('整理客戶提案，5 點前寄出'), first.id))
    expect(rebuilt.rebuiltNote).toBe('排的時候又進來 1 件零碎工作，已一起排進下午1:10')
    expect(rebuilt.arrivedFragmentIds).toHaveLength(2)
    // The replaced proposal is gone; the new one applies.
    await expect(call('timebox.applyReplan', { proposalId: first.id })).rejects.toThrow('找不到這份重排')
    const plan = await call<DayPlan>('timebox.applyReplan', { proposalId: rebuilt.id })
    expect(plan.blocks.find(b => b.title === '整理客戶提案')).toMatchObject({ start: hm(15, 10), end: hm(16, 40), own: true })
    expect(plan.blocks.filter(b => b.title === '短片試拍').map(b => b.part?.index)).toEqual([1])
    expect((await day()).movedToTomorrow.map(m => m.title)).toContain('短片試拍 · 2/2')
  })

  it('a set time that overlaps movable work becomes a proposal with a preview; meetings refuse it', async () => {
    const { add } = setup()
    const item: NewItem = { title: '回電', estimateMinutes: 30, priority: 'normal', deadline: { kind: 'today' }, complexity: 'low', fixedStart: hm(13, 15), repeat: null }
    const proposal = proposalOf(await add(item))
    expect(proposal.changes.find(c => c.title === '回電')).toMatchObject({ added: true, after: { start: hm(13, 15), end: hm(13, 45) } })
    expect(proposal.changes.find(c => c.kind === 'fragment')?.after?.start).toBeGreaterThanOrEqual(hm(13, 45))
    expect(proposal.preview?.blocks.some(b => b.title === '回電')).toBe(true)
    await expect(add({ ...item, fixedStart: hm(14, 15) })).rejects.toThrow('客戶會議')
    // Earlier today: recorded as-is, even over the finished morning block; running into the current block is refused.
    expect(await add({ ...item, fixedStart: hm(9, 20) })).toMatchObject({ kind: 'applied', note: '已加入 上午9:20 – 9:50' })
    await expect(add({ ...item, fixedStart: hm(11, 20) })).rejects.toThrow('設計時間盒 UI')
  })

  it('a series occurrence needs a scope to resize or remove; removeBlock takes own blocks only', async () => {
    const { add, call, day } = setup()
    await add({ title: '伸展', estimateMinutes: 15, priority: 'low', deadline: { kind: 'none' }, complexity: 'low', fixedStart: hm(17, 40),
      repeat: { freq: 'daily', interval: 1, ends: { kind: 'never' } } })
    const block = (await day()).blocks.find(b => b.title === '伸展')!
    await expect(call('timebox.resizeBlock', { blockId: block.id, start: block.start, end: block.end + 10 })).rejects.toMatchObject({ message: expect.stringContaining('要改哪幾次'), code: 'timebox_scope_required' })
    expect(await call('timebox.resizeBlock', { blockId: block.id, start: block.start, end: block.end + 10, scope: 'one' })).toMatchObject({ kind: 'applied' })
    await expect(call('timebox.removeBlock', { blockId: block.id })).rejects.toMatchObject({ code: 'timebox_scope_required' })
    const plan = await call<DayPlan>('timebox.removeBlock', { blockId: block.id, scope: 'all' })
    expect(plan.blocks.some(b => b.title === '伸展')).toBe(false)
    const lunch = plan.blocks.find(b => b.title === '午餐')!
    await expect(call('timebox.removeBlock', { blockId: lunch.id })).rejects.toThrow('只能刪除自己加的時段和休息')
  })

})
