import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRefreshChannel } from '../../../view-ui/reads'
import { pollInForeground } from '../../../view-ui/reads'

type Snapshot<T> = { owner: object; value: T | null; loading: boolean; error: string | null }
type PendingRead = { generation: number; sequence: number; promise: Promise<unknown> }
type CacheEntry = { value: unknown; generation: number; sequence: number; applied: number; subscribers: number; pending?: PendingRead }
type ResourceIdentity = { scope: object; key: string }
const confirmed = new WeakMap<object, Map<string, CacheEntry>>()
function cacheEntry(identity?: ResourceIdentity): CacheEntry | undefined {
  if (!identity) return
  let entries = confirmed.get(identity.scope)
  if (!entries) { entries = new Map(); confirmed.set(identity.scope, entries) }
  let entry = entries.get(identity.key)
  if (!entry) { entry = { value: null, generation: 0, sequence: 0, applied: 0, subscribers: 0 }; entries.set(identity.key, entry) }
  return entry
}
export const noResourceSubscription = (_changed: () => void) => () => {}

/** A query owns its serial read channel. Explicit client/query identities keep
 * confirmed content across navigation; each mounted view still revalidates.
 * Mutation receipts fence older reads, including reads from another mount. */
export function useRefreshResource<T>(read: () => Promise<T>, subscribe: (changed: () => void) => () => void, active = true, initialValue: T | null = null, identity?: ResourceIdentity) {
  const cached = useMemo(() => cacheEntry(identity), [identity?.scope, identity?.key])
  const owner = useMemo(() => ({}), [read, subscribe, cached])
  const current = useRef({ owner, active })
  current.current = { owner, active }
  const channel = useRef<ReturnType<typeof createRefreshChannel<T>> | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot<T>>({ owner, value: cached?.value as T | null ?? initialValue, loading: active, error: null })
  const latest = useRef(snapshot)
  latest.current = snapshot
  const valueNow = useCallback(() => latest.current.owner === owner ? latest.current.value : cached?.value as T | null ?? null, [owner, cached])
  const publish = useCallback((value: T | null, loading: boolean, error: string | null) => {
    latest.current = { owner, value, loading, error }
    setSnapshot(latest.current)
  }, [owner])
  const isCurrent = useCallback(() => current.current.owner === owner && current.current.active && channel.current !== null, [owner])
  useEffect(() => {
    if (!active) return
    if (cached) cached.subscribers++
    let generation = 0, sequence = 0
    const next = createRefreshChannel(() => {
      generation = cached?.generation ?? 0
      if (cached?.pending?.generation === generation) {
        sequence = cached.pending.sequence
        return cached.pending.promise as Promise<T>
      }
      sequence = cached ? ++cached.sequence : 0
      const promise = read()
      if (cached) {
        const pending = { generation, sequence, promise }
        cached.pending = pending
        const settled = () => { if (cached.pending === pending) cached.pending = undefined }
        void promise.then(settled, settled)
      }
      return promise
    }, value => {
      if (current.current.owner !== owner) return
      if (cached) {
        if (generation !== cached.generation) { publish(cached.value as T | null, true, null); void next.refresh(); return }
        if (sequence >= cached.applied) { cached.value = value; cached.applied = sequence }
        else value = cached.value as T
      }
      publish(value, false, null)
    }, error => {
      if (current.current.owner !== owner) return
      if (cached && generation !== cached.generation) { publish(cached.value as T | null, true, null); void next.refresh(); return }
      publish(cached && cached.applied > 0 ? cached.value as T | null : valueNow(), false, error instanceof Error ? error.message : String(error))
    })
    channel.current = next
    publish(valueNow(), true, null)
    const changed = () => { if (cached) cached.generation++; next.invalidate(); void next.refresh() }
    const unsubscribe = subscribe(changed)
    const stopForeground = pollInForeground({ onForegroundChange: next.setEnabled, read: async () => { void next.refresh(); return null } })
    return () => {
      next.stop(); stopForeground(); unsubscribe()
      if (channel.current === next) channel.current = null
      if (cached) {
        cached.subscribers--
        // StrictMode can reconnect immediately. A real departure releases even
        // a read whose transport never settles, so a later visit can recover.
        queueMicrotask(() => { if (cached.subscribers === 0) cached.pending = undefined })
      }
    }
  }, [owner, active, read, subscribe, cached, publish, valueNow])
  const refresh = useCallback(() => {
    if (!isCurrent()) return
    if (cached) cached.generation++
    publish(valueNow(), true, null)
    channel.current!.invalidate(); void channel.current!.refresh()
  }, [isCurrent, cached, publish, valueNow])
  // Background snapshots owe a trailing read without discarding first content.
  const revalidate = useCallback(() => {
    if (isCurrent()) void channel.current!.refresh()
  }, [isCurrent])
  const commit = useCallback((update: (value: T | null) => T) => {
    if (!isCurrent()) return
    channel.current!.invalidate()
    const value = update(valueNow())
    if (cached) { cached.generation++; cached.value = value; cached.applied = ++cached.sequence }
    publish(value, false, null)
    void channel.current!.refresh()
  }, [isCurrent, cached, publish, valueNow])
  return { ...(snapshot.owner === owner ? snapshot : { value: cached?.value as T | null ?? null, loading: active, error: null }), owner, loading: active && (snapshot.owner !== owner || snapshot.loading), refresh, revalidate, commit, isCurrent }
}
