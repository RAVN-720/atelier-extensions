import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ExternalViewBridge, ViewState } from '../../view-ui/bridge'
import { useSustained } from '../../view-ui/useSustained'
import { useSustainedText } from '../../view-ui/useSustainedText'
import { message, useChannel } from './channel'
import policy from './receipts.json'

type Request = { id: string; path: string; input: unknown }
const definitive = (error: unknown) => error instanceof Error && (error as Error & { definitive?: boolean }).definitive === true

export function useSettings<T>(view: ExternalViewBridge, kind: 'disk' | 'asana', path: string, nextId: () => string) {
  const [{ active, revision }, setFrame] = useState<ViewState>({ active: false, params: {} })
  useEffect(() => view.onState(setFrame), [view])
  const [data, setData] = useState<T | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [writing, setWriting] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const pending = useRef<Request | null>(null)
  const busy = useRef(false)
  const query = useMemo(() => ({
    read: () => view.call(path) as Promise<T>,
    apply(value: T) { setData(value); setReadError(null) },
    fail(error: unknown) { setReadError(message(error)) }
  }), [view, path])
  const reader = useChannel(query, active, revision)
  const refresh = useCallback(() => { void reader.current?.refresh() }, [reader])
  const retryRead = useCallback(() => { setReadError(null); refresh() }, [refresh])

  // An omitted path requests replay. Never mint a second id for a lost answer.
  const send = async <R>(path?: string, input?: unknown): Promise<R | undefined> => {
    const flags = (active ? policy.active : 0) | (busy.current ? policy.busy : 0)
      | (pending.current ? policy.pending : 0) | (path === undefined ? policy.retry : 0)
    const action = policy[kind].admit[flags]
    if (action === 'Ignore') return
    const request = action === 'Replay' ? pending.current! : { id: nextId(), path: path!, input }
    busy.current = true
    pending.current = request
    setWriting(request.path); setWriteError(null); setSaved(false)
    try {
      const result = await view.call(request.path, request.input, request.id)
      pending.current = null
      setUncertain(false); setSaved(true)
      const rules = Array.isArray((result as { rules?: unknown } | null)?.rules)
      const effect = policy[kind].receipt[Number(rules)]
      if (effect !== 'Ignore') {
        reader.current?.invalidate()
        query.apply(result as T)
        if (effect === 'Revalidate') refresh()
      }
      return result as R
    } catch (error) {
      const unknown = !definitive(error)
      if (!unknown) pending.current = null
      setWriteError(message(error)); setUncertain(unknown)
    } finally {
      busy.current = false
      setWriting(null)
    }
  }
  const retryWrite = () => send()
  const clearWriteError = () => { if (!uncertain) setWriteError(null) }
  const lockedLook = useSustained(!!writing, 1000)
  const staleError = useSustainedText(data ? readError : null)
  return { active, data, readError, staleError, writeError, writing, lockedLook, saved, uncertain, send, retryWrite, clearWriteError, refresh, retryRead }
}
