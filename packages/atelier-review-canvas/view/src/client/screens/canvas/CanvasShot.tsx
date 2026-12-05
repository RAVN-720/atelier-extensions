import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type Ref } from 'react'
import { ImageOff } from 'lucide-react'
import type { CanvasImage, CanvasShape } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../renderer/components/LoadingSkeleton'
import { inside, pinAt, rectOf, type ThreadMark } from '../../canvas/canvas-model'
import { useCanvasImage } from '../../canvas/canvas-images'
import type { WorkspaceClient } from '../../transport'
import { rectanglePoints, regionPath } from '../screen-comments'
import { clamp, GLIDE, project, releaseVelocity, rubberband, rubberClamp, Springs } from '../viewer-springs'

type Point = { x: number; y: number }
type Box = { w: number; h: number }
type Fit = { w: number; h: number; x: number; y: number }
export interface SwipeHandlers { start: () => void; move: (dx: number) => void; end: (dx: number, velocity: number) => void }
export interface ShotControl { zoom: (step: 1 | -1 | 0) => void }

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
function range(fit: number, size: number, scale: number): [number, number] {
  const content = fit * scale
  return content <= size ? [(size - content) / 2, (size - content) / 2] : [size - content, 0]
}

/**
 * One picture that takes comments. With a mouse or pen a drag draws a region
 * and a click pins a point; ⌘/ctrl + wheel (or a trackpad pinch) zooms. Two
 * fingers pinch and pan. One finger draws on a wide screen; on the phone
 * (`swipe`) it swipes pages, holds to draw, and taps to pin a point.
 */
export function CanvasShot({ client, canvasId, image, alt, marks = [], draft = null, activeId = null, onShape, onPick, onDrawing, swipe, inline = false, ref }: {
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
  ref?: Ref<ShotControl>
}) {
  const { src, failed, retry } = useCanvasImage(client, canvasId, image, 'full')
  const boxRef = useRef<HTMLDivElement>(null), canvasRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Box>({ w: 0, h: 0 })
  const [live, setLive] = useState<{ from: Point; to: Point } | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const fill = !!swipe
  const fit = fitOf(image, box, fill)
  const latest = useRef({ fit, box, marks, onShape, onPick, onDrawing, swipe })
  latest.current = { fit, box, marks, onShape, onPick, onDrawing, swipe }

  const apply = useRef(() => {})
  const [springs] = useState(() => new Springs({ scale: { eps: 0.0005, value: 1 }, x: { eps: 0.3 }, y: { eps: 0.3 } }, () => apply.current()))
  apply.current = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const scale = springs.get('scale')
    canvas.style.transform = `translate(${springs.get('x')}px, ${springs.get('y')}px) scale(${scale})`
    canvas.style.setProperty('--note-zoom', String(scale))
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
  const maxScale = () => Math.max(4, image.width / Math.max(1, latest.current.fit.w) * 1.5)
  /** Put the picture at this zoom with the content under (px, py) held in place. */
  const zoomTo = useCallback((scale: number, px: number, py: number) => {
    const { fit: f, box: b } = latest.current
    const s0 = springs.get('scale'), cx = (px - springs.get('x')) / s0, cy = (py - springs.get('y')) / s0
    const [xlo, xhi] = range(f.w, b.w, scale), [ylo, yhi] = range(f.h, b.h, scale)
    springs.to('scale', scale); springs.to('x', clamp(px - cx * scale, xlo, xhi)); springs.to('y', clamp(py - cy * scale, ylo, yhi))
    setZoomed(scale > 1.01)
  }, [springs])
  // A resized box starts fitted again; a zoom in progress keeps its place.
  const placed = useRef('')
  useLayoutEffect(() => {
    const key = `${image.sha256}:${box.w}x${box.h}:${fill}`
    if (placed.current === key) { apply.current(); return }
    const first = !placed.current.startsWith(`${image.sha256}:`)
    placed.current = key
    const scale = first ? 1 : springs.get('scale')
    const [xlo, xhi] = range(fit.w, box.w, scale), [ylo, yhi] = range(fit.h, box.h, scale)
    springs.set('scale', scale)
    springs.set('x', first || scale <= 1.01 ? (xlo + xhi) / 2 : clamp(springs.get('x'), xlo, xhi))
    springs.set('y', first || ylo === yhi ? yhi : clamp(springs.get('y'), ylo, yhi))
    if (first) setZoomed(false)
    apply.current()
  })
  // The region being written about stays visible when the phone's composer takes room.
  const reveal = draft && draft.shape.kind !== 'page' ? draft.shape : null
  const top = reveal ? reveal.kind === 'region' ? reveal.rect.y : reveal.y : 0, bottom = reveal ? reveal.kind === 'region' ? reveal.rect.y + reveal.rect.h : reveal.y : 0
  useEffect(() => {
    if (!reveal || !box.h) return
    const scale = springs.target('scale'), y = springs.target('y'), [lo, hi] = range(fit.h, box.h, scale)
    const a = y + top * fit.h * scale, b = y + bottom * fit.h * scale
    const next = b > box.h - 16 ? y - (b - box.h + 16) : a < 16 ? y + 16 - a : y
    if (next !== y) springs.to('y', clamp(next, lo, hi))
  }, [!!reveal, top, bottom, box.h, fit.h]) // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    zoom: step => {
      const { fit: f, box: b } = latest.current
      const readable = Math.min(maxScale(), Math.max(1.8, image.width / Math.max(1, f.w) / (window.devicePixelRatio || 1)))
      zoomTo(step === 0 || springs.target('scale') > 1.01 ? step === 1 ? Math.min(maxScale(), springs.target('scale') * 1.4) : 1 : step === 1 ? readable : 1, b.w / 2, b.h / 2)
    }
  }), [zoomTo]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- pointers
  const pointers = useRef(new Map<number, Point>())
  const stroke = useRef<{ id: number; from: Point; start: Point; moved: boolean } | null>(null)
  const touch = useRef<{ id: number; kind: 'pending' | 'pan' | 'swipe' | 'idle'; start: Point; x0: number; y0: number } | null>(null)
  const pinch = useRef<{ distance: number; scale: number; cx: number; cy: number; mid: Point } | null>(null)
  const samples = useRef<Array<{ t: number; x: number; y: number }>>([])
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(hold.current), [])
  /** On the picture, 0..1. */
  const at = (client: Point): Point => {
    const rect = canvasRef.current!.getBoundingClientRect()
    return { x: clamp((client.x - rect.left) / (rect.width || 1), 0, 1), y: clamp((client.y - rect.top) / (rect.height || 1), 0, 1) }
  }
  const local = (client: Point): Point => {
    const rect = boxRef.current!.getBoundingClientRect()
    return { x: client.x - rect.left, y: client.y - rect.top }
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
  const startPinch = () => {
    clearTimeout(hold.current)
    if (stroke.current) endStroke()
    if (touch.current?.kind === 'swipe') latest.current.swipe?.end(0, 0)
    touch.current = null
    const [a, b] = [...pointers.current.values()].map(local)
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, scale = springs.get('scale')
    pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale, cx: (mid.x - springs.get('x')) / scale, cy: (mid.y - springs.get('y')) / scale, mid }
  }

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if ((event.target as Element).closest('.test-report-pin')) return
    if (!onShape && !swipe && event.pointerType === 'mouse') return
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* A pointer that is already gone does nothing more. */ }
    const client = { x: event.clientX, y: event.clientY }
    pointers.current.set(event.pointerId, client)
    if (pointers.current.size === 2 && event.pointerType === 'touch') return startPinch()
    if (pointers.current.size > 1) return
    springs.stop('x'); springs.stop('y'); springs.stop('scale')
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
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()].map(local), start = pinch.current, max = maxScale()
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, raw = start.scale * Math.hypot(a.x - b.x, a.y - b.y) / start.distance
      const scale = raw < 1 ? 1 - rubberband(1 - raw, 1) : raw > max ? max + rubberband(raw - max, max) : raw
      start.mid = mid
      springs.set('scale', scale); springs.set('x', mid.x - start.cx * scale); springs.set('y', mid.y - start.cy * scale)
      return apply.current()
    }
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
      const scale = springs.get('scale')
      finger.kind = scale > 1.01 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'swipe' : f.h > b.h ? 'pan' : 'idle'
      // Track from here: no jump by the threshold.
      Object.assign(finger, { start: client, x0: springs.get('x'), y0: springs.get('y') })
      if (finger.kind === 'swipe') handlers?.start()
    }
    const dx = client.x - finger.start.x, dy = client.y - finger.start.y
    if (finger.kind === 'swipe') handlers?.move(dx)
    else if (finger.kind === 'pan') {
      const scale = springs.get('scale'), [xlo, xhi] = range(f.w, b.w, scale), [ylo, yhi] = range(f.h, b.h, scale)
      springs.set('x', rubberClamp(finger.x0 + dx, xlo, xhi, b.w)); springs.set('y', rubberClamp(finger.y0 + dy, ylo, yhi, b.h))
      apply.current()
    }
  }
  const up = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    if (!pointers.current.delete(event.pointerId)) return
    clearTimeout(hold.current)
    if (pinch.current) {
      if (pointers.current.size < 2) {
        const { mid } = pinch.current
        pinch.current = null
        const scale = clamp(springs.get('scale'), 1, maxScale())
        zoomTo(scale < 1.05 ? 1 : scale, mid.x, mid.y)
      }
      return
    }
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
      const scale = springs.get('scale'), [xlo, xhi] = range(f.w, b.w, scale), [ylo, yhi] = range(f.h, b.h, scale)
      springs.to('x', clamp(springs.get('x') + project(velocity.x), xlo, xhi), GLIDE, velocity.x)
      springs.to('y', clamp(springs.get('y') + project(velocity.y), ylo, yhi), GLIDE, velocity.y)
    } else if (finger.kind === 'pending' && !cancelled && canvasRef.current?.contains(event.target as Node)) tap(at(client))
  }

  // ⌘/ctrl + wheel and trackpad pinch zoom; a plain wheel pans what is larger than the box.
  useEffect(() => {
    const element = boxRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      const { fit: f, box: b } = latest.current
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? b.h : 1, s0 = springs.get('scale'), point = local({ x: event.clientX, y: event.clientY })
      const zooming = event.ctrlKey || event.metaKey
      if (!zooming && f.w * s0 <= b.w + 1 && f.h * s0 <= b.h + 1) return
      event.preventDefault()
      const scale = zooming ? clamp(s0 * Math.exp(-clamp(event.deltaY * unit, -40, 40) * 0.01), 1, maxScale()) : s0
      const [xlo, xhi] = range(f.w, b.w, scale), [ylo, yhi] = range(f.h, b.h, scale)
      const x = zooming ? point.x - (point.x - springs.get('x')) * scale / s0 : springs.get('x') - event.deltaX * unit
      const y = zooming ? point.y - (point.y - springs.get('y')) * scale / s0 : springs.get('y') - event.deltaY * unit
      springs.set('scale', scale); springs.set('x', clamp(x, xlo, xhi)); springs.set('y', clamp(y, ylo, yhi))
      apply.current()
      setZoomed(scale > 1.01)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [springs]) // eslint-disable-line react-hooks/exhaustive-deps

  // In a column the browser scrolls, unless the finger is drawing here or holds a picture that is zoomed.
  const own = useRef<() => boolean>(() => false)
  own.current = () => !!stroke.current || pointers.current.size > 1 || springs.get('scale') > 1.01
  useEffect(() => {
    const element = boxRef.current
    if (!element || !inline || !fill) return
    const onTouch = (event: TouchEvent) => { if (own.current() && event.cancelable) event.preventDefault() }
    element.addEventListener('touchmove', onTouch, { passive: false })
    return () => element.removeEventListener('touchmove', onTouch)
  }, [inline, fill])

  const pathOf = (shape: CanvasShape) => shape.kind === 'region' ? regionPath(rectanglePoints({ x: shape.rect.x, y: shape.rect.y }, { x: shape.rect.x + shape.rect.w, y: shape.rect.y + shape.rect.h })) : ''
  const liveRect = live && rectOf(live.from, live.to)
  return <div ref={boxRef} className="test-report-shot cv-shot" data-drawable={onShape ? 'true' : undefined} data-touch={swipe ? 'pages' : undefined} data-inline={inline || undefined} data-zoomed={zoomed || undefined} data-live={live ? 'true' : undefined}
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
        return pin && <button key={mark.id} type="button" className="test-report-pin" style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} data-active={mark.id === activeId || undefined}
          aria-label={`意見 ${mark.number}`} title={`意見 ${mark.number}`} onClick={() => onPick?.(mark.id)}>{mark.number}</button>
      })}
      {draft && pinAt(draft.shape) && <span className="test-report-pin" style={{ left: `${pinAt(draft.shape)!.x * 100}%`, top: `${pinAt(draft.shape)!.y * 100}%` }} data-active="true" aria-hidden="true">{draft.number}</span>}
    </div>
      : failed ? <div className="cv-shot-failed" role="alert"><ImageOff size={18} aria-hidden="true"/>無法讀取截圖<button type="button" className="cv-act" onClick={retry}>重試</button></div>
        : <LoadingSkeleton label={alt}/>}
  </div>
}
