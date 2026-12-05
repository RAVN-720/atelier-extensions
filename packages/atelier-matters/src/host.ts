type SqlValue = string | number | null

interface MatterStatement {
  get(...values: SqlValue[]): unknown
  all(...values: SqlValue[]): unknown[]
  run(...values: SqlValue[]): { changes: number | bigint }
}

export interface MatterDatabase {
  exec(sql: string): unknown
  prepare(sql: string): MatterStatement
  /** Execute on the same connection used by the schedule and receipt operations. */
  transaction<T>(work: () => T): T
}

export interface MatterReadHost {
  database(): MatterDatabase
  dataDir(): string
}

export type CreationReply<T> =
  | { ok: true; accepted: T; current: T | null; durable?: boolean }
  | { ok: false; error: string; code: string; disposition: 'edit' | 'retain'; retryable?: boolean }

interface MonitorScheduleInput {
  title: string
  prompt: string
  runAt: number
  repeat: 'once'
  projectId: string
  nextReason: string
}

interface MatterInteractionInput {
  scope: { kind: 'chat-turn'; conversationId: string; turnId: string }
  key: string
  title: string
  description: string
  html: string
}

export interface MatterHost extends MatterReadHost {
  now?(): number
  ValidationError: new (message: string) => Error
  AgentInteractionValidationError: new (message: string) => Error
  newChatVendor(): 'codex' | 'claude'
  creation<T>(
    path: string, input: { requestId: string }, projection: () => unknown, mutate: () => T,
    current: (accepted: T) => T | null, announce?: (accepted: T) => void
  ): CreationReply<T>
  insertSchedule(input: MonitorScheduleInput): { id: string }
  updateSchedule(input: { id: string; runAt: number; enabled: true; nextReason: string }): unknown
  announceScheduleCreated(id: string): void
  createOrGetAgentInteractionResult(input: MatterInteractionInput): {
    row: { id: string; status: string; response: unknown; createdAt: number }
    created: boolean
  }
  answeredByUser(row: { answeredBy: string | null }): boolean
  broadcast: {
    (channel: 'project:changed', payload: { projectId: string }): void
    (channel: 'autopilot:changed', payload: { id: string }): void
  }
}
