import type { RoutineHost } from './host'
import { buildRun, routineOccursOn, routineProgress, routineWeek, runMinutes, stepsForWeek } from './routine-rules'
import { createRoutineStore } from './routine-store'
import { formatMinute, localDate, minuteOfDay } from './time'

const DAY_MINUTES = 24 * 60
const ROUTINE_BLOCK_PREFIX = 'routine:'

export interface RoutineBlock {
  id: string
  kind: 'routine'
  title: string
  start: number
  end: number
  fixed: true
  finishedAt: number | null
  routineId: string
  routineProgress: ReturnType<typeof routineProgress>
}

export interface DueRoutineReminder {
  routineId: string
  date: string
  title: string
  body: string
}

export interface RoutinePhoneAttention {
  key: string
  version: 'v1'
  notice: 'routine'
  routineId: string
  title: string
  message: string
  immediate: true
}

export interface RoutineProjections {
  routineBlocksOn(date: string): RoutineBlock[]
  deliverDesktopReminders(at: number, publish: (reminder: DueRoutineReminder) => void): void
  routinePhoneAttention(at: number): RoutinePhoneAttention[]
}

export function createRoutineProjections(database: RoutineHost['database']): RoutineProjections {
  const { listRoutines, readRun, claimDesktopReminder } = createRoutineStore(database)

  function dueReminders(at: number, surface: 'desktop' | 'phone'): DueRoutineReminder[] {
    const date = localDate(at)
    const minute = minuteOfDay(at)
    return listRoutines({ status: 'active' }).flatMap(routine => {
      if (!routine.remind[surface] || !routineOccursOn(routine, date)) return []
      if (readRun(routine.id, date)?.startedAt != null) return []
      const steps = stepsForWeek(routine, routineWeek(routine.startDate, date))
      if (minute < routine.startMinute || minute >= routine.startMinute + Math.max(1, runMinutes({ steps }))) return []
      const first = steps[0]
      return [{
        routineId: routine.id, date, title: `${routine.title} · ${formatMinute(routine.startMinute)}`,
        body: first ? (first.note ? `${first.title}：${first.note}` : first.title) : routine.title
      }]
    })
  }

  return {
    // Project every read against the current run so progress changes without modifying the day plan.
    routineBlocksOn(date) {
      return listRoutines({ status: 'active' }).filter(routine => routineOccursOn(routine, date)).map(routine => {
        const run = buildRun(routine, date, readRun(routine.id, date))
        return {
          id: ROUTINE_BLOCK_PREFIX + routine.id, kind: 'routine', title: routine.title, start: routine.startMinute,
          end: Math.min(DAY_MINUTES, routine.startMinute + Math.max(1, runMinutes(run))),
          fixed: true, finishedAt: run.finishedAt, routineId: routine.id, routineProgress: routineProgress(run)
        }
      })
    },
    deliverDesktopReminders(at, publish) {
      for (const reminder of dueReminders(at, 'desktop')) {
        if (claimDesktopReminder(reminder.routineId, reminder.date, at)) publish(reminder)
      }
    },
    routinePhoneAttention(at) {
      return dueReminders(at, 'phone').map(item => ({
        key: `routine:${item.routineId}:${item.date}`, version: 'v1', notice: 'routine', routineId: item.routineId,
        title: item.title, message: item.body, immediate: true
      }))
    }
  }
}
