import type { PacingWindow, RankingWindow, UsageAnalyticsHost } from '@atelier-main/usage-analytics'
import type { EfficiencyReportInput } from '@atelier-shared/contracts/efficiency'
import { buildTokenEfficiencyReport } from './efficiency/report'
import { calculatePacing } from './pacing'
import { rankUsage } from './ranking'

export function createUsageAnalytics(host: UsageAnalyticsHost) {
  return {
    ranking: (window: RankingWindow) => rankUsage(window, host),
    pacing: (window: PacingWindow, now: number) => calculatePacing(window, now, host),
    efficiency: (input: EfficiencyReportInput, now: number) => buildTokenEfficiencyReport(host.efficiency, input, now)
  }
}

export function activate(context: { features: { register(id: string, implementation: object): void } }): void {
  context.features.register('usage-analytics', { createService: createUsageAnalytics })
}
