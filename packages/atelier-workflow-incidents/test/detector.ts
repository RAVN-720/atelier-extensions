import { createAtelierDiscovery } from '../src/atelier'
import { workflowIncidentHost } from '@atelier-main/workflow-incident-host'
import { createIncidentAssessment } from '../src/assessment'
import { createIncidentDecoder } from '../src/evidence'
import { createNativeDiscovery } from '../src/native'
import { createNativeScope } from '../src/scope'

/** The detector wired to the real core host, as activate() wires it in the daemon. */
export const scope = createNativeScope(workflowIncidentHost.dataPath)
export const { nativeIncidentExclusion, nativeMetadataScope, readNativeIncidentScope } = scope
export const consumeIncidentEvent = createIncidentDecoder(workflowIncidentHost, scope)
export const discoverNativeIncidentEnds = createNativeDiscovery(workflowIncidentHost, scope, consumeIncidentEvent)
export const { assessNextIncident, assessmentFailureCause } = createIncidentAssessment(workflowIncidentHost, scope)
export { newIncidentCursor, type IncidentCursor } from '../src/evidence'

export const discoverAtelierIncidentEnds = createAtelierDiscovery(workflowIncidentHost)
