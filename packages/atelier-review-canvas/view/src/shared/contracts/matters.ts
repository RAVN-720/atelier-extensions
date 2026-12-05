import type { ProjectStatus } from './projects'

/** What `matter.create` takes (docs/matters.md). Times are epoch ms. */
export interface MatterCreateInput {
  title: string
  /** What the matter is and what Atelier waits for. */
  summary: string
  /** Case numbers, account ids, thread ids: label → value. */
  identifiers?: Record<string, string>
  /** Each source to check and how (Gmail thread, console page, status page). */
  sources: string[]
  doneCondition: string
  firstCheckAt: number
  requestId: string
}

/** The matter as `matter.create` accepted it. */
export interface MatterCreated {
  projectId: string
  directory: string
  conversationId: string
  scheduleId: string
  nextCheckAt: number | null
}

/** One row of `matter.list`. */
export interface MatterSummary {
  projectId: string
  title: string
  status: ProjectStatus
  directory: string | null
  conversationId: string | null
  scheduleId: string | null
  /** Null once closed, or while no check is armed. */
  nextCheckAt: number | null
  /** Why the next check was chosen. */
  nextReason: string | null
  /** The newest non-empty line of `log.md`. */
  lastLogLine: string | null
  closedAt: number | null
  createdAt: number
  /** What waits on the user: an open close question, else an unseen notice. */
  attention?: MatterAttention
  /** Active, with a notice or close question newer than the user's last visit (`matter.markSeen`). */
  unread?: boolean
}

/** What a matter waits on from the user, for the list's leading icon (docs/matters.md). */
export type MatterAttention = 'none' | 'notice' | 'close'

/** One dated entry of the matter's timeline, newest first in `matter.get`. */
export type MatterTimelineKind = 'start' | 'check' | 'notified' | 'fallback' | 'close-asked' | 'closed' | 'reopened'
export interface MatterTimelineEntry {
  at: number
  kind: MatterTimelineKind
  /** The entry's bullet lines from `log.md`, in order. */
  lines: string[]
  /** Set when this run made the matter need the user (`matter.notify`). */
  notice?: { title: string; message: string } | null
  /** The user has not opened the matter since this entry needed them. */
  unread?: boolean
}

/** `matter.get`: one matter with its records, for the timeline view. */
export interface MatterDetail extends MatterSummary {
  attention: MatterAttention
  summary: string
  doneCondition: string
  identifiers: Record<string, string>
  timeline: MatterTimelineEntry[]
}
