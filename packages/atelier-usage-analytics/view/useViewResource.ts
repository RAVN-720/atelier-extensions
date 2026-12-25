import { useEffect, useRef, useState } from 'react'
import { createRefreshChannel } from '../../../view-ui/reads'

type ResourceIdentity = { scope: object; key: string }
const confirmed = new WeakMap<object, Map<string, unknown>>()
const remembered = <T>(identity?: ResourceIdentity) => identity ? confirmed.get(identity.scope)?.get(identity.key) as T | undefined ?? null : null
function remember(identity: ResourceIdentity | undefined, value: unknown) {
  if (!identity) return
  let entries = confirmed.get(identity.scope)
  if (!entries) { entries = new Map(); confirmed.set(identity.scope, entries) }
  entries.set(identity.key, value)
}

/** An explicit view/query identity keeps confirmed content across navigation;
 * each mounted view still revalidates it. */
export function useViewResource<T>(read: () => Promise<T>, active: boolean, revision?: number, identity?: ResourceIdentity) {
  const scope = identity?.scope, key = identity?.key
  const ident = useRef(identity)
  ident.current = identity
  const [snapshot, setSnapshot] = useState<{ read: typeof read; value: T | null; error: string | null }>()
  const channel = useRef<ReturnType<typeof createRefreshChannel<T>> | null>(null)

  useEffect(() => {
    const id = ident.current
    const next = createRefreshChannel(read,
      value => { remember(id, value); setSnapshot({ read, value, error: null }) },
      error => setSnapshot(previous => ({
        read,
        value: previous?.read === read ? previous.value : remembered<T>(id),
        error: error instanceof Error ? error.message : String(error)
      })))
    channel.current = next
    return () => {
      next.stop()
      channel.current = null
    }
  }, [read, scope, key])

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

  const current = snapshot?.read === read ? snapshot : undefined
  return { value: current?.value ?? (current ? null : remembered<T>(identity)), error: current?.error ?? null }
}

export function useSustainedText(error: string | null): string | null {
  const [shown, setShown] = useState<string | null>(null)
  useEffect(() => {
    if (!error) { setShown(null); return }
    const timer = setTimeout(() => setShown(error), 4000)
    return () => clearTimeout(timer)
  }, [error])
  return shown === error ? shown : null
}
