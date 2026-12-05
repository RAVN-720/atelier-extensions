import {createEfficiencyMetrics} from './efficiency-metrics'
import { createAtelierOwnerScoreboard } from './atelier-owner-scoreboard'
import { createOwnerKpi } from './owner-kpi'
import { createOwnerMetrics as createMetricsModule } from './owner-metrics'
import { createWorkLedger } from './work-ledger'
import { createWorkPointsV2 } from './work-points-v2'
import { createUserEngagement } from './user-engagement'
import { createUserMood } from './user-mood'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'
import { ownerMetricsEnv, type OwnerMetricsEnv } from './env'
export function createOwnerMetrics(host: OwnerMetricsHost, options: Partial<OwnerMetricsEnv> = {}) {
const env = ownerMetricsEnv(options)
const modules0 = { ...{}, 'atelier-owner-scoreboard': createAtelierOwnerScoreboard(host, {}, env) }
const modules1 = { ...modules0, 'work-points-v2': createWorkPointsV2(host, modules0, env) }
const modules2 = { ...modules1, 'user-engagement': createUserEngagement(host, modules1, env) }
const modules3 = { ...modules2, 'owner-kpi': createOwnerKpi(host, modules2) }
const modules4 = { ...modules3, 'user-mood': createUserMood(host, modules3) }
const modulesEfficiency = {...modules4,'efficiency-metrics':createEfficiencyMetrics(host,modules4)}
const modules5 = { ...modulesEfficiency, 'owner-metrics': createMetricsModule(host, modulesEfficiency) }
const modules6 = { ...modules5, 'work-ledger': createWorkLedger(host, modules5) }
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
