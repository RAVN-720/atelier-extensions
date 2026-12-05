import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { WorkspaceClient } from '../transport'
import { addComment, readComments, removeComment, updateComment, type ScreenComment } from './screen-comments'

/**
 * Screen comment drafts, per device and per (daemon, task, stage visit). They
 * stay in memory for this app session and in IndexedDB across reloads.
 * Cleared only after the decision that carried them was accepted.
 */
const DATABASE = 'atelier-screen-comments'
const DRAFTS = 'drafts'

type Entry = {
  comments: ScreenComment[]
  ready: boolean
  /** Bumped on every local change so a late storage read never overwrites it. */
  revision: number
  listeners: Set<() => void>
  /** The dock asks the report to open its viewer on a case. */
  openRequest: { caseId: string; seq: number } | null
}
const entries = new Map<string, Entry>()
let database: Promise<IDBDatabase> | null = null

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'))
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    // Version 2 dropped the voice clip store: a recording is only transcribed into the text.
    const request = indexedDB.open(DATABASE, 2)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(DRAFTS)) db.createObjectStore(DRAFTS)
      if (db.objectStoreNames.contains('audio')) db.deleteObjectStore('audio')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); database = null }
      resolve(db)
    }
    request.onerror = () => { database = null; reject(request.error) }
    request.onblocked = () => { database = null; reject(new Error('IndexedDB blocked')) }
  })
  return database
}

async function run<T>(store: string, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode)
    let result: T | undefined
    const request = work(tx.objectStore(store))
    if (request) request.onsuccess = () => { result = request.result }
    tx.oncomplete = () => resolve(result)
    tx.onabort = tx.onerror = () => reject(tx.error)
  })
}

const hostOf = (client: Pick<WorkspaceClient, 'connection'>) => (client as Partial<WorkspaceClient>).connection?.url ?? ''
export const screenCommentKey = (client: Pick<WorkspaceClient, 'connection'>, taskId: string, visitId: string) => JSON.stringify([hostOf(client), taskId, visitId])

function entryFor(key: string): Entry {
  let entry = entries.get(key)
  if (entry) return entry
  const created: Entry = { comments: [], ready: false, revision: 0, listeners: new Set(), openRequest: null }
  entries.set(key, created)
  const revision = created.revision
  void run<unknown>(DRAFTS, 'readonly', store => store.get(key)).then(value => {
    if (created.revision === revision) created.comments = readComments(value)
  }).catch(() => {}).finally(() => { created.ready = true; emit(created) })
  return created
}

function emit(entry: Entry) { for (const listener of entry.listeners) listener() }

function commit(key: string, entry: Entry, comments: ScreenComment[]) {
  entry.comments = comments
  entry.revision++
  emit(entry)
  void run(DRAFTS, 'readwrite', store => { if (comments.length) store.put(comments, key); else store.delete(key) }).catch(() => {})
}

export interface ScreenCommentsApi {
  comments: ScreenComment[]
  /** False until the stored draft has been read; nothing is counted before it. */
  ready: boolean
  add: (comment: ScreenComment) => void
  update: (id: string, patch: Partial<Pick<ScreenComment, 'text'>>) => void
  remove: (id: string) => void
  /** The draft as it is now, for a command that runs before the next render. */
  current: () => ScreenComment[]
  /** After an accepted decision: drop the comments it carried, keeping any added or reworded since. */
  clear: (sent: Array<Pick<ScreenComment, 'id' | 'text'>>) => void
  requestOpen: (caseId: string) => void
  openRequest: { caseId: string; seq: number } | null
}

let openSeq = 0
/** The stage decision's screen comment draft, shared by the report viewer and the dock. */
export function useScreenComments(client: Pick<WorkspaceClient, 'connection'>, taskId: string, visitId: string): ScreenCommentsApi {
  const key = screenCommentKey(client, taskId, visitId)
  const entry = entryFor(key)
  const subscribe = useCallback((listener: () => void) => {
    entry.listeners.add(listener)
    return () => { entry.listeners.delete(listener) }
  }, [entry])
  const comments = useSyncExternalStore(subscribe, () => entry.comments)
  const ready = useSyncExternalStore(subscribe, () => entry.ready)
  const openRequest = useSyncExternalStore(subscribe, () => entry.openRequest)
  return useMemo(() => ({
    comments, ready, openRequest,
    add: comment => commit(key, entry, addComment(entry.comments, comment)),
    update: (id, patch) => commit(key, entry, updateComment(entry.comments, id, patch)),
    remove: id => commit(key, entry, removeComment(entry.comments, id)),
    current: () => entry.comments,
    clear: sent => commit(key, entry, entry.comments.filter(comment => !sent.some(item => item.id === comment.id && item.text === comment.text))),
    requestOpen: caseId => { entry.openRequest = { caseId, seq: ++openSeq }; emit(entry) }
  }), [comments, ready, openRequest, key, entry])
}

/** Tests start from an empty store. */
export function resetScreenCommentsForTest() {
  entries.clear()
  const pending = database
  database = null
  void pending?.then(db => db.close()).catch(() => {})
}
