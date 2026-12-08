export interface ArtifactPruneSummary {
  freedBytes: number
  deleted: number
  skipped: Record<string, string>
  failures?: Record<string, string>
}

export type AgentOutputsRefKind = 'task' | 'visit' | 'chat' | 'config'
export interface AgentOutputsRefs {
  version: 1
  generatedAt: number
  dataDir: string
  refs: Array<{ kind: AgentOutputsRefKind; segment: string }>
}
export interface AgentOutputsSummary extends ArtifactPruneSummary {
  availableBefore: number
  availableAfter: number
  dryRun: boolean
  reportPath: string | null
  planned: number
  plannedBytes: number
  kept: number
  deferred: number
  failed: number
  /** Marker-proven capture directories deleted without archive; bytes are also in freedBytes. */
  pruned?: { count: number; bytes: number; planned: number; plannedBytes: number }
  /** Where this run's archive went; null when nothing was uploaded. */
  archive: { bucket: string; prefix: string; objectName: string; bytes: number } | null
}

export type ArchiveOptions = { source: 'daily' | 'disk-check' | 'host'; dryRun?: boolean }

export interface AgentOutputsHost<Admission extends object> {
  dataPath(): string
  retentionDirectory(): string
  writePrivateJson(path: string, value: unknown): void
  readRefs(): () => AgentOutputsRefs
  /** Standalone read-only reference reader; absent on older hosts. */
  refsSource?(): { module: string; database: string } | undefined
  reserveScript(): Admission
  withAdmission<T>(handle: Admission, work: () => Promise<T>): Promise<T>
  isUpdateAdmissionError(error: unknown): boolean
  isUpdatePausedError(error: unknown): boolean
  /**
   * Passes the archive child's diagnostics into the host log through its
   * secret scrubber. Hosts without it let the child write to stderr directly.
   */
  forwardDiagnostics?(stream: NodeJS.ReadableStream): void
}

export interface CodexSessionsRefs {
  version: 1
  generatedAt: number
  dataDir: string
  homes: Array<{ lane: string; home: string }>
  threads: Array<{ id: string; kind: 'chat' | 'task' | 'subagent' }>
}
export interface CodexSessionHomeSummary {
  lane: string
  home: string
  filesBefore: number
  /** Allocated file bytes (st_blocks * 512), matching freedBytes. */
  bytesBefore: number
  bytesAfter: number
  skipped?: string
}
export interface CodexSessionsSummary extends AgentOutputsSummary {
  homes: CodexSessionHomeSummary[]
  removedDirectories: string[]
}
export interface CodexSessionsHost<Admission extends object> extends Omit<AgentOutputsHost<Admission>, 'readRefs'> {
  readRefs(): () => CodexSessionsRefs
  readHomes?(): CodexSessionsRefs['homes']
}
