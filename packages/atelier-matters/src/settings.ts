/**
 * What the host tells the package at the moment it is used: its IANA time zone (SDK 1.17
 * `context.timeZone()`) and the profile another package contributed for `atelier-matters`
 * (`context.profile()`). Read on every use, never cached: a profile package may load later.
 */
export interface MatterContext {
  timeZone?(): string
  profile?(): Readonly<Record<string, unknown>>
}

let context: MatterContext | null = null

export function useMatterContext(next: MatterContext | null): void {
  context = next
}

/** The host's time zone; the process zone on a host older than SDK 1.17. */
export function matterTimeZone(): string {
  try {
    const zone = context?.timeZone?.()
    if (typeof zone === 'string' && zone) return zone
  } catch { /* older host */ }
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** The user's name from the profile (`userName`), which older log entries may use in place of 使用者. */
export function matterUserName(): string | null {
  let name: unknown
  try { name = context?.profile?.().userName } catch { return null }
  return typeof name === 'string' && name.trim() ? name.trim() : null
}

// A log contains many wall-clock entries. Retain only the last formatter,
// never the profile or a map of every time zone a host has used.
let clock: { zone: string; formatter: Intl.DateTimeFormat } | undefined

/** Wall-clock parts of `at` in `timeZone`. */
export function zonedParts(at: number, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  if (clock?.zone !== timeZone) clock = { zone: timeZone, formatter: new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }) }
  const parts = Object.fromEntries(clock.formatter.formatToParts(at).map(part => [part.type, part.value]))
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second }
}

/** The instant a wall-clock time in `timeZone` names (the earlier one in a repeated hour). */
export function zonedInstant(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  const offset = (at: number) => {
    const p = zonedParts(at, timeZone)
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000
  }
  const first = wall - offset(wall)
  const second = wall - offset(first)
  return second === first ? first : Math.min(first, second)
}
