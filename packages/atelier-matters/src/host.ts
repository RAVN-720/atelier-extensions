type SqlValue = string | number | null

interface MatterStatement {
  get(...values: SqlValue[]): unknown
  all(...values: SqlValue[]): unknown[]
  iterate?(...values: SqlValue[]): Iterable<unknown>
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

export interface MatterContext {
  timeZone?(): string
  profile?(): Readonly<Record<string, unknown>>
}
export interface MatterAttentionState {
  /** A close question the user has not answered yet. */
  closeOpen: boolean
  /** A notice or close question arrived after the user last opened the matter. */
  unread: boolean
}
export interface MatterRow {
  id: string
  name: string
  status: 'active' | 'closed'
  directory: string | null
  description?: string | null
  closedAt: number | null
  /** When the user last opened the matter (`matter.markSeen`). */
  seenAt: number | null
  createdAt: number
}

export interface MatterStore {
  matterForSchedule(id?: string | null): MatterRow | null
  matterMonitorPrompt(project: { id: string; name: string }): string
  matterRearm(current: { id: string; projectId: string | null; enabled: number; nextRunAt: number | null }, armed: number | null, now: number): { nextRunAt: number | null; nextReason?: string }
  mattersOff(): boolean
  matterNextChecks(): Map<string, number | null>
  matterAttention(id?: string): Map<string, MatterAttentionState>
  matterTurnNotice(id?: string | null): string | null
  quietMatterMonitorTurn(conversationId: string, id?: string | null): boolean
}

export interface StoreBinding {
  agentsTemplate: string
  createMatterStore(host: MatterReadHost): MatterStore
  MATTER_CLOSE_KEY: 'matter-close'
  summarySql(mode: 0 | 1 | 2): string
  matterSlug(title: string): string
  matterTimestamp(at: number, zone?: string): string
  appendMatterLog(directory: string | null, at: number, lines: string[], marker?: Exclude<import('./contracts').MatterTimelineKind, 'check' | 'notified'>): void
  lastMatterLogLine(directory: string | null): string | null
}
