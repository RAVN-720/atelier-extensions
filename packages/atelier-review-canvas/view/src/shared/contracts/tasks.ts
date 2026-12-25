import type { TaskAppearance } from '../task-appearance'
// The three wire types used by this view's task snapshot. Keep the original
// issue states here because newer SDKs include additional values.
export type PreviewState = 'queued' | 'building' | 'ready' | 'failed' | 'not_deployed' | 'skipped'
export type PullRequestState = 'draft' | 'open' | 'conflict' | 'merged' | 'closed'
type QuickLinkIssueState = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'canceled' | 'duplicate'
export type TaskStatus = 'backlog' | 'in_progress' | 'done' | 'canceled'

export type TaskReportSource = 'gleap' | 'slack_customer' | 'slack_bm'

export type TaskPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent'

export interface TaskComplexityAssessment {
  level: 1 | 2 | 3 | 4 | 5
  score: number
  /** Null when the helper omitted the estimate or returned an invalid value. */
  estimatedSteps: number | null
  dimensions: { effort: number; uncertainty: number; scope: number; verification: number }
  reason: string
  /** New Codex assessments use Luna; stored assessments retain their original model. Jev assessments are choice-only. */
  model: string
}

export interface TaskClosure {
  summary: string
  followUpTaskId: string | null
  at: number
}
export interface TaskReference { id: string; title: string; status: TaskStatus }
/** The tracker issue a task was imported from (an `external_links` row, projected). */
export interface TaskExternalLink { source: string; key: string; url: string }
/**
 * A link shown as a badge on the task title: the tracker issue (`kind` is its
 * source, e.g. `linear`), then each GitHub PR the task's finished stages
 * reported. `title` disambiguates a badge whose label alone is ambiguous.
 */
export interface TaskPreview {
  state: PreviewState
  sha: string
  environment: string
  project?: string
  pullRequestUrl: string
  url?: string
  logUrl?: string
  previous?: { sha: string; url: string }
  checkedAt: number
}
export interface TaskQuickLink {
  preview?: TaskPreview
  kind: 'linear' | 'github' | 'preview' | (string & {}); label: string; url: string; title?: string
  /** The linked entity's live state, drawn the way Linear draws issues and PRs; absent until first read. */
  state?: QuickLinkState
  /** The source's own name for the state ("In Progress", "Merged"). */
  stateLabel?: string
  /** Epoch ms of the read that produced `state`. */
  stateCheckedAt?: number
}
/** Linear issue state categories (Linear's own icons) and GitHub PR states. */
export type LinearIssueState = QuickLinkIssueState
export type QuickLinkState = LinearIssueState | PullRequestState

export interface Task extends TaskAppearance {
  id: string
  projectId: string | null
  parentTaskId?: string | null
  childKind?: 'follow_up' | 'side' | null
  title: string
  notes: string | null
  attachments: string[] | null
  status: TaskStatus
  forceStartedAt?: number | null
  /** Automated Codex stages of this task may start above the 95% automation cap, up to 100%. */
  allowQuotaReserve?: boolean
  closure?: TaskClosure | null
  blockedBy?: TaskReference[]
  followUpTask?: TaskReference | null
  /** Absent from hosts older than the projection; treat like null. */
  externalLink?: TaskExternalLink | null
  /** Absent from hosts older than the projection; clients fall back to `externalLink`. */
  quickLinks?: TaskQuickLink[]
  priority: TaskPriority
  /** Durable customer-report provenance; absent on older hosts. */
  reportSource?: TaskReportSource | null
  dueDate: string | null
  /** Epoch ms before which the engine starts no stage of this task or its sub-tasks; absent when not scheduled. */
  startAt?: number | null
  sortOrder: number
  workflowId: string | null
  currentNodeId: string | null
  /** Host pinned at the first agent stage; null runs on this Mac. Absent from older hosts. */
  executionHost?: string | null
  arrivedAt: number | null
  /**
   * Set when the engine stopped an agent stage and handed the next step to a
   * person (loop cap, or a bounce that looks like an access blocker rather
   * than a defect). Cleared on every cursor move and by task.completeStage.
   */
  escalation?: TaskEscalation | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
  complexity?: TaskComplexityAssessment | null
  /** Aggregated workflow-stage usage. Present for workflow tasks returned by task.list. */
  workflowUsage?: {
    inputTokens: number | null
    outputTokens: number | null
    durationMs: number
    running: boolean
    sampledAt: number
    stageVisits?: number
  } | null
}

/**
 * Why the engine stopped auto-advancing an agent stage that already finished.
 * revisit_cap: the branch it would take leads to a stage that has already run
 * `limit` times on this task, so the next step is the human's call.
 * no_edge: the stage's output matched no outgoing edge, so there is nowhere
 * to go until someone picks a branch.
 */
export interface DeploymentShadowActivation {
  canonicalRepo: string
  observationId: string
  generation: number
  blocker?: string
}

/**
 * Why the engine handed a finished agent stage to a human instead of
 * following its decision. Persisted on the task so the overlay can still
 * show it after the fire-and-forget desktop handoff is gone.
 */
export interface TaskEscalation {
  reason: 'revisit_cap' | 'blocker_loop' | 'long_running' | 'workflow_stopped' | 'deployment_blocked'
  message: string
  at: number
  shadowActivation?: DeploymentShadowActivation
}
