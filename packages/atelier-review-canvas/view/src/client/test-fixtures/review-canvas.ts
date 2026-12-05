import { vi, type Mock } from 'vitest'
import type { CanvasDoc, CanvasImage, CanvasItemState, CanvasThread } from '../../shared/contracts/canvas'
import { createCanvasMock, regroup, type CanvasMock, type MockCanvas } from '../canvas/canvas-mock'
import type { WorkspaceClient } from '../transport'

/** 64 hex characters that say which picture it is. */
export const sha = (name: string) => [...name].map(char => char.charCodeAt(0).toString(16).padStart(2, '0')).join('').padEnd(64, '0').slice(0, 64)
export const picture = (name: string): CanvasImage => ({ sha256: sha(name), mime: 'image/png', width: 800, height: 400, bytes: 4 })
export const TITLES = ['調整售價', '修改貨架分組', '排除關鍵字']
/** Three pages; the second has a before and an after. Cases are case-1 … case-3. */
export const reviewDoc = (round = 1): CanvasDoc => ({
  pages: TITLES.map((title, index) => ({ id: `p-${index + 1}`, title, group: '確認卡內容', result: 'pass', sourceCaseId: `case-${index + 1}`,
    blocks: [...(index === 1 ? [{ id: 'before', nature: 'evidence' as const, label: '修改前', image: picture(`before-${index + 1}`) }] : []),
      { id: 'after', nature: 'evidence' as const, label: '修改後', image: picture(`r${round}-${index + 1}`) }] })),
  completedAt: 1_700_000_000_000
})
/** One page the agent formed (a picture, words that repeat their title, something not run) and one left on its own. */
export const groupedDoc = (round = 1): CanvasDoc => regroup({ ...reviewDoc(round), pages: [...reviewDoc(round).pages,
  { id: 'p-4', title: '數量正確', group: '清單', result: 'pass', sourceCaseId: 'case-4', blocks: [{ id: 'after', nature: 'evidence', label: '修改後', text: '數量正確' }] },
  { id: 'p-5', title: '實機操作', group: '清單', result: 'not_run', reason: '沒有裝置', sourceCaseId: 'case-5', blocks: [] }] },
[{ id: 'a-1', title: '一起看', items: ['p-4', 'p-1', 'p-5', 'p-2'] }])
/** The picture of this page changes; the others stay. */
export const repaint = (pageId: string, name = 'newer') => (doc: CanvasDoc): CanvasDoc =>
  ({ ...doc, pages: doc.pages.map(page => page.id === pageId ? { ...page, blocks: page.blocks.map(block => ({ ...block, image: picture(`${name}-${block.id}`) })) } : page) })
export const thread = (number: number, pageId: string, body: string, state: CanvasItemState = 'open', over: Partial<CanvasThread> = {}): CanvasThread => ({
  id: `t${number}`, number, anchor: { pageId, blockId: 'after', shape: { kind: 'region', rect: { x: 0.1, y: 0.2, w: 0.4, h: 0.3 } } }, anchorRev: 1, crop: picture(`crop-${number}`), createdAt: number,
  messages: [{ id: `m${number}`, threadId: `t${number}`, author: { kind: 'user' }, body, createdAt: number, editedAt: null }],
  items: [{ id: `i${number}`, threadId: `t${number}`, text: body, state, sentVisitId: ['open', 'dropped'].includes(state) ? null : 'visit-1',
    result: state === 'done' ? `已處理：${body}` : state === 'not_done' ? '這一版做不到' : null, resultRecordId: null, createdAt: number, updatedAt: number }], ...over
})
export function reviewCanvas(over: Partial<MockCanvas> = {}): MockCanvas {
  return { id: 'c1', key: 'test-report', title: '測試結果', decisionVisitId: 'visit', docs: [reviewDoc()], revisions: [{ rev: 1, visitId: 'visit', recordId: null, createdAt: 1 }], threads: [], seen: {}, ...over }
}
/** Source snapshots with a reply, a decision and a pending item; restore changes only the page. */
export function sourceCanvas(): MockCanvas {
  const before = { id: 'p-1', title: '確認卡提案', blocks: [{ id: 'copy', nature: 'source' as const, text: '原本分開列出每項設定' }, { id: 'after', nature: 'source' as const, image: picture('source-before') }] }
  const after = { ...before, blocks: [{ ...before.blocks[0], text: '以商品分組，保留開始日期' }, { ...before.blocks[1], image: picture('source-after') }] }
  const discussion = thread(1, 'p-1', '請把同商品放一起')
  discussion.messages.push({ id: 'agent-1', threadId: discussion.id, author: { kind: 'agent' }, body: '已調整確認卡。', createdAt: 2, editedAt: null,
    results: [{ id: 'applied-1', kind: 'applied', text: '已把同商品的設定放在一起', editIds: ['edit-1'] }] })
  return reviewCanvas({ title: '設計', key: 'design', docs: [{ pages: [before] }, { pages: [after] }],
    revisions: [{ rev: 1, visitId: 'visit', recordId: null, createdAt: 1 }, { rev: 2, visitId: 'visit', recordId: null, createdAt: 2 }],
    edits: [{ id: 'edit-1', pageId: before.id, before, after, rev: 2, createdAt: 2 }], threads: [discussion],
    decisions: [{ id: 'decision-1', canvasId: 'c1', scope: 'canvas', text: '保留開始日期', quote: '保留開始日期', messageId: 'm1', supersededBy: null }] })
}
/** The same canvas in its second round: two reported items, one unreported. */
export const secondRound = (over: Partial<MockCanvas> = {}) => reviewCanvas({ docs: [reviewDoc(1), reviewDoc(2)],
  revisions: [{ rev: 1, visitId: 'visit-1', recordId: null, createdAt: 1 }, { rev: 2, visitId: 'visit', recordId: null, createdAt: 2 }],
  threads: [thread(1, 'p-1', '標題用「建立」', 'done'), thread(2, 'p-2', '只留開始日期', 'not_done'), thread(3, 'p-3', '出價要顯示原值', 'sent')], ...over })

let hosts = 0
export interface CanvasHost {
  client: WorkspaceClient
  call: Mock<(path: string, input?: unknown) => Promise<unknown>>
  mock: CanvasMock
  /** Fails the next calls of a path until cleared. */
  fail: Map<string, Error>
  hold: Map<string, Promise<unknown>>
  /** Runs after the host did its work and before the answer: throw to lose the answer. */
  after: Map<string, () => void | Promise<void>>
  calls: (path: string) => unknown[]
}
/** A workspace client over the canvas mock; `extra` answers the other procedures. Crops uploaded under /store are pictures. */
export function canvasHost(canvases: MockCanvas[] = [reviewCanvas()], extra: (path: string, input: unknown) => unknown = () => null, taskId = 'task'): CanvasHost {
  const mock = createCanvasMock({ taskId, canvases, image: () => ({ mimeType: 'image/png', dataBase64: 'AAAA' }), crop: path => path.startsWith('/store/') ? picture('uploaded') : undefined })
  const fail = new Map<string, Error>(), hold = new Map<string, Promise<unknown>>(), after = new Map<string, () => void | Promise<void>>()
  const call = vi.fn(async (path: string, input?: unknown) => {
    const error = fail.get(path)
    if (error) throw error
    if (hold.has(path)) await hold.get(path)
    if (path === 'chat.saveAttachment') return { path: '/store/crop.png' }
    const result = await (mock.handles(path) ? mock.call(path, input) : extra(path, input))
    await after.get(path)?.()
    return result
  })
  const client = { connection: { url: `test://canvas-${++hosts}` }, call, watch: async () => {} } as unknown as WorkspaceClient
  return { client, call, mock, fail, hold, after, calls: path => call.mock.calls.filter(([name]) => name === path).map(([, input]) => input) }
}
