// An in-memory daemon for blocks pages: canvas.list/get/markSeen/asset and the person's taskPage.* writes,
// with revisions, conflicts and keyed retries as the core describes them. Used by the view tests and view/preview.
import type { CanvasAssetImage, CanvasList } from '../../../../shared/contracts/canvas'
import { mergeDrawio, normalizeDrawio } from '../../../../shared/drawio-xml'
import { drawingGraph, findBlock, type BlocksDoc, type TaskPageAnswerInput, type TaskPageEditInput, type TaskPageSendEditsInput } from '../../../../shared/page-blocks'
import type { WorkspaceClient } from '../../../transport'
import { blocksDetail, blocksSummary } from './blocks-fixtures'

export interface MockCall { path: string; input: any; key?: string }
export function blocksDaemon(pages: { key: string; title: string; doc: BlocksDoc }[], options: { asset?: (sha256: string) => Pick<CanvasAssetImage, 'mimeType' | 'dataBase64'> } = {}) {
  const rows = pages.map(page => ({ summary: blocksSummary(`p-${page.key}`, page.title), doc: structuredClone(page.doc) }))
  /** Each page as it was at each revision, for merging a draw.io file saved from an older one. */
  const history = new Map(rows.map(entry => [`${entry.summary.id}@${entry.summary.rev}`, structuredClone(entry.doc)]))
  const calls: MockCall[] = []
  const answered = new Map<string, unknown>()
  let listRevision = 1
  /** Person revisions of each diagram not handed over yet. */
  const pending = new Map<string, number>()
  /** The next answers' `posted`, in order (default true). */
  const answerPosts: boolean[] = []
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
      return { ...blocksDetail(entry.summary, structuredClone(entry.doc)), revision: `r${listRevision}`, ...(Object.keys(handover).length ? { handover } : {}) }
    },
    'canvas.markSeen': () => ({ ok: true }),
    'canvas.asset': (input: { sha256: string }) => ({ sha256: input.sha256, size: 'full', ...(options.asset?.(input.sha256) ?? { mimeType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }) }),
    'taskPage.edit': (input: TaskPageEditInput, key) => keyed(key, () => {
      const entry = row(input.canvasId)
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
      const entry = row(input.canvasId), slot = `${input.canvasId}/${input.blockId}`
      if (!pending.get(slot)) return { ok: false, error: '沒有新的改動' }
      pending.set(slot, 0)
      return { ok: true, rev: entry.summary.rev, message: '我改了流程圖', posted: true }
    })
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
    client, calls, hooks, answerPosts,
    canvasId: (key: string) => `p-${key}`,
    doc: (key: string) => row(`p-${key}`).doc,
    rev: (key: string) => row(`p-${key}`).summary.rev,
    /** Someone else (the agent) writes the page. */
    agentWrite(key: string, change: (doc: BlocksDoc) => void) { const entry = row(`p-${key}`); change(entry.doc); bump(entry, { nodeId: 'n-spec', name: '規格' }) }
  }
}
