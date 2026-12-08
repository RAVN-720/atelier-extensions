// Adapter for migrated store source tests. Production storage always uses the mounting host scope.
import { beforeEach, afterEach, vi } from 'vitest'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import { readLocal, writeLocal, hasLocal, closeLocalForTests } from '@atelier-host/src/client/review-draft-storage'
beforeEach(() => {
  if (typeof globalThis.indexedDB === 'undefined') { vi.stubGlobal('indexedDB', indexedDB); vi.stubGlobal('IDBKeyRange', IDBKeyRange) }
  if (typeof globalThis.localStorage === 'undefined') { const rows = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => rows.set(key, value), removeItem: (key: string) => rows.delete(key), clear: () => rows.clear() }) }
  vi.stubGlobal('atelierView', { closeLocalForTests, getDrafts: async () => ({}), setDrafts: async () => {}, draftWindow: async () => ({ id: 'w', alive: ['w'] }), takeDrafts: async () => ({}), emit: () => {}, async requestHost(name: string, value: any) {
    if (name === 'localRead') return readLocal(value)
    if (name === 'localWrite') return writeLocal(value.puts, value.deletes)
    if (name === 'localHas') return hasLocal(value)
    if (name === 'decisionDraftsRead') return localStorage.getItem(`atelier.canvas.decisions:${value}`) ?? '{}'
    if (name === 'decisionDraftsWrite') {
      const key = `atelier.canvas.decisions:${value.scope}`, rows = JSON.parse(localStorage.getItem(key) ?? '{}')
      if (value.draft === null) delete rows[value.id]; else rows[value.id] = value.draft
      localStorage.setItem(key, JSON.stringify(rows)); return
    }
    throw new Error(`Unexpected test host request: ${name}`)
  } })
})
afterEach(async () => { await closeLocalForTests() })
// jsdom has no canvas for Excalidraw: the view's tests draw on a stand-in.
vi.mock('@excalidraw/excalidraw', () => import('./excalidraw-fake'))
vi.mock('@excalidraw/excalidraw/index.css', () => ({}))
