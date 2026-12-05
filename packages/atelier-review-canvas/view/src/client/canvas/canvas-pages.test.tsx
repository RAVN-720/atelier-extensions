import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasDetail, CanvasList } from '../../shared/contracts/canvas'
import type { WorkspaceClient } from '../transport'
import { closeLocalForTests } from './canvas-db'
import { createCanvasMock, type MockCanvas } from './canvas-mock'
import { canvasStore, resetCanvasStoresForTests } from './canvas-store'

beforeEach(() => { vi.stubGlobal('indexedDB', indexedDB); vi.stubGlobal('IDBKeyRange', IDBKeyRange) })
afterEach(async () => { resetCanvasStoresForTests(); await closeLocalForTests(); vi.unstubAllGlobals() })

const page = (over: Partial<MockCanvas>): MockCanvas => ({ id: 'c', key: 'k', title: 't', decisionVisitId: null, docs: [{ pages: [] }], revisions: [{ rev: 1, visitId: null, recordId: null, createdAt: 5 }], threads: [], seen: {}, ...over })

describe('canvas mock: task pages, as the daemon answers them', () => {
  const mock = () => createCanvasMock({ taskId: 'task', image: async () => null, canvases: [
    page({ id: 'canvas', key: 'design' }),
    page({ id: 'doc', key: 'summary', kind: 'doc', producer: { nodeId: 'n', name: '總結' }, docs: [{ pages: [], markdown: 'a' }, { pages: [], markdown: 'b' }],
      revisions: [{ rev: 1, visitId: null, recordId: null, createdAt: 5 }, { rev: 2, visitId: null, recordId: null, createdAt: 6 }] })
  ] })
  it('lists other kinds only for a caller that asks, with kind, createdAt and producer', () => {
    const list = (input: object) => (mock().call('canvas.list', input) as CanvasList).canvases.map(entry => [entry.id, entry.kind, entry.createdAt, entry.producer?.name ?? null])
    expect(list({ taskId: 'task' })).toEqual([['canvas', 'canvas', 5, null]])
    expect(list({ taskId: 'task', kinds: true })).toEqual([['canvas', 'canvas', 5, null], ['doc', 'doc', 5, '總結']])
  })
  it('names a changed body and marks it seen only on pages that have one', async () => {
    const canvases = mock()
    expect((canvases.call('canvas.get', { canvasId: 'doc' }) as CanvasDetail).changedPages).toEqual(['body'])
    expect(canvases.call('canvas.markSeen', { canvasId: 'doc', pageId: 'body', rev: 2 })).toEqual({ ok: true })
    expect((canvases.call('canvas.get', { canvasId: 'doc' }) as CanvasDetail).seen).toEqual({ body: 2 })
    expect(() => canvases.call('canvas.markSeen', { canvasId: 'canvas', pageId: 'body', rev: 1 })).toThrow()
  })
})

describe('canvas store: task pages', () => {
  it('reads a doc page again only when its own revision or version moves, not on writes elsewhere on the task', async () => {
    const mock = createCanvasMock({ taskId: 'task', image: async () => null, canvases: [page({ id: 'canvas', key: 'design', docs: [{ pages: [{ id: 'p', title: 'p', blocks: [] }] }] }), page({ id: 'doc', key: 'summary', kind: 'doc', docs: [{ pages: [], markdown: 'a' }] })] })
    const reads: string[] = []
    const client = { connection: { url: 'mock://task-pages' }, call: async (path: string, input: { canvasId?: string }) => {
      if (path === 'canvas.get') reads.push(input.canvasId!)
      return mock.call(path, input)
    } } as unknown as WorkspaceClient
    const store = canvasStore(client, 'task')
    await store.refresh(); store.open('canvas'); store.open('doc'); await store.reread()
    expect(reads.sort()).toEqual(['canvas', 'doc'])
    reads.length = 0
    mock.publish('canvas', doc => ({ ...doc, pages: [{ id: 'p', title: 'p2', blocks: [] }] })); await store.reread()
    expect(reads).toEqual(['canvas'])
    reads.length = 0
    mock.publish('doc', doc => ({ ...doc, markdown: 'b' })); await store.reread()
    expect(reads.sort()).toEqual(['canvas', 'doc'])
    expect(store.get().details.doc.doc.markdown).toBe('b')
  })
})
