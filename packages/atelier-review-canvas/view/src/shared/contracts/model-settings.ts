import type { LocaleTexts } from '../../../../../../view-ui/localized-text'
import type { AccountId, ProviderAccountColor, ProviderVendor } from './provider-accounts'

/** 主力 and 輕量. The two vendors' models of one tier stand in for each other. */
export type ModelTier = 'main' | 'light'
export type ModelEffort = 'low' | 'medium' | 'high'

/** Rows with an account and a model of their own. */
export type ModelUse = 'chat' | 'owner' | 'small'
/** Stage rows: the workflow chooses account and model, so they hold only the effort. */
export type StageUse = 'dev' | 'review'
/** Small calls that can be set one by one. */
export type SmallTask = 'title' | 'route' | 'complexity' | 'intake' | 'points'

export type ModelSlots = Record<ProviderVendor, Record<ModelTier, string>>

/** A model choice: a tier, or one model of the vendor. Exactly one is set. */
export interface ModelPick { tier: ModelTier | null; model: string | null }

/** A default row. */
export interface ModelRow extends ModelPick {
  vendor: ProviderVendor
  /** Pinned account; null = the vendor's accounts in order. */
  accountId: AccountId | null
  effort: ModelEffort
}

/** What one owner, small task, conversation or schedule sets itself; null inherits from the row above. */
export interface ModelOverride {
  /** Explicit account choice, including vendor order; absent keeps legacy named-model inheritance. */
  accountSet?: true
  /** Set with or without an account; null inherits vendor and account together. */
  vendor: ProviderVendor | null
  accountId: AccountId | null
  tier: ModelTier | null
  model: string | null
  effort: ModelEffort | null
}

export type VoiceInput = 'hex' | 'subscription'
export interface VoiceSettings { input: VoiceInput; voice: string }

export interface ModelSettings {
  slots: ModelSlots
  uses: Record<ModelUse, ModelRow>
  /** Effort of a stage, subagent or stage inspection. */
  stageEffort: Record<StageUse, ModelEffort>
  /** Model of a stage or subagent that names none, by its runtime. */
  stageDefaults: Record<ProviderVendor, ModelPick>
  small: Partial<Record<SmallTask, ModelOverride>>
  voice: VoiceSettings
}

/** What a run would use, and where that was set. */
export interface ModelDecision {
  vendor: ProviderVendor
  accountId: AccountId | null
  tier: ModelTier | null
  /** null = the CLI's own choice, only for chats from before model settings. */
  model: string | null
  effort: ModelEffort
  source: 'recorded' | 'own' | 'default'
}

// ── procedures ────────────────────────────────────────────────────────────

export interface ModelSlotOption {
  id: string
  name: string
  /** Accounts whose login offers it, in use order. */
  accounts: AccountId[]
}

export interface ModelSettingsAccount { id: AccountId; vendor: ProviderVendor; name: string; color: ProviderAccountColor; status: string }

/** One row of a settings page: what it sets itself and what that amounts to. */
export interface ModelSettingsRow { override: ModelOverride; effective: ModelDecision }

/** Work set apart from the tiers: a stage with its own model, or an owner, small task, conversation or schedule with its own setting. */
/** Display texts of a stage's workflow and of the stage itself, for the names next to them (`workflow-names.ts`). */
interface StageTexts { nameTexts?: LocaleTexts; stageTexts?: LocaleTexts }

export interface ModelPin extends StageTexts {
  kind: 'node' | 'owner' | 'small' | 'conversation' | 'schedule'
  id: string
  name: string
  /** Stage name of a node; null otherwise. */
  stage: string | null
  vendor: ProviderVendor
  accountId: AccountId | null
  tier: ModelTier | null
  model: string | null
  effort: ModelEffort | null
}

export interface ModelSettingsSnapshot {
  slots: ModelSlots
  options: Record<ProviderVendor, ModelSlotOption[]>
  accounts: ModelSettingsAccount[]
  uses: Record<ModelUse, ModelRow>
  stageEffort: Record<StageUse, ModelEffort>
  /** Runtime defaults for stages with no own choice; absent on older hosts. */
  stageDefaults?: Record<ProviderVendor, ModelPick>
  owners: Array<{ id: string; handle: string; name: string } & ModelSettingsRow>
  small: Array<{ id: SmallTask } & ModelSettingsRow>
  /** Quick decisions always run on Jev; only whether it has a key. */
  jev: { enabled: boolean }
  voice: VoiceSettings
  voices: string[]
  pins: ModelPin[]
  /** Runs going on now by model, which a change leaves alone. */
  running: Record<ProviderVendor, Array<{ model: string; count: number }>>
  /** model-settings.json cannot be read: the last readable settings are in force and nothing can be saved. */
  unreadable: boolean
}

/** Stages, owners, small tasks, uses and schedules that resolve to this tier or model now. */
export interface ModelUsageInput { vendor: ProviderVendor; tier?: ModelTier; model?: string }
export interface ModelUsageItem extends StageTexts { kind: 'use' | 'node' | 'owner' | 'small' | 'conversation' | 'schedule'; id: string; name: string; stage: string | null }
export interface ModelUsage { items: ModelUsageItem[]; running: number }

export interface SaveSlotInput { vendor: ProviderVendor; tier: ModelTier; model: string }
export interface SaveAccountField { account: { vendor: ProviderVendor; accountId: AccountId | null } }
export interface SaveModelField { model: ModelPick }
export interface SaveEffortField { effort: ModelEffort }
/** One field per save, or an account with a model. */
export type SaveUseInput = { use: ModelUse } & (SaveAccountField | SaveModelField | SaveEffortField | (SaveAccountField & SaveModelField))
export interface SaveStageEffortInput { use: StageUse; effort: ModelEffort }
/** One field per save, null inherits it again; `reset` drops them all. */
export type OverrideField = { account: SaveAccountField['account'] | null } | { model: ModelPick | null } | { effort: ModelEffort | null } | { reset: true } | (SaveAccountField & SaveModelField)
export type SaveOwnerInput = { ownerId: string } & OverrideField
export type SaveSmallInput = { task: SmallTask } & OverrideField
export type SaveConversationInput = { conversationId: string } & OverrideField
export type SaveScheduleInput = { scheduleId: string } & OverrideField
/** `tier` and `model` both null: the runtime's default. */
export interface SaveNodeInput { nodeId: string; tier: ModelTier | null; model: string | null }
export type SaveVoiceInput = { input: VoiceInput } | { voice: string }
