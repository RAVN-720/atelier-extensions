import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { PageHeader } from '../../../../../../../view-ui/Layout'
import { Drawer, Menu } from '../../../../../../../view-ui/Overlay'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronLeft, ChevronRight, ChevronsUpDown, MessageCircle, Minus, X } from 'lucide-react'
import type { CanvasDetail, CanvasShape, CanvasSummary } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../../../../../view-ui/LoadingSkeleton'
import { formatDecisionTime, textLang } from '../../../shared/stage-decision'
import { pageWith } from '../../../shared/canvas-doc'
import { preloadCanvasImage } from '../../canvas/canvas-images'
import { answerable, hasDraftBody, GONE_PAGE, isCurrent, type DraftTarget, isList, isPageAnchor, pageAnchor, isWaiting, openItems, pageImage, pageLines, pageThreads, slotPage, reopenSlot, roundItems, roundOf, roundWaits, updatedPages } from '../../canvas/canvas-model'
import type { CanvasState, CanvasStore, CanvasView } from '../../canvas/canvas-store'
import { useCanvas } from '../../canvas/useCanvas'
import { useCanvasState } from '../../canvas/useCanvases'
import { useSustained } from '../../../../../../../view-ui/useSustained'
import { reducedMotion } from '../viewer-springs'
import { CanvasPageRail } from './CanvasPageRail'
import { CanvasRoundItem, CanvasRoundList, roundStats } from './CanvasRound'
import { CanvasPhoneStage, CanvasStage, PhoneSheet } from './CanvasStage'
import { CanvasComposer, CanvasThreads, replyStart } from './CanvasThreads'
import { CanvasTray, canvasTrayContents, useCanvasTray } from './CanvasTray'
import { CanvasDecisions } from './CanvasAgent'
import { CanvasIcon, CountBadge, RESULT_LABEL, useClosing, useFocusInside, usePhone } from './canvas-ui'
import { arrowTurnsPage, isMentionOpen, isComposing, isTyping, trapTab } from '../../media/focus'

import { MediaSurface, isTopMediaSurface } from '../../media/MediaSurface'

const selectView = (state: CanvasState) => state.view
const selectVoice = (state: CanvasState) => state.voice
/** The full-screen review of a task's canvases; nothing until one is opened. */
export function CanvasViewer({ store }: { store: CanvasStore }) {
  const view = useCanvasState(store, selectView)
  const voice = useCanvasState(store, selectVoice)
  const { mounted } = useClosing(!!view)
  const kept = useRef(view)
  if (view) kept.current = view
  // Closed while a recording becomes words: only the recorder stays, out of everyone's way.
  return (mounted || voice) && kept.current ? createPortal(<Viewer store={store} view={kept.current} closing={!view} parked={!mounted}/>, document.body) : null
}

type Place = { canvasId: string; mode: 'round' | 'pages'; pageId: string | null; itemId: string | null }

/** While a comment is drawn or typed, the pages stay as they were; threads keep updating. */
function useHeldDoc(detail: CanvasDetail | null, busy: boolean): CanvasDetail | null {
  const held = useRef(detail)
  if (!busy || !held.current || !detail || held.current.canvas.id !== detail.canvas.id) held.current = detail
  const kept = held.current
  return useMemo(() => !detail || !kept || kept === detail || kept.canvas.rev === detail.canvas.rev ? detail
    : { ...detail, doc: kept.doc, pageVersions: kept.pageVersions, edits: kept.edits, revisions: kept.revisions, changedPages: kept.changedPages, changedThings: kept.changedThings, canvas: { ...detail.canvas, rev: kept.canvas.rev } }, [detail, kept])
}

function Viewer({ store, view, closing, parked }: { store: CanvasStore; view: CanvasView; closing: boolean; parked: boolean }) {
  useUiLocale()
  const phone = usePhone()
  const listed = useCanvasState(store, useCallback((state: CanvasState) => state.list?.canvases ?? NO_CANVASES, []))
  // Task pages of other kinds (doc, html, ext) are not canvases: the viewer turns only between canvases.
  const canvases = useMemo(() => listed.every(canvas => (canvas.kind ?? 'canvas') === 'canvas') ? listed : listed.filter(canvas => (canvas.kind ?? 'canvas') === 'canvas'), [listed])
  const decision = useCanvasState(store, useCallback((state: CanvasState) => state.decision, []))
  const notice = useCanvasState(store, useCallback((state: CanvasState) => state.notice, []))
  const failures = useCanvasState(store, useCallback((state: CanvasState) => state.failures, []))
  const sheetOpen = useCanvasState(store, useCallback((state: CanvasState) => !!state.sheet, []))
  // A recording ends in the composer it was started in: only its pages can be turned meanwhile.
  const voice = useCanvasState(store, selectVoice)
  const stale = useSustained(failures >= 2, 1500)
  const [place, setPlace] = useState<Place>(() => ({ canvasId: view.canvasId, mode: 'pages', pageId: view.pageId, itemId: null }))
  const { detail: fresh, ops, drafts, error } = useCanvas(store, place.canvasId)
  const [drawing, setDrawing] = useState(false)
  const [decisionsOpen, setDecisionsOpen] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  /** The thread read in full in place of the page's list; its replies take the page's composer. */
  const [openId, setOpenId] = useState<string | null>(null)
  const [focusSeq, setFocusSeq] = useState(0)
  /** Phone: writing replaces the footer; the list rises as a sheet. */
  const [writing, setWriting] = useState(false)
  const [trayExpanded, setTrayOpen] = useCanvasTray()
  const [listOpen, setListOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [blockId, setBlockId] = useState<string | null>(null)
  /** Of a page of several things: the one the composer is for, and the one the page was opened for. */
  const [sectionId, setSectionId] = useState<string | null>(null)
  const [show, setShow] = useState<{ id: string } | null>(null)
  const shownPage = useRef('')
  const busyDraft = drafts.some(draft => (slotPage(draft.slot) === shownPage.current || draft.slot === reopenSlot(place.itemId ?? '')) && (hasDraftBody(draft) || (draft.target.kind === 'new' && !isPageAnchor(draft.target.anchor))))
  const detail = useHeldDoc(fresh, drawing || busyDraft)
  const rootRef = useRef<HTMLDivElement>(null), closeRef = useRef<HTMLButtonElement>(null)
  const opener = () => view.from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const returnFocus = useRef(opener()), returnSeq = useRef(view.seq)
  if (returnSeq.current !== view.seq) {
    returnSeq.current = view.seq
    const from = opener()
    // Page/canvas navigation also creates an open request; only an outside opener replaces the return target.
    if (from && !rootRef.current?.contains(from)) returnFocus.current = from
  }

  // ---- where the reader is
  const items = useMemo(() => detail ? roundItems(detail) : [], [detail])
  const opened = useRef(0)
  // Each open request lands once its canvas has been read: on the asked page, or on last round's items.
  useLayoutEffect(() => {
    // Elsewhere only once the recording made here has become words.
    if (opened.current === view.seq || voice) return
    if (place.canvasId !== view.canvasId) { setPlace({ canvasId: view.canvasId, mode: 'pages', pageId: view.pageId, itemId: null }); return }
    if (!detail) return
    opened.current = view.seq
    setListOpen(false); setDecisionsOpen(false)
    const round = view.mode === 'auto' && !view.pageId && roundWaits(detail)
    setPlace({ canvasId: view.canvasId, mode: round ? 'round' : 'pages', pageId: view.pageId, itemId: null })
    setSectionId(null); setShow(view.sectionId ? { id: view.sectionId } : null)
  }, [view, detail, place.canvasId, voice])
  const gone = !!detail && pageThreads(detail.doc, detail.threads, GONE_PAGE).some(thread => isCurrent(thread, detail.canvas.rev))
  const pages = detail ? gone ? [...detail.doc.pages, { id: GONE_PAGE, title: uiText('已經拿掉的頁'), blocks: [] }] : detail.doc.pages : NO_PAGES
  // A page that left keeps the reader near where it was.
  const lastIndex = useRef(0)
  const found = place.pageId === null || !detail ? -1 : pages.findIndex(page => page.id === place.pageId || page.id === pageWith(detail.doc, place.pageId!)?.id)
  const pageIndex = found >= 0 ? found : place.pageId === null ? 0 : Math.min(lastIndex.current, Math.max(0, pages.length - 1))
  lastIndex.current = pageIndex
  const page = pages[pageIndex] ?? null
  const tray = detail ? canvasTrayContents(detail, page?.id) : null
  const trayOpen = trayExpanded && !!tray && !!(tray.edits.length || tray.proposals.length) && !(phone && writing)
  shownPage.current = page?.id ?? ''
  const waitingAt = items.findIndex(({ item }) => isWaiting(item))
  const itemFound = items.findIndex(({ item }) => item.id === place.itemId)
  const itemIndex = itemFound >= 0 ? itemFound : Math.max(0, waitingAt)
  const entry = items[itemIndex] ?? null
  const round = place.mode === 'round' && !!entry
  // Keep the item on screen once answered: the list marks it, the reader moves on by choice or by 可以.
  useEffect(() => { if (round && place.itemId === null) setPlace(current => ({ ...current, itemId: entry.item.id })) }, [round, place.itemId, entry])

  // ---- moving
  const leave = () => { setActiveId(null); setOpenId(null); setWriting(false); setBlockId(null); setSectionId(null); setShow(null) }
  // The round and a page that left have no field for a comment on a page, and the other way round.
  const goPage = (pageId: string, section: string | null = null) => { if (voice && (round || pageId === GONE_PAGE)) return; leave(); setPlace({ ...place, mode: 'pages', pageId }); setShow(section ? { id: section } : null) }
  const goItem = (itemId: string) => { leave(); setPlace({ ...place, mode: 'round', itemId }) }
  const go = (delta: number) => {
    if (round) { const next = items[itemIndex + delta]; if (next) goItem(next.item.id) }
    else { const next = pages[pageIndex + delta]; if (next) goPage(next.id) }
  }
  const goCanvas = (delta: number) => {
    const next = canvases[canvases.findIndex(canvas => canvas.id === place.canvasId) + delta]
    if (next) openCanvas(next.id)
  }
  const openCanvas = (id: string) => { if (id !== place.canvasId) { leave(); store.openView({ canvasId: id, pageId: null, mode: 'auto', from: null }) } setMenuOpen(false) }
  const answered = () => {
    const rest = [...items.slice(itemIndex + 1), ...items.slice(0, itemIndex)].find(({ item }) => isWaiting(item))
    closeRef.current?.blur()
    rootRef.current?.focus({ preventScroll: true })
    if (rest) setPlace({ ...place, itemId: rest.item.id })
  }
  const close = () => { leave(); store.closeView() }

  // ---- commenting
  const section = isList(page) && page!.sections!.some(entry => entry.id === sectionId) ? sectionId : null
  const draft = page && detail ? store.pageDraft(detail, page.id, section) : null
  const slot = draft?.slot ?? ''
  // Comments on a page that left can still be reworded and answered.
  const commentable = !!draft && (page!.id !== GONE_PAGE || draft.target.kind !== 'new')
  const write = (focus = true) => { setWriting(true); if (focus) setFocusSeq(value => value + 1) }
  // Back to the list: a reply only opened with the thread goes with it, written words stay.
  const closeThread = () => { if (draft?.target.kind === 'reply' && !hasDraftBody(draft)) store.clearDraft(place.canvasId, slot); setOpenId(null) }
  // Every way into a thread hands it the page's composer; words written for anything else are posted first, as any new target does.
  const openThreadOf = (id: string) => {
    if (!detail || !page || id === openId) return
    closeThread()
    const thread = detail.threads.find(entry => entry.id === id), start = thread ? replyStart(thread, detail.canvas.id, ops) : null
    if (start !== null) store.startDraft(place.canvasId, store.pageDraft(detail, page.id).slot, { kind: 'reply', threadId: id }, start)
    setSectionId(null); setActiveId(id); setOpenId(id)
  }
  const draw = (block: string, shape: CanvasShape, on: string | null) => {
    if (!detail || !page) return
    // Each thing of a list keeps its own words; a page of one thing has one composer.
    const about = isList(page) ? on : null, there = store.pageDraft(detail, page.id, about), { target } = there
    const mark: DraftTarget = { kind: 'new', anchor: { pageId: page.id, blockId: block, shape }, anchorRev: detail.canvas.rev, image: page.blocks.find(entry => entry.id === block)?.image ?? null }
    // Words for the page move to the mark. Drawing again moves it; with words, those are posted first.
    if (target.kind === 'new' && isPageAnchor(target.anchor)) store.type(place.canvasId, there.slot, mark, there.text)
    else store.startDraft(place.canvasId, there.slot, mark)
    setSectionId(about); setActiveId(null); setOpenId(null); setListOpen(false); write()
  }
  const commentOn = (id: string) => { closeThread(); setSectionId(id); setActiveId(null); setListOpen(false); write() }
  const pick = (id: string) => {
    if (openId !== id) closeThread()
    setActiveId(id)
    if (phone) setListOpen(true)
    else requestAnimationFrame(() => rootRef.current?.querySelector('.cv-thread[data-active]')?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }))
  }
  const doneWriting = () => { setWriting(false); if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); rootRef.current?.focus({ preventScroll: true }) }
  useLayoutEffect(() => {
    if (!focusSeq) return
    const input = rootRef.current?.querySelector<HTMLTextAreaElement>('.cv-composer textarea')
    input?.focus({ preventScroll: true })
    input?.setSelectionRange(input.value.length, input.value.length)
  }, [focusSeq])

  // What is on screen counts as looked at, and is the revision a decision answers.
  const rev = detail?.canvas.rev
  const seenPage = round ? entry.page : page
  const seenId = seenPage && seenPage.id !== GONE_PAGE ? seenPage.id : null
  useEffect(() => { if (rev && !closing) store.markShown(place.canvasId, rev, seenId) }, [store, place.canvasId, rev, seenId, sheetOpen, closing, fresh])
  useEffect(() => {
    if (!seenId || !rev || closing) return
    const timer = setTimeout(() => store.markSeen(place.canvasId, seenId, rev), 400)
    return () => clearTimeout(timer)
  }, [store, place.canvasId, seenId, rev, closing])
  // The pages next to this one load while it is read.
  useEffect(() => {
    if (!detail) return
    const near = round ? [items[itemIndex + 1]?.page, items[itemIndex - 1]?.page] : [pages[pageIndex + 1], pages[pageIndex - 1], pages[pageIndex + 2]]
    for (const next of near) for (const block of next?.blocks ?? []) preloadCanvasImage(store.client, place.canvasId, block.image)
    if (round) preloadCanvasImage(store.client, place.canvasId, items[itemIndex + 1]?.thread.crop)
    else preloadCanvasImage(store.client, place.canvasId, pageImage(page))
  }, [store, place.canvasId, detail?.doc, round, pageIndex, itemIndex]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- keys
  const live = useRef({ go, goCanvas, close, write, page, round, commentable, closing, parked, writing, trayOpen, setTrayOpen, listOpen, menuOpen, setListOpen, setMenuOpen, draft, slot, section, setSectionId, canvasId: place.canvasId, openId, closeThread, startPage: () => {} })
  live.current = { go, goCanvas, close, write, page, round, commentable, closing, parked, writing, trayOpen, setTrayOpen, listOpen, menuOpen, setListOpen, setMenuOpen, draft, slot, section, setSectionId, canvasId: place.canvasId, openId, closeThread,
    startPage: () => { if (openId) { closeThread(); return } if (section) { setSectionId(null); return } if (page && detail && draft && !(draft.target.kind === 'new' && isPageAnchor(draft.target.anchor))) store.startDraft(place.canvasId, slot, { kind: 'new', anchor: pageAnchor(page.id), anchorRev: detail.canvas.rev, image: null }) } }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const now = live.current
      // The decision card's 1–9 shortcuts must not fire behind the viewer, also while it goes away.
      if (now.parked || !isTopMediaSurface(rootRef.current)) return
      if (/^\d$/.test(event.key)) { event.stopPropagation(); return }
      if (now.closing || isComposing(event)) return
      const handled = () => { event.preventDefault(); event.stopPropagation() }
      const typing = isTyping(event.target)
      if (event.key === 'Tab' && !isMentionOpen(event.target)) { event.stopPropagation(); trapTab(event, rootRef.current?.querySelector<HTMLElement>('[role="menu"], .cv-tray-panel, .cv-psheet') ?? rootRef.current); return }
      if (event.key === 'Escape' && now.trayOpen && !isMentionOpen(event.target)) { handled(); now.setTrayOpen(false); rootRef.current?.querySelector<HTMLButtonElement>('.cv-tray-summary button')?.focus({ preventScroll: true }); return }
      if (event.key === 'Escape') {
        // A composer closes first (its own field handles Esc while it is typed in), then the viewer.
        if (typing) return
        handled()
        if (now.menuOpen) now.setMenuOpen(false)
        else if (now.listOpen) now.setListOpen(false)
        else if (now.openId) now.closeThread()
        else if (now.draft && !hasDraftBody(now.draft) && now.draft.target.kind !== 'new') store.clearDraft(now.canvasId, now.slot)
        else if (now.draft && !hasDraftBody(now.draft) && now.draft.target.kind === 'new' && !isPageAnchor(now.draft.target.anchor)) { store.clearDraft(now.canvasId, now.slot); setWriting(false) }
        else if (now.section) { now.setSectionId(null); setWriting(false) }
        else now.close()
        return
      }
      if (now.trayOpen) return
      if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && arrowTurnsPage(event)) { handled(); now.go(event.key === 'ArrowRight' ? 1 : -1); return }
      if (typing) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (now.menuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { handled(); trapTab(event, rootRef.current?.querySelector<HTMLElement>('[role="menu"]') ?? null, event.key === 'ArrowDown' ? 1 : -1); return }
      if (event.key === ']') { handled(); now.goCanvas(1) }
      else if (event.key === '[') { handled(); now.goCanvas(-1) }
      else if ((event.key === 'c' || event.key === 'C') && !now.round && now.commentable) { handled(); now.startPage(); now.write() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [store])
  const summary = canvases.find(canvas => canvas.id === place.canvasId) ?? detail?.canvas ?? null
  const threads = detail && page ? pageThreads(detail.doc, detail.threads, page.id) : NO_THREADS
  const shownThreads = detail ? threads.filter(thread => isCurrent(thread, detail.canvas.rev)) : NO_THREADS
  const openThread = openId ? threads.find(thread => thread.id === openId) ?? null : null
  const opening = openThread && detail ? replyStart(openThread, detail.canvas.id, ops) : null
  const idleDraft = !!draft && !section && draft.target.kind === 'new' && isPageAnchor(draft.target.anchor) && !draft.text
  // An open thread's replies take the page's composer, again after each one is sent or dropped.
  useEffect(() => {
    if (openThread && opening !== null && idleDraft) store.startDraft(place.canvasId, slot, { kind: 'reply', threadId: openThread.id }, opening)
  }, [store, place.canvasId, slot, openThread, opening, idleDraft])
  // A thread that went away (taken back, or moved off the page) leaves its list in view.
  useEffect(() => { if (openId && detail && !openThread) setOpenId(null) }, [openId, detail, openThread])
  const stageDraft = draft && draft.target.kind === 'new' && draft.target.anchor.blockId && draft.target.anchor.shape.kind !== 'page'
    ? { blockId: draft.target.anchor.blockId, shape: draft.target.anchor.shape, number: store.nextNumber(place.canvasId) } : null
  const total = round ? items.length : pages.length, at = round ? itemIndex : pageIndex
  const decides = decision && store.carried(decision.visitId).length ? decision : null
  const openTotal = decides ? store.openCount(decides.visitId) : detail ? openItems(detail.threads) : 0
  const hasPendingReply = (decides ? store.carried(decides.visitId).map(canvas => store.get().details[canvas.id]) : [detail]).some(entry => entry?.threads.some(thread => thread.items.some(item => item.state === 'open' && item.pendingReply)))
  const openLabel = hasPendingReply ? uiText('意見') : uiText('要改')
  const origin = view.from?.getBoundingClientRect()
  const style = origin && origin.width ? { '--test-report-origin': `${origin.left + origin.width / 2}px ${origin.top + origin.height / 2}px` } as CSSProperties : undefined
  const title = round ? uiText('上一輪的意見') : page?.title ?? summary?.title ?? ''
  // A page whose only words are its title says them once, where it is read.
  const titleInBody = !round && !!page && page.id !== GONE_PAGE && !isList(page) && ((page.blocks.length > 0 && page.blocks.some(block => block.nature === 'source')) || (!pageLines(page).length && !pageImage(page)))
  const updated = !!detail && !round && !!page && updatedPages(detail).includes(page.id)
  const composer = detail && page && commentable ? <CanvasComposer store={store} detail={detail} pageId={page.id} sectionId={section} openId={openId} onPage={() => setSectionId(null)} inactive={closing || sheetOpen || (phone && !writing)} onDone={doneWriting}/> : null
  const threadList = detail && page ? <CanvasThreads key={page.id} store={store} detail={detail} ops={ops} pageId={page.id} activeId={activeId} onPick={setActiveId} openId={openId}
    onOpen={id => { if (id) openThreadOf(id); else { closeThread(); rootRef.current?.focus({ preventScroll: true }) } }} onWrite={() => { setListOpen(false); setSectionId(null); write() }}/> : null
  const stats = roundStats(items)
  const stat = <div className="cv-stat">{(round ? [['ok', stats.ok, uiText('可以')], ['item', stats.again, uiText('還要改')], ['', stats.left, uiText('待看')], ['item', stats.notDone, uiText('沒做到')]] as const : [['item', openTotal, openLabel]] as const)
    .map(([kind, count, label]) => count > 0 && <span key={label} data-k={kind || undefined}><b>{count}</b>{label}</span>)}</div>
  const choices = decides ? <div className="cv-opts">{decides.choices.map(choice => <Pressable type="button" key={choice.key} className="cv-opt" data-tone={choice.primary ? 'primary' : undefined}
    disabled={decides.busy || decides.locked || choice.refused} onClick={() => decides.choose(choice.key)}>{choice.label}{choice.returns && openTotal > 0 ? msg`，帶 ${openTotal} 項` : ''}</Pressable>)}</div> : null
  const problem = notice || (decides && !sheetOpen ? decides.error : '')
  const tabs = canvases.length > 1

  return <MediaSurface rootRef={rootRef} closeRef={closeRef} className="test-report-viewer cv" closing={closing} hidden={parked} phone={phone} style={style} portal={false}
    returnFocus={() => returnFocus.current?.isConnected ? returnFocus.current : document.querySelector<HTMLElement>(`[data-canvas-card="${CSS.escape(live.current.canvasId)}"]`)}
    label={`${summary?.title ?? uiText('畫布')}：${title}`}>
    <PageHeader className="test-report-viewer-head">
      <Pressable ref={closeRef} type="button" className="test-report-viewer-btn" aria-label={uiText("返回任務（Esc）")} title={uiText("返回任務（Esc）")} onClick={close}><X size={18}/></Pressable>
      {phone ? <>
        <Pressable type="button" className="cv-switch" aria-haspopup="menu" aria-expanded={menuOpen} disabled={!tabs && !items.length} onClick={() => setMenuOpen(value => !value)}>
          <span><b>{round ? uiText('上一輪的意見') : summary?.title}</b>{detail && <small>{uiText("第")} {roundOf(detail, detail.canvas.rev)} {uiText("輪")}</small>}</span>{(tabs || items.length > 0) && <ChevronsUpDown size={16} aria-hidden="true"/>}
        </Pressable>
        {total > 0 && <span className="test-report-viewer-count" aria-label={msg`第 ${at + 1} 個，共 ${total} 個`}>{at + 1} / {total}</span>}
      </> : <>
        <span className="test-report-viewer-divider" aria-hidden="true"/>
        {tabs ? <CanvasTabs currentId={place.canvasId}>{canvases.map(canvas => <CanvasTab key={canvas.id} canvas={canvas} count={store.get().details[canvas.id]?.canvas.counts.open ?? canvas.counts.open} current={canvas.id === place.canvasId} onPick={() => openCanvas(canvas.id)}/>)}</CanvasTabs>
          : summary && <span className="cv-tab-single"><CanvasIcon/>{summary.title}</span>}
        <div className="test-report-viewer-heading cv-title"><h2>{!titleInBody && <span lang={textLang(title)}>{title}</span>}
          {round && detail && <em className="cv-rev">{uiText("第")} {roundOf(detail, detail.canvas.rev)} {uiText("輪")}</em>}
          {!round && page?.result && <span className="test-report-chip" data-result={page.result}>{page.result !== 'not_run' && <span className="test-report-mark" data-result={page.result}><ResultIcon result={page.result}/></span>}{RESULT_LABEL[page.result]}</span>}
          {updated && <em className="cv-new">{uiText("有更新")}</em>}</h2></div>
        {total > 0 && <span className="test-report-viewer-count" aria-label={msg`第 ${at + 1} 個，共 ${total} 個`}>{at + 1} / {total}</span>}
        <Pressable type="button" className="test-report-viewer-btn" aria-label={round ? uiText('上一項（←）') : uiText('上一頁（←）')} title={round ? uiText('上一項（←）') : uiText('上一頁（←）')} disabled={at <= 0} onClick={() => go(-1)}><ChevronLeft size={18}/></Pressable>
        <Pressable type="button" className="test-report-viewer-btn" aria-label={round ? uiText('下一項（→）') : uiText('下一頁（→）')} title={round ? uiText('下一項（→）') : uiText('下一頁（→）')} disabled={at >= total - 1} onClick={() => go(1)}><ChevronRight size={18}/></Pressable>
      </>}
      {detail?.decisions && <Pressable type="button" className="cv-act" aria-pressed={decisionsOpen} onClick={() => { setDecisionsOpen(value => !value); if (phone) setListOpen(true) }}>{uiText("決定紀錄")}</Pressable>}
    </PageHeader>
    {menuOpen && <PhoneMenu>
      {items.length > 0 && <Pressable type="button" role="menuitem" onClick={() => { setMenuOpen(false); if (voice) return; leave(); setPlace({ ...place, mode: round ? 'pages' : 'round', itemId: null }) }}>{round ? msg`全部 ${pages.length} 頁` : msg`上一輪的意見 ${items.length}`}</Pressable>}
      {tabs && canvases.map(canvas => <Pressable type="button" role="menuitem" key={canvas.id} aria-current={canvas.id === place.canvasId || undefined} onClick={() => openCanvas(canvas.id)}><CanvasIcon/>{canvas.title}<CountBadge count={canvas.counts.open}/></Pressable>)}
    </PhoneMenu>}
    {!detail ? <main className="cv-first" aria-busy={!error || undefined}>{error
      ? <p className="cv-failed" role="alert">{error}<Pressable type="button" className="cv-act" onClick={() => void store.refresh()}>{uiText("重試")}</Pressable></p>
      : <LoadingSkeleton label={summary?.title ?? uiText('畫布')}/>}</main>
      : round ? phone
        ? <main className="cv-pmain" data-round="true"><CanvasRoundItem store={store} detail={detail} entry={entry} ops={ops} phone onAnswered={answered} onOpenPage={goPage} inactive={closing || sheetOpen}/></main>
        : <main className="test-report-viewer-main cv-r2">
          <CanvasRoundList items={items} itemId={entry.item.id} onPick={goItem} pageCount={detail.doc.pages.length} onPages={() => { if (voice) return; leave(); setPlace({ ...place, mode: 'pages', pageId: entry.page?.id ?? null }) }}/>
          <CanvasRoundItem store={store} detail={detail} entry={entry} ops={ops} phone={false} onAnswered={answered} onOpenPage={goPage} inactive={closing || sheetOpen}/>
        </main>
        : phone ? <main className="cv-pmain">
          <CanvasPhoneStage sectionId={section} show={show} onComment={commentOn} pages={pages} index={pageIndex} blockId={blockId} onBlock={setBlockId} onGo={go} client={store.client} detail={detail} threads={threads} draft={stageDraft} activeId={activeId}
            onShape={draw} onPick={pick} onDrawing={setDrawing}/>
          {!writing && <div className="cv-caption">{!titleInBody && <h2 lang={textLang(title)}>{title}</h2>}{pages.length > 1 && pages.length <= 15 && <div className="cv-dots" aria-hidden="true">{pages.map((entry, index) => <i key={entry.id} data-on={index === pageIndex || undefined}/>)}</div>}</div>}
        </main>
          : <main className="test-report-viewer-main cv-main">
            <CanvasPageRail client={store.client} detail={detail} pages={pages} pageId={page?.id ?? ''} round={items.length ? { answered: items.filter(({ item }) => !isWaiting(item)).length, total: items.length } : null}
              onPick={goPage} onRound={() => { if (voice) return; leave(); setPlace({ ...place, mode: 'round', itemId: null }) }}/>
            <section className="cv-center">
              {page && <CanvasStage key={page.id} sectionId={section} show={show} onComment={commentOn} page={page} client={store.client} detail={detail} threads={threads} draft={stageDraft} activeId={activeId} onShape={draw} onPick={pick} onDrawing={setDrawing}/>}
              <div className="cv-under"><span>{uiText("第")} {roundOf(detail, detail.canvas.rev)} {uiText("輪")}{detail.doc.completedAt ? ` · ${formatDecisionTime(detail.doc.completedAt)}` : ''}</span>
              </div>
            </section>
            <Drawer as="aside" className="cv-side" aria-label={uiText("這一頁的意見")}>
              {(decisionsOpen || !openThread) && <div className="test-report-column-head"><h3>{decisionsOpen ? uiText('決定紀錄') : uiText('對話串')}</h3>{!decisionsOpen && shownThreads.length > 0 && <small>{uiText("這一頁")} {shownThreads.length} {uiText("則")}</small>}
                {decisionsOpen && <Pressable type="button" className="cv-act" onClick={() => setDecisionsOpen(false)}>{uiText("回到留言")}</Pressable>}</div>}
              {decisionsOpen ? <CanvasDecisions store={store} detail={detail}/> : threadList}
              {decisionsOpen ? null : composer}
            </Drawer>
          </main>}
    {detail && !(phone && writing) && <CanvasTray store={store} detail={detail} pageId={page?.id} open={trayOpen} onOpen={setTrayOpen}/>}
    {phone && !round && composer && <footer className="cv-pwrite" hidden={!writing}>{composer}</footer>}
    {phone && !round && writing && composer ? null
      : phone && round && (answerable(entry.item, detail!.canvas.decisionVisitId) || drafts.some(draft => draft.slot === reopenSlot(entry.item.id))) ? null
      : phone ? <footer className="cv-pfoot">
        {!round && <Pressable type="button" className="cv-pill" onClick={() => { setSectionId(null); if (threads.length) setListOpen(true); else write() }}><MessageCircle size={17} aria-hidden="true"/>{threads.length ? msg`這一頁 ${threads.length} 則` : uiText('對這一頁留言')}</Pressable>}
        {decides && <Pressable type="button" className="cv-pill" data-main={round ? undefined : 'true'} disabled={decides.busy} onClick={() => decides.choose(null)}>{openTotal > 0 ? msg`${openLabel} ${openTotal} · 決定` : uiText('決定')}</Pressable>}
        {round && <Pressable type="button" className="cv-pill" disabled={itemIndex >= items.length - 1} onClick={() => go(1)}>{uiText("下一項")}<ChevronRight size={17} aria-hidden="true"/></Pressable>}
      </footer>
        : <footer className="test-report-viewer-foot cv-foot">{stat}{choices}</footer>}
    {(problem || stale) && <p className="cv-toast" role={problem ? 'alert' : 'status'}>{problem || uiText('暫時無法更新')}{notice && <Pressable type="button" className="cv-x" aria-label={uiText("關閉")} onClick={store.clearNotice}><X size={15} aria-hidden="true"/></Pressable>}</p>}
    {phone && listOpen && detail && page && <PhoneSheet label={decisionsOpen ? uiText('決定紀錄') : uiText('這一頁的意見')} onClose={() => { setListOpen(false); setDecisionsOpen(false) }}>
      {decisionsOpen ? <CanvasDecisions store={store} detail={detail}/> : threadList}
      {!decisionsOpen && openThread && opening !== null
        ? <Pressable type="button" className="cv-pill" onClick={() => { setListOpen(false); write() }}><MessageCircle size={17} aria-hidden="true"/>{uiText("回覆")}</Pressable>
        : <Pressable type="button" className="cv-pill" onClick={() => { closeThread(); setListOpen(false); setDecisionsOpen(false); setSectionId(null); write() }}><MessageCircle size={17} aria-hidden="true"/>{uiText("對這一頁留言")}</Pressable>}
    </PhoneSheet>}
  </MediaSurface>
}

const NO_CANVASES: CanvasSummary[] = []
const NO_PAGES: CanvasDetail['doc']['pages'] = []
const NO_THREADS: CanvasDetail['threads'] = []

function PhoneMenu({ children }: { children: ReactNode }) {
  useUiLocale()
  const ref = useRef<HTMLDivElement>(null)
  useFocusInside(ref)
  return <Menu ref={ref} className="cv-menu" aria-label={uiText("畫布")}>{children}</Menu>
}

function ResultIcon({ result }: { result: 'pass' | 'fail' | 'not_run' }) {
  const Icon = result === 'pass' ? Check : result === 'fail' ? X : Minus
  return <Icon size={11} strokeWidth={3.2} aria-hidden="true"/>
}

function CanvasTabs({ currentId, children }: { currentId: string; children: ReactNode }) {
  useUiLocale()
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const nav = ref.current
    if (nav && nav.scrollWidth > nav.clientWidth) {
      nav.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [currentId])
  useEffect(() => {
    const nav = ref.current!
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.deltaX || !event.deltaY) return
      const previous = nav.scrollLeft
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? nav.clientWidth : 1
      nav.scrollLeft += event.deltaY * unit
      if (nav.scrollLeft !== previous) event.preventDefault()
    }
    nav.addEventListener('wheel', onWheel, { passive: false })
    return () => nav.removeEventListener('wheel', onWheel)
  }, [])
  return <nav ref={ref} className="cv-tabs" aria-label={uiText("畫布")}>{children}</nav>
}

function CanvasTab({ canvas, count, current, onPick }: { canvas: CanvasSummary; count: number; current: boolean; onPick: () => void }) {
  return <Pressable type="button" className="cv-tab" aria-current={current || undefined} onClick={onPick}><CanvasIcon/><span>{canvas.title}</span><CountBadge count={count}/></Pressable>
}
