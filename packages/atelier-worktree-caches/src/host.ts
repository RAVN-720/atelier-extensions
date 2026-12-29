import type Database from 'better-sqlite3'

export interface ArtifactPruneSummary {
  freedBytes: number
  deleted: number
  skipped: Record<string, string>
  failures?: Record<string, string>
}

export interface WorktreeCacheHost {
  worktreeOwners?(): Promise<WorktreeOwnersRefs | null>
  db(): Database.Database
  home(): string
  dataPath(): string
  sourceRepository(): string | null
  retentionDirectory(): string
  writePrivateJson(path: string, value: unknown): void
}

export type WorktreePruneOptions = {
  source: 'daily' | 'disk-check' | 'host' | 'completed'
  dryRun?: boolean
  /** Free bytes pressure cleanup frees toward (the host's cleanup start line). Default max(45 GiB, 25% of capacity). */
  targetFreeBytes?: number
}

export interface WorktreeOwnersRefs {
  version: 1
  generatedAt: number
  repositories: string[]
  runs?: {
    complete: boolean
    from: number | null
    marginMs: number
    tasks: Record<string, { state: 'active' | 'finished'; finishedAt: number | null; repositories: string[] }>
    windows: Array<{ taskId: string; startedAt: number; endedAt: number | null }>
  } | null
  owned: Array<{ path: string; state: 'active' | 'finished'; finishedAt: number | null; taskIds: string[] }>
}

export interface WorktreeOwnersManifest extends WorktreeOwnersRefs {
  runsStatus?: 'ok' | 'invalid' | 'absent' | 'disabled'
  home: string
  dataDir: string
  /** Null on a host agent, which runs from an installed bundle without a checkout. */
  stableCheckout: string | null
  /** Directories from the host profile whose worktrees the job never touches. */
  extraExcludedRoots?: string[]
}
export interface WorktreePressureSummary {
  mode: 'off' | 'preview' | 'apply'
  reason: string
  considered: number
  planned: number
  deleted: number
  deferred: number
  failed: number
  allocatedBytes: number
  availableBefore: number | null
  availableAfter: number | null
  deltaBytes: number | null
}

export interface WorktreeCacheSummary extends ArtifactPruneSummary {
  /** Early subset, already counted in the overall cache totals. */
  pressure?: WorktreePressureSummary
  availableBefore: number | null
  availableAfter: number | null
  dryRun: boolean
  reportPath: string | null
  planned: number
  /** Whole worktrees removed (or planned on a dry run); also counted in deleted and planned. */
  blockedWorktrees?: number
  blockedTaskIds?: string[]
  removedWorktrees: number
  plannedWorktrees: number
  /** Whole-worktree retirement: task end and the per-repository idle budget. */
  retire?: Record<string, unknown>
}
