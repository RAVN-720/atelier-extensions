import { getDb } from './host'
import { ReleaseLifecycleStore } from './release-lifecycle-store'
export { ReleaseLifecycleStore, ReleaseWait, validateObservationDecision } from './release-lifecycle-store'
export function getReleaseLifecycleStore(): ReleaseLifecycleStore {
  return new ReleaseLifecycleStore(getDb().$client)
}
