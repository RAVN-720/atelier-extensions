import { defaults, ranges, switches } from './settings.json'
import type {
  BudgetProvider as HostProvider, BudgetSnapshot as HostSnapshot, QuotaNotice as HostNotice,
  QuotaSettings, QuotaSprintMode as HostMode, QuotaSprintProvider
} from '@atelier-shared/contracts/system'
import type { QuotaSettingsUpdate } from '@atelier-shared/quota'

export type {
  BudgetLimit, BudgetDailyCap, BudgetProviderSprint, QuotaSprintSource
} from '@atelier-shared/contracts/system'
export type { QuotaSettings, QuotaSettingsUpdate, QuotaSprintProvider }

// The extension still accepts legacy account IDs and only exposes its original controls.
export type QuotaSprintMode = Extract<HostMode, 'auto' | 'on' | 'off'>
export type QuotaNotice = Omit<HostNotice, 'rule'> & { rule: Exclude<HostNotice['rule'], 'login'> }
export type BudgetProvider = Omit<HostProvider, 'id'> & { id: string }
export type BudgetSnapshot = Omit<HostSnapshot, 'providers' | 'accounts' | 'sprintModes' | 'sprintMode'> & {
  providers: BudgetProvider[]
  accounts?: BudgetProvider[]
  sprintModes?: Record<QuotaSprintProvider, QuotaSprintMode>
  sprintMode?: QuotaSprintMode
}

export const quotaSprintProvider = (id: BudgetProvider['id']): QuotaSprintProvider => id.startsWith('claude') ? 'claude' : 'codex'
export const QUOTA_SPRINT_AUTO_KEYS = ['sprintAutoCodexEnabled', 'sprintAutoClaudeEnabled'] as const

/** Keep a full snapshot for legacy desktop RPC compatibility. Patch-aware
 * writers merge only edited fields. Older mobile allowlists can reject this
 * mask; never fall back to overwriting a newer setting with the stale snapshot. */
export function quotaSettingsPatch(snapshot: QuotaSettings, keys: readonly (keyof QuotaSettings)[]): QuotaSettingsUpdate {
  return { ...snapshot, patchKeys: [...keys] }
}

/**
 * Atelier's own Codex homes: Account 1 is the codex1 execution lane, Account 2
 * codex2. `~/.codex` is the person's personal home and is never a default, so
 * switching accounts there cannot change which account agents run on.
 */
export const DEFAULT_QUOTA_SETTINGS: QuotaSettings = defaults

const isHomePath = (value: unknown) => typeof value === 'string' && (value === '' || value.startsWith('/') || value.startsWith('~/'))

export function validateQuotaSettings(input: QuotaSettings): QuotaSettings {
  if (!input || !isHomePath(input.secondaryHome)) {
    throw new Error('Account 2 home must be an absolute path or start with ~/ (on the daemon host).')
  }
  if (typeof input.sprintAutoEnabled !== 'boolean') input = { ...input, sprintAutoEnabled: DEFAULT_QUOTA_SETTINGS.sprintAutoEnabled }
  for (const key of QUOTA_SPRINT_AUTO_KEYS) {
    if (input[key] === undefined) input = { ...input, [key]: input.sprintAutoEnabled }
    if (typeof input[key] !== 'boolean') throw new Error(`Invalid ${key}`)
  }
  // Files saved before Account 1 had its own setting keep working on the default.
  if (input.primaryHome === undefined) input = { ...input, primaryHome: DEFAULT_QUOTA_SETTINGS.primaryHome }
  if (!isHomePath(input.primaryHome) || input.primaryHome === '') {
    throw new Error('Account 1 home must be an absolute path or start with ~/ (on the daemon host).')
  }
  for (const key of switches as (keyof QuotaSettings)[]) {
    if (typeof input[key] !== 'boolean') throw new Error(`Invalid ${key}`)
  }
  for (const { key, max, error } of ranges) {
    const value = input[key as keyof QuotaSettings]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) throw new Error(error)
  }
  return Object.fromEntries(Object.keys(DEFAULT_QUOTA_SETTINGS).map(key => [key, input[key as keyof QuotaSettings]])) as unknown as QuotaSettings
}
