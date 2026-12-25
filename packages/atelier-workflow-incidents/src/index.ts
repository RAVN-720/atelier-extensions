import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'
import { createAtelierDiscovery } from './atelier'
import { createIncidentAssessment, incidentPolicy } from './assessment'
import { createNativeDiscovery, createIncidentDecoder, createNativeScope } from './native'

/** One detection pass per core sweep, run only while the host may run. Core
 * keeps repair supervision, handlers and circuit recovery; this finds and
 * classifies terminal ends and turns positive verdicts into Owner signals. */
export function createDetector(authority: WorkflowIncidentHost) {
  let stopped = false, busy = false
  const host = { ...authority, policy: { ...authority.policy,
    workflowMayRun: (...args: Parameters<WorkflowIncidentHost['policy']['workflowMayRun']>) => !stopped && authority.policy.workflowMayRun(...args) } }
  const discoverAtelierIncidentEnds = createAtelierDiscovery(host)
  const scope = createNativeScope(host.dataPath)
  const discoverNativeIncidentEnds = createNativeDiscovery(host, scope, createIncidentDecoder(host, scope))
  const { assessNextIncident } = createIncidentAssessment(host, scope)
  const { workflowSettings, workflowMayRun } = host.policy
  const { saveIncidentState } = host.store

  async function detect(): Promise<void> {
    if (stopped || busy) return
    busy = true
    try {
      const db = host.database(), name = host.hostname()
      if (!workflowMayRun(db, name)) return
      const config = workflowSettings(db, name)
      discoverAtelierIncidentEnds(db, name, config.since)
      // Native rollouts are off by default: Atelier's own stage/chat ends come
      // from the DB, so native ones are personal sessions and daemon helpers.
      // Cursors stay put; re-enabling starts from nativeSince.
      if (config.nativeSources) {
        const coverage = await discoverNativeIncidentEnds(db, host.nativeSessionRoots(), name, incidentPolicy.nativeSince(config.since, config.nativeSince))
        if (workflowMayRun(db, name, config.generation)) saveIncidentState(db, `coverage:${name}`, { ...coverage, native: true })
      } else saveIncidentState(db, `coverage:${name}`, { processed: 0, pending: 0, issues: [], checkedAt: Date.now(), native: false })
      if (workflowMayRun(db, name, config.generation)) await assessNextIncident(db, name, Date.now())
    } finally { busy = false }
  }

  return { detect, stop: () => { stopped = true } }
}

type Context = {
  features: { register(id: string, implementation: object): void }
  onDispose(callback: () => void): void
}

export function activate(context: Context): void {
  let detector: ReturnType<typeof createDetector> | undefined
  context.features.register('workflow-incidents', {
    contractVersion: 2,
    start: (host: WorkflowIncidentHost) => {
      detector?.stop()
      detector = createDetector(host)
      return detector
    }
  })
  context.onDispose(() => detector?.stop())
}
