/**
 * Local-date helpers shared by routine scheduling and recurrence. "Local" is the host's time zone:
 * the daemon sets it from the extension context (setTimeZone), and without one it is the process's own zone.
 */
export const DAY_MS = 86_400_000

const pad = (value: number) => String(value).padStart(2, '0')

interface WallClock { year: number; month: number; day: number; hour: number; minute: number }

let zoneFormat: Intl.DateTimeFormat | null = null

/** Sets the IANA zone `localDate` and `minuteOfDay` use; unset or unknown falls back to the process's zone. */
export function setTimeZone(timeZone: string | null | undefined): void {
  zoneFormat = null
  if (!timeZone) return
  try {
    zoneFormat = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
  } catch { zoneFormat = null }
}

/** The zone set with setTimeZone, or null for the process's zone. */
export const timeZone = (): string | null => zoneFormat?.resolvedOptions().timeZone ?? null

function wallClock(at: number): WallClock {
  if (!zoneFormat) {
    const date = new Date(at)
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes() }
  }
  const parts: Record<string, number> = {}
  for (const part of zoneFormat.formatToParts(at)) if (part.type !== 'literal') parts[part.type] = Number(part.value)
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute }
}

export function isTimeboxDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

export function localDate(at: number): string {
  const { year, month, day } = wallClock(at)
  return `${year}-${pad(month)}-${pad(day)}`
}

/** The minute on the host's local clock. */
export function minuteOfDay(at: number): number {
  const { hour, minute } = wallClock(at)
  return hour * 60 + minute
}

export function formatMinute(minute: number): string {
  const clamped = Math.max(0, Math.round(minute))
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const next = new Date(Date.UTC(y, m - 1, d + days))
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

/** Sunday = 0 … Saturday = 6, for a local date. */
export function weekdayOf(date: string): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const at = (date: string) => { const [y, m, d] = date.split('-').map(Number); return Date.UTC(y, m - 1, d) }
  return Math.round((at(to) - at(from)) / DAY_MS)
}
