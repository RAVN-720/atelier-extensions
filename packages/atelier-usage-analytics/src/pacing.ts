import type { PacingWindow, UsageAnalyticsHost } from '@atelier-main/usage-analytics'
import type { QuotaPacing, QuotaPacingHour } from '@atelier-shared/contracts/system'

const HOUR_MS = 3_600_000

/** Hourly quota use against the sustainable rate, alongside the work that ran. */
export function calculatePacing(window: PacingWindow, now: number, host: UsageAnalyticsHost): QuotaPacing {
  const { rangeStart, rangeEnd, account, cap } = window
  const providerId = host.quotaAccountId(account)
  const samples = host.pacingSamples(providerId, now, rangeStart)
  const { work, points } = host.pacingWork(account, rangeStart, rangeEnd)
  // Same gain rule as the pace alarm: rounding flicker, a reset or a switched account is not use.
  const gains = host.usedGains(samples.map(sample => ({ at: sample.at, usedPercent: sample.used, resetAtMs: sample.resetAt, accountKey: sample.accountKey })))
  const hours: QuotaPacingHour[] = []
  for (let at = rangeStart, bucket = 0; at < rangeEnd; at += HOUR_MS, bucket++) {
    const inHour = samples.filter(sample => sample.at >= at && sample.at < at + HOUR_MS)
    const last = inHour.at(-1)
    const burn = last ? inHour.reduce((sum, sample) => sum + (gains[samples.indexOf(sample)]?.gain ?? 0), 0) : null
    const sustainable = last && last.resetAt != null && last.resetAt > last.at
      ? Math.max(0, cap - last.used) / ((last.resetAt - last.at) / HOUR_MS) : null
    const rows = work.filter(row => row.bucket === bucket)
    const tokens = rows.reduce((sum, row) => sum + row.tokens, 0)
    const hourPoints = rows.reduce((sum, row) => sum + (points.get(row.taskId) ?? 0), 0)
    // Retain the legacy field for older clients. Missing scores cannot contribute to either side.
    const scoredTokens = rows.reduce((sum, row) => sum + ((points.get(row.taskId) ?? 0) > 0 ? row.tokens : 0), 0)
    hours.push({ at, usedPercent: last?.used ?? null, burnPercent: burn, sustainablePercent: sustainable, tasks: rows.length, points: hourPoints, tokens, tokensPerPoint: hourPoints > 0 ? scoredTokens / hourPoints : null })
  }
  const accountKey = samples.at(-1)?.accountKey
  return { ...window, hours, alarmSince: accountKey ? host.paceAlarmSince(providerId, accountKey) : null }
}
