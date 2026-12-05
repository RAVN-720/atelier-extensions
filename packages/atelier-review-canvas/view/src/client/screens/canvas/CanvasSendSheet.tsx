import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { RefreshCw, RotateCcw, X } from 'lucide-react'
import { LoadingSkeleton } from '../../../renderer/components/LoadingSkeleton'
import { textLang } from '../../../shared/stage-decision'
import { canvasPlace } from '../../../shared/canvas-doc'
import { GONE_PAGE, isList, isPageAnchor, madeItem, pageOf, updatedPages, withdrawn } from '../../canvas/canvas-model'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import { PinBadge } from '../TestReportNotes'
import { UnsentActions, UnsentRow } from './UnsentWords'
import { useClosing, useFullScreen } from './canvas-ui'
import { isComposing, isMentionOpen, trapTab } from '../../media/focus'

const whole = (state: CanvasState) => state
const selectSheet = (state: CanvasState) => state.sheet
/** Before a decision goes: everything it carries, across the canvases it answers. */
export function CanvasSendSheet({ store }: { store: CanvasStore }) {
  const sheet = useCanvasState(store, selectSheet)
  const { mounted, closing } = useClosing(!!sheet)
  const kept = useRef(sheet)
  if (sheet) kept.current = sheet
  return mounted && kept.current ? createPortal(<Sheet store={store} choiceKey={kept.current.key} closing={closing}/>, document.body) : null
}

function Sheet({ store, choiceKey, closing }: { store: CanvasStore; choiceKey: string | null; closing: boolean }) {
  const state = useCanvasState(store, whole)
  const { decision, details, changed } = state
  const root = useRef<HTMLDivElement>(null), close = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  useFullScreen()
  const live = useRef({ closing })
  live.current = { closing }
  useEffect(() => {
    close.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      // The decision card's 1–9 shortcuts never fire behind it, also while it goes away.
      if (/^\d$/.test(event.key)) { event.stopPropagation(); return }
      if (live.current.closing || isComposing(event)) return
      if (isMentionOpen(event.target)) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); store.closeSheet() }
      else if (event.key === 'Tab') { event.stopPropagation(); trapTab(event, root.current) }
      else if (!event.metaKey && !event.ctrlKey && event.key !== 'Enter' && event.key !== ' ') event.stopPropagation()
    }
    // Before the viewer's own keys.
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      // Never behind a viewer that opened from here.
      const from = returnFocus.current
      if (from?.isConnected && (!store.get().view || from.closest('.test-report-viewer'))) from.focus()
    }
  }, [store])
  const carried = decision ? store.carried(decision.visitId) : []
  const unsent = store.unsent()
  // 拿掉 keeps the row with 放回 until the sheet closes; one that was out before it opened stays out.
  const listed = useRef(new Set<string>())
  const rows = carried.flatMap(canvas => (details[canvas.id]?.threads ?? []).flatMap(thread => thread.items.filter(item => {
    if (item.state === 'open') listed.current.add(item.id)
    return item.state === 'open' || (withdrawn(item) && listed.current.has(item.id))
  }).map(item => ({ canvas, thread, item, place: canvasPlace(details[canvas.id].doc, thread.anchor), word: unsent.find(word => word.op && madeItem(word.op) === item.id) }))))
  const replying = carried.flatMap(canvas => (details[canvas.id]?.threads ?? []).filter(thread => thread.agent?.status === 'queued' || thread.agent?.status === 'running'))
  const loose = unsent.filter(word => !rows.some(row => row.word === word))
  const count = rows.filter(row => row.item.state === 'open').length
  const pendingCount = rows.filter(row => row.item.state === 'open' && row.item.pendingReply).length
  const unread = carried.filter(canvas => !details[canvas.id])
  const choice = decision?.choices.find(entry => entry.key === choiceKey) ?? null
  const choices = decision ? choice ? [choice] : decision.choices : []
  // Refused: these must be looked at first. Otherwise: pages that changed since they were looked at.
  const named = (canvasId: string, pages: Array<{ id: string; title: string }>) => pages.map(page => ({ ...page, index: details[canvasId]?.doc.pages.findIndex(entry => entry.id === page.id) ?? -1 }))
  const updates = changed.length ? changed.map(entry => ({ canvasId: entry.canvasId, title: entry.title, first: !store.lookedAt(entry.canvasId), pages: named(entry.canvasId, entry.pages) }))
    : carried.flatMap(canvas => {
      const detail = details[canvas.id], pages = detail ? updatedPages(detail).flatMap(id => pageOf(detail.doc, id) ?? []) : []
      return pages.length ? [{ canvasId: canvas.id, title: canvas.title, first: false, pages: named(canvas.id, pages) }] : []
    })
  // A doc, html or ext page has no pages for the viewer: its tab in the task shows it.
  const look = (canvasId: string, pageId: string | null, sectionId: string | null = null) => (state.list?.canvases.find(canvas => canvas.id === canvasId)?.kind ?? 'canvas') === 'canvas'
    ? store.openView({ canvasId, pageId, sectionId, mode: 'pages', from: null }) : store.openPage(canvasId)
  const send = (key: string) => decision!.send(key, new Set([...rows.filter(row => row.item.state === 'open').map(row => row.item.id), ...loose.map(word => word.key)]))
  const unreadable = decision && store.unreadable(decision.visitId)
  const blocked = unread.length > 0 || changed.length > 0 || !!unreadable?.reason
  return <div ref={root} className="test-report-viewer cv cv-overlay" data-overlay-interactive-rect="true" data-closing={closing || undefined} role="dialog" aria-modal="true" aria-label={choice?.label ?? '決定'}>
    <button type="button" className="cv-scrim" aria-hidden="true" tabIndex={-1} onClick={store.closeSheet}/>
    <section className="cv-sheet">
      <header><h2>{choice?.label ?? '決定'}</h2><button ref={close} type="button" className="test-report-viewer-btn" aria-label="關閉（Esc）" title="關閉（Esc）" onClick={store.closeSheet}><X size={18}/></button></header>
      <div className="cv-sheet-body">
        {replying.length > 0 && <p className="cv-warn" role="status">還有 {replying.length} 則 agent 回覆未完成。送出決定會取消這些回覆，並帶走下方列出的留言原文。</p>}
        {updates.map(update => <div key={update.canvasId} className="cv-warn" role="status">
          <RefreshCw size={15} aria-hidden="true"/>
          <span>{update.first ? `「${update.title}」有 ${update.pages.length} 頁要看` : `你看過之後「${update.title}」${pageNames(update.pages)}更新了`}</span>
          <button type="button" className="cv-act" onClick={() => look(update.canvasId, update.pages.find(page => page.index >= 0)?.id ?? null)}>{update.first ? '看畫布' : '看更新'}</button>
        </div>)}
        {loose.length > 0 && <><h3>先處理 {loose.length} 則</h3><ul className="cv-items">{loose.map(word => <UnsentRow key={word.key} store={store} state={state} word={word} addFeedback={decision?.addFeedback}/>)}</ul></>}
        {unreadable?.reason ? <>
          <p className="cv-failed" role="alert">讀不到畫布：{unreadable.reason}<button type="button" className="cv-act" onClick={() => void store.refresh()}>重試</button></p>
          {choice && <p className="cv-without"><button type="button" className="cv-act" disabled={decision!.busy || decision!.locked || choice.refused} onClick={() => decision!.sendWithout(choice.key)}>不帶畫布意見送出</button>意見會留在畫布上</p>}
        </> : unreadable && (unread.length > 0 || !state.list) && <LoadingSkeleton label="畫布要帶的意見"/>}
        {rows.length > 0 && <h3>{pendingCount ? `意見 ${count} 則（${pendingCount} 則等待回覆）` : `要改 ${count} 項`}</h3>}
        {rows.length > 0 && <ul className="cv-items">
          {rows.map(({ canvas, thread, item, place, word }) => <li key={item.id} data-dropped={item.state === 'dropped' || undefined}>
            <PinBadge number={thread.number} screen={isPageAnchor(thread.anchor)}/>
            <span className="cv-item">
              <button type="button" className="cv-item-text" onClick={() => look(canvas.id, place?.page.id ?? GONE_PAGE, place?.section?.id)}>
                <b lang={textLang(item.text)}>{item.text}</b>{item.pendingReply && <small>留言原文 · 回覆尚未完成</small>}<small>{[carried.length > 1 ? canvas.title : '', place?.page.title ?? '這一頁已經拿掉', place?.section && isList(place.page) ? place.section.title : ''].filter(Boolean).join(' · ')}</small></button>
              {word?.op?.state === 'failed' && <><small className="cv-word-error" role="alert">{word.error}</small><UnsentActions store={store} state={state} word={word}/></>}
            </span>
            {item.state === 'dropped' ? <button type="button" className="cv-x" aria-label={`放回意見 ${thread.number}`} title="放回" onClick={() => store.write(canvas.id, { kind: 'restore', threadId: thread.id, itemId: item.id })}><RotateCcw size={15} aria-hidden="true"/></button>
              : word?.op?.state !== 'failed' && <button type="button" className="cv-x" aria-label={`拿掉意見 ${thread.number}`} title="拿掉" onClick={() => store.write(canvas.id, { kind: 'drop', threadId: thread.id, itemId: item.id })}><X size={15} aria-hidden="true"/></button>}
          </li>)}
        </ul>}
        {decision?.feedback.trim() && <><h3>補充回饋</h3><p className="cv-p" lang={textLang(decision.feedback)}>{decision.feedback.trim()}</p></>}
      </div>
      {(decision?.error || state.notice) && <p className="cv-failed" role="alert">{decision?.error || state.notice}</p>}
      <footer data-many={choices.length > 1 || undefined}>
        {choice && <button type="button" className="cv-act" onClick={store.closeSheet}>再看看</button>}
        {choices.map(entry => <button type="button" key={entry.key} className={entry.primary || choice ? 'test-report-send-btn' : 'cv-act'} disabled={decision!.busy || decision!.locked || entry.refused || blocked}
          onClick={() => send(entry.key)}>{entry.label}</button>)}
      </footer>
    </section>
  </div>
}

function pageNames(pages: Array<{ title: string; index: number }>): string {
  if (pages.length > 3) return ` ${pages.length} 頁`
  return pages.map(page => page.index >= 0 ? `第 ${page.index + 1} 頁` : page.title).join('、')
}
