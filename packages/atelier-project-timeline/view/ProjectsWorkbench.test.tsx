// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectsWorkbench, normalizeLayout, type TimelineData } from './ProjectsWorkbench'
import { DAY_MS, type TimelineItemInput, type TimelineTaskInput } from './project-timeline'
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
