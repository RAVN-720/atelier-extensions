import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Routine, RoutineDay, RoutineProcedureName, RoutineProcedures } from '../src/contracts/routines'
import { CommandAttempts } from './command-attempts'
import type { RoutineClient } from './bridge'
import { message, useRoutineResource } from './useRoutineResource'
import { withPending } from './routine-rules'

type Input<K extends RoutineProcedureName> = RoutineProcedures[K]['input']
type Output<K extends RoutineProcedureName> = RoutineProcedures[K]['output']

function callRoutine<K extends RoutineProcedureName>(client: RoutineClient, path: K, input: Input<K>, requestId?: string): Promise<Output<K>> {
  return client.call<Output<K>>(path, input, requestId)
}

const isRoutine = (value: unknown): value is Routine => Boolean(value && typeof value === 'object' && typeof (value as Routine).id === 'string'
  && typeof (value as Routine).title === 'string' && Array.isArray((value as Routine).steps) && Array.isArray((value as Routine).progression) && Boolean((value as Routine).repeat))

const isRoutineDay = (value: unknown): value is RoutineDay => Boolean(value && typeof value === 'object' && isRoutine((value as RoutineDay).routine)
  && (value as RoutineDay).run && Array.isArray((value as RoutineDay).run.steps) && Array.isArray((value as RoutineDay).run.checked))

function useRoutineDay(client: RoutineClient, routineId: string, date: string) {
  const read = useCallback(async () => {
    const value = await callRoutine(client, 'routine.day', { routineId, date })
    if (!isRoutineDay(value)) throw new Error('主機沒有回傳例行清單。')
    return value
  }, [client, routineId, date])
  return useRoutineResource(client, read)
}

export function useRoutineProposals(client: RoutineClient, chatId: string) {
  const read = useCallback(async () => {
    const value = await callRoutine(client, 'routine.list', { status: 'proposed', chatId })
    return Array.isArray(value) ? value.filter(isRoutine) : []
  }, [client, chatId])
  const { value: routines, commit } = useRoutineResource(client, read)
  const remove = useCallback((id: string) => commit(value => value?.filter(routine => routine.id !== id)), [commit])
  return { routines, remove }
}

type DayWrite = 'routine.check' | 'routine.finishStep' | 'routine.skipStep' | 'routine.complete' | 'routine.rateEnergy'
export type RoutineWrite = { ok: true; day: RoutineDay } | { ok: false; error: string }

export interface RoutineRunRead {
  /** The confirmed day with the user's unconfirmed ticks laid over it; `undefined` until the first read. */
  day: RoutineDay | undefined
  /** A read failure that lasted. */
  error: string
  /** The last refused write, until the next write. */
  writeError: string
  /** Ticks are optimistic and queue behind each other; the host's answer replaces them. */
  check(itemId: string, done: boolean): Promise<RoutineWrite>
  finishStep(stepId: string): Promise<RoutineWrite>
  skipStep(stepId: string): Promise<RoutineWrite>
  complete(): Promise<RoutineWrite>
  rateEnergy(energy: number): Promise<RoutineWrite>
}

/** One routine on one date for the routine screens. Writes run one after another (a tick never drops behind another);
 * an unknown outcome keeps its request ID for the retry, a refusal drops its optimistic tick and shows. */
export function useRoutineRun(client: RoutineClient, routineId: string, date: string): RoutineRunRead {
  const { value: confirmed, error, commit } = useRoutineDay(client, routineId, date)
  const attempts = useRef(new CommandAttempts())
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  /** Unconfirmed ticks: item → wanted state, with the sequence of the write that carries it. */
  const [checks, setChecks] = useState<ReadonlyMap<string, { done: boolean; seq: number }>>(() => new Map())
  const [energy, setEnergy] = useState<{ value: number; seq: number } | null>(null)
  const [writeError, setWriteError] = useState('')
  const seq = useRef(0)

  const send = useCallback(<K extends DayWrite>(path: K, input: Input<K>): Promise<RoutineWrite> => {
    const run = async (): Promise<RoutineWrite> => {
      const entry = attempts.current.begin(JSON.stringify({ path, input }))
      try {
        const result = await callRoutine(client, path, input, entry.id) as RoutineDay
        attempts.current.accept(entry)
        if (mounted.current) commit(() => result)
        return { ok: true, day: result }
      } catch (failure) {
        attempts.current.reject(entry, failure)
        return { ok: false, error: message(failure) }
      }
    }
    const next = queue.current.then(run, run)
    queue.current = next
    if (mounted.current) setWriteError('')
    return next.then(outcome => { if (!outcome.ok && mounted.current) setWriteError(outcome.error); return outcome })
  }, [client, commit])

  const check = useCallback(async (itemId: string, done: boolean) => {
    const mine = ++seq.current
    setChecks(map => new Map(map).set(itemId, { done, seq: mine }))
    const outcome = await send('routine.check', { routineId, date, itemId, done })
    // The answer (or the refusal) settles this tick unless the user changed it again meanwhile.
    if (mounted.current) setChecks(map => {
      if (map.get(itemId)?.seq !== mine) return map
      const next = new Map(map); next.delete(itemId); return next
    })
    return outcome
  }, [send, routineId, date])

  const rateEnergy = useCallback(async (value: number) => {
    const mine = ++seq.current
    setEnergy({ value, seq: mine })
    const outcome = await send('routine.rateEnergy', { routineId, date, energy: value })
    if (mounted.current) setEnergy(current => current?.seq === mine ? null : current)
    return outcome
  }, [send, routineId, date])

  const finishStep = useCallback((stepId: string) => send('routine.finishStep', { routineId, date, stepId }), [send, routineId, date])
  const skipStep = useCallback((stepId: string) => send('routine.skipStep', { routineId, date, stepId }), [send, routineId, date])
  const complete = useCallback(() => send('routine.complete', { routineId, date }), [send, routineId, date])

  const day = useMemo(() => confirmed && withPending(confirmed, new Map([...checks].map(([id, entry]) => [id, entry.done])), energy?.value ?? null),
    [confirmed, checks, energy])
  return { day, error, writeError, check, finishStep, skipStep, complete, rateEnergy }
}

/** 加入例行 on a chat's proposal card: proposed → active. Remove the confirmed answer from the proposal list. */
export function useRoutineAccept(client: RoutineClient, remove: (id: string) => void) {
  const attempts = useRef(new CommandAttempts())
  const inflight = useRef(new Set<string>())
  return useCallback(async (routine: Routine): Promise<{ ok: true; routine: Routine } | { ok: false; error: string; busy?: true }> => {
    if (inflight.current.has(routine.id)) return { ok: false, error: '', busy: true }
    inflight.current.add(routine.id)
    const entry = attempts.current.begin(`accept:${routine.id}`)
    try {
      const accepted = await callRoutine(client, 'routine.accept', { id: routine.id }, entry.id)
      attempts.current.accept(entry)
      remove(routine.id)
      return { ok: true, routine: accepted }
    } catch (failure) {
      attempts.current.reject(entry, failure)
      return { ok: false, error: message(failure) }
    } finally {
      inflight.current.delete(routine.id)
    }
  }, [client, remove])
}
