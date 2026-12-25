import { createEfficiencyMetrics, createWorkLedger } from './efficiency-metrics'
import { createAtelierOwnerScoreboard, createOwnerKpi } from './owner-kpi'
import { createOwnerMetrics as createMetricsModule } from './owner-metrics'
import { createWorkPointsV2 } from './work-points-v2'
import { createUserServices } from './user-engagement'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'

/** Read the active profile and host time zone on demand. */
export type OwnerMetricsEnv = Required<Pick<ActivationContext, 'profile' | 'timeZone'>>

export function createOwnerMetrics(host: OwnerMetricsHost, options: Partial<OwnerMetricsEnv> = {}) {
const env: OwnerMetricsEnv = {
  profile: options.profile ?? (() => ({})),
  timeZone: options.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone)
}
const modules0 = { ...{}, 'atelier-owner-scoreboard': createAtelierOwnerScoreboard(host, {}, env) }
const modules1 = { ...modules0, 'work-points-v2': createWorkPointsV2(host, modules0, env) }
const { userAttention, ...services } = createUserServices(host, modules1, env)
const modules2 = { ...modules1, ...services }
const modules3 = { ...modules2, 'owner-kpi': createOwnerKpi(host, modules2, userAttention) }
const modulesEfficiency = {...modules3,'efficiency-metrics':createEfficiencyMetrics(host,modules3)}
const modules5 = { ...modulesEfficiency, 'owner-metrics': createMetricsModule(host, modulesEfficiency) }
const modules6 = { ...modules5, 'work-ledger': createWorkLedger(host) }
return modules6
}
interface ActivationContext {
  features: { register(id: string, implementation: object): void }
  profile?(): Readonly<Record<string, unknown>>
  timeZone?(): string
}
export function activate(context: ActivationContext) {
  const env: Partial<OwnerMetricsEnv> = {
    ...(context.profile ? { profile: () => context.profile!() } : {}),
    ...(context.timeZone ? { timeZone: () => context.timeZone!() } : {})
  }
  context.features.register('owner-metrics', { contractVersion: 1, createService: (host: OwnerMetricsHost) => createOwnerMetrics(host, env) })
}
