import { createAtelierDiscovery } from '../src/assessment'
import { workflowIncidentHost } from '@atelier-main/workflow-incident-host'
import { createIncidentAssessment } from '../src/assessment'
import { createNativeDiscovery, createIncidentDecoder, createNativeScope } from '../src/native'

/** The detector wired to the real core host, as activate() wires it in the daemon. */
export const scope = createNativeScope(workflowIncidentHost.dataPath)
export const { nativeIncidentExclusion, nativeMetadataScope, readNativeIncidentScope } = scope
export const consumeIncidentEvent = createIncidentDecoder(workflowIncidentHost, scope)
export const discoverNativeIncidentEnds = createNativeDiscovery(workflowIncidentHost, scope, consumeIncidentEvent)
export const { assessNextIncident, assessmentFailureCause } = createIncidentAssessment(workflowIncidentHost, scope)
export { newIncidentCursor, type IncidentCursor } from '../src/native'

export const discoverAtelierIncidentEnds = createAtelierDiscovery(workflowIncidentHost)
