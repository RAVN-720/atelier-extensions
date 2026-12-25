import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { List } from '../../../../../../../view-ui/Layout'
import { useEffect, useState } from 'react'
import type { CanvasSummary } from '../../../shared/contracts/canvas'
import { openItems, pageThreads, sectionThreads, roundItems, isWaiting, updatedPages } from '../../canvas/canvas-model'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'
import { pageOfCase } from '../../canvas/canvas-place'
import type { TestReport } from '../../../shared/stage-review-content'
import { useCanvasState } from '../../canvas/useCanvases'
import { CanvasIcon, CountBadge, ImageFace } from './canvas-ui'
import { CanvasViewer } from './CanvasViewer'
import { hasCanvas, UnsentRow } from './UnsentWords'

const selectDetails = (state: CanvasState) => state.details

/** 畫布: one card per canvas, with its first pages and what waits in it. */
export function TaskCanvases({ store, canvases }: { store: CanvasStore; canvases: CanvasSummary[] }) {
  useUiLocale()
  const details = useCanvasState(store, selectDetails)
  if (!canvases.length) return null
  return <section className="cv-cards" aria-label={uiText("畫布")}>
    {canvases.map(canvas => {
      const detail = details[canvas.id], open = detail ? openItems(detail.threads) : canvas.counts.open
      const waiting = detail ? roundItems(detail).filter(({ item }) => isWaiting(item)).length : canvas.counts.sent + canvas.counts.done + canvas.counts.not_done
      const unread = (detail?.canvas ?? canvas).counts.unread ?? 0
      const facts = [unread ? msg`${unread} 則新回覆` : '', msg`${canvas.pageCount} 頁`, canvas.rev > 1 ? msg`第 ${canvas.rev} 版` : '', waiting ? msg`上一輪的意見 ${waiting}` : ''].filter(Boolean)
      return <Pressable type="button" key={canvas.id} className="card cv-card" data-canvas-card={canvas.id}
        onClick={event => store.openView({ canvasId: canvas.id, pageId: null, mode: 'auto', from: event.currentTarget })}>
        <span className="cv-card-head"><CanvasIcon size={18}/><b>{canvas.title}</b>{detail && updatedPages(detail).length > 0 && <i className="cv-new">{uiText("有更新")}</i>}<CountBadge count={open} label={detail?.threads.some(thread => thread.items.some(item => item.pendingReply)) ? msg`意見 ${open} 則` : undefined}/></span>
        {canvas.thumbs.length > 0 && <span className="cv-strip">{canvas.thumbs.slice(0, 4).map((image, index) => <ImageFace key={`${index}:${image.sha256}`} client={store.client} canvasId={canvas.id} image={image}/>)}</span>}
        <small>{facts.join(' · ')}</small>
      </Pressable>
    })}
  </section>
}

const selectShownBy = (state: CanvasState) => state.shownBy
/** The viewer of a chat, owner, matter or the personal canvases; of two details of one host only the one on top has it. A task's canvases are its tabs. */
export function TaskCanvasHost({ store, active }: { store: CanvasStore; active: boolean }) {
  const [id, setId] = useState(0)
  useEffect(() => {
    if (!active) return
    const shown = store.show()
    setId(shown.id)
    return () => { setId(0); shown.hide() }
  }, [store, active])
  const shownBy = useCanvasState(store, selectShownBy)
  return !id || shownBy !== id ? null : <CanvasViewer store={store}/>
}

/** Where a test report's case is on the canvases of a decision, and how many things to change its page has. */
export function canvasCases(store: CanvasStore, visitId: string, report: TestReport) {
  const find = (caseId: string) => {
    for (const canvas of store.carried(visitId)) {
      const detail = store.get().details[canvas.id], found = detail && pageOfCase(detail, report, caseId)
      if (found) return { detail, ...found }
    }
    return null
  }
  return {
    has: (caseId: string) => !!find(caseId),
    /** Every canvas the decision carries has been read, so `has` is final. */
    ready: () => store.carried(visitId).every(canvas => !!store.get().details[canvas.id]),
    count: (caseId: string) => { const found = find(caseId); if (!found) return 0
      const threads = pageThreads(found.detail.doc, found.detail.threads, found.page.id)
      return openItems(found.section ? sectionThreads(found.detail.doc, threads, found.section.id) : threads) },
    open: (caseId: string, from: HTMLElement | null) => {
      const found = find(caseId)
      if (found) store.openView({ canvasId: found.detail.canvas.id, pageId: found.page.id, sectionId: found.section?.id ?? null, mode: 'pages', from })
      return !!found
    }
  }
}

const selectAll = (state: CanvasState) => state
/** Words whose canvas cannot be opened: comments of the old report viewer without a page here, and what was typed before the canvas left. */
export function LooseWords({ store, addFeedback }: { store: CanvasStore; addFeedback: (text: string) => void }) {
  useUiLocale()
  const state = useCanvasState(store, selectAll)
  const words = store.unsent().filter(word => word.key.startsWith('local:') || (state.host !== 'unknown' && !hasCanvas(state, word) && (state.host === 'off' || !state.list?.canvases.some(canvas => canvas.id === word.canvasId))))
  if (!words.length) return null
  return <section className="card task-decision-section cv-stray" aria-label={uiText("其他意見")}>
    <h3>{uiText("其他意見")}<small>{words.length}</small></h3>
    <List className="cv-items">{words.map(word => <UnsentRow key={word.key} store={store} state={state} word={word} addFeedback={addFeedback}/>)}</List>
  </section>
}
