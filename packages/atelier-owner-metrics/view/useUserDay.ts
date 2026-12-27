import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { UserDayReport } from '@atelier-shared/contracts/owners'
import type { WorkspaceClient } from './transport'
import { pollInForeground } from '../../../view-ui/reads'
import { watchClient } from '../../../view-ui/watch'
import { useSustainedText } from '../../../view-ui/useSustained'
import display from './kpi-display.json'
import type { OwnerScoreboard } from '@atelier-shared/contracts/atelier-owner'
import type { OwnerProfile } from '@atelier-shared/contracts/owners'
import { localDate, shiftDate } from './local-date'

export const userDate = (at = Date.now()) => localDate(at)
type Snapshot<T> = { value: T | undefined; error: string | null }
type Query<T> = { subscribe(listener: () => void): () => void; getSnapshot(): Snapshot<T>; reload(): void }
type Cache<T> = { active: Map<string, Query<T>>; recent: Map<string, Snapshot<T>> }
type Plan = typeof display.reads.day
type Read<T> = (client: WorkspaceClient, key: string, signal: AbortSignal) => Promise<T>
const empty: Snapshot<never> = { value: undefined, error: null }
const idle: Query<never> = { subscribe: () => () => {}, getSnapshot: () => empty, reload: () => {} }

/** Share one current request per key. Keep only inactive snapshots in the bounded partition. */
function reader<T>(plan: Plan, read: Read<T>) {
  const queries = new WeakMap<WorkspaceClient, Cache<T>>()
  return function useRead(client: WorkspaceClient, key: string | null) {
    const query = useMemo(() => key === null ? idle : queryFor(queries, client, key, plan, read), [client, key])
    const snapshot = useSyncExternalStore<Snapshot<T>>(query.subscribe, query.getSnapshot, query.getSnapshot)
    const error = useSustainedText(snapshot.error)
    return { value: snapshot.value, error: error || null, reload: query.reload }
  }
}

function queryFor<T>(queries: WeakMap<WorkspaceClient, Cache<T>>, client: WorkspaceClient, key: string, plan: Plan, read: Read<T>): Query<T> {
  let cache = queries.get(client)
  if (!cache) {
    cache = { active: new Map(), recent: new Map() }
    queries.set(client, cache)
  }
  const { active, recent } = cache
  return {
    getSnapshot: () => active.get(key)?.getSnapshot() ?? recent.get(key) ?? empty,
    reload: () => active.get(key)?.reload(),
    subscribe(listener) {
      let query = active.get(key)
      if (!query) {
        query = openQuery(client, key, plan, read, recent.get(key) ?? empty, snapshot => {
          active.delete(key)
          if (snapshot !== empty) recent.set(key, snapshot)
          while (recent.size > plan.recent) recent.delete(recent.keys().next().value!)
        })
        recent.delete(key)
        active.set(key, query)
      }
      return query.subscribe(listener)
    }
  }
}

function openQuery<T>(client: WorkspaceClient, key: string, plan: Plan, read: Read<T>, initial: Snapshot<T>, close: (snapshot: Snapshot<T>) => void): Query<T> {
  let snapshot = initial, generation = 0, nativeActive = true
  let stopPoll = () => {}, stopWatch = () => {}, refreshSoon = () => {}
  const listeners = new Set<() => void>()
  const publish = (next: Snapshot<T>) => {
    if (snapshot.error === next.error && JSON.stringify(snapshot.value) === JSON.stringify(next.value)) return
    snapshot = next
    for (const listener of [...listeners]) listener()
  }
  const cacheKey = [plan === display.reads.day ? 'owners.userDay' : plan === display.reads.board ? 'owner.scoreboard' : 'owners.get.metrics', key]
  if (snapshot.value === undefined) void readConfirmed<T>(cacheKey).then(value => {
    if (listeners.size && snapshot.value === undefined && value !== undefined) publish({ ...snapshot, value })
  })
  const reload = () => {
    const intent = ++generation
    stopPoll()
    if (!listeners.size || !nativeActive) return
    const poll = pollInForeground({ read: async signal => {
      try {
        const value = await trackRead(read(client, key, signal), cacheKey)
        if (signal.aborted || intent !== generation || !listeners.size) return null
        saveConfirmed(cacheKey, value)
        publish({ value, error: null })
      } catch (error) {
        if (signal.aborted || intent !== generation || !listeners.size) return null
        publish({ value: snapshot.value, error: error instanceof Error ? error.message : String(error) })
      }
      return plan.interval
    } })
    stopPoll = poll
    refreshSoon = poll.now
  }
  const background = () => { nativeActive = false; generation++; stopPoll() }
  const resume = () => { nativeActive = true; reload() }
  const query: Query<T> = {
    getSnapshot: () => snapshot,
    reload,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        nativeActive = true
        document.addEventListener('atelier:background', background)
        document.addEventListener('atelier:resume', resume)
        reload(); stopWatch = watchClient(client, plan.interrupt ? reload : () => refreshSoon())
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

const useDay = reader(display.reads.day, (client, date, signal) =>
  client.call<UserDayReport>('owners.userDay', { date }, undefined, signal))
export const useScoreboard = reader(display.reads.board, (client, _, signal) =>
  client.call<OwnerScoreboard>('owner.scoreboard', { days: display.days }, undefined, signal))
export const useOwnerMetrics = reader(display.reads.profile, async (client, ownerId, signal) => {
  const profile = await client.call<OwnerProfile>('owners.get', { ownerId }, undefined, signal)
  return profile.metrics.filter(metric => metric.status === 'active')
})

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
  return useDay(client, enabled ? date : null)
}
