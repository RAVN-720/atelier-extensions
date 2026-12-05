import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Maximize2, X } from 'lucide-react'
import type { CanvasDetail, CanvasSummary } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../renderer/components/LoadingSkeleton'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import { CanvasBoard } from '../canvas/CanvasBoard'
import { bridge } from '../../../../bridge'
import { MobileMarkdown } from '../MobileConversation'
import { OutputValue } from '../OutputValue'
import { BODY_PAGE, kindLabel, pageFacts, pageIcon, pageView, TaskPageHost } from './page-kinds'
import { pageSandbox, pageSrcdoc } from './page-frame'
import { BlocksFull, BlocksPage, LAYOUT_LABEL } from './blocks/BlocksPage'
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
  const detail = useCanvasState(store, useCallback((state: CanvasState) => state.details[page.id], [page.id]))
  const error = useCanvasState(store, useCallback((state: CanvasState) => state.detailErrors[page.id] ?? '', [page.id]))
  const view = pageView(page)
  useEffect(() => { store.open(page.id) }, [store, page.id])
  const rev = detail?.canvas.rev
  // On screen it counts as looked at: seen, and no longer named by a refused decision.
  useEffect(() => { if (shown && rev !== undefined && view !== 'canvas') { store.markSeen(page.id, BODY_PAGE, rev); store.markShown(page.id, rev, null) } }, [store, page.id, shown, rev, view])
  // The bar comes from the list; what is below it waits for the page's own read.
  const waiting = !detail && (error ? <p className="mobile-error" role="alert">{error}</p> : <LoadingSkeleton label={page.title}/>)
  return <section className="task-page" data-kind={view} aria-label={page.title}>
    {head}
    {view === 'canvas' ? <CanvasPageView>{waiting || <CanvasBoard store={store} canvas={page} detail={detail!} shown={shown}/>}</CanvasPageView> : view === 'doc' ? <article className="task-page-doc"><p className="task-page-meta">{pageFacts(page)}</p>{waiting || <MobileMarkdown tone="rich">{detail!.doc.markdown ?? ''}</MobileMarkdown>}</article>
      : view === 'html' ? <HtmlPage page={page} html={detail?.doc.html ?? null} waiting={waiting}/>
        : view === 'blocks' ? <BlocksView store={store} page={page} detail={detail} waiting={waiting} onFile={onFile}/>
        : <><PageBar page={page}/>{waiting || <div className="task-page-data"><OutputValue value={detail!.doc.data} onFile={onFile}/></div>}{file}</>}
  </section>
}

function PageBar({ page, detail, onFull, kind }: { page: CanvasSummary; detail?: CanvasDetail; onFull?: (from: HTMLElement) => void; kind?: string }) {
  const Icon = pageIcon(page)
  return <div className="task-page-bar">
    <span className="task-page-kind"><Icon size={14} aria-hidden="true"/>{kind ?? kindLabel(page)}</span>
    <small>{pageFacts(page, detail)}</small>
    {onFull && <button type="button" className="btn task-page-full-button" onClick={event => onFull(event.currentTarget)}><Maximize2 size={14} aria-hidden="true"/>全螢幕</button>}
  </div>
}

/** A canvas fills its tab: the host gives the view the panel's height while this is on screen. */
function CanvasPageView({ children }: { children: ReactNode }) {
  useEffect(() => { bridge.emit('layout', { fill: true }); return () => bridge.emit('layout', { fill: false }) }, [])
  return <div className="task-page-board">{children}</div>
}

/** The agent's document, sandboxed: scripts only where the host allows them, never the app's origin. */
export function PageFrame({ title, html }: { title: string; html: string }) {
  const { allowScripts } = useContext(TaskPageHost)
  const srcDoc = useMemo(() => pageSrcdoc(html), [html])
  return <iframe className="task-page-frame" title={title} sandbox={pageSandbox(allowScripts)} srcDoc={srcDoc} referrerPolicy="no-referrer"/>
}

// In the package's frame an HTML page's 全螢幕 needs the frame itself expanded; the mount reads this.
let fullOpen = false
const fullListeners = new Set<() => void>()
export const pageFull = {
  get: () => fullOpen,
  subscribe: (listener: () => void) => { fullListeners.add(listener); return () => { fullListeners.delete(listener) } }
}
const setPageFull = (open: boolean) => { if (fullOpen === open) return; fullOpen = open; for (const listener of fullListeners) listener() }

/** 全螢幕 for a page whose content takes the panel: the layer it covers, and Esc to close it. */
function usePageFull() {
  const [full, setFull] = useState<HTMLElement | null>(null)
  useEffect(() => { setPageFull(!!full); return () => setPageFull(false) }, [full])
  const [layer, setLayer] = useState<Element | null>(null)
  const open = useCallback((from: HTMLElement) => { setLayer(from.closest('.mobile-shell') ?? document.body); setFull(from) }, [])
  const close = useCallback(() => { setFull(from => { if (from?.isConnected) from.focus({ preventScroll: true }); return null }) }, [])
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [full, close])
  return { isOpen: !!full && !!layer, layer, open, close }
}
function FullLayer({ title, layer, onClose, children }: { title: string; layer: Element; onClose: () => void; children: ReactNode }) {
  return createPortal(<div className="task-page-full" role="dialog" aria-modal="true" aria-label={title}>
    <header className="task-page-full-head">
      <h2>{title}</h2>
      <button type="button" className="btn icon-btn" aria-label="關閉全螢幕" title="關閉全螢幕（Esc）" autoFocus onClick={onClose}><X size={18}/></button>
    </header>
    {children}
  </div>, layer)
}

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
    <PageBar page={page} kind={layout && LAYOUT_LABEL[layout] ? `${kindLabel(page)} · ${LAYOUT_LABEL[layout]}` : undefined} onFull={slides ? full.open : undefined}/>
    {waiting || <BlocksPage store={store} detail={detail!} onFile={onFile} slide={slide} onSlide={setSlide}/>}
    {full.isOpen && detail && <FullLayer title={page.title} layer={full.layer!} onClose={full.close}><BlocksFull store={store} detail={detail} onFile={onFile} slide={slide} onSlide={setSlide}/></FullLayer>}
  </>
}
