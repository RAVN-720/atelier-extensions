import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import type { OwnerAvatar, OwnerMention, OwnerProfile, OwnerSummary } from '@atelier-shared/contracts/owners'
import { pollInForeground } from '../../../view-ui/reads'
import { watchClient } from '../../../view-ui/watch'
import { useSustainedText } from '../../../view-ui/useSustained'
import type { WorkspaceTransport } from './transport'

const POLL_MS = 5000
/** Confirmed values outlive remounts; a failed or pending read never clears them. */
const confirmed = new WeakMap<WorkspaceTransport, Map<string, unknown>>()
export const confirmedFor = (client: WorkspaceTransport) => { let m = confirmed.get(client); if (!m) { m = new Map(); confirmed.set(client, m) } return m }

const fingerprint = (value: unknown) => JSON.stringify(value)

/** Foreground read loop for one key. `read` returns the confirmed value; a failure keeps the last one. */
export function useConfirmedRead<T>(client: WorkspaceTransport, key: string | null, read: (signal: AbortSignal) => Promise<T>, intervalMs: (value: T | undefined) => number = () => POLL_MS, merge: (previous: T | undefined, next: T) => T = (_, next) => next) {
  const [, render] = useReducer(n => n + 1, 0)
  const errors = useRef(new Map<string, string>())
  const wake = useRef<(() => void) | null>(null)
  const poke = useRef<(() => void) | null>(null)
  const readRef = useRef(read); readRef.current = read
  const intervalRef = useRef(intervalMs); intervalRef.current = intervalMs
  const mergeRef = useRef(merge); mergeRef.current = merge
  useEffect(() => {
    if (key === null) return
    let stopPolling = () => {}, disposed = false
    const start = () => {
      stopPolling()
      const poll = pollInForeground({ read: async signal => {
        const store = confirmedFor(client)
        try {
          const read = await readRef.current(signal)
          if (signal.aborted || disposed) return null
          const value = mergeRef.current(store.get(key) as T | undefined, read)
          if (fingerprint(store.get(key)) !== fingerprint(value) || errors.current.get(key)) { store.set(key, value); errors.current.delete(key); render() }
        } catch (error) {
          if (signal.aborted || disposed) return null
          errors.current.set(key, error instanceof Error ? error.message : String(error)); render()
        }
        return intervalRef.current(store.get(key) as T | undefined)
      } })
      stopPolling = poll
      poke.current = poll.now
    }
    wake.current = start
    start()
    // The bus announces owner changes; refresh now instead of waiting for the poll. One stream serves every read on this client.
    const unwatch = watchClient(client, () => wake.current?.())
    return () => { disposed = true; wake.current = null; poke.current = null; stopPolling(); unwatch() }
  }, [client, key])
  const reload = useCallback(() => wake.current?.(), [])
  /** Read now without cancelling a read in flight (streaming updates); one more read follows it. */
  const refreshSoon = useCallback(() => poke.current?.(), [])
  /** Writes a confirmed value from outside the poll (an older page, say); the next read merges over it. */
  const update = useCallback((change: (value: T | undefined) => T) => {
    if (key === null) return
    const store = confirmedFor(client)
    store.set(key, change(store.get(key) as T | undefined)); render()
  }, [client, key])
  const value = key === null ? undefined : confirmedFor(client).get(key) as T | undefined
  const error = useSustainedText(key === null ? null : errors.current.get(key))
  return { value, error: error || null, reload, refreshSoon, update }
}

export function useOwnerProfile(client: WorkspaceTransport, ownerId: string | null) {
 const { value, error } = useConfirmedRead<OwnerProfile>(client, ownerId && `owner:${ownerId}`, signal => client.call('owners.get', {ownerId}, undefined, signal))
 return {profile:value ?? null,error}
}
