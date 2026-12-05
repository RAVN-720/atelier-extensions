import { parseDate, parseTime, type CalendarDate, type Time } from '@internationalized/date'
import type { DateValue, TimeValue } from 'react-aria-components'

export function parseISODateValue(value: string): CalendarDate | null {
  if (!value) return null
  try {
    return parseDate(value)
  } catch {
    return null
  }
}

export function formatISODateValue(value: DateValue | null): string {
  if (!value) return ''
  return [value.year, String(value.month).padStart(2, '0'), String(value.day).padStart(2, '0')].join('-')
}

export function parseTimeValue(value: string): Time | null {
  if (!value) return null
  try {
    return parseTime(value)
  } catch {
    return null
  }
}

export function formatTimeValue(value: TimeValue | null): string {
  if (!value) return ''
  return `${String(value.hour).padStart(2, '0')}:${String(value.minute).padStart(2, '0')}`
}
