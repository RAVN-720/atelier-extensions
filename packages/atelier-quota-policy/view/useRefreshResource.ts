import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRefreshChannel, pollInForeground } from '../../../view-ui/reads'

type Snapshot<T> = { owner: object; value: T | null; error: string | null }
type PendingRead = { generation: number; sequence: number; promise: Promise<unknown> }
type CacheEntry = { value: unknown; generation: number; sequence: number; applied: number; subscribers: number; pending?: PendingRead }
// Only the confirmed settings are shared across remounts of a view.
// Sprint snapshots remain local and follow the current panel revision.
const confirmed = new WeakMap<object, CacheEntry>()
function settingsEntry(client: object) {
  let entry = confirmed.get(client)
  if (!entry) {
    entry = { value: null, generation: 0, sequence: 0, applied: 0, subscribers: 0 }
    confirmed.set(client, entry)
  }
  return entry
}

/** Mutation receipts fence older reads, including reads from another mount. */
export function useRefreshResource<T>(read: () => Promise<T>, active: boolean, settingsClient?: object) {
  const cacheKey = settingsClient ? 'system.quotaSettings' : 'system.budget'
  const cached = settingsClient && settingsEntry(settingsClient)
  const owner = useMemo(() => ({}), [read, cached])
  const current = useRef({ owner, active })
  current.current = { owner, active }
  const channel = useRef<ReturnType<typeof createRefreshChannel<T>> | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot<T>>({ owner, value: cached?.value as T | null ?? null, error: null })
  const latest = useRef(snapshot)
  latest.current = snapshot
  const valueNow = useCallback(() => latest.current.owner === owner ? latest.current.value : cached?.value as T | null ?? null, [owner, cached])
  const publish = useCallback((value: T | null, error: string | null) => {
    latest.current = { owner, value, error }
    setSnapshot(latest.current)
  }, [owner])
  const isCurrent = useCallback(() => current.current.owner === owner && current.current.active && channel.current !== null, [owner])
  useEffect(() => {
    if (!active) return
    if (cached) cached.subscribers++
    let generation = 0, sequence = 0
    let disposed = false
    if (!valueNow()) void readConfirmed<T>(cacheKey).then(value => {
      if (!disposed && current.current.owner === owner && value != null && !valueNow() && !cached?.applied) publish(value, null)
    })
    const next = createRefreshChannel(() => {
      generation = cached?.generation ?? 0
      if (cached?.pending?.generation === generation) {
        sequence = cached.pending.sequence
        return cached.pending.promise as Promise<T>
      }
      sequence = cached ? ++cached.sequence : 0
      const promise = trackRead(read(), cacheKey)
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
        if (generation !== cached.generation) { publish(cached.value as T | null, null); void next.refresh(); return }
        if (sequence >= cached.applied) { cached.value = value; cached.applied = sequence }
        else value = cached.value as T
      }
      saveConfirmed(cacheKey, value)
      publish(value, null)
    }, error => {
      if (current.current.owner !== owner) return
      if (cached && generation !== cached.generation) { publish(cached.value as T | null, null); void next.refresh(); return }
      publish(cached && cached.applied > 0 ? cached.value as T | null : valueNow(), error instanceof Error ? error.message : String(error))
    })
    channel.current = next
    publish(valueNow(), null)
    const stopForeground = pollInForeground({ onForegroundChange: next.setEnabled, read: async () => { void next.refresh(); return null } })
    return () => {
      disposed = true
      next.stop(); stopForeground()
      if (channel.current === next) channel.current = null
      if (cached) {
        cached.subscribers--
        // StrictMode can reconnect immediately. A real departure releases even
        // a read whose transport never settles, so a later visit can recover.
        queueMicrotask(() => { if (cached.subscribers === 0) cached.pending = undefined })
      }
    }
  }, [owner, active, read, cached, publish, valueNow, cacheKey])
  const refresh = useCallback(() => {
    if (!isCurrent()) return
    if (cached) cached.generation++
    publish(valueNow(), null)
    channel.current!.invalidate(); void channel.current!.refresh()
  }, [isCurrent, cached, publish, valueNow])
  const commit = useCallback((value: T) => {
    if (!isCurrent()) return
    channel.current!.invalidate()
    if (cached) { cached.generation++; cached.value = value; cached.applied = ++cached.sequence }
    saveConfirmed(cacheKey, value)
    publish(value, null)
    void channel.current!.refresh()
  }, [isCurrent, cached, publish, cacheKey])
  return { value: valueNow(), error: snapshot.owner === owner ? snapshot.error : null, refresh, commit }
}
