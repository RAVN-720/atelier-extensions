import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button, Pressable } from '../../../../../../../../view-ui/Controls'
import { Dialog } from '../../../../../../../../view-ui/Overlay'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { Check, MessageSquare, Pencil, RotateCw, X } from 'lucide-react'
import type { CanvasAnchor, CanvasDetail, CanvasThread } from '../../../../shared/contracts/canvas'
import { pathWhere, textFieldAt } from '../../../../shared/page-blocks'
import { formatDecisionTime } from '../../../../shared/stage-decision'
import { NoteComposer } from '../../NoteComposer'
import { FailureLine } from './answer-blocks'
import { useBlocksEnv } from './blocks-env'
import { around, blockOf, fieldText, offsetAtPoint, offsetOf, pageText, placeComment, rangeOf, sentenceAt, type Placement } from './comment-anchors'
import { anchorKey, BLOCKS_PAGE, openThreads, pageFeedback, placedBlock, useFeedback, type Box, type PageFeedback, type Pop } from './feedback'
import { failureText, type PageEdits, type WriteFailure } from './page-edits'

/**
 * Telling the agent about a blocks page, as in the workflow prompt editor: a click on a sentence or a selection of words
 * opens a popover to say what should change (a comment anchored to those words, `taskPage.comment`) or to edit them in
 * place (fields.tsx). Open comments are marked on their words and open from there, or from the page's comment list.
 */

/** Where a click is the control's own, not a request to comment. */
const OWN_CLICK = 'a[href], button, input, textarea, select, label, summary, [role="button"], [role="slider"], [data-editing], .bk-pop, .bk-comment-list, iframe, video'
/** Blocks whose own clicks open or edit something; they take comments from the list or by their words. */
const BUSY_BLOCKS = new Set(['diagram', 'drawio', 'gallery', 'compare', 'annotated', 'ask', 'checklist', 'ext'])
const LABEL = { get sentence() { return uiText('告訴 agent 這一句要怎麼調整') }, get selection() { return uiText('告訴 agent 選取的文字要怎麼調整') }, get block() { return uiText('告訴 agent 這個區塊要怎麼調整') }, get page() { return uiText('告訴 agent 這一頁要怎麼調整') } } as const

/** A value inside a quoted attribute selector. */
const attr = (value: string) => value.replace(/["\\]/g, '\\$&')
/** All of a field's words, without the spaces around them. */
function whole(text: string) { const start = text.length - text.trimStart().length, end = text.trimEnd().length; return end > start ? { start, end } : null }
const quoteOf = (anchor: CanvasAnchor) => anchor.shape.kind === 'text' ? anchor.shape.quote : null
const boxIn = (frame: DOMRect, rect: DOMRect): Box => ({ x: rect.left - frame.left, top: rect.top - frame.top, bottom: rect.bottom - frame.top })
const rectOf = (target: Range | Element | null): DOMRect | null => target && typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : null
function whereOf(detail: CanvasDetail, placed: Placement | undefined, anchor: CanvasAnchor) {
  const doc = detail.doc.blocks
  if (!doc) return ''
  return pathWhere(doc, placed?.kind === 'text' ? placed.path : placed?.kind === 'block' ? placed.block : placed?.kind === 'page' ? null : anchor.blockId)
}

// ---- marks on the page --------------------------------------------------------------

type Hit = { thread: string; range: Range }
const painted = new Map<object, { all: Range[]; open: Range[]; target: Range[] }>()
function paint() {
  const highlights = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights
  const Highlight = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!highlights || !Highlight) return
  const all = [...painted.values()]
  highlights.set('bk-comment', new Highlight(...all.flatMap(entry => entry.all)))
  highlights.set('bk-comment-on', new Highlight(...all.flatMap(entry => entry.open)))
  highlights.set('bk-target', new Highlight(...all.flatMap(entry => entry.target)))
}
const contains = (range: Range, x: number, y: number) => typeof range.getClientRects === 'function' && [...range.getClientRects()].some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)

/** Words selected in the page, clipped to the first text field they touch; null when they touch none. */
function selectionPop(page: HTMLElement, range: Range, surface: 'page' | 'full', rev: number): Pop | null {
  for (const field of page.querySelectorAll<HTMLElement>('.bk-field[data-path]:not([data-editing])')) {
    if (!range.intersectsNode(field)) continue
    const pop = clipped(page, field, range, surface, rev)
    if (pop) return pop
  }
  return null
}
function clipped(page: HTMLElement, field: HTMLElement, range: Range, surface: 'page' | 'full', rev: number): Pop | null {
  const text = fieldText(field)
  let start = field.contains(range.startContainer) ? offsetOf(field, range.startContainer, range.startOffset) ?? 0 : 0
  let end = field.contains(range.endContainer) ? offsetOf(field, range.endContainer, range.endOffset) ?? text.length : text.length
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  end = Math.min(end, start + 500)
  if (end <= start) return null
  return wordsPop(page, field, start, end, 'selection', surface, rev)
}
function wordsPop(page: HTMLElement, field: HTMLElement, start: number, end: number, what: 'sentence' | 'selection', surface: 'page' | 'full', rev: number, caret: number | null = null): Pop {
  const text = fieldText(field), path = field.dataset.path!
  const rect = rectOf(rangeOf(field, start, end)) ?? field.getBoundingClientRect()
  return {
    surface, kind: 'ask', what, path, range: [start, end], caret, rev, at: boxIn(page.getBoundingClientRect(), rect),
    anchor: { pageId: BLOCKS_PAGE, blockId: path, shape: { kind: 'text', quote: text.slice(start, end), prefix: around(text.slice(0, start), 'before'), suffix: around(text.slice(end), 'after') } }
  }
}

/**
 * Places the page's comments after every render and every change of its words, marks them, and turns clicks and
 * selections into the popover. Renders the popover.
 */
export function FeedbackLayer({ page }: { page: RefObject<HTMLElement | null> }) {
  const { edits, detail, surface } = useBlocksEnv()
  const feedback = useFeedback(edits)
  const threads = openThreads(detail, edits)
  const latest = useRef({ threads, feedback, edits, doc: detail.doc.blocks })
  latest.current = { threads, feedback, edits, doc: detail.doc.blocks }
  const hits = useRef<Hit[]>([])
  const place = useRef<() => void>(() => {})
  const pop = feedback.pop?.surface === surface ? feedback.pop : null
  const shownIds = pop?.kind === 'threads' ? pop.ids : []

  useEffect(() => {
    const element = page.current
    if (!element) return
    const owner = {}
    let timer: ReturnType<typeof setTimeout> | null = null
    const run = () => {
      if (timer) { clearTimeout(timer); timer = null }
      const shown = [...element.querySelectorAll<HTMLElement>('.bk-field[data-path]:not([data-editing])')].map(node => ({ node, path: node.dataset.path!, block: blockOf(node.dataset.path!), text: fieldText(node) }))
      const { threads: open, feedback: state, doc } = latest.current
      if (!doc) return
      const { fields, blocks } = pageText(doc, shown)
      const now = state.pop?.surface === surface ? state.pop : null, on = now?.kind === 'threads' ? now.ids : []
      const next = new Map<string, Placement>(), found: Hit[] = []
      for (const thread of open) {
        const placed = placeComment(thread.anchor, fields, blocks)
        next.set(thread.id, placed)
        if (placed.kind !== 'text') continue
        const node = shown.find(field => field.path === placed.path)?.node
        const range = node && rangeOf(node, placed.start, placed.end)
        if (range) found.push({ thread: thread.id, range })
      }
      const targetField = now?.kind === 'ask' && now.path !== null && now.range ? element.querySelector<HTMLElement>(`.bk-field[data-path="${attr(now.path)}"]:not([data-editing])`) : null
      const target = targetField && now?.kind === 'ask' && now.range ? rangeOf(targetField, now.range[0], now.range[1]) : null
      hits.current = found
      painted.set(owner, { all: found.map(hit => hit.range), open: found.filter(hit => on.includes(hit.thread)).map(hit => hit.range), target: target ? [target] : [] })
      paint()
      state.place(next)
    }
    place.current = run
    run()
    const observer = new MutationObserver(() => { timer ??= setTimeout(run, 30) })
    observer.observe(element, { subtree: true, childList: true, characterData: true })
    return () => { observer.disconnect(); if (timer) clearTimeout(timer); painted.delete(owner); paint() }
  }, [page, surface])
  const key = threads.map(thread => thread.id).join() + `|${JSON.stringify(pop)}|${detail.canvas.rev}`
  useLayoutEffect(() => { place.current() }, [key])

  // Clicks and selections: the popover for a sentence, the words selected, a comment's words, a block.
  useEffect(() => {
    const element = page.current
    if (!element) return
    const doc = element.ownerDocument
    let down: { x: number; y: number } | null = null, settle: ReturnType<typeof setTimeout> | null = null
    const state = () => latest.current.feedback
    // The revision the words were taken from: the page as read, or a newer one this device saved and shows.
    const revNow = () => latest.current.edits.rev()
    const inside = (node: EventTarget | null) => node instanceof Node && element.contains(node)
    const decide = (x: number, y: number, target: Element, moved: boolean) => {
      const selection = doc.getSelection()
      if (selection && !selection.isCollapsed && selection.rangeCount) {
        const range = selection.getRangeAt(0)
        if (!(range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement)?.closest('[data-editing]')) {
          const next = selectionPop(element, range, surface, revNow())
          if (next) { state().set({ pop: next }); return }
        }
      }
      if (moved || target.closest(OWN_CLICK)) return
      const frame = element.getBoundingClientRect()
      const under = [...new Set(hits.current.filter(hit => contains(hit.range, x, y)).map(hit => hit.thread))]
      if (under.length) {
        const range = hits.current.find(hit => hit.thread === under[0])!.range
        state().set({ pop: { surface, kind: 'threads', ids: under, at: boxIn(frame, rectOf(range) ?? target.getBoundingClientRect()) } })
        return
      }
      const field = target.closest<HTMLElement>('.bk-field[data-path]')
      if (field && element.contains(field)) {
        const text = fieldText(field)
        const caret = doc.getSelection()
        const at = offsetAtPoint(field, x, y) ?? (caret?.rangeCount && field.contains(caret.anchorNode) ? offsetOf(field, caret.anchorNode!, caret.anchorOffset) : null)
        const sentence = at === null ? whole(text) : sentenceAt(text, at)
        if (sentence) { state().set({ pop: wordsPop(element, field, sentence.start, Math.min(sentence.end, sentence.start + 500), 'sentence', surface, revNow(), at) }); return }
      }
      const block = target.closest<HTMLElement>('.bk-block[data-path]')
      if (block && element.contains(block) && !BUSY_BLOCKS.has(block.dataset.type ?? '')) {
        state().set({ pop: { surface, kind: 'ask', what: 'block', path: null, range: null, caret: null, rev: revNow(), at: boxIn(frame, block.getBoundingClientRect()), anchor: { pageId: BLOCKS_PAGE, blockId: block.dataset.path!, shape: { kind: 'page' } } } })
      }
    }
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      const target = event.target as Element
      down = inside(target) ? { x: event.clientX, y: event.clientY } : null
      // Anything outside the popover closes it; a click on the page may open the next one.
      if (state().pop && !target.closest?.('.bk-pop')) state().set({ pop: null })
    }
    const onUp = (event: PointerEvent) => {
      const from = down
      down = null
      if (!from || event.button !== 0) return
      const target = event.target as Element, moved = Math.hypot(event.clientX - from.x, event.clientY - from.y) > 6
      if (target.closest?.('.bk-pop, [data-editing]')) return
      // After the browser has placed the selection for this click.
      setTimeout(() => decide(event.clientX, event.clientY, target, moved), 0)
    }
    // Selections made without a pointer release on the page: touch handles, the keyboard.
    const onSelection = () => {
      if (down) return
      if (settle) clearTimeout(settle)
      settle = setTimeout(() => {
        const selection = doc.getSelection()
        if (!selection || selection.isCollapsed || !selection.rangeCount || !inside(selection.anchorNode)) return
        const node = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement
        if (node?.closest('[data-editing], .bk-pop')) return
        const next = selectionPop(element, selection.getRangeAt(0), surface, revNow()), now = state().pop
        if (next && !(now?.surface === surface && now.kind === 'ask' && next.kind === 'ask' && anchorKey(now.anchor) === anchorKey(next.anchor))) state().set({ pop: next })
      }, 300)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing && state().pop && !(event.target as Element).closest?.('[data-editing]')) state().set({ pop: null }) }
    doc.addEventListener('pointerdown', onDown, true)
    doc.addEventListener('pointerup', onUp, true)
    doc.addEventListener('selectionchange', onSelection)
    doc.addEventListener('keydown', onKey)
    return () => {
      doc.removeEventListener('pointerdown', onDown, true)
      doc.removeEventListener('pointerup', onUp, true)
      doc.removeEventListener('selectionchange', onSelection)
      doc.removeEventListener('keydown', onKey)
      if (settle) clearTimeout(settle)
    }
  }, [page, surface])

  if (!pop) return null
  const width = page.current?.getBoundingClientRect().width ?? 360
  const style: CSSProperties = { left: Math.max(0, Math.min(pop.at.x, width - Math.min(380, width))), top: pop.at.bottom + 8 }
  return pop.kind === 'ask' ? <AskPop pop={pop} style={style}/> : <ThreadsPop ids={shownIds} style={style}/>
}

// ---- popovers ----------------------------------------------------------------------------

/** 告訴 agent: a comment on the words, the block or the page; 編輯 opens the words' field in place. */
function AskPop({ pop, style }: { pop: Extract<Pop, { kind: 'ask' }>; style: CSSProperties }) {
  useUiLocale()
  const { edits, surface } = useBlocksEnv()
  const feedback = pageFeedback(edits)
  const label = LABEL[pop.what], key = anchorKey(pop.anchor)
  const edit = pop.path !== null && pop.range && <Pressable type="button" className="bk-icon-btn" aria-label={pop.what === 'sentence' ? uiText('編輯這一句') : uiText('編輯選取的文字')} title={uiText("編輯")}
    onClick={() => feedback.set({ pop: null, editing: { path: pop.path!, select: pop.caret !== null ? [pop.caret, pop.caret] : pop.range, surface } })}><Pencil size={16} aria-hidden="true"/></Pressable>
  return <Dialog className="bk-pop" aria-label={label} style={style} onEscape={() => feedback.set({ pop: null })}>
    <Composer label={label} placeholder={uiText("要怎麼調整？")} sendLabel={uiText("送給 agent")} value={feedback.draft(key)} onChange={value => feedback.type(key, value)} before={edit} autoFocus
      onSend={async (body, requestId) => {
        const result = await edits.comment({ anchor: pop.anchor, rev: pop.rev, body, requestId })
        feedback.type(key, '')
        feedback.set({ pop: { surface, kind: 'threads', ids: [result.threadId], at: pop.at } })
      }}/>
  </Dialog>
}

function ThreadsPop({ ids, style }: { ids: string[]; style: CSSProperties }) {
  useUiLocale()
  const { edits, detail } = useBlocksEnv()
  const feedback = pageFeedback(edits)
  return <Dialog className="bk-pop" aria-label={uiText("留言")} style={style} onEscape={() => feedback.set({ pop: null })}>
    {ids.map(id => <ThreadCard key={id} id={id} thread={detail.threads.find(thread => thread.id === id) ?? null}/>)}
  </Dialog>
}

/** One comment and its replies: where it is, who said what, whether it reached the conversation; 回覆, 已解決. */
function ThreadCard({ id, thread }: { id: string; thread: CanvasThread | null }) {
  useUiLocale()
  const { edits, detail } = useBlocksEnv()
  const feedback = useFeedback(edits)
  const placed = feedback.placements.get(id)
  const own = edits.sent(id).filter(message => !thread?.messages.some(entry => entry.id === message.messageId))
  const messages = [
    ...(thread?.messages ?? []).map(message => ({ id: message.id, body: message.body, at: message.createdAt, posted: message.posted, agent: message.author.kind === 'agent' ? message.author.name ?? message.author.handle ?? 'agent' : null })),
    ...own.map(message => ({ id: message.messageId, body: message.body, at: message.at, posted: message.posted, agent: null }))
  ]
  const quote = thread ? quoteOf(thread.anchor) : null
  const [reply, setReply] = useState('')
  return <section className="bk-thread" aria-label={thread ? msg`留言 ${thread.number}` : uiText('留言')}>
    <header>
      {quote ? <q>{quote}</q> : thread && <span>{whereOf(detail, placed, thread.anchor)}</span>}
      {placed?.kind === 'detached' && <span className="bk-badge">{uiText("原文已改")}</span>}
      {thread && <Button type="button" className="bk-small-btn" onClick={() => { edits.resolve(id); feedback.set({ pop: null }) }}><Check size={14} aria-hidden="true"/>{uiText("已解決")}</Button>}
      <Pressable type="button" className="bk-icon-btn" aria-label={uiText("收起留言")} title={uiText("收起")} onClick={() => feedback.set({ pop: null })}><X size={16} aria-hidden="true"/></Pressable>
    </header>
    <ol>{messages.map(message => <Message key={message.id} {...message} repost={edits.repost(message.id)}/>)}</ol>
    {thread && <Composer label={msg`回覆留言 ${thread.number}`} placeholder={uiText("回覆")} sendLabel={uiText("送出回覆")} value={reply} onChange={setReply}
      onSend={async (body, requestId) => { await edits.comment({ threadId: id, body, requestId }); setReply('') }}/>}
    <FailureLine failure={edits.failure(`thread:${id}`)}/>
  </section>
}

function Message({ body, at, posted, agent, repost }: { body: string; at: number; posted?: boolean; agent: string | null; repost: (() => Promise<void>) | null }) {
  useUiLocale()
  const [failure, setFailure] = useState<WriteFailure | null>(null)
  const again = () => { setFailure(null); repost?.().catch(error => setFailure({ message: failureText(error), retry: again })) }
  return <li>
    <small><b>{agent ?? uiText('你')}</b><time>{formatDecisionTime(at)}</time>
      {posted === true && <span>{uiText("已送進對話")}</span>}
      {posted === false && <span className="bk-unposted">{uiText("沒有送進對話")}</span>}
      {posted === false && repost && <Button type="button" className="bk-small-btn" onClick={again}><RotateCw size={14} aria-hidden="true"/>{uiText("再送一次")}</Button>}
    </small>
    <p>{body}</p>
    <FailureLine failure={failure}/>
  </li>
}

/** The note composer for a comment or a reply. A failed send keeps the words and offers 再試一次 with the same request, so nothing is sent twice. */
function Composer({ label, placeholder, sendLabel, value, onChange, onSend, before, autoFocus = false }: {
  label: string; placeholder: string; sendLabel: string; value: string; onChange: (value: string) => void; onSend: (body: string, requestId: string) => Promise<void>; before?: ReactNode; autoFocus?: boolean
}) {
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<WriteFailure | null>(null)
  const request = useRef(crypto.randomUUID())
  const send = async () => {
    if (sending || !value.trim()) return
    setSending(true); setFailure(null)
    try {
      await onSend(value, request.current)
      request.current = crypto.randomUUID()
    } catch (error) {
      setFailure({ message: failureText(error), retry: () => { void send() } })
    } finally { setSending(false) }
  }
  // A mouse user types at once; on a touch screen the keyboard waits for a tap in the field.
  const focus = autoFocus && typeof matchMedia === 'function' && !matchMedia('(pointer: coarse)').matches
  return <NoteComposer className="bk-composer" label={label} placeholder={placeholder} sendLabel={sendLabel} value={value} autoFocus={focus} disabled={sending} before={before}
    onChange={next => { onChange(next); request.current = crypto.randomUUID() }} onSubmit={() => void send()} after={<FailureLine failure={failure}/>}/>
}

// ---- the list, a block's comments, the page bar --------------------------------------------

/** A block's comments on the block as a whole: their count at its corner opens them. */
export function BlockNote({ path }: { path: string }) {
  useUiLocale()
  const { edits, detail, surface } = useBlocksEnv()
  const feedback = useFeedback(edits)
  const ids = openThreads(detail, edits).filter(thread => { const placed = feedback.placements.get(thread.id); return placed?.kind === 'block' && placed.block === path }).map(thread => thread.id)
  if (!ids.length) return null
  return <Pressable type="button" className="bk-block-note" aria-label={msg`${ids.length} 則留言`} onClick={event => {
    const page = event.currentTarget.closest('.bk-page')
    if (page) feedback.set({ pop: { surface, kind: 'threads', ids, at: boxIn(page.getBoundingClientRect(), event.currentTarget.getBoundingClientRect()) } })
  }}><MessageSquare size={14} aria-hidden="true"/>{ids.length}</Pressable>
}

/** Every open comment: where it is and its first words. One on words or a block opens there; one on the page, or whose words are gone, opens here. */
export function CommentList({ page }: { page: RefObject<HTMLElement | null> }) {
  useUiLocale()
  const { edits, detail, surface } = useBlocksEnv()
  const feedback = useFeedback(edits)
  const [here, setHere] = useState<string | null>(null)
  const pageKey = anchorKey({ pageId: BLOCKS_PAGE, blockId: null, shape: { kind: 'page' } })
  if (!feedback.listOpen) return null
  const threads = openThreads(detail, edits)
  const go = (thread: CanvasThread) => {
    const placed = feedback.placements.get(thread.id), element = page.current
    const at = placed?.kind === 'text' ? element?.querySelector(`.bk-field[data-path="${attr(placed.path)}"]`) : placedBlock(placed) !== null ? element?.querySelector(`.bk-block[data-path="${attr(placedBlock(placed)!)}"]`) : null
    if (!at || !element) { setHere(here === thread.id ? null : thread.id); return }
    at.scrollIntoView?.({ block: 'center' })
    const range = placed?.kind === 'text' ? rangeOf(at, placed.start, placed.end) : null
    feedback.set({ pop: { surface, kind: 'threads', ids: [thread.id], at: boxIn(element.getBoundingClientRect(), rectOf(range) ?? at.getBoundingClientRect()) } })
  }
  return <section className="bk-comment-list" aria-label={uiText("留言")}>
    {threads.length > 0 && <ol>{threads.map(thread => {
      const placed = feedback.placements.get(thread.id), quote = quoteOf(thread.anchor), first = thread.messages[0]
      return <li key={thread.id}>
        <Pressable type="button" className="bk-comment-row" aria-expanded={here === thread.id || undefined} onClick={() => go(thread)}>
          <small>{placed?.kind === 'detached' ? uiText('原文已改') : whereOf(detail, placed, thread.anchor)}{thread.messages.length > 1 && msg` · ${thread.messages.length - 1} 則回覆`}</small>
          {quote && <q>{quote}</q>}
          {first && <span>{first.body}</span>}
        </Pressable>
        {here === thread.id && <ThreadCard id={thread.id} thread={thread}/>}
      </li>
    })}</ol>}
    <Composer label={LABEL.page} placeholder={LABEL.page} sendLabel={uiText("送給 agent")} value={feedback.draft(pageKey)} onChange={value => feedback.type(pageKey, value)}
      onSend={async (body, requestId) => { const result = await edits.comment({ anchor: { pageId: BLOCKS_PAGE, blockId: null, shape: { kind: 'page' } }, rev: detail.canvas.rev, body, requestId }); feedback.type(pageKey, ''); setHere(result.threadId) }}/>
  </section>
}

/** In the page bar: the person's text edits to hand to the agent (交給 agent), and 留言 N, which opens the list. */
export function PageBarFeedback({ edits, detail }: { edits: PageEdits; detail: CanvasDetail }) {
  useUiLocale()
  const feedback: PageFeedback = useFeedback(edits)
  const count = openThreads(detail, edits).length, handover = edits.textHandover()
  return <>
    {handover > 0 ? <>
      <span className="bk-dg-changes">{uiText("你改了")} {handover} {uiText("處文字")}</span>
      <Button type="button" className="bk-primary bk-small-btn" disabled={edits.textSending} onClick={() => void edits.sendText()}>{uiText("交給 agent")}</Button>
    </> : edits.textSent && <span className="bk-dg-sent" role="status">{uiText("已交給 agent")}</span>}
    <Button type="button" className="task-page-full-button" aria-pressed={feedback.listOpen} onClick={() => feedback.set({ listOpen: !feedback.listOpen })}>
      <MessageSquare size={14} aria-hidden="true"/>{count ? msg`留言 ${count}` : uiText('留言')}
    </Button>
  </>
}

/** At the top of the page: a text handover that failed, and words typed into a field the agent has since removed (kept to copy, or 捨棄). */
export function TextHandoverFailure() {
  useUiLocale()
  const { edits, detail } = useBlocksEnv()
  useFeedback(edits)
  const doc = detail.doc.blocks
  const lost = doc ? edits.textSessions().filter(([path, session]) => session.conflict?.current === null && !textFieldAt(doc, path)) : []
  return <>
    <FailureLine failure={edits.textFailure}/>
    {lost.map(([path, session]) => <div key={path} className="bk-failure" role="alert">
      <span>{uiText("這一段已經不在頁面上了，你寫的還在這裡：")}</span>
      <q>{session.text}</q>
      <Button type="button" className="bk-small-btn" onClick={() => edits.takeTheirs(path)}>{uiText("捨棄")}</Button>
    </div>)}
  </>
}
