import { beginDeploymentRound, ReleaseWait, getDb, readDeploymentClaim, companionPullRequests, companionReview, verifyRepositoryDeployment, verifyPublicationTargets, verifyRepositoryTargets, deployedDaemonBundle, deploymentControl, reserveDeploymentRemote, reserveDeploymentProbe, releaseTrackerProvider, releaseTrackerProviderIds, resolveSourceRepo, loadProjectEnvironment, ReleaseRemoteError, ReleaseTrackerUnavailable, ValidationError } from './host'
import { releaseStore, assertReleasePolicy, releaseDigest, releaseSubject } from './release-runtime'
import type { PublicationPart, RepositoryDeploymentProof, RepositoryProbeOptions, RepositoryTargetEvidence } from '@atelier-main/repository-deployment-proof'
import type { ManualTargetCheck, ReleaseTrackerClient } from '@atelier/extension-sdk'
import { legacyReleaseTrackerId, releaseIssueLinks, releaseTrackerId, releaseTrackerKey } from './release-tracker-source'
import { latchReleaseFailure } from './release-lifecycle-store'
import type { ReleaseSubject, ReleaseVersionPart } from '@atelier-shared/release-lifecycle'
import { recheckReleaseEvidence } from './release-evidence'

function projectId(taskId: string): string | null {
  return (
    getDb().$client.prepare('SELECT project_id FROM tasks WHERE id=?').get(taskId) as { project_id: string | null }
  ).project_id
}
function projectRepo(taskId: string): string | undefined {
  const row = getDb()
    .$client.prepare('SELECT p.directory FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=?')
    .get(taskId) as { directory: string | null } | undefined
  return row?.directory ?? undefined
}
export interface ReleaseTargets {
  state: 'success' | 'pending' | 'needs_human'
  evidence: RepositoryTargetEvidence[]
  manual: ManualTargetCheck[]
  parts: PublicationPart[]
}
type NativeReader = typeof deployedDaemonBundle
/** One PR uses the single-repository verifier (plus the daemon check); only companion PRs use the cross-repository one. */
export async function verifyReleaseTargets(
  proofs: RepositoryDeploymentProof[],
  review: Record<string, unknown>,
  options: RepositoryProbeOptions,
  native: NativeReader = deployedDaemonBundle,
): Promise<ReleaseTargets> {
  if (proofs.length > 1) {
    const result = await verifyPublicationTargets(proofs, review, options)
    return { state: result.state, evidence: result.evidence, manual: result.manual, parts: result.parts }
  }
  if (proofs.length !== 1) throw new ValidationError('缺少發布版本證據。')
  const [proof] = proofs
  const part: PublicationPart = {
    canonicalRepo: proof.canonicalRepo,
    commit: proof.commit,
    reviewedCommit: proof.reviewedCommit,
    pullRequestUrl: proof.pullRequestUrl ?? '',
    targets: proof.targets.map((target) => `${target.provider}:${target.label}`),
  }
  const evidence: RepositoryTargetEvidence[] = []
  if (proof.kind === 'daemon') {
    const live = await native(proof.repo, proof, review)
    if (!live) return { state: 'pending', evidence, manual: [], parts: [part] }
    for (const deployment of live.deployments)
      evidence.push({
        provider: deployment.provider,
        label: deployment.label,
        status: 'success',
        identity: { context: 'atelier-daemon', environment: 'production', creator: 'atelier', project: proof.canonicalRepo },
        deploymentId: deployment.commit,
        deploymentStatusId: deployment.commit,
        statusId: deployment.commit,
        commit: proof.commit,
        repository: proof.canonicalRepo,
        reviewedCommit: proof.reviewedCommit,
        liveCommit: deployment.commit,
        ...(proof.pullRequestUrl ? { pullRequestUrl: proof.pullRequestUrl } : {}),
      })
  }
  const external = await verifyRepositoryTargets(proof, review, options)
  evidence.push(...external.evidence)
  return { state: external.state, evidence, manual: external.manual, parts: [part] }
}
export async function proveRelease(
  taskId: string,
  mergeVisitId: string,
  current: () => void,
  targets: boolean,
  probe: Pick<RepositoryProbeOptions, 'run'> & { native?: NativeReader; context?: unknown } = {},
) {
  assertReleasePolicy(taskId)
  current()
  const claim = readDeploymentClaim(mergeVisitId)
  if (!claim?.humanMergeApproved) throw new ValidationError('缺少唯一的人工合併因果證據。')
  const sourceRepo = resolveSourceRepo()
  if (!sourceRepo) throw new ValidationError('無法讀取發布來源。')
  const control = deploymentControl(),
    frozen = releaseDigest(claim)
  const guard = () => {
    current()
    assertReleasePolicy(taskId)
    if (
      deploymentControl().generation !== control.generation ||
      deploymentControl().mode === 'off' ||
      releaseDigest(readDeploymentClaim(mergeVisitId)) !== frozen
    )
      throw new ValidationError('發布證據或控制版本已變更。')
  }
  const reviews = [
    claim.review,
    ...companionPullRequests(claim.review).map((part) => companionReview(claim.review, part)),
  ]
  const options: RepositoryProbeOptions = {
    sourceRepo,
    projectRepo: projectRepo(taskId),
    env: loadProjectEnvironment(projectId(taskId), { source: 'release_provider_proof', taskId }),
    ...(probe.run ? { run: probe.run } : {}),
    allowHumanMergeLookup: true,
    openPullRequestPending: true,
    signal: AbortSignal.timeout(Math.min(2_147_483_647, 60_000 * reviews.length)),
    reserveRemote: (kind, scope) => {
      guard()
      reserveDeploymentRemote(kind, mergeVisitId, scope, control.generation, false, reviews.length)
    },
  }
  const proofs: RepositoryDeploymentProof[] = []
  let deployed: ReleaseTargets | null = null
  // Admission and spacing apply to the visit. Each repository still reserves its own remote reads.
  guard()
  const release = reserveDeploymentProbe(mergeVisitId, 'release-proof', control.generation)
  try {
    if (reviews.length > 1) {
      const store = releaseStore()
      options.round = beginDeploymentRound?.(mergeVisitId, targets ? 'uat' : 'merge', reviews.length,
        [taskId, frozen, control.generation, store.control().generation, store.lifecycle(taskId)?.generation,
          sourceRepo, options.projectRepo, options.env, probe.context])
    }
    for (const [index, review] of reviews.entries()) {
      guard()
      proofs.push(await verifyRepositoryDeployment(review, index === 0 ? options : { ...options, projectRepo: undefined }))
    }
    guard()
    if (targets) deployed = await verifyReleaseTargets(proofs, claim.review, options, probe.native)
    guard()
    options.round?.assertValid()
  } catch (error) {
    const next = options.round?.suspend(error)
    if (next) throw new ReleaseWait('等待部署查詢額度恢復後繼續驗證。', next)
    throw error
  } finally {
    release()
  }
  if (deployed && (deployed.state !== 'success' || deployed.manual.length > 0)) {
    const pending = deployed.evidence.find(item => item.status !== 'success')
    throw new ValidationError(`${pending?.pullRequestUrl ?? pending?.repository ?? ''} 必要部署尚未全部驗證成功。`.trim())
  }
  const versionParts = proofs.map((proof) => {
    const live = [
      ...new Set(
        deployed?.evidence
          .filter((evidence) => evidence.repository === proof.canonicalRepo && evidence.liveCommit)
          .map((evidence) => evidence.liveCommit!) ?? [],
      ),
    ]
    if (live.length > 1) throw new ValidationError(`${proof.pullRequestUrl ?? proof.canonicalRepo} 的上線版本尚未一致。`)
    return { canonicalRepo: proof.canonicalRepo, commit: live[0] ?? proof.commit }
  })
  return { claim, proofs, deployed, versionParts }
}
export async function enrollRelease(taskId: string, visitId: string, current: () => void) {
  const store = releaseStore(),
    proof = await proveRelease(taskId, visitId, current, false),
    db = getDb().$client
  const review = db
    .prepare('SELECT visit_id FROM task_stage_records WHERE id=? AND task_id=?')
    .get(proof.claim.recordIds[0], taskId) as { visit_id: string } | undefined
  const human = db
    .prepare(
      "SELECT source_visit_id FROM workflow_tokens WHERE consumed_by_visit_id=? AND status='consumed' AND task_id=?",
    )
    .all(visitId, taskId) as Array<{ source_visit_id: string }>
  const task = db.prepare('SELECT workflow_id FROM tasks WHERE id=?').get(taskId) as { workflow_id: string }
  if (!review || human.length !== 1) throw new ValidationError('合併來源不唯一。')
  const prior = store.lifecycle(taskId)
  let sourceIssue: ReleaseSubject['sourceIssue'] = { none: '此任務沒有原始議題。' }
  if (prior) sourceIssue = (JSON.parse(prior.subject) as ReleaseSubject).sourceIssue
  const sources = prior
    ? ('none' in sourceIssue ? undefined : [releaseTrackerId(sourceIssue)])
    : [...new Set([legacyReleaseTrackerId, ...releaseTrackerProviderIds()])]
  const links = releaseIssueLinks(db, taskId, sources)
  if (links.length > 1) throw new ValidationError('原始議題不唯一，不能選擇寫入對象。')
  if (!prior && links.length) {
    const link = links[0]
    const provider = releaseTrackerProvider(link.source)
    if (!provider) throw new ReleaseTrackerUnavailable(link.source)
    if (provider.acceptsIssueId?.(link.externalId) === false)
      throw new ValidationError('原始議題識別格式無效，不能選擇寫入對象。')
    const client = provider.createClient({
      key: releaseTrackerKey(link.source, loadProjectEnvironment(projectId(taskId), { source: 'release_provider_proof', taskId })),
      current,
      reserve: () => store.reserveBootstrap(taskId, link.externalId),
      succeeded: () => store.recordRequestSuccess(link.externalId),
    })
    let scope: Awaited<ReturnType<ReleaseTrackerClient['issue']>>
    try {
      scope = await client.issue(link.externalId)
      if (!scope || scope.issueId !== link.externalId) throw new ReleaseRemoteError('blocked', undefined, 'scope', 'original_issue_scope_mismatch')
    } catch (error) {
      // Auth/scope failures latch the lifecycle circuit; service failures count toward it.
      latchReleaseFailure(store, error)
      throw error
    }
    sourceIssue = { id: scope.issueId, teamId: scope.teamId, workspaceId: scope.workspaceId,
      ...(link.source === legacyReleaseTrackerId ? {} : { provider: link.source }) }
  }
  current()
  const subject: ReleaseSubject = {
    taskId,
    workflowId: task.workflow_id,
    reviewVisitId: review.visit_id,
    humanVisitId: human[0].source_visit_id,
    subjectDigest: releaseDigest({
      review: proof.claim.review,
      recordIds: proof.claim.recordIds,
      tokenIds: proof.claim.tokenIds,
    }),
    sourceIssue,
    versionParts: proof.proofs.map((part) => ({ canonicalRepo: part.canonicalRepo, commit: part.commit })),
  }
  const lifecycle = store.enroll(subject)
  store.setProof(taskId, lifecycle.generation, 'merge', {
    subjectDigest: subject.subjectDigest,
    mergeVisitId: visitId,
    proofs: proof.proofs,
  })
  return lifecycle
}
// Only the verified publication can name a PR. Preserve strict ordering and reject extra entries.
function assertReleaseVersions(
  proofs: RepositoryDeploymentProof[],
  verified: ReleaseVersionPart[],
  expected: ReleaseVersionPart[],
  message: string,
): void {
  if (!Array.isArray(expected)) throw new ValidationError(message)
  const index = verified.findIndex((part, i) => JSON.stringify(part) !== JSON.stringify(expected[i]))
  if (index >= 0) {
    const proof = proofs[index]
    throw new ValidationError(`${proof.pullRequestUrl || proof.canonicalRepo} 的${message}`)
  }
  if (verified.length !== expected.length) throw new ValidationError(message)
}
export async function freshReleaseVersion(
  taskId: string,
  current: () => void,
  round?: { actualVersionParts: ReleaseVersionPart[] },
  context?: string,
) {
  const store = releaseStore(),
    lifecycle = store.lifecycle(taskId)
  if (!lifecycle) throw new ValidationError('發布紀錄尚未建立。')
  const row = getDb()
    .$client.prepare(
      "SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='merge' ORDER BY created_at DESC LIMIT 1",
    )
    .get(lifecycle.id) as { payload: string } | undefined
  if (!row) throw new ValidationError('缺少合併證據。')
  const merge = JSON.parse(row.payload),
    proof = await proveRelease(taskId, merge.mergeVisitId, current, true, { context: [context, round] })
  const subject = releaseSubject(taskId)
  const merged = proof.proofs.map(({ canonicalRepo, commit }) => ({ canonicalRepo, commit }))
  assertReleaseVersions(proof.proofs, merged, subject.versionParts, '發布版本已被替換。')
  if (round)
    assertReleaseVersions(proof.proofs, proof.versionParts, round.actualVersionParts, '上線版本與受驗版本不符，需重新查驗。')
  current()
  const payload = {
    subjectDigest: subject.subjectDigest,
    versionParts: proof.versionParts,
    proof: proof.deployed,
    verifiedAt: Date.now(),
  }
  store.setProof(taskId, lifecycle.generation, 'deployment', payload)
  return {
    versionReceiptId: store.setProof(taskId, lifecycle.generation, 'version', payload),
    actualVersionParts: proof.versionParts,
  }
}
export function adoptReleaseEvidence(taskId: string, ids: string[]): void {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 8 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || id.length > 160)
  )
    throw new ValidationError('每次需提供一至八張有效截圖，不可省略必要證據。')
  const store = releaseStore(),
    lifecycle = store.lifecycle(taskId),
    subject = releaseSubject(taskId)
  if (!lifecycle) throw new ValidationError('缺少發布紀錄。')
  const row = getDb()
    .$client.prepare(
      "SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='merge' ORDER BY created_at DESC LIMIT 1",
    )
    .get(lifecycle.id) as { payload: string }
  const merge = JSON.parse(row.payload),
    proofParts = merge.proofs as Array<{ canonicalRepo: string; pullRequestUrl: string; reviewedCommit: string }>
  for (const id of ids) {
    const evidence = recheckReleaseEvidence(id, taskId)
    if (
      !proofParts.some(
        (part) =>
          part.canonicalRepo === evidence.canonicalRepo &&
          part.pullRequestUrl === evidence.pullRequestUrl &&
          part.reviewedCommit === evidence.headSha,
      )
    )
      throw new ValidationError('截圖不屬於此發布的受審版本。')
    store.registerEvidence({
      id: evidence.id,
      taskId,
      generation: lifecycle.generation,
      visitId: evidence.visitId,
      subjectDigest: subject.subjectDigest,
      path: evidence.path,
      sha256: evidence.sha256,
      mime: evidence.mimeType,
      bytes: evidence.bytes,
      width: evidence.width,
      height: evidence.height,
      capturedAt: new Date(evidence.capturedAt).toISOString(),
      environment: evidence.environment,
      scenario: evidence.scenario,
      sourceUrl: evidence.sourceUrl,
      redaction: evidence.redaction,
      relevance: evidence.relevance,
      versionParts: subject.versionParts.filter((part) => part.canonicalRepo === evidence.canonicalRepo),
    })
  }
}
export function verifyRoundImages(
  taskId: string,
  ids: string[],
  actual: Array<{ canonicalRepo: string; commit: string }>,
  requiredPass = true,
): void {
  const lifecycle = releaseStore().lifecycle(taskId)
  if (!lifecycle) throw new ValidationError('缺少發布紀錄。')
  const row = getDb()
    .$client.prepare(
      "SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='deployment' ORDER BY created_at DESC LIMIT 1",
    )
    .get(lifecycle.id) as { payload: string } | undefined
  const parts = row
    ? (JSON.parse(row.payload)?.proof?.parts as Array<Pick<PublicationPart, 'canonicalRepo' | 'pullRequestUrl' | 'targets'>> | undefined)
    : undefined
  if (!Array.isArray(parts) || parts.length !== actual.length)
    throw new ValidationError('缺少每個儲存庫的實際部署對應。')
  for (const id of ids) {
    const evidence = recheckReleaseEvidence(id, taskId)
    const version = actual.find((part) => part.canonicalRepo === evidence.canonicalRepo)
    const part = parts.find((part) => part.canonicalRepo === evidence.canonicalRepo)
    if (!part || !Array.isArray(part.targets)) throw new ValidationError('截圖儲存庫沒有部署對應。')
    const hasDeployment = part.targets.length > 0
    if (
      !version ||
      (hasDeployment && (evidence.environment !== 'production' || evidence.testedSha !== version.commit)) ||
      (requiredPass && evidence.result !== 'pass') ||
      (!hasDeployment && evidence.environment === 'production' && evidence.testedSha !== version.commit)
    )
      throw new ValidationError(`${part.pullRequestUrl || part.canonicalRepo} 的截圖未對應實際上線版本與環境。`)
  }
}
