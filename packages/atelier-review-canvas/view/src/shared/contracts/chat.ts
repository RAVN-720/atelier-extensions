import type { ClayColor } from './visual'
import type { AgentInteractionSummary } from './interactions'
import type { Task } from './tasks'

// ─── Floating chat work rail ───────────────────────────

/** CLI runtime a conversation is bound to. */
export type ChatRuntime = 'codex' | 'claude'

/**
 * `running` — a turn is in flight.
 * `awaiting_user` — the same turn is blocked on a durable interaction.
 * `waiting` — the turn finished and the reply is waiting for the user.
 * `failed`  — the turn errored; the message explains what to do.
 */
export type ChatRailState = 'running' | 'awaiting_user' | 'waiting' | 'failed'

/** One floating conversation on the right-edge work rail. */
export interface ChatRailItem {
  conversationId: string
  title: string
  runtime: ChatRuntime
  state: ChatRailState
  /** Epoch ms the current state began; the pill counts elapsed time from it. */
  stateSince: number
  /** Assistant summary (waiting) or failure reason (failed). */
  message: string | null
  projectId: string | null
  projectName: string | null
  projectColor: ClayColor | null
  needsAttention: boolean
  /** Background reader execution stays visible in history without alerts. */
  notificationsSuppressed?: boolean
  /** A running turn is synchronously blocked on this durable interaction. */
  interaction: AgentInteractionSummary | null
  /** False while running or awaiting a blocking interaction. */
  dismissible: boolean
  /** True while there is a live turn the user can stop. The mirror of `dismissible`. */
  interruptible: boolean
}

export interface ChatRailSnapshot {
  items: ChatRailItem[]
}

/** Desktop notification payload for a conversation that now needs the user. */
export interface ChatAttention {
  conversationId: string
  title: string
  runtime: ChatRuntime
  projectName: string | null
  state: ChatRailState
  message: string | null
  interaction?: AgentInteractionSummary | null
}

/** Result of classifying the first message sent from the floating overlay. */
export type OverlayInitialMessageResult =
  | {
      kind: 'chat'
      conversationId: string
      reply: string
      projectId: string | null
      model: string
    }
  | {
      kind: 'task'
      task: Task
      projectId: string | null
      workflowId: string
      model: string
    }

// ─── Chat ───────────────────────────

export interface Conversation {
  /** Actual machine/runtime owner; older sessions may not have been bound yet. */
  sessionOwner?: string | null
  id: string
  /** Remote planner task mirrored into this desktop-owned conversation. */
  taskId?: string | null
  title: string
  cliSessionId: string | null
  codexHome?: string | null
  /** Exactly one CLI runtime per conversation; there is no in-app option. */
  runtime: ChatRuntime
  /** Optional project binding; drives the rail grouping and the CLI cwd. */
  projectId: string | null
  /** Null when this conversation is not on the floating work rail. */
  railState: ChatRailState | null
  /** When the current rail state began — the elapsed readout counts from here. */
  railStateAt: number | null
  /** What the user must act on (assistant summary or the failure reason). */
  railError: string | null
  /**
   * Identity of the turn that owns the current rail state. A settle from an
   * older turn is ignored, so two overlapping sends cannot cross their states.
   */
  railTurnId: string | null
  /**
   * Identity of the turn allowed to bind `cliSessionId`. Separate from
   * `railTurnId`: a voice turn spoken into the conversation revokes this while
   * the running turn keeps its rail item, so a CLI turn that finishes after
   * the spoken one cannot restore a thread missing those voice turns.
   */
  sessionTurnId: string | null
  pinned: number
  archived: number
  createdAt: number
  updatedAt: number
}

/** An accepted message is waiting at the account gate. Times are epoch milliseconds. */
export interface ChatQuotaWait {
  reason: string
  /** The account becomes eligible for another attempt; null if the time is unknown. */
  resumeAt: number | null
  /** A known quota window boundary, when supplied. */
  resetAt: number | null
}

export interface ChatMessage {
  quotaWait?: ChatQuotaWait
  /** Durably accepted by the host, but not admitted to a CLI turn yet. */
  queued?: boolean
  /** Queued and the user's own: it can still be deleted, edited or sent now (chat.changeQueued). */
  changeable?: boolean
  /**
   * `answerStart`: offset in `content` where the turn's final answer begins;
   * the text before it is progress narration the run already showed.
   */
  execution?: { turnId: string; durationMs: number; live: boolean; answerStart?: number }
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  attachments: string[] | null
  /** Set when an owner posted this reply after an @mention. */
  authorOwnerId?: string | null
  createdAt: number
}

/** Omit the window fields to retain the complete legacy history response. */
export interface TaskFollowUpHistoryInput {
  taskId: string
  recordId?: string
  /** Latest/earlier persisted messages, 1–200. Pending receipts are never cut. */
  limit?: number
  /** Exclusive earlier-page message ID, scoped to the same conversation. */
  before?: string
  /** Inclusive loaded-range refresh; mutually exclusive with limit/before. */
  from?: string
}

export interface TaskFollowUpHistory {
  conversation: Conversation | null
  messages: ChatMessage[]
  queued: number
  /** Present only for an explicitly requested window. */
  hasMore?: boolean
  nextBefore?: string | null
}
