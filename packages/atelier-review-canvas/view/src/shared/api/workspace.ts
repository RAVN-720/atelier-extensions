import type { TaskRecoveryClaimInput, TaskRecoveryHandoff } from '../contracts/task-recovery'
import type { StageAttemptCapability } from '../contracts/stage-capability'
import type { WorkflowSkillLibrary, WorkflowSkillSummaries, WorkflowGrowthDetail, OptimizationIntent, OptimizationReceipt } from '../workflow-growth'
import type { CreationReply, CreationRequest, TaskCreateInput, EventCreateInput, TaskCreationReply } from '../creation'
import type {
  Project,
  ProjectResource,
  ProjectResourceInput,
  ProjectStatus
} from '../contracts/projects'
import type { ModelEffort, ModelTier } from '../contracts/model-settings'
import type { LocaleTexts } from '../../../../../../view-ui/localized-text'
import type { MatterDetail, MatterSummary } from '../contracts/matters'
import type { ClayColor, ProjectIcon } from '../contracts/visual'
import type { TaskFollowUpHistory, TaskFollowUpHistoryInput } from '../contracts/chat'
import type { TaskPlanState } from '../contracts/task-plan'
import type { Task, TaskPriority, TaskReference, TaskStatus } from '../contracts/tasks'
import type {
  AutoTaskRouteInput,
  AutoTaskRouteResult,
  ExtendOneOffResult,
  Workflow,
  WorkflowAssigneeType,
  WorkflowDetail,
  WorkflowEdge,
  WorkflowExtensionStage,
  WorkflowJoinPolicy,
  WorkflowNode,
  WorkflowNodeKind,
  WorkflowScriptLanguage,
  WorkflowStatus
} from '../contracts/workflows'
import type {
  OverlayTaskSnapshot,
  OverlayScreenshot,
  StuckTask,
  TaskWorkflowState
} from '../contracts/workflow-execution'
import type { OutputFile, RunTranscript } from '../contracts/transcripts'
import type { AskUserRequest, AskUserResponseValues } from '../contracts/interactions'
import type { CalendarEvent } from '../contracts/scheduling'
import type { CanvasChanged } from '../contracts/canvas'

/** Localized texts by field; each field sent replaces its whole set, a field left out keeps its texts. */
type TextsWrite = { texts?: Record<string, LocaleTexts> }

export type ProjectAPI = {
  list: () => Promise<Project[]>
  /** Matters with their next check and last log line (docs/matters.md); optional for older preloads. */
  listMatters?: (input?: { status?: ProjectStatus }) => Promise<MatterSummary[]>
  /** One matter with its facts and timeline, newest first. */
  getMatter?: (input: { projectId: string }) => Promise<MatterDetail>
  /** The user opened the matter: its notices and close questions so far read as seen. */
  markMatterSeen?: (input: { projectId: string }) => Promise<{ ok: true; seenAt: number }>
  /** Fires when a project row changed outside this window (e.g. a favicon landed). */
  onChanged: (cb: (payload: { projectId: string }) => void) => () => void
}


export type TaskDependencyChangeInput = {
  taskId?: string
  blockerTaskIds: string[]
  source?: { stage?: StageAttemptCapability; chat?: { conversationId: string; turnId: string } }
}
export type TaskAPI = {

  followUp: (input: { taskId: string; content: string; images?: string[] }) => Promise<{ conversationId: string; reply: string }>
  followUpHistory: (input: TaskFollowUpHistoryInput) => Promise<TaskFollowUpHistory>
  list: (input?: { projectId?: string }) => Promise<Task[]>
  create: (input: TaskCreateInput) => Promise<Task>
  createFollowUpTask: (input: { taskId: string; key: string }) => Promise<{ task: TaskReference; created: boolean }>
  update: (input: {
    id: string
    title?: string
    notes?: string | null
    status?: TaskStatus
    priority?: TaskPriority
    dueDate?: string | null
    /** Epoch ms; null clears it. */
    startAt?: number | null
    projectId?: string | null
    sortOrder?: number
  }) => Promise<Task>
  delete: (input: { id: string }) => Promise<void>
  workflowState: (input: { taskId: string }) => Promise<TaskWorkflowState | null>
  /** Read a file a stage output names, from the machine the engine runs on. */
  readReleaseEvidence?: (input: { taskId: string; evidenceId: string }) => Promise<OutputFile>
  readOutputFile: (input: { path: string; taskId?: string | null }) => Promise<OutputFile>
  /** A stage run's stdout as transcript messages, incrementally from `offset`. */
  runTranscript: (input: { recordId: string; offset?: number; tail?: boolean; before?: number }) => Promise<RunTranscript>
  overlaySnapshot: () => Promise<OverlayTaskSnapshot>
  /**
   * Answer a stage that waits on a person. `visitId` names which live stage;
   * omitting it is allowed only while exactly one stage waits.
   */
  completeStage: (input: { taskId: string; visitId?: string | null; condition?: string; feedback?: string; attachments?: string[]; /** Revisions of the canvases the user looked at; `canvasChanged` refuses a stale look. */ canvasRevisions?: Record<string, number>; /** The open items they were shown: only these go, and one that is not listed refuses with `canvasItemsChanged`. */ canvasItems?: string[] }) => Promise<{ ok: boolean; error?: string; canvasChanged?: CanvasChanged[]; canvasItemsChanged?: true }>
  /** Enable the repository identified by an active deployment observation. */
  enableDeploymentAutoAdvance: (input: { taskId: string; visitId: string }) => Promise<{ ok: boolean; error?: string }>
  /** Re-run an agent stage inside its own visit after a terminal or exhausted failure. */
  retryStage: (input: { taskId: string; visitId?: string | null }) => Promise<{ ok: boolean; error?: string }>
  /** Re-run advance() on a task the engine forgot (idle agent stage, finished stage never routed). */
  start: (input: { taskId: string }) => Promise<{ ok: boolean; error?: string }>
  forceStart: (input: { taskId: string }) => Promise<{ ok: true; started: boolean; message?: string }>
  /** Parent plan (docs/parent-plan.md); each returns the task's plan state. Absent on older builds. */
  planAdopt?: (input: { taskId: string }) => Promise<TaskPlanState | null>
  planStart?: (input: { taskId: string }) => Promise<TaskPlanState | null>
  planHold?: (input: { taskId: string }) => Promise<TaskPlanState | null>
  planResume?: (input: { taskId: string }) => Promise<TaskPlanState | null>
  onWorkflowUpdate: (cb: (payload: { taskId: string }) => void) => () => void
  onOverlayUpdate: (cb: () => void) => () => void
}


export type WorkflowAPI = {
  skillSummaries?: () => Promise<WorkflowSkillSummaries>
  skills?: () => Promise<WorkflowSkillLibrary>
  growth?: (input: { id: string }) => Promise<WorkflowGrowthDetail>
  attentionBudget?: (input: { nodeId: string; budget: number }) => Promise<void>
  cancelOptimization?: (input: { requestId: string; authority: string }) => Promise<{ receipt: OptimizationReceipt | null; cancelled: boolean }>
  optimize?: (input: OptimizationIntent) => Promise<OptimizationReceipt>
  optimizationReceipt?: (input: { requestId: string; authority: string }) => Promise<OptimizationReceipt | null>
  createWithReceipt?: (input: CreationRequest<import('../workflow-creation').WorkflowCreateInput>) => Promise<CreationReply<Workflow>>
  nodeCreateWithReceipt?: (input: CreationRequest<import('../workflow-creation').WorkflowNodeCreateInput>) => Promise<CreationReply<WorkflowNode>>
  /** Library workflows only; pass includeOneOff to see task-owned ones too. */
  availableIcons: () => Promise<{ name: string }[]>
  list: (input?: { includeOneOff?: boolean }) => Promise<Workflow[]>
  get: (input: { id: string }) => Promise<WorkflowDetail | null>
  graph?: (input: { id: string }) => Promise<import('../contracts/workflows').WorkflowGraph | null>
  nodeGet?: (input: { id: string }) => Promise<WorkflowNode | null>
  /**
   * Extend a task (or a chat conversation) into a one-off workflow: the
   * stages become real workflow nodes owned by that task, hidden from the
   * library. Called by an agent that has decided its job is several jobs.
   */
  extendOneOff: (input: {
    taskId?: string
    conversationId?: string
    title?: string
    projectId?: string | null
    reason?: string | null
    stages: WorkflowExtensionStage[]
  }) => Promise<ExtendOneOffResult>
  /** Copy a one-off workflow into the reusable library as a draft. */
  promoteToLibrary: (input: { id: string; name?: string }) => Promise<Workflow>
  create: (input: { name: string; icon?: string; description?: string; appliesToAllProjects?: boolean; projectIds?: string[] } & TextsWrite) => Promise<Workflow>
  update: (input: { id: string; name?: string; icon?: string; description?: string | null; status?: WorkflowStatus; appliesToAllProjects?: boolean; projectIds?: string[] } & TextsWrite) => Promise<Workflow>
  delete: (input: { id: string }) => Promise<void>
  nodeCreate: (input: {
    workflowId: string
    name: string
    kind?: WorkflowNodeKind
    assigneeType?: WorkflowAssigneeType
    model?: string | null
    modelTier?: ModelTier | null
    effort?: ModelEffort | null
    fallbackModel?: string | null
    scriptLanguage?: WorkflowScriptLanguage | null
    scriptSource?: string | null
    scriptTimeoutSeconds?: number
    joinPolicy?: WorkflowJoinPolicy
    role?: string | null
    goal?: string | null
    outputSchema?: Record<string, unknown> | null
    posX?: number
    posY?: number
  } & TextsWrite) => Promise<WorkflowNode>
  nodeUpdate: (input: {
    id: string
    name?: string
    kind?: WorkflowNodeKind
    assigneeType?: WorkflowAssigneeType
    model?: string | null
    modelTier?: ModelTier | null
    effort?: ModelEffort | null
    fallbackModel?: string | null
    scriptLanguage?: WorkflowScriptLanguage | null
    scriptSource?: string | null
    scriptTimeoutSeconds?: number
    joinPolicy?: WorkflowJoinPolicy
    role?: string | null
    goal?: string | null
    outputSchema?: Record<string, unknown> | null
    posX?: number
    posY?: number
  } & TextsWrite) => Promise<WorkflowNode>
  nodeDelete: (input: { id: string }) => Promise<void>
  edgeCreate: (input: { workflowId: string; fromNodeId: string; toNodeId: string; label?: string; conditionField?: string | null; names?: Record<string, string> }) => Promise<WorkflowEdge | null>
  /** `names` replaces the whole set; omitted leaves it. */
  edgeUpdate: (input: { id: string; label?: string | null; conditionField?: string | null; names?: Record<string, string> }) => Promise<WorkflowEdge>
  edgeDelete: (input: { id: string }) => Promise<void>
}

