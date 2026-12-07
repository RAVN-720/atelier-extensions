import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import type { CanvasPage } from '../../../shared/contracts/canvas'
import { canvasStore, resetCanvasStoresForTests } from '../../canvas/canvas-store'
import { TaskPage } from '../pages/TaskPage'
import { CallError } from '../../transport'
import { boardDaemon } from './board-mock'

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
