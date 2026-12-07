// An in-memory daemon for one canvas task page: canvas.list/get/markSeen/asset and the person's taskPage.arrange,
// with revisions and keyed retries as the core describes them. Used by the view tests and view/preview (not shipped).
import type { CanvasAssetImage, CanvasDetail, CanvasFrame, CanvasList, CanvasPage, CanvasSummary, TaskPageArrangeInput, TaskPageArrangeResult } from '../../../shared/contracts/canvas'
import type { WorkspaceClient } from '../../transport'

export interface BoardCall { path: string; input: any; key?: string }
export const BOARD_PAGE_ID = 'p-board'
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export function boardDaemon(initial: CanvasPage[], options: { id?: string; title?: string; asset?: (sha256: string) => Pick<CanvasAssetImage, 'mimeType' | 'dataBase64'> } = {}) {
  let pages = structuredClone(initial)
  let summary: CanvasSummary = {
    id: options.id ?? BOARD_PAGE_ID, hostKind: 'task', hostId: 'task', key: 'board', title: options.title ?? '畫面', kind: 'canvas', rev: 2, version: 2, pageCount: pages.length, thumbs: [],
    decisionVisitId: null, updatedAt: Date.UTC(2026, 11, 7, 6, 0), createdAt: 1, producer: { nodeId: 'n-dev', name: 'Dev' },
    counts: { open: 0, sent: 0, done: 0, not_done: 0, verified: 0, reopened: 0, dropped: 0, unread: 0 }
  }
  let revisions: CanvasDetail['revisions'] = [{ rev: 1, visitId: null, recordId: null, createdAt: 0 }, { rev: 2, visitId: null, recordId: null, createdAt: 1 }]
  const calls: BoardCall[] = []
  const answered = new Map<string, unknown>()
  /** Returns a value for a path to answer (or throws) in place of the daemon: the test's way to lose or refuse a call. */
  const hooks: { before?: (path: string, input: any, key?: string) => unknown } = {}
  const bump = () => {
    summary = { ...summary, rev: summary.rev + 1, version: (summary.version ?? summary.rev) + 1, updatedAt: summary.updatedAt + 60_000 }
    revisions = [...revisions, { rev: summary.rev, visitId: null, recordId: null, createdAt: summary.updatedAt }]
  }
  const handlers: Record<string, (input: any, key?: string) => unknown> = {
    'canvas.list': (): CanvasList => ({ taskId: 'task', canvases: [summary], revision: `r${summary.version}` }),
    'canvas.get': (): CanvasDetail => ({ canvas: summary, doc: { pages: structuredClone(pages) }, revisions, threads: [], seen: {}, changedPages: [], revision: `r${summary.version}` }),
    'canvas.markSeen': () => ({ ok: true }),
    'canvas.asset': (input: { sha256: string }) => ({ sha256: input.sha256, size: 'full', ...(options.asset?.(input.sha256) ?? { mimeType: 'image/png', dataBase64: PIXEL }) }),
    'taskPage.arrange': (input: TaskPageArrangeInput, key): TaskPageArrangeResult => {
      if (key && answered.has(key)) return answered.get(key) as TaskPageArrangeResult
      const unknown = Object.keys(input.frames).filter(id => !pages.some(page => page.id === id))
      const result: TaskPageArrangeResult = unknown.length ? { ok: false, error: `沒有這一頁：${unknown.join('、')}` } : (() => {
        let wrote = false
        pages = pages.map(page => {
          if (!(page.id in input.frames)) return page
          const frame = input.frames[page.id]
          if (JSON.stringify(frame ?? null) === JSON.stringify(page.frame ?? null)) return page
          wrote = true
          const { frame: _old, ...rest } = page
          return frame ? { ...rest, frame } : rest
        })
        if (wrote) bump()
        return { ok: true, rev: summary.rev, wrote }
      })()
      if (key) answered.set(key, result)
      return result
    }
  }
  const client = {
    connection: { url: 'mock://board' },
    watch: async () => {},
    async call<T>(path: string, input?: any, key?: string): Promise<T> {
      calls.push({ path, input: structuredClone(input), key })
      const hooked = await hooks.before?.(path, input, key)
      if (hooked !== undefined) return hooked as T
      const handler = handlers[path]
      if (!handler) throw new Error(`mock: ${path}`)
      return structuredClone(handler(input, key)) as T
    }
  } as unknown as WorkspaceClient
  return {
    client, calls, hooks,
    pages: () => pages,
    rev: () => summary.rev,
    /** Someone else (the agent) writes the page. */
    agentWrite(change: (pages: CanvasPage[]) => CanvasPage[]) { pages = change(structuredClone(pages)); bump() },
    frameOf: (pageId: string): CanvasFrame | undefined => pages.find(page => page.id === pageId)?.frame
  }
}
