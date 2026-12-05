import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import type { CanvasAnchor, CanvasDetail, CanvasSummary } from '../../../shared/contracts/canvas'
import { bridge, hostRequest } from '../../../../bridge'
import { anchorImage, MAX_BODY, openItem, isCurrent, isPlaced } from '../../canvas/canvas-model'
import { uploadCrop } from '../../canvas/canvas-crop'
import { useCanvasImage } from '../../canvas/canvas-images'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import { BOARD, boardLayout, boardMarks, commentAnchor, type Board, type BoardLayout, type BoardMark } from '../../canvas/board-layout'
import { RESULT_LABEL } from './canvas-ui'
import { boardFocus } from './board-focus'

/**
 * A canvas tab (docs/review-canvas.md): every page on one plane, comments only. Left drag (one finger)
 * pans with momentum, a pinch or the wheel zooms, a right click (a long press) leaves a comment on a spot
 * and a right drag (a long press, then a drag) on a region. A comment either goes to the agent now, as a
 * message in the step's chat, or stays on the canvas until the person decides the step.
 */
interface Camera { x: number; y: number; z: number }
const MIN_ZOOM = 0.04, MAX_ZOOM = 3
/** Where each canvas was left; until the person moves it, it follows the board's size. */
const cameras = new Map<string, Camera & { moved?: boolean }>()
const SEND_KEY = 'sendToAgent'
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
const coarse = () => window.matchMedia?.('(pointer: coarse)').matches ?? false
const placeLabel = (anchor: CanvasAnchor) => anchor.shape.kind === 'region' ? '區域' : anchor.shape.kind === 'point' ? '位置' : ''

/** What the person is making: where, and the words. */
type Note = { anchor: CanvasAnchor; at: { x: number; y: number } }
/** A press that may become a comment: where it began and, once it moved, where it is now. */
type Marking = { from: { x: number; y: number }; to: { x: number; y: number } | null }

export function CanvasBoard({ store, canvas, detail, shown }: { store: CanvasStore; canvas: CanvasSummary; detail: CanvasDetail; shown: boolean }) {
  const surface = useRef<HTMLDivElement>(null), world = useRef<HTMLDivElement>(null)
  const layout = useMemo(() => boardLayout(detail.doc.pages), [detail.doc.pages])
  const camera = useRef<Camera>(cameras.get(canvas.id) ?? { x: 0, y: 0, z: 0 })
  const [zoom, setZoom] = useState(camera.current.z)
  const [full, setFull] = useState(false)
  const motion = useRef(0)
  const stopMotion = () => { cancelAnimationFrame(motion.current); motion.current = 0 }

  const apply = useCallback(() => {
    const { x, y, z } = camera.current, el = world.current
    cameras.set(canvas.id, camera.current)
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
  const rev = detail.canvas.rev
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

  // ---- gestures -----------------------------------------------------------------
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{ kind: 'pan' | 'mark' | 'press' | 'pinch'; start: { x: number; y: number }; last: { x: number; y: number }; samples: Array<{ x: number; y: number; t: number }>; timer?: number; pinch?: { distance: number; mid: { x: number; y: number } } } | null>(null)
  const local = (event: { clientX: number; clientY: number }) => { const rect = surface.current!.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top } }
  const pinchOf = () => {
    const [a, b] = [...pointers.current.values()]
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('.cv-board-note, .cv-board-pin, .cv-board-controls')) return
    stopMotion()
    const at = local(event)
    pointers.current.set(event.pointerId, at)
    surface.current?.setPointerCapture?.(event.pointerId)
    clearTimeout(gesture.current?.timer)
    if (pointers.current.size === 2) { gesture.current = { kind: 'pinch', start: at, last: at, samples: [], pinch: pinchOf() }; setMarking(null); return }
    if (pointers.current.size > 2) return
    const touch = event.pointerType === 'touch'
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
    if (!pointers.current.has(event.pointerId) || !current) return
    const at = local(event)
    pointers.current.set(event.pointerId, at)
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
  // A pinch on a trackpad (or ctrl and the wheel, or a mouse wheel) zooms where the pointer is; two fingers scrolling pan.
  useEffect(() => {
    const el = surface.current
    if (!el) return
    const wheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest('.cv-board-note')) return
      event.preventDefault(); stopMotion()
      const mouse = event.deltaMode === 1 || (event.deltaX === 0 && Math.abs(event.deltaY) >= 40 && Number.isInteger(event.deltaY))
      if (event.ctrlKey || event.metaKey || mouse) zoomAt(Math.exp(-event.deltaY * (Math.abs(event.deltaY) < 40 ? 0.01 : 0.0025)), local(event))
      else { const c = camera.current; set({ ...c, x: c.x - event.deltaX, y: c.y - event.deltaY }) }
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
    if (event.key === 'Escape' && (note || open || marking)) { setNote(null); setOpen(null); setMarking(null); gesture.current = null }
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
      setError(`沒有送到對話：${caught instanceof Error && caught.message ? caught.message : '請再試一次。'}留言還在畫布上。`)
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
    if (done?.state !== 'acked') { sending.remove(id); setError('留言沒有存到主機，請重試。'); return }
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
  return <div ref={surface} className="cv-board" tabIndex={0} aria-label={`${canvas.title}：${detail.doc.pages.length} 頁`} data-marking={marking ? '' : undefined}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onLostPointerCapture={event => { if (pointers.current.has(event.pointerId)) onPointerUp(event) }}
    onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown}>
    <div ref={world} className="cv-board-world">
      {layout.boards.map(board => <BoardPage key={board.page.id} store={store} canvasId={canvas.id} board={board} full={full} updated={(detail.seen[board.page.id] ?? rev) < rev && detail.changedPages.includes(board.page.id)}/>)}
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
    <div className="cv-board-controls" role="group" aria-label="縮放">
      <button type="button" aria-label="縮小" title="縮小" onClick={() => zoomAt(0.8, center(), true)}><Minus size={14} aria-hidden="true"/></button>
      <output aria-live="off">{Math.round(zoom * 100)}%</output>
      <button type="button" aria-label="放大" title="放大" onClick={() => zoomAt(1.25, center(), true)}><Plus size={14} aria-hidden="true"/></button>
      <i aria-hidden="true"/>
      <button type="button" aria-label="符合畫面" title="符合畫面" onClick={() => glide(fit(true))}><Maximize size={14} aria-hidden="true"/></button>
    </div>
    {(error || failed.length > 0) ? <p className="cv-board-status" role="alert">
      {error || `${failed.length} 則留言沒有存到主機。`}
      {failed.length > 0 && <button type="button" onClick={() => { setError(''); for (const op of failed) store.retry(canvas.id, op.key) }}>重試</button>}
      {error && !failed.length && <button type="button" onClick={() => setError('')}>知道了</button>}
    </p> : <p className="cv-board-hint">{touch ? '拖曳移動 · 長按留言 · 長按後拖曳圈選' : '拖曳移動 · 右鍵留言 · 右鍵拖曳圈選'}</p>}
  </div>
}

function BoardPage({ store, canvasId, board, full, updated }: { store: CanvasStore; canvasId: string; board: Board; full: boolean; updated: boolean }) {
  const { page } = board
  return <>
    <div className="cv-board-label" style={{ left: board.x, top: board.y, width: board.w }} data-page={page.id}>
      <span>
        {page.result && <i className="cv-board-result" data-result={page.result} role="img" aria-label={RESULT_LABEL[page.result]}/>}
        <span className="cv-board-title">{page.title}</span>
        {updated && <i className="cv-board-updated" role="img" aria-label="有更新"/>}
      </span>
    </div>
    {board.blocks.map(entry => entry.kind === 'image'
      ? <BoardImage key={entry.block.id} store={store} canvasId={canvasId} entry={entry} full={full}/>
      : <div key="text" className="cv-board-text" style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h }}>{entry.block.text}</div>)}
  </>
}

function BoardImage({ store, canvasId, entry, full }: { store: CanvasStore; canvasId: string; entry: Board['blocks'][number]; full: boolean }) {
  const { src } = useCanvasImage(store.client, canvasId, entry.block.image, full ? 'full' : 'preview')
  return <>
    {entry.caption && <div className="cv-board-caption" style={{ left: entry.x, top: entry.y, width: entry.w }}><span>{entry.caption}</span></div>}
    {src ? <img className="cv-board-image" src={src} alt={entry.caption || ''} draggable={false} style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h }}/>
      : <div className="cv-board-image" data-loading="" style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h }}/>}
  </>
}

function MarkView({ mark, sent, open, onOpen }: { mark: BoardMark; sent: boolean; open: boolean; onOpen: () => void }) {
  const state = sent ? 'sent' : 'unsent'
  return <>
    {mark.rect && <div className="cv-board-region" data-state={state} style={{ left: mark.rect.x, top: mark.rect.y, width: mark.rect.w, height: mark.rect.h }}/>}
    <button type="button" className="cv-board-pin" data-state={state} aria-expanded={open} style={{ left: mark.at.x, top: mark.at.y }}
      aria-label={`留言 ${mark.thread.number}${sent ? '，已送到對話' : '，退回時一起帶'}`} onClick={onOpen}>{mark.thread.number}</button>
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
  const [text, setText] = useState(''), [send, setSend] = useState(initial)
  const place = placeLabel(note.anchor)
  const submit = (event?: FormEvent) => { event?.preventDefault(); if (text.trim()) onSave(text, send) }
  return <form className="cv-board-note" style={{ left: at.x, top: at.y }} onSubmit={submit} onPointerDown={event => event.stopPropagation()} aria-label="留言">
    <div className="cv-board-note-ref">{[title, place].filter(Boolean).join(' · ')}</div>
    <textarea autoFocus rows={2} value={text} maxLength={MAX_BODY} aria-label="留言內容" placeholder="留言"
      onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel() }
        else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit() }
      }}/>
    <div className="cv-board-note-foot">
      <label className="cv-board-send"><input type="checkbox" checked={send} onChange={event => setSend(event.target.checked)}/>送給 agent</label>
      <span>{send ? '送到這一步的對話' : '留在畫布，退回時一起帶'}</span>
      <button type="submit" className="cv-board-save" disabled={!text.trim()} aria-label="儲存留言" title="儲存（↵）"><kbd>↵</kbd></button>
    </div>
  </form>
}

function ThreadCard({ mark, at, title, sending, onSend, onRemove, onClose }: { mark: BoardMark; at: { x: number; y: number }; title: string; sending: boolean; onSend: () => void; onRemove: () => void; onClose: () => void }) {
  const { thread } = mark, words = thread.messages.filter(message => message.author.kind === 'user')
  const unsent = mark.unsent && !sending
  return <div className="cv-board-note" role="dialog" aria-label={`留言 ${thread.number}`} style={{ left: at.x, top: at.y }} onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
    <div className="cv-board-note-ref">{[`${thread.number}`, title, placeLabel(thread.anchor)].filter(Boolean).join(' · ')}</div>
    {words.map(message => <p key={message.id} className="cv-board-note-text">{message.body}</p>)}
    <div className="cv-board-note-foot">
      <span>{unsent ? '留在畫布，退回時一起帶' : '已送到這一步的對話'}</span>
      {unsent && <button type="button" onClick={onRemove}>刪除</button>}
      {unsent && <button type="button" data-primary="" autoFocus onClick={onSend}>送給 agent</button>}
    </div>
  </div>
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

