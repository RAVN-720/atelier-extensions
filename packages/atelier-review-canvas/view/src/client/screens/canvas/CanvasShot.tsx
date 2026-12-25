import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { ImageOff } from 'lucide-react'
import type { CanvasImage, CanvasShape } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../../../../../view-ui/LoadingSkeleton'
import { inside, pinAt, rectOf, type ThreadMark } from '../../canvas/canvas-model'
import { useCanvasImage } from '../../canvas/canvas-images'
import type { WorkspaceClient } from '../../transport'
import { rectanglePoints, regionPath } from '../screen-comments'
import { clamp, GLIDE, project, releaseVelocity, rubberClamp, Springs } from '../viewer-springs'

type Point = { x: number; y: number }
type Box = { w: number; h: number }
type Fit = { w: number; h: number; x: number; y: number }
export interface SwipeHandlers { start: () => void; move: (dx: number) => void; end: (dx: number, velocity: number) => void }

/** A finger resting this long starts a region on the phone; moving earlier swipes or pans. */
const HOLD_MS = 240
const SLOP = 8

function fitOf(image: Pick<CanvasImage, 'width' | 'height'>, box: Box, fill: boolean): Fit {
  const width = image.width || 1, height = image.height || 1
  if (!box.w || !box.h) return { w: width, h: height, x: 0, y: 0 }
  // The phone fills the width and pans down; elsewhere the whole picture is visible, small ones not blown up.
  const scale = fill ? box.w / width : Math.min(box.w / width, box.h / height, 1.5)
  const w = Math.round(width * scale), h = Math.round(height * scale)
  return { w, h, x: (box.w - w) / 2, y: Math.max(0, (box.h - h) / 2) }
}
/** Centred while it fits, edge to edge once it is larger than the box. */
function range(content: number, size: number): [number, number] {
  return content <= size ? [(size - content) / 2, (size - content) / 2] : [size - content, 0]
}

/**
 * One picture that takes comments. With a mouse or pen a drag draws a region
 * and a click pins a point. A second finger cancels the current gesture.
 * One finger draws on a wide screen; on the phone
 * (`swipe`) it swipes pages, holds to draw, and taps to pin a point.
 */
export function CanvasShot({ client, canvasId, image, alt, marks = [], draft = null, activeId = null, onShape, onPick, onDrawing, swipe, inline = false }: {
  client: WorkspaceClient
  canvasId: string
  image: CanvasImage
  alt: string
  marks?: ThreadMark[]
  /** A shape whose comment is being written, and the number it will get. */
  draft?: { shape: CanvasShape; number: number } | null
  activeId?: string | null
  /** Absent: the picture is only looked at. */
  onShape?: (shape: CanvasShape) => void
  onPick?: (id: string) => void
  onDrawing?: (drawing: boolean) => void
  swipe?: SwipeHandlers
  /** One of several in a column: a finger moving along it scrolls the column. */
  inline?: boolean
}) {
  useUiLocale()
  const { src, failed, retry } = useCanvasImage(client, canvasId, image, 'full')
  const boxRef = useRef<HTMLDivElement>(null), canvasRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Box>({ w: 0, h: 0 })
  const [live, setLive] = useState<{ from: Point; to: Point } | null>(null)
  const fill = !!swipe
  const fit = fitOf(image, box, fill)
  const latest = useRef({ fit, box, marks, onShape, onPick, onDrawing, swipe })
  latest.current = { fit, box, marks, onShape, onPick, onDrawing, swipe }

  const apply = useRef(() => {})
  const [springs] = useState(() => new Springs({ x: { eps: 0.3 }, y: { eps: 0.3 } }, () => apply.current()))
  apply.current = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.style.transform = `translate(${springs.get('x')}px, ${springs.get('y')}px)`
  }
  useEffect(() => () => springs.dispose(), [springs])

  useLayoutEffect(() => {
    const element = boxRef.current
    if (!element) return
    const measure = () => setBox(current => {
      const next = { w: element.clientWidth, h: element.clientHeight }
      return current.w === next.w && current.h === next.h ? current : next
    })
    measure()
    if (typeof ResizeObserver === 'undefined') { window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure) }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  // Keep the fitted picture inside its box after a resize or a new image.
  const placed = useRef('')
  useLayoutEffect(() => {
    const key = `${image.sha256}:${box.w}x${box.h}:${fill}`
    if (placed.current === key) { apply.current(); return }
    const first = !placed.current.startsWith(`${image.sha256}:`)
    placed.current = key
    const [xlo, xhi] = range(fit.w, box.w), [ylo, yhi] = range(fit.h, box.h)
    springs.set('x', (xlo + xhi) / 2)
    springs.set('y', first || ylo === yhi ? yhi : clamp(springs.get('y'), ylo, yhi))
    apply.current()
  })
  // The region being written about stays visible when the phone's composer takes room.
  const reveal = draft && draft.shape.kind !== 'page' ? draft.shape : null
  const top = reveal ? reveal.kind === 'region' ? reveal.rect.y : reveal.y : 0, bottom = reveal ? reveal.kind === 'region' ? reveal.rect.y + reveal.rect.h : reveal.y : 0
  useEffect(() => {
    if (!reveal || !box.h) return
    const y = springs.target('y'), [lo, hi] = range(fit.h, box.h)
    const a = y + top * fit.h, b = y + bottom * fit.h
    const next = b > box.h - 16 ? y - (b - box.h + 16) : a < 16 ? y + 16 - a : y
    if (next !== y) springs.to('y', clamp(next, lo, hi))
  }, [!!reveal, top, bottom, box.h, fit.h]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- pointers
  const pointers = useRef(new Map<number, Point>())
  const stroke = useRef<{ id: number; from: Point; start: Point; moved: boolean } | null>(null)
  const touch = useRef<{ id: number; kind: 'pending' | 'pan' | 'swipe' | 'idle'; start: Point; x0: number; y0: number } | null>(null)
  const samples = useRef<Array<{ t: number; x: number; y: number }>>([])
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(hold.current), [])
  /** On the picture, 0..1. */
  const at = (client: Point): Point => {
    const rect = canvasRef.current!.getBoundingClientRect()
    return { x: clamp((client.x - rect.left) / (rect.width || 1), 0, 1), y: clamp((client.y - rect.top) / (rect.height || 1), 0, 1) }
  }
  const drawing = (on: boolean) => latest.current.onDrawing?.(on)
  const beginStroke = (id: number, client: Point) => { stroke.current = { id, from: at(client), start: client, moved: false }; drawing(true) }
  const endStroke = () => { stroke.current = null; setLive(null); drawing(false) }
  const tap = (point: Point) => {
    const { marks: all, onPick: pick, onShape: shape } = latest.current
    const hit = [...all].reverse().find(mark => mark.shape.kind === 'region' && inside(mark.shape.rect, point))
    if (hit) pick?.(hit.id)
    else shape?.({ kind: 'point', ...point })
  }
  const cancelGesture = () => {
    clearTimeout(hold.current)
    if (stroke.current) endStroke()
    if (touch.current?.kind === 'swipe') latest.current.swipe?.end(0, 0)
    touch.current = null
    const { fit: f, box: b } = latest.current
    const [xlo, xhi] = range(f.w, b.w), [ylo, yhi] = range(f.h, b.h)
    springs.to('x', clamp(springs.get('x'), xlo, xhi))
    springs.to('y', clamp(springs.get('y'), ylo, yhi))
  }

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if ((event.target as Element).closest('.test-report-pin')) return
    if (!onShape && !swipe && event.pointerType === 'mouse') return
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* A pointer that is already gone does nothing more. */ }
    const client = { x: event.clientX, y: event.clientY }
    pointers.current.set(event.pointerId, client)
    if (pointers.current.size > 1) return cancelGesture()
    springs.stop('x'); springs.stop('y')
    if (swipe && event.pointerType === 'touch') {
      touch.current = { id: event.pointerId, kind: 'pending', start: client, x0: springs.get('x'), y0: springs.get('y') }
      samples.current = [{ t: performance.now(), ...client }]
      clearTimeout(hold.current)
      if (onShape) hold.current = setTimeout(() => {
        if (touch.current?.kind !== 'pending') return
        touch.current = null
        beginStroke(event.pointerId, pointers.current.get(event.pointerId) ?? client)
        setLive({ from: at(client), to: at(client) })
      }, HOLD_MS)
    } else if (onShape) beginStroke(event.pointerId, client)
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return
    const client = { x: event.clientX, y: event.clientY }
    pointers.current.set(event.pointerId, client)
    const current = stroke.current
    if (current?.id === event.pointerId) {
      if (!current.moved && Math.hypot(client.x - current.start.x, client.y - current.start.y) < 6) return
      current.moved = true
      return setLive({ from: current.from, to: at(client) })
    }
    const finger = touch.current
    if (!finger || finger.id !== event.pointerId) return
    samples.current.push({ t: performance.now(), ...client })
    if (samples.current.length > 12) samples.current.shift()
    const { fit: f, box: b, swipe: handlers } = latest.current
    if (finger.kind === 'pending') {
      const dx = client.x - finger.start.x, dy = client.y - finger.start.y
      if (Math.hypot(dx, dy) < SLOP) return
      clearTimeout(hold.current)
      finger.kind = Math.abs(dx) > Math.abs(dy) ? 'swipe' : f.h > b.h ? 'pan' : 'idle'
      // Track from here: no jump by the threshold.
      Object.assign(finger, { start: client, x0: springs.get('x'), y0: springs.get('y') })
      if (finger.kind === 'swipe') handlers?.start()
    }
    const dx = client.x - finger.start.x, dy = client.y - finger.start.y
    if (finger.kind === 'swipe') handlers?.move(dx)
    else if (finger.kind === 'pan') {
      const [xlo, xhi] = range(f.w, b.w), [ylo, yhi] = range(f.h, b.h)
      springs.set('x', rubberClamp(finger.x0 + dx, xlo, xhi, b.w)); springs.set('y', rubberClamp(finger.y0 + dy, ylo, yhi, b.h))
      apply.current()
    }
  }
  const up = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    if (!pointers.current.delete(event.pointerId)) return
    clearTimeout(hold.current)
    const client = { x: event.clientX, y: event.clientY }
    const current = stroke.current
    if (current?.id === event.pointerId) {
      endStroke()
      if (cancelled) return
      const end = at(client)
      if (!current.moved && Math.hypot(client.x - current.start.x, client.y - current.start.y) < 6) { if (!swipe || event.pointerType !== 'touch') tap(current.from); return }
      const rect = rectOf(current.from, end)
      // A line or a drag returning to its start encloses no area.
      if (rect.w > 0 && rect.h > 0) latest.current.onShape?.({ kind: 'region', rect })
      return
    }
    const finger = touch.current
    if (!finger || finger.id !== event.pointerId) return
    touch.current = null
    const velocity = releaseVelocity(samples.current), { fit: f, box: b } = latest.current
    if (finger.kind === 'swipe') latest.current.swipe?.end(cancelled ? 0 : client.x - finger.start.x, cancelled ? 0 : velocity.x)
    else if (finger.kind === 'pan') {
      const [xlo, xhi] = range(f.w, b.w), [ylo, yhi] = range(f.h, b.h)
      springs.to('x', clamp(springs.get('x') + project(velocity.x), xlo, xhi), GLIDE, velocity.x)
      springs.to('y', clamp(springs.get('y') + project(velocity.y), ylo, yhi), GLIDE, velocity.y)
    } else if (finger.kind === 'pending' && !cancelled && canvasRef.current?.contains(event.target as Node)) tap(at(client))
  }

  // A plain wheel scrolls tall pictures; modified wheels remain the host's gesture.
  useEffect(() => {
    const element = boxRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return
      const { fit: f, box: b } = latest.current
      if (f.w <= b.w + 1 && f.h <= b.h + 1) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? b.h : 1
      const [xlo, xhi] = range(f.w, b.w), [ylo, yhi] = range(f.h, b.h)
      springs.set('x', clamp(springs.get('x') - event.deltaX * unit, xlo, xhi))
      springs.set('y', clamp(springs.get('y') - event.deltaY * unit, ylo, yhi))
      apply.current()
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [springs])

  // In a column the browser scrolls unless the finger is drawing here.
  const own = useRef<() => boolean>(() => false)
  own.current = () => !!stroke.current || pointers.current.size > 1
  useEffect(() => {
    const element = boxRef.current
    if (!element || !inline || !fill) return
    const onTouch = (event: TouchEvent) => { if (own.current() && event.cancelable) event.preventDefault() }
    element.addEventListener('touchmove', onTouch, { passive: false })
    return () => element.removeEventListener('touchmove', onTouch)
  }, [inline, fill])

  const pathOf = (shape: CanvasShape) => shape.kind === 'region' ? regionPath(rectanglePoints({ x: shape.rect.x, y: shape.rect.y }, { x: shape.rect.x + shape.rect.w, y: shape.rect.y + shape.rect.h })) : ''
  const liveRect = live && rectOf(live.from, live.to)
  return <div ref={boxRef} className="test-report-shot cv-shot" data-drawable={onShape ? 'true' : undefined} data-touch={swipe ? 'pages' : undefined} data-inline={inline || undefined} data-live={live ? 'true' : undefined}
    onPointerDown={down} onPointerMove={move} onPointerUp={event => up(event)} onPointerCancel={event => up(event, true)} onLostPointerCapture={event => up(event, true)}>
    {src ? <div ref={canvasRef} className="test-report-canvas" data-sized="true" style={{ width: fit.w, height: fit.h } as CSSProperties}>
      <img src={src} alt={alt} draggable={false}/>
      <svg className="test-report-regions" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {marks.map(mark => mark.shape.kind === 'region' && <path key={mark.id} d={pathOf(mark.shape)} data-active={mark.id === activeId || undefined} vectorEffect="non-scaling-stroke"/>)}
        {draft && draft.shape.kind === 'region' && <path d={pathOf(draft.shape)} data-active="true" vectorEffect="non-scaling-stroke"/>}
        {liveRect && <path d={pathOf({ kind: 'region', rect: liveRect })} data-live="true" vectorEffect="non-scaling-stroke"/>}
      </svg>
      {marks.map(mark => {
        const pin = pinAt(mark.shape)
        return pin && <Pressable key={mark.id} type="button" className="test-report-pin" style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} data-active={mark.id === activeId || undefined}
          aria-label={msg`意見 ${mark.number}`} title={msg`意見 ${mark.number}`} onClick={() => onPick?.(mark.id)}>{mark.number}</Pressable>
      })}
      {draft && pinAt(draft.shape) && <span className="test-report-pin" style={{ left: `${pinAt(draft.shape)!.x * 100}%`, top: `${pinAt(draft.shape)!.y * 100}%` }} data-active="true" aria-hidden="true">{draft.number}</span>}
    </div>
      : failed ? <div className="cv-shot-failed" role="alert"><ImageOff size={18} aria-hidden="true"/>{uiText("無法讀取截圖")}<Pressable type="button" className="cv-act" onClick={retry}>{uiText("重試")}</Pressable></div>
        : <LoadingSkeleton label={alt}/>}
  </div>
}
