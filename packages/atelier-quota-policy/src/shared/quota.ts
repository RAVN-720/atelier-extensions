import { defaults, ranges, switches } from './settings.json'

type QuotaAccountId = string
type ProviderAccountColor = 'blue' | 'teal' | 'green' | 'lime' | 'violet' | 'pink' | 'grey' | 'brown'

export interface BudgetLimit {
  name: string
  usedPercent: number
  resetsAt: string | null
  resetAtMs?: number | null
}

/** Codex daily automation cap: points of the weekly quota spent since the current day started. */
export interface BudgetDailyCap {
  capPercent: number
  /** Null when the day baseline cannot be read; the cap then holds nothing. */
  spentPercent: number | null
  dayStartMs: number | null
  nextBoundaryMs: number | null
  error: string | null
}

export type QuotaSprintProvider = 'codex' | 'claude'
export type QuotaSprintMode = 'auto' | 'on' | 'off'
export type QuotaSprintSource = 'auto' | 'manual'
export interface BudgetProviderSprint {
  active: boolean
  source: QuotaSprintSource | null
  until: number | null
  autoStartsAt: number | null
  blocked: 'unreadable' | 'exhausted' | 'no_reset' | null
}

export interface BudgetProvider {
  sprint?: BudgetProviderSprint
  activeForExecution?: boolean
  availableResets?: { count: number; expiresAt: number[] } | null
  source?: string
  accountKey?: string
  /** The login behind the quota: two seats of one workspace share the account key, not this. */
  pool?: string
  /** Being removed: read for the sessions still on it, with no points, notices or place in client views. */
  closing?: true
  /** An added Claude account whose quota no read has shown yet: it takes no automatic work until one does. */
  neverRead?: true
  /** The CLI said this account has no login; it takes no work while that holds. */
  signedOut?: true
  checkedAt?: number
  id: QuotaAccountId
  name: string
  /** The account's colour; only in `BudgetSnapshot.accounts`. */
  color?: ProviderAccountColor
  connected: boolean
  /** Provider-specific automation ceiling; absent in older daemon snapshots. */
  automationCapPercent?: number
  status: 'healthy' | 'warning' | 'stopped' | 'unavailable'
  /** Governing account quota: 7-day when present, otherwise longest window; name carries its duration. */
  weekly: BudgetLimit | null
  session: BudgetLimit | null
  extraLimits: BudgetLimit[]
  schedulablePoints: number
  error: string | null
  /** Codex accounts only; absent in older daemon snapshots. */
  daily?: BudgetDailyCap
  /** The account has no daily cap: `daily` informs, nothing waits on it. */
  dailyUncapped?: boolean
}

export interface QuotaSettings {
  /** Legacy all-provider preference, retained for older clients. */
  sprintAutoEnabled: boolean
  sprintAutoCodexEnabled: boolean
  sprintAutoClaudeEnabled: boolean
  /** Codex home of Account 1 (the codex1 stage lane) on the daemon host. */
  primaryHome: string
  /** Codex home of Account 2 (the codex2 stage lane) on the daemon host. */
  secondaryHome: string
  lowUsageEnabled: boolean
  lowUsagePercent: number
  lowRemainingEnabled: boolean
  lowRemainingPercent: number
  surplusEnabled: boolean
  surplusPercent: number
  leadHours: number
}

export interface QuotaNotice {
  key: string
  accountName: string
  rule: 'lowUsage' | 'lowRemaining' | 'surplus' | 'unreadable' | 'poolLow' | 'pace'
  usedPercent: number | null
  remainingPercent: number | null
  resetAtMs: number | null
  message?: string
  exhaustAtMs?: number | null
}

export interface BudgetSnapshot {
  sprintModes?: Record<QuotaSprintProvider, QuotaSprintMode>
  /** Legacy aggregate; Auto when provider choices differ. */
  sprintMode?: QuotaSprintMode
  /** Legacy default; provider automationCapPercent overrides this ceiling. */
  automationCapPercent: 90
  /** Legacy default reserve; each provider reserves 100 minus its cap. */
  reservedPercent: 10
  /** The seeded accounts, which every client knows. */
  providers: BudgetProvider[]
  /** Every account that takes work, named and coloured as the user set it. Absent in older daemon snapshots. */
  accounts?: BudgetProvider[]
  schedulablePoints: number
  checkedAt: number
}

export const quotaSprintProvider = (id: BudgetProvider['id']): QuotaSprintProvider => id.startsWith('claude') ? 'claude' : 'codex'
export const QUOTA_SPRINT_AUTO_KEYS = ['sprintAutoCodexEnabled', 'sprintAutoClaudeEnabled'] as const

export type QuotaSettingsUpdate = Partial<QuotaSettings> & { patchKeys?: readonly (keyof QuotaSettings)[] }

/** Keep a full snapshot for legacy desktop RPC compatibility. Patch-aware
 * writers merge only edited fields. Older mobile allowlists can reject this
 * mask; never fall back to overwriting a newer setting with the stale snapshot. */
export function quotaSettingsPatch(snapshot: QuotaSettings, keys: readonly (keyof QuotaSettings)[]): QuotaSettingsUpdate {
  return { ...snapshot, patchKeys: [...keys] }
}

/** Omitted fields are preserved. Complete legacy inputs can repair a bad file. */
export function mergeQuotaSettings(input: QuotaSettingsUpdate, current: () => QuotaSettings): QuotaSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid quota settings')
  let patch: Partial<QuotaSettings> = input
  if (input.patchKeys !== undefined) {
    if (!Array.isArray(input.patchKeys) || input.patchKeys.some(key => typeof key !== 'string' || !Object.hasOwn(DEFAULT_QUOTA_SETTINGS, key) || !Object.hasOwn(input, key)) || new Set(input.patchKeys).size !== input.patchKeys.length) throw new Error('Invalid quota settings patch')
    patch = Object.fromEntries(input.patchKeys.map(key => [key, input[key as keyof QuotaSettings]]))
  }
  if (Object.hasOwn(patch, 'sprintAutoEnabled')) {
    patch = { ...Object.fromEntries(QUOTA_SPRINT_AUTO_KEYS.map(key => [key, patch.sprintAutoEnabled])), ...patch }
  }
  const complete = Object.keys(DEFAULT_QUOTA_SETTINGS).every(key => Object.hasOwn(patch, key))
  return validateQuotaSettings(complete ? patch as QuotaSettings : { ...current(), ...patch })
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
