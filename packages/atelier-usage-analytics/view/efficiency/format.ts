import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, getLocale } from '../../../../view-ui/catalog'
const { msg } = compiledMessages(viewCatalog)

export const trim = (value: number, digits: number) => String(Number(value.toFixed(digits)))
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
export function tokens(value: number | null): string {
  if (value === null) return '—'
  if (value < 10_000) return Math.round(value).toLocaleString('en-US')
  if (getLocale() === 'en') return compact.format(value)
  return value < 100_000_000 ? msg`${trim(value / 10_000, 1)} 萬` : msg`${trim(value / 100_000_000, 2)} 億`
}

/** Fraction 0–1 as a whole percent; a non-zero value below 1% stays visible. */
export const share = (value: number | null) => value === null ? '—' : value > 0 && value < 0.01 ? '<1%' : `${Math.round(value * 100)}%`
