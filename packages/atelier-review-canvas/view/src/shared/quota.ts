import type { BudgetProvider, QuotaSettings, QuotaSprintProvider } from './contracts/system'

export const quotaSprintProvider = (id: BudgetProvider['id']): QuotaSprintProvider => id.startsWith('claude') ? 'claude' : 'codex'
export const QUOTA_SPRINT_AUTO_KEYS = ['sprintAutoCodexEnabled', 'sprintAutoClaudeEnabled'] as const

export const AUTOMATION_CAP = 90 as const
export const CODEX_AUTOMATION_CAP = 95 as const
export const automationCapPercent = (id: BudgetProvider['id']): number => quotaSprintProvider(id) === 'claude' ? AUTOMATION_CAP : CODEX_AUTOMATION_CAP
/** The account's own cap; a sample from before accounts had one uses the vendor's. */
export const providerCap = (provider: Pick<BudgetProvider, 'id' | 'automationCapPercent'>): number => provider.automationCapPercent ?? automationCapPercent(provider.id)
/** Points of a Codex account's weekly quota automation may spend per day. */
export const DAILY_CODEX_CAP_PERCENT = 15 as const
export const QUOTA_SPRINT_LEAD_MS = 4 * 3_600_000
/** Ignore reset timestamp jitter within one hour when identifying a quota window. */
export const RESET_ADVANCE_MS = 3_600_000
export const CODEX_DAY_MS = 86_400_000
export const CODEX_WEEK_MS = 7 * CODEX_DAY_MS

/**
 * Daily window of a Codex quota window (a week unless the plan says otherwise,
 * e.g. monthly). Days are 24h steps from the window start (resetAtMs - windowMs).
 * A consumed manual reset starts a new window, so its moment becomes day 1's
 * start. Null when the window cannot be placed (fail open).
 */
export function codexDayWindow(resetAtMs: number | null | undefined, manualResetAtMs: number | null | undefined, now: number, windowMs: number | null | undefined = CODEX_WEEK_MS): { dayIndex: number; dayStartMs: number; nextBoundaryMs: number } | null {
  if (resetAtMs == null || !Number.isFinite(resetAtMs) || now >= resetAtMs) return null
  if (windowMs == null || !Number.isFinite(windowMs) || windowMs <= 0) windowMs = CODEX_WEEK_MS
  let start = resetAtMs - windowMs
  if (manualResetAtMs != null && manualResetAtMs > start && manualResetAtMs <= now) start = manualResetAtMs
  if (now < start) return null
  const dayIndex = Math.floor((now - start) / CODEX_DAY_MS)
  const dayStartMs = start + dayIndex * CODEX_DAY_MS
  return { dayIndex, dayStartMs, nextBoundaryMs: Math.min(dayStartMs + CODEX_DAY_MS, resetAtMs) }
}

export type QuotaSettingsUpdate = Partial<QuotaSettings> & { patchKeys?: readonly (keyof QuotaSettings)[] }
export const QUOTA_NOTIFICATION_KEYS = ['lowUsageEnabled', 'lowUsagePercent', 'lowRemainingEnabled', 'lowRemainingPercent', 'surplusEnabled', 'surplusPercent', 'leadHours'] as const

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
export const DEFAULT_QUOTA_SETTINGS: QuotaSettings = {
  sprintAutoEnabled: true,
  sprintAutoCodexEnabled: true,
  sprintAutoClaudeEnabled: true,
  primaryHome: '~/.codex-atelier-1',
  secondaryHome: '~/.codex-atelier-2',
  lowUsageEnabled: false,
  lowUsagePercent: 20,
  lowRemainingEnabled: true,
  lowRemainingPercent: 20,
  surplusEnabled: false,
  surplusPercent: 20,
  leadHours: 24
}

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
  for (const key of ['lowUsageEnabled', 'lowRemainingEnabled', 'surplusEnabled'] as const) {
    if (typeof input[key] !== 'boolean') throw new Error(`Invalid ${key}`)
  }
  for (const key of ['lowUsagePercent', 'lowRemainingPercent', 'surplusPercent', 'leadHours'] as const) {
    if (!Number.isFinite(input[key]) || input[key] < 0 || input[key] > (key === 'leadHours' ? 168 : 100)) {
      throw new Error(key === 'leadHours' ? 'Lead time must be between 0 and 168 hours.' : 'Percentages must be between 0 and 100.')
    }
  }
  return Object.fromEntries(Object.keys(DEFAULT_QUOTA_SETTINGS).map(key => [key, input[key as keyof QuotaSettings]])) as unknown as QuotaSettings
}
