import { useCallback, useEffect, useRef, useState } from 'react'
import { readConfirmed, saveConfirmed, trackRead } from './confirmed'
import { createRefreshChannel } from './reads'
import type { ViewBridge } from './bridge'

// Connection views receive vault labels, never the secret. Keep labels and
// presence but do not persist grants, authorization flows or broker handles.
function label(item: { name?: string; scope?: string; projectName?: string; missing?: boolean; saved?: boolean }) {
  if (!item) return item
  const { name, scope, projectName, missing, saved } = item
  return { name, scope, projectName, missing, saved }
}

export function settingsPreview<T>(data: T): T {
  return JSON.parse(JSON.stringify(data, (key, value) => {
    if (/token|password|secret|apiKey|authorization|grant|broker|installUrl|webhook/i.test(key)) return undefined
    if (key === 'pending' && value?.url) return undefined
    if (key === 'credential') return label(value)
    if (key === 'credentials' && value) {
      return Object.fromEntries(Object.keys(value).map(field => [field, label(value[field])]))
    }
    return value
  }))
}

/** Shared by connection pages and the task-specific Linear panel. The host
 * isolates view versions. A delayed disk read cannot replace a live response. */
export function useConnectionRead<T>(read: () => Promise<T>, key: unknown = 'connections', active?: boolean) {
  const scope = JSON.stringify(key)
  const [snapshot, apply] = useState<{ scope: string; data: T }>()
  const reader = useRef(read)
  reader.current = read
  const channel = useRef<ReturnType<typeof createRefreshChannel<T>> | null>(null)
  const reload = useCallback(() => {
    channel.current?.invalidate()
    return channel.current?.refresh()
  }, [])
  useEffect(() => {
    let live = false, closed = false, visible = false, restored = false
    const next = createRefreshChannel(() => trackRead(reader.current(), scope), value => {
      live = true
      apply(old => old?.scope === scope && JSON.stringify(old.data) === JSON.stringify(value) ? old : { scope, data: value })
      saveConfirmed(scope, settingsPreview(value))
    })
    channel.current = next
    let revision: number | undefined
    function show({ active, revision: incoming }: { active: boolean; revision?: number }) {
      next.setEnabled(active)
      if (active && (!visible || revision !== incoming)) {
        if (!restored) {
          restored = true
          void readConfirmed<T>(scope).then(data => {
            if (data != null && !closed && !live) apply(old => old?.scope === scope ? old : { scope, data })
          })
        }
        void next.refresh()
      }
      revision = incoming
      visible = active
    }
    const host = (globalThis as unknown as { atelierView: ViewBridge }).atelierView
    const off = active === undefined ? host.onState(show) : undefined
    if (active !== undefined) show({ active })
    const timer = setInterval(() => { if (visible) void next.refresh() }, 15000)
    return () => {
      closed = true
      channel.current = null
      next.stop()
      void trackRead(Promise.resolve(), scope)
      off?.()
      clearInterval(timer)
    }
  }, [scope, active])
  return [snapshot?.scope === scope ? snapshot.data : undefined, reload] as const
}
