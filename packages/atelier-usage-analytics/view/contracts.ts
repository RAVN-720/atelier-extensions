/** Read-only view DTOs consumed from the host. */
export type UsageAccount = 'codex1' | 'codex2' | 'claude' | `codex-${string}` | `claude-${string}`
export type AccountColor = 'blue' | 'teal' | 'green' | 'lime' | 'violet' | 'pink' | 'grey' | 'brown'

export interface ProviderAccountList {
  accounts: Array<{
    id: UsageAccount
    vendor: 'codex' | 'claude'
    status: 'active' | 'disabled' | 'expired' | 'removing' | 'removed'
    inUse: boolean
    name: string
    color: AccountColor
  }>
}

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
