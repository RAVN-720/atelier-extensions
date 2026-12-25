import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { LoadingSkeleton } from '../../../../../../../view-ui/LoadingSkeleton'
import { Pressable, MultilineInput, Checkbox } from '../../../../../../../view-ui/Controls'
import { Dialog } from '../../../../../../../view-ui/Overlay'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import type { CanvasAnchor, CanvasDetail, CanvasDrawioRef, CanvasFrame, CanvasSummary, TaskPageArrangeResult } from '../../../shared/contracts/canvas'
import { bridge, hostRequest } from '../../../../bridge'
import { anchorImage, MAX_BODY, openItem, isCurrent, isPlaced } from '../../canvas/canvas-model'
import { uploadCrop } from '../../canvas/canvas-crop'
import { useCanvasImage } from '../../canvas/canvas-images'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import { BOARD, boardLayout, boardMarks, commentAnchor, FRAME_LIMITS, hitBoard, hitDrawio, type Board, type BoardBlock, type BoardLayout, type BoardMark } from '../../canvas/board-layout'
import { CallError, type WorkspaceClient } from '../../transport'
import { findBlock, type DrawioBlock } from '../../../shared/page-blocks'
import { pageEdits, type PageEdits } from '../pages/blocks/page-edits'
import { DrawioEditor, DrawioStatus, savedText } from '../pages/blocks/DrawioBlock'
import { DrawioPreview } from '../pages/blocks/drawio-preview'
import { drawioUrl } from '../pages/blocks/drawio-url'
import { RESULT_LABEL } from './canvas-ui'
import { boardFocus } from './board-focus'

/**
 * A canvas tab (docs/review-canvas.md): every page on one plane, comments only. Left drag (one finger)
 * pans with momentum, scrolling pans, and a pinch or Cmd/Ctrl + wheel zooms. A right click (a long press) comments on a spot
 * and a right drag (a long press, then a drag) on a region. A comment either goes to the agent now, as a
 * message in the step's chat, or stays on the canvas until the person decides the step. On the newest revision
 * a page's name drags its board and the handle on its right edge sets its width (`taskPage.arrange`).
 * A draw.io card is edited in place on a double click, the rest of the plane dimmed, until Esc or a click
 * outside it.
 */
interface Camera { x: number; y: number; z: number }
const MIN_ZOOM = 0.04, MAX_ZOOM = 3
/** Where each canvas was left (and the plane's origin then); until the person moves it, it follows the board's size. */
const cameras = new Map<string, Camera & { moved?: boolean; origin?: { x: number; y: number } }>()
const SEND_KEY = 'sendToAgent'
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
const coarse = () => window.matchMedia?.('(pointer: coarse)').matches ?? false
const placeLabel = (anchor: CanvasAnchor) => anchor.shape.kind === 'region' ? uiText('區域') : anchor.shape.kind === 'point' ? uiText('位置') : ''

/** What the person is making: where, and the words. */
type Note = { anchor: CanvasAnchor; at: { x: number; y: number } }
/** A press that may become a comment: where it began and, once it moved, where it is now. */
type Marking = { from: { x: number; y: number }; to: { x: number; y: number } | null }
/**
 * A board the person is moving or resizing, or whose new place is on its way to the host: drawn there
 * until a read at or after the revision that holds it (`rev`) comes in, whatever the reads in between say.
 */
type Placing = { frame: CanvasFrame; phase: 'drag' | 'save' | 'wait'; rev?: number }
/** The draw.io card being edited in place. */
type Editing = { pageId: string; blockId: string }
/** What a drag on a page's name or edge started from. */
type Arranging = { pageId: string; from: CanvasFrame; w: number; prior: Placing | undefined; moved: boolean }
const SNAP = 8
const snap = (value: number) => Math.round(value / SNAP) * SNAP
const clampXY = (value: number) => Math.min(FRAME_LIMITS.xy, Math.max(-FRAME_LIMITS.xy, value))
const clampW = (value: number) => Math.min(FRAME_LIMITS.maxW, Math.max(FRAME_LIMITS.minW, value))
const hitBoardId = (layout: BoardLayout, at: { x: number; y: number }) => hitBoard(layout, at)?.board.page.id ?? null
const sameFrame = (a: CanvasFrame, b: CanvasFrame) => a.x === b.x && a.y === b.y && (a.w ?? BOARD) === (b.w ?? BOARD)
const RETRIES = [1000, 3000]
/** A keyed call: a lost answer is asked again with the same key, so the host applies it once. */
async function keyedCall<T>(client: WorkspaceClient, path: string, input: unknown, key: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await client.call<T>(path, input, key) } catch (error) {
      if ((error instanceof CallError && error.definitive) || attempt >= RETRIES.length) throw error
      await new Promise(resolve => setTimeout(resolve, RETRIES[attempt]))
    }
  }
}

export function CanvasBoard({ store, canvas, detail, shown }: { store: CanvasStore; canvas: CanvasSummary; detail: CanvasDetail; shown: boolean }) {
  useUiLocale()
  const surface = useRef<HTMLDivElement>(null), world = useRef<HTMLDivElement>(null)
  const rev = detail.canvas.rev
  // Boards placed here but not read back yet are drawn where the person put them.
  const [placing, setPlacingState] = useState<Record<string, Placing>>({})
  const placingRef = useRef(placing)
  const setPlacing = (update: (current: Record<string, Placing>) => Record<string, Placing>) => { placingRef.current = update(placingRef.current); setPlacingState(placingRef.current) }
  const pages = useMemo(() => Object.keys(placing).length ? detail.doc.pages.map(page => placing[page.id] ? { ...page, frame: placing[page.id].frame } : page) : detail.doc.pages, [detail.doc.pages, placing])
  const layout = useMemo(() => boardLayout(pages), [pages])
  // Only the newest revision of a canvas page is arranged; the host refuses the rest (a canceled task).
  const editable = (canvas.kind ?? 'canvas') === 'canvas' && detail.revisions.every(entry => entry.rev <= rev)
  const camera = useRef<Camera>(cameras.get(canvas.id) ?? { x: 0, y: 0, z: 0 })
  const origin = useRef(cameras.get(canvas.id)?.origin ?? layout.origin)
  const [zoom, setZoom] = useState(camera.current.z)
  const [full, setFull] = useState(false)
  const motion = useRef(0)
  const stopMotion = () => { cancelAnimationFrame(motion.current); motion.current = 0 }

  const apply = useCallback(() => {
    const { x, y, z } = camera.current, el = world.current
    cameras.set(canvas.id, { ...camera.current, origin: origin.current })
    if (el) { el.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${z})`; el.style.setProperty('--z', String(z)) }
    setZoom(z)
    // Small copies while the boards are small on screen; whole pictures once they are read closely.
    setFull(z * BOARD > 700)
  }, [canvas.id])
  const size = () => { const rect = surface.current?.getBoundingClientRect(); return { w: rect?.width ?? 0, h: rect?.height ?? 0 } }
  /** Keeps some of the plane on screen, however far it is thrown. */
  const bounded = (next: Camera): Camera => {
    const { w, h } = size(), margin = 80
    const minX = margin - layout.width * next.z, maxX = w - margin, minY = margin - layout.height * next.z, maxY = h - margin
    return { z: next.z, x: Math.min(maxX, Math.max(minX, next.x)), y: Math.min(maxY, Math.max(minY, next.y)) }
  }
  const set = (next: Camera) => { camera.current = { ...bounded(next), moved: true } as Camera; apply() }
  const fit = (all: boolean): Camera => {
    const { w, h } = size(), pad = 28
    if (!w || !h || !layout.boards.length) return camera.current
    // All pages, or (on opening) the width of the grid with its first row at the top.
    const z = clampZoom(Math.min(all ? Math.min((w - pad * 2) / layout.width, (h - pad * 2 - 24) / layout.height) : (w - pad * 2) / layout.width, 1))
    return { z, x: (w - layout.width * z) / 2, y: all ? Math.max(pad + 20, (h - layout.height * z) / 2) : pad + 20 }
  }
  /** Moves to a camera the way a critically damped spring would, from wherever it is now; any input takes over. */
  const glide = (target: Camera) => {
    stopMotion()
    if (reducedMotion()) { set(target); return }
    let last = performance.now()
    const step = (now: number) => {
      const t = 1 - Math.exp(-(now - last) / 70); last = now
      const c = camera.current
      const next = { x: c.x + (target.x - c.x) * t, y: c.y + (target.y - c.y) * t, z: c.z + (target.z - c.z) * t }
      const done = Math.abs(next.z - target.z) < 0.0005 && Math.abs(next.x - target.x) < 0.5 && Math.abs(next.y - target.y) < 0.5
      camera.current = { ...(done ? target : next), moved: true } as Camera; apply()
      motion.current = done ? 0 : requestAnimationFrame(step)
    }
    motion.current = requestAnimationFrame(step)
  }
  const zoomAt = (factor: number, at: { x: number; y: number }, animated = false) => {
    const c = camera.current, z = clampZoom(c.z * factor), k = z / c.z
    const next = { z, x: at.x - (at.x - c.x) * k, y: at.y - (at.y - c.y) * k }
    if (animated) glide(bounded(next)); else set(next)
  }
  const center = () => { const { w, h } = size(); return { x: w / 2, y: h / 2 } }

  // The plane's top left corner moved (a board placed further up or left): the camera follows, so nothing else moves on screen.
  useLayoutEffect(() => {
    const before = origin.current, after = layout.origin
    origin.current = after
    const c = camera.current
    if (!c.z || (before.x === after.x && before.y === after.y)) return
    camera.current = { ...c, x: c.x + (after.x - before.x) * c.z, y: c.y + (after.y - before.y) * c.z }
    apply()
  }, [layout.origin.x, layout.origin.y]) // eslint-disable-line react-hooks/exhaustive-deps

  // The first look: the width of the grid; later the camera it was left at.
  useLayoutEffect(() => {
    if (!camera.current.z) camera.current = fit(false)
    apply()
    const el = surface.current
    if (!el) return
    const resize = new ResizeObserver(() => { if (!(camera.current as { moved?: boolean }).moved) camera.current = fit(false); apply() })
    resize.observe(el)
    return () => resize.disconnect()
  }, [layout]) // eslint-disable-line react-hooks/exhaustive-deps

  // A page asked for elsewhere (a test report row): brought to the middle.
  const focus = useSyncExternalStore(boardFocus.subscribe, boardFocus.get)
  useEffect(() => {
    if (!focus || focus.canvasId !== canvas.id || !shown) return
    const board = layout.boards.find(entry => entry.page.id === focus.pageId)
    boardFocus.clear()
    if (!board) return
    const { w, h } = size(), z = clampZoom(Math.min((w - 56) / board.w, (h - 80) / board.h, 1.2))
    glide({ z, x: (w - board.w * z) / 2 - board.x * z, y: Math.max(44, (h - board.h * z) / 2) - board.y * z })
  }, [focus, shown, layout]) // eslint-disable-line react-hooks/exhaustive-deps

  // On screen, every page counts as looked at.
  useEffect(() => {
    if (!shown) return
    for (const page of detail.doc.pages) { store.markSeen(canvas.id, page.id, rev); store.markShown(canvas.id, rev, page.id) }
  }, [store, canvas.id, rev, shown, detail.doc.pages])

  // ---- the comment being made ------------------------------------------------
  const [marking, setMarkingState] = useState<Marking | null>(null)
  const markingRef = useRef<Marking | null>(null)
  const setMarking = (next: Marking | null | ((current: Marking | null) => Marking | null)) => {
    markingRef.current = typeof next === 'function' ? next(markingRef.current) : next
    setMarkingState(markingRef.current)
  }
  const [note, setNote] = useState<Note | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState('')
  const sending = useSending()
  const worldAt = (event: { clientX: number; clientY: number }) => {
    const rect = surface.current!.getBoundingClientRect(), c = camera.current
    return { x: (event.clientX - rect.left - c.x) / c.z, y: (event.clientY - rect.top - c.y) / c.z }
  }
  const startNote = (mark: Marking) => {
    const anchor = commentAnchor(layout, mark.from, mark.to)
    setMarking(null)
    if (!anchor) return
    const shape = anchor.shape
    const at = mark.to && shape.kind === 'region' ? { x: Math.min(mark.from.x, mark.to.x), y: Math.max(mark.from.y, mark.to.y) } : mark.from
    setOpen(null); setError(''); setNote({ anchor, at })
  }

  // ---- arranging boards ------------------------------------------------------------
  const revRef = useRef(rev)
  revRef.current = rev
  // A read that holds the person's placement (or anything newer) takes over from it.
  useEffect(() => {
    const done = Object.entries(placingRef.current).filter(([, entry]) => entry.phase === 'wait' && (entry.rev ?? Infinity) <= rev)
    if (done.length) setPlacing(current => { const next = { ...current }; for (const [id, entry] of done) if (next[id] === entry) delete next[id]; return next })
  }, [rev]) // eslint-disable-line react-hooks/exhaustive-deps
  const unplace = (pageId: string, entry: Placing, prior?: Placing) => setPlacing(current => {
    if (current[pageId] !== entry) return current
    const next = { ...current }
    if (prior) next[pageId] = prior; else delete next[pageId]
    return next
  })
  const saves = useRef<Promise<void>>(Promise.resolve())
  /** Saved one after another: a board moved twice lands where it was put last. */
  const arrange = (pageId: string, frame: CanvasFrame) => {
    const entry: Placing = { frame, phase: 'save' }
    setPlacing(current => ({ ...current, [pageId]: entry }))
    const key = crypto.randomUUID()
    saves.current = saves.current.then(async () => {
      try {
        const result = await keyedCall<TaskPageArrangeResult>(store.client, 'taskPage.arrange', { canvasId: canvas.id, frames: { [pageId]: frame } }, key)
        if (!result?.ok) throw new Error(result?.error ?? '')
        setPlacing(current => {
          if (current[pageId] !== entry) return current
          const next = { ...current }
          if (revRef.current >= result.rev) delete next[pageId]; else next[pageId] = { ...entry, phase: 'wait', rev: result.rev }
          return next
        })
        if (result.wrote) void store.refresh()
      } catch {
        unplace(pageId, entry)
        setError(uiText('沒有存到位置'))
      }
    })
  }
  const [hover, setHover] = useState<string | null>(null)
  const [dragging, setDragging] = useState<'move' | 'resize' | null>(null)

  // ---- editing a draw.io card --------------------------------------------------------
  const [editing, setEditing] = useState<Editing | null>(null)
  /** Opens the card's editor and brings the card to fill the screen, no larger than its own size. */
  const editCard = (board: Board, entry: BoardBlock) => {
    setNote(null); setOpen(null); setHover(null)
    setEditing({ pageId: board.page.id, blockId: entry.block.id })
    const { w, h } = size(), z = clampZoom(Math.min((w - 56) / entry.w, (h - 80) / entry.h, 1))
    glide({ z, x: (w - entry.w * z) / 2 - entry.x * z, y: Math.max(28, (h - entry.h * z) / 2) - entry.y * z })
  }
  const endEditing = useCallback(() => { setEditing(null); surface.current?.focus({ preventScroll: true }) }, [])
  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (editing || !drawioUrl.get() || (event.target as HTMLElement).closest('.cv-board-note, .cv-board-pin, .cv-board-controls')) return
    const hit = hitDrawio(layout, worldAt(event))
    if (!hit) return
    // Only a diagram there is to edit: not one still loading, nor one its page no longer has.
    const state = store.get(), target = drawioPage(state, hit.block.block.drawio!)
    if (target && drawioBlock(state.details[target.id], hit.block.block.drawio!)) editCard(hit.board, hit.block)
  }
  // The card left the plane (a revision without it): nothing is edited any more.
  useEffect(() => {
    if (editing && !layout.boards.some(board => board.page.id === editing.pageId && board.blocks.some(entry => entry.kind === 'drawio' && entry.block.id === editing.blockId))) setEditing(null)
  }, [layout, editing])

  // ---- gestures -----------------------------------------------------------------
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{ kind: 'pan' | 'mark' | 'press' | 'pinch' | 'move' | 'resize'; start: { x: number; y: number }; last: { x: number; y: number }; samples: Array<{ x: number; y: number; t: number }>; timer?: number; pinch?: { distance: number; mid: { x: number; y: number } }; arranging?: Arranging } | null>(null)
  /** A move or resize that will not be saved: the board goes back to where it was. */
  const dropArranging = () => {
    const arranging = gesture.current?.arranging, entry = arranging && placingRef.current[arranging.pageId]
    if (arranging && entry?.phase === 'drag') unplace(arranging.pageId, entry, arranging.prior)
    setDragging(null)
  }
  const local = (event: { clientX: number; clientY: number }) => { const rect = surface.current!.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top } }
  const pinchOf = () => {
    const [a, b] = [...pointers.current.values()]
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('.cv-board-note, .cv-board-pin, .cv-board-controls, .cv-board-drawio[data-editing]')) return
    // A press outside the card being edited ends its editing, and does nothing else.
    if (editing) { endEditing(); return }
    stopMotion()
    const at = local(event)
    pointers.current.set(event.pointerId, at)
    surface.current?.setPointerCapture?.(event.pointerId)
    clearTimeout(gesture.current?.timer)
    if (pointers.current.size === 2) { dropArranging(); gesture.current = { kind: 'pinch', start: at, last: at, samples: [], pinch: pinchOf() }; setMarking(null); return }
    if (pointers.current.size > 2) return
    const touch = event.pointerType === 'touch'
    // A page's name moves its board; the handle on its right edge sets its width.
    const handle = editable && (touch || event.button === 0) ? (event.target as HTMLElement).closest<HTMLElement>('[data-move], [data-resize]') : null
    const board = handle && layout.boards.find(entry => entry.page.id === (handle.dataset.move ?? handle.dataset.resize))
    if (handle && board) {
      const from: CanvasFrame = board.framed && board.page.frame ? { ...board.page.frame } : { x: board.x + layout.origin.x, y: board.y + layout.origin.y }
      const kind = handle.dataset.move !== undefined ? 'move' : 'resize'
      gesture.current = { kind, start: at, last: at, samples: [], arranging: { pageId: board.page.id, from, w: board.w, prior: placingRef.current[board.page.id], moved: false } }
      setDragging(kind)
      if (kind === 'move') setHover(null)
      return
    }
    if (!touch && event.button === 2) { event.preventDefault(); gesture.current = { kind: 'mark', start: at, last: at, samples: [] }; setMarking({ from: worldAt(event), to: null }); return }
    if (!touch && event.button !== 0) return
    gesture.current = { kind: touch ? 'press' : 'pan', start: at, last: at, samples: [{ ...at, t: event.timeStamp }] }
    // A finger held still is a comment; once it has moved it pans.
    if (touch) {
      const from = worldAt(event)
      gesture.current.timer = window.setTimeout(() => { if (gesture.current?.kind === 'press') { gesture.current.kind = 'mark'; setMarking({ from, to: null }) } }, 450)
    }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current
    // A mouse over a board shows its width handle.
    if (!current && editable && event.pointerType === 'mouse') {
      const over = (event.target as HTMLElement).closest<HTMLElement>('[data-resize]')?.dataset.resize ?? hitBoardId(layout, worldAt(event))
      if (over !== hover) setHover(over)
    }
    if (!pointers.current.has(event.pointerId) || !current) return
    const at = local(event)
    pointers.current.set(event.pointerId, at)
    if (current.arranging) {
      const arranging = current.arranging
      if (!arranging.moved && Math.hypot(at.x - current.start.x, at.y - current.start.y) < 3) return
      arranging.moved = true
      const z = camera.current.z || 1, dx = (at.x - current.start.x) / z, dy = (at.y - current.start.y) / z, from = arranging.from
      const frame: CanvasFrame = current.kind === 'move' ? { ...from, x: clampXY(snap(from.x + dx)), y: clampXY(snap(from.y + dy)) } : { ...from, w: clampW(snap(arranging.w + dx)) }
      setPlacing(placed => ({ ...placed, [arranging.pageId]: { frame, phase: 'drag' } }))
      current.last = at
      return
    }
    if (current.kind === 'pinch' && pointers.current.size >= 2) {
      const next = pinchOf(), before = current.pinch!
      const c = camera.current, z = clampZoom(c.z * next.distance / before.distance), k = z / c.z
      set({ z, x: next.mid.x - (before.mid.x - c.x) * k, y: next.mid.y - (before.mid.y - c.y) * k })
      current.pinch = next
      return
    }
    const moved = Math.hypot(at.x - current.start.x, at.y - current.start.y)
    if (current.kind === 'press' && moved > 10) { clearTimeout(current.timer); current.kind = 'pan' }
    if (current.kind === 'pan') {
      const c = camera.current
      set({ ...c, x: c.x + at.x - current.last.x, y: c.y + at.y - current.last.y })
      current.samples = [...current.samples, { ...at, t: event.timeStamp }].filter(sample => event.timeStamp - sample.t < 100)
    } else if (current.kind === 'mark' && moved > 5) setMarking(mark => mark && { ...mark, to: worldAt(event) })
    current.last = at
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current
    pointers.current.delete(event.pointerId)
    if (!current) return
    if (current.kind === 'pinch') { if (pointers.current.size < 2) gesture.current = null; return }
    clearTimeout(current.timer)
    if (current.arranging) {
      const { pageId, from, prior } = current.arranging, entry = placingRef.current[pageId]
      setDragging(null)
      gesture.current = null
      if (entry?.phase !== 'drag') return
      if (event.type === 'pointerup' && !sameFrame(entry.frame, from)) arrange(pageId, entry.frame)
      else unplace(pageId, entry, prior)
      return
    }
    gesture.current = null
    if (current.kind === 'mark') { const mark = markingRef.current; setMarking(null); if (mark && event.type === 'pointerup') startNote(mark); return }
    if (current.kind === 'press') { if (note || open) { setNote(null); setOpen(null) }; return }
    // A pan that was thrown keeps going and slows down, as a scroll does.
    const first = current.samples[0], last = current.samples.at(-1)
    if (current.kind !== 'pan' || !first || !last || last.t - first.t < 8 || reducedMotion()) return
    let vx = (last.x - first.x) / (last.t - first.t), vy = (last.y - first.y) / (last.t - first.t)
    if (Math.hypot(vx, vy) < 0.15) return
    let before = performance.now()
    const step = (now: number) => {
      const dt = Math.min(32, now - before); before = now
      const c = camera.current
      set({ ...c, x: c.x + vx * dt, y: c.y + vy * dt })
      const decay = Math.pow(0.996, dt); vx *= decay; vy *= decay
      motion.current = Math.hypot(vx, vy) > 0.01 ? requestAnimationFrame(step) : 0
    }
    motion.current = requestAnimationFrame(step)
  }
  // Only an explicit zoom gesture changes scale; scroll deltas cannot identify the input device.
  useEffect(() => {
    const el = surface.current
    if (!el) return
    const wheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest('.cv-board-note, .cv-board-drawio[data-editing]')) return
      event.preventDefault(); stopMotion()
      if (event.ctrlKey || event.metaKey) zoomAt(Math.exp(-event.deltaY * (Math.abs(event.deltaY) < 40 ? 0.01 : 0.0025)), local(event))
      else {
        const c = camera.current, { w, h } = size()
        const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? w : 1
        const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? h : 1
        set({ ...c, x: c.x - event.deltaX * unitX, y: c.y - event.deltaY * unitY })
      }
    }
    // Safari's own pinch.
    let gestureScale = 1
    const gestureStart = (event: Event) => { event.preventDefault(); gestureScale = 1 }
    const gestureChange = (event: Event) => { event.preventDefault(); const scale = (event as unknown as { scale: number }).scale; zoomAt(scale / gestureScale, local(event as unknown as MouseEvent)); gestureScale = scale }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('gesturestart', gestureStart)
    el.addEventListener('gesturechange', gestureChange)
    return () => { el.removeEventListener('wheel', wheel); el.removeEventListener('gesturestart', gestureStart); el.removeEventListener('gesturechange', gestureChange) }
  }) // eslint-disable-line react-hooks/exhaustive-deps
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('.cv-board-note')) return
    const c = camera.current, step = 80
    if (event.key === 'Escape' && editing) endEditing()
    else if (event.key === 'Escape' && gesture.current?.arranging) { dropArranging(); gesture.current = null }
    else if (event.key === 'Escape' && (note || open || marking)) { setNote(null); setOpen(null); setMarking(null); gesture.current = null }
    else if (event.key === '+' || event.key === '=') zoomAt(1.25, center(), true)
    else if (event.key === '-') zoomAt(0.8, center(), true)
    else if (event.key === '0') glide(fit(true))
    else if (event.key.startsWith('Arrow')) set({ ...c, x: c.x + (event.key === 'ArrowLeft' ? step : event.key === 'ArrowRight' ? -step : 0), y: c.y + (event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0) })
    else return
    event.preventDefault()
  }

  // ---- saving and sending ---------------------------------------------------------
  const [sendDefault, setSendDefault] = useSendDefault()
  const sendToAgent = async (thread: { id: string; itemId: string; anchor: CanvasAnchor; body: string; number: number; cropPath?: string | null; at: number }) => {
    sending.add(thread.id)
    try {
      const page = detail.doc.pages.find(entry => entry.id === thread.anchor.pageId)
      const cropPath = thread.cropPath !== undefined && thread.cropPath !== null ? thread.cropPath
        : await uploadCrop(store.client, canvas.id, { image: anchorImage(detail.doc, thread.anchor), anchor: thread.anchor, threadId: thread.id, body: thread.body, at: thread.at, number: thread.number })
      const ref = [`${canvas.title} › ${page?.title ?? ''}`, placeLabel(thread.anchor)].filter(Boolean).join(' · ')
      await hostRequest('stepMessage', { content: `${ref}\n\n${thread.body}`, images: cropPath ? [cropPath] : [] })
      // In the chat now: it no longer waits for the decision.
      store.write(canvas.id, { kind: 'drop', threadId: thread.id, itemId: thread.itemId }, thread.anchor.pageId)
    } catch (caught) {
      setError(msg`沒有送到對話：${caught instanceof Error && caught.message ? caught.message : uiText('請再試一次。')}留言還在畫布上。`)
    } finally { sending.remove(thread.id) }
  }
  const save = async (body: string, send: boolean) => {
    if (!note) return
    const text = body.trim()
    if (!text || text.length > MAX_BODY) return
    const id = crypto.randomUUID(), number = store.nextNumber(canvas.id)
    const op = store.write(canvas.id, { kind: 'comment', threadId: id, messageId: `${id}-message`, itemId: `${id}-item`, anchor: note.anchor, anchorRev: rev,
      image: anchorImage(detail.doc, note.anchor), number, body: text }, note.anchor.pageId)
    setNote(null); setError('')
    surface.current?.focus({ preventScroll: true })
    setSendDefault(send)
    if (!send) return
    sending.add(id)
    const done = await store.settled(canvas.id, op.key)
    if (done?.state !== 'acked') { sending.remove(id); setError(uiText('留言沒有存到主機，請重試。')); return }
    await sendToAgent({ id, itemId: `${id}-item`, anchor: note.anchor, body: text, number, cropPath: done.cropPath ?? null, at: done.at })
  }
  const ops = useCanvasState(store, useCallback((state: CanvasState) => state.ops[canvas.id], [canvas.id]))
  const failed = (ops ?? []).filter(op => op.state === 'failed')

  // ---- what is drawn --------------------------------------------------------------
  const threads = useMemo(() => detail.threads.filter(thread => isCurrent(thread, rev) && isPlaced(thread, detail)), [detail, rev])
  const marks = useMemo(() => boardMarks(layout, detail.doc, threads), [layout, detail.doc, threads])
  const openMark = open ? marks.find(mark => mark.thread.id === open) ?? null : null
  // A box near the edge opens inside the board, above its spot when there is no room below.
  const inside = (at: { x: number; y: number }, below = 0) => {
    const { w, h } = size(), c = camera.current, z = c.z || 1, width = 300, height = 130
    const sx = Math.min(Math.max(8, at.x * z + c.x), w - width - 8), sy = at.y * z + c.y + below * z
    const top = sy + height + 16 > h ? sy - height - 16 - below * z : sy
    return { x: (sx - c.x) / z, y: (Math.max(8, top) - c.y) / z }
  }
  const touch = coarse()
  return <div ref={surface} className="cv-board" tabIndex={0} aria-label={msg`${canvas.title}：${detail.doc.pages.length} 頁`} data-marking={marking ? '' : undefined} data-dragging={dragging ?? undefined} data-editing={editing ? '' : undefined}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onLostPointerCapture={event => { if (pointers.current.has(event.pointerId)) onPointerUp(event) }}
    onPointerLeave={() => setHover(null)} onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown} onDoubleClick={onDoubleClick}>
    <div ref={world} className="cv-board-world">
      {layout.boards.map(board => <BoardPage key={board.page.id} store={store} canvasId={canvas.id} board={board} full={full} updated={(detail.seen[board.page.id] ?? rev) < rev && detail.changedPages.includes(board.page.id)}
        editable={editable} handle={hover === board.page.id || (dragging === 'resize' && placing[board.page.id]?.phase === 'drag')}
        editing={editing?.pageId === board.page.id ? editing.blockId : null} onEnd={endEditing}/>)}
      {marks.map(mark => <MarkView key={mark.thread.id} mark={mark} sent={!mark.unsent || sending.has(mark.thread.id)} open={open === mark.thread.id}
        onOpen={() => { setNote(null); setOpen(value => value === mark.thread.id ? null : mark.thread.id) }}/>)}
      {marking && <MarkingView marking={marking} layout={layout}/>}
      {note && !marking && <NoteMark layout={layout} anchor={note.anchor}/>}
      {note && <NoteForm key={`${note.at.x},${note.at.y}`} note={note} at={inside(note.at)} title={detail.doc.pages.find(page => page.id === note.anchor.pageId)?.title ?? ''} send={sendDefault}
        onSave={save} onCancel={() => { setNote(null); surface.current?.focus({ preventScroll: true }) }}/>}
      {openMark && <ThreadCard mark={openMark} at={inside(openMark.at, openMark.rect?.h ?? 0)} title={detail.doc.pages.find(page => page.id === openMark.thread.anchor.pageId)?.title ?? ''} sending={sending.has(openMark.thread.id)}
        onSend={() => { const item = openItem(openMark.thread); const message = openMark.thread.messages.find(entry => entry.author.kind === 'user'); setOpen(null)
          if (item && message) void sendToAgent({ id: openMark.thread.id, itemId: item.id, anchor: openMark.thread.anchor, body: message.body, number: openMark.thread.number, at: message.createdAt }) }}
        onRemove={() => { setOpen(null); store.write(canvas.id, { kind: 'remove', threadId: openMark.thread.id }, openMark.thread.anchor.pageId) }}
        onClose={() => setOpen(null)}/>}
    </div>
    <div className="cv-board-controls" role="group" aria-label={uiText("縮放")}>
      <Pressable type="button" aria-label={uiText("縮小")} title={uiText("縮小")} onClick={() => zoomAt(0.8, center(), true)}><Minus size={14} aria-hidden="true"/></Pressable>
      <output aria-live="off">{Math.round(zoom * 100)}%</output>
      <Pressable type="button" aria-label={uiText("放大")} title={uiText("放大")} onClick={() => zoomAt(1.25, center(), true)}><Plus size={14} aria-hidden="true"/></Pressable>
      <i aria-hidden="true"/>
      <Pressable type="button" aria-label={uiText("符合畫面")} title={uiText("符合畫面")} onClick={() => glide(fit(true))}><Maximize size={14} aria-hidden="true"/></Pressable>
    </div>
    {(error || failed.length > 0) ? <p className="cv-board-status" role="alert">
      {error || msg`${failed.length} 則留言沒有存到主機。`}
      {failed.length > 0 && <Pressable type="button" onClick={() => { setError(''); for (const op of failed) store.retry(canvas.id, op.key) }}>{uiText("重試")}</Pressable>}
      {error && !failed.length && <Pressable type="button" onClick={() => setError('')}>{uiText("知道了")}</Pressable>}
    </p> : <p className="cv-board-hint">{touch ? uiText('拖曳移動 · 長按留言 · 長按後拖曳圈選') : editing ? uiText('點圖外或按 Esc 結束編輯') : uiText('拖曳移動 · 右鍵留言 · 右鍵拖曳圈選')}</p>}
  </div>
}

type BoardPageProps = { store: CanvasStore; canvasId: string; board: Board; full: boolean; updated: boolean; editable: boolean; handle: boolean; editing: string | null; onEnd: () => void }
/** Redrawn only when its own board changed: a drag redraws the board it moves, not every page. */
const BoardPage = memo(function BoardPage({ store, canvasId, board, full, updated, editable, handle, editing, onEnd }: BoardPageProps) {
  useUiLocale()
  const { page } = board
  return <>
    <div className="cv-board-label" style={{ left: board.x, top: board.y, width: board.w, '--w': `${board.w}px` } as CSSProperties} data-page={page.id}>
      <span data-move={editable ? page.id : undefined}>
        {page.result && <i className="cv-board-result" data-result={page.result} role="img" aria-label={RESULT_LABEL[page.result]}/>}
        <span className="cv-board-title">{page.title}</span>
        {updated && <i className="cv-board-updated" role="img" aria-label={uiText("有更新")}/>}
      </span>
    </div>
    {board.blocks.map(entry => entry.kind === 'image'
      ? <BoardImage key={entry.block.id} store={store} canvasId={canvasId} entry={entry} full={full}/>
      : entry.kind === 'drawio' ? <BoardDrawio key={entry.block.id} store={store} entry={entry} editing={editing === entry.block.id} onEnd={onEnd}/>
      : <div key="text" className="cv-board-text" style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h }}>{entry.block.text}</div>)}
    {editable && <div className="cv-board-resize" data-resize={page.id} data-shown={handle ? '' : undefined} aria-hidden="true" style={{ left: board.x + board.w, top: board.y, height: board.h }}/>}
  </>
}, (a, b) => a.store === b.store && a.canvasId === b.canvasId && a.full === b.full && a.updated === b.updated && a.editable === b.editable && a.handle === b.handle && a.editing === b.editing
  && a.board.page === b.board.page && a.board.x === b.board.x && a.board.y === b.board.y && a.board.w === b.board.w && a.board.h === b.board.h)

function BoardImage({ store, canvasId, entry, full }: { store: CanvasStore; canvasId: string; entry: Board['blocks'][number]; full: boolean }) {
  const { src } = useCanvasImage(store.client, canvasId, entry.block.image, full ? 'full' : 'preview')
  return <>
    {entry.caption && <div className="cv-board-caption" style={{ left: entry.x, top: entry.y, width: entry.w, '--w': `${entry.w}px` } as CSSProperties}><span>{entry.caption}</span></div>}
    {src ? <img className="cv-board-image" src={src} alt={entry.caption || ''} draggable={false} style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h }}/>
      : <div className="cv-board-image" data-loading="" style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h }}/>}
  </>
}

/** The blocks page a card's diagram lives on: undefined until the task's pages are listed, null when none is. */
const drawioPage = (state: CanvasState, ref: CanvasDrawioRef) => state.list ? state.list.canvases.find(canvas => canvas.key === ref.page && canvas.kind === 'blocks') ?? null : undefined
/** The diagram a card shows, once its page is read. */
function drawioBlock(detail: CanvasDetail | null | undefined, ref: CanvasDrawioRef): DrawioBlock | null {
  const found = detail ? findBlock(detail.doc.blocks, ref.block) : undefined
  return found?.type === 'drawio' ? found : null
}

/**
 * A draw.io card: the `drawio` block of a blocks page of the same task (docs/review-canvas.md), the document
 * that page edits. A picture of it until it is edited here; then the editor itself.
 */
function BoardDrawio({ store, entry, editing, onEnd }: { store: CanvasStore; entry: BoardBlock; editing: boolean; onEnd: () => void }) {
  useUiLocale()
  const ref = entry.block.drawio!
  const target = useCanvasState(store, useCallback((state: CanvasState) => drawioPage(state, ref), [ref.page]))
  const targetId = target?.id ?? null
  useEffect(() => { if (targetId) store.open(targetId) }, [store, targetId])
  const detail = useCanvasState(store, useCallback((state: CanvasState) => targetId ? state.details[targetId] ?? null : null, [targetId]))
  const block = drawioBlock(detail, ref)
  const title = entry.caption || block?.title || uiText('draw.io 圖')
  return <>
    {entry.caption && <div className="cv-board-caption" data-editing={editing ? '' : undefined} style={{ left: entry.x, top: entry.y, width: entry.w, '--w': `${entry.w}px` } as CSSProperties}><span>{entry.caption}</span></div>}
    <div className="cv-board-drawio" data-editing={editing && block ? '' : undefined} style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h }} aria-label={title}>
      {block && detail ? <DrawioCard edits={pageEdits(store, detail.canvas.id)} detail={detail} block={block} title={title} editing={editing} onEnd={onEnd}/>
        : target === undefined || (target && !detail) ? <LoadingSkeleton label={title}/> : <p className="bk-drawio-empty">{uiText("找不到這張 draw.io 圖")}</p>}
    </div>
  </>
}

function DrawioCard({ edits, detail, block, title, editing, onEnd }: { edits: PageEdits; detail: CanvasDetail; block: DrawioBlock; title: string; editing: boolean; onEnd: () => void }) {
  useUiLocale()
  useSyncExternalStore(edits.subscribe, edits.getVersion)
  // The page may be open in its own tab too: every read settles the edits both places share.
  useEffect(() => { edits.settle() }, [edits, detail])
  const session = edits.drawio(block, detail.canvas.rev)
  if (!editing) return <div className="cv-board-drawio-still" title={drawioUrl.get() ? uiText('雙擊編輯') : undefined}><DrawioPreview xml={session.xml} title={title}/></div>
  // At the screen's own scale, whatever the zoom: the editor's menus and text stay their usual size.
  return <div className="cv-board-drawio-screen">
    <div className="cv-board-drawio-head">
      <Pressable type="button" className="cv-board-drawio-badge" title={uiText("結束編輯（Esc）")} onClick={onEnd}>{uiText("編輯中 · Esc 結束")}</Pressable>
      <span role="status">{savedText(session)}</span>
    </div>
    <div className="cv-board-drawio-status"><DrawioStatus edits={edits} blockId={block.id} session={session}/></div>
    <div className="cv-board-drawio-stage">
      <DrawioEditor edits={edits} block={block} session={session} title={title} claim onEscape={onEnd}/>
    </div>
  </div>
}

function MarkView({ mark, sent, open, onOpen }: { mark: BoardMark; sent: boolean; open: boolean; onOpen: () => void }) {
  useUiLocale()
  const state = sent ? 'sent' : 'unsent'
  return <>
    {mark.rect && <div className="cv-board-region" data-state={state} style={{ left: mark.rect.x, top: mark.rect.y, width: mark.rect.w, height: mark.rect.h }}/>}
    <Pressable type="button" className="cv-board-pin" data-state={state} aria-expanded={open} style={{ left: mark.at.x, top: mark.at.y }}
      aria-label={msg`留言 ${mark.thread.number}${sent ? uiText('，已送到對話') : uiText('，退回時一起帶')}`} onClick={onOpen}>{mark.thread.number}</Pressable>
  </>
}

function MarkingView({ marking, layout }: { marking: Marking; layout: BoardLayout }) {
  const anchor = commentAnchor(layout, marking.from, marking.to)
  if (!anchor) return null
  if (marking.to && anchor.shape.kind === 'region') {
    const x = Math.min(marking.from.x, marking.to.x), y = Math.min(marking.from.y, marking.to.y)
    return <div className="cv-board-region" data-state="new" style={{ left: x, top: y, width: Math.abs(marking.to.x - marking.from.x), height: Math.abs(marking.to.y - marking.from.y) }}/>
  }
  return <div className="cv-board-dot" style={{ left: marking.from.x, top: marking.from.y }}/>
}

/** What the comment being written is about, while its box is open. */
function NoteMark({ layout, anchor }: { layout: BoardLayout; anchor: CanvasAnchor }) {
  const board = layout.boards.find(entry => entry.page.id === anchor.pageId), block = board?.blocks.find(entry => entry.block.id === anchor.blockId)
  if (!block) return null
  const shape = anchor.shape
  if (shape.kind === 'region') return <div className="cv-board-region" data-state="new" style={{ left: block.x + shape.rect.x * block.w, top: block.y + shape.rect.y * block.h, width: shape.rect.w * block.w, height: shape.rect.h * block.h }}/>
  if (shape.kind === 'point') return <div className="cv-board-dot" style={{ left: block.x + shape.x * block.w, top: block.y + shape.y * block.h }}/>
  return null
}

function NoteForm({ note, at, title, send: initial, onSave, onCancel }: { note: Note; at: { x: number; y: number }; title: string; send: boolean; onSave: (body: string, send: boolean) => void; onCancel: () => void }) {
  useUiLocale()
  const [text, setText] = useState(''), [send, setSend] = useState(initial)
  const place = placeLabel(note.anchor)
  const submit = (event?: FormEvent) => { event?.preventDefault(); if (text.trim()) onSave(text, send) }
  return <form className="cv-board-note" style={{ left: at.x, top: at.y }} onSubmit={submit} onPointerDown={event => event.stopPropagation()} aria-label={uiText("留言")}>
    <div className="cv-board-note-ref">{[title, place].filter(Boolean).join(' · ')}</div>
    <MultilineInput autoFocus rows={2} value={text} maxLength={MAX_BODY} aria-label={uiText("留言內容")} placeholder={uiText("留言")}
      onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel() }
        else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit() }
      }}/>
    <div className="cv-board-note-foot">
      <label className="cv-board-send"><Checkbox checked={send} onChange={event => setSend(event.target.checked)}/>{uiText("送給 agent")}</label>
      <span>{send ? uiText('送到這一步的對話') : uiText('留在畫布，退回時一起帶')}</span>
      <Pressable type="submit" className="cv-board-save" disabled={!text.trim()} aria-label={uiText("儲存留言")} title={uiText("儲存（↵）")}><kbd>↵</kbd></Pressable>
    </div>
  </form>
}

function ThreadCard({ mark, at, title, sending, onSend, onRemove, onClose }: { mark: BoardMark; at: { x: number; y: number }; title: string; sending: boolean; onSend: () => void; onRemove: () => void; onClose: () => void }) {
  useUiLocale()
  const { thread } = mark, words = thread.messages.filter(message => message.author.kind === 'user')
  const unsent = mark.unsent && !sending
  return <Dialog className="cv-board-note" aria-label={msg`留言 ${thread.number}`} style={{ left: at.x, top: at.y }} onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
    <div className="cv-board-note-ref">{[`${thread.number}`, title, placeLabel(thread.anchor)].filter(Boolean).join(' · ')}</div>
    {words.map(message => <p key={message.id} className="cv-board-note-text">{message.body}</p>)}
    <div className="cv-board-note-foot">
      <span>{unsent ? uiText('留在畫布，退回時一起帶') : uiText('已送到這一步的對話')}</span>
      {unsent && <Pressable type="button" onClick={onRemove}>{uiText("刪除")}</Pressable>}
      {unsent && <Pressable type="button" data-primary="" autoFocus onClick={onSend}>{uiText("送給 agent")}</Pressable>}
    </div>
  </Dialog>
}

/** Comments on their way to the chat look sent already. */
function useSending() {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set())
  return useMemo(() => ({
    has: (id: string) => ids.has(id),
    add: (id: string) => setIds(current => new Set(current).add(id)),
    remove: (id: string) => setIds(current => { const next = new Set(current); next.delete(id); return next })
  }), [ids])
}

/** 送給 agent is remembered on this device, checked until it is first unchecked. */
function useSendDefault(): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(true)
  const state = useRef<Record<string, unknown>>({})
  useEffect(() => {
    try {
      return bridge.onDeviceState((next: unknown) => {
        state.current = next && typeof next === 'object' ? next as Record<string, unknown> : {}
        if (typeof state.current[SEND_KEY] === 'boolean') setValue(state.current[SEND_KEY] as boolean)
      })
    } catch { return undefined }
  }, [])
  return [value, next => {
    setValue(next)
    if (state.current[SEND_KEY] === next) return
    state.current = { ...state.current, [SEND_KEY]: next }
    void Promise.resolve().then(() => bridge.setDeviceState(state.current)).catch(() => {})
  }]
}

