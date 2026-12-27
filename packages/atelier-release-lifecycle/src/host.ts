import type { ReleaseSubject } from '@atelier-shared/release-lifecycle'
import type Database from 'better-sqlite3'
import { wasm } from './policy-wasm.json'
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


// The import-free kernel cannot call back into a host while it reads this
// fixed scratch space. No retained input strings or per-task Wasm instances.
const policy = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64'))).exports as unknown as {
  memory: WebAssembly.Memory
  round_begin(status: number, checks: number, replay: boolean): number
  round_check(state: number, status: number, references: number): number
  history_begin(now: number): void
  history_sample(at: number): number
  history_finish(): number
  history_at(index: number): number
  recovery_required(count: number): number
  cooldown(current: number, now: number, retry: number, count: number): number
  retry_delay(previous: number, attempts: number): number
  request_allowed(model: boolean, write: boolean, models: number, remote: number, recent: number, scoped: number, writes: number): number
  lease_flags(same: boolean, until: number, now: number): number
  lease_fold(occupied: number, flags: number, alive: boolean): number
  runner_allowed(occupied: number, sameTask: boolean): number
  buffer(): number
  valid(kind: number, size: number): number
  timestamp(size: number): number
  prefix(): number
  marker(size: number): number
  tracker(size: number): number
  handoff_open(active: boolean, done: boolean, routed: boolean, generation: number, idLength: number): number
  scan_open(active: boolean, circuit: boolean, cooling: boolean, busy: number): number
  has_capacity(busy: number): number
  effect_current(sameMode: boolean, sending: boolean, uncertain: boolean, confirmed: boolean, wasPending: boolean,
    pending: boolean, noDispatch: boolean, sameGeneration: boolean, repaired: boolean, hashMatches: boolean): number
  signals_valid(emitted: boolean, allConsumed: boolean): number
  receipt_matches(verified: boolean, samePlan: boolean, numericMode: boolean): number
  attestation_checks(staleHandoff: boolean, staleReceipt: boolean): number
  round_route(observation: boolean, initial: boolean, pending: boolean): number
  route_open(paused: boolean, done: boolean, running: boolean): number
  latest_non_end(latest: number, end: boolean, completed: number): number
  eligible_end(end: boolean, routed: boolean, completed: number, latest: number): number
  earliest_arrival(earliest: number, arrived: number): number
  recovery_ptr(): number
  recovery_len(): number
  recovery_position(active: number, unrouted: number, emitted: number, activeEnd: boolean): number
}
export const retryDelay = policy.retry_delay
// The input is freshly parsed JSON. Finish the entire update before any DB or host callbacks.
export function circuitWindow(times: unknown, now: number, current: number, retry?: number) {
  if (!Array.isArray(times)) return null
  policy.history_begin(now)
  for (const at of times) if (typeof at !== 'number' || !policy.history_sample(at)) return null
  const count = policy.history_finish()
  const failures = Array.from({ length: count }, (_, i) => policy.history_at(i))
  return { failures, cooldown: policy.cooldown(current, now, retry ?? NaN, count), recovery: !!policy.recovery_required(count) }
}
export const recovery = {
  latestNonEnd: policy.latest_non_end, eligibleEnd: policy.eligible_end, earliestArrival: policy.earliest_arrival,
  attestationChecks: policy.attestation_checks, roundRoute: policy.round_route, routeOpen: policy.route_open,
  scanOpen: policy.scan_open, hasCapacity: policy.has_capacity, effectCurrent: policy.effect_current,
  signalsValid: policy.signals_valid, receiptMatches: policy.receipt_matches,
}
function recoveryStatements() {
  const tokens = Buffer.from(policy.memory.buffer, policy.recovery_ptr(), policy.recovery_len()).toString().split('\0')
  const queries: Record<string, string> = Object.create(null)
  for (let i = 0; i < tokens.length - 1; i += 2) queries[tokens[i]] = tokens[i + 1]
  return Object.freeze(queries)
}
export const recoverySql = recoveryStatements()
export const roundPolicy = { begin: policy.round_begin, check: policy.round_check }
export const requestAllowed = policy.request_allowed
// Finish both reads before invoking any host callback. A callback can
// re-enter SQLite, throw, or mutate the next runner's lease.
export function runnerAllowed(db: Database.Database, task: string, now: number, alive: (id: string) => boolean,
  slot?: [string, number, string]) {
  const visits: string[] = [], flags: number[] = []
  const snapshot = (sql: string, args: unknown[] = []) => {
    const rows = db.prepare(sql).iterate(...args) as Iterable<{ task_id: string; visit_id: string; lease_until: number }>
    for (const row of rows) {
      visits.push(row.visit_id)
      flags.push(policy.lease_flags(row.task_id === task, row.lease_until, now))
    }
  }
  if (slot) {
    snapshot(recoverySql.claimRunners, slot)
    snapshot(recoverySql.claimRecoveries)
  } else {
    snapshot(recoverySql.recoveryLeases)
    snapshot(recoverySql.recoveryRunners)
  }
  let occupied = 0
  for (const [i, id] of visits.entries()) {
    // Recovery checks every row. Round claims skip missing visit IDs.
    occupied = policy.lease_fold(occupied, flags[i], (!slot || !!id) && !!alive(id))
  }
  return policy.runner_allowed(occupied, false)
}
export function handoffOpen(status: string, routedAt: number | null, generation: number, id: string) {
  return typeof generation === 'number' && typeof id === 'string' &&
    !!policy.handoff_open(status === 'active', status === 'done', routedAt != null, generation, id.length)
}
export function recoveryPosition(active: number, unrouted: number, emitted: number, activeEnd: boolean) {
  return ['blocked', 'settled', 'active', 'unrouted', 'emitted'][policy.recovery_position(active, unrouted, emitted, activeEnd)] ?? 'blocked'
}

const scratch = new Uint16Array(policy.memory.buffer, policy.buffer(), 8192)
function copy(value: string, start = 0) {
  const length = Math.min(value.length - start, scratch.length)
  for (let i = 0; i < length; i++) scratch[i] = value.charCodeAt(start + i)
  return length
}
export const text = (v: unknown, max = 4000): v is string =>
  typeof v === 'string' && v.length <= max && v.length <= scratch.length && !!policy.valid(0, copy(v))
export const key = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 160 && !!policy.valid(1, copy(v))
export const commit = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 40 && !!policy.valid(2, copy(v))
export const repo = (v: unknown): v is string =>
  typeof v === 'string' && (v.length <= scratch.length ? !!policy.valid(3, copy(v)) :
    /^github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(v))
export function timestamp(v: unknown) {
  const time = typeof v === 'string' && v.length <= 24 ? policy.timestamp(copy(v)) : -70000000000000
  if (time === -70000000000000) throw new ValidationError('觀察時間須為有效的絕對 UTC 時間。')
  if (time === -70000000000001) throw new ValidationError('觀察日期不存在。')
  return time
}

const prefix = String.fromCharCode(...scratch.subarray(0, policy.prefix()))
export function releaseEvidenceEmbed(assetUrl: string) {
  return `${prefix}${assetUrl})`
}

/** Only the writer appends evidence embeds. Overlap chunks for split markers. */
export function releaseReportProse(body: string) {
  if (typeof body !== 'string') throw new TypeError('Expected a report string')
  for (let offset = 0; offset < body.length; offset += scratch.length - prefix.length + 1) {
    const index = policy.marker(copy(body, offset))
    if (index >= 0) return body.slice(0, offset + index)
  }
  return body
}

/** Stored release subjects created before provider declarations used this tracker. */
export const legacyReleaseTrackerId = 'linear'

export function releaseTrackerId(issue: Exclude<ReleaseSubject['sourceIssue'], { none: string }>): string {
  return issue.provider ?? legacyReleaseTrackerId
}

export function releaseIssueLinks(db: Database.Database, taskId: string, sources: readonly string[] = [legacyReleaseTrackerId]): Array<{ source: string; externalId: string }> {
  return db.prepare(`SELECT source, external_id AS externalId FROM external_links WHERE task_id=? AND outcome='task'
    AND source IN (SELECT value FROM json_each(?))`)
    .all(taskId, JSON.stringify(sources)) as Array<{ source: string; externalId: string }>
}

export function releaseTrackerKey(id: string, projectEnv: Record<string, string>, hostEnv = process.env): string {
  const symbol = id.length <= scratch.length && policy.tracker(copy(id))
    ? String.fromCharCode(...scratch.subarray(0, id.length))
    : id.replaceAll('-', '_').toUpperCase()
  const name = `${symbol}_API_KEY`
  return projectEnv[name] ?? hostEnv[name] ?? ''
}
