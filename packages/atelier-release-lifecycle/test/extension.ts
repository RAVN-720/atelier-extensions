import { extensionFeature, registerExtension } from '@atelier-main/extensions/registry'
import { createReleaseLifecycleHost } from '@atelier-main/release-lifecycle-host'
import { activate } from '../src/index'
import { bindReleaseHost } from '../src/host'

/** Engine modules run on the daemon's objects; core's entry points reach the engine once the package is registered. */
bindReleaseHost(createReleaseLifecycleHost())
export const fixtureIdentity = { packageId: 'atelier-release-lifecycle', version: '1.0.0', contentHash: '1'.repeat(64) }
/** Idempotent; tests that cleared the registry call it again. */
export function registerReleaseLifecycle(): void {
  if (extensionFeature('release-lifecycle')) return
  registerExtension({ id: fixtureIdentity.packageId, version: fixtureIdentity.version, source: 'installed', contentHash: fixtureIdentity.contentHash },
    hooks => activate({ features: { register: (id, value) => hooks.feature(id, () => value) } }))
}
registerReleaseLifecycle()
