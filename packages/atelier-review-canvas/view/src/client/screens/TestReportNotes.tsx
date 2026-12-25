import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../view-ui/Controls'
import { Drawer } from '../../../../../../view-ui/Overlay'
import { List, ListItem } from '../../../../../../view-ui/Layout'
import { bridge } from '../../../bridge'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { MessageCircle, Pencil, Trash2 } from 'lucide-react'
import { textLang } from '../../shared/stage-decision'
import { rectanglePoints, boundsOf, notePoint, pinOf, regionContains, regionPath, type NotePoint, type NoteShape, type NumberedComment } from './screen-comments'

/** Butter count chip (💬 3) for rows and strip pills. */
export function NoteCount({ count, className = 'test-report-note-count' }: { count: number; className?: string }) {
  useUiLocale()
  if (!count) return null
  return <span className={className} aria-label={msg`${count} 則意見`} role="img"><MessageCircle size={12} strokeWidth={2.2} aria-hidden="true"/>{count}</span>
}

/** A numbered badge: filled on a shot's pins and the rail, outlined for a whole-screen comment. */
export function PinBadge({ number, screen = false }: { number: number; screen?: boolean }) {
  return <span className="test-report-pin-badge" data-screen={screen || undefined} aria-hidden="true">{number}</span>
}

/** The touch hint persists through the declared package draft bridge, never opaque-origin localStorage. */
export function useTouchHint(enabled: boolean): [boolean, () => void] {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!enabled || !window.matchMedia?.('(pointer: coarse)').matches) return
    let active = true
    void bridge.getDrafts().then((drafts: Record<string, string>) => {
      if (!active || drafts['hint:screenNotes']) return
      return bridge.setDrafts({ 'hint:screenNotes': '1' }).then(() => { if (active) setShown(true) })
    }).catch(() => {})
    return () => { active = false }
  }, [enabled])
  return [shown, () => setShown(false)]
}

type Zoom = { scale: number; x: number; y: number }
const IDENTITY: Zoom = { scale: 1, x: 0, y: 0 }

/**
 * One screenshot that takes comments: a drag draws a rectangular region, a tap
 * pins a point, a tap on a pin or region opens that comment. On touch one
 * finger always draws and two fingers pinch and pan. The image keeps its
 * aspect ratio inside the box; shapes are stored normalized to it.
 */
export function ShotCanvas({ src, alt, notes, draft, activeId, drawable, hint, onHint, onShape, onPick, popover }: {
  src: string
  alt: string
  /** This screenshot's comments. */
  notes: NumberedComment[]
  /** A shape being written (not yet added) and its number. */
  draft: { shape: NoteShape; number: number } | null
  activeId: string | null
  drawable: boolean
  hint: boolean
  onHint: () => void
  onShape: (shape: NoteShape) => void
  onPick: (id: string) => void
  /** The composer anchored under the region being written. */
  popover: ReactNode
}) {
  useUiLocale()
  const boxRef = useRef<HTMLDivElement>(null), canvasRef = useRef<HTMLDivElement>(null), popRef = useRef<HTMLDivElement>(null)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [zoom, setZoom] = useState<Zoom>(IDENTITY)
  const [live, setLive] = useState<NotePoint[] | null>(null)
  const [popAt, setPopAt] = useState<{ left: number; top: number } | null>(null)
  const revealed = useRef('')
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const stroke = useRef<{ id: number; start: { x: number; y: number }; point: NotePoint; moved: boolean } | null>(null)
  const pinch = useRef<{ distance: number; content: { x: number; y: number }; scale: number } | null>(null)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  // Fit the image inside its box (a phone caps it at 70% of the screen height).
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || !natural) return
    const fit = () => {
      const phone = window.matchMedia?.('(max-width: 719px)').matches ?? false
      const width = box.clientWidth, height = phone ? window.innerHeight * 0.7 : box.clientHeight
      if (!width || !height) return
      const scale = Math.min(width / natural.width, height / natural.height, phone ? width / natural.width : Infinity)
      setSize(current => {
        const next = { width: Math.round(natural.width * scale), height: Math.round(natural.height * scale) }
        return current && current.width === next.width && current.height === next.height ? current : next
      })
    }
    fit()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    observer?.observe(box)
    window.addEventListener('resize', fit)
    return () => { observer?.disconnect(); window.removeEventListener('resize', fit) }
  }, [natural])

  // The composer sits right under the region (above it when there is no room), inside the column.
  const anchor = draft ? boundsOf(draft.shape) : null
  useLayoutEffect(() => {
    const canvas = canvasRef.current, pop = popRef.current, column = boxRef.current?.parentElement
    if (!popover || !anchor || !canvas || !pop || !column) { setPopAt(null); return }
    const rect = canvas.getBoundingClientRect(), area = column.getBoundingClientRect()
    const width = pop.offsetWidth, height = pop.offsetHeight
    const below = rect.top - area.top + anchor.bottom * rect.height + 12
    const above = rect.top - area.top + anchor.top * rect.height - height - 12
    const top = below + height <= area.height || above < 0 ? Math.min(below, Math.max(0, area.height - height)) : above
    const left = Math.min(Math.max(0, rect.left - area.left + anchor.left * rect.width - 8), Math.max(0, area.width - width))
    setPopAt(current => current && Math.abs(current.left - left) < 1 && Math.abs(current.top - top) < 1 ? current : { left, top })
    // On a phone the composer is a bottom sheet: scroll the region above it once per drawing.
    const key = `${anchor.left}:${anchor.top}:${anchor.bottom}`
    if (revealed.current === key || getComputedStyle(pop).position !== 'fixed') return
    revealed.current = key
    const scroller = boxRef.current?.closest('.test-report-viewer-main')
    const visibleBottom = Math.min(pop.getBoundingClientRect().top, scroller?.getBoundingClientRect().bottom ?? Infinity) - 16
    const covered = rect.top + anchor.bottom * rect.height - visibleBottom
    if (covered > 0 && scroller) scroller.scrollBy?.({ top: covered, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [popover, anchor?.left, anchor?.top, anchor?.bottom, size, zoom]) // eslint-disable-line react-hooks/exhaustive-deps

  const at = (clientX: number, clientY: number): NotePoint => {
    const rect = canvasRef.current!.getBoundingClientRect()
    return notePoint((clientX - rect.left) / (rect.width || 1), (clientY - rect.top) / (rect.height || 1))
  }
  /** The canvas's untransformed top-left in client coordinates. */
  const origin = () => {
    const rect = canvasRef.current!.getBoundingClientRect(), { x, y } = zoomRef.current
    return { left: rect.left - x, top: rect.top - y }
  }
  const pair = () => {
    const [a, b] = [...pointers.current.values()]
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drawable || (event.pointerType === 'mouse' && event.button !== 0)) return
    if ((event.target as Element).closest('.test-report-pin')) return
    if (hint) onHint()
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* A pointer that is already gone draws nothing more. */ }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.current.size === 1) {
      stroke.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, point: at(event.clientX, event.clientY), moved: false }
    } else if (pointers.current.size === 2 && event.pointerType === 'touch') {
      stroke.current = null
      setLive(null)
      const { distance, mid } = pair(), base = origin(), current = zoomRef.current
      pinch.current = { distance, scale: current.scale, content: { x: (mid.x - base.left - current.x) / current.scale, y: (mid.y - base.top - current.y) / current.scale } }
    }
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pinch.current && pointers.current.size >= 2) {
      const { distance, mid } = pair(), base = origin(), start = pinch.current
      const scale = Math.min(4, Math.max(1, start.scale * distance / start.distance))
      setZoom({ scale, x: mid.x - base.left - start.content.x * scale, y: mid.y - base.top - start.content.y * scale })
      return
    }
    const current = stroke.current
    if (!current || current.id !== event.pointerId) return
    if (!current.moved && Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) < 6) return
    current.moved = true
    setLive(rectanglePoints(current.point, at(event.clientX, event.clientY)))
  }
  const up = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    if (!pointers.current.delete(event.pointerId)) return
    if (pinch.current) {
      if (pointers.current.size < 2) {
        pinch.current = null
        if (zoomRef.current.scale <= 1.02) setZoom(IDENTITY)
      }
      return
    }
    const current = stroke.current
    if (!current || current.id !== event.pointerId) return
    stroke.current = null
    setLive(null)
    if (cancelled) return
    const end = at(event.clientX, event.clientY)
    if (current.moved || Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) >= 6) {
      // A line or a drag returning to its start encloses no area.
      if (end.x !== current.point.x && end.y !== current.point.y) {
        onShape({ kind: 'region', points: rectanglePoints(current.point, end) })
      }
      return
    }
    const point = current.point
    const hit = [...notes].reverse().find(note => note.shape.kind === 'region' && regionContains(note.shape.points, point))
    if (hit) onPick(hit.id)
    else onShape({ kind: 'point', point })
  }

  const style = size ? { width: size.width, height: size.height, '--note-zoom': zoom.scale,
    transform: zoom.scale === 1 ? undefined : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` } as CSSProperties : undefined
  const shapes = [...notes.map(note => ({ id: note.id, shape: note.shape, number: note.number, active: note.id === activeId })),
    ...(draft && !notes.some(note => note.id === activeId) ? [{ id: '', shape: draft.shape, number: draft.number, active: true }] : [])]
  return <>
    <div ref={boxRef} className="test-report-shot" data-drawable={drawable || undefined}>
      <div ref={canvasRef} className="test-report-canvas" style={style} data-sized={size ? 'true' : undefined}
        onPointerDown={down} onPointerMove={move} onPointerUp={event => up(event)} onPointerCancel={event => up(event, true)}
        onLostPointerCapture={event => up(event, true)}>
        <img src={src} alt={alt} draggable={false} onLoad={event => setNatural({ width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 })}/>
        <svg className="test-report-regions" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {shapes.map(({ id, shape, active }) => shape.kind === 'region'
            && <path key={id || 'draft'} d={regionPath(shape.points)} data-active={active || undefined} vectorEffect="non-scaling-stroke"/>)}
          {live && <path d={regionPath(live)} data-live="true" vectorEffect="non-scaling-stroke"/>}
        </svg>
        {shapes.map(({ id, shape, number, active }) => {
          const pin = pinOf(shape)
          if (!pin) return null
          const place = { left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }
          return id ? <Pressable key={id} type="button" className="test-report-pin" style={place} data-active={active || undefined}
            aria-label={msg`意見 ${number}`} title={msg`意見 ${number}`} onClick={() => onPick(id)}>{number}</Pressable>
            : <span key="draft" className="test-report-pin" style={place} data-active="true" aria-hidden="true">{number}</span>
        })}
      </div>
      {hint && <span className="test-report-hint" role="note">{uiText("單指拖曳框選範圍 · 雙指縮放")}</span>}
    </div>
    {popover && <div ref={popRef} className="test-report-note-pop" style={popAt ? { left: popAt.left, top: popAt.top } : { left: 0, top: 0, opacity: 0 }}>{popover}</div>}
  </>
}

/** The rail: this screen's comments in number order, each with edit and delete, then the whole-screen composer. */
export function NotesRail({ notes, activeId, onEdit, onRemove, composer }: {
  notes: NumberedComment[]
  activeId: string | null
  onEdit: (id: string) => void
  onRemove: (id: string) => void
  composer: ReactNode
}) {
  useUiLocale()
  return <Drawer as="aside" className="test-report-notes" aria-label={uiText("這個畫面的意見")}>
    <div className="test-report-column-head"><h3>{uiText("意見")}</h3>{notes.length > 0 && <small>{notes.length}</small>}</div>
    {notes.length > 0 && <List ordered className="test-report-note-list">
      {notes.map(note => <ListItem key={note.id} className="test-report-note" data-active={note.id === activeId || undefined}>
        <PinBadge number={note.number} screen={note.side === 'screen'}/>
        <div className="test-report-note-text">
          {note.text && <span lang={textLang(note.text)}>{note.text}</span>}
        </div>
        <span className="test-report-note-actions">
          <Pressable type="button" aria-label={msg`編輯意見 ${note.number}`} title={uiText("編輯")} onClick={() => onEdit(note.id)}><Pencil size={16} aria-hidden="true"/></Pressable>
          <Pressable type="button" aria-label={msg`刪除意見 ${note.number}`} title={uiText("刪除")} onClick={() => onRemove(note.id)}><Trash2 size={16} aria-hidden="true"/></Pressable>
        </span>
      </ListItem>)}
    </List>}
    <div className="test-report-notes-composer">{composer}</div>
  </Drawer>
}
