import { useEffect, useRef } from 'react'
import { createRefreshChannel } from '../../view-ui/reads'

export const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Bind callbacks to the same query as the read, including its cache identity. */
export function useChannel<T>(query: { read: () => Promise<T>; apply: (value: T) => void; fail: (error: unknown) => void }, active: boolean, revision?: number) {
  const channel = useRef<ReturnType<typeof createRefreshChannel<T>> | null>(null)
  useEffect(() => {
    const next = createRefreshChannel(query.read, query.apply, query.fail)
    channel.current = next
    return () => { next.stop(); channel.current = null }
  }, [query])

  useEffect(() => {
    const next = channel.current!
    const update = () => {
      const visible = active && document.visibilityState !== 'hidden'
      next.setEnabled(visible)
      if (visible) void next.refresh()
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [query, active, revision])
  return channel
}
