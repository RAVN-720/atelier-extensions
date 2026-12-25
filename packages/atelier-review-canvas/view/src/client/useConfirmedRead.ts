import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { pollInForeground } from '../../../../../view-ui/reads'
import { watchClient } from '../../../../../view-ui/watch'
import { useSustainedText } from '../../../../../view-ui/useSustained'
import type { WorkspaceTransport } from './transport'

type Snapshot<T> = { value: T | undefined; error: string | null }
type Reader<T> = {
  read(signal: AbortSignal): Promise<T>
  interval(value: T | undefined, error: string | null): number | null
  merge(previous: T | undefined, next: T): T
  watchChanges: boolean
}
type Query<T> = {
  subscribe(listener: () => void, reader: { current: Reader<T> }): () => void
  getSnapshot(): Snapshot<T>
  reload(): void
  refreshSoon(): void
  update(change: (value: T | undefined) => T): void
}
const empty = { value: undefined, error: null }
const idle: Query<never> = { subscribe: () => () => {}, getSnapshot: () => empty, reload: () => {}, refreshSoon: () => {}, update: () => {} }
const queries = new WeakMap<WorkspaceTransport, Map<string, Query<unknown>>>()

/** A key identifies one authoritative resource and read range. Subscribers share
 * a request owner and confirmed value, but keep their current reader callbacks. */
function queryFor<T>(client: WorkspaceTransport, key: string): Query<T> {
  let cache = queries.get(client)
  if (!cache) { cache = new Map(); queries.set(client, cache) }
  const found = cache.get(key)
  if (found) return found as Query<T>
  let snapshot: Snapshot<T> = empty
  let poll: ReturnType<typeof pollInForeground> | undefined
  let unwatch = () => {}
  let nativeActive = true
  const listeners = new Map<() => void, { current: Reader<T> }>()
  const publish = (next: Snapshot<T>) => {
    if (snapshot.error === next.error && JSON.stringify(snapshot.value) === JSON.stringify(next.value)) return
    snapshot = next
    for (const listener of [...listeners.keys()]) listener()
  }
  // Explicit user/mutation intent retires all older reads, even if abort is ignored.
  const reload = () => {
    poll?.()
    poll = undefined
    if (!listeners.size || !nativeActive) return
    poll = pollInForeground({ read: async signal => {
      const reader = listeners.values().next().value?.current
      if (!reader) return null
      try {
        const value = await reader.read(signal)
        if (signal.aborted || !listeners.size) return null
        publish({ value: reader.merge(snapshot.value, value), error: null })
      } catch (error) {
        if (signal.aborted || !listeners.size) return null
        publish({ value: snapshot.value, error: error instanceof Error ? error.message : String(error) })
      }
      return listeners.values().next().value?.current.interval(snapshot.value, snapshot.error) ?? null
    } })
  }
  // Background evidence is not a new user intent: finish the current read first.
  const refreshSoon = () => poll?.now()
  const background = () => { nativeActive = false; poll?.(); poll = undefined }
  const resume = () => { nativeActive = true; reload() }
  const query: Query<T> = {
    getSnapshot: () => snapshot,
    reload,
    refreshSoon,
    update: change => publish({ value: change(snapshot.value), error: snapshot.error }),
    subscribe(listener, reader) {
      listeners.set(listener, reader)
      if (listeners.size === 1) {
        nativeActive = true
        document.addEventListener('atelier:background', background)
        document.addEventListener('atelier:resume', resume)
        reload()
        unwatch = watchClient(client, () => {
          if ([...listeners.values()].some(reader => reader.current.watchChanges)) refreshSoon()
        })
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size) return
        poll?.(); poll = undefined
        unwatch()
        document.removeEventListener('atelier:background', background)
        document.removeEventListener('atelier:resume', resume)
      }
    }
  }
  cache.set(key, query as Query<unknown>)
  return query
}

/** Confirmed values survive remounts and failed reads. Null keys disable reads;
 * SSE and refreshSoon coalesce without cancelling, while reload fences old work.
 * Callers using the same key must read and merge the same resource/range. */
export function useConfirmedRead<T>(client: WorkspaceTransport | null, key: string | null, read: (signal: AbortSignal) => Promise<T>, intervalMs: (value: T | undefined, error: string | null) => number | null = () => 5000, merge: (previous: T | undefined, next: T) => T = (_, next) => next, { enabled = true, watchChanges = true }: { enabled?: boolean; watchChanges?: boolean } = {}) {
  const reader = useRef({ read, interval: intervalMs, merge, watchChanges })
  reader.current = { read, interval: intervalMs, merge, watchChanges }
  const query = useMemo(() => client === null || key === null ? idle as Query<T> : queryFor<T>(client, key), [client, key])
  const subscribe = useCallback((listener: () => void) => enabled ? query.subscribe(listener, reader) : () => {}, [query, enabled])
  const snapshot = useSyncExternalStore(subscribe, query.getSnapshot, query.getSnapshot)
  const error = useSustainedText(snapshot.error)
  return { value: snapshot.value, error: error || null, rawError: snapshot.error, reload: query.reload, refreshSoon: query.refreshSoon, update: query.update }
}
