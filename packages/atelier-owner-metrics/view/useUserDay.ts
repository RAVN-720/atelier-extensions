import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { UserDayReport } from '@atelier-shared/contracts/owners'
import type { WorkspaceClient } from './transport'
import { pollInForeground } from '../../../view-ui/reads'
import { watchClient } from '../../../view-ui/watch'
import { useSustainedText } from '../../../view-ui/useSustained'
import { localDate, shiftDate } from './local-date'

export const userDate = (at = Date.now()) => localDate(at)
type Snapshot = { value: UserDayReport | undefined; error: string | null }
type Query = { subscribe(listener: () => void): () => void; getSnapshot(): Snapshot; reload(): void }
const empty: Snapshot = { value: undefined, error: null }
const idle = { subscribe: (_listener: () => void) => () => {}, getSnapshot: () => empty, reload: () => {} }
type DayCache = { active: Map<string, Query>; recent: Map<string, Snapshot> }
const queries = new WeakMap<WorkspaceClient, DayCache>()

/** The profile and chat share one request owner and one immutable snapshot per date.
 * Per-component polling over a shared cache can leave equal reads unrendered or let an older
 * response replace newer evidence. Every refresh here claims one intent for all subscribers. */
function queryFor(client: WorkspaceClient, date: string): Query {
  let cache = queries.get(client)
  if (!cache) {
    cache = { active: new Map(), recent: new Map() }
    queries.set(client, cache)
  }
  const { active, recent } = cache
  return {
    getSnapshot: () => active.get(date)?.getSnapshot() ?? recent.get(date) ?? empty,
    reload: () => active.get(date)?.reload(),
    subscribe(listener) {
      let query = active.get(date)
      if (!query) {
        query = openQuery(client, date, recent.get(date) ?? empty, snapshot => {
          active.delete(date)
          // The card reads today and yesterday. Keep those two recent snapshots
          // across remounts, without retaining old requests or subscriptions.
          if (snapshot !== empty) recent.set(date, snapshot)
          while (recent.size > 2) recent.delete(recent.keys().next().value!)
        })
        recent.delete(date)
        active.set(date, query)
      }
      return query.subscribe(listener)
    }
  }
}

function openQuery(client: WorkspaceClient, date: string, initial: Snapshot, close: (snapshot: Snapshot) => void): Query {
  let snapshot = initial, generation = 0, nativeActive = true
  let stopPoll = () => {}, stopWatch = () => {}, refreshSoon = () => {}
  const listeners = new Set<() => void>()
  const publish = (next: Snapshot) => {
    if (snapshot.error === next.error && JSON.stringify(snapshot.value) === JSON.stringify(next.value)) return
    snapshot = next
    for (const listener of [...listeners]) listener()
  }
  const reload = () => {
    const intent = ++generation
    stopPoll()
    if (!listeners.size || !nativeActive) return
    const poll = pollInForeground({ read: async signal => {
      try {
        const value = await client.call<UserDayReport>('owners.userDay', { date }, undefined, signal)
        if (signal.aborted || intent !== generation || !listeners.size) return null
        publish({ value, error: null })
      } catch (error) {
        if (signal.aborted || intent !== generation || !listeners.size) return null
        publish({ value: snapshot.value, error: error instanceof Error ? error.message : String(error) })
      }
      return 60_000
    } })
    stopPoll = poll
    refreshSoon = poll.now
  }
  const background = () => { nativeActive = false; generation++; stopPoll() }
  const resume = () => { nativeActive = true; reload() }
  const query: Query = {
    getSnapshot: () => snapshot,
    reload,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        nativeActive = true
        document.addEventListener('atelier:background', background)
        document.addEventListener('atelier:resume', resume)
        reload(); stopWatch = watchClient(client, () => refreshSoon())
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size) return
        generation++
        stopPoll(); stopWatch()
        close(snapshot)
        document.removeEventListener('atelier:background', background)
        document.removeEventListener('atelier:resume', resume)
      }
    }
  }
  return query
}

/** Confirmed values survive refresh/remount. Local dates isolate the cache across midnight. */
export function useUserDay(client: WorkspaceClient, enabled = true, offsetDays = 0) {
  const [today, setToday] = useState(() => userDate())
  useEffect(() => {
    const tick = () => setToday(userDate())
    const timer = setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [])
  const date = shiftDate(today, offsetDays)
  const query = useMemo(() => enabled ? queryFor(client, date) : idle, [client, date, enabled])
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot)
  const error = useSustainedText(snapshot.error)
  return { value: snapshot.value, error: error || null, reload: query.reload }
}
