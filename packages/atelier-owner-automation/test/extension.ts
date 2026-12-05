import { extensionFeature, registerExtension } from '@atelier-main/extensions/registry'
import { activate } from '../src/index'
// Core binds the policy's host when this module loads (production: handlers.ts).
import '@atelier-main/owner-automation-host'

export function registerOwnerAutomation(): void {
  if (extensionFeature('owner-automation')) return
  registerExtension({ id: 'atelier-owner-automation', source: 'installed', version: '1.1.0', contentHash: '2'.repeat(64) }, hooks => {
    activate({ features: { register: (id, implementation) => hooks.feature(id, () => implementation) } })
  })
}
