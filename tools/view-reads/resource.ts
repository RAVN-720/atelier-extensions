import { readConfirmed, saveConfirmed, trackRead } from '../../view-ui/confirmed'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { message, useChannel } from './channel'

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
  const [snapshot, setSnapshot] = useState<{ query: typeof query; value: T | null; error: string | null; live: boolean }>()
  const callbacks = useMemo(() => ({
    read: () => trackRead(query.read(), key?.split(':', 1)[0]),
    apply(value: T) {
      remember(query.id, value)
      if (query.id) saveConfirmed(query.id.key, value)
      setSnapshot(previous => previous?.query === query && previous.live && previous.error === null &&
        JSON.stringify(previous.value) === JSON.stringify(value) ? previous : { query, value, error: null, live: true })
    },
    fail(error: unknown) {
      setSnapshot(previous => ({
        query,
        value: previous?.query === query ? previous.value : remembered<T>(query.id),
        live: previous?.query === query && previous.live,
        error: message(error)
      }))
    }
  }), [query])
  useEffect(() => {
    if (!active || !query.id || remembered(query.id) !== null) return
    let disposed = false
    void readConfirmed<T>(query.id.key).then(value => {
      if (disposed || value == null || remembered(query.id) !== null) return
      setSnapshot(previous => previous?.query === query && previous.value !== null ? previous :
        { query, value, error: previous?.query === query ? previous.error : null, live: false })
    })
    return () => { disposed = true }
  }, [active, query])
  const channel = useChannel(callbacks, active, revision)
  const refreshAfterWrite = useCallback(() => {
    channel.current?.invalidate()
    void channel.current?.refresh()
  }, [channel])

  const current = snapshot?.query === query ? snapshot : undefined
  return { live: current?.live ?? false, refreshAfterWrite, value: current?.value ?? (current ? null : remembered<T>(identity)), error: current?.error ?? null }
}
