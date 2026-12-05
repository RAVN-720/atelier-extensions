import type { and, asc, desc, eq, isNull, ne } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { PlanBlock } from '../shared/timebox-placement'
import type { CalendarProvider, CalendarSource } from './calendar-contract'
import type * as tables from './db/schema'
import type { TimeboxObservations } from './timebox-observations'

interface DecisionRequest {
  state: unknown
  questions: Record<string, { type: 'choice'; instructions: string; criteria: Record<string, unknown> }>
}

/** Runtime descriptors and operators come from one Drizzle version in the host. */
export interface TimeboxStorage {
  database(): BetterSQLite3Database<typeof tables>
  tables: typeof tables
  operators: { and: typeof and; asc: typeof asc; desc: typeof desc; eq: typeof eq; isNull: typeof isNull; ne: typeof ne }
}

export interface TimeboxHost {
  storage: TimeboxStorage
  observations: TimeboxObservations
  ValidationError: new (message: string, code?: string) => Error & { code?: string }
  now?(): number
  decide(request: DecisionRequest): Promise<Record<string, string>>
  jevEnabled(): boolean
  taskPriorityRank(priority?: string | null): number
  completeTask(taskId: string): unknown
  routineBlocksOn(date: string): PlanBlock[]
  internalCalendarSource: CalendarSource
  calendarProvider(id: string): CalendarProvider | undefined
  calendarProviderIds(): string[]
  announce(date: string): void
  logErrorBestEffort(...args: unknown[]): void
}
