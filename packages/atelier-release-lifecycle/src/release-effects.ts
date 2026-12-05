import { createHash, randomUUID } from 'node:crypto'
import { getDb, releaseTrackerProvider, loadProjectEnvironment, ReleaseRemoteError, ReleaseTrackerUnavailable, ValidationError } from './host'
import { readFileSync } from 'node:fs'
import type { ReleaseTrackerClient, ReleaseTrackerScope } from '@atelier/extension-sdk'
import { recheckReleaseEvidence } from './release-evidence'
import { ReleaseInvariantError, ReleaseLifecycleStore, ReleaseWait, latchReleaseFailure } from './release-lifecycle-store'
import { releaseEvidenceEmbed } from './release-report-body'
import { releaseIssueLinks, releaseTrackerId, releaseTrackerKey } from './release-tracker-source'
import type { ReleaseEffectKind, ReleaseSubject } from '@atelier-shared/release-lifecycle'

interface EffectInput {
  taskId: string
  generation: number
  kind: ReleaseEffectKind
  logicalKey: string
  payload: Record<string, unknown>
  current: () => void
}
function reject(): never {
  throw new ValidationError('回報內容、圖片或議題範圍無效。')
}
function invariant(reason: string): never {
  throw new ReleaseInvariantError(reason)
}
/** Same-task retained evidence registered for this lifecycle; the recheck itself latches known-asset breaks. */
function evidenceFor(store: ReleaseLifecycleStore, id: string, taskId: string, lifecycleId: string) {
  const evidence = recheckReleaseEvidence(id, taskId)
  if (!store.db.prepare('SELECT id FROM release_evidence WHERE id=? AND lifecycle_id=?').get(evidence.id, lifecycleId))
    invariant('evidence_outside_lifecycle')
  return evidence
}
function safeBody(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 40000 ||
    /(?:!\[|<img\b|file:\/\/|\/Users\/|\/home\/|[A-Z]:\\|Bearer\s|(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]|gh[pousr]_[A-Za-z0-9]{15}|sk-[A-Za-z0-9]{15})/i.test(
      value,
    )
  )
    return reject()
  return value
}
function checkpoint(value: string | null): Record<string, unknown> {
  if (!value) return {}
  try {
    const result = JSON.parse(value)
    if (result && typeof result === 'object' && !Array.isArray(result)) return result
  } catch {
    /* Corrupt state cannot authorize writes. */
  }
  return reject()
}

function sourceTracker(source: ReleaseSubject['sourceIssue']) {
  if ('none' in source) return null
  const id = releaseTrackerId(source)
  const provider = releaseTrackerProvider(id)
  if (!provider) throw new ReleaseTrackerUnavailable(id)
  const scope: ReleaseTrackerScope = { issueId: source.id, teamId: source.teamId, workspaceId: source.workspaceId }
  return { id, provider, scope }
}

async function readTrackerIssue(client: ReleaseTrackerClient, scope: ReleaseTrackerScope) {
  const issue = await client.issue(scope.issueId, scope)
  if (!issue || issue.issueId !== scope.issueId || issue.teamId !== scope.teamId || issue.workspaceId !== scope.workspaceId)
    throw new ReleaseRemoteError('blocked', undefined, 'scope', 'original_issue_scope_mismatch')
  return issue
}
/** One durable lease per issue; all callbacks renew ownership before issuing/accepting requests. */
function acquireLease(store: ReleaseLifecycleStore, scope: string, effectId: string) {
  const owner = randomUUID(),
    now = Date.now()
  store.db
    .transaction(() => {
      store.db.prepare('DELETE FROM release_effect_locks WHERE expires_at<=?').run(now)
      if (
        store.db.prepare('SELECT owner FROM release_effect_locks WHERE scope=?').get(scope) ||
        (store.db.prepare('SELECT COUNT(*) AS n FROM release_effect_locks').get() as { n: number }).n >= 2
      )
        throw new ReleaseWait('等待外部回報查證名額。', now + 60000)
      store.db.prepare('INSERT INTO release_effect_locks VALUES(?,?,?,?)').run(scope, owner, effectId, now + 120000)
    })
    .immediate()
  return {
    current() {
      const result = store.db
        .prepare('UPDATE release_effect_locks SET expires_at=? WHERE scope=? AND owner=? AND expires_at>?')
        .run(Date.now() + 120000, scope, owner, Date.now())
      if (result.changes !== 1) throw new ReleaseWait('外部回報已由其他執行接手。', Date.now() + 60000)
    },
    close() {
      store.db.prepare('DELETE FROM release_effect_locks WHERE scope=? AND owner=?').run(scope, owner)
    },
  }
}

/** Only the authenticated stage adapter may call this host-owned writer. */
export async function executeReleaseEffect(input: EffectInput) {
  const store = new ReleaseLifecycleStore(getDb().$client)
  try {
    return await writeReleaseEffect(store, input)
  } catch (error) {
    // Recorded after the effect row settles, so the latch cannot turn this outcome into a late one.
    latchReleaseFailure(store, error)
    throw error
  }
}
async function writeReleaseEffect(store: ReleaseLifecycleStore, input: EffectInput) {
  input.current()
  const lifecycle = store.scope(input.taskId, input.generation)
  const subject = JSON.parse(lifecycle.subject) as ReleaseSubject
  const source = subject.sourceIssue
  // An unavailable adapter must not reopen, claim, or change the existing operation.
  const tracker = sourceTracker(source)
  const key = tracker?.scope.issueId ?? `local:${input.taskId}`
  let payload: Record<string, unknown>
  if (input.kind === 'image_upload') {
    if (
      typeof input.payload.evidenceId !== 'string' ||
      input.payload.evidenceId.length > 160 ||
      Object.keys(input.payload).some((k) => k !== 'evidenceId')
    )
      reject()
    const evidence = evidenceFor(store, input.payload.evidenceId as string, input.taskId, lifecycle.id)
    payload = { evidenceId: evidence.id, sha256: evidence.sha256 }
  } else if (input.kind === 'complete_issue') {
    if (Object.keys(input.payload).length) reject()
    payload = {}
  } else {
    if (Object.keys(input.payload).some((k) => !['body', 'evidenceIds'].includes(k))) reject()
    let body = safeBody(input.payload.body)
    const ids = input.payload.evidenceIds ?? []
    if (
      !Array.isArray(ids) ||
      ids.length > 8 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || id.length > 160)
    )
      reject()
    if (input.kind === 'merged_notice' && !ids.length) reject()
    for (const id of ids) {
      const evidence = evidenceFor(store, id, input.taskId, lifecycle.id)
      if (!tracker) continue
      const uploads = store.db
        .prepare(
          "SELECT readback,payload FROM release_effects WHERE lifecycle_id=? AND kind='image_upload' AND state='confirmed'",
        )
        .all(lifecycle.id) as Array<{ readback: string; payload: string }>
      const matches = uploads.filter((e) => JSON.parse(e.payload).evidenceId === id)
      // No confirmed upload yet is ordering; two confirmed uploads of one screenshot is a duplicate accepted effect.
      if (!matches.length) reject()
      if (matches.length > 1) invariant('duplicate_confirmed_upload')
      const remote = checkpoint(matches[0].readback)
      if (typeof remote.assetUrl !== 'string' || remote.sha256 !== evidence.sha256) invariant('uploaded_asset_mismatch')
      body += releaseEvidenceEmbed(tracker.provider.assetUrl(remote.assetUrl).href)
    }
    if (body.length > 40000) reject()
    payload = { body, evidenceIds: ids }
  }
  const effect = store.ensureEffect(input.taskId, input.generation, input.kind, input.logicalKey, payload)
  if (effect.state === 'blocked') throw new ReleaseWait('外部回報須先排除阻礙。', Date.now() + 60000)
  const lease = acquireLease(store, key, effect.id)
  let claim: ReturnType<ReleaseLifecycleStore['claimReconciliation']> | null = null
  let remote: Record<string, unknown> = checkpoint(effect.readback)
  let mutationDispatched = false
  let reconciling = false
  const current = () => {
    input.current()
    lease.current()
    const links = releaseIssueLinks(store.db, input.taskId, tracker ? [tracker.id] : undefined)
    if (tracker ? links.length !== 1 || links[0].externalId !== tracker.scope.issueId || links[0].source !== tracker.id : links.length !== 0)
      invariant('original_issue_link_changed')
    store.scope(input.taskId, input.generation)
    if (claim && store.control().generation !== claim.modeGeneration)
      throw new ReleaseWait('發布控制已變更。', Date.now() + 60000)
  }
  try {
    current()
    if (effect.state === 'confirmed') store.reopenConfirmation(input.taskId, input.generation, effect.id)
    const reconcile = ['confirmed', 'uncertain', 'sending'].includes(effect.state)
    reconciling = reconcile
    claim = reconcile
      ? store.claimReconciliation(input.taskId, input.generation, effect.id)
      : store.claimEffect(input.taskId, input.generation, effect.id)
    if (!claim) return store.effect(input.taskId, input.generation, effect.id)
    const save = (value: Record<string, unknown>) => {
      current()
      remote = { ...remote, ...value }
      store.checkpointEffect(
        input.taskId,
        input.generation,
        effect.id,
        claim!.effect.fence,
        claim!.modeGeneration,
        remote,
      )
    }
    if (!reconcile) save({ safeRetry: null })
    let remoteId = 'not_applicable'
    if (tracker) {
      const { id, provider, scope } = tracker
      const task = store.db.prepare('SELECT project_id FROM tasks WHERE id=?').get(input.taskId) as {
        project_id: string | null
      }
      const env = loadProjectEnvironment(task.project_id, { source: 'release_effect', taskId: input.taskId })
      const client = provider.createClient({
        key: releaseTrackerKey(id, env),
        current,
        reserve: (mutation) => {
          store.reserveRemote(input.taskId, input.generation, key, mutation)
          if (mutation) mutationDispatched = true
        },
        succeeded: () => store.recordRequestSuccess(key),
      })
      await readTrackerIssue(client, scope)
      if (input.kind === 'image_upload') {
        const evidence = evidenceFor(store, payload.evidenceId as string, input.taskId, lifecycle.id)
        if (typeof remote.assetUrl === 'string') {
          reconciling = true
          if (!await client.readAsset(remote.assetUrl, evidence.sha256)) throw new ReleaseRemoteError('uncertain')
        } else {
          if (reconcile) throw new ReleaseRemoteError('uncertain')
          const bytes = readFileSync(evidence.path)
          if (createHash('sha256').update(bytes).digest('hex') !== evidence.sha256)
            invariant('evidence_bytes_changed')
          const uploaded = await client.upload(bytes, evidence.mimeType, (assetUrl) => save({ assetUrl, sha256: evidence.sha256 }))
          if (typeof remote.assetUrl !== 'string' || uploaded !== remote.assetUrl) {
            reconciling = true
            throw new ReleaseRemoteError('blocked', undefined, 'invariant', 'upload_checkpoint_mismatch')
          }
        }
        remoteId = remote.assetUrl as string
      } else if (input.kind === 'complete_issue') {
        if (reconcile) {
          if ((await readTrackerIssue(client, scope)).stateType !== 'completed')
            throw new ReleaseRemoteError('uncertain')
        } else await client.complete(scope)
        remoteId = scope.issueId
      } else {
        if (typeof remote.commentId !== 'string') {
          if (reconcile) throw new ReleaseRemoteError('uncertain')
          save({ commentId: randomUUID() })
        }
        remoteId = remote.commentId as string
        if (reconcile) {
          if (!(await client.comment(remoteId, scope, payload.body as string)))
            throw new ReleaseRemoteError('uncertain')
        } else await client.createComment(remoteId, scope, payload.body as string)
      }
    } else remote = { ...remote, notApplicable: 'none' in source ? source.none : reject() }
    current()
    store.settleEffect(input.taskId, input.generation, effect.id, claim.effect.fence, claim.modeGeneration, {
      state: 'confirmed',
      remoteId,
      readback: { ...remote, payloadHash: effect.payload_hash, subjectDigest: lifecycle.subject_digest },
    })
    return store.effect(input.taskId, input.generation, effect.id)
  } catch (error) {
    try {
      settleFailure(error)
    } catch (settleError) {
      // A failed settle must not hide the original circuit-worthy failure.
      latchReleaseFailure(store, error)
      throw settleError
    }
    throw error
  } finally {
    lease.close()
  }
  function settleFailure(error: unknown) {
    if (claim) {
      const retryAt = error instanceof ReleaseRemoteError ? error.retryAt : undefined
      if (
        !reconciling &&
        !mutationDispatched &&
        !(error instanceof ReleaseRemoteError && error.disposition === 'blocked')
      ) {
        store.deferUnsentEffect(
          input.taskId,
          input.generation,
          effect.id,
          claim.effect.fence,
          claim.modeGeneration,
          retryAt ?? Date.now() + 60000,
          remote,
        )
      } else {
        // Once a write might have left the process, reconciliation is the only automatic next step.
        // A blocked effect records whether anything could have left, so a later repair knows to retry or read back.
        const blocked = error instanceof ReleaseRemoteError && error.disposition === 'blocked'
        store.settleEffect(input.taskId, input.generation, effect.id, claim.effect.fence, claim.modeGeneration, {
          state: blocked ? 'blocked' : 'uncertain',
          readback: blocked
            ? { ...remote, blockedDispatch: reconciling || mutationDispatched ? 'possible' : 'none' }
            : remote,
          nextAt: retryAt ?? Date.now() + 60000,
        })
      }
    }
  }
}
