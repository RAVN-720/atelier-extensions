import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { registerOwnerMetrics } from '../../atelier-owner-metrics/test/extension'
import { activate } from '../src/index'
import { SEED_PROFILE } from './seeds'
/** Guardrail counters (ownerCounterDays) come from the owner-metrics extension. */
export function installOwnerMetrics(): void {
  resetExtensionsForTest()
  registerOwnerMetrics()
}
export function installExperiments(): void {
  installOwnerMetrics()
  const disposers: Array<() => void> = []
  registerExtension({ id: 'atelier-context-experiments', version: '1.0.0', source: 'installed', dispose: () => disposers.forEach(stop => stop()) }, hooks => {
    activate({ features: { register: (id, feature) => hooks.feature(id, () => feature) }, onDispose: stop => disposers.push(stop), profile: () => SEED_PROFILE })
  })
}
