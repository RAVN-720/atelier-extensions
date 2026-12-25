import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Button } from '../../../../../../../../view-ui/Controls'
import { List, ListItem } from '../../../../../../../../view-ui/Layout'
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ChevronsLeftRight, Columns2, Maximize2, SplitSquareHorizontal } from 'lucide-react'
import type { BlockOf, Img } from '../../../../shared/page-blocks'
import { useCanvasImage } from '../../../canvas/canvas-images'
import { LoadingSkeleton } from '../../../../renderer/components/LoadingSkeleton'
import { HIDDEN, useBlocksEnv } from './blocks-env'
import { openPictures } from './media'

/**
 * A picture the daemon copied into the page's asset store; read through `canvas.asset`.
 * With `zoom` it is a button that opens the block's pictures full size.
 */
function Picture({ img, size = 'preview', natural = true, zoom }: { img: Img; size?: 'preview' | 'full'; /** Keep the picture's own proportions (else the frame's). */ natural?: boolean; zoom?: () => void }) {
  useUiLocale()
  const { store, canvasId } = useBlocksEnv()
  const { src, failed } = useCanvasImage(store.client, canvasId, img.image ?? null, size)
  const ratio = natural && img.image ? `${img.image.width} / ${img.image.height}` : undefined
  const name = img.caption ?? img.label ?? ''
  const content = src ? <img src={src} alt={name} draggable={false}/> : img.image && !failed ? <LoadingSkeleton compact label={name || uiText('圖片')}/> : null
  return zoom && img.image
    ? <Pressable type="button" className="bk-picture bk-picture-zoom" style={ratio ? { aspectRatio: ratio } : undefined} aria-label={msg`放大看${name ? `：${name}` : uiText('圖片')}`} onClick={zoom}>{content}</Pressable>
    : <span className="bk-picture" style={ratio ? { aspectRatio: ratio } : undefined}>{content}</span>
}
/** Opens these pictures of the block full size, starting at `at`. */
function useZoom(title: string, images: readonly Img[]) {
  const { canvasId } = useBlocksEnv()
  return (at: number) => () => openPictures(canvasId, title, images, at)
}

export function GalleryBlock({ block }: { block: BlockOf<'gallery'> }) {
  const images = block.images.slice(0, 24), zoom = useZoom(uiText('圖片'), images)
  return <List className="bk-gallery">{images.map((img, index) => <ListItem key={index}><figure>
    <Picture img={img} natural={false} zoom={zoom(index)}/>
    {(img.caption ?? img.label) && <figcaption>{img.caption ?? img.label}</figcaption>}
  </figure></ListItem>)}</List>
}

/**
 * Before and after, either in one frame split by a line the person drags (or moves with the arrow keys),
 * or side by side. Either picture opens both full size.
 */
export function CompareBlock({ block }: { block: BlockOf<'compare'> }) {
  useUiLocale()
  const [at, setAt] = useState(50), [mode, setMode] = useState<'slider' | 'side'>('slider')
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
  const before = block.before.label ?? uiText('之前'), after = block.after.label ?? uiText('之後')
  const pair = [{ ...block.before, label: before }, { ...block.after, label: after }]
  const zoom = useZoom(`${before} / ${after}`, pair)
  return <figure className="bk-compare" data-mode={mode}>
    <div className="bk-compare-modes" role="group" aria-label={uiText("對照方式")}>
      <Button type="button" className="bk-small-btn" aria-pressed={mode === 'slider'} onClick={() => setMode('slider')}><SplitSquareHorizontal size={15} aria-hidden="true"/>{uiText("拖曳對照")}</Button>
      <Button type="button" className="bk-small-btn" aria-pressed={mode === 'side'} onClick={() => setMode('side')}><Columns2 size={15} aria-hidden="true"/>{uiText("並排")}</Button>
    </div>
    {mode === 'side' ? <div className="bk-compare-side">
      {pair.map((img, index) => <figure key={index}><Picture img={img} size="full" zoom={zoom(index)}/><figcaption>{img.label}</figcaption></figure>)}
    </div> : <div ref={frame} className="bk-compare-frame" style={{ ['--bk-split' as string]: `${at}%` }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div className="bk-compare-before"><Picture img={block.before} size="full"/></div>
      <div className="bk-compare-after" aria-hidden={at >= 100 || undefined}><Picture img={block.after} size="full"/></div>
      <span className="bk-compare-tag" data-side="before">{before}</span>
      <span className="bk-compare-tag" data-side="after">{after}</span>
      <span className="bk-compare-line" aria-hidden="true"/>
      <span className="bk-compare-handle" role="slider" tabIndex={0} aria-label={msg`${before}與${after}的分界`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at)}
        aria-valuetext={`${before} ${Math.round(at)}%`} onKeyDown={key}><ChevronsLeftRight size={20} aria-hidden="true"/></span>
      {block.before.image && <Pressable type="button" className="bk-compare-zoom" aria-label={uiText("放大看")} title={uiText("放大看")} onPointerDown={event => event.stopPropagation()} onClick={zoom(at >= 50 ? 0 : 1)}><Maximize2 size={16} aria-hidden="true"/></Pressable>}
    </div>}
    {(block.before.caption || block.after.caption) && <figcaption>{[block.before.caption, block.after.caption].filter(Boolean).join(' → ')}</figcaption>}
  </figure>
}

/** A screenshot with numbered pins, and the same numbers as a legend beside it. */
export function AnnotatedBlock({ block }: { block: BlockOf<'annotated'> }) {
  useUiLocale()
  const pins = block.pins.filter(pin => Number.isFinite(pin.x) && Number.isFinite(pin.y))
  const zoom = useZoom(block.image.label ?? block.image.caption ?? uiText('截圖'), [block.image])
  return <figure className="bk-annotated">
    <div className="bk-annotated-image">
      <Picture img={block.image} size="full" zoom={zoom(0)}/>
      {pins.map((pin, index) => <span key={index} className="bk-pin" data-tone={pin.tone} aria-hidden="true"
        style={{ left: `${Math.max(0, Math.min(1, pin.x)) * 100}%`, top: `${Math.max(0, Math.min(1, pin.y)) * 100}%` }}>{index + 1}</span>)}
    </div>
    <List ordered className="bk-pin-legend">{pins.map((pin, index) => <ListItem key={index} data-tone={pin.tone}><span className="bk-pin" data-tone={pin.tone} aria-hidden="true">{index + 1}</span>
      <span>{pin.tone === 'warning' && <span className={HIDDEN}>{uiText("注意：")}</span>}{pin.text}</span></ListItem>)}</List>
    {block.image.caption && <figcaption>{block.image.caption}</figcaption>}
  </figure>
}
