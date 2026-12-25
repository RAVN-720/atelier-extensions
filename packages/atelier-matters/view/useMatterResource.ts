import { useCallback, useEffect, useRef, useState } from 'react'
import { createRefreshChannel } from '../../../view-ui/reads'

/** Confirmed reads per bridge + key, so a remount shows the last read at once. */
const confirmed = new WeakMap<object, Map<string, unknown>>()

export function useMatterResource<T>(read: () => Promise<T>, active: boolean, revision?: number, cache?: { scope: object; key: string }) {
  const cacheRef = useRef(cache)
  cacheRef.current = cache
  const [snapshot, setSnapshot] = useState<{ read: typeof read; value: T | null; error: string | null }>()
  const channel = useRef<ReturnType<typeof createRefreshChannel<T>> | null>(null)

  useEffect(() => {
    const next = createRefreshChannel(read,
      value => {
        const target = cacheRef.current
        if (target) {
          const scoped = confirmed.get(target.scope) ?? new Map<string, unknown>()
          scoped.set(target.key, value)
          confirmed.set(target.scope, scoped)
        }
        setSnapshot({ read, value, error: null })
      },
      error => setSnapshot(previous => ({
        read,
        value: previous?.read === read ? previous.value : null,
        error: error instanceof Error ? error.message : String(error)
      })))
    channel.current = next
    return () => {
      next.stop()
      channel.current = null
    }
  }, [read])

  useEffect(() => {
    const next = channel.current
    if (!next) return
    const syncVisibility = () => {
      const visible = active && document.visibilityState !== 'hidden'
      next.setEnabled(visible)
      if (visible) void next.refresh()
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => document.removeEventListener('visibilitychange', syncVisibility)
  }, [read, active, revision])

  const refreshAfterWrite = useCallback(() => {
    channel.current?.invalidate()
    void channel.current?.refresh()
  }, [])
  const cached = cache ? (confirmed.get(cache.scope)?.get(cache.key) as T | undefined) ?? null : null
  return { value: (snapshot?.read === read ? snapshot.value : null) ?? cached, error: snapshot?.read === read ? snapshot.error : null, refreshAfterWrite }
}

export function useSustainedText(error: string | null): string | null {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!error) { setShown(false); return }
    const timer = setTimeout(() => setShown(true), 4000)
    return () => clearTimeout(timer)
  }, [error])
  return shown ? error : null
}
