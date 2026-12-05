import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DayPlan, NewItem } from '../../src/shared/contracts/timebox'
import { timeboxTestClient, timeboxTestView } from '../test/timebox-client'
import { TimeboxPanel } from '../TimeboxPanel'

// jsdom has no PointerEvent; without it the synthetic events lose clientY/pointerId.
class TestPointerEvent extends MouseEvent { pointerId: number; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0 } }

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
  vi.stubGlobal('PointerEvent', TestPointerEvent)
  HTMLElement.prototype.setPointerCapture = vi.fn()
  HTMLElement.prototype.releasePointerCapture = vi.fn()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const hm = (h: number, m: number) => h * 60 + m
/** The calendar axis spans the whole day; jsdom draws one minute per pixel from the axis top (0:00). */
const y = (minute: number) => minute
const YESTERDAY = '2026-11-08'

async function open(prepare?: (t: ReturnType<typeof timeboxTestClient>) => void | Promise<void>) {
  const t = timeboxTestClient('focus')
  await prepare?.(t)
  render(<StrictMode><TimeboxPanel view={timeboxTestView(t, { mode: 'desktop' })}/></StrictMode>)
  const panel = await screen.findByRole('dialog', { name: /^11 月 9 日的行事曆/ })
  await within(panel).findByText('上午9點')
  return { ...t, panel }
}
const plus = () => screen.getByRole('button', { name: '新增一件事' })
const sentence = () => screen.getByRole('textbox', { name: '要做什麼' })
const attr = (name: string) => within(screen.getByRole('group', { name: /^時長、優先/ })).getByRole('button', { name: new RegExp(`^${name} `) })
const blockOf = (text: string) => screen.getAllByRole('listitem').find(item => item.textContent?.includes(text))!
const addItemInputs = (t: ReturnType<typeof timeboxTestClient>) => t.called('timebox.addItem').map(call => call.input as { item: NewItem; replaces?: string })
const series = { title: '伸展', estimateMinutes: 15, priority: 'low', deadline: { kind: 'none' }, complexity: 'low', fixedStart: hm(17, 40), repeat: { freq: 'daily', interval: 1, ends: { kind: 'never' } } } as NewItem
const addItemCalls = (t: ReturnType<typeof timeboxTestClient>) => t.called('timebox.addItem').map(call => call.input as { item: NewItem; date?: string })
const clickAt = (minute: number, pointerId = 1) => {
  const axis = document.querySelector('.tb-axis')!
  fireEvent.pointerDown(axis, { button: 0, pointerId, clientY: y(minute) })
  fireEvent.pointerUp(axis, { pointerId, clientY: y(minute) })
}
const submit = (text: string) => {
  fireEvent.change(sentence(), { target: { value: text } })
  fireEvent.submit(sentence().closest('form')!)
}
async function goTo(name: '前一天' | '後一天', heading: string) {
  fireEvent.click(screen.getByRole('button', { name }))
  await screen.findByText(heading)
  await waitFor(() => expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0))
}

/** Holds every later call to `path` until released; `held` lists their inputs. */
function hold(t: ReturnType<typeof timeboxTestClient>, path: string) {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const held: unknown[] = []
  const call = t.client.call.bind(t.client)
  t.client.call = (async (p: string, input?: unknown, requestId?: string) => {
    if (p === path) { held.push(input); await gate }
    return call(p, input, requestId)
  }) as typeof t.client.call
  return { release, held }
}

async function openPreview() {
  const t = await open()
  fireEvent.click(plus())
  fireEvent.change(sentence(), { target: { value: '整理客戶提案，5 點前寄出' } })
  fireEvent.submit(sentence().closest('form')!)
  await screen.findByText('預覽 · 還沒套用')
  return t
}

it('Enter right after typing waits for the guess; a repeat set earlier today is recorded today, beside the blocks it overlaps', async () => {
  const t = await open()
  fireEvent.click(plus())
  fireEvent.change(sentence(), { target: { value: '晨間寫作，每週一 9 點半' } })
  fireEvent.submit(sentence().closest('form')!)
  await waitFor(() => expect(t.called('timebox.addItem')).toHaveLength(1))
  expect(addItemInputs(t)[0].item).toMatchObject({ title: '晨間寫作', estimateMinutes: 45, complexity: 'high', fixedStart: hm(9, 30), repeat: { freq: 'weekly', weekdays: [1] } })
  expect(addItemCalls(t)[0].date).toBeUndefined()
  expect(await screen.findByText('已加入 上午9:30 – 10:15')).toBeTruthy()
  expect(screen.queryByRole('form', { name: '新增一件事' })).toBeNull()
  // Past items may overlap: 晨間寫作, the morning fragments and 站會 sit in two columns; lunch keeps the full width.
  await waitFor(() => expect(blockOf('晨間寫作').dataset.cols).toBe('2'))
  expect(blockOf('站會').dataset.cols).toBe('2')
  expect(document.querySelectorAll('.tb-block[data-cols]')).toHaveLength(3)
  expect(blockOf('午餐').dataset.cols).toBeUndefined()
})

it('preview: drawn on the calendar with ⊕ the new item, the rest strip, ↶ 原 3:10, +1, 移到明天 and the icon summary', async () => {
  const t = await openPreview()
  expect(screen.queryByRole('form', { name: '新增一件事' })).toBeNull()
  const added = blockOf('整理客戶提案')
  expect(added.dataset.mark).toBe('added')
  expect(within(added).getByRole('img', { name: '新增' })).toBeTruthy()
  expect(added.textContent).toContain('會議後第一個放得下 90 分的位置')
  expect(added.textContent).toContain('高')
  expect(added.textContent).toContain('17:00')
  const rest = blockOf('休息 15 分')
  expect(rest.dataset.mark).toBe('rest')
  expect(rest.textContent).toContain('連續 2.5 小時後')
  const moved = blockOf('短片試拍 · 1/2')
  expect(moved.dataset.mark).toBe('moved')
  expect(moved.textContent).toContain('原 3:10')
  expect(blockOf('零碎 · 4 件').textContent).toContain('+1')
  const tomorrow = screen.getByRole('region', { name: '移到明天' })
  expect(tomorrow.textContent).toContain('短片試拍 · 2/2')
  expect(tomorrow.textContent).toContain('60 分')
  expect(tomorrow.textContent).toContain('今天剩下的時間放不下')
  // 新曲混音 was moved to tomorrow before this preview; it is not this proposal's doing.
  expect(tomorrow.textContent).not.toContain('新曲混音')
  expect(screen.getByRole('img', { name: '新增 2、移動 1、移到明天 1' })).toBeTruthy()
  // Read-only while previewing: no edges, no +.
  expect(screen.queryAllByRole('separator')).toHaveLength(0)
  expect(plus().getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  await waitFor(() => expect(t.called('timebox.discardReplan')).toHaveLength(1))
  expect(screen.queryByText('預覽 · 還沒套用')).toBeNull()
  expect(screen.queryByText('整理客戶提案')).toBeNull()
})

it('套用 applies the preview and the calendar shows the new day', async () => {
  const t = await openPreview()
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await waitFor(() => expect(t.called('timebox.applyReplan')).toHaveLength(1))
  await waitFor(() => expect(screen.queryByText('預覽 · 還沒套用')).toBeNull())
  expect(blockOf('整理客戶提案').dataset.mark).toBeUndefined()
})

it('a stale 套用 rebuilds with `replaces`; the old preview stays fully visible until the new one arrives with its banner', async () => {
  const t = await openPreview()
  act(() => { t.mock.arriveFragment() })
  const { release, held } = hold(t, 'timebox.addItem')
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await waitFor(() => expect(t.called('timebox.applyReplan')).toHaveLength(1))
  await waitFor(() => expect(held).toHaveLength(1))
  const first = addItemInputs(t)[0], rebuild = held[0] as { item: NewItem; replaces?: string }
  expect(rebuild.item).toEqual(first.item)
  expect(rebuild.replaces).toMatch(/^replan-/)
  // While the rebuild is out: the same preview, no skeleton, no busy or locked look.
  expect(screen.getByText('預覽 · 還沒套用')).toBeTruthy()
  expect(blockOf('零碎 · 4 件').textContent).toContain('+1')
  expect(blockOf('整理客戶提案').dataset.mark).toBe('added')
  expect(document.querySelector('.tbh-panel-scroll')!.getAttribute('aria-busy')).toBeNull()
  expect(document.querySelector('.loading-skeleton')).toBeNull()
  release()
  expect(await screen.findByText('排的時候又進來 1 件零碎工作，已一起排進下午1:10')).toBeTruthy()
  expect(blockOf('零碎 · 5 件').textContent).toContain('+2')
  // 套用 now takes the rebuilt one.
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await waitFor(() => expect(t.called('timebox.applyReplan')).toHaveLength(2))
  await waitFor(() => expect(screen.queryByText('預覽 · 還沒套用')).toBeNull())
})

it('click-create: a 60-minute ghost at the 15-minute slot opens the composer with the time pinned, past time included', async () => {
  const t = await open()
  clickAt(hm(7, 5))
  await screen.findByRole('form', { name: '新增一件事' })
  expect(attr('時間').getAttribute('aria-label')).toBe('時間 指定 上午7:00')
  expect(document.querySelector('.tbh-ghost')!.textContent).toBe('新的時間盒上午7:00 – 8:00 · 60 分')
  // Another click moves the pinned time.
  clickAt(hm(17, 38), 2)
  expect(attr('時間').getAttribute('aria-label')).toBe('時間 指定 下午5:30')
  expect(attr('時間').dataset.tone).toBe('set')
  expect(attr('時長').dataset.tone).toBe('guess')
  const ghost = document.querySelector('.tbh-ghost')!
  expect(ghost.textContent).toBe('新的時間盒下午5:30 – 6:30 · 60 分')
  expect(blockOf('空檔').dataset.mark).toBe('hidden')
  await waitFor(() => expect(document.activeElement).toBe(sentence()))
  fireEvent.change(sentence(), { target: { value: '伸展' } })
  fireEvent.submit(sentence().closest('form')!)
  expect(await screen.findByText('已加入 下午5:30 – 6:30')).toBeTruthy()
  expect(addItemInputs(t)[0].item).toMatchObject({ title: '伸展', fixedStart: hm(17, 30), estimateMinutes: 60 })
  expect(document.querySelector('.tbh-ghost')).toBeNull()
})

it('dragging an edge: 5-minute steps, a live label, other blocks stay; release sends resizeBlock and a push opens the preview', async () => {
  const t = await open()
  const edge = screen.getByRole('separator', { name: '結束時間：短片試拍 · 1/2' })
  fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientY: 100 })
  fireEvent.pointerMove(edge, { pointerId: 1, clientY: 113 })
  expect(document.querySelector('.tbh-live')!.textContent).toBe('下午3:10 – 4:25 · 75 分')
  expect(blockOf('短片試拍 · 2/2').dataset.mark).toBe('dim')
  expect(blockOf('短片試拍 · 1/2').dataset.mark).toBe('resizing')
  expect(screen.getByText('放開後會推到短片試拍 2/2，會先開預覽')).toBeTruthy()
  // Other blocks keep their place while dragging.
  expect(blockOf('短片試拍 · 2/2').textContent).toContain('下午4:20 – 5:20')
  fireEvent.pointerUp(edge, { pointerId: 1, clientY: 113 })
  await waitFor(() => expect(t.called('timebox.resizeBlock')).toHaveLength(1))
  expect(t.called('timebox.resizeBlock')[0].input).toEqual({ blockId: 'tb-focus-task-short-film-1', start: hm(15, 10), end: hm(16, 25) })
  await screen.findByText('預覽 · 還沒套用')
  expect(blockOf('短片試拍 · 2/2').textContent).toContain('原 4:20')
})

it('Esc cancels a drag without closing the panel; the current block has no top edge and meetings have none', async () => {
  const t = await open()
  expect(screen.queryByRole('separator', { name: '開始時間：設計時間盒 UI' })).toBeNull()
  expect(screen.getByRole('separator', { name: '結束時間：設計時間盒 UI' })).toBeTruthy()
  expect(screen.queryByRole('separator', { name: /客戶會議/ })).toBeNull()
  expect(screen.queryByRole('separator', { name: /站會/ })).toBeNull()
  const edge = screen.getByRole('separator', { name: '結束時間：短片試拍 · 2/2' })
  fireEvent.pointerDown(edge, { button: 0, pointerId: 3, clientY: 0 })
  fireEvent.pointerMove(edge, { pointerId: 3, clientY: 30 })
  expect(document.querySelector('.tbh-live')).not.toBeNull()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(document.querySelector('.tbh-live')).toBeNull()
  fireEvent.pointerUp(edge, { pointerId: 3, clientY: 30 })
  expect(t.called('timebox.resizeBlock')).toHaveLength(0)
  expect(screen.getByRole('dialog', { name: /^11 月 9 日的行事曆/ })).toBeTruthy()
})

it('a series occurrence asks 只有這次 / 這次和之後 / 全部 before the resize is sent', async () => {
  const t = await open(async t => { await t.mock.call('timebox.addItem', { item: series }) })
  const block = blockOf('伸展')
  expect(within(block).getByRole('img', { name: '重複' })).toBeTruthy()
  const edge = screen.getByRole('separator', { name: '結束時間：伸展' })
  fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientY: 0 })
  fireEvent.pointerMove(edge, { pointerId: 1, clientY: 10 })
  fireEvent.pointerUp(edge, { pointerId: 1, clientY: 10 })
  const question = screen.getByRole('dialog', { name: '要改哪幾次' })
  expect(question.textContent).toContain('重複的時間盒，要改哪幾次？')
  expect(question.textContent).toContain('15 分 → 25 分')
  expect(t.called('timebox.resizeBlock')).toHaveLength(0)
  // The block keeps the new length while the user answers.
  expect(document.querySelector('.tbh-live')!.textContent).toBe('下午5:40 – 6:05 · 25 分')
  fireEvent.click(within(question).getByRole('button', { name: '取消' }))
  expect(document.querySelector('.tbh-live')).toBeNull()
  fireEvent.pointerDown(edge, { button: 0, pointerId: 2, clientY: 0 })
  fireEvent.pointerMove(edge, { pointerId: 2, clientY: 10 })
  fireEvent.pointerUp(edge, { pointerId: 2, clientY: 10 })
  fireEvent.click(within(screen.getByRole('dialog', { name: '要改哪幾次' })).getByRole('button', { name: '只有這次' }))
  await waitFor(() => expect(t.called('timebox.resizeBlock')).toHaveLength(1))
  expect(t.called('timebox.resizeBlock')[0].input).toMatchObject({ start: hm(17, 40), end: hm(18, 5), scope: 'one' })
})

it('an own block opens its card; 刪除 on a series asks the scope first, then removes', async () => {
  const t = await open(async t => { await t.mock.call('timebox.addItem', { item: series }) })
  fireEvent.click(screen.getByRole('button', { name: '伸展，下午5:40 – 5:55' }))
  const card = screen.getByRole('dialog', { name: '伸展' })
  expect(card.textContent).toContain('下午5:40 – 5:55 · 15 分')
  expect(card.textContent).toContain('每天')
  expect(card.textContent).toContain('低')
  fireEvent.click(within(card).getByRole('button', { name: '刪除' }))
  const question = screen.getByRole('dialog', { name: '要刪除哪幾次' })
  fireEvent.click(within(question).getByRole('button', { name: '全部' }))
  await waitFor(() => expect(t.called('timebox.removeBlock')).toHaveLength(1))
  expect(t.called('timebox.removeBlock')[0].input).toMatchObject({ scope: 'all' })
  expect(await screen.findByText('刪除了伸展')).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('button', { name: /^伸展，/ })).toBeNull())
})

it('a finished own block keeps its card but has no edges and no 刪除', async () => {
  await open(async t => {
    await t.mock.call('timebox.addItem', { item: { ...series, title: '回電', fixedStart: hm(7, 0), repeat: null } })
    const plan = await t.mock.call('timebox.day') as DayPlan
    await t.mock.call('timebox.complete', { blockId: plan.blocks.find(block => block.title === '回電')!.id })
  })
  expect(blockOf('回電').dataset.status).toBe('done')
  expect(screen.queryByRole('separator', { name: /回電/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^回電，/ }))
  const card = screen.getByRole('dialog', { name: '回電' })
  expect(card.textContent).toContain('上午7:00 – 7:15')
  expect(within(card).queryByRole('button', { name: '刪除' })).toBeNull()
})

it('a past day: + needs a set time (自動排 says why it is unavailable); a click pins day and time; the add and a resize carry the date', async () => {
  const t = await open()
  await goTo('前一天', '11 月 8 日')
  expect(screen.getByText('沒有排計畫')).toBeTruthy()
  expect(screen.queryByRole('separator', { name: /午餐/ })).toBeNull()
  fireEvent.click(plus())
  expect(screen.getByText('11 月 8 日（日）').textContent).toBe('11 月 8 日（日）· 已經過了，要選時間')
  expect(attr('時間').getAttribute('aria-label')).toBe('時間 還沒選')
  expect(attr('時間').dataset.tone).toBe('needed')
  submit('整理照片')
  expect(await screen.findByText('過去的日子要選時間。')).toBeTruthy()
  expect(t.called('timebox.addItem')).toHaveLength(0)
  fireEvent.click(attr('時間'))
  const auto = within(screen.getByRole('menu', { name: '時間' })).getByRole('menuitemradio', { name: /自動排/ })
  expect(auto.getAttribute('aria-disabled')).toBe('true')
  expect(auto.getAttribute('aria-checked')).toBe('false')
  expect(auto.textContent).toContain('過去的日子要選時間')
  fireEvent.click(auto)
  expect(attr('時間').getAttribute('aria-label')).toBe('時間 還沒選')
  clickAt(hm(15, 10))
  expect(screen.queryByRole('menu', { name: '時間' })).toBeNull()
  expect(attr('時間').getAttribute('aria-label')).toBe('時間 指定 下午3:00')
  expect(document.querySelector('.tbh-ghost')!.textContent).toContain('下午3:00 – 4:00')
  fireEvent.submit(sentence().closest('form')!)
  expect(await screen.findByText('已加入 11 月 8 日 下午3:00 – 4:00')).toBeTruthy()
  expect(addItemCalls(t)[0]).toMatchObject({ date: YESTERDAY, item: { title: '整理照片', fixedStart: hm(15, 0) } })
  await waitFor(() => expect(blockOf('整理照片').dataset.status).toBe('past'))
  const edge = screen.getByRole('separator', { name: '結束時間：整理照片' })
  edge.focus()
  fireEvent.keyDown(edge, { key: 'ArrowDown' })
  fireEvent.keyDown(edge, { key: 'ArrowDown' })
  fireEvent.keyDown(edge, { key: 'Enter' })
  await waitFor(() => expect(t.called('timebox.resizeBlock')).toHaveLength(1))
  expect(t.called('timebox.resizeBlock')[0].input).toEqual({ blockId: expect.any(String), start: hm(15, 0), end: hm(16, 10), date: YESTERDAY })
  expect(await screen.findByText('已改成 70 分')).toBeTruthy()
})
