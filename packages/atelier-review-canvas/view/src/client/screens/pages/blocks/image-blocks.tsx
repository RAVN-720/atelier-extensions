import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ChevronsLeftRight } from 'lucide-react'
import type { BlockOf, Img } from '../../../../shared/page-blocks'
import { useCanvasImage } from '../../../canvas/canvas-images'
import { LoadingSkeleton } from '../../../../renderer/components/LoadingSkeleton'
import { HIDDEN, useBlocksEnv } from './blocks-env'

/** A picture the daemon copied into the page's asset store; read through `canvas.asset`. */
function Picture({ img, size = 'preview', natural = true }: { img: Img; size?: 'preview' | 'full'; /** Keep the picture's own proportions (else the frame's). */ natural?: boolean }) {
  const { store, canvasId } = useBlocksEnv()
  const { src, failed } = useCanvasImage(store.client, canvasId, img.image ?? null, size)
  const ratio = natural && img.image ? `${img.image.width} / ${img.image.height}` : undefined
  return <span className="bk-picture" style={ratio ? { aspectRatio: ratio } : undefined}>
    {src ? <img src={src} alt={img.caption ?? img.label ?? ''} draggable={false}/> : img.image && !failed ? <LoadingSkeleton compact label={img.caption ?? img.label ?? '圖片'}/> : null}
  </span>
}

export function GalleryBlock({ block }: { block: BlockOf<'gallery'> }) {
  return <ul className="bk-gallery">{block.images.slice(0, 24).map((img, index) => <li key={index}><figure>
    <Picture img={img} natural={false}/>
    {(img.caption ?? img.label) && <figcaption>{img.caption ?? img.label}</figcaption>}
  </figure></li>)}</ul>
}

/** Before and after in one frame, split by a line the person drags (or moves with the arrow keys). */
export function CompareBlock({ block }: { block: BlockOf<'compare'> }) {
  const [at, setAt] = useState(50)
  const frame = useRef<HTMLDivElement>(null), dragging = useRef<number | null>(null)
  const place = (clientX: number) => {
    const box = frame.current?.getBoundingClientRect()
    if (box?.width) setAt(Math.max(0, Math.min(100, ((clientX - box.left) / box.width) * 100)))
  }
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragging.current !== null) return
    dragging.current = event.pointerId
    event.currentTarget.setPointerCapture?.(event.pointerId)
    place(event.clientX)
  }
  const move = (event: PointerEvent<HTMLDivElement>) => { if (dragging.current === event.pointerId) place(event.clientX) }
  const up = (event: PointerEvent<HTMLDivElement>) => { if (dragging.current === event.pointerId) dragging.current = null }
  const key = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 10 : 2
    const next = event.key === 'ArrowLeft' ? at - step : event.key === 'ArrowRight' ? at + step : event.key === 'Home' ? 0 : event.key === 'End' ? 100 : null
    if (next === null) return
    event.preventDefault()
    setAt(Math.max(0, Math.min(100, next)))
  }
  const before = block.before.label ?? '之前', after = block.after.label ?? '之後'
  return <figure className="bk-compare">
    <div ref={frame} className="bk-compare-frame" style={{ ['--bk-split' as string]: `${at}%` }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div className="bk-compare-before"><Picture img={block.before} size="full"/></div>
      <div className="bk-compare-after" aria-hidden={at >= 100 || undefined}><Picture img={block.after} size="full"/></div>
      <span className="bk-compare-tag" data-side="before">{before}</span>
      <span className="bk-compare-tag" data-side="after">{after}</span>
      <span className="bk-compare-line" aria-hidden="true"/>
      <span className="bk-compare-handle" role="slider" tabIndex={0} aria-label={`${before}與${after}的分界`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at)}
        aria-valuetext={`${before} ${Math.round(at)}%`} onKeyDown={key}><ChevronsLeftRight size={20} aria-hidden="true"/></span>
    </div>
    {(block.before.caption || block.after.caption) && <figcaption>{[block.before.caption, block.after.caption].filter(Boolean).join(' → ')}</figcaption>}
  </figure>
}

/** A screenshot with numbered pins, and the same numbers as a legend beside it. */
export function AnnotatedBlock({ block }: { block: BlockOf<'annotated'> }) {
  const pins = block.pins.filter(pin => Number.isFinite(pin.x) && Number.isFinite(pin.y))
  return <figure className="bk-annotated">
    <div className="bk-annotated-image">
      <Picture img={block.image} size="full"/>
      {pins.map((pin, index) => <span key={index} className="bk-pin" data-tone={pin.tone} aria-hidden="true"
        style={{ left: `${Math.max(0, Math.min(1, pin.x)) * 100}%`, top: `${Math.max(0, Math.min(1, pin.y)) * 100}%` }}>{index + 1}</span>)}
    </div>
    <ol className="bk-pin-legend">{pins.map((pin, index) => <li key={index} data-tone={pin.tone}><span className="bk-pin" data-tone={pin.tone} aria-hidden="true">{index + 1}</span>
      <span>{pin.tone === 'warning' && <span className={HIDDEN}>注意：</span>}{pin.text}</span></li>)}</ol>
    {block.image.caption && <figcaption>{block.image.caption}</figcaption>}
  </figure>
}
