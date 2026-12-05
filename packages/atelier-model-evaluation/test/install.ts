import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { activate } from '../src/index'
export function installEvaluation(contentHash = 'evaluation-fixture-v1'): void {
  resetExtensionsForTest()
  registerExtension({ id: 'atelier-model-evaluation', version: '1.0.0', source: 'installed', contentHash }, hooks => {
    activate({ features: { register: (id, feature) => hooks.feature(id, () => feature) } })
  })
}
