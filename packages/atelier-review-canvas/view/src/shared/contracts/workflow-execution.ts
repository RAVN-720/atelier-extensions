import type { ReleaseEvidenceView } from '../release-evidence'
import type { EnvironmentIncidentLink } from '../environment-incidents'
import type { TaskAppearance } from '../task-appearance'
import type { WorkflowAssigneeType, WorkflowNodeKind, WorkflowOrigin } from './workflows'
import type { TaskEscalation, TaskReference } from './tasks'
import type { TaskPlanHolder, TaskPlanState } from './task-plan'
import type { TaskFollowUpProposal } from './stage-follow-up'
import type { AskUserRequestSummary } from './interactions'

export type StageRecordStatus = 'running' | 'waiting' | 'done' | 'failed'

export interface TaskStageRecord {
  id: string
  taskId: string
  nodeId: string
  nodeName: string
  /** The visit (one activation of the node) this attempt belongs to. */
  visitId?: string | null
  status: StageRecordStatus
  /** `human` when a person decided this attempt; absent or null for an agent's or script's own result. */
  decidedBy?: string | null
  output: Record<string, unknown> | null
  error: string | null
  /** Absent on legacy/mock records; null when the runtime did not report usage. */
  inputTokens?: number | null
  outputTokens?: number | null
  /** 1-based attempt within the current visit of this node. */
  attempt?: number
  /** Provider/runtime failure code, when the CLI reported one. */
  errorCode?: string | null
  /** 1 transient, 0 terminal, null on records predating retry tracking. */
  retryable?: number | null
  /** Epoch ms of the scheduled automatic retry, when one is still coming. */
  nextRetryAt?: number | null
  /** Model this attempt ran on; null = the runtime's default. */
  model?: string | null
  /** Model/lane switch or initial limited-lane skip reason; not proof of model fallback. */
  fallbackReason?: string | null
  /** Execution lane (codex1 | codex2 | claude) the attempt ran on; null before lanes existed. */
  lane?: string | null
  createdAt: number
  completedAt: number | null
}

/** Retry posture of the stage the task is currently sitting on. */
export interface TaskStageRetry {
  /** waiting: a retry is scheduled. exhausted: only a manual Retry moves it. */
  state: 'waiting' | 'exhausted'
  attempt: number
  maxAttempts: number
  nextRetryAt: number | null
  /** Short cause, e.g. "Model overloaded". */
  reason: string
  /** Cause plus the provider's own wording. */
  message: string
  code: string | null
  /** Model the failed attempt ran on; null = the runtime's default. */
  model: string | null
  /** The failed attempt carries a model/lane routing reason, including a health skip. */
  usingFallback: boolean
  /** Set only when the scheduled attempt is the switch to this fallback model. */
  fallbackModel: string | null
  /** Set only when the scheduled attempt moves the stage to this execution lane. */
  fallbackLane?: string | null
  canManualRetry: boolean
}

/** One ticket the engine is not moving, and what would move it. */
export interface StuckTask {
  taskId: string
  title: string
  projectId: string | null
  workflowName: string | null
  nodeName: string | null
  assigneeType: WorkflowAssigneeType | null
  reason: 'parked' | 'retry_exhausted' | 'dead_runner' | 'idle_stage' | 'stale_backlog' | 'human_waiting' | 'escalated' | 'waiting_too_long'
  /** Human-readable cause, with the last error or escalation text when there is one. */
  detail: string
  /** What an operator (or the caretaker autopilot) can call to move it. */
  action: 'fix_then_retry' | 'recover' | 'kick' | 'wait_for_pickup' | 'human_decision'
  /** Epoch ms of the last engine activity, or the original wait start for waiting stages. */
  sinceAt: number
}

export interface TaskParked {
  /**
   * revisit_cap: the loop guard stopped the ticket for a person.
   * no_edge: the last stage finished and matched no transition.
   * unmet_join: signals are waiting on a stage whose `all` join can never be
   *   satisfied — the authoring fault the validator also reports.
   */
  reason: 'revisit_cap' | 'no_edge' | 'unmet_join'
  nextNodeId: string | null
  nextNodeName: string | null
  /** Completed runs of `nextNodeId` on this task so far. */
  visits: number
  limit: number
}

/** How one live activation of a stage is doing, for the multi-stage views. */
export type TaskWorkflowStageState = 'waiting' | 'ready' | 'running' | 'human' | 'awaiting_user' | 'failed' | 'blocked' | 'paused'

/** Last confirmed PR-head comparison for an open human merge gate. */
export interface MergeGateHeadView {
  status: 'unchanged' | 'moved' | 'closed'
  unreviewedCommits: number | null
  rewritten: boolean
  message: string
  checkedAt: number
  /** Consecutive failed refreshes since the last confirmed comparison. */
  failures: number
}

/**
 * One live visit of a stage. A ticket can have several at once — parallel
 * automated work, or an automated stage running beside a human gate.
 */
export interface TaskWorkflowStage {
  incidentIds?: string[]
  visitId: string
  nodeId: string
  name: string
  kind: WorkflowNodeKind
  assigneeType: WorkflowAssigneeType
  /** Activation round; a rework opens the next one. */
  round: number
  arrivedAt: number
  state: TaskWorkflowStageState
  /** Current admission hold, projected from durable wait evidence. */
  waitReason?: string
  /** Running a bounded completion-result repair in the original session. */
  repairingResult?: boolean
  goal: string | null
  /** Completed evidence on this visit's causal path, including its own attempts.
   * Absent on older hosts; an empty list means no review evidence is available. */
  reviewRecordIds?: string[]
  /** Decoded, task-bound screenshot receipts projected by the host. */
  reviewEvidence?: ReleaseEvidenceView[]
  mergeGateHead?: MergeGateHeadView
  branchOptions: string[]
  /** Names of `branchOptions` by BCP 47 tag; the submitted value stays the option. Absent on older hosts. */
  branchNames?: Record<string, Record<string, string>>
  /**
   * The stage also has an unlabeled exit. Guarded exits fire only on a
   * matching decision; when none matches, the unlabeled ones fire as the
   * default path, so a person needs a plain "complete" button to take it
   * even when labeled choices are on offer.
   */
  hasDefaultExit?: boolean
  escalation: TaskEscalation | null
  retry: TaskStageRetry | null
}

export interface TaskWorkflowState {
  parentTask?: { id: string; title: string; status: string; kind: 'follow_up' | 'side' } | null
  childTasks?: { id: string; title: string; status: string; kind: 'follow_up' | 'side' }[]
  waitingOnSideTask?: { taskId: string; title: string } | null
  /** Absent on older daemons; null when the task has no plan. */
  plan?: TaskPlanState | null
  planHeldBy?: TaskPlanHolder | null
  canStartPlan?: boolean
  followUps?: TaskFollowUpProposal[]
  followUpSource?: TaskReference | null
  /** One stable step for a task without a bound workflow. */
  standaloneStep?: { id: string; name: string; state: TaskWorkflowStageState | 'done' }
  incidents?: EnvironmentIncidentLink[]
  workflow: { id: string; name: string; origin: WorkflowOrigin } | null
  /**
   * Deterministic legacy projection of `activeStages` for clients that still
   * read a single cursor. Prefer `activeStages`.
   */
  currentNode: {
    id: string
    name: string
    kind: WorkflowNodeKind
    assigneeType: WorkflowAssigneeType
    model: string | null
    fallbackModel: string | null
    role: string | null
    goal: string | null
    branchOptions: string[]
    /** See TaskWorkflowStage.branchNames */
    branchNames?: Record<string, Record<string, string>>
    /** See TaskWorkflowStage.hasDefaultExit */
    hasDefaultExit?: boolean
  } | null
  /** Every stage that is live right now, waiting/ready/running/human/failed. */
  activeStages: TaskWorkflowStage[]
  records: TaskStageRecord[]
  handoff?: HumanStageHandoff | null
  /** True while ANY visit of this task is executing. */
  running: boolean
  /** Null when the current stage has no failed attempt to recover from. */
  retry?: TaskStageRetry | null
  /** Set when the engine deliberately stopped at a finished agent stage. */
  parked?: TaskParked | null
  /** Set while a human has to pick the branch out of an escalated agent stage. */
  escalation?: TaskEscalation | null
}

export type OverlayTaskTurn = 'agent' | 'human'

export type OverlayTaskPreviewStatus = 'done' | 'running' | 'failed' | 'current' | 'blocked'

export interface OverlayTaskPreviewStage {
  /** Stable identity for one workflow visit; repeated graph nodes stay distinct. */
  visitId: string
  id: string
  name: string
  status: OverlayTaskPreviewStatus
}

export interface HumanStageTestUrl {
  provider: string
  label: string
  url: string
}

/** Deployment evidence and acceptance checks handed from automation to a human stage. */
export interface HumanStageHandoff {
  commitSha: string | null
  summary: string
  testUrls: HumanStageTestUrl[]
  testChecklist: string[]
}

export interface OverlayTaskItem extends TaskAppearance {
  /** Unread canvas replies; absent in older daemon snapshots. */
  canvasUnread?: number
  /** Absent in cached snapshots from older daemons. */
  priority?: import('./tasks').TaskPriority
  parentTaskId?: string | null
  childKind?: 'follow_up' | 'side' | null
  waitingOnSideTask?: { taskId: string; title: string } | null
  /** Optional for older daemon snapshots; child attention stays on the child. */
  plan?: { phase: TaskPlanState['phase']; finished: number; failed: number; total: number } | null
  /** An active stage failed with no automatic retry scheduled; independent of acknowledgment. */
  hasError?: boolean
  id: string
  /** Project binding; absent on snapshots produced by older clients. */
  projectId?: string | null
  title: string
  turn: OverlayTaskTurn
  assigneeType: WorkflowAssigneeType
  attentionKey: string | null
  blockedBy?: TaskReference[]
  needsAttention: boolean
  /** Live task execution with no pending form; keeps durable blockers quiet until it settles. */
  attentionSuppressed?: boolean
  /**
   * A current stage or task-bound chat is executing right now. `turn` only says whose
   * side the ticket is on: a backlog row waiting on the pickup scheduler, or
   * one parked after a failed stage, is just as much an agent turn as a live
   * run. Absent on snapshots produced by older clients.
   */
  running?: boolean
  /** A running agent is synchronously waiting for this form response. */
  askUserRequest?: AskUserRequestSummary | null
  progress: { done: number; total: number }
  currentStage: {
    id: string
    /** Exact cursor activation; absent in snapshots from older daemons. */
    visitId?: string | null
    name: string
    goal: string | null
    branchOptions: string[]
    /** See TaskWorkflowStage.branchNames */
    branchNames?: Record<string, Record<string, string>>
    /** See TaskWorkflowStage.hasDefaultExit */
    hasDefaultExit?: boolean
    handoff?: HumanStageHandoff | null
    /** The agent stage stopped and is waiting for a person to pick its exit. */
    escalation?: TaskEscalation | null
  }
  previewStages: OverlayTaskPreviewStage[]
  /**
   * Every stage that is live on this ticket. `currentStage` above stays the
   * compact legacy summary for surfaces with no room; a rail that can afford
   * it reads this instead. Absent on snapshots produced by older clients.
   */
  currentStages?: Array<{
    visitId: string
    id: string
    name: string
    assigneeType: WorkflowAssigneeType
    state: TaskWorkflowStageState
    /** Explicit workflow deployment capability on this live visit. */
    deploying?: boolean
  }>
}

export interface OverlayTaskSnapshot {
  items: OverlayTaskItem[]
}

/**
 * Per-display hide/show state for the tasks overlay panel. Only stores the
 * displays the user has explicitly hidden; every unlisted display defaults to
 * shown so a newly attached monitor keeps the existing behavior.
 */
export interface OverlayScreenshot {
  id: string
  name: string
  mimeType: 'image/png' | 'image/jpeg'
  bytes: Uint8Array
}

export interface StageRunInfo {
  id: string
  taskId: string
  taskTitle: string
  nodeName: string
  status: StageRecordStatus
  error: string | null
  createdAt: number
  completedAt: number | null
}

export interface WorkSessionInput { taskId: string; visitId: string; recordId: string }

/** Omitted selectors preserve the complete historical list and message payload. */
export interface WorkSessionListInput {
  taskId: string
  recordId?: string
  visitId?: string
  /** Card projection: final message only, with its displayed 60-codepoint text suffixes. */
  messages?: 'preview'
}

export interface WorkSessionState extends WorkSessionInput {
  owner: string; sessionId: string | null
  state: 'queued' | 'awaiting_user' | 'active' | 'stopping' | 'paused' | 'conversing' | 'resuming' | 'completed' | 'failed'
  error: string | null
  awaitingDecision: string | null
  resumeWait: string | null
  /** The original session cannot resume; use the stage’s explicit fresh retry. */
  resumeUnavailable?: string | null
  messages: Array<{ resumeStartedAt?: number | null; resumeRequestedAt?: number | null; attachments?: string[] | null; activity?: import('../execution-activity').ExecutionActivity; id: string; visitId: string; content: string; reply: string | null; error: string | null; runnerPid: number | null; createdAt: number; completedAt: number | null; authorOwnerId?: string | null }>
}
