import { ChevronDown } from 'lucide-react'
import type { CSSProperties } from 'react'
import type { AccountColor, ProviderAccountList, UsageAccount } from './contracts'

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
  return { name: id === 'unknown' ? '未記錄帳號' : id.startsWith('claude') ? 'Claude' : 'Codex', color: 'grey' }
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
  const color = options.find(option => option.value === value)?.color
  return <div className="analytics-account-field" style={color ? accountStyle(color) : undefined}>
    {color && <i aria-hidden="true"/>}
    <select aria-label={label} value={value} onChange={event => onChange(event.currentTarget.value)}>
      {value === '' && <option value="" disabled>帳號</option>}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    <ChevronDown size={16} aria-hidden="true"/>
  </div>
}
