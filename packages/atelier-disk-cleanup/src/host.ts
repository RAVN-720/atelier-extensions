export interface DiskSample {
  at: number
  path: string
  totalBytes: number
  availableBytes: number
  usedPercent: number
  simulated?: boolean
}

export type DiskCleanupOutcome = 'freed' | 'below_threshold' | 'nothing_freed' | 'canceled' | 'deleted' | 'cap' | 'waiting_account'

export interface DiskCleanupChatWait {
  since: number
  accounts: string[]
  resumeAt: number | null
}

export interface DiskCleanupRecord {
  id: string
  kind: 'task' | 'notice'
  taskId: string | null
  triggeredAt: number
  usedPercent: number
  availableBytes: number
  totalBytes: number
  status: 'open' | 'closed'
  outcome: DiskCleanupOutcome | null
  finishedAt: number | null
  freedBytes: number | null
  finalUsedPercent: number | null
  chatWait: DiskCleanupChatWait | null
  chatFailed: boolean
  simulated: boolean
}

export interface DiskCleanupStatus {
  available?: boolean
  enabled: boolean
  thresholdPercent: number
  lastSample: DiskSample | null
  records: DiskCleanupRecord[]
}


import type Database from 'better-sqlite3'

export interface ArtifactPruneSummary {
  freedBytes: number
  deleted: number
  skipped: Record<string, string>
  failures?: Record<string, string>
}

export interface DiskCleanupHost {
  db(): Database.Database
  dataPath(): string
  /** Free-space line below which automatic retention starts; it frees toward this line. */
  pressureFreeBytes?(totalBytes: number): number
  /** Free-space line (the disk warning) still crossed after retention that opens a cleanup task; absent means 90% usage. */
  taskFreeBytes?(totalBytes: number): number
  sourceRepository(): string | null
  bundleCommit(): string | null
  readTask(id: string): { id: string; status: string; workflowId: string | null; notes: string | null } | undefined
  createTask(input: { title: string; notes: string }): string
  updateTask(id: string, fields: { title: string; notes: string; updatedAt: number }): void
  scheduleTask(id: string, title: string): void
  closeTask(id: string, summary: string): void
  taskUpdated(id: string): void
  /** undefined keeps the last known wait; null clears it. */
  chatQuotaWait?(taskId: string): DiskCleanupChatWait | null | undefined
  /** Worker only. The coordinator owns the chat and sends its first turn time. */
  remoteChatStartedAt?(taskId: string): number | undefined
  /** Worker only. Acknowledge only after the report file is queued. */
  reportRemoteClosure?(record: DiskCleanupRecord): boolean
  hasPendingChatMessages(conversationId: string): boolean
  notify(record: DiskCleanupRecord, title: string, message: string): void
  pruneWorktrees(): Promise<ArtifactPruneSummary | null>
  archiveAgentOutputs(): Promise<ArtifactPruneSummary | null>
  runChild?(program: string, args: string[], options: {
    env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number
  }): Promise<{ stdout: string }>
}
