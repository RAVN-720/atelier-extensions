import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { List, ListItem } from '../../../../../../../view-ui/Layout'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bot, ChevronDown, ChevronLeft, ChevronRight, MessageCirclePlus, Pencil, RotateCcw, Trash2, X } from 'lucide-react'
import type { CanvasDetail, CanvasMessage, CanvasThread } from '../../../shared/contracts/canvas'
import { formatDecisionTime, textLang } from '../../../shared/stage-decision'
import { editable, hasDraftBody, isCurrent, isList, isPageAnchor, isPlaced, isSectionAnchor, ITEM_LABEL, lastItem, MAX_BODY, openItem, pageThreads, removable, tooLong, unreadReplies, unsentWords, withdrawn, type CanvasDraft, type CanvasOp } from '../../canvas/canvas-model'
import type { CanvasStore } from '../../canvas/canvas-store'
import { useCanvasImage } from '../../canvas/canvas-images'
import { NoteComposer } from '../NoteComposer'
import { anchorExists, canvasPlace } from '../../../shared/canvas-doc'
import { UnsentActions } from './UnsentWords'
import { CanvasAgentMessage, CanvasAgentStatus, CanvasMessageText } from './CanvasAgent'
import { useOwners } from '../../owners/useOwners'
import type { OwnerSummary } from '../../../shared/contracts/owners'
import { parseOwnerMentions } from '../../../shared/owner-mentions'

/** A numbered badge: filled on a shot's pins and the rail, outlined for a whole-screen comment. */
export function PinBadge({ number, screen = false }: { number: number; screen?: boolean }) {
  return <span className="test-report-pin-badge" data-screen={screen || undefined} aria-hidden="true">{number}</span>
}

/** One page's comments: each thread's first words, what is on screen now, then the earlier rounds folded under their count; or one thread opened in full. */
export function CanvasThreads({ store, detail, ops, pageId, activeId, openId, onPick, onOpen, onWrite }: {
  store: CanvasStore
  detail: CanvasDetail
  ops: CanvasOp[]
  pageId: string
  activeId: string | null
  /** The thread read in full, in place of the list. */
  openId: string | null
  onPick: (id: string) => void
  onOpen: (id: string | null) => void
  /** A reply or a rewording was opened in the composer. */
  onWrite: () => void
}) {
  useUiLocale()
  const [historyOpen, setHistoryOpen] = useState(false)
  const all = pageThreads(detail.doc, detail.threads, pageId)
  const opened = openId ? all.find(thread => thread.id === openId) : undefined
  if (opened) return <ThreadDetail key={opened.id} store={store} detail={detail} thread={opened} ops={ops} pageId={pageId} onBack={() => onOpen(null)} onWrite={onWrite}/>
  const current = all.filter(thread => isCurrent(thread, detail.canvas.rev)), history = all.filter(thread => !current.includes(thread))
  const card = (thread: CanvasThread) => <ThreadCard key={thread.id} store={store} detail={detail} thread={thread} ops={ops} active={thread.id === activeId} onPick={onPick} onOpen={onOpen} onWrite={onWrite} pageId={pageId}/>
  return <div className="cv-threads">
    {current.length > 0 && <List ordered className="cv-thread-list">{current.map(card)}</List>}
    {history.length > 0 && <>
      <Pressable type="button" className="cv-history" aria-expanded={historyOpen} onClick={() => setHistoryOpen(value => !value)}><ChevronDown size={15} aria-hidden="true"/>{uiText("之前的")} {history.length} {uiText("則")}</Pressable>
      {historyOpen && <List ordered className="cv-thread-list">{history.map(card)}</List>}
    </>}
  </div>
}

/** What a reply to the thread starts with, or null while it takes none (taken back, or its first words never arrived). */
export function replyStart(thread: CanvasThread, canvasId: string, ops: CanvasOp[]): string | null {
  const unposted = unsentWords(canvasId, ops, []).some(word => word.op!.state === 'failed' && word.op!.threadId === thread.id && word.op!.kind === 'comment')
  if (unposted || withdrawn(openItem(thread) ?? lastItem(thread))) return null
  if (thread.autoReply?.length) return `${thread.autoReply.map(handle => `@${handle}`).join(' ')} `
  const responder = [...thread.messages].reverse().find(entry => entry.author.kind === 'agent')?.author.handle
  return responder ? `@${responder} ` : thread.agent || thread.messages.some(entry => entry.author.kind === 'agent') ? '@agent ' : ''
}

/** What a card and an opened thread share: where it is, how it stands, and what can be done to it. */
function threadParts(store: CanvasStore, detail: CanvasDetail, thread: CanvasThread, ops: CanvasOp[], pageId: string, onWrite: () => void) {
  const canvasId = detail.canvas.id
  const state = store.get(), failed = unsentWords(canvasId, ops, []).filter(word => word.op!.state === 'failed' && word.op!.threadId === thread.id)
  const item = openItem(thread) ?? lastItem(thread)
  const message = [...thread.messages].reverse().find(entry => editable(thread, entry))
  // A place that is not in this revision, or on a page that changed, shows the picture it was drawn on.
  const marked = thread.anchor.blockId !== null && !isSectionAnchor(thread.anchor)
  const lost = !anchorExists(detail.doc, thread.anchor) || (marked && isCurrent(thread, detail.canvas.rev) && !isPlaced(thread, detail))
  const place = canvasPlace(detail.doc, thread.anchor)
  const write = (target: CanvasDraft['target'], text = '') => { store.startDraft(canvasId, store.pageDraft(detail, pageId).slot, target, text); onWrite() }
  const where = <>
    {place?.section && isList(place.page) && <small className="cv-thread-section" lang={textLang(place.section.title)}>{place.section.title}</small>}
    {lost && thread.crop && <ThreadCrop store={store} canvasId={canvasId} thread={thread}/>}
  </>
  const standing = <>
    <CanvasAgentStatus store={store} thread={thread}/>
    {item && !item.handledByAgent && item.state !== 'open' && item.result && <p className="cv-state" data-state={item.state}>{item.result}</p>}
    {failed.map(word => <div key={word.key} className="cv-failed" role="alert">{word.op!.refused && word.op!.kind === 'edit' && <p lang={textLang(word.text)}>{word.text}</p>}{word.error}
      <UnsentActions store={store} state={state} word={word}/></div>)}
  </>
  const chip = item && !item.handledByAgent && item.state !== 'open' ? <span className="cv-chip" data-state={item.state}>{ITEM_LABEL[item.state]}</span> : null
  const actions = (reply: (() => void) | null) => <>
    {item && withdrawn(item) && <Pressable type="button" aria-label={msg`放回意見 ${thread.number}`} title={uiText("放回")} onClick={() => store.write(canvasId, { kind: 'restore', threadId: thread.id, itemId: item.id })}><RotateCcw size={16} aria-hidden="true"/></Pressable>}
    {message && <Pressable type="button" aria-label={msg`編輯意見 ${thread.number}`} title={uiText("編輯")} onClick={() => write({ kind: 'edit', threadId: thread.id, messageId: message.id, expected: message.body }, message.body)}><Pencil size={16} aria-hidden="true"/></Pressable>}
    {reply && <Pressable type="button" aria-label={msg`接著說意見 ${thread.number}`} title={uiText("回覆")} onClick={reply}><MessageCirclePlus size={16} aria-hidden="true"/></Pressable>}
    {removable(thread) && <Pressable type="button" aria-label={msg`刪除意見 ${thread.number}`} title={uiText("刪除")} onClick={event => { event.stopPropagation(); store.write(canvasId, { kind: 'remove', threadId: thread.id }) }}><Trash2 size={16} aria-hidden="true"/></Pressable>}
  </>
  return { item, write, where, standing, chip, actions }
}

/** The list keeps each thread to its first words; replies wait behind the button that opens it. */
function ThreadCard({ store, detail, thread, ops, active, pageId, onPick, onOpen, onWrite }: {
  store: CanvasStore; detail: CanvasDetail; thread: CanvasThread; ops: CanvasOp[]; active: boolean; pageId: string; onPick: (id: string) => void; onOpen: (id: string) => void; onWrite: () => void
}) {
  useUiLocale()
  const { item, where, standing, chip, actions } = threadParts(store, detail, thread, ops, pageId, onWrite)
  const [first, ...replies] = thread.messages
  const unread = unreadReplies(thread), start = replyStart(thread, detail.canvas.id, ops)
  return <ListItem className="cv-thread" data-active={active || undefined} data-state={item?.handledByAgent ? undefined : item?.state} onClick={() => onPick(thread.id)}>
    <MessageAvatar message={first}/>
    <div className="cv-thread-body">
      <MessageHead message={first} number={thread.number} screen={isPageAnchor(thread.anchor)}>{chip}</MessageHead>
      {where}
      {first && <MessageBody store={store} detail={detail} message={first}/>}
      {standing}
      {replies.length > 0 && <Pressable type="button" className="cv-view-thread" data-unread={unread > 0 || undefined} onClick={event => { event.stopPropagation(); onOpen(thread.id) }}>
        <span>{unread > 0 ? msg`查看對話串 · ${unread} 則新回覆` : uiText('查看對話串')}</span>
        <small>{replies.length} {uiText("則回覆")}<ChevronRight size={15} aria-hidden="true"/></small>
      </Pressable>}
    </div>
    <span className="test-report-note-actions">{actions(start === null ? null : () => { onOpen(thread.id); onWrite() })}</span>
  </ListItem>
}

/** One thread in full: its first words, the replies under their count, and a line where the unread ones begin. */
function ThreadDetail({ store, detail, thread, ops, pageId, onBack, onWrite }: {
  store: CanvasStore; detail: CanvasDetail; thread: CanvasThread; ops: CanvasOp[]; pageId: string; onBack: () => void; onWrite: () => void
}) {
  useUiLocale()
  const canvasId = detail.canvas.id
  const { where, standing, chip, actions } = threadParts(store, detail, thread, ops, pageId, onWrite)
  const [first, ...replies] = thread.messages
  // Where the unread replies began when the thread was opened; reading them does not move the line.
  const [since] = useState(thread.seenAt)
  const fresh = since === undefined ? -1 : replies.findIndex(message => message.author.kind !== 'user' && message.createdAt > since)
  const newest = thread.messages.at(-1)?.createdAt
  useEffect(() => { if (newest !== undefined) store.markThreadSeen(canvasId, thread.id, newest) }, [store, canvasId, thread.id, newest])
  const listRef = useRef<HTMLDivElement>(null), backRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    backRef.current?.focus({ preventScroll: true })
    const list = listRef.current
    const line = list?.querySelector<HTMLElement>('.cv-new-line')
    if (!list) return
    // The new answers start a third down, so what they answer stays in sight when it fits; scrolling only this list leaves the sheet where it is.
    list.scrollTop = line ? line.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - list.clientHeight / 3 : list.scrollHeight
  }, [])
  return <div className="cv-thread-open" role="region" aria-label={msg`意見 ${thread.number} 的對話串`}>
    <div className="cv-thread-head">
      <Pressable ref={backRef} type="button" className="cv-back" aria-label={uiText("回到這一頁的意見")} title={uiText("回到這一頁的意見")} onClick={onBack}><ChevronLeft size={18} aria-hidden="true"/></Pressable>
      <h3>{uiText("對話串")}<small>{uiText("第")} {thread.number} {uiText("則 ·")} {canvasPlace(detail.doc, thread.anchor)?.section?.title ?? uiText('這一頁')}</small></h3>
      <span className="test-report-note-actions">{actions(null)}</span>
    </div>
    <div ref={listRef} className="cv-threads"><List ordered className="cv-messages">
      <ListItem className="cv-message" data-state={thread.items.at(-1)?.handledByAgent ? undefined : thread.items.at(-1)?.state}>
        <MessageAvatar message={first}/>
        <div className="cv-thread-body">
          <MessageHead message={first} number={thread.number} screen={isPageAnchor(thread.anchor)}>{chip}</MessageHead>
          {where}
          {first && <MessageBody store={store} detail={detail} message={first}/>}
        </div>
      </ListItem>
      {replies.length > 0 && <ListItem className="cv-rule" role="separator"><span>{replies.length} {uiText("則回覆")}</span></ListItem>}
      {replies.map((message, index) => [
        index === fresh && <ListItem key="new" className="cv-rule cv-new-line" role="separator"><span>{uiText("以下是新回覆")}</span></ListItem>,
        <ListItem key={message.id} className="cv-message">
          <MessageAvatar message={message}/>
          <div className="cv-thread-body"><MessageHead message={message}/><MessageBody store={store} detail={detail} message={message}/></div>
        </ListItem>,
      ])}
    </List>
    <div className="cv-thread-foot">{standing}</div></div>
  </div>
}

const authorName = (message: CanvasMessage | undefined) => !message || message.author.kind === 'user' ? uiText('你') : message.author.name ?? message.author.handle ?? 'agent'

function MessageAvatar({ message }: { message: CanvasMessage | undefined }) {
  useUiLocale()
  return <span className="cv-avatar" data-agent={message?.author.kind === 'agent' || undefined} aria-hidden="true">{message?.author.kind === 'agent' ? <Bot size={16}/> : uiText('你')}</span>
}

function MessageHead({ message, number, screen, children }: { message: CanvasMessage | undefined; number?: number; screen?: boolean; children?: ReactNode }) {
  useUiLocale()
  return <div className="cv-message-head">
    <b lang={textLang(authorName(message))}>{authorName(message)}</b>
    {message?.author.kind === 'agent' && message.author.handle && message.author.handle !== authorName(message) && <span>@{message.author.handle}</span>}
    {number !== undefined && <PinBadge number={number} screen={screen}/>}
    {message && <time>{formatDecisionTime(message.createdAt)}</time>}
    {message?.editedAt && <span>{uiText("（已編輯）")}</span>}
    {children}
  </div>
}

function MessageBody({ store, detail, message }: { store: CanvasStore; detail: CanvasDetail; message: CanvasMessage }) {
  return message.author.kind === 'agent' ? <CanvasAgentMessage store={store} message={message} detail={detail}/>
    : <p lang={textLang(message.body)}><CanvasMessageText store={store} text={message.body}/></p>
}

function ThreadCrop({ store, canvasId, thread }: { store: CanvasStore; canvasId: string; thread: CanvasThread }) {
  useUiLocale()
  const { src } = useCanvasImage(store.client, canvasId, thread.crop, 'preview')
  return src ? <img className="cv-thread-crop" src={src} alt={msg`意見 ${thread.number} 當時的畫面`} draggable={false}/> : null
}

/** The page's one composer. It stays mounted while its target changes, so typing and input methods are never cut off. */
export function CanvasComposer({ store, detail, pageId, sectionId = null, openId = null, inactive, onDone, onPage }: {
  store: CanvasStore; detail: CanvasDetail; pageId: string; sectionId?: string | null; inactive: boolean; onDone: () => void
  /** The thread read in full: a reply to it needs no label of what it answers. */
  openId?: string | null
  /** Back to the page as a whole; what was written for the section stays its own. */
  onPage?: () => void
}) {
  useUiLocale()
  const canvasId = detail.canvas.id
  const { owners } = useOwners(store.client)
  const candidates = useMemo(() => [CANVAS_AGENT, ...(owners ?? []).filter(owner => owner.handle !== 'agent')], [owners])
  const draft = store.pageDraft(detail, pageId, sectionId), { target, slot } = draft
  const section = sectionId ? canvasPlace(detail.doc, { pageId, blockId: sectionId })?.section ?? null : null
  const thread = target.kind === 'new' ? null : detail.threads.find(entry => entry.id === target.threadId) ?? null
  const number = thread?.number ?? store.nextNumber(canvasId)
  const page = target.kind === 'new' && isPageAnchor(target.anchor), whole = page && !section
  const label = target.kind === 'edit' ? msg`修改意見 ${number}` : target.kind === 'reply' ? msg`接著說意見 ${number}` : whole ? uiText('對這一頁留言') : page ? msg`對「${section!.title}」留言` : msg`意見 ${number}`
  const inThread = target.kind === 'reply' && target.threadId === openId
  const placeholder = inThread ? uiText('回覆這個對話串') : target.kind === 'reply' ? uiText('接著說') : whole ? uiText('對這一頁留言') : uiText('要改什麼')
  const mentions = parseOwnerMentions(draft.text)
  const mentionNote = mentions.includes('agent') && detail.agent && !detail.agent.enabled ? detail.agent.reason || uiText('這個畫布尚未開放 agent 回覆')
    : mentions.length && !detail.agent ? uiText('主機尚未提供畫布回覆，這則留言會列為要改') : null
  const cancel = () => { store.clearDraft(canvasId, slot); onPage?.(); onDone() }
  return <NoteComposer client={store.client} className="test-report-composer cv-composer" label={label} placeholder={placeholder} sendLabel={target.kind === 'edit' ? uiText('更新意見') : uiText('加入意見')}
    value={draft.text} mentionOwners={candidates} inactive={inactive} canSubmit={hasDraftBody(draft) && !tooLong(draft.text)} after={<><LengthNote text={draft.text}/>{mentionNote && <p className="note-composer-status">{mentionNote}</p>}</>}
    onChange={text => store.type(canvasId, slot, target, text)}
    dictation={() => text => store.dictate(canvasId, slot, target, text)} onVoice={store.setVoice}
    onEscape={() => { if (hasDraftBody(draft)) onDone(); else cancel() }}
    onSubmit={() => { store.settle(canvasId, slot); onPage?.(); onDone() }}
    before={<>{!mentions.length && (target.kind === 'reply' || target.kind === 'reopen') && !!thread?.autoReply?.length && <span className="note-composer-status">{uiText("會請")} {thread.autoReply.map(handle => `@${handle}`).join('、')} {uiText("回覆")}</span>}{whole || inThread ? null : <span className="cv-target" data-section={section ? true : undefined}>{page ? <b lang={textLang(section!.title)}>{section!.title}</b> : <PinBadge number={number} screen={!!thread && isPageAnchor(thread.anchor)}/>}
      <Pressable type="button" aria-label={uiText("取消")} title={uiText("取消")} onClick={cancel}><X size={14} aria-hidden="true"/></Pressable></span>}</>}/>
}
/** One message holds this much. */
export const LengthNote = ({ text }: { text: string }) => { useUiLocale(); return tooLong(text) ? <p className="note-composer-status" role="alert">{uiText("最多")} {MAX_BODY} {uiText("字，現在")} {text.trim().length} {uiText("字")}</p> : null }

/** Reserved canvas responder; the remaining candidates come from chat's owner source. */
const CANVAS_AGENT: OwnerSummary = { id: 'canvas-agent', handle: 'agent', get name() { return uiText('這個畫布的 agent') }, kind: 'loop', scope: 'loop', status: 'active', loop: '', avatar: null, conversationId: '', running: false, lastMessageAt: null, lastMessagePreview: null, unread: 0 }
