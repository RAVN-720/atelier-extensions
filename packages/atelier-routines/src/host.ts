import type { RoutineChangedEvent } from './contracts/routines'

type SqlValue = string | number | null

interface RoutineStatement {
  get(...values: SqlValue[]): unknown
  all(...values: SqlValue[]): unknown[]
  run(...values: SqlValue[]): { changes: number | bigint }
}

export interface RoutineDatabase {
  exec(sql: string): unknown
  prepare(sql: string): RoutineStatement
}

export interface RoutineHost {
  database(): RoutineDatabase
  now?(): number
  broadcast: {
    (name: RoutineChangedEvent['name'], payload: RoutineChangedEvent['payload']): void
    (name: 'timebox:changed', payload: { date: string }): void
  }
  ValidationError: new (message: string) => Error
}
