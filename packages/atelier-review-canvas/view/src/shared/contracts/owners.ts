import type { TaskRecoveryHandoff } from './task-recovery'
import type { AgentInteractionSummary } from './interactions'
import type { ChatQuotaWait, ChatRailState } from './chat'
import type { ModelEffort, ModelPick } from './model-settings'
import type { AccountId, ProviderVendor } from './provider-accounts'

export type OwnerScope = 'loop' | 'user'
export type OwnerKind = 'atelier' | 'loop'
export type OwnerStatusValue = 'active' | 'archived'

export interface OwnerAvatar { id: string; status: 'generating' | 'ready' | 'failed'; dataUrl?: string; error?: string }

/** One of an owner's chats with the user. Open chats are markers under the owner's avatar; an archived
 * chat leaves the screen but stays stored, readable (owners.history, chat.history) and restorable. */
export interface OwnerChatSummary {
  conversationId: string
  /** The start of the user's first message in it, else 「新對話」. */
  title: string
  createdAt: number; archivedAt: number | null
  lastMessageAt: number | null; lastMessagePreview: string | null; unread: number
  /** The pending turn is held before execution by its account gate. */
  quotaWait?: ChatQuotaWait
  /** A turn is running or queued to start without a quota wait. */
  running: boolean
  /** The overlay chat rail's state for this chat's marker (`ownerChatState`); null is idle. */
  state: ChatRailState | null
  /** An ask form this chat is waiting on; owner chats are not on the chat rail. */
  interaction?: AgentInteractionSummary
}

export interface OwnerSummary {
  id: string; handle: string; name: string; kind: OwnerKind; scope: OwnerScope; status: OwnerStatusValue
  loop: string; avatar: OwnerAvatar | null
  /** The project Atelier created this owner for (project_owners); absent for every other owner. */
  ownedProjectId?: string
  /** The default chat: the most recently active open chat, where an owners.send without a chat goes. */
  conversationId: string
  /** Owner-wide: any chat or background run is busy; the latest message and unread count across open chats. */
  running: boolean; lastMessageAt: number | null; lastMessagePreview: string | null; unread: number
  /** Open chats, oldest first. Absent from a daemon older than multi-chat owners. */
  chats?: OwnerChatSummary[]
  /** Archived chats, newest archive first; opened read-only. */
  pastConversationIds?: string[]
  /** The default chat's ask form (legacy clients); each chat carries its own in `chats`. */
  interaction?: AgentInteractionSummary
}

export type OwnerMetricKind = 'builtin' | 'probe'
export type UserBuiltinMetric = 'user_score' | 'user_sessions' | 'user_actions' | 'user_response_hours' | 'user_mood'
export type EfficiencyMetric = 'eff_tokens_per_task' | 'eff_points_per_mtok' | 'eff_points_v2_per_mtok' | 'eff_rework_token_share' | 'eff_overhead_token_share' | 'eff_ledger_coverage'
export type PromptMetric = 'prompt_duplication' | 'prompt_contradiction' | 'prompt_length' | 'prompt_clarity' | 'prompt_layering' | 'prompt_score' | 'prompt_rules_lost'
export type OwnerBuiltinMetric = UserBuiltinMetric | EfficiencyMetric | PromptMetric | 'user_asks' | 'comebacks' | 'tasks_done' | 'stage_failure_rate' | 'stage_retry_rate' | 'hours_to_done'

export interface OwnerMetric {
  id: string; ownerId: string; kind: OwnerMetricKind; key: string; label: string
  direction: 'down' | 'up'; target: number | null; status: 'active' | 'proposed' | 'retired'
  script?: string; scriptSha256?: string; approvedAt?: number | null
  samples: Array<{ date: string; value: number | null; error?: string }>
}

export type OwnerMentionStatus = 'queued' | 'thinking' | 'replied' | 'failed'

export interface OwnerMention {
  id: string; ownerId: string; sourceKind: 'chat' | 'work_session'; sourceId: string; sourceMessageId: string
  sourceTitle: string; status: OwnerMentionStatus; replyMessageId: string | null; error: string | null; createdAt: number
}

export interface OwnerProfile extends OwnerSummary {
  persona: string; projectId: string | null
  metrics: OwnerMetric[]; mentions: OwnerMention[]
  /** Retained samples only; excluded from current judgement and daily sampling. */
  retiredMetrics?: OwnerMetric[]
  recoveries?: TaskRecoveryHandoff[]
  followUps?: Array<{ id: string; note: string; dueAt: number }>
  linkedTasks: Array<{ id: string; title: string; status: string }>
  pastConversationIds: string[]
  /** Archived chats, newest archive first, for reading and restoring. */
  archivedChats?: OwnerChatSummary[]
}

export interface OwnerCreateInput { requestId: string; name: string; handle: string; loop: string; projectId?: string | null; scope?: OwnerScope
  /** Its own account, model and effort; what is left out follows the owners' default row. Only the person may send it. */
  own?: { account?: { vendor: ProviderVendor; accountId: AccountId | null }; model?: ModelPick; effort?: ModelEffort } }

export type OwnerRunKind = 'daily_review' | 'task_update' | 'user_waiting' | 'user_mood' | 'quota_pace' | 'prompt_score' | 'task_recovery' | 'mention' | 'persona' | 'manual' | 'follow_up' | 'atelier_wake' | 'monitor'
/** 'superseded': a mention run that never started before a restart; the mention ran again in a new run. */
export type OwnerRunStatus = 'running' | 'done' | 'failed' | 'superseded'

/** One background run of a loop owner, in its own read-only conversation. */
export interface OwnerRun {
  id: string; kind: OwnerRunKind; title: string; status: OwnerRunStatus; error: string | null
  startedAt: number; finishedAt: number | null; conversationId: string; mentionId: string | null
}

export interface UserDeduction {
  kind: 'frequency' | 'effort' | 'slow' | 'stale' | 'mood'
  points: number; label: string; at: number | null
  ref?: { taskId?: string; conversationId?: string; interactionId?: string; messageId?: string; visitId?: string }
}
export interface UserDayReport {
  date: string; final: boolean; score: number; sessions: number; actions: number
  responseHours: number | null; mood: number | null; moodPending: number
  deductions: UserDeduction[]; rulesVersion: number
}

/** Durable owner promise; creation and cancellation are daemon-only procedures. */
export interface OwnerFollowUpInput {
  requestId: string; ownerId: string; note: string; dueAt?: number; taskId?: string; sourceTurnId?: string
}
export interface OwnerFollowUp {
  id: string; ownerId: string; sourceTurnId: string | null; source: 'owner' | 'auto'; note: string
  /** The owner chat the promise was made in, kept through chained follow-ups and retries. */
  originConversationId: string | null
  dueAt: number; taskId: string | null; status: 'pending' | 'running' | 'done' | 'failed' | 'canceled'
  runId: string | null; attempts: number; error: string | null; createdAt: number; updatedAt: number
}
