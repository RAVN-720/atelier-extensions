import type { ModelBenchmarkInput, ModelTaskProfileInput, ModelTrialStartInput, ModelTrialStopInput, ModelRoutingReport } from '../contracts/model-routing'
import type { WorkerHost, WorkerHostInvite, WorkerHostTask, WorkerHostUpdate } from '../contracts/worker-hosts'
import type { CredentialSaveInput, CredentialSaveResult, CredentialTarget, CredentialUses, CredentialUsesInput, CredentialVaultList } from '../contracts/credential-vault'
import type {
  AgentInteractionAuthority,
  AgentInteractionRequest,
  AgentSecretAnswer,
  AskUserResponseValues
} from '../contracts/interactions'
import type {
  AgentInfo,
  AppVersionInfo,
  ApplyUpdateResult,
  AtelierStats,
  BudgetSnapshot,
  DispatchQuotaLog,
  ExecutionSettings,
  ExecutionSettingsInput,
  InboxItem,
  QuotaSettings,
  QuotaSprintMode,
  QuotaSprintProvider,
  RuntimeInfo,
  SkillDoc,
  UsageSnapshot,
  UsageRanking,
  UsageRankingInput,
  QuotaPacing,
  QuotaPacingInput
} from '../contracts/system'
import type { JevKeyInput, ProviderAccountCapsInput, ProviderAccountEnableInput, ProviderAccountList, ProviderAccountNames, ProviderAccountRecolorInput, ProviderAccountRemoval, ProviderAccountRemovalInput, ProviderAccountRemoveInput, ProviderAccountRenameInput, ProviderAccountReorderInput, ProviderCrossInput, AccountPolicy, AccountPolicyInput, AccountPolicySaveInput, ProviderLogin, ProviderLoginCancelInput, ProviderLoginLeftoverInput, ProviderLoginStartInput, ProviderLoginStatusInput, ProviderLoginSubmitInput } from '../contracts/provider-accounts'
import type { ModelSettingsSnapshot, ModelUsage, ModelUsageInput, SaveConversationInput, SaveNodeInput, SaveOwnerInput, SaveScheduleInput, SaveSlotInput, SaveSmallInput, SaveStageEffortInput, SaveUseInput, SaveVoiceInput } from '../contracts/model-settings'
import type { EfficiencyReport, EfficiencyReportInput } from '../contracts/efficiency'
import type { DesktopIdentity } from '../contracts/identity'
import type { StageRunInfo, WorkSessionInput, WorkSessionListInput, WorkSessionState } from '../contracts/workflow-execution'

export type InteractionAPI = {
  get: (input: { id: string; authority: AgentInteractionAuthority; imageMode?: 'preview' }) => Promise<AgentInteractionRequest>
  image?: (input: { id: string; authority: AgentInteractionAuthority; imageKey: string }) => Promise<string>
  answer: (input: { id: string; authority: AgentInteractionAuthority; values: AskUserResponseValues; note?: string }) => Promise<{ ok: true }>
  saveCredentials: (input: { id: string; authority: AgentInteractionAuthority; origin: string; username: string; password: string; profileEmail: string }) => Promise<{ ok: true }>
  saveSecret: (input: { interactionId: string; authority: AgentInteractionAuthority; value: string }) => Promise<AgentSecretAnswer>
  declineSecret: (input: { interactionId: string; authority: AgentInteractionAuthority }) => Promise<AgentSecretAnswer>
}


export type SystemAPI = {
  recentRuns: () => Promise<StageRunInfo[]>
  executionSettings: () => Promise<ExecutionSettings>
  /** The user's display name and Chrome identities (`<dataDir>/identity.json` on the daemon host). */
  identity: () => Promise<DesktopIdentity>
  saveExecutionSettings: (input: ExecutionSettingsInput) => Promise<ExecutionSettings>
  consumeQuotaReset: (input: import('../quota-reset').QuotaResetInput) => Promise<import('../quota-reset').QuotaResetResult>
  quotaSettings: () => Promise<QuotaSettings>
  saveQuotaSettings: (input: import('../quota').QuotaSettingsUpdate) => Promise<QuotaSettings>
  setQuotaSprint: (input: { mode: QuotaSprintMode; provider?: QuotaSprintProvider }) => Promise<BudgetSnapshot>
  budget: (input?: { force?: boolean }) => Promise<BudgetSnapshot>
  /** Tasks, chats and automated sessions ranked by quota-weighted tokens. */
  usageRanking?: (input?: UsageRankingInput) => Promise<UsageRanking>
  quotaPacing?: (input?: QuotaPacingInput) => Promise<QuotaPacing>
  /** Exact tokens vs. work delivered (`efficiency.tokens`). */
  efficiencyTokens?: (input?: EfficiencyReportInput) => Promise<EfficiencyReport>
  /** App identity, stable-branch update decision, and the daemon contract check. */
  appVersion: () => Promise<AppVersionInfo>
  /** User-triggered rebuild/relaunch that applies app changes and restarts a managed local daemon. */
  applyUpdate: () => Promise<ApplyUpdateResult>
}

/** Codex and Claude accounts. Each edit answers with the whole list. */
export type ProviderAccountAPI = {
  list: (input?: { refresh?: boolean }) => Promise<ProviderAccountList>
  names: () => Promise<ProviderAccountNames>
  rename: (input: ProviderAccountRenameInput) => Promise<ProviderAccountList>
  recolor: (input: ProviderAccountRecolorInput) => Promise<ProviderAccountList>
  reorder: (input: ProviderAccountReorderInput) => Promise<ProviderAccountList>
  setEnabled: (input: ProviderAccountEnableInput) => Promise<ProviderAccountList>
  setCaps: (input: ProviderAccountCapsInput) => Promise<ProviderAccountList>
  removal: (input: ProviderAccountRemovalInput) => Promise<ProviderAccountRemoval>
  remove: (input: ProviderAccountRemoveInput) => Promise<ProviderAccountList>
  setCross: (input: ProviderCrossInput) => Promise<ProviderAccountList>
  /** Account rules: the global one, projects with their own, and the asked project's. */
  policy: (input?: AccountPolicyInput) => Promise<AccountPolicy>
  savePolicy: (input: AccountPolicySaveInput) => Promise<AccountPolicy>
  /** One login per vendor at a time; null when none runs or just ended. */
  login: (input: ProviderLoginStatusInput) => Promise<ProviderLogin | null>
  loginStart: (input: ProviderLoginStartInput) => Promise<ProviderLogin>
  loginSubmit: (input: ProviderLoginSubmitInput) => Promise<ProviderLogin>
  loginCancel: (input: ProviderLoginCancelInput) => Promise<{ ok: true }>
  signOutLeftover: (input: ProviderLoginLeftoverInput) => Promise<ProviderAccountList>
  saveJevKey: (input: JevKeyInput) => Promise<ProviderAccountList>
  removeJevKey: () => Promise<ProviderAccountList>
}

/** Stored credentials: names and use history only. A value goes in once through `save` and never comes back. */
export type CredentialVaultAPI = {
  list: () => Promise<CredentialVaultList>
  save: (input: CredentialSaveInput) => Promise<CredentialSaveResult>
  remove: (input: CredentialTarget) => Promise<{ removed: true }>
  uses: (input: CredentialUsesInput) => Promise<CredentialUses>
}

/** Hosts that run agent stages: this Mac and the enrolled workers. */
export type WorkerHostsAPI = {
  list: () => Promise<WorkerHost[]>
  /** One host's running and waiting stages. */
  tasks: (input: { id: string }) => Promise<WorkerHostTask[]>
  /** A fresh single-use invite inside the installation prompt. */
  invite: () => Promise<WorkerHostInvite>
  update: (input: WorkerHostUpdate) => Promise<WorkerHost>
  remove: (input: { id: string }) => Promise<{ ok: true }>
}

/** Model settings. Each save changes one field and answers with the whole page. */
export type ModelSettingsAPI = {
  get: () => Promise<ModelSettingsSnapshot>
  usage: (input: ModelUsageInput) => Promise<ModelUsage>
  saveSlot: (input: SaveSlotInput) => Promise<ModelSettingsSnapshot>
  saveUse: (input: SaveUseInput) => Promise<ModelSettingsSnapshot>
  saveStageEffort: (input: SaveStageEffortInput) => Promise<ModelSettingsSnapshot>
  saveSmall: (input: SaveSmallInput) => Promise<ModelSettingsSnapshot>
  saveOwner: (input: SaveOwnerInput) => Promise<ModelSettingsSnapshot>
  saveConversation: (input: SaveConversationInput) => Promise<ModelSettingsSnapshot>
  saveSchedule: (input: SaveScheduleInput) => Promise<ModelSettingsSnapshot>
  saveNode: (input: SaveNodeInput) => Promise<ModelSettingsSnapshot>
  saveVoice: (input: SaveVoiceInput) => Promise<ModelSettingsSnapshot>
}

export type SessionAPI = {
  list: (input: WorkSessionListInput) => Promise<WorkSessionState[]>
  get: (input: WorkSessionInput) => Promise<WorkSessionState>
  pause: (input: WorkSessionInput) => Promise<WorkSessionState>
  send: (input: WorkSessionInput & { requestId: string; content: string; images?: string[] }) => Promise<WorkSessionState>
  resume: (input: WorkSessionInput) => Promise<{ accepted: true }>
}
