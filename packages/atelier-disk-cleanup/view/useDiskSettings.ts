import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExternalViewBridge as ViewBridge, ViewState } from '../../../view-ui/bridge'
import type { DiskCleanupStatus } from './contracts'
import { createRefreshChannel } from '../../../view-ui/reads'
import { useSustainedText } from '../../../view-ui/useSustainedText'

type Request = { id: string; input: { enabled: boolean } }
const nextId = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const definitive = (error: unknown) => error instanceof Error && (error as Error & { definitive?: boolean }).definitive === true

export function useDiskSettings(view: ViewBridge) {
  const [state, setState] = useState<ViewState>({ active: false, params: {} })
  useEffect(() => view.onState(setState), [view])
  const { active, revision } = state
  const [status, setStatus] = useState<DiskCleanupStatus | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [writing, setWriting] = useState(false)
  const [lockedLook, setLockedLook] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const pending = useRef<Request | null>(null)
  const writingRef = useRef(false)
  const reader = useRef<ReturnType<typeof createRefreshChannel<DiskCleanupStatus>> | null>(null)

  useEffect(() => {
    const channel = createRefreshChannel(
      () => view.call('diskCleanup.status') as Promise<DiskCleanupStatus>,
      value => { setStatus(value); setReadError(null) },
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

  useEffect(() => {
    if (!writing) { setLockedLook(false); return }
    const timer = setTimeout(() => setLockedLook(true), 1000)
    return () => clearTimeout(timer)
  }, [writing])

  const retryRead = useCallback(() => {
    setReadError(null)
    void reader.current?.refresh()
  }, [])

  const save = async (enabled: boolean) => {
    if (!active || writingRef.current) return
    writingRef.current = true
    const request = pending.current ?? { id: nextId(), input: { enabled } }
    pending.current = request
    setWriting(true); setWriteError(null); setSaved(false)
    try {
      const result = await view.call('diskCleanup.saveSettings', request.input, request.id) as DiskCleanupStatus
      // A response started before the save cannot overwrite its receipt.
      reader.current?.invalidate()
      setStatus(result); setReadError(null); setSaved(true); setUncertain(false)
      pending.current = null
      void reader.current?.refresh()
    } catch (error) {
      const unknown = !definitive(error)
      if (!unknown) pending.current = null
      setWriteError(message(error)); setUncertain(unknown)
    } finally {
      writingRef.current = false
      setWriting(false)
    }
  }

  const retryWrite = () => {
    const receipt = pending.current
    if (receipt) void save(receipt.input.enabled)
  }

  const staleError = useSustainedText(status ? readError : null)
  return { active, status, readError, staleError, writeError, saved, writing, lockedLook, uncertain, save, retryRead, retryWrite }
}
