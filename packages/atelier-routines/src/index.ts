import { migrateRoutines } from './migration'
import { createRoutineProjections } from './projections'
import { createRoutineStore } from './routine-store'
import { createRoutineService } from './routines'
import { setTimeZone } from './time'

export { createRoutineService, createRoutineStore, migrateRoutines, createRoutineProjections }
export type { RoutineDatabase, RoutineHost } from './host'
export type { DueRoutineReminder, RoutineBlock, RoutinePhoneAttention, RoutineProjections } from './projections'
export type * from './contracts/routines'
export type { RepeatRule, Weekday } from './contracts/repeat'

const feature = { createRoutineService, createRoutineStore, migrateRoutines, createRoutineProjections }

export type RoutineFeature = typeof feature

export function activate(context: {
  features: { register<T extends object>(id: string, implementation: T): void }
  /** The host's IANA zone (extension API 1.17); older hosts leave the process's zone. */
  timeZone?(): string
}): void {
  setTimeZone(typeof context.timeZone === 'function' ? context.timeZone() : undefined)
  context.features.register('routines', feature)
}
