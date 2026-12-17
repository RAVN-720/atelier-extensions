import type { ReleaseLifecycleHost } from '@atelier-main/release-lifecycle-host'

/**
 * The daemon's own objects, bound by createService before any engine code runs. Modules import these names as they
 * imported the core modules before the move; the bindings are live, so nothing here is read at load time.
 */
type Host = ReleaseLifecycleHost

export let getDb: Host['getDb']
export let ValidationError: Host['ValidationError']
export let ReleaseRemoteError: Host['ReleaseRemoteError']
export let ReleaseTrackerUnavailable: Host['ReleaseTrackerUnavailable']
export let ReleaseInvariantError: Host['ReleaseInvariantError']
export let ReleaseWait: Host['ReleaseWait']
export let isReleaseRole: Host['isReleaseRole']
export let RELEASE_ROLE_KEYS: Host['RELEASE_ROLE_KEYS']
export let registeredReleasePolicy: Host['registeredReleasePolicy']
export let releaseGraphMatches: Host['releaseGraphMatches']
export let releaseRoleNames: Host['releaseRoleNames']
export let releaseTrackerProvider: Host['releaseTrackerProvider']
export let releaseTrackerProviderIds: Host['releaseTrackerProviderIds']
export let RELEASE_POLICY_MISSING: Host['RELEASE_POLICY_MISSING']
export let releaseReplacement: Host['releaseReplacement']
export let releaseRoleForVisit: Host['releaseRoleForVisit']
export let setReleaseWorkflowMode: Host['setReleaseWorkflowMode']
export let unservedReplacement: Host['unservedReplacement']
export let assertStageAttemptCapability: Host['assertStageAttemptCapability']
export let hasPendingAgentInteraction: Host['hasPendingAgentInteraction']
export let incidentCompletionAllowed: Host['incidentCompletionAllowed']
export let readDeploymentClaim: Host['readDeploymentClaim']
export let deploymentTargetDigest: Host['deploymentTargetDigest']
export let releasePrSetDigest: Host['releasePrSetDigest']
export let deploymentActor: Host['deploymentActor']
export let beginDeploymentRound: Host['beginDeploymentRound']
export let deploymentControl: Host['deploymentControl']
export let reserveDeploymentProbe: Host['reserveDeploymentProbe']
export let reserveDeploymentRemote: Host['reserveDeploymentRemote']
export let companionPullRequests: Host['companionPullRequests']
export let companionReview: Host['companionReview']
export let verifyPublicationTargets: Host['verifyPublicationTargets']
export let verifyRepositoryDeployment: Host['verifyRepositoryDeployment']
export let verifyRepositoryTargets: Host['verifyRepositoryTargets']
export let deployedDaemonBundle: Host['deployedDaemonBundle']
export let resolveSourceRepo: Host['resolveSourceRepo']
export let loadProjectEnvironment: Host['loadProjectEnvironment']
export let resolveRunningCommit: Host['resolveRunningCommit']
export let hostOperatorSecret: Host['hostOperatorSecret']
export let isDeploymentProviderId: Host['isDeploymentProviderId']
export let agentDir: Host['agentDir']
export let decodeImageBytes: Host['decodeImageBytes']
export let decodeImageFormat: Host['decodeImageFormat']
export let EVIDENCE_MAX_BYTES: Host['EVIDENCE_MAX_BYTES']
export let evidenceText: Host['evidenceText']
export let failEvidence: Host['failEvidence']
export let readVerifiedEvidence: Host['readVerifiedEvidence']
export let retainedEvidenceBytes: Host['retainedEvidenceBytes']

let bound: Host | undefined
export function bindReleaseHost(host: Host): void {
  bound = host
  ;({ getDb, ValidationError, ReleaseRemoteError, ReleaseTrackerUnavailable, ReleaseInvariantError, ReleaseWait, isReleaseRole, RELEASE_ROLE_KEYS, registeredReleasePolicy, releaseGraphMatches, releaseRoleNames, releaseTrackerProvider, releaseTrackerProviderIds, RELEASE_POLICY_MISSING, releaseReplacement, releaseRoleForVisit, setReleaseWorkflowMode, unservedReplacement, assertStageAttemptCapability, hasPendingAgentInteraction, incidentCompletionAllowed, readDeploymentClaim, deploymentTargetDigest, releasePrSetDigest, deploymentActor, beginDeploymentRound, deploymentControl, reserveDeploymentProbe, reserveDeploymentRemote, companionPullRequests, companionReview, verifyPublicationTargets, verifyRepositoryDeployment, verifyRepositoryTargets, deployedDaemonBundle, resolveSourceRepo, loadProjectEnvironment, resolveRunningCommit, hostOperatorSecret, isDeploymentProviderId, agentDir, decodeImageBytes, decodeImageFormat, EVIDENCE_MAX_BYTES, evidenceText, failEvidence, readVerifiedEvidence, retainedEvidenceBytes } = host)
}
export const releaseHostBound = (): boolean => !!bound
