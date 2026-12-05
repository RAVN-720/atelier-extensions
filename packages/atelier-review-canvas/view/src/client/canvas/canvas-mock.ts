import type { CanvasAnchor, CanvasHost, CanvasChooseInput, CanvasListInput, CanvasAssetImage, CanvasChanged, CanvasCommentInput, CanvasDetail, CanvasDoc, CanvasEditMessageInput, CanvasImage, CanvasItem, CanvasItemState, CanvasList, CanvasPage, CanvasReopenInput, CanvasReplyInput, CanvasSummary, CanvasTaskDecision, CanvasThread, TaskPageKind, TaskPageProducer } from '../../shared/contracts/canvas'
import { CallError } from '../transport'
import { agentPage, anchorExists, changedPages, changedThings, pageSeen, sectionOf, seenIds } from '../../shared/canvas-doc'
import { editBecomesReply, itemCounts, MAX_BODY, pageOf } from './canvas-model'

/**
 * The canvas procedures over fixed data, for the browser preview and tests.
 * `src/main/canvas-client.test.ts` runs the same calls against this and the
 * daemon's handlers; a rule that differs there is wrong here.
 */
export interface MockCanvas {
  id: string
  host?: CanvasHost
  selections?: CanvasDetail['selections']
  key: string
  title: string
  /** A task page's kind (docs/task-pages.md); absent = `canvas`, as an older daemon sends it. */
  kind?: TaskPageKind
  /** Tab order; defaults to the first revision's time. */
  createdAt?: number
  producer?: TaskPageProducer
  decisionVisitId: string | null
  docs: CanvasDoc[]
  revisions: CanvasDetail['revisions']
  threads: CanvasThread[]
  seen: Record<string, number>
  agent?: CanvasDetail['agent']
  decisions?: CanvasDetail['decisions']
  edits?: CanvasDetail['edits']
  /** Stored, but its content cannot be read. */
  unreadable?: boolean
}
export interface CanvasMock {
  canvases: MockCanvas[]
  /** ATELIER_REVIEW_CANVAS=off on the host. */
  off: boolean
  /** A publish of the task is waiting or under way. */
  publishing: boolean
  handles: (path: string) => boolean
  call: (path: string, input: unknown) => unknown
  /** `task.completeStage` with `canvasRevisions` and `canvasItems`, as `/mobile/call` answers it. */
  complete: (visitId: string, canvasRevisions: Record<string, number>, canvasItems?: string[]) => { ok: true } | { ok: false; error: string; canvasChanged: CanvasChanged[]; canvasItemsChanged?: true }
  /** A new revision arrives while the decision waits. */
  publish: (canvasId: string, change: (doc: CanvasDoc) => CanvasDoc) => void
}
function versions(canvas: MockCanvas): Record<string, number> {
  let versions: Record<string, number> = {}
  canvas.docs.forEach((doc, index) => {
    versions = Object.fromEntries(doc.pages.map(page => [page.id, versions[page.id]]))
    for (const page of doc.pages) {
    if (JSON.stringify(canvas.docs[index - 1]?.pages.find(entry => entry.id === page.id)) !== JSON.stringify(page)) versions[page.id] = index + 1
  } })
  return versions
}
const MAX_THREADS = 500, MAX_MESSAGES = 200
/** A doc, html or ext page's one body. */
const bodyOf = (doc: CanvasDoc) => JSON.stringify([doc.markdown, doc.html, doc.data])
const refuse = (message: string, code?: string): never => { throw new CallError(message, true, code) }

/** The same things on other pages: these groups first, whatever none of them names on a page of its own. */
export function regroup(doc: CanvasDoc, groups: Array<{ id: string; title: string; items: string[] }>): CanvasDoc {
  const own = doc.pages.flatMap((page): CanvasPage[] => page.sections ? page.sections.map(({ blocks, ...section }) => ({ ...section, blocks: blocks.map(block => ({ ...block, id: block.id.slice(section.id.length + 1) })) })) : [page])
  const named = new Set(groups.flatMap(group => group.items))
  return { ...doc, pages: [...groups.map(group => agentPage(group.id, group.title, group.items.map(id => sectionOf(own.find(page => page.id === id)!)))), ...own.filter(page => !named.has(page.id))] }
}

export function createCanvasMock({ taskId, canvases, image, crop = () => null, now = () => Date.now() }: {
  taskId: string
  canvases: MockCanvas[]
  /** Null: the file is gone. */
  image: (sha256: string, size: CanvasAssetImage['size']) => { mimeType: string; dataBase64: string } | null | Promise<{ mimeType: string; dataBase64: string } | null>
  /** The picture behind an uploaded path; undefined: not a path of the attachment store; null: not a usable picture. */
  crop?: (path: string) => CanvasImage | null | undefined
  now?: () => number
}): CanvasMock {
  let revision = 1
  const numbers = new Map(canvases.map(canvas => [canvas.id, Math.max(0, ...canvas.threads.map(thread => thread.number))]))
  const removedDecisions = new Map<string, { canvas: MockCanvas; decision: CanvasTaskDecision }>()
  const removed = new Map<string, { canvas: MockCanvas; thread: CanvasThread }>()
  /** What each message id was first used for. */
  const requests = new Map<string, string>()
  const contentOf = (canvas: MockCanvas) => JSON.stringify([canvas.docs, canvas.threads.map(({ seenAt: _seenAt, ...thread }) => thread), canvas.decisions, canvas.edits, canvas.selections, canvas.decisionVisitId, canvas.title])
  const contentVersions = new Map(canvases.map(canvas => [canvas.id, { content: contentOf(canvas), version: 1 }]))
  const changed = () => {
    revision++
    for (const canvas of canvases) {
      const before = contentVersions.get(canvas.id), content = contentOf(canvas)
      if (content !== before?.content) contentVersions.set(canvas.id, { content, version: (before?.version ?? 0) + 1 })
    }
  }
  const mock: CanvasMock = { canvases, off: false, publishing: false, handles: path => path in procedures, call, complete, publish }
  const clientId = (value: unknown, what: string) => typeof value === 'string' && value.trim() && value.length <= 100 && !/[\u0000-\u001f\u007f-\u009f]/.test(value) ? value : refuse(`${what}的識別碼不正確。`)
  const available = () => { if (mock.off) refuse('畫布已關閉。', 'canvas_off') }
  const canvasOf = (id: string) => { available(); return canvases.find(canvas => canvas.id === id) ?? refuse('這個畫布已不存在。', 'canvas_missing') }
  // /mobile/call looks at the length first, in its own words.
  const body = (value: unknown) => typeof value !== 'string' || !value.trim() || value.length > 2 * MAX_BODY ? refuse('Invalid comment') : value.trim().length <= MAX_BODY ? value.trim() : refuse(`意見需要 1 到 ${MAX_BODY} 字。`)
  const findThread = (id: string) => { for (const canvas of canvases) { const thread = canvas.threads.find(entry => entry.id === id); if (thread) return { canvas, thread } } return null }
  const threadOf = (id: string) => { available(); return findThread(clientId(id, '留言')) ?? refuse('這則留言已移除。', 'canvas_thread_missing') }
  const findItem = (id: string) => { for (const canvas of canvases) for (const thread of canvas.threads) { const item = thread.items.find(entry => entry.id === id); if (item) return { canvas, thread, item } } return null }
  const itemOf = (id: string) => { available(); return findItem(clientId(id, '項目')) ?? refuse('這個項目已移除。', 'canvas_item_missing') }
  const everyThread = () => [...canvases.flatMap(canvas => canvas.threads), ...[...removed.values()].map(entry => entry.thread)]
  const summary = (canvas: MockCanvas): CanvasSummary => {
    const doc = canvas.docs.at(-1)!
    return { id: canvas.id, version: contentVersions.get(canvas.id)!.version, hostKind: canvas.host?.kind ?? 'task', hostId: canvas.host?.id ?? taskId, key: canvas.key, title: canvas.title, rev: canvas.docs.length, pageCount: doc.pages.length,
      counts: itemCounts(canvas.threads), thumbs: doc.pages.flatMap(page => [...page.blocks].reverse().find(block => block.image)?.image ?? []).slice(0, 4),
      decisionVisitId: canvas.decisionVisitId, updatedAt: canvas.revisions.at(-1)!.createdAt,
      // As the daemon: kind defaults to canvas; the producer is the step behind the latest revision (seeded here), else the chat.
      kind: canvas.kind ?? 'canvas', createdAt: canvas.createdAt ?? canvas.revisions[0].createdAt, producer: canvas.producer ?? { nodeId: null, name: null } }
  }
  const makeItem = (id: string, threadId: string, messageId: string, text: string): CanvasItem =>
    ({ id, threadId, messageId, text, state: 'open', sentVisitId: null, result: null, resultRecordId: null, createdAt: now(), updatedAt: now() })
  const addMessage = (thread: CanvasThread, id: string, text: string, request: string) => {
    thread.messages.push({ id, threadId: thread.id, author: { kind: 'user' }, body: text, createdAt: now(), editedAt: null })
    thread.seenAt = Math.max(thread.seenAt ?? 0, now())
    requests.set(id, request)
  }
  /** The first result of the same request, or null when every id is free. */
  const earlier = (threadId: string, messageId: string, itemId: string | null, request: string): CanvasThread | null => {
    const thread = everyThread().find(entry => entry.messages.some(message => message.id === messageId))
    if (thread?.id === threadId && requests.get(messageId) === request) return thread
    return thread || (itemId && everyThread().some(entry => entry.items.some(item => item.id === itemId))) ? refuse('這個識別碼已用在另一則留言。', 'canvas_id_conflict') : null
  }
  const anchorOf = ({ pageId, blockId, shape }: CanvasAnchor) => {
    const unit = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1
    const good = shape.kind === 'page' || (blockId !== null && (shape.kind === 'point' ? unit(shape.x) && unit(shape.y) : [shape.rect.x, shape.rect.y, shape.rect.w, shape.rect.h].every(unit)))
    return good ? { pageId, blockId, shape } : refuse('留言的位置不正確。')
  }
  const settleable = (canvas: MockCanvas, item: CanvasItem) => item.state === 'done' || item.state === 'not_done'
    || (item.state === 'sent' && canvas.decisionVisitId !== null && canvas.decisionVisitId !== item.sentVisitId)
  const set = (item: CanvasItem, state: CanvasItemState) => { item.state = state; delete item.handledByAgent; item.updatedAt = now(); changed() }
  const move = (id: string, from: CanvasItemState, to: CanvasItemState, why: string) => {
    const { thread, item } = itemOf(id)
    if (item.state !== to || (to === 'dropped' && item.handledByAgent)) { if (item.state !== to && item.state !== from) refuse(why, 'canvas_item_state'); set(item, to) }
    return thread
  }
  const room = (thread: CanvasThread) => { if (thread.messages.length >= MAX_MESSAGES) refuse(`一則留言最多 ${MAX_MESSAGES} 則訊息。`) }
  const NOT_SETTLEABLE = '這個項目還在處理中，或已經看過。'
  const decisionSuccessors = (canvas: MockCanvas) => {
    const history = [...(canvas.decisions ?? []), ...[...removedDecisions.values()].filter(entry => entry.canvas === canvas).map(entry => entry.decision)]
    return Object.fromEntries(history.filter(entry => entry.supersededBy).map(entry => [entry.id, entry.supersededBy!]))
  }
  const procedures: Record<string, (input: never) => unknown> = {
    // Pages of other kinds only for a caller that asks (`kinds: true`): older apps would show them as empty canvases.
    'canvas.list': (input: CanvasListInput): CanvasList => {
      const host = input.host ?? { kind: 'task', id: input.taskId }
      return { taskId: host.kind === 'task' ? host.id : '', ...(mock.off ? {} : { host }), canvases: mock.off ? [] : canvases.filter(canvas => !canvas.unreadable && (canvas.host?.kind ?? 'task') === host.kind && (canvas.host?.id ?? taskId) === host.id && (input.kinds || (canvas.kind ?? 'canvas') === 'canvas')).map(summary), revision: mock.off ? 'none' : `r${revision}` }
    },
    'canvas.choose': (input: CanvasChooseInput): CanvasDetail => {
      const canvas = canvasOf(input.canvasId), doc = canvas.docs.at(-1)!, rev = canvas.docs.length
      const old = canvas.selections?.find(selection => selection.id === input.id)
      if (old) {
        if (old.proposalId !== input.proposalId || JSON.stringify(old.optionIds) !== JSON.stringify(input.optionIds)) refuse('這個識別碼已使用。', 'canvas_id_conflict')
        return procedures['canvas.get']({ canvasId: canvas.id } as never) as CanvasDetail
      }
      if (input.canvasVersion !== contentVersions.get(canvas.id)!.version) refuse('畫布內容已有更新。', 'canvas_changed')
      if (input.canvasRevisions[canvas.id] !== rev) refuse('畫布已有更新。', 'canvas_changed')
      const open = canvas.threads.flatMap(thread => thread.items.filter(item => item.state === 'open').map(item => item.id)).sort()
      if (JSON.stringify([...input.canvasItems].sort()) !== JSON.stringify(open)) refuse('意見已有更新。', 'canvas_items_changed')
      const proposal = doc.proposals?.find(proposal => proposal.id === input.proposalId)
      const options = proposal?.options.filter(option => input.optionIds.includes(option.id)) ?? []
      if (!proposal || !options.length || options.length !== input.optionIds.length || (!proposal.multiple && options.length !== 1)) refuse('請選擇有效的選項。')
      if (canvas.selections?.some(selection => selection.proposalId === proposal!.id && selection.rev === rev)) refuse('這個提案已選定。', 'canvas_choice_exists')
      ;(canvas.selections ??= []).push({ id: input.id, proposalId: input.proposalId, optionIds: input.optionIds, labels: options.map(option => option.label), rev, createdAt: now() })
      changed()
      return procedures['canvas.get']({ canvasId: canvas.id } as never) as CanvasDetail
    },
    'canvas.get': (input: { canvasId: string }): CanvasDetail => {
      const canvas = canvasOf(input.canvasId)
      if (canvas.unreadable) refuse('這個畫布的內容讀不出來。', 'canvas_unreadable')
      const doc = canvas.docs.at(-1)!
      const pageVersions = versions(canvas)
      return { canvas: summary(canvas), doc, pageVersions, selections: canvas.selections ?? [], edits: canvas.edits ?? [], ...(canvas.agent ? { agent: canvas.agent } : {}), ...(canvas.decisions ? { decisions: canvas.decisions, decisionSuccessors: decisionSuccessors(canvas) } : {}), revisions: canvas.revisions, threads: canvas.threads, seen: pageSeen(doc, canvas.seen), ...(canvas.docs.length > 1 ? { changedThings: changedThings(canvas.docs.at(-2)!, doc) } : {}),
        changedPages: canvas.docs.length < 2 ? [] : canvas.kind && canvas.kind !== 'canvas' ? (bodyOf(canvas.docs.at(-2)!) === bodyOf(doc) ? [] : ['body'])
          : changedPages(canvas.docs.at(-2)!, doc).map(page => page.id).filter(id => pageOf(doc, id)), revision: `r${revision}` }
    },
    'canvas.asset': async (input: { canvasId: string; sha256: string; size: CanvasAssetImage['size'] }): Promise<CanvasAssetImage> => {
      if (!/^[a-f0-9]{64}$/.test(input.sha256)) refuse('Invalid image hash')
      const canvas = canvasOf(input.canvasId)
      const known = (JSON.stringify(canvas.docs).includes(input.sha256) || canvas.threads.some(thread => thread.crop?.sha256 === input.sha256))
      if (!known) refuse('這個畫布沒有這張圖。', 'canvas_asset_missing')
      return { sha256: input.sha256, size: input.size, ...await image(input.sha256, input.size) ?? refuse('畫布圖片的檔案已遺失。', 'canvas_asset_missing') }
    },
    'canvas.restoreEdit': (input: { id: string; canvasId: string; editId: string; expectedVersion: number }) => {
      const canvas = canvasOf(input.canvasId), request = JSON.stringify(input)
      const id = clientId(input.id, '還原')
      if (requests.has(id)) return requests.get(id) === request ? { ok: true } : refuse('這個識別碼已用過。', 'canvas_id_conflict')
      const edit = canvas.edits?.find(entry => entry.id === input.editId)
      if (!edit) refuse('這次修改已不存在。', 'canvas_edit_missing')
      const current = canvas.docs.at(-1)!.pages.find(page => page.id === edit!.pageId)
      if (edit!.restoredBy || versions(canvas)[edit!.pageId] !== input.expectedVersion || JSON.stringify(current) !== JSON.stringify(edit!.after)) refuse('這頁已更新，請重新查看。', 'canvas_page_version')
      if (!current?.blocks.some(block => block.nature === 'source')) refuse('這頁不能修改。', 'canvas_source_required')
      publish(canvas.id, doc => ({ ...doc, pages: doc.pages.map(page => page.id === edit!.pageId ? structuredClone(edit!.before) : page) }))
      canvas.edits = canvas.edits!.map(entry => entry.id === edit!.id ? { ...entry, restoredBy: id } : entry)
      requests.set(id, request)
      return { ok: true }
    },
    'canvas.comment': (input: CanvasCommentInput) => {
      const id = clientId(input.id, '留言'), messageId = clientId(input.messageId, '訊息'), itemId = clientId(input.itemId, '項目')
      const canvas = canvasOf(input.canvasId), text = body(input.body), anchor = anchorOf(input.anchor)
      const request = JSON.stringify(['comment', canvas.id, id, messageId, itemId, anchor, text])
      const first = earlier(id, messageId, itemId, request)
      if (first) return first
      if (everyThread().some(thread => thread.id === id)) refuse('這個識別碼已用在另一則留言。', 'canvas_id_conflict')
      const on = canvas.docs[input.anchorRev - 1]
      if (!on || !anchorExists(on, anchor)) refuse('留言的頁或圖不在這個版本裡。', 'canvas_anchor_missing')
      const picture = input.cropPath == null ? null : crop(input.cropPath)
      if (picture === undefined) refuse('附件不在允許的位置。')
      const number = (numbers.get(canvas.id) ?? 0) + 1
      if (number > MAX_THREADS) refuse(`一個畫布最多 ${MAX_THREADS} 則留言。`)
      numbers.set(canvas.id, number)
      const thread: CanvasThread = { autoReply: [], id, number, anchor, anchorRev: input.anchorRev, crop: picture ?? null, createdAt: now(), messages: [], items: [makeItem(itemId, id, messageId, text)] }
      addMessage(thread, messageId, text, request)
      canvas.threads.push(thread); changed()
      return thread
    },
    'canvas.reply': (input: CanvasReplyInput) => {
      const id = clientId(input.id, '訊息'), { canvas, thread } = threadOf(input.threadId), text = body(input.body)
      // Metadata-free fixtures model an older daemon; P2 replies always carry their own item.
      const itemId = input.itemId == null ? canvas.agent ? `item:${id}` : null : clientId(input.itemId, '項目')
      const request = JSON.stringify(['reply', thread.id, id, itemId, text]), first = earlier(thread.id, id, itemId, request)
      if (first) return first
      room(thread)
      addMessage(thread, id, text, request)
      if (itemId) thread.items.push(makeItem(itemId, thread.id, id, text))
      changed()
      return thread
    },
    'canvas.editMessage': (input: CanvasEditMessageInput) => {
      available()
      const held = everyThread().find(thread => thread.messages.some(message => message.id === input.messageId)) ?? refuse('這則訊息已不存在。', 'canvas_message_missing')
      const { canvas, thread } = threadOf(held.id), message = thread.messages.find(entry => entry.id === input.messageId)!, text = body(input.body)
      if (message.author.kind !== 'user') refuse('agent 回覆不能修改。', 'canvas_message_author')
      if (message.body === text) return thread
      if (input.expectedBody !== undefined && input.expectedBody !== message.body) refuse('這則意見已在別處改過，請看過再改。', 'canvas_message_changed')
      if (editBecomesReply(thread, message)) {
        const id = `edit:${JSON.stringify([message.id, message.body, text])}`
        if (!thread.messages.some(entry => entry.id === id)) { addMessage(thread, id, text, id); thread.items.push(makeItem(`${id}:item`, thread.id, id, text)); changed() }
        return thread
      }
      // Its own item, when it made one: the first message and every reply that came with one.
      const own = thread.items.find(item => itemMessage(thread, item, !canvas.agent) === message.id)
      if (own ? own.state !== 'open' : !thread.items.some(item => item.state === 'open')) refuse('這則意見已送出，不能再改；可以另外回一則。', 'canvas_item_sent')
      message.body = text; message.editedAt = now()
      if (own) own.text = text
      changed()
      return thread
    },
    'canvas.removeThread': (input: { threadId: string }) => {
      available()
      const found = findThread(clientId(input.threadId, '留言'))
      if (!found) return { ok: true }
      if (found.thread.items.some(item => item.state !== 'open' && item.state !== 'dropped')) refuse('這則留言已送出，不能移除。', 'canvas_item_sent')
      found.canvas.threads.splice(found.canvas.threads.indexOf(found.thread), 1)
      removed.set(found.thread.id, found); changed()
      return { ok: true }
    },
    'canvas.dropItem': (input: { itemId: string }) => move(input.itemId, 'open', 'dropped', '這個項目已送出，不能拿掉。'),
    'canvas.restoreItem': (input: { itemId: string }) => move(input.itemId, 'dropped', 'open', '只有拿掉的項目可以放回。'),
    'canvas.verifyItem': (input: { itemId: string }) => {
      const { canvas, thread, item } = itemOf(input.itemId)
      if (item.state === 'verified') return thread
      if (!settleable(canvas, item)) refuse(NOT_SETTLEABLE, 'canvas_item_state')
      set(item, 'verified')
      return thread
    },
    'canvas.reopenItem': (input: CanvasReopenInput) => {
      const { canvas, thread, item } = itemOf(input.itemId), text = body(input.body)
      const request = JSON.stringify(['reopen', item.id, input.messageId, input.newItemId, text]), first = earlier(thread.id, input.messageId, input.newItemId, request)
      if (first) return first
      if (!settleable(canvas, item)) refuse(NOT_SETTLEABLE, 'canvas_item_state')
      room(thread)
      set(item, 'reopened')
      addMessage(thread, input.messageId, text, request)
      thread.items.push(makeItem(input.newItemId, thread.id, input.messageId, text))
      return thread
    },
    'canvas.retryAgent': (input: { threadId: string }) => {
      const { canvas, thread } = threadOf(input.threadId)
      if (!canvas.agent?.enabled) refuse(canvas.agent?.reason || '尚未開放回覆')
      thread.agent = { status: 'queued' }; changed(); return thread
    },
    'canvas.resolveOutcome': (input: { messageId: string; outcomeId: string; choice: string }) => {
      const thread = everyThread().find(thread => thread.messages.some(message => message.id === input.messageId)) ?? refuse('回覆已不存在')
      const result = thread.messages.find(message => message.id === input.messageId)?.results?.find(result => result.id === input.outcomeId) ?? refuse('結果已不存在')
      if (input.choice === '一併處理') { result.relatedResolution = true; changed() }
      else if (!result.resolution) { result.resolution = input.choice; changed() }
      return thread
    },
    'canvas.updateDecision': (input: { id: string; text?: string; remove?: boolean; restore?: boolean }) => {
      let found = false
      for (const canvas of canvases) {
        const decision = canvas.decisions?.find(decision => decision.id === input.id)
        if (!decision) continue
        found = true
        if (decision.supersededBy) refuse('決定已更新')
        if (input.remove) { removedDecisions.set(input.id, { canvas, decision }); canvas.decisions = canvas.decisions!.filter(decision => decision.id !== input.id) }
        else if (input.text?.trim()) {
          const id = `${input.id}-next`
          decision.supersededBy = id
          canvas.decisions!.push({ ...decision, id, text: input.text, supersededBy: null })
        }
      }
      if (!found) {
        const removed = removedDecisions.get(input.id)
        if (!input.restore || !input.text || !removed) refuse('決定已不存在')
        if (removed!.decision.supersededBy) {
          const successor = removed!.canvas.decisions!.find(entry => entry.id === removed!.decision.supersededBy)
          if (successor && !successor.supersededBy && successor.text === input.text) return { ok: true }
          refuse('決定已更新')
        }
        const id = `${input.id}-restored`
        removed!.decision.supersededBy = id
        removed!.canvas.decisions!.push({ ...removed!.decision, id, text: input.text!, supersededBy: null })
      }
      changed(); return { ok: true }
    },
    'canvas.markSeen': (input: { canvasId: string; pageId: string; rev: number }) => {
      const canvas = canvasOf(input.canvasId), doc = canvas.docs[input.rev - 1]
      // A doc, html or ext page has one body.
      if (canvas.kind && canvas.kind !== 'canvas' && input.pageId === 'body' && doc) { canvas.seen.body = Math.max(input.rev, canvas.seen.body ?? 0); return { ok: true } }
      const page = (doc && pageOf(doc, input.pageId)) ?? refuse('這一頁不在這個版本裡。', 'canvas_anchor_missing')
      for (const id of seenIds(page)) canvas.seen[id] = Math.max(input.rev, canvas.seen[id] ?? 0)
      return { ok: true }
    },
    'canvas.markThreadSeen': (input: { threadId: string; at: number }) => {
      const { thread } = threadOf(input.threadId)
      if (!Number.isSafeInteger(input.at) || input.at < 0) refuse('看過的時間不正確。')
      if (input.at > (thread.seenAt ?? 0)) { thread.seenAt = input.at; changed() }
      return { ok: true }
    }
  }
  /** P2 uses explicit provenance. The fallback only supports metadata-free legacy fixtures. */
  function itemMessage(thread: CanvasThread, item: CanvasItem, legacy: boolean): string | undefined {
    if (item.messageId !== undefined || !legacy) return item.messageId
    const made = thread.messages.find(message => (JSON.parse(requests.get(message.id) ?? '[]') as unknown[]).includes(item.id))
    return made?.id ?? thread.messages[thread.items.indexOf(item)]?.id
  }
  // Answers are copies, as they would be over the wire.
  function call(path: string, input: unknown): unknown {
    const result = procedures[path](JSON.parse(JSON.stringify(input)) as never)
    return result instanceof Promise ? result : structuredClone(result)
  }
  function complete(visitId: string, revisions: Record<string, number>, items?: string[]): ReturnType<CanvasMock['complete']> {
    if (mock.off) return { ok: true }
    const open = (canvas: MockCanvas) => canvas.threads.flatMap(thread => thread.items.filter(item => item.state === 'open'))
    const named = (canvas: MockCanvas) => canvas.id in revisions, readable = (canvas: MockCanvas) => named(canvas) || !canvas.unreadable
    const unowned = (canvas: MockCanvas) => canvas.decisionVisitId === null && (named(canvas) || (open(canvas).length > 0 && !!items && !mock.publishing && readable(canvas)))
    const carried = canvases.filter(canvas => canvas.decisionVisitId === visitId || unowned(canvas))
    if (mock.publishing && carried.some(canvas => canvas.decisionVisitId !== visitId)) refuse('畫布正在更新，請稍等一下再送出。')
    const stale = carried.filter(canvas => revisions[canvas.id] !== canvas.docs.length && readable(canvas))
    const unlisted = !!items && carried.some(canvas => readable(canvas) && open(canvas).some(item => !items.includes(item.id)))
    if (stale.length || unlisted) return { ok: false, error: stale.length ? '畫面有更新，請先看過再決定。' : '有新的意見，請看過再送出。',
      canvasChanged: stale.map(canvas => ({ canvasId: canvas.id, title: canvas.title, rev: canvas.docs.length, pages: changedPages(canvas.docs[revisions[canvas.id] - 1] ?? null, canvas.docs.at(-1)!) })), ...(unlisted ? { canvasItemsChanged: true as const } : {}) }
    for (const canvas of carried) {
      canvas.decisionVisitId = null
      for (const thread of canvas.threads) for (const item of thread.items) if (item.state === 'open') { set(item, 'sent'); item.sentVisitId = visitId }
    }
    changed()
    return { ok: true }
  }
  function publish(canvasId: string, change: (doc: CanvasDoc) => CanvasDoc) {
    const canvas = canvasOf(canvasId)
    canvas.docs.push(change(structuredClone(canvas.docs.at(-1)!)))
    canvas.revisions.push({ ...canvas.revisions.at(-1)!, rev: canvas.docs.length, visitId: canvas.decisionVisitId, createdAt: now() })
    changed()
  }
  return mock
}
