import type {
  AppAPI,
  CaptureAPI,
  FeedbackAPI,
  GuideAPI,
  NotifyAPI,
  OverlayVoiceAPI,
  ShortcutsAPI,
  VoiceAPI,
  WorkspaceBridgeAPI
} from './api/desktop'
import type {
  ProjectAPI,
  TaskAPI,
  WorkflowAPI
} from './api/workspace'
import type { InteractionAPI, ProviderAccountAPI, ModelSettingsAPI, SessionAPI, SystemAPI, WorkerHostsAPI, CredentialVaultAPI } from './api/execution'
import type { ChatAPI } from './api/chat'
import type { CanvasAPI } from './api/canvas'
import type { OwnersAPI } from './api/owners'
import type { SubagentAPI } from './api/subagents'
import type { SkillAPI, WorkflowPromptAPI } from './contracts/workflow-prompts'

/** Typed renderer bridge, composed from domain-owned transport contracts. */
export interface AtelierAPI {
  app: AppAPI
  workspace: WorkspaceBridgeAPI
  notify: NotifyAPI
  feedback: FeedbackAPI
  shortcuts: ShortcutsAPI
  capture: CaptureAPI
  guide: GuideAPI
  overlayVoice: OverlayVoiceAPI
  project: ProjectAPI
  task: TaskAPI
  interaction: InteractionAPI
  workflow: WorkflowAPI
  voice: VoiceAPI
  system: SystemAPI
  /** Optional for older preloads. */
  providerAccount?: ProviderAccountAPI
  workerHosts?: WorkerHostsAPI
  credentialVault?: CredentialVaultAPI
  /** Optional for older preloads. */
  modelSettings?: ModelSettingsAPI
  session: SessionAPI
  chat: ChatAPI
  owners: OwnersAPI
  /** Optional for older preloads. */
  subagent?: SubagentAPI
  /** Prompts of workflows, steps and skills; optional for older preloads. */
  workflowPrompt?: WorkflowPromptAPI
  skill?: SkillAPI
  /** Optional for older preloads. */
  canvas?: CanvasAPI
}
