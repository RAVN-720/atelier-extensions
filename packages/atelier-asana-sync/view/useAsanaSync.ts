import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExternalViewBridge as ViewBridge, ViewState } from '../../../view-ui/bridge'
import type { SyncView } from './contracts'
import { createRefreshChannel } from '../../../view-ui/reads'
import { useSustainedText } from '../../../view-ui/useSustainedText'

export const ns = 'atelier-asana-sync'
type Request = { id: string; path: string; input: unknown }
export const nextId = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
export const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const definitive = (error: unknown) => error instanceof Error && (error as Error & { definitive?: boolean }).definitive === true
const isView = (value: unknown): value is SyncView => !!value && typeof value === 'object' && Array.isArray((value as SyncView).rules)
const runningPollMs = 3000

/**
 * The settings page's copy of the sync: one read channel for `state`, and
 * writes that keep their request id until the host answers, so a write whose
 * answer was lost is retried as the same request instead of a second one.
 */
export function useAsanaSync(view: ViewBridge) {
  const [frame, setFrame] = useState<ViewState>({ active: false, params: {} })
  useEffect(() => view.onState(setFrame), [view])
  const { active, revision } = frame
  const [data, setData] = useState<SyncView | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [writing, setWriting] = useState<string | null>(null)
  const [lockedLook, setLockedLook] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const pending = useRef<Request | null>(null)
  const writingRef = useRef(false)
  const reader = useRef<ReturnType<typeof createRefreshChannel<SyncView>> | null>(null)

  useEffect(() => {
    const channel = createRefreshChannel(
      () => view.call(`${ns}.state`) as Promise<SyncView>,
      value => { setData(value); setReadError(null) },
      error => setReadError(message(error))
    )
    reader.current = channel
    return () => { channel.stop(); reader.current = null }
  }, [view])

  useEffect(() => {
    const channel = reader.current
    if (!channel) return
    const update = () => {
      const visible = active && document.visibilityState !== 'hidden'
      channel.setEnabled(visible)
      if (visible) void channel.refresh()
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [active, revision, view])

  // A scheduled run shows up as running; its counts arrive when it ends.
  useEffect(() => {
    if (!data?.running || !active) return
    const timer = setTimeout(() => void reader.current?.refresh(), runningPollMs)
    return () => clearTimeout(timer)
  }, [data, active])

  useEffect(() => {
    if (!writing) { setLockedLook(false); return }
    const timer = setTimeout(() => setLockedLook(true), 1000)
    return () => clearTimeout(timer)
  }, [writing])

  const send = async <T>(request: Request): Promise<T | undefined> => {
    if (writingRef.current) return
    writingRef.current = true
    pending.current = request
    setWriting(request.path); setWriteError(null)
    try {
      const result = await view.call(request.path, request.input, request.id)
      pending.current = null
      setUncertain(false)
      if (isView(result)) {
        // A read started before the write cannot overwrite its receipt.
        reader.current?.invalidate()
        setData(result); setReadError(null)
      }
      return result as T
    } catch (error) {
      const unknown = !definitive(error)
      if (!unknown) pending.current = null
      setWriteError(message(error)); setUncertain(unknown)
      return undefined
    } finally {
      writingRef.current = false
      setWriting(null)
    }
  }

  /** Runs one settings write; resolves to its result, or undefined when it failed. */
  const write = <T = SyncView>(name: string, input: unknown = {}) => send<T>({ id: nextId(), path: `${ns}.${name}`, input })
  const retryWrite = () => pending.current ? send(pending.current) : Promise.resolve(undefined)
  const clearWriteError = () => { if (!uncertain) setWriteError(null) }
  const read = useCallback(<T>(name: string, input: unknown) => view.call(`${ns}.${name}`, input) as Promise<T>, [view])
  const retryRead = useCallback(() => { setReadError(null); void reader.current?.refresh() }, [])
  const openExternal = useCallback((url: string) => view.openExternal(url), [view])

  const staleError = useSustainedText(data ? readError : null)
  return { active, data, readError, staleError, writeError, writing, lockedLook, uncertain, write, retryWrite, clearWriteError, read, retryRead, openExternal }
}

export type AsanaSync = ReturnType<typeof useAsanaSync>
