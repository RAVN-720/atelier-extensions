import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { Task } from '../../../shared/types'
import { stageReviewContent } from '../../../shared/stage-review-content'
import { mergeTestReport } from '@atelier-host/src/shared/fixtures/merge-test-report'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import { closeLocalForTests, writeLocal } from '../../canvas/canvas-db'
import { pageAnchor, pageSlot, type CanvasDraft } from '../../canvas/canvas-model'
import { canvasStore, resetCanvasStoresForTests } from '../../canvas/canvas-store'
import { resetCanvasImagesForTests } from '../../canvas/canvas-images'
import { canvasHost, groupedDoc, repaint, sourceCanvas, reviewCanvas, reviewDoc, secondRound, thread, type CanvasHost } from '../../test-fixtures/review-canvas'
import { regroup, type MockCanvas } from '../../canvas/canvas-mock'
import { CallError, type WorkspaceAction } from '../../transport'
import { resetScreenCommentsForTest, useScreenComments } from '../screen-comment-store'
import { TaskDetail } from '@atelier-host/src/client/screens/WorkDetail'

vi.mock('../../canvas/canvas-crop', () => ({ uploadCrop: vi.fn(async () => null) }))
vi.mock('../screen-comment-send', async original => ({ ...await original<typeof import('../screen-comment-send')>(), prepareScreenNotes: vi.fn(async (_client: unknown, _report: unknown, sent: unknown) => ({ block: '畫面意見', attachments: ['/store/note.png'], sent })) }))
vi.mock('@atelier-host/src/client/screens/MobileWorkflowDetail', () => ({ MobileWorkflowDetail: ({ aboveComposer }: { aboveComposer?: ReactNode }) => <section aria-label="完整流程">{aboveComposer}</section> }))
class TestPointerEvent extends MouseEvent {
  pointerId: number
  pointerType: string
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; this.pointerType = init.pointerType ?? 'mouse' }
}
// Many files share the machine; nothing here asserts on how long a step takes.
configure({ asyncUtilTimeout: 15000, defaultHidden: true })
let phone = false
beforeEach(() => {
  phone = false
  localStorage.removeItem('atelier.canvas.tray')
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  if (typeof globalThis.PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', TestPointerEvent)
  // Reduced motion: closing and springs finish at once.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') || (phone && query.includes('719px')), media: query, addEventListener() {}, removeEventListener() {} }))
})
afterEach(async () => { cleanup(); resetCanvasStoresForTests(); await closeLocalForTests(); resetCanvasImagesForTests(); resetScreenCommentsForTest(); vi.unstubAllGlobals() })

const merge = mergeTestReport({ structured: true })
const report = stageReviewContent(merge).testReport!
const taskId = merge.task.id, visit = merge.stage.visitId
/** The merge decision's task, its canvases answered by the mock (whose task is this one). */
function setup(canvases: MockCanvas[] = [reviewCanvas()], arrange: (host: CanvasHost) => void = () => {}): CanvasHost & { action: ReturnType<typeof vi.fn>; view: ReturnType<typeof render>; refresh: () => Promise<void>; store: () => ReturnType<typeof canvasStore> } {
  for (const canvas of canvases) if (canvas.decisionVisitId === 'visit') {
    canvas.decisionVisitId = visit
    canvas.revisions = canvas.revisions.map(revision => revision.visitId === 'visit' ? { ...revision, visitId: visit, recordId: report.recordId! } : revision)
  }
  const host = canvasHost(canvases, path => path === 'task.workflowState' ? { activeStages: [merge.stage], records: merge.records }
    : path === 'workflow.get' ? { id: 'wf', nodes: [], edges: [] }
      : path === 'task.readOutputFile' ? { path: '', name: 'shot.png', size: 4, kind: 'image', mimeType: 'image/png', dataBase64: 'AAAA' } : null, taskId)
  arrange(host)
  const action = vi.fn(async (path: string, input: { visitId: string; canvasRevisions?: Record<string, number>; canvasItems?: string[] }) =>
    path === 'task.completeStage' && input.canvasRevisions ? host.mock.complete(input.visitId, input.canvasRevisions, input.canvasItems) : { ok: true })
  let sampledAt = 1
  const element = () => <TaskDetail task={merge.task as Task} client={host.client} action={action as unknown as WorkspaceAction} sampledAt={sampledAt} disabled={false} onAsk={() => {}}/>
  const view = render(element())
  return { ...host, action, view, store: () => canvasStore(host.client, taskId), refresh: async () => { sampledAt++; await act(async () => { view.rerender(element()); await canvasStore(host.client, taskId).reread() }) } }
}
/** A canvas is a page of the task: its tab, then 全螢幕. */
async function card(title = '測試結果') {
  const tab = await screen.findByRole('tab', { name: new RegExp(`^${title}`) })
  if (tab.getAttribute('aria-selected') !== 'true') fireEvent.click(tab)
  return within(document.getElementById(tab.getAttribute('aria-controls')!)!).findByRole('button', { name: '全螢幕' })
}
async function openViewer(title?: string) {
  fireEvent.click(await card(title))
  const viewer = await screen.findByRole('dialog')
  await waitFor(() => expect(viewer.querySelector('[aria-busy="true"]')).toBeNull())
  return viewer
}
/** Drag over a picture: 40,40 → 200,100 of 400 × 200. */
async function drag(viewer: HTMLElement, alt: string) {
  const canvas = (await within(viewer).findByAltText(alt)).parentElement!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200, x: 0, y: 0, toJSON() {} } as DOMRect)
  const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0 })
  fireEvent.pointerDown(canvas, at(40, 40)); fireEvent.pointerMove(canvas, at(200, 100)); fireEvent.pointerUp(canvas, at(200, 100))
}
const key = (name: string, target: Element | Document = document, init: KeyboardEventInit = {}) => fireEvent.keyDown(target, { key: name, ...init })
const title = (viewer: HTMLElement) => viewer.getAttribute('aria-label')
const composer = (viewer: HTMLElement) => within(viewer).getByRole('textbox')
/** The list shows each thread's first words; its replies are read after opening it. */
const openThread = (viewer: HTMLElement, index = 0) => fireEvent.click(within(viewer).getAllByRole('button', { name: /^查看對話串/ })[index])
const back = (viewer: HTMLElement) => fireEvent.click(within(viewer).getByRole('button', { name: '回到這一頁的意見' }))
/** What a decision says when no canvas was on screen. */
const NOTHING_SEEN = { canvasRevisions: {}, canvasItems: [] }
/** An answer that comes when the test says so. */
function later<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  promise.catch(() => {})
  return { promise, resolve, reject }
}
const threadsOf = (host: CanvasHost) => host.mock.canvases[0].threads

describe('writing a comment', () => {
  it('drag, type, Enter: the region is drawn, the composer takes focus and Enter posts it', async () => {
    const host = setup()
    const viewer = await openViewer()
    await drag(viewer, '調整售價 修改後')
    const input = composer(viewer)
    expect(input).toHaveFocus()
    expect(input).toHaveAccessibleName('意見 1')
    fireEvent.change(input, { target: { value: '太擠' } })
    key('Enter', input)
    expect(within(viewer).getByText('太擠')).toBeInTheDocument()
    expect(within(viewer).getByRole('button', { name: '意見 1' })).toBeInTheDocument()
    // Focus leaves the field, so the arrow keys page on.
    expect(viewer).toHaveFocus()
    await waitFor(() => expect(threadsOf(host)).toMatchObject([{ anchor: { pageId: 'p-1', blockId: 'after', shape: { kind: 'region' } }, anchorRev: 1, messages: [{ body: '太擠' }] }]))
    const { shape } = threadsOf(host)[0].anchor
    expect(shape.kind === 'region' && Object.values(shape.rect).map(value => Math.round(value * 100) / 100)).toEqual([0.1, 0.2, 0.4, 0.3])
    expect(within(viewer).getByText('這一頁 1 則')).toBeInTheDocument()
  })

  it('the Enter that ends an input method does not send, Shift+Enter neither', async () => {
    const host = setup()
    const viewer = await openViewer()
    key('c')
    const input = composer(viewer)
    expect(input).toHaveFocus()
    fireEvent.change(input, { target: { value: 'ㄊㄞ' } })
    key('Enter', input, { isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    key('Enter', input, { shiftKey: true })
    expect(host.calls('canvas.comment')).toEqual([])
    expect(input).toHaveValue('ㄊㄞ')
  })

  it('a refresh keeps the field, its focus and its words, and shows no skeleton', async () => {
    const host = setup()
    const viewer = await openViewer()
    await drag(viewer, '調整售價 修改後')
    const input = composer(viewer)
    fireEvent.change(input, { target: { value: '打到一半' } })
    const picture = within(viewer).getByAltText('調整售價 修改後')
    let release!: () => void
    host.hold.set('canvas.list', new Promise<void>(resolve => { release = resolve }))
    const refreshed = host.refresh()
    expect(viewer.querySelector('.loading-skeleton')).toBeNull()
    release(); await refreshed
    // A newer thread arrives from the phone.
    host.mock.call('canvas.comment', { id: 'x', messageId: 'xm', itemId: 'xi', canvasId: 'c1', anchor: { pageId: 'p-1', blockId: null, shape: { kind: 'page' } }, anchorRev: 1, body: '手機上寫的' })
    await host.refresh()
    expect(within(viewer).getByText('手機上寫的')).toBeInTheDocument()
    expect(composer(viewer)).toBe(input)
    expect(input).toHaveFocus()
    expect(input).toHaveValue('打到一半')
    expect(within(viewer).getByAltText('調整售價 修改後')).toBe(picture)
    expect(viewer.querySelector('.loading-skeleton')).toBeNull()
  })

  it('a comment whose page changed shows the picture it was drawn on instead of a misplaced region', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })])
    const viewer = await openViewer()
    expect(await within(viewer).findByRole('button', { name: '意見 1' })).toBeInTheDocument()
    host.mock.publish('c1', repaint('p-1'))
    await host.refresh()
    expect(await within(viewer).findByAltText('意見 1 當時的畫面')).toBeInTheDocument()
    expect(within(viewer).queryByRole('button', { name: '意見 1' })).toBeNull()
  })

})

describe('keys', () => {
  it('← → pages, [ ] canvases, C comments on the page, Esc closes the composer and then the viewer', async () => {
    setup([reviewCanvas(), reviewCanvas({ id: 'c2', key: 'design', title: '設計', docs: [{ ...reviewDoc(), pages: reviewDoc().pages.slice(0, 1).map(page => ({ ...page, id: 'd-1', title: '問題' })) }] })])
    const opener = await card()
    opener.focus()
    const viewer = await openViewer()
    key('ArrowRight')
    expect(title(viewer)).toBe('測試結果：修改貨架分組')
    expect(within(viewer).getByLabelText('第 2 個，共 3 個')).toBeInTheDocument()
    key('ArrowLeft'); key('ArrowLeft')
    expect(title(viewer)).toBe('測試結果：調整售價')
    key(']')
    await waitFor(() => expect(title(viewer)).toBe('設計：問題'))
    key('[')
    await waitFor(() => expect(title(viewer)).toBe('測試結果：調整售價'))
    key('c')
    const input = composer(viewer)
    expect(input).toHaveFocus()
    // Interior caret edits stay in the field.
    fireEvent.change(input, { target: { value: 'ABC' } })
    ;(input as HTMLTextAreaElement).setSelectionRange(1, 1)
    for (const name of ['ArrowRight', ']', 'c', '1']) key(name, input)
    expect(title(viewer)).toBe('測試結果：調整售價')
    key('Escape', input)
    expect(screen.getByRole('dialog')).toBe(viewer)
    key('Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(opener).toHaveFocus()
  })

  it.each([
    ['', 0, 0, {}, true], ['ABC', 3, 3, {}, true], ['ABC', 1, 1, {}, false],
    ['ABC', 0, 3, {}, false], ['', 0, 0, { isComposing: true }, false], ['', 0, 0, { keyCode: 229 }, false],
    ['', 0, 0, { ctrlKey: true }, false], ['', 0, 0, { shiftKey: true }, false]
  ])('pages from the composer only at an unselected edge: %j / %i / %i / %j', async (text, start, end, modifiers, turns) => {
    localStorage.setItem('atelier.canvas.tray', 'open')
    const host = setup(), viewer = await openViewer()
    key('c')
    const input = composer(viewer) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: text } }); input.setSelectionRange(start, end)
    fireEvent.keyDown(input, { key: 'ArrowRight', ...modifiers })
    expect(title(viewer)).toBe(turns ? '測試結果：修改貨架分組' : '測試結果：調整售價')
    expect(threadsOf(host)).toEqual([])
    if (turns) {
      key('ArrowLeft')
      expect(composer(viewer)).toHaveValue(text)
    }
  })

  it('Tab picks a canvas mention before the viewer focus trap and preserves adjacent words', async () => {
    const host = setup(), viewer = await openViewer()
    key('c')
    const input = composer(viewer) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '@agentABC', selectionStart: 6, selectionEnd: 6 } })
    fireEvent.select(input)
    await within(viewer).findByRole('listbox')
    key('ArrowRight', input)
    expect(title(viewer)).toBe('測試結果：調整售價')
    key('Tab', input)
    expect(input).toHaveValue('@agent ABC')
    expect(input).toHaveFocus()
    expect(threadsOf(host)).toEqual([])
  })

})

describe('the last round', () => {
  it('opens on 上一輪的意見; 可以 verifies and moves on, 還要改 reopens with words', async () => {
    const host = setup([secondRound()])
    const viewer = await openViewer()
    expect(title(viewer)).toBe('測試結果：上一輪的意見')
    const list = within(viewer).getByRole('navigation', { name: '上一輪的意見' })
    expect(within(viewer).getByRole('region', { name: '你當時看到的' })).toHaveTextContent('標題用「建立」')
    expect(within(viewer).getByRole('region', { name: '現在' })).toHaveTextContent('已改已處理：標題用「建立」')
    expect(within(viewer).getByAltText('意見 1 當時的畫面')).toBeInTheDocument()
    fireEvent.click(within(viewer).getByRole('button', { name: '可以' }))
    await waitFor(() => expect(threadsOf(host)[0].items[0].state).toBe('verified'))
    // The answered one stays listed with its state; the next one is on screen.
    expect(within(list).getByRole('img', { name: '可以' })).toBeInTheDocument()
    expect(within(viewer).getByRole('region', { name: '現在' })).toHaveTextContent('沒做到這一版做不到')
    fireEvent.click(within(viewer).getByRole('button', { name: '還要改' }))
    expect(composer(viewer)).toHaveFocus()
    fireEvent.change(composer(viewer), { target: { value: '先拿掉結束日期' } })
    key('Enter', composer(viewer))
    await waitFor(() => expect(threadsOf(host)[1].items.map(item => item.state)).toEqual(['reopened', 'open']))
    expect(host.calls('canvas.reopenItem')).toMatchObject([{ itemId: 'i2', body: '先拿掉結束日期' }])
    expect(within(list).getByRole('img', { name: '還要改' })).toBeInTheDocument()
    // A step that reported nothing: the waiting decision still answers.
    fireEvent.click(within(viewer).getByRole('button', { name: '可以' }))
    await waitFor(() => expect(threadsOf(host)[2].items[0].state).toBe('verified'))
  })

})

describe('the decision', () => {
  const back = () => screen.findByRole('button', { name: /^退回審查 · \d+ 項/ })
  it('sends back first while items wait: the sheet lists them all, 拿掉 takes one out, and the revisions looked at go along', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠'), thread(2, 'p-2', '字太小')] }), reviewCanvas({ id: 'c2', key: 'design', title: '設計', threads: [{ ...thread(1, 'p-1', '補一張圖'), id: 'dt', items: [{ ...thread(1, 'p-1', '補一張圖').items[0], id: 'di', threadId: 'dt' }] }] })])
    const option = await back()
    expect(option).toHaveTextContent('退回審查 · 3 項')
    expect(option).toHaveAttribute('data-tone', 'primary')
    await waitFor(() => expect(option).not.toHaveAttribute('aria-disabled'))
    fireEvent.change(screen.getByRole('textbox', { name: '補充回饋' }), { target: { value: '其他都可以' } })
    await act(async () => { fireEvent.click(option) })
    const sheet = await screen.findByRole('dialog', { name: '退回審查' })
    expect(await within(sheet).findByRole('heading', { name: '要改 3 項' })).toBeInTheDocument()
    expect(within(sheet).getByText('測試結果 · 修改貨架分組')).toBeInTheDocument()
    expect(within(sheet).getByText('其他都可以')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: '拿掉意見 2' }))
    expect(within(sheet).getByRole('heading', { name: '要改 2 項' })).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: '放回意見 2' })).toBeInTheDocument()
    expect(host.action).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: '退回審查' })) })
    await waitFor(() => expect(host.action).toHaveBeenCalledWith('task.completeStage', { taskId, visitId: visit, condition: 'return_to_review', feedback: '其他都可以', canvasRevisions: { c1: 1, c2: 1 }, canvasItems: ['i1', 'di'] }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(host.mock.canvases.map(canvas => canvas.threads.map(entry => entry.items[0].state))).toEqual([['sent', 'dropped'], ['sent']])
    expect(screen.getByRole('textbox', { name: '補充回饋' })).toHaveValue('')
  })

  it('a changed canvas sends nothing, names the pages and keeps everything until one was looked at', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })])
    const option = await back()
    await waitFor(() => expect(option).not.toHaveAttribute('aria-disabled'))
    await openViewer(); key('Escape'); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.change(screen.getByRole('textbox', { name: '補充回饋' }), { target: { value: '其他都可以' } })
    host.mock.publish('c1', repaint('p-2'))
    await act(async () => { fireEvent.click(option) })
    const sheet = await screen.findByRole('dialog', { name: '退回審查' })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: '退回審查' })) })
    expect(await within(sheet).findByText(/你看過之後「測試結果」第 2 頁更新了/)).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: '退回審查' })).toBeDisabled()
    expect(within(sheet).getByText('太擠')).toBeInTheDocument()
    expect(threadsOf(host)[0].items[0].state).toBe('open')
    expect(screen.getByRole('textbox', { name: '補充回饋', hidden: true })).toHaveValue('其他都可以')
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: '看更新' })) })
    const viewer = await screen.findByRole('dialog', { name: '測試結果：修改貨架分組' })
    await waitFor(() => expect(host.store().get().changed).toEqual([]))
    await act(async () => { fireEvent.click(within(viewer).getByRole('button', { name: /^退回審查/ })) })
    const again = await screen.findByRole('dialog', { name: '退回審查' })
    await act(async () => { fireEvent.click(within(again).getByRole('button', { name: '退回審查' })) })
    await waitFor(() => expect(host.action).toHaveBeenLastCalledWith('task.completeStage', expect.objectContaining({ feedback: '其他都可以', canvasRevisions: { c1: 2 } })))
    expect(threadsOf(host)[0].items[0].state).toBe('sent')
  })

})

describe('the panel', () => {

  it('a case without a page opens the report viewer, which then takes no local comments', async () => {
    setup()
    await card()
    const row = await waitFor(() => { const found = document.querySelector<HTMLElement>('[data-test-case="case-5"]'); if (!found) throw new Error('row not shown yet'); return found })
    await waitFor(() => expect(screen.queryByRole('button', { name: /畫面意見/ })).toBeNull())
    fireEvent.click(row)
    const viewer = await screen.findByRole('dialog', { name: /^測試案例/ })
    expect(within(viewer).queryByRole('textbox')).toBeNull()
  })

  it('posts this device\'s old comments once and shows the ones without a page', async () => {
    const host = canvasHost([reviewCanvas({ decisionVisitId: visit, revisions: [{ rev: 1, visitId: visit, recordId: report.recordId!, createdAt: 1 }] })], () => null, taskId)
    let api!: ReturnType<typeof useScreenComments>
    function Seed() { api = useScreenComments(host.client, taskId, visit); return null }
    const seed = render(<Seed/>)
    await waitFor(() => expect(api.ready).toBe(true))
    act(() => {
      api.add({ id: 'a', caseId: 'case-1', side: 'after', shape: { kind: 'point', point: { x: 0.5, y: 0.5 } }, text: '舊意見', createdAt: 1 })
      api.add({ id: 'b', caseId: 'case-99', side: 'after', shape: { kind: 'screen' }, text: '案例不在了', createdAt: 2 })
    })
    seed.unmount()
    const answer = host.call.getMockImplementation()!
    host.call.mockImplementation(async (path: string, input?: unknown) => path === 'task.workflowState' ? { activeStages: [merge.stage], records: merge.records } : answer(path, input))
    render(<TaskDetail task={merge.task as Task} client={host.client} action={vi.fn() as unknown as WorkspaceAction} sampledAt={1} disabled={false} onAsk={() => {}}/>)
    await waitFor(() => expect(threadsOf(host).map(entry => entry.id)).toEqual(['a']))
    const stray = await screen.findByRole('region', { name: '其他意見' })
    expect(stray).toHaveTextContent('案例不在了')
    expect(stray).not.toHaveTextContent('舊意見')
    await waitFor(() => expect(api.current().map(comment => comment.id)).toEqual(['b']))
    expect(host.calls('canvas.comment')).toHaveLength(1)
  })
})

describe('every word is accounted for', () => {
  const back = () => screen.findByRole('button', { name: /^退回審查/ })
  const ready = async (button: HTMLElement) => { await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled')); return button }
  const click = (element: HTMLElement) => act(async () => { fireEvent.click(element); await new Promise(resolve => setTimeout(resolve, 5)) })
  const merged = async () => ready(await screen.findByRole('button', { name: /^已合併/ }))
  const words = (pageId: string, text: string): CanvasDraft => ({ id: `draft-${pageId}`, slot: pageSlot(pageId), text, target: { kind: 'new', anchor: pageAnchor(pageId), anchorRev: 1, image: null }, live: true })
  const type = (host: ReturnType<typeof setup>, pageId: string, text: string) => act(() => { const { slot, target } = words(pageId, text); host.store().type('c1', slot, target, text) })
  const detailRead = (host: ReturnType<typeof setup>) => waitFor(() => expect(host.store().get().details.c1).toBeTruthy())
  const inSheet = async (name = '退回審查') => within(await screen.findByRole('dialog', { name }))
  const local = async (host: CanvasHost, comments: Array<{ id: string; caseId?: string }>) => {
    let api!: ReturnType<typeof useScreenComments>
    function Seed() { api = useScreenComments(host.client, taskId, visit); return null }
    const seed = render(<Seed/>)
    await waitFor(() => expect(api.ready).toBe(true))
    act(() => comments.forEach(({ id, caseId = 'case-1' }, index) => api.add({ id, caseId, side: 'after', shape: { kind: 'point', point: { x: 0.5, y: 0.5 } }, text: `舊意見${id}`, createdAt: index })))
    seed.unmount()
    return () => api.current().map(comment => comment.id)
  }

  const offline = new CallError('連線逾時，稍後會重新連線。', false)
  const decided = (host: ReturnType<typeof setup>) => host.action.mock.calls.filter(([path]) => path === 'task.completeStage').map(([, input]) => input as Record<string, unknown>)

  it('a canvas the person never saw refuses; when it cannot be read the sheet says why, can try again, or go without it', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '昨天寫的')] })], created => created.fail.set('canvas.list', offline))
    await click(await ready(await back()))
    const sheet = await inSheet()
    expect(decided(host)).toEqual([expect.objectContaining(NOTHING_SEEN)])
    expect(threadsOf(host)[0].items[0].state).toBe('open')
    expect(await sheet.findByText(/讀不到畫布：連線逾時/)).toBeInTheDocument()
    expect(sheet.getByText('意見會留在畫布上')).toBeInTheDocument()
    expect(sheet.getByRole('button', { name: '退回審查' })).toBeDisabled()
    await click(sheet.getByRole('button', { name: '重試' }))
    expect(sheet.getByRole('button', { name: '不帶畫布意見送出' })).toBeEnabled()
    await click(sheet.getByRole('button', { name: '不帶畫布意見送出' }))
    await waitFor(() => expect(decided(host)).toHaveLength(2))
    expect(decided(host)[1]).toEqual({ taskId, visitId: visit, condition: 'return_to_review', feedback: '' })
    expect(threadsOf(host)[0].items[0].state).toBe('open')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('what the sheet shows is never blanked by reading it again, and a refused decision that cannot be read again has the same way out', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })]); await detailRead(host)
    await click(await ready(await back()))
    const sheet = await inSheet()
    host.mock.call('canvas.comment', { id: 'x', messageId: 'xm', itemId: 'xi', canvasId: 'c1', anchor: pageAnchor('p-1'), anchorRev: 1, body: '手機剛寫的' })
    host.fail.set('canvas.get', offline); host.hold.set('canvas.list', new Promise(resolve => setTimeout(resolve, 60)))
    await click(sheet.getByRole('button', { name: '退回審查' }))
    expect(sheet.getByText('太擠')).toBeInTheDocument()
    expect(document.querySelector('.cv-sheet .loading-skeleton')).toBeNull()
    expect(await sheet.findByText(/讀不到畫布：連線逾時/)).toBeInTheDocument()
    expect(sheet.getByRole('button', { name: '不帶畫布意見送出' })).toBeEnabled()
    expect(sheet.getByRole('button', { name: '退回審查' })).toBeDisabled()
    expect(sheet.getByText('太擠')).toBeInTheDocument()
  })

  it('an item written elsewhere that the person was not shown refuses the choice, approving too, and is listed', async () => {
    const host = setup(); await detailRead(host)
    host.mock.call('canvas.comment', { id: 'x', messageId: 'xm', itemId: 'xi', canvasId: 'c1', anchor: pageAnchor('p-1'), anchorRev: 1, body: '手機剛寫的' })
    await click(await merged())
    await waitFor(() => expect(decided(host)).toEqual([expect.objectContaining({ condition: 'merged', canvasRevisions: { c1: 1 }, canvasItems: [] })]))
    expect(await (await inSheet('已合併')).findByText('手機剛寫的')).toBeInTheDocument()
    expect(await (await inSheet('已合併')).findByText('有新的意見，請看過再送出。')).toBeInTheDocument()
    // And again while the sheet is open.
    host.mock.call('canvas.comment', { id: 'y', messageId: 'ym', itemId: 'yi', canvasId: 'c1', anchor: pageAnchor('p-2'), anchorRev: 1, body: '又一則' })
    await click((await inSheet('已合併')).getByRole('button', { name: '已合併' }))
    const sheet = await inSheet('已合併')
    expect(await sheet.findByText('又一則')).toBeInTheDocument()
    expect(threadsOf(host).map(entry => entry.items[0].state)).toEqual(['open', 'open'])
    await click(sheet.getByRole('button', { name: '已合併' }))
    await waitFor(() => expect(threadsOf(host).map(entry => entry.items[0].state)).toEqual(['sent', 'sent']))
    expect(decided(host).at(-1)).toMatchObject({ canvasRevisions: { c1: 1 }, canvasItems: ['xi', 'yi'] })
  })

  it('a recording on the canvas is unsent: card, viewer and sheet wait for its words', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })]); await detailRead(host)
    act(() => host.store().setVoice(true))
    await click(await merged())
    expect(await (await inSheet('已合併')).findByText('錄音正在變成文字，請稍等一下再送出。')).toBeInTheDocument()
    await click((await inSheet('已合併')).getByRole('button', { name: '已合併' })); expect(host.action).not.toHaveBeenCalled()
    key('Escape'); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const viewer = await openViewer()
    await click(within(viewer).getByRole('button', { name: /^退回審查/ }))
    await click((await inSheet()).getByRole('button', { name: '退回審查' }))
    expect(host.action).not.toHaveBeenCalled()
    act(() => host.store().setVoice(false))
    await click((await inSheet()).getByRole('button', { name: '退回審查' }))
    await waitFor(() => expect(threadsOf(host)[0].items[0].state).toBe('sent'))
  })

  it('text left from before is listed, never posted unasked, and holds the decision until it is added or given up', async () => {
    vi.stubGlobal('indexedDB', indexedDB); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const host = setup([reviewCanvas()], created => {
      const key = (id: string) => [JSON.stringify([created.client.connection.url, taskId]), 'c1', id]
      void writeLocal(['p-1', 'p-2'].map(page => ({ key: key(`draft-${page}`), row: { canvasId: 'c1', draft: { id: `draft-${page}`, slot: pageSlot(page), text: `上次 ${page}`, target: words(page, '').target } } })), [])
    })
    await detailRead(host); await waitFor(() => expect(host.store().unsent()).toHaveLength(2))
    const viewer = await openViewer(); key('ArrowRight'); key('ArrowLeft'); key('Escape'); await waitFor(() => expect(viewer).not.toBeInTheDocument())
    expect(threadsOf(host)).toEqual([])
    await click(await merged())
    let sheet = await inSheet('已合併')
    expect(sheet.getByRole('heading', { name: '先處理 2 則' })).toBeInTheDocument()
    await click(sheet.getByRole('button', { name: '已合併' }))
    expect(await sheet.findByText(/則意見沒有送到主機/)).toBeInTheDocument()
    expect(host.action).not.toHaveBeenCalled()
    await click(sheet.getAllByRole('button', { name: '加入' })[0]); await click(sheet.getByRole('button', { name: '捨棄' }))
    sheet = await inSheet('已合併')
    expect(sheet.queryByRole('heading', { name: /先處理/ })).toBeNull()
    await waitFor(() => expect(threadsOf(host).map(entry => entry.messages[0].body)).toEqual(['上次 p-1']))
    host.view.unmount(); await new Promise(resolve => setTimeout(resolve, 20))
    expect(threadsOf(host)).toHaveLength(1)
  })

  it('deciding from the old viewer takes its comments, the one being typed too, to the canvas that appeared meanwhile', async () => {
    const host = setup([]); await host.refresh()
    const row = await waitFor(() => { const found = document.querySelector<HTMLElement>('[data-test-case="case-1"]'); if (!found) throw new Error('row not shown yet'); return found })
    fireEvent.click(row)
    const viewer = await screen.findByRole('dialog', { name: /^測試案例/ })
    fireEvent.change(within(viewer).getByRole('textbox'), { target: { value: '已經加入的' } }); fireEvent.keyDown(within(viewer).getByRole('textbox'), { key: 'Enter' })
    host.mock.canvases.push(reviewCanvas({ decisionVisitId: visit, revisions: [{ rev: 1, visitId: visit, recordId: report.recordId!, createdAt: 1 }] }))
    host.mock.publish('c1', doc => doc); await host.refresh(); await detailRead(host)
    // Whatever decides while it is open: its own footer, or the card's keys.
    await act(async () => { host.store().get().decision!.choose('return_to_review'); await new Promise(resolve => setTimeout(resolve, 5)) })
    expect((await inSheet()).getByText('已經加入的')).toBeInTheDocument()
    expect(decided(host)).toEqual([])
    await waitFor(() => expect(threadsOf(host).map(entry => entry.messages[0].body)).toEqual(['已經加入的']))
  })

  it('words refused where they were said can become a comment of their own, go with the feedback, or be given up', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })]); await detailRead(host)
    host.fail.set('canvas.editMessage', new CallError('這則意見已送出，不能再改；可以另外回一則。', true, 'canvas_item_sent'))
    const refuse = async (text: string) => {
      act(() => { host.store().type('c1', pageSlot('p-1'), { kind: 'edit', threadId: 't1', messageId: 'm1', expected: '太擠' }, text); host.store().settleTyped() })
      await waitFor(() => expect(host.store().unsent()[0]?.error).toBe('這則意見已送出，不能再改；可以另外回一則。'))
    }
    await refuse('換個說法')
    await click(await ready(await back()))
    const sheet = await inSheet(), row = () => within(sheet.getByText('換個說法').closest('li')!)
    expect(row().getAllByRole('button').map(button => button.textContent)).toEqual(['改成新意見', '放進補充回饋', '捨棄'])
    await click(row().getByRole('button', { name: '改成新意見' }))
    await waitFor(() => expect(threadsOf(host).map(entry => entry.messages[0].body)).toEqual(['太擠', '換個說法']))
    key('Escape'); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await refuse('又一個說法')
    const viewer = await openViewer()
    await click(within(viewer).getByRole('button', { name: '放進補充回饋' }))
    expect(host.store().unsent()).toEqual([])
    key('Escape'); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('textbox', { name: '補充回饋' })).toHaveValue('又一個說法')
  })

  it('the host switching canvases off leaves the words on the panel, and they can go with the feedback', async () => {
    const host = setup(); await detailRead(host)
    host.mock.off = true; type(host, 'p-1', '寫到一半'); act(() => { host.store().settleTyped() })
    await waitFor(() => expect(host.store().unsent()[0]?.error).toBe('畫布已關閉。'))
    await host.refresh()
    const loose = within(await screen.findByRole('region', { name: '其他意見' }))
    await click(await merged())
    expect(host.action).not.toHaveBeenCalled()
    await click((await inSheet('已合併')).getByRole('button', { name: '關閉（Esc）' }))
    await click(loose.getByRole('button', { name: '放進補充回饋' }))
    expect(screen.getByRole('textbox', { name: '補充回饋' })).toHaveValue('寫到一半')
    await click(await merged())
    await waitFor(() => expect(host.action).toHaveBeenCalledWith('task.completeStage', { taskId, visitId: visit, condition: 'merged', feedback: '寫到一半', ...NOTHING_SEEN }))
  })

  it('two presses before the screen follows send once', async () => {
    const host = setup(); await card(); await detailRead(host)
    const option = await merged()
    await act(async () => { fireEvent.click(option); fireEvent.click(option); await new Promise(resolve => setTimeout(resolve, 30)) })
    await waitFor(() => expect(host.store().get().press.busy).toBe(false))
    expect(host.action).toHaveBeenCalledTimes(1)
  })

  it('a choice the workflow refuses, or a decision that is locked, cannot be sent from the sheet', async () => {
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })]); await detailRead(host)
    await click(await ready(await back()))
    const { decision } = host.store().get()
    act(() => host.store().setDecision({ ...decision!, choices: decision!.choices.map(choice => ({ ...choice, refused: true })) }))
    expect((await inSheet()).getByRole('button', { name: '退回審查' })).toBeDisabled()
    act(() => host.store().setDecision({ ...decision!, locked: true })); expect((await inSheet()).getByRole('button', { name: '退回審查' })).toBeDisabled()
    act(() => host.store().setDecision({ ...decision!, busy: true })); expect((await inSheet()).getByRole('button', { name: '退回審查' })).toBeDisabled()
    act(() => { host.store().refuse(visit, [{ canvasId: 'c1', title: '測試結果', rev: 9, pages: [{ id: 'p-1', title: 'x' }] }]); host.store().setDecision(decision!) })
    expect((await inSheet()).getByRole('button', { name: '退回審查' })).toBeDisabled()
  })

  describe('one task in two details', () => {
    const both = async (canvases = [reviewCanvas({ decisionVisitId: visit, threads: [thread(1, 'p-1', '太擠')] })]) => {
      const host = canvasHost(canvases, path => path === 'task.workflowState' ? { activeStages: [merge.stage], records: merge.records } : null, taskId)
      const action = vi.fn(async (_: string, input: { visitId: string; canvasRevisions: Record<string, number>; canvasItems: string[] }) => host.mock.complete(input.visitId, input.canvasRevisions, input.canvasItems) as unknown)
      const detail = (active: boolean) => <TaskDetail active={active} task={merge.task as Task} client={host.client} action={action as unknown as WorkspaceAction} sampledAt={1} disabled={false} onAsk={() => {}}/>
      // The timeline's panel stays mounted under the full page, as in WorkspacePanel.
      const page = (panel: boolean, full: boolean) => <><div data-testid="panel" inert={full || undefined}>{panel && detail(!full)}</div><div data-testid="full">{full && detail(true)}</div></>
      const view = render(page(true, true)), store = canvasStore(host.client, taskId)
      await waitFor(() => expect(store.get().details.c1).toBeTruthy()); await waitFor(() => expect(store.get().decision).not.toBeNull())
      return { host, action, store, show: (panel: boolean, full: boolean) => act(async () => { view.rerender(page(panel, full)); await new Promise(resolve => setTimeout(resolve, 5)) }) }
    }
    const opened = () => document.querySelectorAll('.test-report-viewer.cv:not(.cv-overlay)').length

    it('one viewer and one sheet, of the one on top; the panel has them again once the full page closes', async () => {
      const s = await both()
      act(() => s.store.openView({ canvasId: 'c1', pageId: null, mode: 'auto', from: null }))
      await waitFor(() => expect(opened()).toBe(1))
      await act(async () => { s.store.get().decision!.choose('return_to_review') })
      await waitFor(() => expect(document.querySelectorAll('.cv-overlay')).toHaveLength(1))
      await s.show(true, false)
      expect(s.store.get()).toMatchObject({ view: null, sheet: null })
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(s.store.get().decision).not.toBeNull())
      await click(await ready(await back()))
      await waitFor(() => expect(document.querySelectorAll('.cv-overlay')).toHaveLength(1))
      await click((await inSheet()).getByRole('button', { name: '退回審查' }))
      await waitFor(() => expect(threadsOf(s.host)[0].items[0].state).toBe('sent'))
    })

  })

})

describe('on the phone', () => {

  it('a hold then a drag draws; a quick sideways drag turns the page instead', async () => {
    phone = true
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      setup()
      const viewer = await openViewer()
      const box = (await within(viewer).findByAltText('調整售價 修改後')).closest<HTMLElement>('.cv-shot')!
      const canvas = box.querySelector<HTMLElement>('.test-report-canvas')!
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200, x: 0, y: 0, toJSON() {} } as DOMRect)
      const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 1, pointerType: 'touch', button: 0 })
      fireEvent.pointerDown(canvas, at(40, 40))
      act(() => { vi.advanceTimersByTime(300) })
      fireEvent.pointerMove(canvas, at(200, 100)); fireEvent.pointerUp(canvas, at(200, 100))
      expect(composer(viewer)).toHaveAccessibleName('意見 1')
      expect(composer(viewer)).toHaveFocus()
      key('Escape', composer(viewer))
      fireEvent.pointerDown(canvas, at(300, 40))
      for (const x of [280, 220, 160, 100]) fireEvent.pointerMove(canvas, at(x, 42))
      fireEvent.pointerUp(canvas, at(60, 42))
      expect(title(viewer)).toBe('測試結果：修改貨架分組')
    } finally { vi.useRealTimers() }
  })
})

describe('a page of several things', () => {
  const grouped = (over: Partial<MockCanvas> = {}) => reviewCanvas({ docs: [groupedDoc()], ...over })
  const column = (viewer: HTMLElement) => viewer.querySelector<HTMLElement>('.cv-sections')!
  const section = (viewer: HTMLElement, name: string) => within(column(viewer)).getByRole('region', { name })
  const remark = (viewer: HTMLElement, name: string) => fireEvent.click(within(section(viewer, name)).getByRole('button', { name: `對「${name}」留言` }))
  const say = (viewer: HTMLElement, text: string) => { const field = composer(viewer); fireEvent.change(field, { target: { value: text } }); key('Enter', field) }
  const anchors = (host: CanvasHost) => threadsOf(host).map(entry => [entry.messages[0].body, entry.anchor.pageId, entry.anchor.blockId, entry.anchor.shape.kind])
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })

  it('a draft belongs to what it is about: going from one to another never mixes words, and leaving preserves each until explicit send', async () => {
    const host = setup([grouped()]), viewer = await openViewer()
    remark(viewer, '數量正確'); fireEvent.change(composer(viewer), { target: { value: '數量的話' } })
    remark(viewer, '實機操作'); expect(composer(viewer)).toHaveValue(''); fireEvent.change(composer(viewer), { target: { value: '實機的話' } })
    await drag(viewer, '調整售價 修改後'); expect(composer(viewer)).toHaveValue(''); fireEvent.change(composer(viewer), { target: { value: '圖的話' } })
    key('c', viewer); expect(composer(viewer)).toHaveValue(''); fireEvent.change(composer(viewer), { target: { value: '整頁的話' } })
    remark(viewer, '數量正確'); expect(composer(viewer)).toHaveValue('數量的話')
    remark(viewer, '調整售價'); expect(composer(viewer)).toHaveValue('圖的話'); expect(composer(viewer)).toHaveAccessibleName(/^意見/)
    // Taking one back leaves the others.
    remark(viewer, '實機操作'); fireEvent.click(within(viewer).getByRole('button', { name: '取消' }))
    expect(composer(viewer)).toHaveValue('整頁的話')
    key('ArrowRight'); expect(title(viewer)).toBe('測試結果：排除關鍵字')
    expect(anchors(host)).toEqual([])
    act(() => { host.store().settleTyped() })
    await waitFor(() => expect(anchors(host).sort()).toEqual([['圖的話', 'a-1', 'p-1/after', 'region'], ['數量的話', 'a-1', 'p-4', 'page'], ['整頁的話', 'a-1', null, 'page']].sort()))
    expect(host.store().unsent()).toEqual([])
  })

  it.each([['a list, next on pages of their own', true], ['pages of their own, next on a list', false]])('items made on %s: where they are now, as they are now, with everything that can be done about them', async (_, first) => {
    const alone = (round: number) => regroup(groupedDoc(round), [])
    const pin = (n: number, thing: string, body: string, state: 'open' | 'sent' | 'done' | 'reopened', block = 'after') => ({ ...thread(n, thing, body, state),
      anchor: { pageId: first ? 'a-1' : thing, blockId: first ? `${thing}/${block}` : block, shape: { kind: 'region' as const, rect: { x: 0.1, y: 0.2, w: 0.4, h: 0.3 } } } })
    const whole = { ...thread(4, 'p-5', '要在實機跑', 'done'), crop: null, anchor: { pageId: first ? 'a-1' : 'p-5', blockId: first ? 'p-5' : null, shape: { kind: 'page' as const } } }
    const again = pin(3, 'p-3', '第三個', 'sent'); again.anchor = { ...again.anchor, pageId: 'p-3', blockId: 'after' }
    const host = setup([secondRound({ docs: first ? [groupedDoc(1), alone(2)] : [alone(1), groupedDoc(2)], threads: [pin(1, 'p-1', '售價太擠', 'done'), pin(2, 'p-2', '分組不清楚', 'reopened', 'before'), again, whole, pin(5, 'p-2', '還有這裡', 'open', 'before')] })])
    const viewer = await openViewer()
    expect(title(viewer)).toBe('測試結果：上一輪的意見')
    const rail = within(within(viewer).getByRole('navigation', { name: '上一輪的意見' }))
    expect([...rail.getAllByRole('button')].slice(1).map(button => button.querySelector('small')?.textContent)).toEqual(['調整售價', '修改貨架分組', '排除關鍵字', '實機操作'])
    expect(await within(viewer).findByAltText('調整售價 現在的畫面')).toBeInTheDocument()
    fireEvent.click(within(viewer).getByRole('button', { name: '可以' }))
    fireEvent.click(rail.getAllByRole('button')[4]); expect(within(within(viewer).getByRole('region', { name: '現在' })).getByText('沒有裝置')).toBeInTheDocument()
    fireEvent.click(within(viewer).getByRole('button', { name: '還要改' })); say(viewer, '還是沒跑')
    await waitFor(() => expect(threadsOf(host).map(entry => entry.items.map(item => item.state))).toEqual([['verified'], ['reopened'], ['sent'], ['reopened', 'open'], ['open']]))
    // 看這一頁 goes to the thing, wherever it is.
    fireEvent.click(rail.getAllByRole('button')[2])
    fireEvent.click(within(viewer).getByRole('button', { name: '看這一頁' }))
    expect(title(viewer)).toBe(first ? '測試結果：修改貨架分組' : '測試結果：一起看')
    await waitFor(() => expect(within(viewer).getByText('還有這裡')).toBeInTheDocument())
    expect(host.store().openIds(visit)).toEqual(expect.arrayContaining(['i5']))
    expect(within(viewer).queryByText('已經拿掉的頁')).toBeNull()
  })

  it('on the phone: the same column, a control on every thing, its own words, and the page comment in the footer', async () => {
    phone = true
    const host = setup([grouped()]), viewer = await openViewer()
    expect(within(column(viewer)).getAllByRole('heading', { level: 3 })).toHaveLength(4)
    remark(viewer, '實機操作'); expect(composer(viewer)).toHaveAccessibleName('對「實機操作」留言'); fireEvent.change(composer(viewer), { target: { value: '要跑' } })
    remark(viewer, '數量正確'); expect(composer(viewer)).toHaveValue(''); remark(viewer, '實機操作'); key('Enter', composer(viewer))
    await waitFor(() => expect(anchors(host)).toEqual([['要跑', 'a-1', 'p-5', 'page']]))
    fireEvent.click(within(viewer).getByRole('button', { name: '這一頁 1 則' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '這一頁的意見' })).getByRole('button', { name: '對這一頁留言' }))
    expect(composer(viewer)).toHaveAccessibleName('對這一頁留言')
    await settle()
  })

})

describe('canvas agent replies', () => {
  const reply = () => ({ id: 'agent-message', threadId: 't1', author: { kind: 'agent' as const }, body: '這是內部排程時間，使用者只需要開始日期。', createdAt: 2, editedAt: null,
    results: [{ id: 'ask-one', kind: 'ask' as const, text: '開始日期要放在哪裡？', options: ['放在標題下', '放在操作旁'] }] })
  it.each([[true, false], [false, true]])('keeps the reply under its comment and records a choice (phone=%s, owner=%s)', async (narrow, owner) => {
    phone = narrow
    const original = thread(1, 'p-1', '@agent 這個時間是什麼？', 'dropped')
    Object.assign(original.items[0], { messageId: 'm1', handledByAgent: true, updatedAt: 2 })
    original.messages.push({ ...reply(), author: { kind: 'agent', ...(owner ? { ownerId: 'owner-market', handle: 'market', name: '企劃負責人' } : {}) } })
    const host = setup([reviewCanvas({ agent: { enabled: true }, decisions: [], threads: [original] })])
    const viewer = await openViewer()
    if (narrow) fireEvent.click(within(viewer).getByRole('button', { name: '這一頁 1 則' }))
    expect(within(viewer).queryByText(reply().body)).toBeNull()
    openThread(viewer)
    expect(await within(viewer).findByText(reply().body)).toBeInTheDocument()
    if (owner) expect(within(viewer).getByText('企劃負責人')).toBeInTheDocument()
    fireEvent.click(within(viewer).getByRole('button', { name: '放在標題下' }))
    await waitFor(() => expect(host.calls('canvas.resolveOutcome')).toEqual([{ messageId: 'agent-message', outcomeId: 'ask-one', choice: '放在標題下' }]))
    expect(await within(viewer).findByText('你的決定：放在標題下')).toBeInTheDocument()
    if (owner) expect(within(viewer).getByText('企劃負責人')).toBeInTheDocument()
    // The open thread's reply starts with its responder; on the phone, replying dismisses the comment sheet.
    if (narrow) fireEvent.click(within(viewer).getByRole('button', { name: '回覆' }))
    expect(composer(viewer)).toHaveAccessibleName('接著說意見 1')
    expect(composer(viewer)).toHaveValue(owner ? '@market ' : '@agent ')
    fireEvent.change(composer(viewer), { target: { value: '只記下來' } })
    expect(composer(viewer)).toHaveValue('只記下來')
  })

  it.each([1, 2])('leaves an untouched agent mention unsent after %i continuation clicks and closing the canvas', async clicks => {
    const original = thread(1, 'p-1', '@agent 請說明')
    original.messages.push(reply())
    const host = setup([reviewCanvas({ agent: { enabled: true }, threads: [original] })])
    const viewer = await openViewer()
    const continueReply = within(viewer).getByRole('button', { name: '接著說意見 1' })
    for (let click = 0; click < clicks; click++) fireEvent.click(continueReply)
    expect(composer(viewer)).toHaveValue('@agent ')
    expect(host.calls('canvas.reply')).toEqual([])
    fireEvent.click(within(viewer).getByRole('button', { name: '返回任務（Esc）' }))
    await waitFor(() => expect(viewer).not.toBeInTheDocument())
    expect(host.calls('canvas.reply')).toEqual([])
    expect(host.calls('canvas.comment')).toEqual([])
    expect(host.store().unsent()).toEqual([])
  })

  it('keeps typed words on a repeated continuation and submits once to the selected thread', async () => {
    const selected = thread(2, 'p-1', '@agent 第二則問題')
    selected.messages.push({ ...reply(), threadId: selected.id })
    const host = setup([reviewCanvas({ agent: { enabled: true }, threads: [thread(1, 'p-1', '其他意見'), selected] })])
    const viewer = await openViewer()
    const continueReply = within(viewer).getByRole('button', { name: '接著說意見 2' })
    fireEvent.click(continueReply)
    const words = '@agent 我想補充第二則問題'
    fireEvent.change(composer(viewer), { target: { value: words } })
    fireEvent.click(continueReply)
    expect(composer(viewer)).toHaveAccessibleName('接著說意見 2')
    expect(composer(viewer)).toHaveValue(words)
    expect(host.calls('canvas.reply')).toEqual([])
    key('Enter', composer(viewer))
    await waitFor(() => expect(host.calls('canvas.reply')).toEqual([expect.objectContaining({ threadId: selected.id, body: words })]))
    expect(host.calls('canvas.comment')).toEqual([])
  })

  it.each([['agent'], ['release', 'shop']])('opens unread answers and prefills every inherited responder: %j', async (...handles) => {
    const unread = thread(1, 'p-1', '@agent 這個時間是什麼？', 'open', { seenAt: 1, autoReply: handles })
    unread.messages.push(reply())
    const read = thread(3, 'p-1', '@agent 第三則', 'open', { seenAt: 5 })
    read.messages.push({ ...reply(), id: 'agent-read', threadId: read.id, body: '第三則已回答' })
    const host = setup([reviewCanvas({ agent: { enabled: true }, threads: [unread, thread(2, 'p-1', '沒有回覆的意見', 'open', { seenAt: 2 }), read] })])
    const viewer = await openViewer()
    expect(within(viewer).getByText('沒有回覆的意見')).toBeInTheDocument()
    expect(within(viewer).queryByText(reply().body)).toBeNull()
    expect(within(viewer).queryByText('第三則已回答')).toBeNull()
    const views = within(viewer).getAllByRole('button', { name: /^查看對話串/ })
    expect(views.map(view => view.hasAttribute('data-unread'))).toEqual([true, false])
    openThread(viewer)
    expect(await within(viewer).findByText(reply().body)).toBeInTheDocument()
    expect(within(viewer).queryByText('沒有回覆的意見')).toBeNull()
    await waitFor(() => expect(host.calls('canvas.markThreadSeen')).toEqual([{ threadId: 't1', at: 2 }]))
    expect(composer(viewer)).toHaveAccessibleName('接著說意見 1')
    expect(composer(viewer)).toHaveValue(`${handles.map(handle => `@${handle}`).join(' ')} `)
    fireEvent.change(composer(viewer), { target: { value: '繼續' } })
    expect(within(viewer).getByText(`會請 ${handles.map(handle => `@${handle}`).join('、')} 回覆`)).toBeVisible()
    fireEvent.change(composer(viewer), { target: { value: '' } })
    back(viewer)
    expect(within(viewer).getAllByRole('button', { name: /^查看對話串/ }).some(view => view.hasAttribute('data-unread'))).toBe(false)
    // Clearing the reply and leaving the thread sends nothing.
    expect(host.calls('canvas.reply')).toEqual([])
    expect(host.store().unsent()).toEqual([])
  })

  it('a reply sent in a thread stays there and readies the next; an older daemon marks nothing and is never asked', async () => {
    const original = thread(1, 'p-1', '@agent 請說明')
    original.messages.push(reply())
    const host = setup([reviewCanvas({ agent: { enabled: true }, threads: [original] })])
    const viewer = await openViewer()
    expect(within(viewer).getByRole('button', { name: /^查看對話串/ })).not.toHaveAttribute('data-unread')
    openThread(viewer)
    fireEvent.change(composer(viewer), { target: { value: '@agent 再補一句' } })
    key('Enter', composer(viewer))
    await waitFor(() => expect(host.calls('canvas.reply')).toEqual([expect.objectContaining({ threadId: 't1', body: '@agent 再補一句' })]))
    expect(await within(viewer).findByText('再補一句', { exact: false })).toBeInTheDocument()
    expect(within(viewer).getByRole('button', { name: '回到這一頁的意見' })).toBeInTheDocument()
    await waitFor(() => expect(composer(viewer)).toHaveAccessibleName('接著說意見 1'))
    expect(host.calls('canvas.markThreadSeen')).toEqual([])
  })

  it.each([
    ['a page comment', 'view'],
    ['another thread', 'view'],
    ['another thread', 'reply action'],
  ] as const)('opening a thread over words for %s by its %s parks those words and sends only the explicit reply', async (prior, entry) => {
    const [a, b] = [thread(1, 'p-1', '第一則'), thread(2, 'p-1', '第二則')]
    for (const one of [a, b]) one.messages.push({ ...reply(), id: `answer-${one.id}`, threadId: one.id })
    const host = setup([reviewCanvas({ agent: { enabled: true }, threads: [a, b] })])
    const viewer = await openViewer()
    if (prior === 'another thread') openThread(viewer, 0)
    fireEvent.change(composer(viewer), { target: { value: '還沒寫完' } })
    if (prior === 'another thread') back(viewer)
    if (entry === 'view') openThread(viewer, 1)
    else fireEvent.click(within(viewer).getByRole('button', { name: '接著說意見 2' }))
    expect(within(viewer).getByRole('region', { name: '意見 2 的對話串' })).toBeInTheDocument()
    expect(composer(viewer)).toHaveAccessibleName('接著說意見 2')
    expect(host.calls('canvas.comment')).toEqual([])
    expect(host.calls('canvas.reply')).toEqual([])
    expect(host.store().unsent().some(row => row.text === '還沒寫完')).toBe(true)
    fireEvent.change(composer(viewer), { target: { value: '給第二則' } })
    key('Enter', composer(viewer))
    await waitFor(() => expect(host.calls('canvas.reply')).toEqual([
      expect.objectContaining({ threadId: b.id, body: '給第二則' }),
    ]))
  })

  it('a mark the host could not keep comes back as unread', async () => {
    const original = thread(1, 'p-1', '@agent 請說明', 'open', { seenAt: 1 })
    original.messages.push(reply())
    const host = setup([reviewCanvas({ agent: { enabled: true }, threads: [original] })])
    host.fail.set('canvas.markThreadSeen', new Error('offline'))
    const viewer = await openViewer()
    openThread(viewer)
    await waitFor(() => expect(host.calls('canvas.markThreadSeen')).toHaveLength(1))
    back(viewer)
    await waitFor(() => expect(within(viewer).getByRole('button', { name: /^查看對話串/ })).toHaveAttribute('data-unread'))
  })

  it('links a related canvas and sends its scoped instruction only on request', async () => {
    const original = thread(1, 'p-1', '@agent 也看 #說明/1')
    original.messages.push({ ...reply(), results: [{ id: 'related-one', kind: 'item', text: '調整顯示', related: [{ canvasId: 'other', pageId: 'p-1', text: '同步說明' }] }] })
    const host = setup([reviewCanvas({ agent: { enabled: true }, threads: [original] }), reviewCanvas({ id: 'other', title: '說明', agent: { enabled: true } })])
    const viewer = await openViewer()
    openThread(viewer)
    fireEvent.click(await within(viewer).findByRole('button', { name: '一併處理' }))
    await waitFor(() => expect(host.calls('canvas.resolveOutcome')).toEqual([{ messageId: 'agent-message', outcomeId: 'related-one', choice: '一併處理' }]))
    expect(await within(viewer).findByRole('button', { name: '已請對方處理' })).toBeDisabled()
    fireEvent.change(composer(viewer), { target: { value: '還沒送出的原話' } })
    fireEvent.click(within(viewer).getAllByRole('button', { name: '#說明/1' })[0])
    await waitFor(() => expect(host.store().get().view).toMatchObject({ canvasId: 'other', pageId: 'p-1' }))
    expect(host.calls('canvas.reply')).toEqual([])
    expect(host.store().unsent().some(row => row.text === '還沒送出的原話')).toBe(true)
  })

  it.each([
    ['updated', 'save'],
    ['deleted', 'discard'],
    ['updated then deleted', 'save']
  ])('keeps a decision draft visible and resolvable after it is %s elsewhere: %s', async (remote, action) => {
    const decision = { id: 'conflict-decision', canvasId: 'c1', scope: 'task' as const, text: 'Original decision', quote: 'Original user words', messageId: 'm1', supersededBy: null }
    const host = setup([reviewCanvas({ agent: { enabled: true }, decisions: [decision] })])
    let viewer = await openViewer()
    fireEvent.click(within(viewer).getByRole('button', { name: '決定紀錄' }))
    fireEvent.click(within(viewer).getByRole('button', { name: '修改決定：Original decision' }))
    fireEvent.change(within(viewer).getByRole('textbox'), { target: { value: 'Local draft' } })
    host.mock.call('canvas.updateDecision', { id: decision.id, ...(remote === 'deleted' ? { remove: true } : { text: 'Remote decision' }) })
    if (remote === 'updated then deleted') {
      host.mock.call('canvas.updateDecision', { id: `${decision.id}-next`, remove: true })
    }
    await host.refresh()
    expect(within(viewer).getByRole('textbox')).toHaveValue('Local draft')
    if (remote === 'updated') expect(within(viewer).getByText(/目前的決定：Remote decision/)).toBeInTheDocument()
    else expect(within(viewer).getByText('這個決定已在其他裝置刪除')).toBeInTheDocument()
    const choice = host.store().get().decision!.choices.find(option => option.returns)!.key
    await act(async () => host.store().get().decision!.send(choice, new Set()))
    expect(host.action).not.toHaveBeenCalled()
    expect(host.store().get().press.error).toContain('Local draft')
    fireEvent.click(within(viewer).getByRole('button', { name: '返回任務（Esc）' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    viewer = await openViewer()
    fireEvent.click(within(viewer).getByRole('button', { name: '決定紀錄' }))
    expect(within(viewer).getByRole('textbox')).toHaveValue('Local draft')
    fireEvent.click(within(viewer).getByRole('button', { name: action === 'discard' ? '捨棄草稿' : remote !== 'updated' ? '另存為新決定' : '以草稿取代目前決定' }))
    await waitFor(() => expect(host.store().decisionDraftError()).toBe(''))
    expect(host.mock.canvases[0].decisions?.filter(entry => !entry.supersededBy).map(entry => entry.text))
      .toEqual(action === 'save' ? ['Local draft'] : remote !== 'updated' ? [] : ['Remote decision'])
    await act(async () => host.store().get().decision!.send(choice, new Set()))
    await waitFor(() => expect(host.action).toHaveBeenCalled())
  })

  it.each([false, true])('holds gate submission for delayed outcome choices and retains failures for retry (phone=%s)', async narrow => {
    phone = narrow
    const original = thread(1, 'p-1', '@agent Which position?')
    original.messages.push(reply())
    const delayed = later<void>()
    const host = setup([reviewCanvas({ agent: { enabled: true }, decisions: [], threads: [original] })], host => host.hold.set('canvas.resolveOutcome', delayed.promise))
    let viewer = await openViewer()
    if (narrow) fireEvent.click(within(viewer).getByRole('button', { name: '這一頁 1 則' }))
    openThread(viewer)
    fireEvent.click(within(viewer).getByRole('button', { name: '放在標題下' }))
    await waitFor(() => expect(host.calls('canvas.resolveOutcome')).toHaveLength(1))
    const choice = host.store().get().decision!.choices.find(option => option.returns)!.key
    for (const send of [() => host.store().get().decision!.choose(choice), () => host.store().get().decision!.send(choice, new Set(['i1'])), () => host.store().get().decision!.sendWithout(choice)]) {
      await act(async () => send())
      expect(host.action).not.toHaveBeenCalled()
      expect(host.store().get().press.error).toContain('放在標題下')
    }
    await act(async () => { delayed.reject(new Error('Connection interrupted')); await host.store().idleQueue() })
    expect(host.store().unsent().map(word => word.text)).toContain('放在標題下')
    fireEvent.click(within(viewer).getByRole('button', { name: '返回任務（Esc）' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    viewer = await openViewer()
    if (narrow) fireEvent.click(within(viewer).getByRole('button', { name: '這一頁 1 則' }))
    openThread(viewer)
    expect(within(viewer).getByRole('button', { name: '放在標題下' })).toBeDisabled()
    host.hold.delete('canvas.resolveOutcome')
    fireEvent.click(within(viewer).getByRole('button', { name: '重試' }))
    await waitFor(() => expect(host.store().unsent()).toEqual([]))
    expect(host.calls('canvas.resolveOutcome')).toHaveLength(2)
    expect(within(viewer).getByText('你的決定：放在標題下')).toBeInTheDocument()
    await act(async () => host.store().get().decision!.send(choice, new Set(['i1'])))
    await waitFor(() => expect(host.action).toHaveBeenCalled())
  })

  it('edits the decision while preserving the host-recorded original quote', async () => {
    const quote = '@agent 小字不要用太淡的顏色'
    const host = setup([reviewCanvas({ agent: { enabled: true }, decisions: [{ id: 'decision-one', canvasId: 'canvas', scope: 'task', text: '小字保持清楚', quote, messageId: 'm1', supersededBy: null }] })])
    let viewer = await openViewer()
    fireEvent.click(within(viewer).getByRole('button', { name: '決定紀錄' }))
    expect(within(viewer).getByText(quote)).toBeInTheDocument()
    fireEvent.click(within(viewer).getByRole('button', { name: '修改決定：小字保持清楚' }))
    fireEvent.change(within(viewer).getByRole('textbox', { name: '決定內容' }), { target: { value: '所有文字都要清楚' } })
    fireEvent.click(within(viewer).getByRole('button', { name: '回到留言' }))
    fireEvent.click(within(viewer).getByRole('button', { name: '決定紀錄' }))
    expect(within(viewer).getByRole('textbox', { name: '決定內容' })).toHaveValue('所有文字都要清楚')
    await host.refresh()
    expect(within(viewer).getByRole('textbox', { name: '決定內容' })).toHaveValue('所有文字都要清楚')
    const choice = host.store().get().decision!.choices.find(option => option.returns)!.key
    for (const send of [() => host.store().get().decision!.choose(null), () => host.store().get().decision!.send(choice, new Set()), () => host.store().get().decision!.sendWithout(choice)]) {
      act(send)
      await waitFor(() => expect(host.store().get().press.error).toContain('決定紀錄'))
      expect(host.action).not.toHaveBeenCalled()
    }
    fireEvent.click(within(viewer).getByRole('button', { name: '返回任務（Esc）' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    viewer = await openViewer()
    fireEvent.click(within(viewer).getByRole('button', { name: '決定紀錄' }))
    expect(within(viewer).getByRole('textbox', { name: '決定內容' })).toHaveValue('所有文字都要清楚')
    fireEvent.click(within(viewer).getByRole('button', { name: '儲存決定' }))
    await waitFor(() => expect(host.calls('canvas.updateDecision')).toEqual([{ id: 'decision-one', text: '所有文字都要清楚' }]))
    await waitFor(() => expect(within(viewer).getByText('所有文字都要清楚', { selector: 'p' })).toBeInTheDocument())
    expect(within(viewer).getByText(quote)).toBeInTheDocument()
    expect(host.store().decisionDraftError()).toBe('')
  })
})

describe('source canvas edits', () => {
  it.each([false, true])('shows exact snapshots and restores from the page (phone=%s)', async narrow => {
    phone = narrow
    const host = setup([sourceCanvas()]), viewer = await openViewer('設計')
    expect(within(viewer).getByText('以商品分組，保留開始日期')).toBeInTheDocument()
    fireEvent.click(within(viewer).getByRole('button', { name: '展開' }))
    const strip = within(viewer).getAllByRole('region', { name: '畫布修改紀錄' })[0]
    expect(strip).toHaveTextContent('agent 已修改此頁，圖片有變更')
    fireEvent.click(within(strip).getByRole('button', { name: '看改前改後' }))
    const before = within(strip).getByRole('region', { name: '修改前' }), after = within(strip).getByRole('region', { name: '修改後' })
    expect(before).toHaveTextContent('原本分開列出每項設定')
    expect(after).toHaveTextContent('以商品分組，保留開始日期')
    expect(await within(before).findByAltText('修改前 確認卡提案')).toBeInTheDocument()
    expect(await within(after).findByAltText('修改後 確認卡提案')).toBeInTheDocument()
    fireEvent.click(within(strip).getByRole('button', { name: '還原這次修改' }))
    await waitFor(() => expect(host.mock.canvases[0].docs).toHaveLength(3))
    await host.refresh()
    expect(within(strip).getByRole('button', { name: '還原這次修改' })).toBeDisabled()
    expect(strip).toHaveTextContent('這次修改已還原')
    expect(host.mock.canvases[0].threads[0].messages[0].body).toBe('請把同商品放一起')
    expect(host.mock.canvases[0].decisions?.[0].text).toBe('保留開始日期')
  })

  it('compares an older change without overwriting later changes and restores through the applied reply', async () => {
    const fixture = sourceCanvas(), previous = fixture.docs.at(-1)!.pages[0]
    const latest = { ...previous, title: '確認卡定稿' }
    fixture.docs.push({ pages: [latest] })
    fixture.revisions.push({ rev: 3, visitId: 'visit', recordId: null, createdAt: 3 })
    fixture.edits!.push({ id: 'edit-2', pageId: latest.id, before: previous, after: latest, rev: 3, createdAt: 3 })
    fixture.threads[0].messages[1].results![0].editIds = ['edit-1', 'edit-2']
    const host = setup([fixture]), viewer = await openViewer('設計')
    openThread(viewer)
    const reply = within(viewer).getByRole('region', { name: '已改好' })
    expect(reply).toHaveTextContent('agent 已修改頁面標題，圖片內容未變')
    fireEvent.click(within(reply).getByRole('button', { name: '看改前改後' }))
    fireEvent.change(within(reply).getByRole('combobox', { name: '修改紀錄' }), { target: { value: 'edit-1' } })
    expect(reply).toHaveTextContent('agent 已修改此頁，圖片有變更')
    expect(within(reply).getByRole('button', { name: '還原這次修改' })).toBeDisabled()
    expect(within(reply).getByRole('region', { name: '修改前' })).toHaveTextContent('原本分開列出每項設定')
    fireEvent.change(within(reply).getByRole('combobox', { name: '修改紀錄' }), { target: { value: 'edit-2' } })
    fireEvent.click(within(reply).getByRole('button', { name: '還原這次修改' }))
    await waitFor(() => expect(host.mock.canvases[0].docs).toHaveLength(4))
    expect(host.calls('canvas.restoreEdit')[0]).toMatchObject({ editId: 'edit-2', expectedVersion: 3 })
  })

  it.each([
    ['copy', 'agent 已修改頁面文字，圖片內容未變'],
    ['add', 'agent 已在此頁新增圖片'],
    ['remove', 'agent 已移除此頁圖片'],
    ['text-only', 'agent 已修改此頁']
  ] as const)('summarizes a %s edit from the stored page snapshots', async (change, expected) => {
    const fixture = sourceCanvas(), { before, after } = fixture.edits![0]
    if (change === 'copy') {
      before.blocks[1].nature = 'evidence'
      after.blocks[1] = { ...before.blocks[1] }
    }
    if (change === 'add' || change === 'text-only') before.blocks = before.blocks.filter(block => !block.image)
    if (change === 'remove' || change === 'text-only') after.blocks = after.blocks.filter(block => !block.image)
    setup([fixture])
    const viewer = await openViewer('設計')
    fireEvent.click(within(viewer).getByRole('button', { name: '展開' }))
    const strip = within(viewer).getAllByRole('region', { name: '畫布修改紀錄' })[0]
    expect(within(strip).getByText(expected, { exact: true })).toBeInTheDocument()
  })

})
