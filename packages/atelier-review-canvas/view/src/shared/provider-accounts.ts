/** Provider accounts: identity, order and eligibility. Pure rules shared by the daemon and clients. */
import type { AccountId, CodexAccountId, ProviderAccountColor, ProviderAccountStatus, ProviderCrossSettings, ProviderVendor, QuotaAccountId, RoutingAccount } from './contracts/provider-accounts'
import type { ModelSettings } from './contracts/model-settings'
import type { ExecutionSettings } from './contracts/system'
import { AUTOMATION_CAP, CODEX_AUTOMATION_CAP, DAILY_CODEX_CAP_PERCENT } from './quota'

export const ACCOUNT_COLORS: readonly ProviderAccountColor[] = ['blue', 'teal', 'green', 'lime', 'violet', 'pink', 'grey', 'brown']

/** Regex source of every account code, for records that embed one in text. */
export const ACCOUNT_ID_SOURCE = '(?:codex1|codex2|claude|(?:codex|claude)-[0-9a-f]{8})'
const ACCOUNT_ID = new RegExp(`^${ACCOUNT_ID_SOURCE}$`)

export function isAccountId(value: unknown): value is AccountId {
  return typeof value === 'string' && ACCOUNT_ID.test(value)
}

/** The code carries its vendor, so records of a removed account still name their runtime. */
export function accountVendor(id: AccountId): ProviderVendor {
  return id.startsWith('claude') ? 'claude' : 'codex'
}

export const isCodexAccount = (id: AccountId): id is CodexAccountId => accountVendor(id) === 'codex'

/** Quota samples, sprint choices and pace receipts were keyed before accounts had codes; the seeded pair keeps those keys. */
export type CodexQuotaAccountId = Exclude<QuotaAccountId, 'claude' | `claude-${string}`>
export function quotaAccountId(id: CodexAccountId): CodexQuotaAccountId
export function quotaAccountId(id: AccountId): QuotaAccountId
export function quotaAccountId(id: AccountId): QuotaAccountId {
  return id === 'codex1' ? 'codex-primary' : id === 'codex2' ? 'codex-secondary' : id
}

export function accountOfQuotaId(id: QuotaAccountId): AccountId {
  return id === 'codex-primary' ? 'codex1' : id === 'codex-secondary' ? 'codex2' : id
}

/** The accounts every installation starts with; their homes come from the quota settings. */
export const SEED_ACCOUNTS = [
  { id: 'codex1', name: 'Codex 1', color: 'teal' },
  { id: 'codex2', name: 'Codex 2', color: 'blue' },
  { id: 'claude', name: 'Claude 1', color: 'violet' }
] as const satisfies ReadonlyArray<{ id: AccountId; name: string; color: ProviderAccountColor }>

const SEEDED: ReadonlySet<string> = new Set(SEED_ACCOUNTS.map(account => account.id))
export const isSeededAccount = (id: string): boolean => SEEDED.has(id)

export const defaultCaps = (vendor: ProviderVendor): { weeklyCap: number; dailyCap: number | null } =>
  vendor === 'claude' ? { weeklyCap: AUTOMATION_CAP, dailyCap: null } : { weeklyCap: CODEX_AUTOMATION_CAP, dailyCap: DAILY_CODEX_CAP_PERCENT }

/** Takes new work. */
export const accountEnabled = (status: ProviderAccountStatus): boolean => status === 'active'
/** Keeps the sessions that already run on it. */
export const accountResumable = (status: ProviderAccountStatus): boolean => status === 'active' || status === 'removing'
const listed = (status: ProviderAccountStatus): boolean => status !== 'removing' && status !== 'removed'

type LegacySettings = Pick<ExecutionSettings, 'codexAccount' | 'disabledCodexAccounts'>
/** Settings as routing reads them; without `accounts` the two legacy fields describe all of them. */
export type AccountSettings = LegacySettings & { accounts?: readonly RoutingAccount[] }

/** The seeded accounts as the legacy settings describe them: the preferred Codex account first. */
export function legacyAccounts(settings: LegacySettings): RoutingAccount[] {
  const codex: CodexAccountId[] = settings.codexAccount === 'codex-secondary' ? ['codex2', 'codex1'] : ['codex1', 'codex2']
  return [...codex, 'claude' as const].map(id => ({
    id, home: null, ...defaultCaps(accountVendor(id)),
    status: settings.disabledCodexAccounts?.some(disabled => accountOfQuotaId(disabled) === id) ? 'disabled' : 'active'
  }))
}

/** Account rules take the settings or the list itself. */
export type AccountSource = AccountSettings | readonly RoutingAccount[]

export function accountsOf(source: AccountSource): readonly RoutingAccount[] {
  const list = (value: AccountSource): value is readonly RoutingAccount[] => Array.isArray(value)
  return list(source) ? source : source.accounts ?? legacyAccounts(source)
}

export function findAccount(source: AccountSource, id: AccountId): RoutingAccount | undefined {
  return accountsOf(source).find(account => account.id === id)
}

/** Accounts of one vendor that can be in a chain, first in use first. Disabled ones stay, so a skip names them. */
export function accountOrder(source: AccountSource, vendor: 'codex'): CodexAccountId[]
export function accountOrder(source: AccountSource, vendor: ProviderVendor): AccountId[]
export function accountOrder(source: AccountSource, vendor: ProviderVendor): AccountId[] {
  return accountsOf(source).filter(account => accountVendor(account.id) === vendor && listed(account.status)).map(account => account.id)
}

/** An unknown, expired, disabled or removed account takes no new work. */
export function isAccountEnabled(source: AccountSource, id: AccountId): boolean {
  const account = findAccount(source, id)
  return !!account && accountEnabled(account.status)
}

export function isAccountResumable(source: AccountSource, id: AccountId): boolean {
  const account = findAccount(source, id)
  return !!account && accountResumable(account.status)
}

export function enabledAccounts(source: AccountSource, vendor: 'codex'): CodexAccountId[]
export function enabledAccounts(source: AccountSource, vendor: ProviderVendor): AccountId[]
export function enabledAccounts(source: AccountSource, vendor: ProviderVendor): AccountId[] {
  return accountOrder(source, vendor).filter(id => isAccountEnabled(source, id))
}

/**
 * False for an account whose login is known not to offer the model while another
 * open account of its vendor may. Claude logins list names, not ids, so only
 * Codex lists answer this.
 */
export function accountServes(source: AccountSource, id: AccountId, model: string | null | undefined): boolean {
  if (!model || !isCodexAccount(id)) return true
  const lacks = (account: RoutingAccount) => !!account.models?.length && !account.models.some(offered => offered.id === model)
  const account = findAccount(source, id)
  return !account || !lacks(account) || !accountsOf(source).some(other => isCodexAccount(other.id) && accountEnabled(other.status) && !lacks(other))
}

/** The part of the settings file older releases and clients edit. */
export type LegacyPair = Required<LegacySettings>
export const legacyPair = (settings: LegacySettings): LegacyPair => ({ codexAccount: settings.codexAccount, disabledCodexAccounts: [...settings.disabledCodexAccounts ?? []] })
export const sameLegacyPair = (a: LegacyPair, b: LegacyPair): boolean => a.codexAccount === b.codexAccount
  && a.disabledCodexAccounts.length === b.disabledCodexAccounts.length && a.disabledCodexAccounts.every(id => b.disabledCodexAccounts.includes(id))

/**
 * What the two legacy fields say about these accounts. They can name only the
 * seeded pair and need one of it enabled, so an older release always reads a
 * valid file: with both off, the one first in use stays on there.
 */
export function legacyProjection(accounts: readonly RoutingAccount[]): LegacyPair {
  const pair = accounts.filter(account => account.id === 'codex1' || account.id === 'codex2')
  const legacyId = (account: RoutingAccount | undefined) => account?.id === 'codex2' ? 'codex-secondary' as const : 'codex-primary' as const
  const disabled = pair.filter(account => !accountEnabled(account.status))
  return { codexAccount: legacyId(pair[0]), disabledCodexAccounts: (disabled.length > 1 ? disabled.slice(1) : disabled).map(legacyId) }
}

/**
 * Stored accounts with what an older writer changed since: an older release or
 * client still saves the preferred account and the disabled list. `known` is
 * what the file said when the accounts last took it over (two values while an
 * edit is between the table and the file). Only a difference from all of them
 * is an edit: the fields cannot say everything the accounts hold, so comparing
 * with a fresh projection would read the missing part as the user's choice.
 */
export function withLegacyChanges<T extends RoutingAccount>(accounts: readonly T[], settings: LegacySettings, known: readonly LegacyPair[] = [legacyProjection(accounts)]): T[] {
  const now = legacyPair(settings)
  if (!known.length || known.some(pair => sameLegacyPair(pair, now))) return [...accounts]
  let result = [...accounts]
  for (const id of ['codex-primary', 'codex-secondary'] as const) {
    const off = now.disabledCodexAccounts.includes(id)
    if (known.some(pair => pair.disabledCodexAccounts.includes(id) === off)) continue
    // Only the switch an older client has: it neither revives a removed account nor clears an expired login.
    result = result.map(account => account.id !== accountOfQuotaId(id) ? account
      : off && account.status === 'active' ? { ...account, status: 'disabled' as const }
      : !off && account.status === 'disabled' ? { ...account, status: 'active' as const } : account)
  }
  return known.some(pair => pair.codexAccount === now.codexAccount) ? result : preferAccount(result, accountOfQuotaId(now.codexAccount))
}

/** The same accounts with one first in its vendor. */
export function preferAccount<T extends RoutingAccount>(accounts: readonly T[], id: AccountId): T[] {
  const chosen = accounts.find(account => account.id === id)
  return chosen ? [chosen, ...accounts.filter(account => account !== chosen)] : [...accounts]
}

/** Execution settings as the daemon reads them, with the stored accounts, the cross-vendor choice and the model settings attached. Never saved or sent to a client. */
export type RoutingSettings = ExecutionSettings & { accounts?: readonly RoutingAccount[]; cross?: ProviderCrossSettings; models?: ModelSettings
  /** The chat row was saved, not read from the older file's vendor. */ chatSaved?: boolean }
