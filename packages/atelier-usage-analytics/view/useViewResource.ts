import { useEffect, useMemo, useRef, useState } from 'react'
import { createRefreshChannel } from '../../../view-ui/reads'

type ResourceIdentity = { scope: object; key: string }
// Bound account and time-window history per bridge. Mounted readers keep
// their own snapshot, including through failed refreshes.
const RECENT_REPORTS = 32
const confirmed = new WeakMap<object, Map<string, unknown>>()
const remembered = <T>(identity?: ResourceIdentity) => identity ? confirmed.get(identity.scope)?.get(identity.key) as T | undefined ?? null : null
function remember(identity: ResourceIdentity | undefined, value: unknown) {
  if (!identity) return
  let entries = confirmed.get(identity.scope)
  if (!entries) { entries = new Map(); confirmed.set(identity.scope, entries) }
  entries.delete(identity.key)
  entries.set(identity.key, value)
  if (entries.size > RECENT_REPORTS) entries.delete(entries.keys().next().value!)
}

/** An explicit view/query identity keeps confirmed content across navigation;
 * each mounted view still revalidates it. */
export function useViewResource<T>(read: () => Promise<T>, active: boolean, revision?: number, identity?: ResourceIdentity) {
  const scope = identity?.scope, key = identity?.key
  const query = useMemo(() => ({ read, id: scope && key !== undefined ? { scope, key } : undefined }), [read, scope, key])
  const [snapshot, setSnapshot] = useState<{ query: typeof query; value: T | null; error: string | null }>()
  const channel = useRef<ReturnType<typeof createRefreshChannel<T>> | null>(null)

  useEffect(() => {
    const { id, read } = query
    const next = createRefreshChannel(read,
      value => { remember(id, value); setSnapshot({ query, value, error: null }) },
      error => setSnapshot(previous => ({
        query,
        value: previous?.query === query ? previous.value : remembered<T>(id),
        error: error instanceof Error ? error.message : String(error)
      })))
    channel.current = next
    return () => {
      next.stop()
      channel.current = null
    }
  }, [query])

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
  }, [query, active, revision])

  const current = snapshot?.query === query ? snapshot : undefined
  return { value: current?.value ?? (current ? null : remembered<T>(identity)), error: current?.error ?? null }
}
