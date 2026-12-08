import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import type { CanvasList, CanvasPage } from '../../../shared/contracts/canvas'
import { canvasStore, resetCanvasStoresForTests } from '../../canvas/canvas-store'
import { TaskPage } from '../pages/TaskPage'
import { CallError, type WorkspaceClient } from '../../transport'
import { boardDaemon } from './board-mock'
import { blocksDaemon } from '../pages/blocks/blocks-mock'
import { DRAWIO_XML, FIXTURE_PAGES } from '../pages/blocks/blocks-fixtures'
import { setDrawioUrl } from '../pages/blocks/drawio-url'
import { SAVE_AFTER_MS } from '../pages/blocks/page-edits'
import { normalizeDrawio } from '../../../shared/drawio-xml'
import { findBlock } from '../../../shared/page-blocks'
import { fakeDrawio } from '../../../../drawio-fake'

beforeEach(() => {
  // A 1000 × 800 board: two phone boards side by side (840 wide) open at 100 %.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, toJSON() {} }) as DOMRect)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // jsdom has no PointerEvent: without it the pointer events carry no coordinates.
  if (!('PointerEvent' in window)) vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number; pointerType: string
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.pointerType = init.pointerType ?? 'mouse' }
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); resetCanvasStoresForTests() })

const image = { sha256: 'phone', mime: 'image/png' as const, width: 390, height: 844, bytes: 1 }
const phone = (id: string, frame?: CanvasPage['frame']): CanvasPage => ({ id, title: `畫面 ${id}`, blocks: [{ id: 'shot', nature: 'evidence', image }], ...(frame ? { frame } : {}) })
const PAGES = [phone('a', { x: 0, y: 0, w: 390 }), phone('b', { x: 450, y: 0, w: 390 })]

let seq = 0
function mount(pages: CanvasPage[] = PAGES, setup?: (daemon: ReturnType<typeof boardDaemon>) => void) {
  // Each test its own canvas: the board remembers where each canvas was left.
  const daemon = boardDaemon(pages, { id: `p-board-${++seq}` })
  setup?.(daemon)
  const store = canvasStore(daemon.client, 'task')
  function Page() {
    const state = useSyncExternalStore(store.subscribe, store.get)
    const page = state.list?.canvases[0]
    return page ? <TaskPage store={store} page={page} shown onFile={() => {}}/> : null
  }
  void store.refresh()
  render(<Page/>)
  const arranges = () => daemon.calls.filter(call => call.path === 'taskPage.arrange').map(call => call.input)
  return { daemon, store, arranges }
}
const surface = () => document.querySelector('.cv-board') as HTMLElement
const label = (id: string) => document.querySelector(`.cv-board-label[data-page="${id}"]`) as HTMLElement
const name = (id: string) => label(id).querySelector('[data-move]') as HTMLElement
const edge = (id: string) => document.querySelector(`[data-resize="${id}"]`) as HTMLElement
const at = (id: string) => [parseFloat(label(id).style.left), parseFloat(label(id).style.top), parseFloat(label(id).style.width)]
/** Camera of the opening look: the plane's width at 100 %, 28 px in and 48 px down. */
const SCREEN = { x: 80, y: 48 }
function drag(target: HTMLElement, from: { x: number; y: number }, by: { x: number; y: number }, release = true, pointerType = 'mouse') {
  fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: from.x, clientY: from.y, pointerType })
  for (const step of [0.5, 1]) fireEvent.pointerMove(surface(), { pointerId: 1, clientX: from.x + by.x * step, clientY: from.y + by.y * step, pointerType })
  if (release) fireEvent.pointerUp(surface(), { pointerId: 1, clientX: from.x + by.x, clientY: from.y + by.y, pointerType })
}

describe('arranging a canvas', () => {
  it('moves a board by its name, live, snapped to 8 px, and saves it on release', async () => {
    const { daemon, arranges } = mount()
    await waitFor(() => expect(label('b')).toBeTruthy())
    expect(at('b')).toEqual([450, 0, 390])
    drag(name('b'), { x: SCREEN.x + 460, y: SCREEN.y - 10 }, { x: 101, y: 51 }, false)
    expect(at('b')).toEqual([552, 48, 390])
    expect(arranges()).toEqual([])
    fireEvent.pointerUp(surface(), { pointerId: 1, clientX: 0, clientY: 0 })
    await waitFor(() => expect(arranges()).toEqual([{ canvasId: expect.stringMatching(/^p-board-/), frames: { b: { x: 552, y: 48, w: 390 } } }]))
    expect(daemon.frameOf('b')).toEqual({ x: 552, y: 48, w: 390 })
    // The read that holds it takes over; the board stays where it was put.
    await waitFor(() => expect(daemon.calls.filter(call => call.path === 'canvas.get').length).toBeGreaterThan(1))
    expect(at('b')).toEqual([552, 48, 390])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('gives a board of the grid a frame where it was, and moves it from there', async () => {
    const { arranges } = mount([phone('placed', { x: 0, y: 0, w: 390 }), { ...phone('loose'), blocks: [{ id: 'w', nature: 'evidence', text: '一步' }] }])
    await waitFor(() => expect(label('loose')).toBeTruthy())
    const [x, y] = at('loose')
    expect([x, y]).toEqual([0, 844 + 200])
    drag(name('loose'), { x: 100, y: 100 }, { x: 0, y: -40 })
    // The plane is 1000 wide, so it opens at 94.4 %: 40 px on screen are 42.4 on the plane, snapped to 8.
    await waitFor(() => expect(arranges().map(input => input.frames)).toEqual([{ loose: { x: 0, y: 1000 } }]))
  })

  it('resizes a board by its right edge, pictures keeping their shape, and saves the width', async () => {
    const { arranges } = mount()
    await waitFor(() => expect(edge('a')).toBeTruthy())
    drag(edge('a'), { x: SCREEN.x + 390, y: SCREEN.y + 400 }, { x: 37, y: 5 }, false)
    expect(at('a')).toEqual([0, 0, 424])
    const picture = document.querySelector('.cv-board-image') as HTMLElement
    expect([picture.style.width, picture.style.height]).toEqual(['424px', `${Math.round(424 * 844 / 390)}px`])
    fireEvent.pointerUp(surface(), { pointerId: 1 })
    await waitFor(() => expect(arranges().map(input => input.frames)).toEqual([{ a: { x: 0, y: 0, w: 424 } }]))
  })

  it('puts the board back and says so in one line when the host refuses or the call fails', async () => {
    const { daemon, arranges } = mount()
    await waitFor(() => expect(label('b')).toBeTruthy())
    daemon.hooks.before = path => path === 'taskPage.arrange' ? { ok: false, error: '任務已取消' } : undefined
    drag(name('b'), { x: SCREEN.x + 460, y: SCREEN.y - 10 }, { x: 200, y: 0 })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('沒有存到位置'))
    expect(at('b')).toEqual([450, 0, 390])
    expect(arranges()).toHaveLength(1)
    daemon.hooks.before = path => { if (path === 'taskPage.arrange') throw new CallError('頁面已關閉', true) }
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    drag(edge('a'), { x: SCREEN.x + 390, y: SCREEN.y + 400 }, { x: 80, y: 0 })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('沒有存到位置'))
    expect(at('a')).toEqual([0, 0, 390])
  })

  it('keeps a board the person is dragging where it is while a refresh brings the agent’s changes', async () => {
    const { daemon, store, arranges } = mount()
    await waitFor(() => expect(label('b')).toBeTruthy())
    drag(name('b'), { x: SCREEN.x + 460, y: SCREEN.y - 10 }, { x: 96, y: 96 }, false)
    expect(at('b')).toEqual([544, 96, 390])
    daemon.agentWrite(pages => pages.map(page => page.id === 'b' ? { ...page, title: '新名字', frame: { x: 1200, y: 0, w: 390 } } : page))
    await act(async () => { await store.refresh() })
    await waitFor(() => expect(name('b')).toHaveTextContent('新名字'))
    expect(at('b')).toEqual([544, 96, 390])
    fireEvent.pointerUp(surface(), { pointerId: 1 })
    await waitFor(() => expect(arranges().map(input => input.frames)).toEqual([{ b: { x: 544, y: 96, w: 390 } }]))
    await waitFor(() => expect(daemon.frameOf('b')).toEqual({ x: 544, y: 96, w: 390 }))
  })

  it('moves with a finger on the name too, and a press without a drag saves nothing', async () => {
    const { arranges } = mount()
    await waitFor(() => expect(label('b')).toBeTruthy())
    fireEvent.pointerDown(name('b'), { pointerId: 1, button: 0, clientX: 540, clientY: 40, pointerType: 'mouse' })
    fireEvent.pointerUp(surface(), { pointerId: 1, clientX: 540, clientY: 40 })
    drag(name('b'), { x: SCREEN.x + 460, y: SCREEN.y - 10 }, { x: -48, y: 0 }, true, 'touch')
    await waitFor(() => expect(arranges().map(input => input.frames)).toEqual([{ b: { x: 400, y: 0, w: 390 } }]))
  })

  it('arranges nothing on a revision older than the newest', async () => {
    mount(PAGES, daemon => {
      const read = daemon.client.call.bind(daemon.client)
      daemon.client.call = (async (path: string, input?: unknown, key?: string) => {
        const result = await read(path, input, key) as any
        return path === 'canvas.get' ? { ...result, revisions: [...result.revisions, { rev: 9, visitId: null, recordId: null, createdAt: 9 }] } : result
      }) as typeof daemon.client.call
    })
    await waitFor(() => expect(label('b')).toBeTruthy())
    expect(label('b').querySelector('[data-move]')).toBeNull()
    expect(document.querySelector('[data-resize]')).toBeNull()
  })
})

describe('draw.io cards', () => {
  beforeEach(() => setDrawioUrl('atelier-drawio://app/index.html'))
  afterEach(() => setDrawioUrl(null))
  /** The centre of board b's card on the screen of the opening look. */
  const CARD = { clientX: SCREEN.x + 450 + 195, clientY: SCREEN.y + 121 }
  const PHONE = { clientX: SCREEN.x + 195, clientY: SCREEN.y + 400 }
  const card = () => document.querySelector('.cv-board-drawio') as HTMLElement
  const cardFrame = () => card()?.querySelector('iframe') ?? null
  const tabFrame = () => document.querySelector('.bk-drawio iframe') as HTMLIFrameElement | null
  const drawioEdits = (daemon: ReturnType<typeof blocksDaemon>) => daemon.calls.filter(call => call.path === 'taskPage.edit')
  const saved = (check: () => void) => waitFor(check, { timeout: SAVE_AFTER_MS + 2000 })
  const inCard = async () => { await waitFor(() => expect(card()).toBeTruthy()); return within(card()) }

  /**
   * Phone a beside board b, whose card is the diagram `block` of the task's blocks page 送出流程: one task, its
   * canvas and its blocks pages read through one client. `tab` opens that blocks page alongside, as its tab does.
   */
  function mountCard({ block = 'arch', tab = false } = {}) {
    const blocks = blocksDaemon(FIXTURE_PAGES)
    // The mock's pages are keyed by their ids.
    const board = boardDaemon([PAGES[0], { id: 'b', title: '流程', frame: { x: 450, y: 0, w: 390 }, blocks: [{ id: 'chart', nature: 'evidence', drawio: { page: blocks.canvasId('drawio'), block } }] }], { id: `p-board-${++seq}` })
    const ids = new Set(FIXTURE_PAGES.map(page => blocks.canvasId(page.key)))
    const client = {
      connection: { url: 'mock://task' },
      watch: async () => {},
      async call<T>(path: string, input?: any, key?: string): Promise<T> {
        if (path !== 'canvas.list') return (ids.has(input?.canvasId) ? blocks : board).client.call<T>(path, input, key)
        const [a, b] = await Promise.all([board.client.call<CanvasList>(path, input, key), blocks.client.call<CanvasList>(path, input, key)])
        return { ...a, canvases: [...a.canvases, ...b.canvases], revision: `${a.revision}/${b.revision}` } as T
      }
    } as unknown as WorkspaceClient
    const store = canvasStore(client, 'task')
    function Pages() {
      const state = useSyncExternalStore(store.subscribe, store.get)
      const pages = (state.list?.canvases ?? []).filter(page => page.kind === 'canvas' || (tab && page.id === blocks.canvasId('drawio')))
      return <>{pages.map(page => <TaskPage key={page.id} store={store} page={page} shown onFile={() => {}}/>)}</>
    }
    void store.refresh()
    render(<Pages/>)
    return { blocks }
  }

  it('a double click edits the diagram in its card, the rest dimmed; a change is saved to its page; Esc in the editor ends it', async () => {
    const { blocks } = mountCard()
    await (await inCard()).findByRole('img', { name: '送出流程' })
    fireEvent.doubleClick(surface(), CARD)
    await waitFor(() => expect(cardFrame()).toBeTruthy())
    expect(card()).toHaveAttribute('data-editing')
    expect(surface()).toHaveAttribute('data-editing')
    expect(screen.getByRole('button', { name: '編輯中 · Esc 結束' })).toBeVisible()
    const drawio = fakeDrawio(cardFrame()!)
    await drawio.tell({ event: 'init' })
    expect(drawio.loads()).toEqual([{ action: 'load', xml: normalizeDrawio(DRAWIO_XML), autosave: 1 }])
    await drawio.change('value="開始"', 'value="開始（改）"')
    await saved(() => expect(drawioEdits(blocks)).toHaveLength(1))
    expect(drawioEdits(blocks)[0].input).toMatchObject({ canvasId: 'p-drawio', blockId: 'arch', baseRev: 3, op: { kind: 'drawio' } })
    expect(await within(card()).findByText('已儲存 · 第 4 版')).toBeVisible()
    // Focus is in the editor's frame, so the board sees no key: the editor tells the view instead.
    await drawio.tell({ event: 'atelier-escape' })
    await waitFor(() => expect(cardFrame()).toBeNull())
    expect(surface()).not.toHaveAttribute('data-editing')
    expect(within(card()).getByText('開始（改）')).toBeTruthy()
  })

  it('a press outside the card ends its editing; a double click on a picture edits nothing', async () => {
    mountCard()
    await (await inCard()).findByRole('img', { name: '送出流程' })
    fireEvent.doubleClick(surface(), PHONE)
    expect(surface()).not.toHaveAttribute('data-editing')
    fireEvent.doubleClick(surface(), CARD)
    await waitFor(() => expect(cardFrame()).toBeTruthy())
    fireEvent.pointerDown(surface(), { pointerId: 1, button: 0, ...PHONE })
    fireEvent.pointerUp(surface(), { pointerId: 1, ...PHONE })
    await waitFor(() => expect(cardFrame()).toBeNull())
    expect(surface()).not.toHaveAttribute('data-editing')
  })

  it('the card and the page\'s tab edit one document: the card takes the editing over, and the tab takes it back with the change', async () => {
    const { blocks } = mountCard({ tab: true })
    await waitFor(() => expect(tabFrame()).toBeTruthy())
    await fakeDrawio(tabFrame()!).tell({ event: 'init' })
    fireEvent.doubleClick(surface(), CARD)
    await waitFor(() => expect(cardFrame()).toBeTruthy())
    expect(tabFrame()).toBeNull()
    expect(screen.getByText('這張圖正在另一處編輯')).toBeVisible()
    const drawio = fakeDrawio(cardFrame()!)
    await drawio.tell({ event: 'init' })
    await drawio.change('value="開始"', 'value="開始（改）"')
    // Ended before the change was saved: the tab opens with it, and it is saved once.
    fireEvent.click(screen.getByRole('button', { name: '編輯中 · Esc 結束' }))
    await waitFor(() => expect(tabFrame()).toBeTruthy())
    const tab = fakeDrawio(tabFrame()!)
    await tab.tell({ event: 'init' })
    expect(tab.loads()[0].xml).toContain('開始（改）')
    await saved(() => expect(blocks.rev('drawio')).toBe(4))
    expect(drawioEdits(blocks)).toHaveLength(1)
    expect((findBlock(blocks.doc('drawio'), 'arch') as { xml: string }).xml).toContain('開始（改）')
  })

  it.each<[string, (path: string) => unknown]>([
    ['the host refuses', path => path === 'taskPage.edit' ? { ok: false, error: '圖形太多' } : undefined],
    ['the host is down', path => path === 'taskPage.edit' ? Promise.reject(new Error('connect ECONNREFUSED')) : undefined]
  ])('when %s, the card says the change is not saved and why, and 再試一次 saves it', async (_name, before) => {
    const { blocks } = mountCard()
    let failing = true
    blocks.hooks.before = path => failing ? before(path) : undefined
    await (await inCard()).findByRole('img', { name: '送出流程' })
    fireEvent.doubleClick(surface(), CARD)
    await waitFor(() => expect(cardFrame()).toBeTruthy())
    const drawio = fakeDrawio(cardFrame()!)
    await drawio.tell({ event: 'init' })
    await drawio.change('value="開始"', 'value="開始（改）"')
    const alert = await within(card()).findByRole('alert', undefined, { timeout: SAVE_AFTER_MS + 8000 })
    expect(within(card()).getByText('未儲存')).toBeVisible()
    expect(within(card()).getByRole('button', { name: '改回上次存下的' })).toBeVisible()
    failing = false
    fireEvent.click(within(alert).getByRole('button', { name: '再試一次' }))
    expect(await within(card()).findByText('已儲存 · 第 4 版')).toBeVisible()
    expect((findBlock(blocks.doc('drawio'), 'arch') as { xml: string }).xml).toContain('開始（改）')
  }, 20_000)

  it('when the device refuses to hand over a closed view\'s draft, the card says so; 再試一次 takes it and saves it', async () => {
    const draft = JSON.stringify({ baseRev: 3, base: normalizeDrawio(DRAWIO_XML), xml: normalizeDrawio(DRAWIO_XML).replace('value="開始"', 'value="開始（改）"') })
    let refused = true
    vi.stubGlobal('atelierView', { ...(globalThis as any).atelierView, takeDrafts: async (prefix: string) => {
      if (refused) throw new Error('裝置空間已滿')
      return { [`${prefix}w/closed`]: draft }
    } })
    const { blocks } = mountCard()
    await (await inCard()).findByRole('img', { name: '送出流程' })
    fireEvent.doubleClick(surface(), CARD)
    await waitFor(() => expect(cardFrame()).toBeTruthy())
    const drawio = fakeDrawio(cardFrame()!)
    await drawio.tell({ event: 'init' })
    const alert = await within(card()).findByRole('alert')
    expect(alert).toHaveTextContent('這次沒能接手（裝置空間已滿）')
    expect(within(card()).getByText('未儲存')).toBeVisible()
    refused = false
    fireEvent.click(within(alert).getByRole('button', { name: '再試一次' }))
    expect(await within(card()).findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
    expect(drawio.held).toContain('開始（改）')
    expect((findBlock(blocks.doc('drawio'), 'arch') as { xml: string }).xml).toContain('開始（改）')
  }, 20_000)

  it.each([
    ['without the bundled editor (the phone)', null, 'arch', async () => (await inCard()).findByRole('img', { name: '送出流程' })],
    ['for a diagram its page no longer has', 'atelier-drawio://app/index.html', 'gone', async () => (await inCard()).findByText('找不到這張 draw.io 圖')]
  ])('a double click edits nothing %s', async (_, url, block, shown) => {
    setDrawioUrl(url)
    mountCard({ block })
    await shown()
    fireEvent.doubleClick(surface(), CARD)
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(surface()).not.toHaveAttribute('data-editing')
    expect(cardFrame()).toBeNull()
  })
})

describe('canvas wheel navigation', () => {
  const zoom = () => Number(document.querySelector('.cv-board-controls output')!.textContent!.replace('%', ''))
  async function commentAt(store: ReturnType<typeof canvasStore>, x: number, y: number) {
    const write = vi.spyOn(store, 'write').mockReturnValue({ key: 'wheel-note' } as ReturnType<typeof store.write>)
    fireEvent.pointerDown(surface(), { button: 2, clientX: x, clientY: y })
    fireEvent.pointerUp(surface(), { button: 2, clientX: x, clientY: y })
    fireEvent.change(screen.getByRole('textbox', { name: '留言內容' }), { target: { value: 'Here' } })
    const send = screen.getByRole('checkbox', { name: '送給 agent' }) as HTMLInputElement
    if (send.checked) fireEvent.click(send)
    fireEvent.click(screen.getByRole('button', { name: '儲存留言' }))
    const operation = write.mock.calls[0][1]
    if (operation.kind !== 'comment') throw new Error('Expected a comment')
    return operation.anchor
  }

  it.each([
    { name: 'small pixel scroll', events: [{ deltaY: 12.5 }], dx: 0, dy: 12.5 },
    { name: 'large integer scroll', events: [{ deltaY: 120 }], dx: 0, dy: 120 },
    { name: 'trackpad acceleration and reversal', events: [12.5, 40, 120, -80, 3.5].map(deltaY => ({ deltaY })), dx: 0, dy: 96 },
    { name: 'diagonal scroll', events: [{ deltaX: 30, deltaY: 60 }], dx: 30, dy: 60 },
    { name: 'horizontal scroll', events: [{ deltaX: 50, deltaY: 0 }], dx: 50, dy: 0 },
    { name: 'line scroll', events: [{ deltaMode: 1, deltaY: 3 }], dx: 0, dy: 48 },
    { name: 'page scroll', events: [{ deltaMode: 2, deltaY: 0.25 }], dx: 0, dy: 200 },
  ])('pans without zooming for $name and keeps comment placement accurate', async ({ events, dx, dy }) => {
    const { store, arranges } = mount()
    await waitFor(() => expect(label('a')).toBeTruthy())
    const before = zoom()
    for (const event of events) {
      fireEvent.wheel(surface(), { ...event, clientX: 180, clientY: 248 })
      expect(zoom()).toBe(before)
    }
    const anchor = await commentAt(store, 180, 248)
    expect(anchor).toMatchObject({ pageId: 'a', blockId: 'shot', shape: { kind: 'point' } })
    if (anchor.shape.kind !== 'point') throw new Error('Expected a point')
    expect(anchor.shape.x).toBeCloseTo((100 + dx) / 390)
    expect(anchor.shape.y).toBeCloseTo((200 + dy) / 844)
    expect(arranges()).toEqual([])
  })

  it.each(['metaKey', 'ctrlKey'])('zooms at the pointer with %s and resumes panning on release', async modifier => {
    const { store } = mount()
    await waitFor(() => expect(label('a')).toBeTruthy())
    fireEvent.wheel(surface(), { deltaY: -40, [modifier]: true, clientX: 180, clientY: 248 })
    expect(zoom()).toBeGreaterThan(100)
    const after = zoom()
    fireEvent.wheel(surface(), { deltaY: 80, clientX: 180, clientY: 248 })
    expect(zoom()).toBe(after)
    const anchor = await commentAt(store, 180, 168)
    if (anchor.shape.kind !== 'point') throw new Error('Expected a point')
    expect(anchor.shape.x).toBeCloseTo(100 / 390)
    expect(anchor.shape.y).toBeCloseTo(200 / 844)
  })

  it('leaves wheel input inside a comment with the comment editor', async () => {
    const { store } = mount()
    await waitFor(() => expect(label('a')).toBeTruthy())
    fireEvent.pointerDown(surface(), { button: 2, clientX: 180, clientY: 248 })
    fireEvent.pointerUp(surface(), { button: 2, clientX: 180, clientY: 248 })
    const editor = screen.getByRole('textbox', { name: '留言內容' })
    expect(fireEvent.wheel(editor, { deltaY: 120, metaKey: true })).toBe(true)
    expect(zoom()).toBe(100)
    fireEvent.keyDown(editor, { key: 'Escape' })
    const anchor = await commentAt(store, 180, 248)
    if (anchor.shape.kind !== 'point') throw new Error('Expected a point')
    expect(anchor.shape.x).toBeCloseTo(100 / 390)
    expect(anchor.shape.y).toBeCloseTo(200 / 844)
  })
})
