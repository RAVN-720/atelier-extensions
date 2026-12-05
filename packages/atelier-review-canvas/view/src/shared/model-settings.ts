/** Model settings: the four slots, the default rows and what overrides them. Pure rules shared by the daemon and clients. */
import { accountVendor, isAccountId } from './provider-accounts'
import { modelNameError } from './model-runtime'
import type { AccountId, ProviderVendor } from './contracts/provider-accounts'
import type { ModelDecision, ModelEffort, ModelOverride, ModelPick, ModelRow, ModelSettings, ModelSlots, ModelTier, ModelUse, SmallTask, StageUse, VoiceInput } from './contracts/model-settings'

/** The only model names decisions start from. Everything else reads the slots. */
export const DEFAULT_SLOTS: ModelSlots = {
  codex: { main: 'gpt-6-astra', light: 'gpt-6-luna' },
  claude: { main: 'claude-opus-5-5', light: 'sonnet' }
}
export const VENDORS = ['codex', 'claude'] as const satisfies readonly ProviderVendor[]
export const MODEL_TIERS = ['main', 'light'] as const satisfies readonly ModelTier[]
export const MODEL_EFFORTS = ['low', 'medium', 'high'] as const satisfies readonly ModelEffort[]
export const MODEL_USES = ['chat', 'owner', 'small'] as const satisfies readonly ModelUse[]
export const STAGE_USES = ['dev', 'review'] as const satisfies readonly StageUse[]
export const SMALL_TASKS = ['title', 'route', 'complexity', 'intake', 'points'] as const satisfies readonly SmallTask[]

const row = (vendor: ProviderVendor, tier: ModelTier): ModelRow => ({ vendor, accountId: null, tier, model: null, effort: 'medium' })

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  slots: DEFAULT_SLOTS,
  uses: { chat: row('claude', 'main'), owner: row('claude', 'main'), small: row('codex', 'light') },
  stageEffort: { dev: 'high', review: 'medium' },
  stageDefaults: { codex: { tier: 'main', model: null }, claude: { tier: 'main', model: null } },
  small: {},
  // Legacy on-disk default; installed providers own selectable voice names.
  voice: { input: 'hex', voice: 'cove' }
}

export const NO_OVERRIDE: ModelOverride = { vendor: null, accountId: null, tier: null, model: null, effort: null }
export const hasOverride = (own: ModelOverride): boolean => Object.values(own).some(value => value !== null)

const isVendor = (value: unknown): value is ProviderVendor => value === 'codex' || value === 'claude'
export const isModelTier = (value: unknown): value is ModelTier => value === 'main' || value === 'light'
export const isModelEffort = (value: unknown): value is ModelEffort => MODEL_EFFORTS.some(effort => effort === value)
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** A stored model name this release can run on that CLI, or null. */
export const storedModel = (vendor: ProviderVendor, value: unknown): string | null =>
  typeof value === 'string' && value.trim() && !modelNameError(vendor, value) ? value.trim() : null

const storedAccount = (vendor: ProviderVendor | null, value: unknown): AccountId | null =>
  isAccountId(value) && vendor !== null && accountVendor(value) === vendor ? value : null

function storedPick(vendor: ProviderVendor, value: Record<string, unknown>, fallback: ModelPick): ModelPick {
  const model = storedModel(vendor, value.model)
  return isModelTier(value.tier) ? { tier: value.tier, model: null } : model ? { tier: null, model } : fallback
}

/** What a row says, from a file any release may have written: a value this one cannot use reads as the fallback. */
function storedRow(value: unknown, fallback: ModelRow): ModelRow {
  const stored = record(value), vendor = isVendor(stored.vendor) ? stored.vendor : fallback.vendor
  return { vendor, accountId: storedAccount(vendor, stored.accountId), ...storedPick(vendor, stored, { tier: fallback.tier ?? 'main', model: null }),
    effort: isModelEffort(stored.effort) ? stored.effort : fallback.effort }
}

/** An override from columns or the file. A pinned account names its vendor; a model of the other vendor is dropped. */
export function storedOverride(value: unknown, inherited: ProviderVendor): ModelOverride {
  const stored = record(value)
  const vendor = isVendor(stored.vendor) ? stored.vendor : null, accountId = storedAccount(vendor, stored.accountId)
  const tier = isModelTier(stored.tier) ? stored.tier : null
  return { vendor, accountId, ...(stored.accountSet === true && vendor ? { accountSet: true as const } : {}), tier, model: tier ? null : storedModel(vendor ?? inherited, stored.model), effort: isModelEffort(stored.effort) ? stored.effort : null }
}

/** `model-settings.json` as routing reads it. */
export function parseModelSettings(raw: unknown): ModelSettings {
  const stored = record(raw), defaults = DEFAULT_MODEL_SETTINGS
  const slots = record(stored.slots), uses = record(stored.uses), stageEffort = record(stored.stageEffort), stageDefaults = record(stored.stageDefaults)
  const small = record(stored.small), voice = record(stored.voice)
  const slotsOf = (vendor: ProviderVendor) => {
    const own = record(slots[vendor])
    return { main: storedModel(vendor, own.main) ?? defaults.slots[vendor].main, light: storedModel(vendor, own.light) ?? defaults.slots[vendor].light }
  }
  const smallRow = storedRow(uses.small, defaults.uses.small)
  const overrides: ModelSettings['small'] = {}
  for (const task of SMALL_TASKS) {
    const own = storedOverride(small[task], smallRow.vendor)
    if (hasOverride(own)) overrides[task] = own
  }
  const effort = (use: StageUse) => isModelEffort(stageEffort[use]) ? stageEffort[use] as ModelEffort : defaults.stageEffort[use]
  return {
    slots: { codex: slotsOf('codex'), claude: slotsOf('claude') },
    uses: { chat: storedRow(uses.chat, defaults.uses.chat), owner: storedRow(uses.owner, defaults.uses.owner), small: smallRow },
    stageEffort: { dev: effort('dev'), review: effort('review') },
    stageDefaults: { codex: storedPick('codex', record(stageDefaults.codex), defaults.stageDefaults.codex), claude: storedPick('claude', record(stageDefaults.claude), defaults.stageDefaults.claude) },
    small: overrides,
    voice: { input: voice.input === 'subscription' ? 'subscription' : 'hex' satisfies VoiceInput, voice: typeof voice.voice === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(voice.voice) ? voice.voice : defaults.voice.voice }
  }
}

/** The model a pick means on its vendor now. */
export const pickModel = (slots: ModelSlots, vendor: ProviderVendor, pick: ModelPick): string => pick.model ?? slots[vendor][pick.tier ?? 'main']

/**
 * The model another vendor runs this decision on: its own on its vendor, the
 * other vendor's model of the same tier elsewhere. A model named on its own
 * has no tier, so the other vendor's 主力 stands in for it.
 */
export function modelOn(slots: ModelSlots, decision: Pick<ModelDecision, 'vendor' | 'tier' | 'model'>, vendor: ProviderVendor): string | null {
  return vendor === decision.vendor ? decision.model : slots[vendor][decision.tier ?? 'main']
}

const decision = (slots: ModelSlots, row: ModelRow, source: ModelDecision['source']): ModelDecision =>
  ({ vendor: row.vendor, accountId: row.accountId, tier: row.tier, model: pickModel(slots, row.vendor, row), effort: row.effort, source })

/** An override over its default row. Choosing another vendor keeps the row's tier; a model of the row's own vendor means nothing there. */
export function overrideRow(base: ModelRow, own: ModelOverride): ModelRow {
  const vendor = own.vendor ?? base.vendor
  const pick = own.tier ? { tier: own.tier, model: null } : own.model ? { tier: null, model: own.model }
    : vendor === base.vendor ? { tier: base.tier, model: base.model } : { tier: base.tier ?? 'main', model: null }
  // A name stores the vendor it belongs to, which is no choice of an account: the row's pin stays in force.
  const ownAccount = own.accountSet === true || own.accountId !== null || (own.vendor !== null && !(own.model && !own.tier && own.vendor === base.vendor))
  return { vendor, accountId: ownAccount ? own.accountId : base.accountId, ...pick, effort: own.effort ?? base.effort }
}

/** Its own setting, then the default row, then the slot. */
export function decideModel(settings: ModelSettings, use: ModelUse, own: ModelOverride = NO_OVERRIDE): ModelDecision {
  return decision(settings.slots, overrideRow(settings.uses[use], own), hasOverride(own) ? 'own' : 'default')
}

export const decideSmall = (settings: ModelSettings, task: SmallTask): ModelDecision => decideModel(settings, 'small', settings.small[task])

/** A stage (or subagent) of one runtime: its own tier, its own model, else the runtime's default. No account: the workflow's runtime decides. */
export function decideStage(settings: ModelSettings, stage: { vendor: ProviderVendor; tier: ModelTier | null; model: string | null; use: StageUse; effort?: ModelEffort | null }): ModelDecision {
  const own: ModelPick | null = stage.tier ? { tier: stage.tier, model: null } : stage.model ? { tier: null, model: stage.model } : null
  return decision(settings.slots, { vendor: stage.vendor, accountId: null, ...(own ?? settings.stageDefaults[stage.vendor]), effort: stage.effort ?? settings.stageEffort[stage.use] }, own || stage.effort ? 'own' : 'default')
}

/** The tier whose slot holds this model by default, also by the older names the CLIs resolved themselves. */
export function tierOfModel(vendor: ProviderVendor, model: string | null | undefined, slots: ModelSlots = DEFAULT_SLOTS): ModelTier | null {
  const name = runnableModel(model)
  if (!name) return null
  if (name === slots[vendor].main || (vendor === 'claude' && name === 'opus')) return 'main'
  return name === slots[vendor].light ? 'light' : null
}

/**
 * Whether a session recorded on one model may be continued by an attempt that
 * now decides for the other. Records from before model settings spell 主力 as
 * nothing at all, `opus` or a misspelled id; a slot that has changed since is
 * another model.
 */
export function sameRecordedModel(vendor: ProviderVendor, recorded: string | null, decided: string | null): boolean {
  const spelled = (model: string | null) => model === null || tierOfModel(vendor, model) === 'main' ? DEFAULT_SLOTS[vendor].main : runnableModel(model)
  return recorded === decided || spelled(recorded) === spelled(decided)
}

/** Records and intents of older releases name Astra by a misspelled id no CLI knows. */
export function runnableModel(model: string | null | undefined): string | undefined {
  const trimmed = model?.trim()
  return trimmed === 'gpt-astra' ? 'gpt-6-astra' : trimmed || undefined
}

/** The chat row on another vendor: unpinned, on the same tier. */
export const chatRowOn = (models: ModelSettings, vendor: ProviderVendor): ModelSettings => models.uses.chat.vendor === vendor ? models
  : { ...models, uses: { ...models.uses, chat: { ...models.uses.chat, vendor, accountId: null, tier: models.uses.chat.tier ?? 'main', model: null } } }

/** The settings a decision is made with; a caller without the file decides by the defaults and the older file's vendor of chats. */
export const modelsOf = (settings: { models?: ModelSettings; defaultRuntime?: ProviderVendor }): ModelSettings =>
  settings.models ?? chatRowOn(DEFAULT_MODEL_SETTINGS, settings.defaultRuntime ?? DEFAULT_MODEL_SETTINGS.uses.chat.vendor)
