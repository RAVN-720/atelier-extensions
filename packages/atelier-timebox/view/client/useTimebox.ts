import viewCatalog from '../../messages.compiled.json'
import { compiledMessages } from '../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { CalendarSources, DayPlan, DayView, PlanningDraft, ReplanProposal, ScheduleRuleEffect, ScheduleRules, TimeboxNow, TimeboxProcedureName, TimeboxProcedures } from '../../src/shared/contracts/timebox'
import { CommandAttempts } from './command-attempts'
import { pollInForeground } from '../../../../view-ui/reads'
import { watchClient } from '../../../../view-ui/watch'
import type { WorkspaceTransport } from './transport'
import { useSustainedText } from '../../../../view-ui/useSustained'
import { localDate } from './timebox-format'
import { liveNow, nextBoundary, NO_EDITS, type PlanningEdits } from './timebox-live'

/** Reads and writes for timeboxing over the shared workspace transport (`/mobile/call`).
 * Every read is one shared owner per client and key: the badge, the day panel and a
 * screen subscribe to the same request and the same confirmed value. Recent confirmed values
 * outlive remounts and failed reads; `timebox:changed` arrives as a workspace change. */

type Input<K extends TimeboxProcedureName> = TimeboxProcedures[K]['input']
type Output<K extends TimeboxProcedureName> = TimeboxProcedures[K]['output']

export function callTimebox<K extends TimeboxProcedureName>(client: WorkspaceTransport, path: K, input: Input<K>, requestId?: string, signal?: AbortSignal): Promise<Output<K>> {
  return client.call<Output<K>>(path, input, requestId, signal)
}

export const NOW_POLL_MS = 30_000
export const DAY_POLL_MS = 60_000

interface Snapshot<T> { value: T | undefined; error: string | null; receivedAt: number }
interface Query<T> {
  subscribe(listener: () => void): () => void
  getSnapshot(): Snapshot<T>
  /** Restart the read loop now. */
  reload(): void
  /** Read soon without cancelling a read in flight. */
  poke(): void
  /** A confirmed value from a command's answer. */
  set(value: T): void
}

// Keep recent day, projection and draft reads for fast remounts. The fixed
// now, calendar and rules keys can have pending writes and are never evicted.
class Registry extends Map<string, Query<unknown>> {
  readonly inactive = new Set<string>()
  retire(key: string) {
    if (key === NOW_KEY || key === CALENDARS_KEY || key === RULES_KEY) return
    this.inactive.add(key)
    if (this.inactive.size > 32) {
      const oldest = this.inactive.values().next().value!
      this.inactive.delete(oldest)
      this.delete(oldest)
    }
  }
}
const registries = new WeakMap<WorkspaceTransport, Registry>()
const fingerprint = (value: unknown) => JSON.stringify(value)
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function queryFor<T>(client: WorkspaceTransport, key: string, read: (signal: AbortSignal) => Promise<T>, intervalMs: number): Omit<Query<T>, 'set'> {
  // Rendering (including abandoned React renders) must not allocate a cache
  // entry. Resolve the current owner at subscription, even after eviction.
  const current = () => registries.get(client)?.get(key) as Query<T> | undefined
  return {
    subscribe: listener => (current() ?? openQuery(client, key, read, intervalMs)).subscribe(listener),
    getSnapshot: () => current()?.getSnapshot() ?? EMPTY,
    reload: () => current()?.reload(),
    poke: () => current()?.poke()
  }
}

function openQuery<T>(client: WorkspaceTransport, key: string, read: (signal: AbortSignal) => Promise<T>, intervalMs: number): Query<T> {
  let registry = registries.get(client)
  if (!registry) { registry = new Registry(); registries.set(client, registry) }
  let snapshot: Snapshot<T> = EMPTY
  let generation = 0
  let poll: ReturnType<typeof pollInForeground> | null = null
  let stopWatch: (() => void) | undefined
  function onForegroundChange(visible: boolean) {
    if (visible) stopWatch ??= watchClient(client, () => query.poke())
    else { const stop = stopWatch; stopWatch = undefined; stop?.() }
  }
  const listeners = new Set<() => void>()
  const publish = (next: Snapshot<T>) => {
    const same = next.error === snapshot.error && fingerprint(next.value) === fingerprint(snapshot.value)
    snapshot = next
    if (same) return
    for (const listener of [...listeners]) listener()
  }
  const reload = () => {
    const intent = ++generation
    poll?.(); poll = null
    if (!listeners.size) return
    poll = pollInForeground({ onForegroundChange, stopOnNull: true, isActive: () => client.active !== false, read: async signal => {
      try {
        const value = await read(signal)
        if (signal.aborted || intent !== generation) return null
        publish({ value, error: null, receivedAt: Date.now() })
      } catch (error) {
        if (signal.aborted || intent !== generation) return null
        // A failed read keeps the confirmed value; only the error changes.
        publish({ ...snapshot, error: message(error) })
      }
      return intervalMs
    } })
  }
  const query: Query<T> = {
    getSnapshot: () => snapshot,
    reload,
    poke: () => { if (poll) poll.now(); else reload() },
    set: value => publish({ value, error: null, receivedAt: Date.now() }),
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) { registry.inactive.delete(key); reload() }
      return () => {
        if (!listeners.delete(listener) || listeners.size) return
        generation++
        const dispose = poll; poll = null
        registry.retire(key)
        onForegroundChange(false)
        dispose?.()
      }
    }
  }
  registry.set(key, query as Query<unknown>)
  return query
}

const EMPTY: Snapshot<never> = { value: undefined, error: null, receivedAt: 0 }
const idle: Query<never> = { subscribe: () => () => {}, getSnapshot: () => EMPTY, reload: () => {}, poke: () => {}, set: () => {} }

function useQuery<T>(client: WorkspaceTransport | null, key: string | null, read: (client: WorkspaceTransport, signal: AbortSignal) => Promise<T>, intervalMs: number) {
  // The read belongs to this key. A later date selected by one subscriber
  // must never redirect the other subscribers’ requests.
  const query = useMemo(() => client && key ? queryFor<T>(client, key, signal => read(client, signal), intervalMs) : idle as Query<T>, [client, key, intervalMs])
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot)
  // Background-read errors show only once they last; the next good read clears them.
  const error = useSustainedText(snapshot.error)
  return { value: snapshot.value, error, receivedAt: snapshot.receivedAt, reload: query.reload, poke: query.poke }
}

const dayKey = (date: string) => `timebox:day:${date}`
const DAY_VIEW = 'timebox:dayview:'
const dayViewKey = (date: string) => `${DAY_VIEW}${date}`
const DRAFT = 'timebox:draft:'
const draftKey = (date: string) => `${DRAFT}${date}`
const NOW_KEY = 'timebox:now'

/** The estimated host clock: the last read's `at` plus local time since it arrived. */
function useHostClock(now: TimeboxNow | undefined, receivedAt: number): number {
  const skew = now ? now.at - receivedAt : 0
  const [, tick] = useReducer(n => n + 1, 0)
  const at = Date.now() + skew
  useEffect(() => {
    // Wake on the next whole minute of the host clock: that is when 「剩 N 分」 changes.
    const wait = 60_000 - (at % 60_000) + 50
    const timer = setTimeout(tick, wait)
    const visible = () => { if (document.visibilityState !== 'hidden') tick() }
    document.addEventListener('visibilitychange', visible)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', visible) }
  }, [at])
  return at
}

export interface TimeboxNowRead {
  /** Live: the host's answer with the countdown run forward to `clock`. */
  now: TimeboxNow | undefined
  /** The host clock estimate, epoch ms. */
  clock: number
  error: string
  reload(): void
}

/** `timebox.now`, refreshed on `timebox:changed`, a slow poll and each block boundary; the countdown runs locally between reads. */
export function useTimeboxNow(client: WorkspaceTransport | null): TimeboxNowRead {
  const { value, error, receivedAt, reload, poke } = useQuery<TimeboxNow>(client, NOW_KEY, (c, signal) => callTimebox(c, 'timebox.now', undefined, undefined, signal), NOW_POLL_MS)
  const clock = useHostClock(value, receivedAt)
  const now = useMemo(() => value && liveNow(value, clock), [value, clock])
  const boundary = now ? nextBoundary(now, clock) : null
  useEffect(() => {
    if (boundary === null) return
    // A little after the boundary, so the host has moved on when it is asked.
    const timer = setTimeout(poke, Math.max(0, boundary - clock) + 1500)
    return () => clearTimeout(timer)
  }, [boundary]) // eslint-disable-line react-hooks/exhaustive-deps
  return { now, clock, error, reload }
}

/** `timebox.day`; `null` = confirmed no plan, `undefined` = not read yet. */
export function useTimeboxDay(client: WorkspaceTransport | null, date: string | null) {
  const { value, error, reload } = useQuery<DayPlan | null>(client, date && dayKey(date), (c, signal) => callTimebox(c, 'timebox.day', { date: date! }, undefined, signal), DAY_POLL_MS)
  return { plan: value, error, reload }
}

/** `timebox.dayView` for the desktop day panel: any date, planned or not (a projection with its unplaced items). */
export function useTimeboxDayView(client: WorkspaceTransport | null, date: string | null) {
  const { value, error, reload } = useQuery<DayView>(client, date && dayViewKey(date), (c, signal) => callTimebox(c, 'timebox.dayView', { date: date! }, undefined, signal), DAY_POLL_MS)
  return { view: value, error, reload }
}

export function usePlanningDraft(client: WorkspaceTransport | null, date: string | null) {
  const { value, error, reload } = useQuery<PlanningDraft>(client, date && draftKey(date), (c, signal) => callTimebox(c, 'timebox.planningDraft', { date: date! }, undefined, signal), DAY_POLL_MS)
  return { draft: value, error, reload }
}

/** Today's date from the host once it has answered, the device's until then. */
export function timeboxToday(now: TimeboxNow | undefined, clock: number): string {
  return now?.date ?? localDate(clock)
}

function isPlan(value: unknown): value is DayPlan {
  return Boolean(value && typeof value === 'object' && 'blocks' in value && 'date' in value && 'revision' in value)
}

/**
 * A command's answer is confirmed data: a plan it returns replaces that day's reads, and `now` is asked again.
 * A projection (revision 0: a day not planned yet, from removeBlock) only updates the day view; `timebox.day` stays null.
 * Every day view in use is asked again too, since a saved item or a repeat can land on a day the answer does not carry.
 */
function confirmCommand(client: WorkspaceTransport, result: unknown) {
  const plan = isPlan(result) ? result : result && typeof result === 'object' && 'plan' in result && isPlan((result as { plan: unknown }).plan) ? (result as { plan: DayPlan }).plan : null
  const registry = registries.get(client)
  if (plan && plan.revision > 0) (registry?.get(dayKey(plan.date)) as Query<DayPlan | null> | undefined)?.set(plan)
  if (plan) {
    const view = registry?.get(dayViewKey(plan.date)) as Query<DayView> | undefined
    const shown = view?.getSnapshot().value
    if (view && (shown || plan.revision > 0)) view.set(plan.revision > 0 ? { date: plan.date, planned: true, plan, unplaced: [] } : { ...shown!, plan })
  }
  registry?.get(NOW_KEY)?.poke()
  if (plan) registry?.get(draftKey(plan.date))?.poke()
  for (const [key, query] of registry ?? []) if (key.startsWith(DAY_VIEW)) query.poke()
}

export type TimeboxRun = <K extends TimeboxProcedureName>(path: K, input: Input<K>) => Promise<Output<K> | undefined>
/** A write's outcome with its refusal kept, for callers that act on the reason (a stale proposal). `busy`: another write was in flight, nothing was sent. */
export type TimeboxOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown; busy?: true }
export type TimeboxAttempt = <K extends TimeboxProcedureName>(path: K, input: Input<K>) => Promise<TimeboxOutcome<Output<K>>>

/** One timebox write at a time. A write in flight gates other writes, never reads.
 * An unknown outcome keeps its request ID for the retry; a refusal shows at once.
 * `run` reports a refusal in `error`; `attempt` hands it to the caller instead. */
export function useTimeboxCommands(client: WorkspaceTransport | null) {
  const attempts = useRef(new CommandAttempts())
  const inflight = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [busy, setBusy] = useState<TimeboxProcedureName | null>(null)
  const [error, setError] = useState('')
  const attempt: TimeboxAttempt = useCallback(async (path, input) => {
    if (!client || inflight.current) return { ok: false, error: null, busy: true }
    inflight.current = true
    const entry = attempts.current.begin(JSON.stringify({ path, input }))
    setBusy(path)
    try {
      const result = await callTimebox(client, path, input, entry.id)
      attempts.current.accept(entry)
      confirmCommand(client, result)
      return { ok: true, value: result }
    } catch (failure) {
      attempts.current.reject(entry, failure)
      return { ok: false, error: failure }
    } finally {
      inflight.current = false
      if (mounted.current) setBusy(null)
    }
  }, [client])
  const run: TimeboxRun = useCallback(async (path, input) => {
    if (!client || inflight.current) return undefined
    setError('')
    const outcome = await attempt(path, input)
    if (outcome.ok) return outcome.value
    if (!outcome.busy && mounted.current) setError(message(outcome.error))
    return undefined
  }, [client, attempt])
  const clearError = useCallback(() => setError(''), [])
  return { run, attempt, busy, error, clearError }
}

export type TimeboxCommands = ReturnType<typeof useTimeboxCommands>

const editStores = new WeakMap<WorkspaceTransport, Map<string, PlanningEdits>>()
/** The user's planning choices for a date, kept across screen visits until committed. */
export function usePlanningEdits(client: WorkspaceTransport | null, date: string | null): [PlanningEdits, (change: (edits: PlanningEdits) => PlanningEdits) => void] {
  const [, render] = useReducer(n => n + 1, 0)
  const store = client ? editStores.get(client) ?? (editStores.set(client, new Map()), editStores.get(client)!) : null
  const edits = (date && store?.get(date)) || NO_EDITS
  const update = useCallback((change: (edits: PlanningEdits) => PlanningEdits) => {
    if (!store || !date) return
    store.set(date, change(store.get(date) ?? NO_EDITS)); render()
  }, [store, date])
  return [edits, update]
}

export function clearPlanningEdits(client: WorkspaceTransport, date: string) { editStores.get(client)?.delete(date) }

const CALENDARS_KEY = 'timebox:calendars'
const selectedIds = (sources: CalendarSources, overrides: ReadonlyMap<string, boolean>) =>
  sources.calendars.filter(entry => overrides.get(entry.id) ?? entry.selected).map(entry => entry.id)

export interface CalendarSourcesRead {
  /** Confirmed sources; `undefined` until the first read. */
  sources: CalendarSources | undefined
  /** A read failure that lasted. */
  error: string
  /** Whether a calendar shows checked: the user's pending choice, else the confirmed one. */
  checked(id: string): boolean
  /** Saves at once with the full id list; a refused save reverts the rows it carried and sets `saveError`. */
  toggle(id: string, selected: boolean): void
  saveError: string
  /** `timebox.googleAuthStart`: the consent page's address. */
  startAuth(): Promise<{ ok: true; url: string } | { ok: false; error: string }>
  /** `timebox.googleAuthFinish` with the address the browser stopped at; the answer replaces the sources. */
  finishAuth(address: string): Promise<{ ok: true } | { ok: false; error: string }>
}

/** The day panel's 日曆 view: read when the view opens and on workspace changes; checkbox saves run one at a time,
 * each with the latest full selection, while the list stays as the user left it. */
export function useCalendarSources(client: WorkspaceTransport | null): CalendarSourcesRead {
  const { value, error } = useQuery<CalendarSources>(client, CALENDARS_KEY, (c, signal) => callTimebox(c, 'timebox.calendarSources', undefined, undefined, signal), DAY_POLL_MS)
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const latest = useRef(overrides)
  const [saveError, setSaveError] = useState('')
  const chain = useRef<Promise<void>>(Promise.resolve())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const update = useCallback((change: (map: Map<string, boolean>) => void) => {
    const next = new Map(latest.current); change(next)
    latest.current = next
    if (mounted.current) setOverrides(next)
  }, [])
  const confirm = useCallback((next: CalendarSources) => {
    if (!client) return
    const query = registries.get(client)?.get(CALENDARS_KEY) as Query<CalendarSources> | undefined
    query?.set(next)
    // Meetings come from the new selection: every day in use is read again.
    confirmCommand(client, next)
  }, [client])

  const flush = useCallback(async () => {
    if (!client) return
    const query = registries.get(client)?.get(CALENDARS_KEY) as Query<CalendarSources> | undefined
    const confirmed = query?.getSnapshot().value
    const sent = new Map(latest.current)
    if (!confirmed || !sent.size) return
    // A row the user changed again while this save ran keeps their newer choice.
    const settle = () => update(map => { for (const [id, wanted] of sent) if (map.get(id) === wanted) map.delete(id) })
    const calendarIds = selectedIds(confirmed, sent)
    if (fingerprint(calendarIds) === fingerprint(selectedIds(confirmed, new Map()))) { settle(); return }
    try {
      const next = await callTimebox(client, 'timebox.selectCalendars', { calendarIds })
      confirm(next)
      settle()
      if (mounted.current) setSaveError('')
    } catch (failure) {
      // The rows this save carried go back to the confirmed state; later choices stay and save next.
      settle()
      if (mounted.current) setSaveError(message(failure))
    }
  }, [client, confirm, update])

  const toggle = useCallback((id: string, selected: boolean) => {
    update(map => { map.set(id, selected) })
    setSaveError('')
    chain.current = chain.current.then(flush, flush)
  }, [flush, update])

  const startAuth = useCallback(async () => {
    if (!client) return { ok: false as const, error: uiText('還沒連上主機') }
    try { return { ok: true as const, url: (await callTimebox(client, 'timebox.googleAuthStart', undefined)).url } }
    catch (failure) { return { ok: false as const, error: message(failure) } }
  }, [client])
  const finishAuth = useCallback(async (address: string) => {
    if (!client) return { ok: false as const, error: uiText('還沒連上主機') }
    try { confirm(await callTimebox(client, 'timebox.googleAuthFinish', { address })); return { ok: true as const } }
    catch (failure) { return { ok: false as const, error: message(failure) } }
  }, [client, confirm])

  const checked = useCallback((id: string) => overrides.get(id) ?? value?.calendars.find(entry => entry.id === id)?.selected ?? false, [overrides, value])
  return { sources: value, error, checked, toggle, saveError, startAuth, finishAuth }
}

const RULES_KEY = 'timebox:scheduleRules'

export type RuleWrite = { ok: true } | { ok: false; error: string }
export interface ScheduleRulesRead {
  /** Confirmed rules and the projects a rule can name; `undefined` until the first read. */
  rules: ScheduleRules | undefined
  /** A read failure that lasted. */
  error: string
  /** `timebox.saveScheduleRule`: a new rule without `id`, else an edit. The answer replaces the list. */
  save(rule: { id?: string; text: string; effect: ScheduleRuleEffect | null }): Promise<RuleWrite>
  remove(id: string): Promise<RuleWrite>
}

/** The day panel's 排程規則 view. A saved rule changes what planning offers: the drafts and day views in use are read again. */
export function useScheduleRules(client: WorkspaceTransport | null): ScheduleRulesRead {
  const { value, error } = useQuery<ScheduleRules>(client, RULES_KEY, (c, signal) => callTimebox(c, 'timebox.scheduleRules', undefined, undefined, signal), DAY_POLL_MS)
  const write = useCallback(async (send: (c: WorkspaceTransport) => Promise<ScheduleRules>): Promise<RuleWrite> => {
    if (!client) return { ok: false, error: uiText('還沒連上主機') }
    try {
      const next = await send(client)
      const registry = registries.get(client)
      ;(registry?.get(RULES_KEY) as Query<ScheduleRules> | undefined)?.set(next)
      confirmCommand(client, next)
      for (const [key, query] of registry ?? []) if (key.startsWith(DRAFT)) query.poke()
      return { ok: true }
    } catch (failure) { return { ok: false, error: message(failure) } }
  }, [client])
  const save = useCallback((rule: { id?: string; text: string; effect: ScheduleRuleEffect | null }) =>
    write(c => callTimebox(c, 'timebox.saveScheduleRule', { ...rule, author: 'user' })), [write])
  const remove = useCallback((id: string) => write(c => callTimebox(c, 'timebox.removeScheduleRule', { id })), [write])
  return { rules: value, error, save, remove }
}

export type TimeboxView = 'main' | 'report' | 'replan'

/** Report → proposal → 套用 / 不要改. Nothing changes on the calendar until applyReplan. */
export function useReplanFlow(commands: TimeboxCommands) {
  const [view, setView] = useState<TimeboxView>('main')
  const [proposal, setProposal] = useState<ReplanProposal | null>(null)
  const { run } = commands
  const propose = useCallback((next: ReplanProposal | undefined) => {
    if (!next) return false
    setProposal(next); setView('replan')
    return true
  }, [])
  const report = useCallback(async (text: string) => propose(await run('timebox.report', { text })), [run, propose])
  const extend = useCallback(async (blockId: string, minutes: number) => propose(await run('timebox.extend', { blockId, minutes })), [run, propose])
  const apply = useCallback(async () => {
    if (!proposal) return false
    const plan = await run('timebox.applyReplan', { proposalId: proposal.id })
    if (!plan) return false
    setProposal(null); setView('main')
    return true
  }, [run, proposal])
  /** Discards the proposal and leaves for `to`; a failed discard still leaves (the proposal changes nothing). */
  const discard = useCallback(async (to: 'main' | 'report') => {
    const current = proposal
    setProposal(null); setView(to)
    if (current) await run('timebox.discardReplan', { proposalId: current.id })
  }, [run, proposal])
  const openReport = useCallback(() => setView('report'), [])
  const close = useCallback(() => { setView('main') }, [])
  return { view, proposal, report, extend, apply, discard, openReport, close, setView }
}

export type ReplanFlow = ReturnType<typeof useReplanFlow>
