import { useCallback, useEffect, useRef, useState } from 'react'
import type { RoutineClient } from './bridge'

const POLL_MS = 60_000
const WARNING_DELAY_MS = 4000

type Snapshot<T> = { value: T | undefined; error: string; key: () => Promise<T> }

export const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Keep the confirmed value through background reads and failures. Workspace revisions can
 * coalesce behind a single read. A mutation response invalidates every older read. */
export function useRoutineResource<T>(client: RoutineClient, read: () => Promise<T>) {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>()
  const version = useRef(0)
  const commit = useCallback((update: (previous: T | undefined) => T | undefined) => {
    version.current++
    setSnapshot(previous => ({
      key: read,
      value: update(previous?.key === read ? previous.value : undefined),
      error: ''
    }))
  }, [read])

  useEffect(() => {
    let active = true
    let visible = false
    let running = false
    let dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      if (!active || !visible) return
      dirty = true
      if (running) return
      running = true
      clearTimeout(timer)
      try {
        while (active && visible && dirty) {
          dirty = false
          const generation = version.current
          try {
            const value = await read()
            if (!active || !visible || generation !== version.current) continue
            setSnapshot(previous => {
              if (previous?.key === read && !previous.error && JSON.stringify(previous.value) === JSON.stringify(value)) return previous
              return { key: read, value, error: '' }
            })
          } catch (error) {
            if (!active || !visible || generation !== version.current) continue
            const reason = message(error)
            setSnapshot(previous => previous?.key === read && previous.error === reason ? previous : {
              key: read,
              value: previous?.key === read ? previous.value : undefined,
              error: reason
            })
          }
        }
      } finally {
        running = false
        if (active && visible) timer = setTimeout(() => void refresh(), POLL_MS)
      }
    }
    const sync = () => {
      const next = client.visible() && document.visibilityState !== 'hidden'
      if (visible !== next) {
        visible = next
        version.current++
      }
      if (visible) void refresh()
      else clearTimeout(timer)
    }
    const stop = client.subscribe(sync)
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      active = false
      clearTimeout(timer)
      stop()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [client, read])

  const current = snapshot?.key === read ? snapshot : undefined
  const reason = current?.error ?? ''
  const [warn, setWarn] = useState(false)
  const failed = Boolean(reason)
  useEffect(() => {
    if (!failed) { setWarn(false); return }
    const timer = setTimeout(() => setWarn(true), WARNING_DELAY_MS)
    return () => clearTimeout(timer)
  }, [failed])
  return { value: current?.value, error: warn ? reason : '', commit }
}
