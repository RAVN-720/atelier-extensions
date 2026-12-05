// An in-memory daemon for blocks pages: canvas.list/get/markSeen/asset and the person's taskPage.* writes,
// with revisions, conflicts and keyed retries as the core describes them. Used by the view tests and view/preview.
import type { CanvasAssetImage, CanvasList } from '../../../../shared/contracts/canvas'
import { findBlock, type BlocksDoc, type TaskPageAnswerInput, type TaskPageEditInput, type TaskPageSendEditsInput } from '../../../../shared/page-blocks'
import type { WorkspaceClient } from '../../../transport'
import { blocksDetail, blocksSummary } from './blocks-fixtures'

export interface MockCall { path: string; input: any; key?: string }
export function blocksDaemon(pages: { key: string; title: string; doc: BlocksDoc }[], options: { asset?: (sha256: string) => Pick<CanvasAssetImage, 'mimeType' | 'dataBase64'> } = {}) {
  const rows = pages.map(page => ({ summary: blocksSummary(`p-${page.key}`, page.title), doc: structuredClone(page.doc) }))
  const calls: MockCall[] = []
  const answered = new Map<string, unknown>()
  let listRevision = 1
  /** Throws for a path when set: the test's way to lose or refuse a call. */
  const hooks: { before?: (path: string, input: any, key?: string) => unknown } = {}
  const row = (canvasId: string) => {
    const found = rows.find(entry => entry.summary.id === canvasId)
    if (!found) throw new Error(`no page ${canvasId}`)
    return found
  }
  const bump = (entry: (typeof rows)[number], producer = { nodeId: null, name: 'Ray' }) => {
    entry.summary = { ...entry.summary, rev: entry.summary.rev + 1, version: (entry.summary.version ?? entry.summary.rev) + 1, producer, updatedAt: entry.summary.updatedAt + 60_000 }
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
    'canvas.get': (input: { canvasId: string }) => { const entry = row(input.canvasId); return { ...blocksDetail(entry.summary, structuredClone(entry.doc)), revision: `r${listRevision}` } },
    'canvas.markSeen': () => ({ ok: true }),
    'canvas.asset': (input: { sha256: string }) => ({ sha256: input.sha256, size: 'full', ...(options.asset?.(input.sha256) ?? { mimeType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }) }),
    'taskPage.edit': (input: TaskPageEditInput, key) => keyed(key, () => {
      const entry = row(input.canvasId)
      if (input.baseRev !== entry.summary.rev) return { ok: false, changed: true, rev: entry.summary.rev }
      const block = findBlock(entry.doc, input.blockId)
      if (!block) return { ok: false, error: `沒有這個積木：${input.blockId}` }
      if (input.op.kind === 'diagram') {
        if (block.type !== 'diagram') return { ok: false, error: '不是流程圖' }
        block.nodes = input.op.nodes; block.edges = input.op.edges
      } else {
        if (block.type !== 'checklist') return { ok: false, error: '不是清單' }
        const op = input.op, item = block.items.find(entry => entry.id === op.itemId)
        if (!item) return { ok: false, error: '沒有這一項' }
        item.checked = op.checked
      }
      bump(entry)
      return { ok: true, rev: entry.summary.rev }
    }),
    'taskPage.answer': (input: TaskPageAnswerInput, key) => keyed(key, () => {
      const entry = row(input.canvasId), block = findBlock(entry.doc, input.blockId)
      if (!block || block.type !== 'ask') return { ok: false, error: '沒有這個問題' }
      if (!block.choices.some(choice => choice.id === input.choiceId)) return { ok: false, error: '沒有這個選項' }
      if (block.answer !== input.choiceId) { block.answer = input.choiceId; bump(entry) }
      return { ok: true, rev: entry.summary.rev }
    }),
    'taskPage.sendEdits': (input: TaskPageSendEditsInput, key) => keyed(key, () => {
      const entry = row(input.canvasId)
      return input.fromRev < entry.summary.rev ? { ok: true } : { ok: false, error: '沒有改動' }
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
    client, calls, hooks,
    canvasId: (key: string) => `p-${key}`,
    doc: (key: string) => row(`p-${key}`).doc,
    rev: (key: string) => row(`p-${key}`).summary.rev,
    /** Someone else (the agent) writes the page. */
    agentWrite(key: string, change: (doc: BlocksDoc) => void) { const entry = row(`p-${key}`); change(entry.doc); bump(entry, { nodeId: 'n-spec', name: '規格' }) }
  }
}
