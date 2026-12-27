import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { SelectField } from '../../../view-ui/SelectField'
import type { CSSProperties } from 'react'
import type { ProviderAccount, ProviderAccountColor as AccountColor } from '@atelier-shared/contracts/provider-accounts'
import type { UsageAccount } from '@atelier-shared/contracts/system'

export interface ProviderAccountList {
  accounts: Array<Pick<ProviderAccount, 'id' | 'vendor' | 'status' | 'inUse' | 'name' | 'color'>>
}

const VENDORS = ['codex', 'claude'] as const
const SEEDS = [
  { id: 'codex1', name: 'Codex 1', color: 'teal' },
  { id: 'codex2', name: 'Codex 2', color: 'blue' },
  { id: 'claude', name: 'Claude 1', color: 'violet' }
] as const

export interface AccountLabel { name: string; color: AccountColor }

export function accountLabel(list: ProviderAccountList | null, id: string): AccountLabel {
  const account = list?.accounts.find(candidate => candidate.id === id) ?? SEEDS.find(seed => seed.id === id)
  if (account) return { name: account.name, color: account.color }
  return { name: id === 'unknown' ? uiText('未記錄帳號') : id.startsWith('claude') ? 'Claude' : 'Codex', color: 'grey' }
}

export const accountStyle = (color: AccountColor) => ({ '--acct': `var(--account-${color})` }) as CSSProperties

export function AccountName({ name, color }: AccountLabel) {
  return <span className="account-name" style={accountStyle(color)}><i aria-hidden="true"/>{name}</span>
}

interface AccountChoice { value: UsageAccount | 'all'; label: string; color?: AccountColor }

export function accountChoices(list: ProviderAccountList | null): AccountChoice[] {
  const ids = list
    ? VENDORS.flatMap(vendor => list.accounts.filter(account => account.vendor === vendor).map(account => account.id))
    : SEEDS.map(account => account.id)
  return ids.map(value => {
    const { name: label, color } = accountLabel(list, value)
    return { value, label, color }
  })
}

export function AccountSelect({ label, value, options, onChange }: {
  label: string
  value: string
  options: AccountChoice[]
  onChange(value: string): void
}) {
  useUiLocale()
  const color = options.find(option => option.value === value)?.color
  return <SelectField className="analytics-account-field" aria-label={label} value={value} onChange={onChange}
    placeholder={uiText("帳號")} options={options} icon={color && <i style={accountStyle(color)} aria-hidden="true"/>}/>
}

// Keep only the labels and selection data used by the charts.
export function accountSnapshot(value: unknown): ProviderAccountList {
  const { accounts } = value as ProviderAccountList
  return { accounts: accounts.map(({ id, vendor, status, inUse, name, color }) => ({ id, vendor, status, inUse, name, color })) }
}
