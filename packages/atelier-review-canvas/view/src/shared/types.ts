/** Compatibility exports for domain data and renderer transport contracts.
 * Domain modules import their direct owners; keep this barrel at the boundary.
 */
export type { StageFollowUp, TaskFollowUpProposal } from './contracts/stage-follow-up'
export type { ClayColor, ProjectIcon } from './contracts/visual'
export type { TaskStatus, TaskPriority, TaskComplexityAssessment, Task, TaskEscalation } from './contracts/tasks'
export type {
  Project,
  ProjectResourceKind,
  ProjectResource,
  ProjectResourceInput,
  ExternalLinkOutcome,
  ExternalLink
} from './contracts/projects'
export type {
  StageRecordStatus,
  TaskStageRecord,
  TaskStageRetry,
  StuckTask,
  TaskParked,
  TaskWorkflowStageState,
  TaskWorkflowStage,
  TaskWorkflowState,
  OverlayTaskTurn,
  OverlayTaskPreviewStatus,
  OverlayTaskPreviewStage,
  HumanStageTestUrl,
  HumanStageHandoff,
  OverlayTaskItem,
  OverlayTaskSnapshot,
  OverlayScreenshot,
  StageRunInfo,
  WorkSessionInput,
  WorkSessionListInput,
  WorkSessionState
} from './contracts/workflow-execution'
export type { RunTranscriptMessage, RunTranscript, OutputFile } from './contracts/transcripts'
export type {
  WorkflowJoinPolicy,
  WorkflowStatus,
  WorkflowNodeKind,
  WorkflowAssigneeType,
  WorkflowScriptLanguage,
  WorkflowOrigin,
  Workflow,
  WorkflowExtensionStage,
  PendingWorkflowExtension,
  ExtendOneOffResult,
  AutoTaskRouteInput,
  AutoTaskRouteResult,
  WorkflowNode,
  WorkflowEdge,
  WorkflowDetail
} from './contracts/workflows'
export type {
  AskUserFieldValue,
  AskUserResponseValues,
  AgentExecutionKind,
  AgentInteractionAuthority,
  AgentInteractionSummary,
  AgentInteractionRequest,
  AgentSecretAnswer,
  AgentSecretRequest,
  AskUserRequestSummary,
  AskUserRequest
} from './contracts/interactions'
export type {
  CalendarEvent,
  AgentScheduleRepeat,
  AgentScheduleStatus,
  AgentSchedule
} from './contracts/scheduling'
export type {
  GuideAnnotation,
  OverlayHtmlScene,
  OverlayHtmlSceneBounds,
  OverlayTargetDescriptor,
  OverlayMirrorTarget,
  OverlayMirrorCrop,
  OverlayMirrorScene,
  OverlayMirrorSource,
  OverlayMirrorClick,
  OverlayCommand,
  OverlayVoiceState,
  OverlaySubtitlePrefs,
  OverlayVoiceCommand,
  GuideStep,
  FeedbackSession,
  TaskHandoff,
  OverlaySurfaceTone
} from './contracts/overlay'
export type {
  ChatRuntime,
  ChatRailState,
  ChatRailItem,
  ChatRailSnapshot,
  ChatAttention,
  OverlayInitialMessageResult,
  Conversation,
  ChatMessage,
  TaskFollowUpHistoryInput,
  TaskFollowUpHistory
} from './contracts/chat'
export type { AtelierAPI } from './api'
export type {
  InboxItem,
  RuntimeInfo,
  AgentInfo,
  AtelierStats,
  ApplyUpdateResult,
  UpdateScope,
  DaemonContract,
  AppVersionInfo,
  SkillDoc,
  BudgetLimit,
  BudgetDailyCap,
  QuotaSprintMode,
  QuotaSprintProvider,
  QuotaSprintSource,
  BudgetProviderSprint,
  BudgetProvider,
  ExecutionSettings,
  QuotaSettings,
  QuotaNotice,
  BudgetSnapshot,
  UsageSource,
  UsageBreakdownEntry,
  UsagePrimarySlice,
  UsageCategorySummary,
  UsageSnapshot,
  UsageAccount,
  UsageRankKind,
  UsageRankEntry,
  UsageRanking,
  UsageRankingInput,
  QuotaPacingHour,
  QuotaPacing,
  QuotaPacingInput
} from './contracts/system'
export type {
  EfficiencyDays,
  EfficiencyDimension,
  EfficiencyGroup,
  EfficiencyStep,
  EfficiencyOverhead,
  TokenCounts,
  ModelTokens,
  UsageKind,
  EfficiencyKind,
  EfficiencyCoverageCell,
  EfficiencyCoverage,
  EfficiencyReport,
  EfficiencyReportInput
} from './contracts/efficiency'
