/** What the package reads from its activation context (SDK 1.17), read each time it is used. */
export interface OwnerMetricsEnv {
  /** Per-host data another package contributed for this one (`contributes.profiles`); `{}` when none. */
  profile(): Readonly<Record<string, unknown>>
  /** The host's IANA time zone: owner days, quiet hours and day reports follow it. */
  timeZone(): string
}

export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

export function ownerMetricsEnv(env: Partial<OwnerMetricsEnv> = {}): OwnerMetricsEnv {
  return { profile: env.profile ?? (() => ({})), timeZone: env.timeZone ?? localTimeZone }
}
