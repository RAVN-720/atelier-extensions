export type ProviderVendor = 'codex' | 'claude'

/** Account codes written into every record. The three seeded accounts keep their lane names; a later one carries its vendor and a random code. */
export type AccountId = 'codex1' | 'codex2' | 'claude' | `codex-${string}` | `claude-${string}`
export type CodexAccountId = 'codex1' | 'codex2' | `codex-${string}`

/** Account as quota samples, sprint choices and pace receipts name it: the seeded Codex pair keeps its older names. */
export type QuotaAccountId = 'codex-primary' | 'codex-secondary' | 'claude' | `codex-${string}` | `claude-${string}`

/** `removing` takes no new work while its running work ends; `removed` is a tombstone that keeps the code, name and colour. */
export type ProviderAccountStatus = 'active' | 'disabled' | 'expired' | 'removing' | 'removed'

/** Names of the `--account-*` colour tokens. */
export type ProviderAccountColor = 'blue' | 'teal' | 'green' | 'lime' | 'violet' | 'pink' | 'grey' | 'brown'

/** What routing reads. A list is ordered: the position of an account within its vendor is its use order. */
export interface RoutingAccount {
  id: AccountId
  status: ProviderAccountStatus
  /** Codex home or Claude config folder; null = the host's default Claude login. */
  home: string | null
  weeklyCap: number
  /** Points of the weekly quota automatic work may spend per day; null = no daily cap. */
  dailyCap: number | null
  /** Models its login offers; empty until read. */
  models?: ReadonlyArray<{ id: string }>
}

export interface ProviderAccountUsageWindow {
  name: string
  usedPercent: number
  resetAtMs: number | null
}

export interface ProviderAccountWork {
  kind: 'stage' | 'chat' | 'subagent'
  state: 'running' | 'waiting'
  /** Stage record, chat turn or subagent run. */
  id: string
  title: string
  /** Stage name of stage work; null otherwise. */
  stage: string | null
  taskId: string | null
  conversationId: string | null
}

/** One account as clients see it. Never carries homes, logins or tokens. */
export interface ProviderAccount {
  id: AccountId
  vendor: ProviderVendor
  name: string
  color: ProviderAccountColor
  email: string | null
  plan: string | null
  status: ProviderAccountStatus
  /** Position within its vendor, 0 first. */
  order: number
  weeklyCap: number
  dailyCap: number | null
  /** First account automatic work of this vendor takes now. */
  inUse: boolean
  /** Active, but the last read found no login: it may be signed in again without waiting for more proof. */
  signedOut?: true
  usage: {
    /** Key of this account in `system.budget` and `system.consumeQuotaReset`. */
    quotaId: QuotaAccountId
    /** Hash of the login the sample read; a quota reset names it. */
    accountKey: string | null
    availableResets: { count: number; expiresAt: number[] } | null
    connected: boolean
    checkedAt: number | null
    error: string | null
    weekly: ProviderAccountUsageWindow | null
    session: ProviderAccountUsageWindow | null
    extra: ProviderAccountUsageWindow[]
    dailySpentPercent: number | null
    dailyResetsAtMs: number | null
    sprinting: boolean
  }
  /** Work on this account: running now, and sessions waiting to resume on it. */
  work: ProviderAccountWork[]
  /** Models the login offers, read at login and daily. Empty until the first read. */
  models?: ProviderAccountModel[]
  modelsAt?: number | null
  removedAt: number | null
}

export interface ProviderAccountModel { id: string; name: string }

/** Work that cannot start because of accounts: no account takes it, or the one it needs is over its quota. */
export interface ProviderAccountWait {
  kind: 'stage' | 'chat' | 'subagent'
  id: string
  title: string
  stage: string | null
  taskId: string | null
  conversationId: string | null
  /** `no_model`: an open account does not offer the model, so the work waits for `account`, which may. */
  reason: 'no_account' | 'quota' | 'expired' | 'no_model'
  /** Account it waits for; null when no account can take it. */
  account: AccountId | null
  /** When that account's quota resets. */
  until: number | null
  /** The work's account rule leaves it no account: why, in a notice's words. Absent from a host that predates rules. */
  scopeReason?: string
}

/** What automatic work of a vendor does once none of its accounts can take it. */
export type ProviderCrossChoice = 'switch' | 'wait'
export type ProviderCrossSettings = Record<ProviderVendor, ProviderCrossChoice>

export interface ProviderAccountList {
  accounts: ProviderAccount[]
  /** Absent from a host that predates them. */
  waits?: ProviderAccountWait[]
  cross?: ProviderCrossSettings
  /** The Jev API key is write-only: a client learns only whether there is one it can replace. */
  jevKey?: { set: boolean; source: 'file' | 'environment' | null }
  leftovers?: ProviderLoginLeftover[]
}

export type ProviderLoginMethod =
  /** Codex: the user types `userCode` on the page. */
  | 'device'
  /** Codex: the browser ends on an address that only the host can open; the user pastes it. */
  | 'web'
  /** Claude: the page shows a code; the user pastes it. */
  | 'code'

export type ProviderLoginFailure =
  | 'duplicate' | 'other_login' | 'wrong_code' | 'timeout' | 'canceled' | 'interrupted' | 'failed'

/** One login in progress or just finished. Carries no token; `userCode` is the only code a client reads. */
export interface ProviderLogin {
  id: string
  vendor: ProviderVendor
  method: ProviderLoginMethod
  /** The account being reconnected, or the new one once connected. */
  accountId: AccountId | null
  /** `starting`: no page yet. `waiting`: for the user. `checking`: the user finished, the login is being read. */
  state: 'starting' | 'waiting' | 'checking' | 'connected' | 'failed'
  url: string | null
  userCode: string | null
  /** When the login is given up. */
  expiresAt: number
  failure: { kind: ProviderLoginFailure; message: string; email: string | null; accountName: string | null } | null
}
/** `viewer` names one open page: several may follow one login, and it is canceled when the last of them closes. */
export interface ProviderLoginStartInput { vendor: ProviderVendor; id?: string; method?: 'device' | 'web'; viewer?: string }
/** `loginId`: that login, also a while after it ended; without one, or once it is forgotten, the vendor's latest. */
export interface ProviderLoginStatusInput { vendor: ProviderVendor; loginId?: string }
/** Sent once, never queued, logged or recorded. */
export interface ProviderLoginSubmitInput { loginId: string; code: string }
/** Without `viewer` the login ends whoever follows it. */
export interface ProviderLoginCancelInput { loginId: string; viewer?: string }
/** A new login that was stored although its sign-in broke off, and is no account. */
export interface ProviderLoginLeftover { id: string; vendor: ProviderVendor; email: string | null; /** The account it already is. */ accountName: string | null }
export interface ProviderLoginLeftoverInput { id: string }
export interface ProviderLoginCancelResult { ok: true; ended: boolean }

/** What accounts are called, also the removed ones: all a page needs that only names them. */
export interface ProviderAccountNames { accounts: Array<Pick<ProviderAccount, 'id' | 'vendor' | 'name' | 'color' | 'status'>> }

/** What removing an account changes, read before the user decides. */
/** Something that uses one account only. */
export interface ProviderAccountPin { kind: 'use' | 'owner' | 'small' | 'conversation' | 'schedule'; id: string; name: string }
export interface ProviderAccountRemoval {
  id: AccountId
  work: ProviderAccountWork[]
  /** Set when no other account of the vendor can take its work. */
  lastOfVendor: {
    /** The other accounts of the vendor that are only disabled or expired. */
    others: Array<{ name: string; status: ProviderAccountStatus }>
    /** Workflow stages of this vendor. */
    stages: number
    /** Vendor that takes them; null = they wait. */
    movesTo: ProviderVendor | null
  } | null
  /** Removing it also signs the host's own CLI out. */
  hostLogin: boolean
  /** Pinned to it: they take the vendor's accounts in order from then on. An older daemon names none. */
  pins?: ProviderAccountPin[]
  /** Hand it back with the removal: proof that this was read. Short-lived, good for one removal while nothing above changed. */
  nonce: string
}
/** `drain`: closed to new work, removed once its work ends. `now`: its work starts over on another account. */
export interface ProviderAccountRemoveInput { id: string; mode: 'drain' | 'now'; nonce: string }
export interface ProviderCrossInput { vendor: ProviderVendor; choice: ProviderCrossChoice }
export interface JevKeyInput { key: string }
export interface ProviderAccountRenameInput { id: string; name: string }
export interface ProviderAccountRecolorInput { id: string; color: ProviderAccountColor }
/** Every account of the vendor that is not removed, first in use first. */
export interface ProviderAccountReorderInput { vendor: ProviderVendor; ids: string[] }
export interface ProviderAccountEnableInput { id: string; enabled: boolean }
export interface ProviderAccountCapsInput { id: string; weeklyCap?: number; dailyCap?: number | null }
export interface ProviderAccountRemovalInput { id: string }

/** Accounts a vendor's work may use: the primary, then the fallback; null = no fallback, the work waits. */
export interface AccountRule { primary: AccountId; fallback: AccountId | null }
/** One saved rule. `rule` null: a project inherits the global rule, the global scope keeps the older account order. `broken`: the stored row cannot be read, so the vendor takes no account. */
export interface AccountRuleSlot { rule: AccountRule | null; version: number; broken?: true }
export type AccountRuleSlots = Record<ProviderVendor, AccountRuleSlot>
/** Where a vendor's rule comes from. */
export type AccountRuleSource = 'project' | 'global' | 'legacy'
export interface AccountPolicy {
  global: AccountRuleSlots
  /** What a vendor does before a global rule is saved. */
  legacy: Record<ProviderVendor, { order: AccountId[]; cross: ProviderCrossChoice }>
  /** Projects that set their own rule for a vendor. */
  projects: Array<{ id: string; name: string; rules: AccountRuleSlots }>
  /** The project asked for; null without one or when it does not exist. */
  project: { id: string; name: string; rules: AccountRuleSlots } | null
}
export interface AccountPolicyInput { projectId?: string }
/** `projectId` null is the global scope. `rule` null restores inheritance (a project) and is refused for the global scope. `baseVersion` is the version read: a later save refuses an older one. */
export interface AccountPolicySaveInput { projectId: string | null; vendor: ProviderVendor; rule: AccountRule | null; baseVersion: number }
