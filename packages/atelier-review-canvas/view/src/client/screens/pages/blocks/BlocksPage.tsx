import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../../view-ui/Controls'
import { List, ListItem } from '../../../../../../../../view-ui/Layout'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { CanvasDetail } from '../../../../shared/contracts/canvas'
import type { Block, BlocksDoc, BlocksSection } from '../../../../shared/page-blocks'
import type { CanvasStore } from '../../../canvas/canvas-store'
import { OutputValue } from '../../OutputValue'
import { bridge } from '../../../../../bridge'
import { BlocksContext, sizeOf, useBlocksEnv, useWidth, type BlocksEnv, type PageSize } from './blocks-env'
import { pageEdits } from './page-edits'
import { CalloutBlock, CodeBlock, FactsBlock, HeadingBlock, LinksBlock, ListBlock, QuestionsBlock, QuoteBlock, TextBlock } from './text-blocks'
import { BarsBlock, DeltaBlock, LineBlock, MetricsBlock, ShareBlock } from './number-blocks'
import { KanbanBlock, OptionsBlock, StepperBlock, TableBlock, TimelineBlock } from './list-blocks'
import { AnnotatedBlock, CompareBlock, GalleryBlock } from './image-blocks'
import { AskBlock, ChecklistBlock } from './answer-blocks'
import { DiagramBlockView } from './DiagramBlock'
import { DrawioBlockView } from './DrawioBlock'
import { BlockPath, Field } from './fields'
import { BlockNote, CommentList, FeedbackLayer, TextHandoverFailure } from './feedback-ui'
import './blocks.css'

export const LAYOUT_LABEL: Record<BlocksDoc['layout'], string> = { get longform() { return uiText('長文') }, get dashboard() { return uiText('儀表') }, get slides() { return uiText('簡報') }, get columns() { return uiText('並排') } }

/** One block by its type; an extension's block (or a type this view does not know) shows its data in the generic output view. */
export function BlockView({ block }: { block: Block }) {
  const { onFile } = useBlocksEnv()
  switch (block.type) {
    case 'heading': return <HeadingBlock block={block}/>
    case 'text': return <TextBlock block={block}/>
    case 'callout': return <CalloutBlock block={block}/>
    case 'facts': return <FactsBlock block={block}/>
    case 'quote': return <QuoteBlock block={block}/>
    case 'list': return <ListBlock block={block}/>
    case 'code': return <CodeBlock block={block}/>
    case 'metrics': return <MetricsBlock block={block}/>
    case 'delta': return <DeltaBlock block={block}/>
    case 'bars': return <BarsBlock block={block}/>
    case 'share': return <ShareBlock block={block}/>
    case 'line': return <LineBlock block={block}/>
    case 'table': return <TableBlock block={block}/>
    case 'gallery': return <GalleryBlock block={block}/>
    case 'compare': return <CompareBlock block={block}/>
    case 'annotated': return <AnnotatedBlock block={block}/>
    case 'links': return <LinksBlock block={block}/>
    case 'stepper': return <StepperBlock block={block}/>
    case 'timeline': return <TimelineBlock block={block}/>
    case 'checklist': return <ChecklistBlock block={block}/>
    case 'kanban': return <KanbanBlock block={block}/>
    case 'options': return <OptionsBlock block={block}/>
    case 'ask': return <AskBlock block={block}/>
    case 'questions': return <QuestionsBlock block={block}/>
    case 'diagram': return <DiagramBlockView block={block}/>
    case 'drawio': return <DrawioBlockView block={block}/>
    default: return <div className="bk-ext"><OutputValue value={'data' in block ? block.data : block} onFile={onFile}/></div>
  }
}

/** A block laid out across three or more columns, which may widen past the reading measure. */
const isWide = (block: Block) => block.type === 'table' || block.type === 'kanban' ? block.columns.length >= 3 : block.type === 'options' ? block.items.length >= 3 : false

/** One block at its path (`s2.b4`, `r1.<columnId>`): its text fields are addressed from it, and its comments as a whole show at its corner. */
function BlockBox({ block, path, dashboard = false }: { block: Block; path: string; dashboard?: boolean }) {
  return <div className="bk-block" data-type={block.type.startsWith('ext:') ? 'ext' : block.type} data-block={block.id} data-path={path} data-wide={isWide(block) || undefined}
    style={dashboard ? { gridColumn: `span ${[3, 4, 6, 8, 12].includes(block.span ?? 12) ? block.span ?? 12 : 12}` } : undefined}>
    <BlockPath.Provider value={path}><BlockView block={block}/></BlockPath.Provider>
    <BlockNote path={path}/>
  </div>
}
function Blocks({ blocks, section, dashboard = false }: { blocks: Block[]; section: number; dashboard?: boolean }) {
  return <>{blocks.map((block, index) => <BlockBox key={block.id ?? index} block={block} path={`s${section}.b${index}`} dashboard={dashboard}/>)}</>
}
/** A section's title, edited in place. */
const SectionTitle = ({ section, index, className }: { section: BlocksSection; index: number; className: string }) =>
  section.title ? <h2 className={className}><Field at={`s${index}.title`} mode="line" value={section.title}/></h2> : null

const sectionId = (canvasId: string, index: number) => `bk-${canvasId}-s${index}`

/** Long form: one column; a table of contents beside it once the page is wide enough. */
function Longform({ sections }: { sections: BlocksSection[] }) {
  useUiLocale()
  const { canvasId, size } = useBlocksEnv()
  const [current, setCurrent] = useState<number | null>(null)
  const toc = sections.map((section, index) => ({ index, title: section.title })).filter(entry => entry.title)
  const withToc = size === 'wide' && toc.length > 1
  // With a table of contents the page scrolls inside its own frame (as a canvas does), so the contents can stay on screen.
  useEffect(() => {
    if (!withToc) return
    bridge.emit('layout', { fill: true })
    return () => bridge.emit('layout', { fill: false })
  }, [withToc])
  // The contents mark the section being read: the last one whose title has reached the top quarter of the frame.
  useEffect(() => {
    if (!withToc) return
    let frame = 0
    const read = () => {
      frame = 0
      const line = window.innerHeight / 4
      let reading: number | null = null
      for (const entry of toc) {
        const element = document.getElementById(sectionId(canvasId, entry.index))
        if (element && element.getBoundingClientRect().top <= line) reading = entry.index
      }
      setCurrent(reading ?? toc[0]?.index ?? null)
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(read) }
    read()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { window.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame) }
  }, [withToc, canvasId, toc.map(entry => entry.index).join(',')])
  return <div className="bk-longform">
    {withToc && <nav className="bk-toc" aria-label={uiText("目錄")}><List ordered>{toc.map(entry => <ListItem key={entry.index}>
      <Pressable type="button" aria-current={current === entry.index ? 'location' : undefined}
        onClick={() => { setCurrent(entry.index); document.getElementById(sectionId(canvasId, entry.index))?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>{entry.title}</Pressable>
    </ListItem>)}</List></nav>}
    <div className="bk-flow">{sections.map((section, index) => <section key={section.id ?? index} id={sectionId(canvasId, index)} className="bk-section" aria-label={section.title}>
      <SectionTitle section={section} index={index} className="bk-section-title"/>
      <Blocks blocks={section.blocks ?? []} section={index}/>
    </section>)}</div>
  </div>
}

/** Dashboard: twelve columns, each block its span; narrow pages stack them. */
function Dashboard({ sections }: { sections: BlocksSection[] }) {
  return <div className="bk-dashboard">{sections.map((section, index) => <section key={section.id ?? index} className="bk-dash-section" aria-label={section.title}>
    <SectionTitle section={section} index={index} className="bk-section-title"/>
    <div className="bk-dash-grid"><Blocks blocks={section.blocks ?? []} section={index} dashboard/></div>
  </section>)}</div>
}

const SLIDE_W = 960, SLIDE_H = 540
/** One section per 16:9 slide, scaled to the room it has; ←/→ while the slide area has focus. */
export function Slides({ sections, index, onIndex, full = false }: { sections: BlocksSection[]; index: number; onIndex: (index: number) => void; full?: boolean }) {
  useUiLocale()
  const area = useRef<HTMLDivElement>(null), width = useWidth(area)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    if (!full || !area.current) return
    const element = area.current, read = () => setHeight(element.getBoundingClientRect().height)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [full])
  const count = sections.length, at = Math.min(index, Math.max(0, count - 1)), section = sections[at]
  const scale = width ? (full && height ? Math.min(width / SLIDE_W, height / SLIDE_H) : Math.min(1, width / SLIDE_W)) : 1
  const go = (next: number) => onIndex(Math.max(0, Math.min(count - 1, next)))
  const key = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); go(at - 1) }
    else if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); go(at + 1) }
  }
  if (!section) return null
  return <div className="bk-slides" data-full={full || undefined}>
    <div className="bk-slide-row">
      <Pressable type="button" className="bk-slide-nav" aria-label={uiText("上一張")} disabled={at === 0} onClick={() => go(at - 1)}><ChevronLeft size={20} aria-hidden="true"/></Pressable>
      <div ref={area} className="bk-slide-area" tabIndex={0} role="region" aria-roledescription={uiText("投影片")} aria-label={`${section.title ?? uiText('投影片')}（${at + 1} / ${count}）`} onKeyDown={key}>
        <div className="bk-slide-box" style={{ width: SLIDE_W * scale, height: SLIDE_H * scale }}>
          <section key={at} className="bk-slide" style={{ width: SLIDE_W, height: SLIDE_H, transform: `scale(${scale})` }}>
            <SectionTitle section={section} index={at} className="bk-slide-title"/>
            <div className="bk-slide-body"><Blocks blocks={section.blocks ?? []} section={at}/></div>
          </section>
        </div>
      </div>
      <Pressable type="button" className="bk-slide-nav" aria-label={uiText("下一張")} disabled={at >= count - 1} onClick={() => go(at + 1)}><ChevronRight size={20} aria-hidden="true"/></Pressable>
    </div>
    <nav className="bk-slide-thumbs" aria-label={uiText("投影片")}>
      <span className="bk-slide-count">{at + 1} / {count}</span>
      {sections.map((entry, number) => <Pressable key={entry.id ?? number} type="button" aria-label={msg`第 ${number + 1} 張${entry.title ? `：${entry.title}` : ''}`} aria-current={number === at || undefined} onClick={() => go(number)}>
        <span>{entry.title ?? number + 1}</span>
      </Pressable>)}
    </nav>
  </div>
}

/** Columns side by side: a title row, then each row's label and one cell per column, aligned; narrow pages show a card per column. */
function Columns({ doc }: { doc: Extract<BlocksDoc, { layout: 'columns' }> }) {
  const { size } = useBlocksEnv()
  const columns = doc.columns.slice(0, 4), rows = doc.rows.slice(0, 40)
  const title = (index: number) => <Field at={`c${index}.title`} mode="line" value={columns[index].title}/>
  const label = (index: number) => <Field at={`r${index}.label`} mode="line" value={rows[index].label}/>
  // A row's label shows in every card it has a cell in; it is edited in the first.
  const first = (row: (typeof rows)[number]) => columns.find(column => row.cells?.[column.id])?.id
  if (size === 'narrow') return <div className="bk-columns-stack">{columns.map((column, at) => <section key={column.id} className="bk-column-card" aria-label={column.title}>
    <h2>{title(at)}</h2>
    {rows.map((row, index) => row.cells?.[column.id] && <div key={index} className="bk-column-row"><span className="bk-row-label">{first(row) === column.id ? label(index) : row.label}</span><BlockBox block={row.cells[column.id]} path={`r${index}.${column.id}`}/></div>)}
  </section>)}</div>
  return <div className="bk-columns" role="table" aria-colcount={columns.length + 1} style={{ ['--bk-cols' as string]: columns.length }}>
    <div className="bk-columns-row" role="row">
      <span role="columnheader"/>
      {columns.map((column, at) => <h2 key={column.id} role="columnheader">{title(at)}</h2>)}
    </div>
    {rows.map((row, index) => <div key={index} className="bk-columns-row" role="row">
      <span className="bk-row-label" role="rowheader">{label(index)}</span>
      {columns.map(column => <div key={column.id} role="cell" className="bk-columns-cell">{row.cells?.[column.id] && <BlockBox block={row.cells[column.id]} path={`r${index}.${column.id}`}/>}</div>)}
    </div>)}
  </div>
}

/** A `blocks` page (docs/page-blocks.md): its layout, its blocks, and the person's edits on top. */
export function BlocksPage({ store, detail, onFile, slide, onSlide }: { store: CanvasStore; detail: CanvasDetail; onFile: (path: string) => void; slide: number; onSlide: (index: number) => void }) {
  const page = useRef<HTMLDivElement>(null), width = useWidth(page), size: PageSize = sizeOf(width)
  const canvasId = detail.canvas.id, rev = detail.canvas.rev
  const edits = pageEdits(store, canvasId)
  // Every confirmed read drops the edits it now shows, and moves pending diagram edits onto it.
  useEffect(() => { edits.settle() }, [edits, detail])
  const env: BlocksEnv = useMemo(() => ({ store, canvasId, edits, rev, size, onFile, detail, surface: 'page' }), [store, canvasId, edits, rev, size, onFile, detail])
  const doc = detail.doc.blocks
  return <BlocksContext.Provider value={env}>
    <div ref={page} className="bk-page rich-markdown" data-layout={doc?.layout} data-size={size}>
      <TextHandoverFailure/>
      <CommentList page={page}/>
      {doc && <FeedbackLayer page={page}/>}
      {!doc ? null
        : doc.layout === 'columns' ? <Columns doc={doc}/>
          : doc.layout === 'dashboard' ? <Dashboard sections={doc.sections ?? []}/>
            : doc.layout === 'slides' ? <Slides sections={doc.sections ?? []} index={slide} onIndex={onSlide}/>
              : <Longform sections={doc.sections ?? []}/>}
    </div>
  </BlocksContext.Provider>
}

/** The slides of a page shown over the panel (全螢幕). */
export function BlocksFull({ store, detail, onFile, slide, onSlide }: { store: CanvasStore; detail: CanvasDetail; onFile: (path: string) => void; slide: number; onSlide: (index: number) => void }) {
  const canvasId = detail.canvas.id, edits = pageEdits(store, canvasId), page = useRef<HTMLDivElement>(null)
  const env: BlocksEnv = useMemo(() => ({ store, canvasId, edits, rev: detail.canvas.rev, size: 'wide', onFile, detail, surface: 'full' }), [store, canvasId, edits, detail, onFile])
  const doc = detail.doc.blocks
  if (!doc || doc.layout !== 'slides') return null
  return <BlocksContext.Provider value={env}><div ref={page} className="bk-page bk-page-full rich-markdown" data-layout="slides" data-size="wide">
    <FeedbackLayer page={page}/>
    <Slides sections={doc.sections ?? []} index={slide} onIndex={onSlide} full/>
  </div></BlocksContext.Provider>
}
