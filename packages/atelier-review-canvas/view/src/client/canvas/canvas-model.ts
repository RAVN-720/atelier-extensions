import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import type { CanvasAnchor, CanvasBlock, CanvasDetail, CanvasDoc, CanvasImage, CanvasItem, CanvasItemState, CanvasMessage, CanvasPage, CanvasRect, CanvasSection, CanvasShape, CanvasThread } from '../../shared/contracts/canvas'
import { isMentionOnly } from '../../shared/owner-mentions'
import { anchorAt, anchorExists, canvasPlace, ownText, pageWith, subjectId } from '../../shared/canvas-doc'

/** Pure rules of the review canvas screens: pending writes over confirmed data, rounds, counts. */

/** The daemon takes this much in one message. */
export const MAX_BODY = 4000
export const tooLong = (text: string) => text.trim().length > MAX_BODY

// ---- drafts ----------------------------------------------------------------

export type DraftTarget =
  /** `image` is the picture the mark was drawn on: what the crop is made of, whatever is published since. */
  | { kind: 'new'; anchor: CanvasAnchor; anchorRev: number; image: CanvasImage | null }
  | { kind: 'reply'; threadId: string }
  /** `expected` is the text the edit started from. */
  | { kind: 'edit'; threadId: string; messageId: string; expected: string }
  | { kind: 'reopen'; threadId: string; itemId: string }
/**
 * Text being typed, one per slot: a page's composer, a section's, or an item's 還要改. What it
 * becomes is named after its `id`, so the same draft posted by two windows is one
 * message. `live` = typed since this screen opened; only that is included when explicitly deciding.
 */
export interface CanvasDraft { id: string; slot: string; target: DraftTarget; text: string; live: boolean }
// The reply composer starts with an addressee before the user writes anything.
export function hasDraftBody(draft: Pick<CanvasDraft, 'target' | 'text'>): boolean {
  return !!draft.text.trim() && (draft.target.kind !== 'reply' || !isMentionOnly(draft.text))
}
const PAGE = 'page:', SECTION = '#'
/** The composer of a page, or of one section on it: each keeps its own words. */
export const pageSlot = (pageId: string, sectionId: string | null = null) => `${PAGE}${pageId}${sectionId ? `${SECTION}${sectionId}` : ''}`
export const reopenSlot = (itemId: string) => `reopen:${itemId}`
/** Where a stored draft waits when its slot is already written in. */
export const asideSlot = (draft: CanvasDraft) => `${draft.slot.split('\n')[0]}\n${draft.id}`
export const slotPage = (slot: string) => slot.startsWith(PAGE) ? slot.slice(PAGE.length).split('\n')[0].split(SECTION)[0] : ''
export const slotSection = (slot: string): string | null => slot.startsWith(PAGE) ? slot.split('\n')[0].split(SECTION)[1] ?? null : null

// ---- pending writes ---------------------------------------------------------

type Words =
  | { kind: 'choose'; threadId: string; messageId: string; body: string; proposalId: string; optionIds: string[]; canvasVersion: number; canvasRevisions: Record<string, number>; canvasItems: string[] }
  | { kind: 'restoreEdit'; threadId: string; messageId: string; editId: string; expectedVersion: number; body: string }
  | { kind: 'outcome'; threadId: string; messageId: string; outcomeId: string; body: string }
  | { kind: 'comment'; threadId: string; messageId: string; itemId: string; anchor: CanvasAnchor; anchorRev: number; image: CanvasImage | null; number: number; body: string }
  | { kind: 'reply'; threadId: string; messageId: string; itemId: string | null; body: string }
  | { kind: 'edit'; threadId: string; messageId: string; body: string; expected: string }
  | { kind: 'reopen'; threadId: string; itemId: string; messageId: string; newItemId: string; body: string }
type Act =
  | { kind: 'remove'; threadId: string }
  | { kind: 'drop' | 'restore' | 'verify'; threadId: string; itemId: string }
export type CanvasWrite = Words | Act
interface Progress {
  key: string
  /** sending: not answered. failed: refused, or the answer never came. acked: accepted, not read back yet. */
  state: 'sending' | 'failed' | 'acked'
  error: string
  /** The daemon answered no: repeating it unchanged would be answered the same. */
  refused: boolean
  code: string
  at: number
  /** Reads started after this saw the write. */
  ackSeq: number
  /** The page the words were written on. */
  pageId: string
  /** Every wording that was sent: what may have arrived although the answer did not. */
  tried: string[]
  cropPath?: string | null
  /** Words given up here: taking them back is repeated until a read shows them gone. */
  giveUp?: boolean
  /** The old report viewer's comment this one came from; cleared there once it has arrived. */
  local?: { id: string; text: string }
}
export type WordOp = Words & Progress
export type CanvasOp = CanvasWrite & Progress

/** Writes that carry the user's words. */
export const hasWords = (op: CanvasOp): op is WordOp => 'body' in op
/** Refused where it was said, and it would be again: only a comment of its own can still carry it. */
export const needsOwnComment = (op: WordOp) => op.refused && op.kind !== 'choose' && op.kind !== 'outcome' && op.kind !== 'restoreEdit' && op.kind !== 'comment' && !['canvas_message_changed', 'canvas_off', 'canvas_missing', 'canvas_id_conflict'].includes(op.code)
/** The item a write made, so its row can be told from one the daemon has. */
export const madeItem = (op: CanvasOp): string | null => op.kind === 'comment' || op.kind === 'reply' ? op.itemId : op.kind === 'reopen' ? op.newItemId : null

/** Words of the user that the daemon does not have: the only list that decides whether something is unsent. */
export interface Unsent { key: string; canvasId: string; pageId: string; text: string; error: string; op: WordOp | null; draft: CanvasDraft | null }
export function unsentWords(canvasId: string, ops: readonly CanvasOp[], drafts: readonly CanvasDraft[]): Unsent[] {
  return [
    ...ops.flatMap(op => hasWords(op) && (op.state !== 'acked' || (op.kind === 'choose' || op.kind === 'outcome' || op.kind === 'restoreEdit')) ? [{ key: op.key, canvasId, pageId: op.pageId, text: op.body, error: op.error, op, draft: null }] : []),
    ...drafts.flatMap(draft => hasDraftBody(draft) ? [{ key: draftKey(draft), canvasId, pageId: slotPage(draft.slot), text: draft.text, error: '', op: null, draft }] : [])
  ]
}
/** A draft as it read when it was listed: other words are another entry. */
export const draftKey = (draft: CanvasDraft) => `${draft.slot}\n${draft.text}`

const VERB: Partial<Record<CanvasWrite['kind'], CanvasItemState>> = { drop: 'dropped', restore: 'open', verify: 'verified' }

function applyWrite(threads: CanvasThread[], op: CanvasOp, p2: boolean): CanvasThread[] {
  const message = (id: string, threadId: string, body: string): CanvasMessage => ({ id, threadId, author: { kind: 'user' }, body, createdAt: op.at, editedAt: null })
  const item = (id: string, threadId: string, messageId: string, body: string): CanvasItem =>
    ({ id, threadId, messageId, text: body, state: 'open', sentVisitId: null, result: null, resultRecordId: null, createdAt: op.at, updatedAt: op.at })
  const patch = (change: (thread: CanvasThread) => CanvasThread) => threads.map(thread => thread.id === op.threadId ? change(thread) : thread)
  switch (op.kind) {
    case 'choose': case 'outcome': case 'restoreEdit': return threads
    case 'comment':
      if (threads.some(thread => thread.id === op.threadId)) return threads
      return [...threads, { id: op.threadId, number: op.number, anchor: op.anchor, anchorRev: op.anchorRev, crop: op.image, createdAt: op.at,
        messages: [message(op.messageId, op.threadId, op.body)], items: [item(op.itemId, op.threadId, op.messageId, op.body)] }]
    case 'reply':
    case 'reopen': {
      const newItem = madeItem(op)
      return patch(thread => thread.messages.some(entry => entry.id === op.messageId) ? thread : {
        ...thread,
        messages: [...thread.messages, message(op.messageId, thread.id, op.body)],
        items: [...thread.items.map(entry => op.kind === 'reopen' && entry.id === op.itemId ? { ...entry, state: 'reopened' as const } : entry),
          ...(newItem ? [item(newItem, thread.id, op.messageId, op.body)] : [])]
      })
    }
    case 'edit':
      return patch(thread => {
        const old = thread.messages.find(entry => entry.id === op.messageId)
        if (!old) return thread
        if (editBecomesReply(thread, old)) return { ...thread, messages: [...thread.messages, message(`edit:${op.key}`, thread.id, op.body)] }
        return { ...thread,
          messages: thread.messages.map(entry => entry === old ? { ...entry, body: op.body } : entry),
          items: thread.items.map(entry => entry.state === 'open' && (entry.messageId !== undefined ? entry.messageId === old.id : !p2 && entry.text === old.body) ? { ...entry, text: op.body } : entry) }
      })
    case 'remove': return threads.filter(thread => thread.id !== op.threadId)
    case 'drop': case 'restore': case 'verify': {
      const state = VERB[op.kind]!
      return patch(thread => ({ ...thread, items: thread.items.map(entry => entry.id === op.itemId ? { ...entry, state, handledByAgent: undefined } : entry) }))
    }
  }
}

const STATES: CanvasItemState[] = ['open', 'sent', 'done', 'not_done', 'verified', 'reopened', 'dropped']
export function itemCounts(threads: CanvasThread[]): Record<CanvasItemState, number> & { unread: number } {
  const counts = Object.fromEntries(STATES.map(state => [state, 0])) as Record<CanvasItemState, number>
  for (const thread of threads) for (const item of thread.items) if (!item.handledByAgent) counts[item.state]++
  return { ...counts, unread: threads.reduce((n, thread) => n + unreadReplies(thread), 0) }
}

/** The confirmed canvas with this device's pending writes on top. A refused rewording leaves the daemon's text in view. */
export function projectDetail(confirmed: CanvasDetail, ops: readonly CanvasOp[]): CanvasDetail {
  const threads = ops.filter(op => !(op.kind === 'edit' && op.refused)).reduce((threads, op) => applyWrite(threads, op, !!confirmed.agent), confirmed.threads)
  return threads === confirmed.threads ? confirmed : { ...confirmed, threads, canvas: { ...confirmed.canvas, counts: itemCounts(threads) } }
}

/**
 * What a read says about a pending write. Words are done when the daemon holds
 * exactly them; a wording sent earlier that arrived meanwhile leaves an edit of
 * it; one that someone else reworded since is done, unless it was changed here too.
 * `waiting`: an earlier write to the same message has no answer yet, so what is stored may still change under this one.
 */
export function reconcile(op: CanvasOp, detail: CanvasDetail, readSeq: number, waiting = false): 'keep' | 'done' | 'resend' | { edit: string; refused: boolean } {
  if (op.kind === 'choose') return detail.selections?.some(selection => selection.id === op.key) ? 'done' : 'keep'
  if (op.kind === 'restoreEdit') return detail.edits?.some(edit => edit.id === op.editId && edit.restoredBy === op.key) ? 'done' : 'keep'
  if (op.kind === 'outcome') {
    const thread = detail.threads.find(thread => thread.id === op.threadId)
    // An acknowledged choice followed by a confirmed thread deletion has nothing left to carry.
    if (!thread && op.state === 'acked' && readSeq > op.ackSeq) return 'done'
    const result = thread?.messages.find(message => message.id === op.messageId)?.results?.find(result => result.id === op.outcomeId)
    return (op.body === '一併處理' ? result?.relatedResolution : result?.resolution === op.body) ? 'done' : 'keep'
  }
  if (op.state === 'acked') {
    if (readSeq <= op.ackSeq) return 'keep'
    // Its comment was still on its way when it was taken back.
    return op.kind === 'remove' && detail.threads.some(thread => thread.id === op.threadId) ? 'resend' : 'done'
  }
  if (op.kind === 'remove' && op.giveUp && op.state === 'failed') return detail.threads.some(thread => thread.id === op.threadId) ? 'resend' : 'done'
  if (!hasWords(op)) return 'keep'
  const thread = detail.threads.find(thread => thread.id === op.threadId)
  const stored = thread?.messages.find(message => message.id === op.messageId)
  if (!stored) return 'keep'
  // Another thing said under this id: these words were never there.
  if (op.code === 'canvas_id_conflict' && stored.body !== op.body && op.tried.every(body => body === op.body)) return 'keep'
  if (stored.body === op.body) return op.kind === 'edit' && (waiting || (op.tried.length > 0 && !op.tried.includes(op.body))) ? 'keep' : 'done'
  if (op.kind === 'edit') {
    const latest = thread!.messages.filter(message => message.author.kind === 'user').at(-1)
    return !waiting && editBecomesReply(thread!, stored) && latest?.id !== stored.id && latest?.body === op.body ? 'done' : 'keep'
  }
  if (op.tried.includes(stored.body)) return { edit: stored.body, refused: false }
  return op.tried.some(body => body !== op.body) ? { edit: stored.body, refused: true } : 'done'
}

// ---- pages ------------------------------------------------------------------

/** A page that left this revision but still has comments on it. */
export const GONE_PAGE = 'gone'
export const pageOf = (doc: CanvasDoc, id: string): CanvasPage | null => doc.pages.find(page => page.id === id) ?? null
/** The one the others on a page or section lead up to: its newest picture, else its last words. */
export const mainBlock = (page: { blocks: CanvasBlock[] } | null) => page ? [...page.blocks].reverse().find(block => block.image) ?? page.blocks.at(-1) ?? null : null
export const pageImage = (page: { blocks: CanvasBlock[] } | null) => mainBlock(page)?.image ?? null
/** A page that holds one thing looks and reads as if it were that thing. */
export const onlySection = (page: CanvasPage | null): CanvasSection | null => page?.sections?.length === 1 ? page.sections[0] : null
/** Several things the agent put together: a list to read. */
export const isList = (page: CanvasPage | null) => (page?.sections?.length ?? 0) > 1
/** A comment on the page as a whole. */
export const wholePage = (page: CanvasPage): CanvasAnchor => ({ pageId: page.id, blockId: onlySection(page)?.id ?? null, shape: { kind: 'page' } })
export const sectionAnchor = (pageId: string, sectionId: string): CanvasAnchor => ({ pageId, blockId: sectionId, shape: { kind: 'page' } })
/** What a page says where its pictures do not: in order, nothing twice. */
export function pageLines(page: CanvasPage): string[] {
  const one = onlySection(page)
  return page.sections && !one ? page.sections.map(section => section.title)
    : [one ? ownText(page.title, one.title) : '', ...(one ?? page).blocks.map(block => ownText(one?.title ?? page.title, block.text)), (one ?? page).reason ?? ''].filter(Boolean)
}
/** The picture a mark on this place is drawn on. */
export function anchorImage(doc: CanvasDoc, anchor: CanvasAnchor): CanvasImage | null {
  const place = canvasPlace(doc, anchor)
  // Of several things no picture stands for the whole page.
  return !place ? null : place.block ? place.block.image ?? null : place.section ? pageImage(place.section) : !anchorExists(doc, anchor) || isList(place.page) ? null : pageImage(place.page)
}
/** The same place in this revision; its page when the block left, the first page when that left too. */
export function relocate(doc: CanvasDoc, anchor: CanvasAnchor): CanvasAnchor {
  const place = canvasPlace(doc, anchor)
  if (!place) return pageAnchor(pageWith(doc, anchor.pageId)?.id ?? doc.pages[0]?.id ?? anchor.pageId)
  const at = anchorAt(place, anchor.shape)
  return at.pageId === anchor.pageId && at.blockId === anchor.blockId ? anchor : at
}
/** Threads on this page; for GONE_PAGE, those whose page is not in this revision. */
export function pageThreads(doc: CanvasDoc, threads: CanvasThread[], pageId: string): CanvasThread[] {
  const here = (thread: CanvasThread) => (canvasPlace(doc, thread.anchor)?.page.id ?? GONE_PAGE) === pageId
  return threads.filter(here).sort((a, b) => a.number - b.number)
}
export const openItems = (threads: CanvasThread[]) => threads.reduce((total, thread) => total + thread.items.filter(item => item.state === 'open').length, 0)
/** Threads on this section, of the page's. */
export const sectionThreads = (doc: CanvasDoc, threads: CanvasThread[], sectionId: string) => threads.filter(thread => canvasPlace(doc, thread.anchor)?.section?.id === sectionId)
/** Belongs to what is on screen now; the rest is an earlier round's history. */
export const isCurrent = (thread: CanvasThread, rev: number) => thread.anchorRev === rev || thread.items.some(item => item.state === 'open' || item.state === 'dropped')
/** Changed after the user last looked at it. */
export const updatedPages = (detail: Pick<CanvasDetail, 'changedPages' | 'seen' | 'canvas'>) =>
  detail.changedPages.filter(id => detail.seen[id] !== undefined && detail.seen[id] < detail.canvas.rev)

type Placing = Pick<CanvasDetail, 'canvas' | 'changedPages' | 'changedThings' | 'doc'>
export type ThreadMark = { id: string; number: number; shape: CanvasShape }
/** Its place still holds: drawn on this revision, or on the one before with the page unchanged. Otherwise its crop shows where it was. */
export const isPlaced = (thread: CanvasThread, detail: Placing) => thread.anchorRev === detail.canvas.rev
  || (thread.anchorRev === detail.canvas.rev - 1 && !(detail.changedThings?.includes(subjectId(thread.anchor)) ?? detail.changedPages.includes(thread.anchor.pageId)))
/** What is drawn on one block; a thread whose place is gone is not. */
export const blockMarks = (threads: CanvasThread[], blockId: string, detail: Placing): ThreadMark[] =>
  threads.filter(thread => canvasPlace(detail.doc, thread.anchor)?.block?.id === blockId && isCurrent(thread, detail.canvas.rev) && isPlaced(thread, detail)).map(thread => ({ id: thread.id, number: thread.number, shape: thread.anchor.shape }))

// ---- threads ----------------------------------------------------------------

export const ITEM_LABEL: Record<CanvasItemState, string> = { open: '', get sent() { return uiText('已送出') }, get done() { return uiText('已改') }, get not_done() { return uiText('沒做到') }, get verified() { return uiText('可以') }, get reopened() { return uiText('還要改') }, get dropped() { return uiText('已拿掉') } }
export const openItem = (thread: CanvasThread) => thread.items.find(item => item.state === 'open') ?? null
export const lastItem = (thread: CanvasThread) => thread.items.at(-1) ?? null
/** Legacy dropped is also the wire fallback for an original request consumed by an agent. */
export const withdrawn = (item: CanvasItem | null) => item?.state === 'dropped' && !item.handledByAgent
/** Nothing of it was sent, so it can be taken back whole. */
export const removable = (thread: CanvasThread) => thread.items.every(item => item.state === 'open' || item.state === 'dropped')
/** Answers the user has not opened yet; none from a daemon that keeps no marks. */
export function unreadReplies(thread: CanvasThread): number {
  const seenAt = thread.seenAt
  return seenAt === undefined ? 0 : thread.messages.filter(message => message.author.kind !== 'user' && message.createdAt > seenAt).length
}
/** Once an agent started answering, the old wording stays visible and the change is another message. */
export function editBecomesReply(thread: CanvasThread, message: CanvasMessage): boolean {
  return thread.messages.some(entry => entry.author.kind === 'agent' && entry.createdAt >= message.createdAt)
    || (!!thread.agent && thread.agent.status !== 'queued')
}
/** A message can be reworded while its item waits; agent conversations keep the original. */
export function editable(thread: CanvasThread, message: CanvasMessage): boolean {
  if (message.author.kind !== 'user') return false
  if (editBecomesReply(thread, message)) return true
  const open = openItem(thread)
  return !!open && message.createdAt >= open.createdAt
}

/** The write a draft turns into; null when it says nothing new, or more than one message holds. */
export function writeOf(draft: CanvasDraft, detail: CanvasDetail, number: number): CanvasWrite | null {
  const body = draft.text.trim()
  if (!hasDraftBody(draft) || tooLong(body)) return null
  const { target } = draft, messageId = `${draft.id}-message`, itemId = `${draft.id}-item`
  const comment = (anchor: CanvasAnchor, anchorRev: number, image: CanvasImage | null): CanvasWrite =>
    ({ kind: 'comment', threadId: draft.id, messageId, itemId, anchor, anchorRev, image, number, body })
  if (target.kind === 'new') return comment(target.anchor, target.anchorRev, target.image)
  const thread = detail.threads.find(entry => entry.id === target.threadId)
  // Words about a thread that has been taken back stay as a comment on their page.
  if (!thread) { const page = slotPage(draft.slot), section = slotSection(draft.slot), anchor = relocate(detail.doc, section ? sectionAnchor(page, section) : pageAnchor(page)); return comment(anchor, detail.canvas.rev, anchorImage(detail.doc, anchor)) }
  if (target.kind === 'edit') {
    return thread.messages.some(message => message.id === target.messageId && message.body === body) ? null
      : { kind: 'edit', threadId: thread.id, messageId: target.messageId, body, expected: target.expected }
  }
  // Going on about something the last round handled says it is not right yet.
  const item = target.kind === 'reopen' ? thread.items.find(entry => entry.id === target.itemId) ?? null : openItem(thread) ? null : lastItem(thread)
  if (item && answerable(item, detail.canvas.decisionVisitId)) return { kind: 'reopen', threadId: thread.id, itemId: item.id, messageId, newItemId: itemId, body }
  return { kind: 'reply', threadId: thread.id, messageId, itemId: detail.agent || !openItem(thread) ? itemId : null, body }
}

// ---- rounds -----------------------------------------------------------------

/** The human visits the canvas has been shown in, oldest first. */
function visitsOf(detail: Pick<CanvasDetail, 'revisions'>, rev = Infinity): Array<string | number> {
  const visits: Array<string | number> = []
  for (const revision of [...detail.revisions].sort((a, b) => a.rev - b.rev)) {
    const key = revision.visitId ?? revision.rev
    if (revision.rev <= rev && !visits.includes(key)) visits.push(key)
  }
  return visits
}
/** 第 N 輪, up to this revision. */
export const roundOf = (detail: Pick<CanvasDetail, 'revisions'>, rev: number): number => Math.max(1, visitsOf(detail, rev).length)

/** `section`: the thing it is about, while the agent has it on a page with others. */
export interface RoundItem { item: CanvasItem; thread: CanvasThread; page: CanvasPage | null; section: CanvasSection | null }
const WAITING: CanvasItemState[] = ['sent', 'done', 'not_done']
/** Only the user still has to say whether it is right. */
export const isWaiting = (item: CanvasItem) => WAITING.includes(item.state)
/** 可以 and 還要改 apply once the stage reported it, or once a later decision waits on it. */
export const answerable = (item: CanvasItem, decisionVisitId: string | null) => item.state === 'done' || item.state === 'not_done'
  || (item.state === 'sent' && decisionVisitId !== null && decisionVisitId !== item.sentVisitId)
/** 上一輪的意見: what the last decision sent, plus anything older still unanswered. */
export function roundItems(detail: Pick<CanvasDetail, 'threads' | 'doc' | 'revisions'>): RoundItem[] {
  const sent = detail.threads.flatMap(thread => thread.items.filter(item => item.sentVisitId).map(item => {
    const place = canvasPlace(detail.doc, thread.anchor)
    return { item, thread, page: place?.page ?? null, section: place?.section ?? null }
  }))
  // By the visit that sent them, not by when they were written: one put back goes with a later round.
  const visits = visitsOf(detail), rank = (item: CanvasItem) => visits.indexOf(item.sentVisitId!)
  const last = Math.max(...sent.map(({ item }) => rank(item)))
  return sent.filter(({ item }) => rank(item) === last || isWaiting(item))
    .sort((a, b) => a.thread.number - b.thread.number || a.item.createdAt - b.item.createdAt)
}
/** Opening lands on the round view while something in it waits for the user, in the visit after the one that sent it. */
export const roundWaits = (detail: CanvasDetail) => roundItems(detail).some(({ item }) => isWaiting(item) && item.sentVisitId !== detail.canvas.decisionVisitId)

// ---- geometry ---------------------------------------------------------------

const unit = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
export function rectOf(a: { x: number; y: number }, b: { x: number; y: number }): CanvasRect {
  const x = unit(Math.min(a.x, b.x)), y = unit(Math.min(a.y, b.y))
  return { x, y, w: unit(Math.max(a.x, b.x)) - x, h: unit(Math.max(a.y, b.y)) - y }
}
export const inside = (rect: CanvasRect, at: { x: number; y: number }) => at.x >= rect.x && at.x <= rect.x + rect.w && at.y >= rect.y && at.y <= rect.y + rect.h
export function pinAt(shape: CanvasShape): { x: number; y: number } | null {
  return shape.kind === 'region' ? { x: shape.rect.x, y: shape.rect.y } : shape.kind === 'point' ? { x: shape.x, y: shape.y } : null
}
export const isPageAnchor = (anchor: CanvasAnchor) => anchor.shape.kind === 'page'
/** On one thing of a page that holds several. */
export const isSectionAnchor = (anchor: CanvasAnchor) => isPageAnchor(anchor) && anchor.blockId !== null
export const pageAnchor = (pageId: string): CanvasAnchor => ({ pageId, blockId: null, shape: { kind: 'page' } })
