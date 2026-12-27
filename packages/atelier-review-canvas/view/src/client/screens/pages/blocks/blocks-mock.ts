// An in-memory daemon for blocks pages: canvas.list/get/markSeen/asset and the person's taskPage.* writes,
// with revisions, conflicts and keyed retries as the core describes them. Used by the view tests and view/preview.
import type { CanvasDetail, CanvasSummary, CanvasAnchor, CanvasAssetImage, CanvasList, CanvasThread } from '../../../../shared/contracts/canvas'
import { mergeDrawio, normalizeDrawio } from '../../../../shared/drawio-xml'
import { blockAtPath, drawingGraph, findBlock, setTextField, textFieldAt, type DiagramBlock, type DrawioBlock, type BlocksDoc, type TaskPageAnswerInput, type TaskPageCommentInput, type TaskPageEditInput, type TaskPageSendEditsInput } from '../../../../shared/page-blocks'
import type { WorkspaceClient } from '../../../transport'
import pages from '../../../../../preview/blocks-pages.json'

// The preview and tests read the same six wire documents. The host contract
// test checks them against the real block validator and the editable paths.
export const FIXTURE_PAGES = pages as { key: string; title: string; doc: BlocksDoc }[]
const example = (key: string) => (FIXTURE_PAGES.find(page => page.key === key)!.doc as Extract<BlocksDoc, { sections: unknown }>).sections[0].blocks[0]
export const { nodes: DIAGRAM_NODES, edges: DIAGRAM_EDGES } = example('diagram') as DiagramBlock
export const { xml: DRAWIO_XML } = example('drawio') as DrawioBlock

function blocksSummary(id: string, title: string, rev = 3, over: Partial<CanvasSummary> = {}): CanvasSummary {
  return { id, hostKind: 'task', hostId: 'task', key: id, title, kind: 'blocks', rev, version: rev, pageCount: 0, thumbs: [], decisionVisitId: null, updatedAt: Date.UTC(2026, 11, 5, 6, 20), createdAt: 1,
    producer: { nodeId: 'n-spec', name: '規格' }, counts: { open: 0, sent: 0, done: 0, not_done: 0, verified: 0, reopened: 0, dropped: 0, unread: 0 }, ...over }
}
function blocksDetail(canvas: CanvasSummary, blocks: BlocksDoc): CanvasDetail {
  return { canvas, doc: { pages: [], blocks }, revisions: [], threads: [], seen: { body: canvas.rev }, changedPages: [], revision: `r${canvas.rev}` }
}

export interface MockCall { path: string; input: any; key?: string }
export function blocksDaemon(pages: { key: string; title: string; doc: BlocksDoc }[], options: { asset?: (sha256: string) => Pick<CanvasAssetImage, 'mimeType' | 'dataBase64'> } = {}) {
  const rows = pages.map(page => ({ summary: blocksSummary(`p-${page.key}`, page.title), doc: structuredClone(page.doc), threads: [] as CanvasThread[], lastNumber: 0, textPending: 0 }))
  /** Each page as it was at each revision, for merging a draw.io file saved from an older one. */
  const history = new Map(rows.map(entry => [`${entry.summary.id}@${entry.summary.rev}`, structuredClone(entry.doc)]))
  const calls: MockCall[] = []
  const answered = new Map<string, unknown>()
  let listRevision = 1
  /** Person revisions of each diagram not handed over yet. */
  const pending = new Map<string, number>()
  /** The next answers' `posted`, in order (default true). */
  const answerPosts: boolean[] = []
  /** The next comments' `posted`, in order (default true). */
  const commentPosts: boolean[] = []
  /** Throws for a path when set: the test's way to lose or refuse a call. */
  const hooks: { before?: (path: string, input: any, key?: string) => unknown } = {}
  const row = (canvasId: string) => {
    const found = rows.find(entry => entry.summary.id === canvasId)
    if (!found) throw new Error(`no page ${canvasId}`)
    return found
  }
  const bump = (entry: (typeof rows)[number], producer: { nodeId: string | null; name: string } = { nodeId: null, name: '使用者' }) => {
    entry.summary = { ...entry.summary, rev: entry.summary.rev + 1, version: (entry.summary.version ?? entry.summary.rev) + 1, producer, updatedAt: entry.summary.updatedAt + 60_000 }
    history.set(`${entry.summary.id}@${entry.summary.rev}`, structuredClone(entry.doc))
    listRevision++
  }
  /** A discussion or hand-over write: the page's version moves (clients read it again), its revision does not. */
  const touch = (entry: (typeof rows)[number]) => {
    entry.summary = { ...entry.summary, version: (entry.summary.version ?? entry.summary.rev) + 1, updatedAt: entry.summary.updatedAt + 1000 }
    listRevision++
  }
  const keyed = (key: string | undefined, run: () => unknown) => {
    if (key && answered.has(key)) return answered.get(key)
    const result = run()
    if (key) answered.set(key, result)
    return result
  }
  const handlers: Record<string, (input: any, key?: string) => unknown> = {
    'canvas.list': (): CanvasList => ({ taskId: 'task', canvases: rows.map(entry => entry.summary), revision: `r${listRevision}` }),
    'canvas.get': (input: { canvasId: string }) => {
      const entry = row(input.canvasId)
      const handover = Object.fromEntries([...pending].filter(([slot, count]) => count > 0 && slot.startsWith(`${input.canvasId}/`)).map(([slot, count]) => [slot.slice(input.canvasId.length + 1), { pending: count }]))
      if (entry.textPending) Object.assign(handover, { text: { pending: entry.textPending } })
      return { ...blocksDetail(entry.summary, structuredClone(entry.doc)), threads: structuredClone(entry.threads), revision: `r${listRevision}`, ...(Object.keys(handover).length ? { handover } : {}) }
    },
    'canvas.markSeen': () => ({ ok: true }),
    'canvas.asset': (input: { sha256: string }) => ({ sha256: input.sha256, size: 'full', ...(options.asset?.(input.sha256) ?? { mimeType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }) }),
    'taskPage.edit': (input: TaskPageEditInput, key) => keyed(key, () => {
      const entry = row(input.canvasId)
      // A text field is written onto the current revision while it still holds `before`.
      if (input.op.kind === 'text') {
        const op = input.op, rev = entry.summary.rev, field = textFieldAt(entry.doc, op.path)
        if (!field) return { ok: false, changed: true, rev, current: null }
        if (field.value === op.after) return { ok: true, rev, wrote: false }
        if (field.value !== op.before) return { ok: false, changed: true, rev, current: field.value }
        entry.doc = setTextField(entry.doc, op.path, op.after)
        entry.textPending++
        bump(entry)
        return { ok: true, rev: entry.summary.rev, wrote: true }
      }
      if (!('blockId' in input) || typeof input.blockId !== 'string') return { ok: false, error: '沒有這個積木' }
      const block = findBlock(entry.doc, input.blockId)
      if (!block) return { ok: false, error: `沒有這個積木：${input.blockId}` }
      const op = input.op
      if (op.kind === 'drawio') {
        if (block.type !== 'drawio') return { ok: false, error: '積木種類不符' }
        let xml = normalizeDrawio(op.xml), merged = false
        const rev = entry.summary.rev
        if (xml === block.xml) return { ok: true, rev, wrote: false }
        // A file from an older revision is merged by cell with the block as it is now (the person's cell wins).
        if (input.baseRev !== rev) {
          const was = input.baseRev < rev ? findBlock(history.get(`${input.canvasId}@${input.baseRev}`), input.blockId) : null
          if (was?.type !== 'drawio') return { ok: false, changed: true, rev }
          xml = mergeDrawio(was.xml, xml, block.xml)
          if (xml === block.xml) return { ok: true, rev, wrote: false, merged: block.xml }
          merged = true
        }
        block.xml = xml
        pending.set(`${input.canvasId}/${input.blockId}`, (pending.get(`${input.canvasId}/${input.blockId}`) ?? 0) + 1)
        bump(entry)
        return { ok: true, rev: entry.summary.rev, wrote: true, ...(merged ? { merged: xml } : {}) }
      }
      if (op.kind === 'diagram' ? block.type !== 'diagram' : block.type !== 'checklist') return { ok: false, error: '積木種類不符' }
      // Identical content writes nothing, whatever revision the caller started from.
      const same = block.type === 'diagram' && op.kind === 'diagram'
        ? 'drawing' in op ? JSON.stringify(block.drawing) === JSON.stringify(op.drawing) : !block.drawing && JSON.stringify({ nodes: block.nodes, edges: block.edges }) === JSON.stringify({ nodes: op.nodes, edges: op.edges })
        : block.type === 'checklist' && op.kind === 'check' ? block.items.find(item => item.id === op.itemId)?.checked === op.checked : false
      if (same) return { ok: true, rev: entry.summary.rev, wrote: false }
      if (input.baseRev !== entry.summary.rev) return { ok: false, changed: true, rev: entry.summary.rev }
      if (block.type === 'diagram' && op.kind === 'diagram') {
        if ('drawing' in op) Object.assign(block, { drawing: op.drawing }, drawingGraph(op.drawing))
        else { delete block.drawing; block.nodes = op.nodes; block.edges = op.edges }
        pending.set(`${input.canvasId}/${input.blockId}`, (pending.get(`${input.canvasId}/${input.blockId}`) ?? 0) + 1)
      } else if (block.type === 'checklist' && op.kind === 'check') {
        const item = block.items.find(entry => entry.id === op.itemId)
        if (!item) return { ok: false, error: '沒有這一項' }
        item.checked = op.checked
      }
      bump(entry)
      return { ok: true, rev: entry.summary.rev, wrote: true }
    }),
    'taskPage.answer': (input: TaskPageAnswerInput, key) => keyed(key, () => {
      const entry = row(input.canvasId), block = findBlock(entry.doc, input.blockId)
      if (!block || block.type !== 'ask') return { ok: false, error: '沒有這個問題' }
      const choice = block.choices.find(entry => entry.id === input.choiceId)
      if (!choice || input.seen?.question !== block.question || input.seen?.label !== choice.label) return { ok: false, changed: true, rev: entry.summary.rev }
      const wrote = block.answer !== input.choiceId
      if (wrote) { block.answer = input.choiceId; bump(entry) }
      const posted = answerPosts.shift() ?? true
      return { ok: true, rev: entry.summary.rev, wrote, posted }
    }),
    'taskPage.sendEdits': (input: TaskPageSendEditsInput, key) => keyed(key, () => {
      if (input.blockId === undefined) {
        const entry = row(input.canvasId)
        if (!entry.textPending) return { ok: false, error: '沒有新的改動' }
        entry.textPending = 0
        touch(entry)
        return { ok: true, rev: entry.summary.rev, message: '我改了頁面上的文字', posted: true }
      }
      const entry = row(input.canvasId), slot = `${input.canvasId}/${input.blockId}`
      if (!pending.get(slot)) return { ok: false, error: '沒有新的改動' }
      pending.set(slot, 0)
      return { ok: true, rev: entry.summary.rev, message: '我改了流程圖', posted: true }
    }),
    'taskPage.comment': (input: TaskPageCommentInput, key) => keyed(key ?? input.requestId, () => {
      const entry = row(input.canvasId), at = entry.summary.updatedAt + entry.threads.length + 1
      const messageId = `m-${input.requestId}`, posted = commentPosts.shift() ?? true
      const message = { id: messageId, threadId: '', author: { kind: 'user' as const }, body: input.body.trim(), createdAt: at, editedAt: null, posted }
      if (input.threadId !== undefined) {
        const thread = entry.threads.find(thread => thread.id === input.threadId)
        if (!thread) return { ok: false, error: '這則留言已解決。' }
        thread.messages.push({ ...message, threadId: thread.id })
      } else {
        const anchor = input.anchor as CanvasAnchor | undefined
        const doc = history.get(`${input.canvasId}@${input.rev}`)
        const there = !!doc && !!anchor && anchor.pageId === 'blocks' && (anchor.shape.kind === 'text' ? !!anchor.blockId && !!textFieldAt(doc, anchor.blockId) && !!anchor.shape.quote.trim()
          : anchor.shape.kind === 'page' && (anchor.blockId === null || !!blockAtPath(doc, anchor.blockId) || !!textFieldAt(doc, anchor.blockId)))
        if (!there) return { ok: false, error: '留言的位置不在這個版本裡。' }
        const id = `t-${input.requestId}`
        entry.threads.push({ id, number: ++entry.lastNumber, anchor: anchor!, anchorRev: input.rev, crop: null, messages: [{ ...message, threadId: id }], items: [], createdAt: at })
      }
      touch(entry)
      const thread = entry.threads.find(thread => thread.messages.some(entry => entry.id === messageId))!
      return { ok: true, threadId: thread.id, messageId, posted }
    }),
    'canvas.removeThread': (input: { threadId: string }) => {
      for (const entry of rows) if (entry.threads.some(thread => thread.id === input.threadId)) { entry.threads = entry.threads.filter(thread => thread.id !== input.threadId); touch(entry) }
      return { ok: true }
    }
  }
  const client = {
    connection: { url: 'mock://blocks' },
    watch: async () => {},
    async call<T>(path: string, input?: any, key?: string): Promise<T> {
      calls.push({ path, input: structuredClone(input), key })
      const hooked = hooks.before?.(path, input, key)
      if (hooked !== undefined) return hooked as T
      const handler = handlers[path]
      if (!handler) throw new Error(`mock: ${path}`)
      return structuredClone(handler(input, key)) as T
    }
  } as unknown as WorkspaceClient
  return {
    client, calls, hooks, answerPosts, commentPosts,
    canvasId: (key: string) => `p-${key}`,
    doc: (key: string) => row(`p-${key}`).doc,
    rev: (key: string) => row(`p-${key}`).summary.rev,
    /** Someone else (the agent) writes the page. */
    agentWrite(key: string, change: (doc: BlocksDoc) => void) { const entry = row(`p-${key}`); change(entry.doc); bump(entry, { nodeId: 'n-spec', name: '規格' }) },
    threads: (key: string) => row(`p-${key}`).threads,
    /** A comment already on the page (made on its current revision), with the agent's replies. */
    addThread(key: string, anchor: CanvasAnchor, body: string, replies: string[] = []) {
      const entry = row(`p-${key}`), id = `t-seed-${entry.lastNumber + 1}`, at = entry.summary.updatedAt
      entry.threads.push({ id, number: ++entry.lastNumber, anchor, anchorRev: entry.summary.rev, crop: null, items: [], createdAt: at, messages: [
        { id: `${id}-0`, threadId: id, author: { kind: 'user' }, body, createdAt: at, editedAt: null, posted: true },
        ...replies.map((reply, index) => ({ id: `${id}-${index + 1}`, threadId: id, author: { kind: 'agent' as const, name: '規格' }, body: reply, createdAt: at + (index + 1) * 60_000, editedAt: null }))
      ] })
      touch(entry)
      return id
    }
  }
}
