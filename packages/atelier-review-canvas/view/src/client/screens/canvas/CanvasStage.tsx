import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { MessageCirclePlus, ZoomIn } from 'lucide-react'
import type { CanvasBlock, CanvasDetail, CanvasImage, CanvasPage, CanvasShape, CanvasThread } from '../../../shared/contracts/canvas'
import { textLang } from '../../../shared/stage-decision'
import { canvasPlace, ownText } from '../../../shared/canvas-doc'
import { blockMarks, isCurrent, isList, isPageAnchor, mainBlock, onlySection, pageImage, pageLines, sectionThreads } from '../../canvas/canvas-model'
import type { WorkspaceClient } from '../../transport'
import { project, reducedMotion, rubberband, Springs } from '../viewer-springs'
import { ResultMark, useFocusInside } from './canvas-ui'
import { CanvasShot, type ShotControl, type SwipeHandlers } from './CanvasShot'

export interface StageDraft { blockId: string; shape: CanvasShape; number: number }
interface Props {
  client: WorkspaceClient
  detail: CanvasDetail
  threads: CanvasThread[]
  draft: StageDraft | null
  activeId: string | null
  onShape: (blockId: string, shape: CanvasShape, sectionId: string | null) => void
  onPick: (id: string) => void
  onDrawing: (drawing: boolean) => void
  control?: Ref<ShotControl>
}
/** What only a page of several things needs. */
interface ListProps {
  /** The one a comment is being written for. */
  sectionId: string | null
  /** Brought into view when the page is opened for it. */
  show: { id: string } | null
  onComment?: (sectionId: string) => void
}

/** A page on a wide screen: its blocks side by side, the last one (the newest) largest. Several things are read as a list. */
export function CanvasStage({ page, client, detail, threads, draft, activeId, onShape, onPick, onDrawing, control, ...list }: Props & ListProps & { page: CanvasPage }) {
  if (isSourcePage(page)) return <CanvasSourceSlide page={page} client={client} detail={detail} threads={threads} draft={draft} activeId={activeId} onShape={onShape} onPick={onPick} onDrawing={onDrawing} control={control}/>
  if (isList(page)) return <CanvasSections page={page} client={client} detail={detail} threads={threads} draft={draft} activeId={activeId} onShape={onShape} onPick={onPick} onDrawing={onDrawing} control={control} {...list}/>
  const one = onlySection(page), thing = one ?? page, main = mainBlock(thing)
  const lines = pageLines(page), bare = !lines.length && !pageImage(thing)
  const textOf = (block: CanvasBlock) => bare && block === main ? page.title
    : [block === main && one ? ownText(page.title, one.title) : '', ownText(thing.title, block.text), block === main ? thing.reason : ''].filter(Boolean).join('\n')
  return <div className="cv-stage" data-blocks={thing.blocks.length}>
    {thing.blocks.map(block => {
      const text = textOf(block)
      return <section key={block.id} className="test-report-column" aria-label={block.label ?? page.title} data-tone={block === main ? page.result : 'before'}>
        {(block.label || block.provenance) && <div className="test-report-column-head">{block.label && <h3>{block.label}</h3>}{block.provenance && <small lang={textLang(block.provenance)}>{block.provenance}</small>}</div>}
        {text && <p className="test-report-behavior" lang={textLang(text)}>{text}</p>}
        {block.image && <CanvasShot key={block.image.sha256} client={client} canvasId={detail.canvas.id} image={block.image} alt={`${page.title} ${block.label ?? '畫面'}`}
          marks={blockMarks(threads, block.id, detail)} draft={draft?.blockId === block.id ? draft : null} activeId={activeId}
          onShape={shape => onShape(block.id, shape, one?.id ?? null)} onPick={onPick} onDrawing={onDrawing} ref={block === main ? control : undefined}/>}
      </section>
    })}
    {thing.blocks.length === 0 && <p className="test-report-behavior" lang={textLang(lines.join('\n') || page.title)}>{lines.join('\n') || page.title}</p>}
  </div>
}

/** The things the agent put together, in its order, as one column to read. Each can be commented on, its pictures as anywhere. */
function CanvasSections({ page, client, detail, threads, draft, activeId, onShape, onPick, onDrawing, control, sectionId, show, onComment, swipe }: Props & ListProps & { page: CanvasPage; swipe?: SwipeHandlers }) {
  const ref = useRef<HTMLDivElement>(null)
  const reveal = (id: string | null | undefined, block: ScrollLogicalPosition) => {
    const section = id ? [...ref.current?.querySelectorAll<HTMLElement>('.cv-section') ?? []].find(entry => entry.dataset.section === id) : null
    section?.scrollIntoView?.({ block, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }
  // The thing that was asked for, then whatever a comment that is picked or written is about.
  useEffect(() => reveal(show?.id, 'start'), [show]) // eslint-disable-line react-hooks/exhaustive-deps
  const active = threads.find(thread => thread.id === activeId), about = active ? canvasPlace(detail.doc, active.anchor)?.section?.id : sectionId
  useEffect(() => reveal(about, 'nearest'), [about, activeId]) // eslint-disable-line react-hooks/exhaustive-deps
  const sections = page.sections ?? [], zoomed = sections.find(section => section.id === sectionId && pageImage(section)) ?? sections.find(section => pageImage(section))
  const body = sections.map(section => {
    const here = sectionThreads(detail.doc, threads, section.id).filter(thread => isCurrent(thread, detail.canvas.rev)), main = mainBlock(section)
    return <section key={section.id} className="cv-section" data-section={section.id} data-current={section.id === sectionId || undefined} aria-label={section.title}>
      <header>
        {section.result && <ResultMark result={section.result}/>}
        <h3 lang={textLang(section.title)}>{section.title}</h3>
        {here.map(thread => <button key={thread.id} type="button" className="test-report-pin-badge" data-screen={isPageAnchor(thread.anchor) || undefined} data-active={thread.id === activeId || undefined} aria-label={`意見 ${thread.number}`} title={`意見 ${thread.number}`} onClick={() => onPick(thread.id)}>{thread.number}</button>)}
        {onComment && <button type="button" className="cv-x cv-section-comment" aria-label={`對「${section.title}」留言`} title="留言" onClick={() => onComment(section.id)}><MessageCirclePlus size={17} aria-hidden="true"/></button>}
      </header>
      {section.reason && <p lang={textLang(section.reason)}>{section.reason}</p>}
      <div className="cv-section-blocks" data-blocks={section.blocks.filter(block => block.image).length}>{section.blocks.map(block => {
        const text = ownText(section.title, block.text)
        return (text || block.image) && <div key={block.id} className="cv-section-block">
          {section.blocks.length > 1 && block.label && <small>{block.label}</small>}
          {text && <p lang={textLang(text)}>{text}</p>}
          {block.provenance && <small lang={textLang(block.provenance)}>{block.provenance}</small>}
          {block.image && <SectionShot block={block} image={block.image} title={section.title} client={client} detail={detail} threads={threads} draft={draft} activeId={activeId} swipe={swipe}
            onShape={onComment && (shape => onShape(block.id, shape, section.id))} onPick={onPick} onDrawing={onDrawing} control={section === zoomed && block === main ? control : undefined}/>}
        </div>
      })}</div>
    </section>
  })
  return swipe ? <Swipeable className="cv-sections" swipe={swipe} boxRef={ref}>{body}</Swipeable> : <div ref={ref} className="cv-sections">{body}</div>
}

function SectionShot({ block, image, title, client, detail, threads, draft, activeId, onShape, onPick, onDrawing, control, swipe }: Omit<Props, 'onShape'> & {
  block: CanvasBlock; image: CanvasImage; title: string; onShape?: (shape: CanvasShape) => void; swipe?: SwipeHandlers
}) {
  const zoom = useRef<ShotControl>(null)
  useImperativeHandle(control, () => ({ zoom: step => zoom.current?.zoom(step) }), [])
  return <div className="cv-section-shot" style={{ aspectRatio: `${image.width || 1} / ${image.height || 1}` }}>
    <CanvasShot key={image.sha256} client={client} canvasId={detail.canvas.id} image={image} alt={`${title} ${block.label ?? '畫面'}`} inline swipe={swipe}
      marks={blockMarks(threads, block.id, detail)} draft={draft?.blockId === block.id ? draft : null} activeId={activeId} onShape={onShape} onPick={onPick} onDrawing={onDrawing} ref={zoom}/>
    {!swipe && <button type="button" className="cv-x cv-section-zoom" aria-label={`放大「${title}」的畫面`} title="放大" onClick={() => zoom.current?.zoom(1)}><ZoomIn size={16} aria-hidden="true"/></button>}
  </div>
}

const isSourcePage = (page: CanvasPage) => page.blocks.length > 0 && page.blocks.some(block => block.nature === 'source')
function CanvasSourceSlide({ page, swipe, ...props }: Props & { page: CanvasPage; swipe?: SwipeHandlers }) {
  const body = <article className="cv-source-slide"><h2 lang={textLang(page.title)}>{page.title}</h2>{page.reason && <p>{page.reason}</p>}
    {page.blocks.map(block => <section key={block.id}>{block.label && <h3>{block.label}</h3>}{block.text && <p lang={textLang(block.text)}>{block.text}</p>}
      {block.image && <SectionShot {...props} block={block} image={block.image} title={page.title} swipe={swipe} onShape={shape => props.onShape(block.id, shape, null)}/>}
    </section>)}
  </article>
  return swipe ? <Swipeable className="cv-source" swipe={swipe}>{body}</Swipeable> : <div className="cv-source">{body}</div>
}

const GAP = 24
/**
 * Pages on the phone: one picture filling the width, the next ones beside it.
 * The strip follows the finger and settles where the release was heading; a new
 * touch catches it mid-flight.
 */
export function CanvasPhoneStage({ pages, index, blockId, onBlock, onGo, client, detail, threads, draft, activeId, onShape, onPick, onDrawing, sectionId, show, onComment }: Props & ListProps & {
  pages: CanvasPage[]
  index: number
  /** The shown block of a page with two (修改前／修改後). */
  blockId: string | null
  onBlock: (id: string) => void
  onGo: (delta: number) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null), trackRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const live = useRef({ index, width, count: pages.length, onGo })
  live.current = { index, width, count: pages.length, onGo }
  const apply = useRef(() => {})
  const [springs] = useState(() => new Springs({ track: { eps: 0.3 } }, () => apply.current()))
  apply.current = () => { if (trackRef.current) trackRef.current.style.transform = `translate3d(${springs.get('track')}px, 0, 0)` }
  useEffect(() => () => springs.dispose(), [springs])
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box) return
    const measure = () => setWidth(box.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  const step = width + GAP
  const placed = useRef(0)
  useLayoutEffect(() => {
    const target = -index * step
    // A resized screen jumps; a page change from the dots or keys slides, continuing any swipe in flight.
    if (placed.current !== step) { placed.current = step; springs.set('track', target); apply.current() }
    else if (Math.abs(springs.target('track') - target) > 0.5) springs.to('track', target)
    else apply.current()
  })
  const base = () => -live.current.index * (live.current.width + GAP)
  const from = useRef(0)
  const swipe: SwipeHandlers = {
    start: () => { springs.stop('track'); from.current = springs.get('track') },
    move: dx => {
      const { index: at, count, width: w } = live.current
      let offset = from.current - base() + dx
      if ((offset > 0 && at === 0) || (offset < 0 && at === count - 1)) offset = Math.sign(offset) * rubberband(Math.abs(offset), w)
      springs.set('track', base() + offset); apply.current()
    },
    end: (_dx, velocity) => {
      const { index: at, count, width: w, onGo: go } = live.current
      const projected = springs.get('track') - base() + project(velocity, 0.99)
      const delta = projected < -w * 0.3 && at < count - 1 ? 1 : projected > w * 0.3 && at > 0 ? -1 : 0
      springs.to('track', -(at + delta) * (w + GAP), undefined, velocity)
      if (delta) go(delta)
    }
  }
  return <div ref={boxRef} className="cv-pages"><div ref={trackRef} className="cv-track">
    {pages.map((page, at) => {
      if (Math.abs(at - index) > 1) return null
      const current = at === index, frame = { 'aria-label': page.title, 'aria-hidden': !current || undefined, inert: !current, style: { left: at * step, width } }
      if (isSourcePage(page)) return <section key={page.id} className="cv-page" {...frame}>
        <CanvasSourceSlide page={page} client={client} detail={detail} threads={current ? threads : []} draft={current ? draft : null} activeId={activeId} onShape={onShape} onPick={onPick} onDrawing={onDrawing} swipe={swipe}/>
      </section>
      if (isList(page)) return <section key={page.id} className="cv-page" {...frame}>
        <CanvasSections page={page} client={client} detail={detail} threads={current ? threads : []} draft={current ? draft : null} activeId={activeId} onShape={onShape} onPick={onPick} onDrawing={onDrawing}
          sectionId={current ? sectionId : null} show={current ? show : null} onComment={current ? onComment : undefined} swipe={swipe}/>
      </section>
      const one = onlySection(page), thing = one ?? page, main = mainBlock(thing)
      const block = (current && thing.blocks.find(entry => entry.id === blockId)) || main
      const said = [block === main && one ? ownText(page.title, one.title) : '', ownText(thing.title, block?.text), block === main ? thing.reason : ''].filter(Boolean).join('\n')
      const text = said || (pageLines(page).length || pageImage(thing) ? '' : page.title)
      return <section key={page.id} className="cv-page" {...frame}>
        {thing.blocks.length > 1 && <div className="cv-seg" role="group" aria-label="修改前後">{thing.blocks.map(entry =>
          <button key={entry.id} type="button" aria-pressed={entry === block} onClick={() => onBlock(entry.id)}>{entry.label ?? page.title}</button>)}</div>}
        {block?.image ? <CanvasShot key={block.image.sha256} client={client} canvasId={detail.canvas.id} image={block.image} alt={`${page.title} ${block.label ?? '畫面'}`} swipe={swipe}
          marks={current ? blockMarks(threads, block.id, detail) : []} draft={current && draft?.blockId === block.id ? draft : null} activeId={activeId}
          onShape={current ? shape => onShape(block.id, shape, one?.id ?? null) : undefined} onPick={onPick} onDrawing={onDrawing}/>
          : <Swipeable className="cv-text-page" swipe={swipe}><p lang={textLang(text)}>{text}</p></Swipeable>}
        {block?.image && text && <p className="cv-page-text" lang={textLang(text)}>{text}</p>}
      </section>
    })}
  </div></div>
}

/** Words swipe pages too; along them the finger scrolls. A picture among them has its own hold on the finger. */
function Swipeable({ className, swipe, boxRef, children }: { className: string; swipe: SwipeHandlers; boxRef?: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const start = useRef<{ x: number; y: number; t: number; swiping: boolean } | null>(null)
  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    start.current = (event.target as Element).closest('.cv-shot') ? null : { x: event.clientX, y: event.clientY, t: performance.now(), swiping: false }
  }
  return <div ref={boxRef} className={className} onPointerDown={down}
    onPointerMove={event => {
      const at = start.current
      if (!at) return
      const dx = event.clientX - at.x
      if (!at.swiping) {
        if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(event.clientY - at.y)) return
        at.swiping = true
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* gone */ }
        swipe.start()
      }
      swipe.move(dx)
    }}
    onPointerUp={event => { const at = start.current; start.current = null; if (at?.swiping) swipe.end(event.clientX - at.x, (event.clientX - at.x) / Math.max(1, performance.now() - at.t) * 1000) }}
    onPointerCancel={() => { const at = start.current; start.current = null; if (at?.swiping) swipe.end(0, 0) }}>
    {children}
  </div>
}

/** A sheet from the bottom of the phone: its handle drags it away, following the finger. */
export function PhoneSheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  const apply = useRef(() => {})
  const [springs] = useState(() => new Springs({ y: { eps: 0.3 } }, () => apply.current()))
  apply.current = () => { if (ref.current) ref.current.style.transform = `translate3d(0, ${springs.get('y')}px, 0)` }
  const live = useRef(onClose)
  live.current = onClose
  useFocusInside(ref)
  useLayoutEffect(() => { springs.set('y', ref.current?.offsetHeight ?? 0); apply.current(); springs.to('y', 0, { response: 0.3, damping: 1 }); return () => springs.dispose() }, [springs])
  const closing = useRef(false)
  const dismiss = (velocity = 0) => {
    if (closing.current) return
    closing.current = true
    springs.to('y', ref.current?.offsetHeight ?? 0, { response: 0.3, damping: 1 }, velocity)
    let done = false
    const finish = () => { if (!done && closing.current) { done = true; live.current() } }
    springs.whenRest(finish)
    timer.current = setTimeout(finish, 320)
  }
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const dragged = useRef(false)
  const drag = useRef<{ y: number; y0: number; samples: Array<{ t: number; x: number; y: number }> } | null>(null)
  return <>
    <button type="button" className="cv-sheet-scrim" aria-hidden="true" tabIndex={-1} onClick={() => dismiss()}/>
    <section ref={ref} className="cv-psheet" role="dialog" aria-modal="true" aria-label={label}>
      <button type="button" className="cv-grab" aria-label="收合"
        onClick={() => { if (!dragged.current) dismiss() }}
        onPointerDown={event => { closing.current = false; dragged.current = false; springs.stop('y'); drag.current = { y: event.clientY, y0: springs.get('y'), samples: [] }; try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* gone */ } }}
        onPointerMove={event => {
          const at = drag.current
          if (!at) return
          at.samples.push({ t: performance.now(), x: 0, y: event.clientY })
          if (Math.abs(event.clientY - at.y) >= 6) dragged.current = true
          const y = at.y0 + event.clientY - at.y
          springs.set('y', y < 0 ? -rubberband(-y, ref.current?.offsetHeight ?? 400) : y); apply.current()
        }}
        onPointerUp={event => {
          const at = drag.current
          drag.current = null
          if (!at || !dragged.current) return
          const recent = at.samples.filter(sample => performance.now() - sample.t <= 100), a = recent[0], b = recent.at(-1)
          const velocity = a && b && b.t > a.t ? (b.y - a.y) / (b.t - a.t) * 1000 : 0
          if (springs.get('y') + project(velocity, 0.99) > (ref.current?.offsetHeight ?? 400) * 0.4) dismiss(velocity)
          else springs.to('y', 0, undefined, velocity)
        }}
        onPointerCancel={() => { drag.current = null; springs.to('y', 0) }}><i/></button>
      {children}
    </section>
  </>
}
