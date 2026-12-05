import { randomUUID } from 'node:crypto'
import { createRoutineStore, migrateRoutineAuthors } from './routine-store'
import type { RoutineHost } from './host'
import type { Routine, RoutineDay, RoutineProcedures, RoutineStatus } from './contracts/routines'
import {
  applyRunEdit, buildRun, checkRoutineDraft, nextWeekNote, routineEnergy, routineOccursOn, routineStreak, routineWeekStrip, RoutineRuleError,
  stepsForWeek, routineWeek, type RunEdit
} from './routine-rules'
import { addDays, isTimeboxDate, localDate, weekdayOf } from './time'

/**
 * Every committed write broadcasts `routine:changed` `{ routineId, date }` and `timebox:changed` `{ date }` (save, accept and
 * archive: today), since the routine's block on the timebox day changes with it.
 */

type RoutineHandlers = { [K in keyof RoutineProcedures]: (input: RoutineProcedures[K]['input']) => RoutineProcedures[K]['output'] }

/** Absent or `agent` is an agent; `user`, and any other name (older clients sent the user's former name), is the user. */
const inputAuthor = (author: unknown): 'user' | 'agent' =>
  author === undefined || author === null || author === '' || author === 'agent' ? 'agent' : 'user'

const STATUSES: RoutineStatus[] = ['proposed', 'active', 'archived']
const NOT_FOUND = '找不到這個例行。'
/** Runs read for the done screen: streaks and the energy line look back this far. */
const RUN_LOOKBACK = 800

export function createRoutineService({ database, now = Date.now, broadcast, ValidationError }: RoutineHost): RoutineHandlers {
  // The service stays lazy: the author migration runs on its first database use, after the host's schema migration.
  let authorsMigrated = false
  const db: RoutineHost['database'] = () => {
    const handle = database()
    if (!authorsMigrated) { migrateRoutineAuthors(handle); authorsMigrated = true }
    return handle
  }
  const { listRoutines, listRuns, readRoutine, readRun, setRoutineStatus, writeRoutine, writeRun } = createRoutineStore(db)

  function announce(routineId: string, date: string): void {
    broadcast('routine:changed', { routineId, date })
    broadcast('timebox:changed', { date })
  }

  function requireId(value: unknown, what = '例行'): string {
    if (typeof value !== 'string' || !value || value.length > 200) throw new ValidationError(`要指定哪個${what}？`)
    return value
  }

  function requireRoutine(value: unknown): Routine {
    const routine = readRoutine(requireId(value))
    if (!routine) throw new ValidationError(NOT_FOUND)
    return routine
  }

  function requireDate(value: unknown, today: string): string {
    if (value === undefined) return today
    if (!isTimeboxDate(value)) throw new ValidationError('日期格式要是 YYYY-MM-DD。')
    return value
  }

  /** One routine on one date with its streak, week strip, energy line and next week's note. */
  function routineDay(routine: Routine, date: string, today: string): RoutineDay {
    const sunday = addDays(date, 6 - ((weekdayOf(date) + 6) % 7))
    const runs = listRuns(routine.id, sunday > today ? sunday : today, RUN_LOOKBACK)
    const finished = new Set([...runs].filter(([, run]) => run.finishedAt !== null).map(([day]) => day))
    const run = buildRun(routine, date, runs.get(date) ?? readRun(routine.id, date))
    return {
      routine, run,
      streak: routineStreak(routine, date, finished),
      week: routineWeekStrip(routine, date, today, finished),
      energy: routineEnergy(routine, date, new Map([...runs].map(([day, stored]) => [day, stored.energy]))),
      nextWeekNote: nextWeekNote(routine, run.week)
    }
  }

  function routineList(input?: { status?: RoutineStatus; chatId?: string }): Routine[] {
    if (input?.status !== undefined && !STATUSES.includes(input.status)) throw new ValidationError('狀態只能是 proposed、active 或 archived。')
    if (input?.chatId !== undefined) requireId(input.chatId, '聊天')
    return listRoutines({ status: input?.status, chatId: input?.chatId })
  }

  /** Agents create (no `id`) or replace a routine. Author defaults to agent: phone and overlay never save routines. */
  function routineSave(input: { id?: string; routine: unknown; author?: string }): Routine {
    let draft
    try { draft = checkRoutineDraft(input?.routine) } catch (error) {
      if (error instanceof RoutineRuleError) throw new ValidationError(error.message)
      throw error
    }
    const at = now()
    const existing = input.id === undefined ? null : requireRoutine(input.id)
    const saved = writeRoutine({
      ...draft, id: existing?.id ?? `routine-${randomUUID()}`, author: inputAuthor(input.author),
      createdAt: existing?.createdAt ?? at, updatedAt: at
    })
    announce(saved.id, localDate(at))
    return saved
  }

  /** 加入例行: proposed → active; an active routine stays as it is. */
  function routineAccept(input: { id: string }): Routine {
    const routine = requireRoutine(input?.id)
    if (routine.status === 'archived') throw new ValidationError('這個例行已經封存，請 agent 重新提議。')
    if (routine.status === 'active') return routine
    const at = now()
    const accepted = setRoutineStatus(routine.id, 'active', at)!
    announce(routine.id, localDate(at))
    return accepted
  }

  /** Agents only: the routine leaves the day and its reminders stop; its runs stay. */
  function routineArchive(input: { id: string }): Routine {
    const routine = requireRoutine(input?.id)
    if (routine.status === 'archived') return routine
    const at = now()
    const archived = setRoutineStatus(routine.id, 'archived', at)!
    announce(routine.id, localDate(at))
    return archived
  }

  function routineDayRead(input: { routineId: string; date?: string }): RoutineDay {
    const today = localDate(now())
    return routineDay(requireRoutine(input?.routineId), requireDate(input?.date, today), today)
  }

  /** Active routines occurring today, in start order. */
  function routineToday(): RoutineDay[] {
    const today = localDate(now())
    return listRoutines({ status: 'active' }).filter(routine => routineOccursOn(routine, today))
      .sort((a, b) => a.startMinute - b.startMinute || a.createdAt - b.createdAt).map(routine => routineDay(routine, today, today))
  }

  /** One run write on an occurrence day up to today: checked, persisted, announced. */
  function writeOn(input: { routineId: string; date: string } | undefined, edit: RunEdit): RoutineDay {
    const at = now()
    const today = localDate(at)
    const routine = requireRoutine(input?.routineId)
    if (!isTimeboxDate(input?.date)) throw new ValidationError('日期格式要是 YYYY-MM-DD。')
    const date = input.date
    if (routine.status === 'proposed') throw new ValidationError('這個例行還沒加入，先按「加入例行」。')
    if (routine.status === 'archived') throw new ValidationError('這個例行已經封存。')
    if (date > today) throw new ValidationError('還沒到這一天。')
    if (!routineOccursOn(routine, date)) throw new ValidationError('這一天沒有這個例行。')
    const steps = stepsForWeek(routine, routineWeek(routine.startDate, date))
    let next
    try { next = applyRunEdit(steps, readRun(routine.id, date), edit, at) } catch (error) {
      if (error instanceof RoutineRuleError) throw new ValidationError(error.message)
      throw error
    }
    writeRun(routine.id, date, next, at)
    announce(routine.id, date)
    return routineDay(routine, date, today)
  }

  function routineCheck(input: { routineId: string; date: string; itemId: string; done: boolean }): RoutineDay {
    if (typeof input?.done !== 'boolean') throw new ValidationError('要勾還是取消勾？')
    return writeOn(input, { kind: 'check', itemId: requireId(input.itemId, '項目'), done: input.done })
  }

  const routineFinishStep = (input: { routineId: string; date: string; stepId: string }) =>
    writeOn(input, { kind: 'finishStep', stepId: requireId(input?.stepId, '步驟') })

  const routineSkipStep = (input: { routineId: string; date: string; stepId: string }) =>
    writeOn(input, { kind: 'skipStep', stepId: requireId(input?.stepId, '步驟') })

  const routineComplete = (input: { routineId: string; date: string }) => writeOn(input, { kind: 'complete' })

  const routineRateEnergy = (input: { routineId: string; date: string; energy: number }) => writeOn(input, { kind: 'energy', energy: input?.energy })

  return {
    'routine.list': routineList,
    'routine.save': routineSave,
    'routine.accept': routineAccept,
    'routine.archive': routineArchive,
    'routine.day': routineDayRead,
    'routine.today': routineToday,
    'routine.check': routineCheck,
    'routine.finishStep': routineFinishStep,
    'routine.skipStep': routineSkipStep,
    'routine.complete': routineComplete,
    'routine.rateEnergy': routineRateEnergy,
  }
}
