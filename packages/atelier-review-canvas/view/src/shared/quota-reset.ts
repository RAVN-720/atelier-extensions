import type { QuotaAccountId } from './contracts/provider-accounts'
import { accountOfQuotaId, isAccountId, isCodexAccount, quotaAccountId, type CodexQuotaAccountId } from './provider-accounts'

/** The name quota samples use: the seeded pair's older names, a later account's code. */
const isCodexQuotaAccount = (value: unknown): boolean => {
  const id = accountOfQuotaId(value as QuotaAccountId)
  return isAccountId(id) && isCodexAccount(id) && quotaAccountId(id) === value
}
export interface QuotaResetInput {
  account: CodexQuotaAccountId
  accountKey: string
  idempotencyKey: string
}
export type QuotaResetOutcome = 'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed'
export interface QuotaResetResult { outcome: QuotaResetOutcome }
export function validateQuotaReset(input: unknown): QuotaResetInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid reset request')
  const value = input as Record<string, unknown>
  if (Object.keys(value).some(key => !['account', 'accountKey', 'idempotencyKey'].includes(key)) ||
      !isCodexQuotaAccount(value.account) ||
      typeof value.accountKey !== 'string' || !/^[a-f0-9]{20}$/.test(value.accountKey) ||
      typeof value.idempotencyKey !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.idempotencyKey)) throw new Error('Invalid reset request')
  return value as unknown as QuotaResetInput
}
