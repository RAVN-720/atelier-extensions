import { extensionFeature, registerExtension } from '@atelier-main/extensions/registry'
import { MODEL_EVALUATION_FEATURE } from '@atelier-main/model-evaluation-feature'
import { activate as activateEvaluation } from '../../atelier-model-evaluation/src/index'
import { registerOwnerMetrics } from '../../atelier-owner-metrics/test/extension'
import { activate } from '../rust/host.mjs'

export function registerAnalytics(): void {
  registerExtension({ id: 'atelier-usage-analytics', source: 'installed', version: '1.0.0' }, hooks => {
    activate({ features: { register: (id, implementation) => hooks.feature(id, () => implementation) } })
  })
}

/** The efficiency report reads the work-points version and owner metrics from the owner-metrics
 * extension and derives task vectors through the model-evaluation extension. */
export function registerReportDependencies(): void {
  registerOwnerMetrics()
  if (extensionFeature(MODEL_EVALUATION_FEATURE)) return
  registerExtension({ id: 'atelier-model-evaluation', version: '1.0.0', source: 'installed', contentHash: 'evaluation-fixture-v1' }, hooks => {
    activateEvaluation({ features: { register: (id, feature) => hooks.feature(id, () => feature) } })
  })
}
