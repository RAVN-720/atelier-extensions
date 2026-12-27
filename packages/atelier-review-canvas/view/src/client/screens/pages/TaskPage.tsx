import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../../../../../view-ui/Controls'
import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Maximize2 } from 'lucide-react'
import type { CanvasDetail, CanvasSummary } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../../../../../view-ui/LoadingSkeleton'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import { CanvasBoard } from '../canvas/CanvasBoard'
import { bridge } from '../../../../bridge'
import { MobileMarkdown } from '../MobileConversation'
import { OutputValue } from '../OutputValue'
import { BODY_PAGE, kindLabel, pageFacts, pageIcon, pageView, TaskPageHost } from './page-kinds'
import { pageSandbox, pageSrcdoc } from './page-frame'
import { BlocksFull, BlocksPage, LAYOUT_LABEL } from './blocks/BlocksPage'
import { PageBarFeedback } from './blocks/feedback-ui'
import { pageEdits } from './blocks/page-edits'
import { FullLayer, usePageFull } from './page-full'
import './pages.css'

/**
 * One task page (docs/task-pages.md): a canvas as a grid of its pages, a doc as Markdown,
 * an HTML document in a sandboxed frame, a layout of blocks (docs/page-blocks.md),
 * an extension's data in the generic output view. `shown` = on screen; any page but a canvas is marked seen then.
 */
export function TaskPage({ store, page, shown, head, onFile, file }: {
  store: CanvasStore
  page: CanvasSummary
  shown: boolean
  /** What heads the page (the test report's summary on `test-report`). */
  head?: ReactNode
  onFile: (path: string) => void
  /** A file opened from this page (an ext page's output paths). */
  file?: ReactNode
}) {
  const live = useCanvasState(store, useCallback((state: CanvasState) => state.details[page.id], [page.id]))
  const preview = useCanvasState(store, useCallback((state: CanvasState) => state.previews?.[page.id], [page.id]))
  const error = useCanvasState(store, useCallback((state: CanvasState) => state.detailErrors[page.id] ?? '', [page.id]))
  const detail = live ?? (error ? undefined : preview)
  const view = pageView(page)
  const fill = view === 'canvas' || view === 'html'
  useEffect(() => {
    if (!fill) return
    bridge.emit('layout', { fill: true })
    return () => bridge.emit('layout', { fill: false })
  }, [fill])
  useEffect(() => { store.open(page.id) }, [store, page.id])
  const rev = live?.canvas.rev
  // On screen it counts as looked at: seen, and no longer named by a refused decision.
  useEffect(() => { if (shown && rev !== undefined && view !== 'canvas') { store.markSeen(page.id, BODY_PAGE, rev); store.markShown(page.id, rev, null) } }, [store, page.id, shown, rev, view])
  // The bar comes from the list; what is below it waits for the page's own read.
  const waiting = !detail && (error ? <p className="mobile-error" role="alert">{error}</p> : <LoadingSkeleton label={page.title}/>)
  return <section className="task-page" data-kind={view} aria-label={page.title}>
    {head}
    {view === 'canvas' ? <div className="task-page-board">{waiting || <CanvasBoard store={store} canvas={page} detail={detail!} shown={shown}/>}</div> : view === 'doc' ? <article className="task-page-doc"><p className="task-page-meta">{pageFacts(page)}</p>{waiting || <MobileMarkdown tone="rich">{detail!.doc.markdown ?? ''}</MobileMarkdown>}</article>
      : view === 'html' ? <HtmlPage page={page} html={detail?.doc.html ?? null} waiting={waiting}/>
        : view === 'blocks' ? <BlocksView store={store} page={page} detail={detail} waiting={waiting} onFile={onFile}/>
        : <><PageBar page={page}/>{waiting || <div className="task-page-data"><OutputValue value={detail!.doc.data} onFile={onFile}/></div>}{file}</>}
  </section>
}

function PageBar({ page, detail, onFull, kind, actions }: { page: CanvasSummary; detail?: CanvasDetail; onFull?: (from: HTMLElement) => void; kind?: string; actions?: ReactNode }) {
  useUiLocale()
  const Icon = pageIcon(page)
  return <div className="task-page-bar">
    <span className="task-page-kind"><Icon size={14} aria-hidden="true"/>{kind ?? kindLabel(page)}</span>
    <small>{pageFacts(page, detail)}</small>
    {actions}
    {onFull && <Button type="button" className="task-page-full-button" onClick={event => onFull(event.currentTarget)}><Maximize2 size={14} aria-hidden="true"/>{uiText("全螢幕")}</Button>}
  </div>
}

/** The agent's document, sandboxed: scripts only where the host allows them, never the app's origin. */
export function PageFrame({ title, html }: { title: string; html: string }) {
  const { allowScripts } = useContext(TaskPageHost)
  const srcDoc = useMemo(() => pageSrcdoc(html), [html])
  return <iframe className="task-page-frame" title={title} sandbox={pageSandbox(allowScripts)} srcDoc={srcDoc} referrerPolicy="no-referrer"/>
}

// In the package's frame an HTML page's 全螢幕 needs the frame itself expanded; the mount reads this.
function HtmlPage({ page, html, waiting }: { page: CanvasSummary; html: string | null; waiting: ReactNode }) {
  const full = usePageFull()
  return <>
    <PageBar page={page} onFull={html === null ? undefined : full.open}/>
    {waiting || <PageFrame title={page.title} html={html ?? ''}/>}
    {full.isOpen && html !== null && <FullLayer title={page.title} layer={full.layer!} onClose={full.close}><PageFrame title={page.title} html={html}/></FullLayer>}
  </>
}

/** A blocks page: its layout in the bar; slides open large with 全螢幕, on the slide being read. */
function BlocksView({ store, page, detail, waiting, onFile }: { store: CanvasStore; page: CanvasSummary; detail: CanvasDetail | undefined; waiting: ReactNode; onFile: (path: string) => void }) {
  const full = usePageFull(), [slide, setSlide] = useState(0)
  const layout = detail?.doc.blocks?.layout
  const slides = layout === 'slides' && (detail?.doc.blocks as { sections?: unknown[] }).sections?.length
  return <>
    <PageBar page={page} kind={layout && LAYOUT_LABEL[layout] ? `${kindLabel(page)} · ${LAYOUT_LABEL[layout]}` : undefined} onFull={slides ? full.open : undefined}
      actions={detail?.doc.blocks && <PageBarFeedback edits={pageEdits(store, page.id)} detail={detail}/>}/>
    {waiting || <BlocksPage store={store} detail={detail!} onFile={onFile} slide={slide} onSlide={setSlide}/>}
    {full.isOpen && detail && <FullLayer title={page.title} layer={full.layer!} onClose={full.close}><BlocksFull store={store} detail={detail} onFile={onFile} slide={slide} onSlide={setSlide}/></FullLayer>}
  </>
}
