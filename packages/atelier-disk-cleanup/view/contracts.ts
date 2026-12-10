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
