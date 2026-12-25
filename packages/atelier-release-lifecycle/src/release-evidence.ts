import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getDb, agentDir, deploymentTargetDigest, handoffOpen, isReleaseRole, readDeploymentClaim,
  releaseGraphMatches, releasePrSetDigest, releaseReplacement, ValidationError, ReleaseInvariantError, deploymentActor, decodeImageBytes, decodeImageFormat,
  readVerifiedEvidence, evidenceText as text, retainedEvidenceBytes as retainedBytes, failEvidence as fail, EVIDENCE_MAX_BYTES as MAX_BYTES } from './host'
import { getReleaseLifecycleStore, latchReleaseFailure } from './release-lifecycle-store'
import type { ReleaseEvidenceReceipt, ReleaseEvidenceView } from '@atelier-shared/release-evidence'

let activeDecodes = 0
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')

/** Consumed same-task tokens, never latest unrelated Review or a caller-supplied record. */
function subject(taskId: string, visitId: string, requestedUrl: string) {
  const db = getDb().$client
  const row = db.prepare(`WITH RECURSIVE ancestry(id) AS (
    SELECT id FROM task_node_visits WHERE id=? AND task_id=?
    UNION SELECT t.source_visit_id FROM workflow_tokens t JOIN ancestry a ON t.consumed_by_visit_id=a.id
      JOIN task_node_visits v ON v.id=t.source_visit_id AND v.task_id=t.task_id
      WHERE t.task_id=? AND t.status='consumed'
        AND NOT EXISTS (SELECT 1 FROM task_node_visits av JOIN workflow_nodes an ON an.id=av.node_id WHERE av.id=a.id AND an.name='Review')
  ), reviews AS MATERIALIZED (
    SELECT r.id,r.visit_id,r.created_at FROM task_stage_records r JOIN ancestry a ON a.id=r.visit_id
      JOIN workflow_nodes n ON n.id=r.node_id WHERE r.task_id=? AND r.status='done' AND n.name='Review'
  ) SELECT r.id,r.output,r.created_at FROM task_stage_records r WHERE r.id=(
      SELECT id FROM reviews ORDER BY created_at DESC,id DESC LIMIT 1
    ) AND (SELECT COUNT(DISTINCT visit_id) FROM reviews)=1`).get(visitId, taskId, taskId, taskId) as
      { id: string; output: string; created_at: number } | undefined
  if (!row) return fail()
  const output = JSON.parse(row.output)
  const parts = [output, ...(Array.isArray(output.companionPullRequests) ? output.companionPullRequests : [])]
  const matching = parts.filter(part => part && (part.pullRequestUrl ?? part.url) === requestedUrl)
  if (matching.length !== 1) return fail()
  const part = matching[0]
  const url = text(part.pullRequestUrl ?? part.url, 512), head = text(part.pushedCommitSha ?? part.reviewedCommitSha ?? part.commitSha, 40)
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(url) || !/^[a-f\d]{40}$/i.test(head)) return fail()
  return { id: row.id, url, head: head.toLowerCase(), createdAt: row.created_at }
}

export async function registerReleaseEvidence(input: { taskId: string; visitId: string; manifestPath: string }): Promise<ReleaseEvidenceReceipt> {
  text(input.taskId, 128); text(input.visitId, 128)
  const pin = deploymentActor(input.taskId, input.visitId), db = getDb().$client
  const node = db.prepare(`SELECT n.name,n.role FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?`).get(input.visitId) as { name: string; role: string }
  if (!['Frontend Preview UAT', 'Merge Evidence', '合併證據與修正回報', 'Agent UAT', 'Observation Run', '定時查驗', 'Release Verify'].includes(node.name)) return fail()
  const manifestBytes = retainedBytes(input.manifestPath, 32 * 1024)
  let manifest: Record<string, unknown>
  try { manifest = JSON.parse(manifestBytes.toString('utf8')) } catch { return fail() }
  if (!manifest || Array.isArray(manifest)) return fail()
  const review = subject(input.taskId, input.visitId, text(manifest.pullRequestUrl, 512))
  if (manifest.taskId !== input.taskId || manifest.pullRequestUrl !== review.url || manifest.headSha !== review.head) return fail()
  const environment = manifest.environment, result = manifest.result
  if (!['preview', 'production', 'local'].includes(String(environment)) || !['pass', 'fail', 'blocked'].includes(String(result))) return fail()
  const testedSha = environment === 'production' ? text(manifest.testedSha, 40) : review.head
  if (!/^[a-f\d]{40}$/.test(testedSha) || (environment !== 'production' && manifest.testedSha !== undefined && manifest.testedSha !== review.head)) return fail()
  const capturedAt = Date.parse(text(manifest.capturedAt, 40))
  if (!Number.isFinite(capturedAt) || capturedAt < review.createdAt || capturedAt > Date.now() + 60_000) return fail()
  const source = new URL(text(manifest.sourceUrl, 2048))
  if (!['https:', 'http:'].includes(source.protocol) || source.username || source.password || source.hash || source.search) return fail()
  if (source.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(source.hostname)) return fail()
  const scenario = text(manifest.scenario), redaction = text(manifest.redaction), relevance = text(manifest.relevance)
  const bytes = retainedBytes(manifest.path, MAX_BYTES)
  const image = decodeImageBytes(bytes)
  if (!image || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mime) || !image.width || !image.height || image.width * image.height > 40_000_000) return fail()
  const format = image.mime.split('/')[1]
  if (activeDecodes >= 2) throw new ValidationError('截圖驗證額度已滿，請稍後重試。')
  activeDecodes++
  try { if (await decodeImageFormat(bytes, { extension: `.${format}`, timeoutMs: 5000 }) !== format) return fail() }
  finally { activeDecodes-- }
  const stored = db.transaction((): ReleaseEvidenceReceipt | { existing: ReleaseEvidenceReceipt } => {
    deploymentActor(input.taskId, input.visitId, pin)
    if (subject(input.taskId, input.visitId, review.url).id !== review.id) return fail()
    const owner = db.prepare('SELECT record_id FROM work_sessions WHERE visit_id=?').get(input.visitId) as { record_id: string } | undefined
    const record = (owner
      ? db.prepare("SELECT id FROM task_stage_records WHERE id=? AND visit_id=? AND status='running'").get(owner.record_id, input.visitId)
      : db.prepare("SELECT id FROM task_stage_records WHERE visit_id=? AND status='running' ORDER BY created_at DESC,id DESC LIMIT 1").get(input.visitId)) as { id: string } | undefined
    if (!record) return fail()
    const hash = digest(bytes), manifestHash = digest(manifestBytes)
    if (db.prepare("SELECT 1 FROM release_evidence_assets WHERE task_id<>? AND json_extract(payload,'$.sha256')=? LIMIT 1").get(input.taskId, hash)) return fail()
    const existing = db.prepare('SELECT payload FROM release_evidence_assets WHERE task_id=? AND record_id=? AND manifest_hash=?').get(input.taskId, record.id, manifestHash) as { payload: string } | undefined
    // Rechecked after commit: a latch written inside this transaction would roll back with its throw.
    if (existing) return { existing: JSON.parse(existing.payload) as ReleaseEvidenceReceipt }
    const count = db.prepare('SELECT count(*) AS n FROM release_evidence_assets WHERE task_id=?').get(input.taskId) as { n: number }
    if (count.n >= 128) throw new ValidationError('這張任務已有 128 張截圖；請先檢查重複證據。')
    const id = randomUUID(), directory = join(agentDir(), 'outputs', 'release-evidence', digest(input.taskId))
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const retainedRoot = realpathSync(join(agentDir(), 'outputs'))
    if (realpathSync(directory) !== join(retainedRoot, 'release-evidence', digest(input.taskId))) return fail()
    const path = join(directory, `${id}.${format}`)
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 })
    const receipt: ReleaseEvidenceReceipt = { id, taskId: input.taskId, visitId: input.visitId, recordId: record.id,
      reviewRecordId: review.id, canonicalRepo: new URL(review.url).pathname.split('/').slice(1, 3).join('/').toLowerCase().replace(/^/, 'github.com/'),
      pullRequestUrl: review.url, headSha: review.head, testedSha, environment: environment as ReleaseEvidenceView['environment'], scenario,
      result: result as ReleaseEvidenceView['result'], capturedAt, path, sha256: hash, mimeType: image.mime as ReleaseEvidenceView['mimeType'],
      width: image.width!, height: image.height!, bytes: bytes.length, sourceUrl: source.toString(), redaction, relevance }
    db.prepare('INSERT INTO release_evidence_assets VALUES(?,?,?,?,?,?,?,?)').run(id, input.taskId, input.visitId, record.id, review.id, JSON.stringify(receipt), manifestHash, Date.now())
    return receipt
  }).immediate()
  if (!('existing' in stored)) return stored
  recheckReleaseEvidence(stored.existing.id, input.taskId)
  return stored.existing
}
/**
 * The shared evidence boundary (the host's verified reader). An unknown id is caller input. A known screenshot of
 * another task, or this task's retained screenshot that no longer reads back byte for byte, is an invariant break: it
 * latches the global release circuit here, so every caller (adoption, rounds, writer, closure) holds. Only a display
 * read opts out, so a stale screen cannot stop releases.
 */
export function recheckReleaseEvidence(id: string, taskId: string, options: { latch?: boolean } = {}): ReleaseEvidenceReceipt {
  try { return readVerifiedEvidence(id, taskId).receipt }
  catch (error) {
    if (options.latch !== false && error instanceof ReleaseInvariantError) latchReleaseFailure(getReleaseLifecycleStore(), error)
    throw error
  }
}

/** Binds the serial handoff after the host confirms merge, images and notice; Deploy Watch's claim reads it back. */
export function recordReleaseMergeHandoff(visitId: string, lifecycleId: string, generation: number): string {
  const sql = getDb().$client, claim = readDeploymentClaim(visitId)
  const visit = sql.prepare('SELECT task_id AS taskId,node_id AS nodeId,status,routed_at AS routedAt FROM task_node_visits WHERE id=?').get(visitId) as
    { taskId: string; nodeId: string; status: string; routedAt: number | null } | undefined
  const node = visit && sql.prepare('SELECT workflow_id AS workflowId,role FROM workflow_nodes WHERE id=?').get(visit.nodeId) as
    { workflowId: string; role: string | null } | undefined
  const mapping = node && releaseReplacement(node.workflowId)
  // A done visit qualifies only in the replay window before its routing commits.
  if (!claim?.humanMergeApproved || !visit || !handoffOpen(visit.status, visit.routedAt, generation, lifecycleId)
    || !node || !isReleaseRole(node.role, 'merge') || !mapping) throw new Error('合併證據缺少目前任務的因果來源。')
  const graphDigest = mapping.after_digest
  if (!releaseGraphMatches(sql, node.workflowId, graphDigest, mapping.after_json)) throw new Error('合併證據的流程已變更。')
  const human = sql.prepare("SELECT source_visit_id FROM workflow_tokens WHERE consumed_by_visit_id=? AND status='consumed' LIMIT 2").all(visitId) as Array<{ source_visit_id: string }>
  const review = sql.prepare('SELECT visit_id FROM task_stage_records WHERE id=? AND task_id=?').get(claim.recordIds[0], visit.taskId) as { visit_id: string } | undefined
  if (human.length !== 1 || !review) throw new Error('合併證據來源不唯一。')
  const releaseMode = sql.prepare('SELECT generation FROM release_control WHERE id=1').get() as { generation: number } | undefined
  if (!releaseMode) throw new Error('發布控制紀錄不存在。')
  const existing = sql.prepare('SELECT * FROM release_merge_handoffs WHERE evidence_visit_id=? AND mode_generation=?').get(visitId, releaseMode.generation) as Record<string, any> | undefined
  const values = { task_id: visit.taskId, evidence_visit_id: visitId, human_visit_id: human[0].source_visit_id, review_visit_id: review.visit_id, generation, mode_generation: releaseMode.generation,
    record_ids: JSON.stringify(claim.recordIds), token_ids: JSON.stringify(claim.tokenIds), target_digest: deploymentTargetDigest(claim.review), pr_set_digest: releasePrSetDigest(claim.review), graph_digest: graphDigest, lifecycle_id: lifecycleId }
  if (existing) {
    if (Object.entries(values).some(([key, value]) => existing[key] !== value)) throw new Error('合併交接收據已存在且內容不符。')
    return existing.id
  }
  const id = randomUUID(), keys = Object.keys(values)
  sql.prepare(`INSERT INTO release_merge_handoffs(id,${keys.join(',')},created_at) VALUES(?,${keys.map(() => '?').join(',')},?)`).run(id, ...Object.values(values), Date.now())
  return id
}
