import { getDb, ValidationError, releaseTrackerProviderIds, ReleaseTrackerUnavailable } from './host'
import type Database from 'better-sqlite3'
import { executeReleaseEffect } from './release-effects'
import { ReleaseLifecycleStore } from './release-lifecycle-store'
import type { ReleaseEffectKind } from '@atelier-shared/release-lifecycle'
import { releaseReportProse } from './release-report-body'
import { legacyReleaseTrackerId } from './release-tracker-source'

type RecoverableEffect = {
  id: string
  task_id: string
  generation: number
  kind: ReleaseEffectKind
  logical_key: string
  payload: string
  scope: string
  state: string
}
const recovering = new Set<string>()
const scanAfterByDb = new WeakMap<Database.Database, string>()

function storedInput(effect: RecoverableEffect): Record<string, unknown> {
  const payload = JSON.parse(effect.payload) as Record<string, unknown>
  if (effect.kind === 'image_upload') return { evidenceId: payload.evidenceId }
  if (effect.kind === 'complete_issue') return {}
  if (typeof payload.body !== 'string') throw new ValidationError('已保存的回報內容損毀，不能自動查證。')
  // The writer owns these embeds; reconstruction must reproduce the frozen hash.
  const body = releaseReportProse(payload.body)
  return { body, evidenceIds: payload.evidenceIds }
}

/** Existing pickup cadence calls this; idle waits and remote reconciliation launch no model. */
export async function reconcileStoredReleaseEffects(
  currentForTask: (taskId: string) => void,
  onSettled: (taskId: string) => void,
): Promise<{ checked: number; confirmed: number }> {
  const store = new ReleaseLifecycleStore(getDb().$client)
  const control = store.control()
  if (
    control.mode !== 'active' ||
    control.circuitReason ||
    control.cooldownUntil > Date.now() ||
    recovering.size >= 2
  ) {
    return { checked: 0, confirmed: 0 }
  }
  let scanAfter = scanAfterByDb.get(store.db) ?? ''
  // Fetch only bounded metadata. Payloads are loaded only after admission below.
  const query = store.db.prepare(
    `SELECT e.id,l.task_id,l.generation,e.kind,e.logical_key,e.state,
      COALESCE(json_extract(l.subject,'$.sourceIssue.id'),'local:'||l.task_id) AS scope
    FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id JOIN tasks t ON t.id=l.task_id
    WHERE (e.state IN ('uncertain','sending') OR (e.state='pending' AND json_valid(e.readback)
      AND json_extract(e.readback,'$.safeRetry.kind')='no_mutation_dispatched'
      AND (json_extract(e.readback,'$.safeRetry.modeGeneration')=? OR json_type(e.readback,'$.safeRetry.repairReceipt')='text')
      AND json_extract(e.readback,'$.safeRetry.payloadHash')=e.payload_hash
      AND json_extract(e.readback,'$.safeRetry.subjectDigest')=l.subject_digest)) AND e.next_at<=? AND e.id>? AND l.state='active'
      AND t.status='in_progress' AND t.workflow_id=l.workflow_id
      AND (json_type(l.subject,'$.sourceIssue.id') IS NOT 'text'
        OR COALESCE(json_extract(l.subject,'$.sourceIssue.provider'),?) IN (SELECT value FROM json_each(?)))
    ORDER BY e.id LIMIT 100`,
  )

  const trackers = JSON.stringify(releaseTrackerProviderIds())
  const dueAfter = (id: string) => query.all(control.generation, Date.now(), id, legacyReleaseTrackerId, trackers) as Array<Omit<RecoverableEffect, 'payload'>>
  let candidates = dueAfter(scanAfter)
  if (!candidates.length && scanAfter) {
    scanAfter = ''
    candidates = dueAfter(scanAfter)
  }
  const selected: RecoverableEffect[] = [],
    scopes = new Set<string>()
  for (const candidate of candidates) {
    if (selected.length + recovering.size >= 2) break
    scanAfter = candidate.id
    if (recovering.has(candidate.id) || scopes.has(candidate.scope)) continue
    try {
      currentForTask(candidate.task_id)
    } catch {
      continue
    }
    const row = store.db.prepare('SELECT payload FROM release_effects WHERE id=?').get(candidate.id) as
      { payload: string } | undefined
    if (!row || Buffer.byteLength(row.payload) > 65536) {
      store.audit('effect-recovery-invalid', null, {
        taskId: candidate.task_id,
        effectId: candidate.id,
        outcome: 'missing-or-oversized-payload',
      })
      store.db
        .prepare(
          "UPDATE release_effects SET next_at=MAX(next_at,?) WHERE id=? AND state IN ('uncertain','sending','pending')",
        )
        .run(Date.now() + 60000, candidate.id)
      continue
    }
    selected.push({ ...candidate, payload: row.payload })
    scopes.add(candidate.scope)
  }
  scanAfterByDb.set(store.db, scanAfter)
  // Reserve before the first await so overlapping pickup sweeps cannot double-admit.
  for (const effect of selected) recovering.add(effect.id)
  let confirmed = 0
  await Promise.all(
    selected.map(async (effect) => {
      try {
        const current = () => {
          currentForTask(effect.task_id)
          const row = store.db
            .prepare('SELECT state,readback,payload_hash FROM release_effects WHERE id=?')
            .get(effect.id) as { state: string; readback: string | null; payload_hash: string } | undefined
          const marker = row?.readback ? JSON.parse(row.readback)?.safeRetry : null
          const safePending =
            effect.state === 'pending' &&
            row?.state === 'pending' &&
            marker?.kind === 'no_mutation_dispatched' &&
            (marker.modeGeneration === control.generation || typeof marker.repairReceipt === 'string') &&
            marker.payloadHash === row.payload_hash
          // Only the host's no-dispatch receipt (same mode, or bound to a circuit repair) grants an unchanged intent a safe retry.
          if (
            store.control().generation !== control.generation ||
            !row ||
            (!['sending', 'uncertain', 'confirmed'].includes(row.state) && !safePending)
          )
            throw new ValidationError('此操作已不是待查證的既有回報。')
          store.scope(effect.task_id, effect.generation)
        }
        current()
        const result = await executeReleaseEffect({
          taskId: effect.task_id,
          generation: effect.generation,
          kind: effect.kind,
          logicalKey: effect.logical_key,
          payload: storedInput(effect),
          current,
        })
        if (result.state === 'confirmed') {
          confirmed++
          try {
            onSettled(effect.task_id)
          } catch {
            store.audit('effect-route-pending', null, { taskId: effect.task_id, effectId: effect.id })
          }
        }
      } catch (error) {
        if (error instanceof ReleaseTrackerUnavailable) return
        // Preserve a visible, paced hold even if malformed input failed before entering the writer.
        store.db
          .prepare(
            "UPDATE release_effects SET next_at=MAX(next_at,?) WHERE id=? AND state IN ('uncertain','sending','pending')",
          )
          .run(Date.now() + 60000, effect.id)
        store.audit('effect-recovery-held', null, {
          taskId: effect.task_id,
          effectId: effect.id,
          outcome: 'unconfirmed',
        })
      } finally {
        recovering.delete(effect.id)
      }
    }),
  )
  return { checked: selected.length, confirmed }
}
