import type { ChatRuntime } from './chat'
import type { AccountId, ProviderAccountColor, QuotaAccountId } from './provider-accounts'

// ─── System (sidebar features) ───────────────────────────

export interface InboxItem {
  id: string
  type: 'awaiting' | 'failed' | 'overdue'
  taskId: string
  title: string
  detail: string
  createdAt: number
}

export interface RuntimeInfo {
  id: 'codex' | 'claude'
  available: boolean
  version: string | null
  detail: string
}

export interface AgentInfo {
  nodeId: string
  name: string
  runtime: 'codex' | 'claude'
  model: string | null
  role: string | null
  goal: string | null
  workflowName: string
}

export interface AtelierStats {
  openTasks: number
  doneLast7Days: number
  projects: number
  activeWorkflows: number
  runs: { done: number; failed: number; running: number }
  doneByDay: { date: string; count: number }[]
}

export interface ApplyUpdateResult {
  status: 'applied' | 'cancelled' | 'failed'
}

/**
 * Whether a pending stable-branch update can be applied by relaunching just
 * the desktop or also has to restart the managed local daemon.
 * 'unknown' means we could not classify the diff — treat it like daemon-affecting.
 */
export type UpdateScope = 'desktop-only' | 'daemon-affecting' | 'unknown'

/**
 * How the connected daemon's build relates to this desktop build.
 * 'outdated': the daemon lacks procedures this desktop calls, or its commit is
 *   an ancestor of ours (or it predates the contract altogether).
 * 'mismatch': commits differ but neither side is provably older.
 * 'unknown': the daemon has not been probed successfully yet.
 */
export interface DaemonContract {
  commit: string | null
  status: 'in_sync' | 'outdated' | 'mismatch' | 'unknown'
  /** Daemon-routed procedures this desktop calls that the daemon does not serve. */
  missingProcedures: string[]
}

export interface AppVersionInfo {
  version: string
  buildId: string
  updateAvailable: boolean
  updateScope?: UpdateScope
  /** The candidate release is already staged in the background; the restart takes seconds. */
  updatePrepared?: boolean
  daemon?: DaemonContract
}

export interface SkillDoc {
  name: string
  content: string
}

export interface BudgetLimit {
  name: string
  usedPercent: number
  resetsAt: string | null
  resetAtMs?: number | null
  /** Length of the quota window ending at resetAtMs (Codex: weekly, monthly, …). */
  windowMs?: number | null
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

/** What is left out keeps its saved value; naming an account puts it first in use order. */
export type ExecutionSettingsInput = Pick<ExecutionSettings, 'defaultRuntime'> & Partial<ExecutionSettings>
export interface ExecutionSettings {
  defaultRuntime: ChatRuntime
  /** Primary lane of codex stages: codex-primary = codex1, codex-secondary = codex2. */
  codexAccount: 'codex-primary' | 'codex-secondary'
  /** Retired execution accounts; omitted means both enabled. Keep at least one enabled. */
  disabledCodexAccounts?: Array<'codex-primary' | 'codex-secondary'>
  /** Walk the stage lane chain on availability/auth failures. Absent = on. */
  laneFallback?: boolean
  /** Simulator resource parking. Absent = park; off still drains existing waits. */
  resourceWaitPolicy?: 'park' | 'off'
  /** Reuse recorded checks. Absent = reuse; off continues recording. */
  checkReusePolicy?: 'reuse' | 'off'
  /** Provider-limit routing. Absent = observe (record proposals, keep legacy routing). */
  laneLimitPolicy?: 'off' | 'observe' | 'enforce'
  /** Operator attribution, not authenticated identity; timestamp is set by the daemon. */
  laneLimitPolicyChange?: { actor: string; reason: string; changedAtMs: number }
  /** Read by releases before model settings only: a saved 主力 slot keeps it written. */
  claudeLaneModel?: string
  /** The same for a Codex account. */
  codexLaneModel?: string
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

export interface DispatchQuotaLog {
  lanes: Record<AccountId, {
    lane: AccountId; state: 'available' | 'over_cap' | 'unreadable'
    usedPercent: number | null; checkedAt: number | null; error: string | null
  }>
  /** Null while no Codex account is enabled. */
  effectiveCodexAccount: QuotaAccountId | null
  /** Read-only routing preview; the first enabled Codex account is capped only in this copy. */
  simulation?: {
    effectiveCodexAccount: QuotaAccountId | null
    route: {
      lane: AccountId | null
      skipped: Array<{ lane: AccountId; why: 'over_cap' | 'unreadable' | 'limited' | 'disabled'; usedPercent: number | null }>
    }
  }
  routes: Array<{ id: string; at: number; kind: string; taskId: string | null; visitId: string | null; recordId: string | null; fromLane: string; toLane: string; reason: string }>
  waits: { waits: number; distinctSubjects: number; distinctTasks: number; openNow: number; totalWaitMs: number; bySource: Record<string, number> }
  openWaits: Array<{ subject: string; taskId: string | null; startedAt: number; source: string }>
}

export type UsageSource = 'task' | 'chat' | 'voice' | 'narration' | 'unknown'

export interface UsageBreakdownEntry {
  id: string
  label: string
  runtime: string | null
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens: number
  audioInputTokens: number
  audioOutputTokens: number
  reasoningTokens: number
  entryCount: number
  lastAt: number
  status: 'started' | 'ended' | 'recorded' | 'failed'
}

export interface UsagePrimarySlice {
  source: 'task' | 'chat' | 'voice' | 'other'
  totalTokens: number
  sessionCount: number
  percent: number
}

export interface UsageCategorySummary {
  source: UsageSource
  totalTokens: number
  inputTokens: number
  outputTokens: number
  sessionCount: number
  percent: number
  entries: UsageBreakdownEntry[]
}

export interface UsageSnapshot {
  rangeStart: number
  rangeEnd: number
  trackedSince: number
  totalTokens: number
  denominatorLabel: string
  categories: UsageCategorySummary[]
  /** Task / Chat / Voice(+narration) / Other split — percentages sum to exactly 100 (or all 0). */
  primary: UsagePrimarySlice[]
  unattributedTokens: number
  hasLegacyGap: boolean
}

export type UsageAccount = AccountId
export type UsageRankKind = 'task' | 'chat' | 'session'

/** One task, chat or automated session, ranked by quota-weighted tokens. */
export interface UsageRankEntry {
  kind: UsageRankKind
  /** Task id, conversation id, or `label:<name>` for an automation grouped by its label. */
  id: string
  label: string
  /** Project, owner or automation context, when known. */
  detail: string | null
  /** Whether `id` opens a task or chat; deleted tasks and grouped automations do not. */
  openable: boolean
  /** Accounts an older client can name; `allAccounts` has the later ones too. */
  accounts: UsageAccount[]
  allAccounts?: UsageAccount[]
  runs: number
  /** All input, cache reads included. */
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  /** Uncached input + cache reads × 0.1 + output × 8 (Codex) or × 5 (Claude). */
  weightedTokens: number
  /** Percent of the window's weighted tokens. */
  share: number
  lastAt: number
  /** Some runs were recorded before cache reads were kept, so the weight is an estimate. */
  estimated: boolean
}

export interface UsageRanking {
  rangeStart: number
  rangeEnd: number
  account: UsageAccount | null
  totalWeightedTokens: number
  /** Weighted tokens per account; `unknown` holds runs recorded before accounts were kept. */
  accounts: Array<{ account: UsageAccount | 'unknown'; weightedTokens: number; share: number }>
  /** The same with every account of its own; in `accounts` later ones are one row an older client can name. */
  allAccounts?: Array<{ account: UsageAccount | 'unknown'; weightedTokens: number; share: number }>
  /** The top entries of each kind, heaviest first. */
  entries: UsageRankEntry[]
}

export interface UsageRankingInput {
  /** Window length in days ending now: 1, 7 or 14 (default 7). */
  days?: number
  account?: UsageAccount | null
}

/** One clock hour of an account's quota pacing. */
export interface QuotaPacingHour {
  /** Start of the hour. */
  at: number
  /** Last weekly used % read in the hour; null when no reading. */
  usedPercent: number | null
  /** Weekly used % gained during the hour; null when no reading. */
  burnPercent: number | null
  /** % per hour that would reach the automation cap exactly at the weekly reset. */
  sustainablePercent: number | null
  /** Tasks whose runs used this account in the hour. */
  tasks: number
  /** Complexity points of those tasks, as in points per million tokens. */
  points: number
  /** Headline tokens (fresh input + output) those tasks used in the hour. */
  tokens: number
  tokensPerPoint: number | null
}

export interface QuotaPacing {
  rangeStart: number
  rangeEnd: number
  account: UsageAccount
  /** Automation cap % for the account. */
  cap: number
  hours: QuotaPacingHour[]
  /** When the current pace alarm for the account fired; null when none. */
  alarmSince: number | null
}

export interface QuotaPacingInput {
  /** 1 or 7 days ending at the current hour (default 7). */
  days?: number
  account?: UsageAccount
}
