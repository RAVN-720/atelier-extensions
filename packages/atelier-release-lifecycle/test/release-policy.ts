// The core synthetic policy, served by this package's engine.
import { registerReleasePolicy as registerPolicyOnly } from '@atelier-test/release-policy'
import { registerReleaseLifecycle } from './extension'
export * from '@atelier-test/release-policy'

/** Idempotent; runs on import. Tests that cleared the registry call it again. */
export function registerReleasePolicy(): void {
  registerPolicyOnly()
  registerReleaseLifecycle()
}
registerReleasePolicy()
