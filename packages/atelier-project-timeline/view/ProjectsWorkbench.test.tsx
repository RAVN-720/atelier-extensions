// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectsWorkbench, normalizeLayout, type TimelineData } from './ProjectsWorkbench'
import { DAY_MS, type TimelineItemInput, type TimelineSubProjectInput, type TimelineTaskInput } from './project-timeline'
import type { ViewBridge, ViewState } from './bridge'

afterEach(() => { cleanup() })

const NOW = new Date(2026, 10, 24, 12).getTime()
const task = (id: string, projectId: string, extra: Partial<TimelineTaskInput> = {}): TimelineTaskInput => ({
  id, projectId, title: id, status: 'in_progress', dueDate: null, sortOrder: 0, createdAt: NOW - 3 * DAY_MS, updatedAt: NOW, completedAt: null, ...extra
})
const item = (id: string, extra: Partial<TimelineItemInput> = {}): TimelineItemInput => ({ id, turn: 'agent', needsAttention: false, progress: { done: 0, total: 0 }, currentStage: {}, ...extra })
const board: TimelineData = {
  projects: [{ id: 'p1', name: '首頁改版', faviconUrl: null }, { id: 'p2', name: '更新與重啟', faviconUrl: null }],
  tasks: [
    task('寫規格', 'p1'), task('等你看稿', 'p1'), task('卡住的匯入', 'p1'),
    task('重啟流程', 'p2', { sortOrder: 1 }), task('檢查點', 'p2', { parentTaskId: '重啟流程' }), task('接續測試', 'p2', { parentTaskId: '重啟流程', status: 'done', completedAt: NOW })
  ],
  items: [item('寫規格', { progress: { done: 3, total: 4 } }), item('等你看稿', { turn: 'human' }), item('卡住的匯入', { hasError: true })],
  pending: {}, completedRevision: '', sampledAt: NOW
}

/** The bridge a view gets: `call` answers from `read`, device state lives in memory, events are recorded. */
function fakeHost(read: (input: unknown) => Promise<unknown>, stored?: unknown) {
  let device = stored
  const listeners = new Set<(value: unknown) => void>()
  const host = {
    onState: () => () => undefined,
    call: vi.fn((_path: string, input?: unknown) => read(input)),
    setDeviceState: vi.fn(async (value: unknown) => { device = value; listeners.forEach(listener => listener(value)) }),
    onDeviceState: (listener: (value: unknown) => void) => { listeners.add(listener); listener(device); return () => { listeners.delete(listener) } },
    emit: vi.fn()
  } satisfies ViewBridge
  return { host, device: () => device, events: (name: string) => host.emit.mock.calls.filter(([event]) => event === name).map(([, value]) => value) }
}

const page = async ({ data = board, params = {}, stored, read }: { data?: TimelineData; params?: ViewState['params']; stored?: unknown; read?: (input: unknown) => Promise<unknown> } = {}) => {
  const fake = fakeHost(read ?? (async () => data), stored)
  const view = (more: Partial<ViewState>) => <ProjectsWorkbench host={fake.host} now={NOW} state={{ active: true, revision: 1, ...more, params: { ...params, ...more.params } }}/>
  const { rerender } = render(view({}))
  if (!read) await screen.findByRole('region', { name: '首頁改版' })
  return { ...fake, rerender: (more: Partial<ViewState>) => rerender(view(more)) }
}
const pills = () => screen.queryAllByRole('listitem').filter(row => row.classList.contains('projects-slot')).map(row => row.querySelector('.projects-pill-title')!.textContent)
const blocks = () => screen.queryAllByRole('region').filter(region => region.classList.contains('projects-block')).map(region => region.getAttribute('aria-label'))
/** ⋯ 顯示零碎任務: top-level tasks with no sub-tasks and nothing waiting on the user join the chart. */
const showFragments = () => {
  fireEvent.click(screen.getByRole('button', { name: '更多' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^顯示零碎任務/ }))
  fireEvent.click(screen.getByRole('button', { name: '更多' }))
}
const digest = () => within(screen.getByRole('list', { name: '任務狀態摘要' })).getAllByRole('listitem').map(row => row.textContent)
const escape = () => {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { document.body.dispatchEvent(event) })
  return event
}
function stubWidth(width: number): () => void {
  const original = globalThis.ResizeObserver
  globalThis.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver) }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  return () => { globalThis.ResizeObserver = original }
}

it('moves through the shared menu and restores its trigger without closing the workspace', async () => {
  const { events } = await page()
  const trigger = screen.getByRole('button', { name: '排序' })
  fireEvent.click(trigger)
  const menu = screen.getByRole('menu', { name: '排序' })
  const options = within(menu).getAllByRole('menuitemradio')
  expect(document.activeElement).toHaveAttribute('aria-checked', 'true')
  fireEvent.keyDown(menu, { key: 'End' })
  expect(options.at(-1)).toHaveFocus()
  fireEvent.keyDown(menu, { key: 'ArrowDown' })
  expect(options[0]).toHaveFocus()
  fireEvent.keyDown(menu, { key: 'Escape' })
  expect(trigger).toHaveFocus()
  expect(screen.queryByRole('menu')).toBeNull()
  expect(events('escape')).toEqual([])
  fireEvent.click(trigger)
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('menu')).toBeNull()
})

it('asks the host to open a task, marks the one it shows, and hands Escape back layer by layer', async () => {
  const { events, rerender, host } = await page()
  expect(host.call).toHaveBeenCalledWith('projectTimeline.read', { deleted: [], completed: true })
  showFragments()
  expect(pills()).toEqual(['寫規格', '等你看稿', '卡住的匯入', '重啟流程'])
  fireEvent.click(screen.getByRole('button', { name: '寫規格，進行中，75%' }))
  expect(events('openTask')).toEqual(['寫規格'])
  rerender({ params: { openTask: '寫規格' } })
  expect(screen.getByRole('button', { name: '寫規格，進行中，75%' })).toHaveAttribute('aria-current', 'true')
  expect(events('side').at(-1)).toMatchObject({ panel: 'agent', task: true, mode: 'docked' })
  fireEvent.click(within(screen.getByRole('button', { name: '寫規格，進行中，75%' }).closest('.projects-pill')!).getByRole('button', { name: '在完整頁面開啟「寫規格」' }))
  expect(events('openFull')).toEqual(['寫規格'])

  // Inactive, the page leaves keys alone.
  rerender({ active: false, params: { openTask: '寫規格' } })
  expect(escape().defaultPrevented).toBe(false)
  expect(events('closeTask')).toEqual([])
  // Escape: the task, then the chat's slot, then nothing left here and the host closes the page.
  rerender({ params: { openTask: '寫規格' } })
  expect(escape().defaultPrevented).toBe(true)
  expect(events('closeTask')).toEqual([null])
  rerender({ params: {} })
  expect(document.querySelector('.projects-side-slot')).toBeInTheDocument()
  escape()
  expect(document.querySelector('.projects-side-slot')).toBeNull()
  expect(events('escape')).toEqual([])
  escape()
  expect(events('escape')).toEqual([null])
})

it('draws a parent as a summary row with its done / total and progress line, its last level as one row of status dots on a 1px tree line', async () => {
  const { events, rerender } = await page()
  const summary = screen.getByRole('button', { name: '重啟流程（含 2 項子任務），進行中，50%' }).closest('.projects-pill')!
  expect(summary).toHaveAttribute('data-kind', 'summary')
  expect(summary.querySelector('.projects-pill-count')).toHaveTextContent('1 / 2')
  expect(summary.querySelector('.projects-pill-line > span')).toBeInTheDocument()
  // No coloured bar fill on the summary; its children carry the status colours.
  expect(summary.querySelector('.projects-pill-fill')).toBeNull()
  // Folded by default.
  expect(screen.queryByRole('button', { name: '接續測試，已完成，100%' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '展開「重啟流程」的子任務' }))
  const done = screen.getByRole('button', { name: '接續測試，已完成，100%' })
  const running = screen.getByRole('button', { name: '檢查點，進行中，0%' })
  expect(done).toHaveAttribute('data-status', 'done')
  expect(done.closest('.projects-dots')).toBe(running.closest('.projects-dots'))
  expect(done.closest('.projects-dots')).toHaveAttribute('data-child', 'true')
  expect(document.querySelectorAll('.projects-tree')).toHaveLength(1)
  // A dot names itself only on hover, at once; a click asks the host to open it like a pill.
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.pointerEnter(done)
  expect(screen.getByRole('tooltip')).toHaveTextContent('接續測試')
  expect(done).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id)
  fireEvent.pointerLeave(done)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.click(running)
  expect(events('openTask')).toEqual(['檢查點'])
  rerender({ params: { openTask: '檢查點' } })
  expect(screen.getByRole('button', { name: '檢查點，進行中，0%' })).toHaveAttribute('aria-current', 'true')
  expect(events('openFull')).toEqual([])
})

it('expands sub-tasks level by level down to the last, which shows as dots', async () => {
  await page({ data: { ...board, tasks: [...board.tasks, task('補測試', 'p2', { parentTaskId: '檢查點' }), task('回歸', 'p2', { parentTaskId: '檢查點', status: 'done', completedAt: NOW })] } })
  fireEvent.click(screen.getByRole('button', { name: '展開「重啟流程」的子任務' }))
  // 檢查點 has sub-tasks of its own: a summary row with its own toggle, folded; 接續測試 is a dot.
  expect(pills()).toEqual(['等你看稿', '卡住的匯入', '重啟流程', '檢查點'])
  expect(screen.getByRole('button', { name: '接續測試，已完成，100%' })).toHaveClass('projects-dot')
  expect(screen.queryByRole('button', { name: /^補測試，/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '展開「檢查點」的子任務' }))
  expect(screen.getByRole('button', { name: /^補測試，/ })).toHaveClass('projects-dot')
  expect(screen.getByRole('button', { name: '回歸，已完成，100%' })).toHaveClass('projects-dot')
  expect(document.querySelectorAll('.projects-tree')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '收合「重啟流程」的子任務' }))
  expect(pills()).toEqual(['等你看稿', '卡住的匯入', '重啟流程'])
})

it('shows dependency-held work as 等待依賴 with its own filter chip and digest line, never as 受阻', async () => {
  const blockedBy = [{ status: 'in_progress' }]
  await page({ data: { ...board, items: [...board.items, item('重啟流程', { blockedBy }), item('檢查點', { blockedBy })] } })
  fireEvent.click(screen.getByRole('button', { name: '展開「重啟流程」的子任務' }))
  expect(screen.getByRole('button', { name: '檢查點，等待依賴，0%' })).toHaveAttribute('data-status', 'waiting')
  fireEvent.click(screen.getByRole('button', { name: '任務清單' }))
  expect(digest()).toEqual(['進度良好（1）接續測試', '進行中（0）', '待審核（1）等你看稿', '等待依賴（1）檢查點', '受阻（1）卡住的匯入'])
  fireEvent.click(screen.getByRole('button', { name: /狀態篩選/ }))
  fireEvent.click(within(screen.getByRole('dialog', { name: '任務狀態篩選' })).getByRole('button', { name: '等待依賴' }))
  expect(pills()).toEqual(['重啟流程'])
  expect(screen.getAllByRole('button', { name: /^(檢查點|接續測試)，/ }).map(dot => dot.getAttribute('aria-label'))).toEqual(['檢查點，等待依賴，0%'])
})

it('keeps fragments, open or done, off the chart until 顯示零碎任務 is on; work waiting on the user and parents stay', async () => {
  const done = task('改個錯字', 'p1', { createdAt: NOW - 9 * DAY_MS, status: 'done', completedAt: NOW - 2 * DAY_MS })
  await page({ data: { ...board, tasks: [...board.tasks, done] } })
  expect(pills()).toEqual(['等你看稿', '卡住的匯入', '重啟流程'])
  fireEvent.click(screen.getByRole('button', { name: '更多' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '顯示零碎任務（2）' }))
  expect(pills()).toEqual(['改個錯字', '寫規格', '等你看稿', '卡住的匯入', '重啟流程'])
})

it('filters by status, by what waits on the user, and expands a parent into its sub-tasks', async () => {
  await page()
  showFragments()
  fireEvent.click(screen.getByRole('button', { name: /狀態篩選/ }))
  fireEvent.click(within(screen.getByRole('dialog', { name: '任務狀態篩選' })).getByRole('button', { name: '受阻' }))
  expect(pills()).toEqual(['卡住的匯入'])
  fireEvent.click(screen.getByRole('button', { name: '清除' }))
  fireEvent.click(screen.getByRole('button', { name: '僅顯示需使用者處理，1 項' }))
  expect(pills()).toEqual(['等你看稿'])
  fireEvent.click(screen.getByRole('button', { name: '僅顯示需使用者處理，1 項' }))
  fireEvent.click(screen.getByRole('button', { name: '展開「重啟流程」的子任務' }))
  expect(pills()).toEqual(['寫規格', '等你看稿', '卡住的匯入', '重啟流程'])
  expect(screen.getAllByRole('button', { name: /^(檢查點|接續測試)，/ }).map(dot => dot.className)).toEqual(['projects-dot', 'projects-dot'])
})

it.each([
  ['comfortable', false], ['compact', false], ['comfortable', true], ['compact', true]
] as const)('keeps every overlapping task visible in %s density (nested: %s), through expansion, refresh and focus changes', async (density, nested) => {
  const roots = Array.from({ length: 6 }, (_, index) => task(`工作 ${index + 1}`, 'p1', {
    createdAt: NOW - (6 - index) * DAY_MS,
    ...(index === 0 ? { status: 'done', completedAt: NOW } : {})
  }))
  const descendants = nested ? roots.flatMap(root => [
    task(`${root.id} 子項`, 'p1', { parentTaskId: root.id }),
    task(`${root.id} 孫項`, 'p1', { parentTaskId: `${root.id} 子項` })
  ]) : []
  const data: TimelineData = { ...board, tasks: [...roots, ...descendants, ...board.tasks.filter(row => row.projectId === 'p2')] }
  const { rerender } = await page({ data, stored: { density, hidden: [] } })
  if (!nested) showFragments()
  const expectAllRoots = () => {
    for (const root of roots) expect(screen.getByRole('button', { name: new RegExp(`^${root.id}[（，]`) })).toBeVisible()
  }
  expectAllRoots()
  if (nested) {
    fireEvent.click(screen.getByRole('button', { name: '展開「工作 1」的子任務' }))
    fireEvent.click(screen.getByRole('button', { name: '展開「工作 1 子項」的子任務' }))
    expect(screen.getByRole('button', { name: /^工作 1 孫項，/ })).toBeVisible()
    expectAllRoots()
  }
  rerender({ revision: 2 })
  await waitFor(expectAllRoots)
  if (nested) expect(screen.getByRole('button', { name: /^工作 1 孫項，/ })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '首頁改版' }))
  expectAllRoots()
  expect(screen.queryByRole('region', { name: '更新與重啟' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '首頁改版' }))
  expectAllRoots()
  expect(screen.getByRole('region', { name: '更新與重啟' })).toBeVisible()
})

it('sums up the shown tasks above the task list, sub-tasks counted in place of their parent, fragments only while they show', async () => {
  await page()
  fireEvent.click(screen.getByRole('button', { name: '任務清單' }))
  expect(digest()).toEqual(['進度良好（1）接續測試', '進行中（1）檢查點', '待審核（1）等你看稿', '受阻（1）卡住的匯入'])
  showFragments()
  expect(digest()).toEqual(['進度良好（2）寫規格、接續測試', '進行中（1）檢查點', '待審核（1）等你看稿', '受阻（1）卡住的匯入'])
})

it('tells the host which project is picked, so it can show that project’s owner, and shows the owner state it is given', async () => {
  const { events, rerender } = await page({ params: { agentName: 'Atelier', agentUnread: '3' } })
  expect(events('focus')).toEqual([null])
  expect(screen.getByRole('button', { name: 'Agent 對話，3 則未讀' })).toHaveAttribute('aria-pressed', 'true')
  // A click on a project's name shows only that project.
  fireEvent.click(screen.getByRole('button', { name: '更新與重啟' }))
  expect(pills()).toEqual(['重啟流程'])
  expect(events('focus')).toEqual([null, 'p2'])
  rerender({ params: { agentName: '重啟管家', agentUnread: '0', agentAsk: 'true' } })
  expect(screen.getByRole('button', { name: 'Agent 對話，有問題等你回答' })).toHaveAttribute('title', 'Agent 對話：重啟管家')
})

it('docks the panel beside the chart on a wide page and reports its slot to the host', async () => {
  const restore = stubWidth(1700)
  try {
    const { events } = await page()
    expect(document.querySelector('.projects-side')).toHaveAttribute('data-mode', 'docked')
    expect(screen.getByRole('button', { name: '收合專案欄' })).toBeVisible()
    expect(events('side').at(-1)).toMatchObject({ panel: 'agent', task: false, mode: 'docked', raised: false })
    // A toolbar menu lifts over the panel: the host hides its own until the menu closes.
    fireEvent.click(screen.getByRole('button', { name: '排序' }))
    expect(events('side').at(-1)).toMatchObject({ raised: true })
  } finally { restore() }
})

it('hides a project from its context menu into the tray, remembers it on this device, and the tray’s logo brings it back', async () => {
  const { device } = await page()
  fireEvent.contextMenu(screen.getByRole('button', { name: '更新與重啟' }))
  const menu = screen.getByRole('menu', { name: '「更新與重啟」' })
  expect(within(menu).getByRole('menuitem', { name: '顯示全部專案' })).toBeDisabled()
  fireEvent.click(within(menu).getByRole('menuitem', { name: '隱藏專案' }))
  expect(blocks()).toEqual(['首頁改版'])
  await waitFor(() => expect(device()).toMatchObject({ hidden: ['p2'] }))
  const tray = within(screen.getByRole('group', { name: '已隱藏的專案' }))
  // Shift+F10 opens the tray logo's own menu, with 顯示專案 in place of 隱藏專案.
  fireEvent.keyDown(tray.getByRole('button', { name: '顯示「更新與重啟」' }), { key: 'F10', shiftKey: true })
  expect(within(screen.getByRole('menu', { name: '「更新與重啟」' })).getByRole('menuitem', { name: '顯示專案' })).toBeVisible()
  fireEvent.keyDown(screen.getByRole('menu', { name: '「更新與重啟」' }), { key: 'Escape' })
  fireEvent.click(tray.getByRole('button', { name: '顯示「更新與重啟」' }))
  expect(blocks()).toEqual(['首頁改版', '更新與重啟'])
  expect(screen.queryByRole('group', { name: '已隱藏的專案' })).toBeNull()
})

it('opens with the layout stored before the move: hidden projects, density and a closed panel', async () => {
  // The shape the page kept under its old local key, which the host copies into the view's device state.
  await page({ stored: { hidden: ['p2'], density: 'compact', panel: 'none', columnWidth: 'wide' } })
  expect(blocks()).toEqual(['首頁改版'])
  expect(document.querySelector('.projects-page')).toHaveAttribute('data-density', 'compact')
  expect(document.querySelector('.projects-side')).toBeNull()
  // An unknown value is dropped, and the largest stored layout still fits the 16 KB device state.
  expect(normalizeLayout({ panel: 'chat' }).panel).toBeUndefined()
  expect(JSON.stringify(normalizeLayout({ hidden: Array.from({ length: 300 }, () => 'x'.repeat(120)) })).length).toBeLessThan(16_384)
})

it('resizes the project column by keyboard, snapping between collapsed and compact', async () => {
  await page()
  const handle = screen.getByRole('separator', { name: '調整專案欄寬度（雙擊還原）' })
  fireEvent.keyDown(handle, { key: 'ArrowRight' })
  expect(handle).toHaveAttribute('aria-valuenow', '232')
  for (let step = 0; step < 13; step++) fireEvent.keyDown(handle, { key: 'ArrowLeft' })
  expect(handle).toHaveAttribute('aria-valuenow', '128')
  fireEvent.keyDown(handle, { key: 'ArrowLeft' })
  expect(handle).toHaveAttribute('aria-valuenow', '52')
  fireEvent.keyDown(handle, { key: 'ArrowRight' })
  expect(handle).toHaveAttribute('aria-valuenow', '128')
  fireEvent.doubleClick(handle)
  expect(handle).toHaveAttribute('aria-valuenow', '224')
})

it('reads the finished history again when it changes, keeping what it shows until the new read lands', async () => {
  const finished = (id: string) => task(id, 'p1', { status: 'done', completedAt: NOW - DAY_MS })
  const reads: Array<{ input: unknown; resolve: (value: unknown) => void; reject: (error: Error) => void }> = []
  const read = (input: unknown) => new Promise<unknown>((resolve, reject) => reads.push({ input, resolve, reject }))
  const live = { ...board, tasks: [board.tasks[0]] }
  const answer = (at: number, completed?: TimelineTaskInput[], tasks = live.tasks) => act(async () => reads[at].resolve({ ...live, tasks, completed, sampledAt: NOW + at }))
  const { rerender, host } = await page({ read, params: { completedRevision: '1:1' } })
  showFragments()
  expect(reads[0].input).toEqual({ deleted: [], completed: true })
  await answer(0, [finished('舊的完成')])
  await waitFor(() => expect(pills()).toEqual(['舊的完成', '寫規格']))

  // A task finishes: the old history stays up while the new read is out, and an older read landing late loses.
  rerender({ revision: 2, params: { completedRevision: '2:2' } })
  rerender({ revision: 3, params: { completedRevision: '3:3' } })
  expect(pills()).toEqual(['舊的完成', '寫規格'])
  await answer(2, [finished('舊的完成'), finished('寫規格'), finished('又一項')], [])
  await answer(1, [finished('舊的完成')], [])
  await waitFor(() => expect(pills()).toEqual(['舊的完成', '寫規格', '又一項']))

  // Same history, new snapshot: the board is read without it.
  rerender({ revision: 4, params: { completedRevision: '3:3' } })
  expect(reads[3].input).toEqual({ deleted: [] })
  await answer(3, undefined, [])

  // A failed read keeps the last history and is tried again on the next revision.
  rerender({ revision: 5, params: { completedRevision: '2:4' } })
  await act(async () => reads[4].reject(new Error('offline')))
  rerender({ revision: 6, params: { completedRevision: '2:4' } })
  expect(host.call).toHaveBeenCalledTimes(6)
  expect(reads[5].input).toEqual({ deleted: [], completed: true })
  expect(pills()).toEqual(['舊的完成', '寫規格', '又一項'])

  // A task deleted here leaves at once, before the board is read again.
  rerender({ revision: 6, params: { completedRevision: '2:4', deleted: '["又一項"]' } })
  expect(pills()).toEqual(['舊的完成', '寫規格'])
  expect(reads[6].input).toEqual({ deleted: ['又一項'], completed: true })
})

it('counts each project’s pending work on its icon and marks unread news in the task list', async () => {
  const items = board.items.map(row => ({ ...row, needsAttention: row.id === '寫規格' }))
  await page({ data: { ...board, items: [...items, item('重啟流程', { needsAttention: true })], pending: { p1: 2, p2: 1 } } })
  showFragments()
  expect(screen.getByRole('button', { name: '收合「首頁改版」，2 項待處理' })).toBeVisible()
  expect(screen.getByRole('button', { name: '收合「更新與重啟」，1 項待處理' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '任務清單' }))
  const list = within(screen.getByRole('complementary', { name: '任務清單' }))
  expect(within(list.getByRole('button', { name: /寫規格/ })).getByRole('img', { name: '有新進度' })).toBeVisible()
  expect(within(list.getByRole('button', { name: /等你看稿/ })).queryByRole('img', { name: '有新進度' })).toBeNull()
})

it('hands a pill’s title to the host to copy, and says so when the board cannot be read', async () => {
  const { events } = await page()
  showFragments()
  const pill = screen.getByRole('button', { name: '寫規格，進行中，75%' }).closest('.projects-pill')!
  fireEvent.click(within(pill as HTMLElement).getByRole('button', { name: '「寫規格」的更多操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '複製標題' }))
  expect(events('copyTitle')).toEqual(['寫規格'])
  cleanup()
  await page({ read: () => Promise.reject(new Error('offline')) })
  expect(await screen.findByText('暫時無法讀取專案，稍後會再試。')).toBeVisible()
})


it.each([
  ['p1', '首頁改版', ['寫規格', '等你看稿', '卡住的匯入']],
  ['p2', '更新與重啟', ['重啟流程']],
] as const)('selects search target %s, reveals hidden/folded content and consumes each request once', async (projectId, name, expected) => {
  const { rerender } = await page()
  // Fold the target and enable a filter that would otherwise conceal its content.
  fireEvent.click(screen.getByRole('button', { name: `收合「${name}」` }))
  fireEvent.click(screen.getByRole('button', { name: '隱藏已完成' }))
  const request = { projectId, projectRequestId: 'search-1' }
  rerender({ params: request })
  await waitFor(() => expect(blocks()).toEqual([name]))
  expect(pills()).toEqual(expected)
  // Manual show-all wins over snapshot refresh, including the same request params.
  fireEvent.click(screen.getByRole('button', { name }))
  expect(blocks()).toEqual(['首頁改版', '更新與重啟'])
  rerender({ revision: 2, params: request })
  await act(async () => {})
  expect(blocks()).toEqual(['首頁改版', '更新與重啟'])
  // The same project with a new nonce is a fresh selection, never a toggle.
  rerender({ revision: 2, params: { ...request, projectRequestId: 'search-2' } })
  await waitFor(() => expect(blocks()).toEqual([name]))
  rerender({ revision: 2, params: { ...request, projectRequestId: 'search-3' } })
  expect(blocks()).toEqual([name])
})

it.each(['hidden', 'closed', 'missing', 'empty'] as const)('handles a %s search target without changing the normal initial view', async kind => {
  const projects = [...board.projects, { id: 'p3', name: '封存專案', faviconUrl: null, status: kind === 'closed' ? 'closed' : 'active' }]
  const data = { ...board, projects, completed: kind === 'empty' ? [] : [task('歷史工作', 'p3', { status: 'done', completedAt: NOW - 30 * DAY_MS, createdAt: NOW - 40 * DAY_MS })] }
  const { rerender } = await page({ data, stored: { hidden: ['p2', 'p3'] } })
  expect(blocks()).toEqual(['首頁改版'])
  const projectId = kind === 'missing' ? 'unknown' : kind === 'hidden' ? 'p2' : 'p3'
  rerender({ revision: 2, params: { projectId, projectRequestId: 'lookup' } })
  if (kind === 'missing') {
    await screen.findByRole('alert')
    expect(blocks()).toEqual(['首頁改版'])
  } else {
    await waitFor(() => expect(blocks()).toEqual([kind === 'hidden' ? '更新與重啟' : '封存專案']))
    if (kind === 'closed') expect(pills()).toEqual(['歷史工作'])
    if (kind === 'empty') expect(pills()).toEqual([])
  }
})

it.each([{}, { projectId: 'p2' }, { projectRequestId: 'search' }, { projectId: null, projectRequestId: null }])('preserves the original selection for absent search params %j', async params => {
  await page({ params })
  expect(blocks()).toEqual(['首頁改版', '更新與重啟'])
})

it.each(['resolve', 'reject', 'manual', 'inactive'] as const)('keeps the newest search intent while reads %s, without replaying old requests', async mode => {
  const reads: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = []
  const read = () => new Promise<unknown>((resolve, reject) => reads.push({ resolve, reject }))
  const { rerender } = await page({ read, params: { projectId: 'p1', projectRequestId: 'first' } })
  expect(screen.queryByRole('alert')).toBeNull()
  rerender({ revision: 2, params: { projectId: 'p2', projectRequestId: 'second' } })
  await act(async () => reads[0].resolve(board))
  expect(blocks()).toEqual([])
  if (mode === 'reject') {
    await act(async () => reads[1].reject(new Error('offline')))
    expect(screen.queryByRole('alert')).toBeNull() // Read error, never false "not found".
    rerender({ revision: 3, params: { projectId: 'p2', projectRequestId: 'second' } })
    await act(async () => reads[2].resolve(board))
  } else if (mode === 'inactive') {
    rerender({ active: false, revision: 2, params: { projectId: 'p2', projectRequestId: 'second' } })
    await act(async () => reads[1].resolve(board))
    expect(blocks()).toEqual([])
    rerender({ revision: 2, params: { projectId: 'p2', projectRequestId: 'second' } })
    await act(async () => reads[2].resolve(board))
  } else await act(async () => reads[1].resolve(board))
  expect(blocks()).toEqual(['更新與重啟'])
  const pending = { projectId: 'p1', projectRequestId: 'third' }
  const index = reads.length
  rerender({ revision: 4, params: pending })
  if (mode === 'manual') fireEvent.click(screen.getByRole('button', { name: '更新與重啟' }))
  await act(async () => reads[index].resolve(board))
  expect(blocks()).toEqual(mode === 'manual' ? ['首頁改版', '更新與重啟'] : ['首頁改版'])
})

it('waits for a refreshed project list before reporting a missing target and recovers across StrictMode remounts', async () => {
  const reads: Array<(value: unknown) => void> = []
  const fake = fakeHost(() => new Promise(resolve => reads.push(resolve)))
  const view = (revision: number, params = {}) => <StrictMode><ProjectsWorkbench host={fake.host} now={NOW} state={{ active: true, revision, params }}/></StrictMode>
  const { rerender, unmount } = render(view(1))
  await act(async () => reads.at(-1)!({ ...board, projects: [board.projects[0]] }))
  rerender(view(2, { projectId: 'p2', projectRequestId: 'new-project' }))
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => reads.at(-1)!(board))
  expect(blocks()).toEqual(['更新與重啟'])
  rerender(view(3, { projectId: 'p1', projectRequestId: 'interrupted' }))
  unmount()
  await act(async () => reads.at(-1)!(board))
  render(view(3, { projectId: 'p1', projectRequestId: 'interrupted' }))
  await act(async () => reads.at(-1)!(board))
  expect(blocks()).toEqual(['首頁改版'])
})


it('reports a search selection to the host even when it is the only project', async () => {
  const { rerender, events } = await page({ data: { ...board, projects: [board.projects[0]] } })
  rerender({ params: { projectId: 'p1', projectRequestId: 'only' } })
  expect(events('focus').at(-1)).toBe('p1')
  fireEvent.click(screen.getByRole('button', { name: '首頁改版' }))
  expect(events('focus').at(-1)).toBe(null)
})


it('focuses a search target beyond the stored hidden-id limit, including many closed projects', async () => {
  const projects = [...board.projects, ...Array.from({ length: 110 }, (_, i) => ({ id: `closed-${i}`, name: `Archived ${i}`, faviconUrl: null, status: 'closed' })), { id: 'last', name: '最後專案', faviconUrl: null }]
  const { rerender } = await page({ data: { ...board, projects } })
  rerender({ params: { projectId: 'p1', projectRequestId: 'large-board' } })
  expect(blocks()).toEqual(['首頁改版'])
  fireEvent.click(screen.getByRole('button', { name: '首頁改版' }))
  expect(blocks()).toEqual(['首頁改版', '更新與重啟', '最後專案'])
  rerender({ params: { projectId: 'p1', projectRequestId: 'large-board-again' } })
  fireEvent.click(screen.getByRole('button', { name: /顯示的專案/ }))
  const last = screen.getByRole('checkbox', { name: '最後專案' })
  expect(last).not.toBeChecked()
  fireEvent.click(last)
  expect(blocks()).toEqual(['首頁改版', '最後專案'])
})


it('waits for a fresh read on reactivation even when the snapshot revision is unchanged', async () => {
  const reads: Array<(value: unknown) => void> = []
  const { rerender } = await page({ read: () => new Promise(resolve => reads.push(resolve)) })
  await act(async () => reads[0]({ ...board, projects: [board.projects[0]] }))
  rerender({ active: false })
  rerender({ params: { projectId: 'p2', projectRequestId: 'after-return' } })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(blocks()).toEqual(['首頁改版'])
  await act(async () => reads[1](board))
  expect(blocks()).toEqual(['更新與重啟'])
})

it.each([5, 5000])('positions real content and repositions the same project across a %s-day history', async days => {
  const restore = stubWidth(1700)
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1700)
  try {
    const data = { ...board, tasks: [task('最早工作', 'p1', { createdAt: NOW - days * DAY_MS, status: 'done', completedAt: NOW - days * DAY_MS + DAY_MS }), task('最近工作', 'p1')] }
    const { rerender } = await page({ data })
    const chart = screen.getByRole('region', { name: '專案時間軸' })
    chart.scrollLeft = 99999
    chart.scrollTop = 500
    rerender({ params: { projectId: 'p1', projectRequestId: 'position-1' } })
    await waitFor(() => expect(chart.scrollLeft).toBeLessThan(99999))
    expect(chart.scrollTop).toBe(0)
    expect(pills()).toEqual(['最早工作', '最近工作'])
    const position = chart.scrollLeft
    chart.scrollLeft = 99999
    chart.scrollTop = 500
    rerender({ params: { projectId: 'p1', projectRequestId: 'position-2' } })
    await waitFor(() => expect(chart.scrollLeft).toBeCloseTo(position))
    expect(chart.scrollTop).toBe(0)
  } finally { restore(); width.mockRestore() }
})

it('keeps a far future child reachable on the chart without oversized coordinates', async () => {
  await page({data:{...board,tasks:[task('Parent','p1'),task('Child','p1',{parentTaskId:'Parent',startAt:new Date(9999,0,1).getTime()})]}})
  const toggle = screen.getByRole('button',{name:/「Parent」的子任務/})
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle)
  const dot = screen.getByRole('button',{name:/Child，排定/})
  const left = (dot.closest('.projects-dots') as HTMLElement).style.left
  expect(parseFloat(left)).toBeLessThan(5000)
  expect(document.querySelectorAll('.projects-week').length).toBeLessThan(100)
  fireEvent.pointerEnter(dot)
  expect(await screen.findByText(/開始時間 9999/)).toBeInTheDocument()
})

it('summarizes each project on a single row and lets the user open just one', async () => {
  await page()
  const overview = screen.getByRole('button', { name: '專案總覽' })
  fireEvent.click(overview)
  expect(overview).toHaveAttribute('aria-pressed', 'true')
  expect(pills()).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: '展開「首頁改版」的 2 項任務' }))
  expect(pills()).toEqual(['等你看稿', '卡住的匯入'])
  expect(overview).toHaveAttribute('aria-pressed', 'false')
})

it('searches minor and nested tasks by name without losing the previous project folds', async () => {
  await page()
  fireEvent.click(screen.getByRole('button', { name: '專案總覽' }))
  const field = screen.getByRole('searchbox', { name: '搜尋專案或任務' })
  const search = (value: string) => fireEvent.change(field, { target: { value } })
  search('檢查')
  expect(pills()).toEqual(['檢查點'])
  expect(blocks()).toEqual(['更新與重啟'])
  search('規格')
  expect(pills()).toEqual(['寫規格'])
  search('不存在')
  expect(blocks()).toEqual([])
  search('首頁')
  expect(blocks()).toEqual(['首頁改版'])
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(blocks()).toEqual(['首頁改版', '更新與重啟'])
  expect(pills()).toEqual([])
})

it('moves only the label parts and the month name the scroll crosses, with no variable on the chart', async () => {
  // Long bars with short names leave each label room to slide; one is in progress, so its % stays at the bar's end.
  const data = { ...board, tasks: [
    task('甲', 'p1', { createdAt: NOW - 60 * DAY_MS, dueDate: '2026-12-20' }),
    task('乙', 'p1', { createdAt: NOW - 30 * DAY_MS, dueDate: '2026-12-31', sortOrder: 1 }),
    task('丙', 'p2', { createdAt: NOW - 10 * DAY_MS, dueDate: '2027-01-15', sortOrder: 2 })
  ], items: [item('甲', { progress: { done: 1, total: 2 } })] }
  await page({ data })
  showFragments()
  const chart = screen.getByRole('region', { name: '專案時間軸' })
  const slots = [...chart.querySelectorAll<HTMLElement>('.projects-slot[data-shift-max]')]
  expect(slots.length).toBeGreaterThanOrEqual(3)
  const at = (slot: HTMLElement) => Number(slot.dataset.x), room = (slot: HTMLElement) => Number(slot.dataset.shiftMax)
  const slid = (element: Element) => parseFloat((element as HTMLElement).style.translate) || 0
  const parts = (slot: HTMLElement) => [...slot.querySelectorAll('[data-slide]')]
  const scroll = (left: number) => { chart.scrollLeft = left; fireEvent.scroll(chart) }

  // Halfway through the earliest pill's room: it slides by exactly that much; pills starting further right stay put.
  const [first, ...rest] = [...slots].sort((a, b) => at(a) - at(b))
  const left = at(first) - 8 + room(first) / 2
  scroll(left)
  expect(chart.style.getPropertyValue('--scroll-x')).toBe('')
  for (const slot of slots) {
    const shift = Math.max(0, Math.min(left + 8 - at(slot), room(slot)))
    expect(slot.style.getPropertyValue('--shift')).toBe('')
    for (const part of parts(slot)) expect(slid(part)).toBeCloseTo(shift)
  }
  expect(parts(first).map(slid).every(value => value > 0)).toBe(true)
  expect(rest.filter(slot => at(slot) > left + 8).flatMap(parts).map(slid).every(value => value === 0)).toBe(true)
  // Inside the bar the % keeps its place; the title slides past it.
  const percent = chart.querySelector<HTMLElement>('.projects-pill[data-label="inside"] .projects-pill-pct')!
  expect(percent).not.toHaveAttribute('data-slide')
  expect(percent.style.translate).toBe('')
  // The month under the column's edge moves to it; content under the column is clipped at the scroll.
  const months = [...chart.querySelectorAll<HTMLElement>('.projects-month')]
  const month = months.find(month => Number(month.dataset.at) <= left + 8 && left + 8 <= Number(month.dataset.next) - 44)
  if (month) expect(slid(month)).toBeCloseTo(left + 8 - Number(month.dataset.at))
  for (const other of months.filter(other => other !== month && Number(other.dataset.at) > left + 8)) expect(slid(other)).toBe(0)
  for (const clipped of chart.querySelectorAll<HTMLElement>('.projects-time-scale, .projects-gridlines, .projects-track')) {
    expect(clipped.style.clipPath).toBe(`inset(-12px -12px -12px ${left}px)`)
  }

  // Back at the start only what begins within 8px of the column's edge is nudged clear of it.
  scroll(0)
  for (const slot of slots) for (const part of parts(slot)) expect(slid(part)).toBeCloseTo(Math.max(0, Math.min(8 - at(slot), room(slot))))
  expect(parts(first).map(slid).every(value => value < room(first) / 2)).toBe(true)

  // A zoom re-renders the pills at new places; the slide follows the scroll the chart settles on.
  scroll(left)
  fireEvent.keyDown(chart, { key: '+' })
  for (const slot of chart.querySelectorAll<HTMLElement>('.projects-slot[data-shift-max]')) {
    const shift = Math.max(0, Math.min(chart.scrollLeft + 8 - at(slot), room(slot)))
    for (const part of parts(slot)) expect(slid(part)).toBeCloseTo(shift)
  }
})

describe('sub-project groups', () => {
  const node = (id: string, extra: Partial<TimelineSubProjectInput> = {}): TimelineSubProjectInput => ({ id, projectId: 'p1', parentId: null, name: id, prefix: null, sortOrder: 0, createdAt: 0, ...extra })
  // 首頁改版 has 設計 (文案 under it) and 開發; 更新與重啟 has none and keeps its single block.
  const grouped: TimelineData = {
    ...board,
    subProjects: [node('設計'), node('文案', { parentId: '設計' }), node('開發', { sortOrder: 1 })],
    tasks: [
      task('首頁草圖', 'p1', { subProjectId: '設計' }), task('標語', 'p1', { subProjectId: '文案' }), task('版面實作', 'p1', { subProjectId: '開發' }),
      task('舊稿', 'p1', { subProjectId: '開發', status: 'done', completedAt: NOW - DAY_MS }), task('雜項', 'p1'),
      task('重啟流程', 'p2'), task('檢查點', 'p2', { parentTaskId: '重啟流程' })
    ],
    items: []
  }
  const groups = () => [...document.querySelectorAll('.projects-group-label')].map(label => label.getAttribute('aria-label'))
  const summaries = () => [...document.querySelectorAll('.projects-group-summary')].map(bar => bar.textContent)
  const summary = (name: string) => [...document.querySelectorAll<HTMLElement>('.projects-group-summary')].find(bar => bar.textContent!.startsWith(`${name} ·`))!
  const label = (name: string) => screen.getByRole('button', { name: new RegExp(`^(展開|收合)「${name}」，`) })
  const zoom = (level: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^縮放/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: level }))
  }
  const menu = (item: string) => {
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(screen.getByRole('menuitem', { name: item }))
  }

  it('groups a project with sub-projects into rows in tree order, 未分組 last, and leaves other projects as they were', async () => {
    await page({ data: grouped })
    showFragments()
    expect(groups()).toEqual(['收合「設計」，2 項', '收合「文案」，1 項', '收合「開發」，2 項，完成 1', '收合「未分組」，1 項'])
    expect(pills()).toEqual(['首頁草圖', '標語', '版面實作', '雜項', '重啟流程'])
    expect(screen.getByRole('region', { name: '首頁改版' })).toHaveAttribute('data-grouped')
    expect(screen.getByRole('region', { name: '更新與重啟' })).not.toHaveAttribute('data-grouped')
    // Each group's row in the column is indented by its depth.
    expect((label('文案') as HTMLElement).style.getPropertyValue('--depth')).toBe('1')
  })

  it('folds a group into one summary bar with its count and done work, and opens it again from the bar', async () => {
    await page({ data: grouped })
    showFragments()
    fireEvent.click(label('設計'))
    expect(label('設計')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /^收合「文案」，/ })).toBeNull()
    expect(pills()).toEqual(['版面實作', '雜項', '重啟流程'])
    expect(summaries()).toEqual(['設計 · 2 項'])
    fireEvent.click(summary('設計'))
    expect(pills()).toEqual(['首頁草圖', '標語', '版面實作', '雜項', '重啟流程'])
    // 全部收合 folds every group, 全部展開 opens them.
    menu('全部收合')
    expect(summaries()).toEqual(['設計 · 2 項', '開發 · 2 項 · 完成 1', '未分組 · 1 項'])
    menu('全部展開')
    expect(summaries()).toEqual([])
  })

  it('keeps each group’s finished tasks behind one chip unless done work is hidden or filtered for', async () => {
    await page({ data: grouped })
    showFragments()
    const chip = screen.getByRole('button', { name: '展開「開發」已完成的 1 項' })
    expect(pills()).not.toContain('舊稿')
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    expect(pills()).toEqual(['首頁草圖', '標語', '版面實作', '舊稿', '雜項', '重啟流程'])
    fireEvent.click(screen.getByRole('button', { name: '隱藏已完成' }))
    expect(screen.queryByRole('button', { name: /已完成的/ })).toBeNull()
    expect(pills()).not.toContain('舊稿')
    fireEvent.click(screen.getByRole('button', { name: '隱藏已完成' }))
    fireEvent.click(screen.getByRole('button', { name: /^狀態篩選/ }))
    fireEvent.click(screen.getByRole('button', { name: '已完成' }))
    expect(screen.queryByRole('button', { name: /已完成的/ })).toBeNull()
    expect(pills()).toEqual(['舊稿'])
  })

  it('shows every group as a summary bar zoomed out below 40%, and zooming back restores the user’s own folds', async () => {
    await page({ data: grouped })
    showFragments()
    fireEvent.click(label('開發'))
    zoom('50%')
    expect(summaries()).toEqual(['開發 · 2 項 · 完成 1'])
    zoom('25%')
    expect(summaries()).toEqual(['設計 · 2 項', '開發 · 2 項 · 完成 1', '未分組 · 1 項'])
    expect(pills()).toEqual(['重啟流程'])
    // Opening one while zoomed out shows its own tasks, its child groups still as bars, and lasts only while zoomed out.
    fireEvent.click(summary('設計'))
    expect(pills()).toEqual(['首頁草圖', '重啟流程'])
    expect(summaries()).toEqual(['文案 · 1 項', '開發 · 2 項 · 完成 1', '未分組 · 1 項'])
    zoom('100%')
    expect(groups()).toEqual(['收合「設計」，2 項', '收合「文案」，1 項', '展開「開發」，2 項，完成 1', '收合「未分組」，1 項'])
    expect(summaries()).toEqual(['開發 · 2 項 · 完成 1'])
    zoom('25%')
    expect(summaries()).toEqual(['設計 · 2 項', '開發 · 2 項 · 完成 1', '未分組 · 1 項'])
  })

  it('reveals a search hit inside a folded group, and the fold returns when the search clears', async () => {
    await page({ data: grouped })
    showFragments()
    fireEvent.click(label('設計'))
    const field = screen.getByRole('searchbox', { name: '搜尋專案或任務' })
    fireEvent.change(field, { target: { value: '標語' } })
    expect(pills()).toEqual(['標語'])
    expect(groups()).toEqual(['收合「設計」，1 項', '收合「文案」，1 項'])
    fireEvent.change(field, { target: { value: '' } })
    expect(label('設計')).toHaveAttribute('aria-expanded', 'false')
  })

  it('turns grouping off from the toolbar, remembering it on this device', async () => {
    const { device } = await page({ data: grouped })
    showFragments()
    const toggle = screen.getByRole('button', { name: '依子專案分組' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(device()).toMatchObject({ grouping: false }))
    expect(groups()).toEqual([])
    expect(pills()).toEqual(['首頁草圖', '標語', '版面實作', '舊稿', '雜項', '重啟流程'])
  })

  it('behaves as before on a host that sends no sub-projects', async () => {
    await page()
    showFragments()
    expect(screen.queryByRole('button', { name: '依子專案分組' })).toBeNull()
    expect(groups()).toEqual([])
    expect(document.querySelector('[data-grouped]')).toBeNull()
    expect(pills()).toEqual(['寫規格', '等你看稿', '卡住的匯入', '重啟流程'])
  })
})

describe('sub-project groups, after review', () => {
  const node = (id: string, extra: Partial<TimelineSubProjectInput> = {}): TimelineSubProjectInput => ({ id, projectId: 'p1', parentId: null, name: id, prefix: null, sortOrder: 0, createdAt: 0, ...extra })
  const subProjects = [node('設計'), node('文案', { parentId: '設計' }), node('開發', { sortOrder: 1 })]
  const data: TimelineData = {
    ...board, subProjects, items: [item('確認', { turn: 'human' })],
    tasks: [
      task('首頁草圖', 'p1', { subProjectId: '設計' }), task('標語', 'p1', { subProjectId: '文案' }), task('版面實作', 'p1', { subProjectId: '開發' }),
      task('舊稿', 'p1', { subProjectId: '開發', status: 'done', completedAt: NOW - DAY_MS }),
      // A finished parent whose sub-task now waits on the user.
      task('收尾', 'p1', { subProjectId: '開發', status: 'done', completedAt: NOW }), task('確認', 'p1', { parentTaskId: '收尾' }),
      task('重啟流程', 'p2')
    ]
  }
  const chips = () => [...document.querySelectorAll('.projects-done-chip')].map(chip => chip.getAttribute('aria-label'))

  it('never hides what 需處理 or a status filter keeps behind the done chip, and counts the chip as the header does', async () => {
    await page({ data })
    showFragments()
    expect(chips()).toEqual(['展開「開發」已完成的 1 項'])
    expect(pills()).toContain('收尾')
    fireEvent.click(screen.getByRole('button', { name: /^僅顯示需使用者處理/ }))
    expect(chips()).toEqual([])
    expect(pills()).toEqual(['收尾'])
    fireEvent.click(screen.getByRole('button', { name: /^僅顯示需使用者處理/ }))
    fireEvent.click(screen.getByRole('button', { name: /^狀態篩選/ }))
    fireEvent.click(screen.getByRole('button', { name: '進行中' }))
    expect(chips()).toEqual([])
  })

  it('names each group’s rows for screen readers and points its header at them', async () => {
    await page({ data })
    showFragments()
    const list = screen.getByRole('list', { name: '設計' })
    expect(within(list).getAllByRole('listitem').map(row => row.querySelector('.projects-pill-title')?.textContent)).toEqual(['首頁草圖'])
    expect(screen.getByRole('button', { name: /^收合「設計」，/ })).toHaveAttribute('aria-controls', list.id)
    expect(within(screen.getByRole('list', { name: '開發' })).getByRole('button', { name: '展開「開發」已完成的 1 項' })).toBeInTheDocument()
  })

  it('keeps group names with the column collapsed: indented rows, and the name on each open group’s line', async () => {
    await page({ data, stored: { columnWidth: 52 } })
    showFragments()
    expect([...document.querySelectorAll('.projects-group-tag')].map(tag => tag.textContent)).toEqual(['設計', '文案', '開發'])
    expect((screen.getByRole('button', { name: /^收合「文案」，/ }) as HTMLElement).style.getPropertyValue('--depth')).toBe('1')
    expect(screen.getByRole('list', { name: '文案' })).toBeInTheDocument()
  })

  it('draws a project as before when none of its shown tasks sits on a node, and finds a group by its name', async () => {
    await page({ data: { ...data, tasks: [task('雜項', 'p1'), task('重啟流程', 'p2')], items: [] } })
    expect(document.querySelector('[data-grouped]')).toBeNull()
    expect(document.querySelector('.projects-group-label')).toBeNull()
    cleanup()
    await page({ data })
    const field = screen.getByRole('searchbox', { name: '搜尋專案或任務' })
    fireEvent.change(field, { target: { value: '文案' } })
    expect(pills()).toEqual(['標語'])
    fireEvent.change(field, { target: { value: '設計' } })
    expect(pills()).toEqual(['首頁草圖', '標語'])
  })
})

it('drops a slide an earlier scroll left on a label once a zoom takes its room away', async () => {
  // A two-day task: at 100% its bar has 8px past the status icon to slide; at 25% it is icon-wide and cannot slide.
  await page({ data: { ...board, tasks: [task('短', 'p1', { createdAt: NOW - 1.5 * DAY_MS, dueDate: '2026-11-24' }), task('重啟流程', 'p2')], items: [] } })
  showFragments()
  const chart = screen.getByRole('region', { name: '專案時間軸' })
  const slot = [...chart.querySelectorAll<HTMLElement>('.projects-slot')].find(row => row.textContent!.includes('短'))!
  expect(Number(slot.dataset.shiftMax)).toBeGreaterThan(0)
  chart.scrollLeft = Number(slot.dataset.x) - 4
  fireEvent.scroll(chart)
  const parts = [...slot.querySelectorAll<HTMLElement>('[data-slide]')]
  expect(parts.every(part => parseFloat(part.style.translate) > 0)).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /^縮放/ }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: '25%' }))
  expect(slot).not.toHaveAttribute('data-shift-max')
  expect(parts.map(part => part.style.translate)).toEqual(parts.map(() => ''))
})
