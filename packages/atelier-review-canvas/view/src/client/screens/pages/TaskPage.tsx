import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Maximize2, Minus, X } from 'lucide-react'
import type { CanvasDetail, CanvasPage, CanvasSummary } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../renderer/components/LoadingSkeleton'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'
import { openItems, pageThreads, updatedPages } from '../../canvas/canvas-model'
import { useCanvasState } from '../../canvas/useCanvases'
import { CountBadge, PageFace, RESULT_LABEL } from '../canvas/canvas-ui'
import { MobileMarkdown } from '../MobileConversation'
import { OutputValue } from '../OutputValue'
import { BODY_PAGE, kindLabel, pageFacts, pageIcon, pageView, TaskPageHost } from './page-kinds'
import { pageSandbox, pageSrcdoc } from './page-frame'
import './pages.css'

/**
 * One task page (docs/task-pages.md): a canvas as a grid of its pages, a doc as Markdown,
 * an HTML document in a sandboxed frame, an extension's data in the generic output view.
 * `shown` = on screen; a doc, html or ext page is marked seen then.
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
    {view === 'canvas' ? <>
      <PageBar page={page} detail={detail} onFull={page.pageCount > 0 ? from => store.openView({ canvasId: page.id, pageId: null, mode: 'auto', from }) : undefined}/>
      {waiting || <CanvasGrid store={store} page={page} detail={detail!}/>}
    </> : view === 'doc' ? <article className="task-page-doc"><p className="task-page-meta">{pageFacts(page)}</p>{waiting || <MobileMarkdown tone="rich">{detail!.doc.markdown ?? ''}</MobileMarkdown>}</article>
      : view === 'html' ? <HtmlPage page={page} html={detail?.doc.html ?? null} waiting={waiting}/>
        : <><PageBar page={page}/>{waiting || <div className="task-page-data"><OutputValue value={detail!.doc.data} onFile={onFile}/></div>}{file}</>}
  </section>
}

function PageBar({ page, detail, onFull }: { page: CanvasSummary; detail?: CanvasDetail; onFull?: (from: HTMLElement) => void }) {
  const Icon = pageIcon(page)
  return <div className="task-page-bar">
    <span className="task-page-kind"><Icon size={14} aria-hidden="true"/>{kindLabel(page)}</span>
    <small>{pageFacts(page, detail)}</small>
    {onFull && <button type="button" className="btn task-page-full-button" onClick={event => onFull(event.currentTarget)}><Maximize2 size={14} aria-hidden="true"/>全螢幕</button>}
  </div>
}

function ResultBadge({ result }: { result: NonNullable<CanvasPage['result']> }) {
  const Icon = result === 'pass' ? Check : result === 'fail' ? X : Minus
  return <span className="status-icon-badge" role="img" aria-label={RESULT_LABEL[result]} data-tone={result === 'pass' ? 'success' : result === 'fail' ? 'danger' : 'warning'}>
    <Icon size={12} strokeWidth={3.2} aria-hidden="true"/>
  </span>
}

/** A canvas: its pages as pictures; a cell opens the viewer there. Its bar's 全螢幕 opens it as a card did:
 * on the first page, or on the last round's items while they wait. */
function CanvasGrid({ store, page, detail }: { store: CanvasStore; page: CanvasSummary; detail: CanvasDetail }) {
  const pages = detail.doc.pages, updated = new Set(updatedPages(detail))
  const open = (pageId: string, from: HTMLElement) => store.openView({ canvasId: page.id, pageId, mode: 'pages', from })
  return <>
    <div className="task-page-grid">
      {pages.map(item => {
        const open_ = openItems(pageThreads(detail.doc, detail.threads, item.id))
        return <button type="button" key={item.id} className="task-page-cell" data-page={item.id} onClick={event => open(item.id, event.currentTarget)}>
          <PageFace client={store.client} canvasId={page.id} page={item}/>
          <span className="task-page-cell-foot">
            {item.result && <ResultBadge result={item.result}/>}
            <span className="task-page-cell-title">{item.title}</span>
            {updated.has(item.id) && <span className="task-tab-dot" data-tone="update" role="img" aria-label="有更新"/>}
            <CountBadge count={open_} label={`意見 ${open_} 則`}/>
          </span>
        </button>
      })}
    </div>
  </>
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

function HtmlPage({ page, html, waiting }: { page: CanvasSummary; html: string | null; waiting: ReactNode }) {
  const [full, setFull] = useState<HTMLElement | null>(null)
  useEffect(() => { setPageFull(!!full); return () => setPageFull(false) }, [full])
  const [layer, setLayer] = useState<Element | null>(null)
  const openFull = (from: HTMLElement) => { setLayer(from.closest('.mobile-shell') ?? document.body); setFull(from) }
  const close = useCallback(() => { setFull(from => { if (from?.isConnected) from.focus({ preventScroll: true }); return null }) }, [])
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [full, close])
  return <>
    <PageBar page={page} onFull={html === null ? undefined : openFull}/>
    {waiting || <PageFrame title={page.title} html={html ?? ''}/>}
    {full && layer && html !== null && createPortal(<div className="task-page-full" role="dialog" aria-modal="true" aria-label={page.title}>
      <header className="task-page-full-head">
        <h2>{page.title}</h2>
        <button type="button" className="btn icon-btn" aria-label="關閉全螢幕" title="關閉全螢幕（Esc）" autoFocus onClick={close}><X size={18}/></button>
      </header>
      <PageFrame title={page.title} html={html}/>
    </div>, layer)}
  </>
}
