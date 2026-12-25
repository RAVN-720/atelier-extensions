// @vitest-environment node
import './extension'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initDb, getDb } from '@atelier-main/db'
import { migrateReleaseEvidence, readReleaseEvidence, releaseEvidenceForTask } from '@atelier-main/release-evidence'
import { registerReleaseEvidence, recheckReleaseEvidence } from '../src/release-evidence'
import { deflateSync } from 'node:zlib'
import { pngBytes, pngChunk, PNG_SIGNATURE } from '@atelier-main/test/images'
vi.mock('electron', () => ({ app: {}, BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: vi.fn() } }))
const dir = mkdtempSync(join(tmpdir(), 'release-evidence-')), previous = process.env.ATELIER_DATA
const head = 'a'.repeat(40), url = 'https://github.com/acme/app/pull/1'
const manifest = (extra: Record<string, unknown> = {}) => ({ taskId: 'task', pullRequestUrl: url, headSha: head, environment: 'preview', scenario: 'Read-only dashboard', result: 'pass', capturedAt: new Date().toISOString(), path: join(dir, 'agent/outputs/image.png'), sourceUrl: 'https://preview.example.test/dashboard', redaction: 'No customer or secret content visible', relevance: 'Shows the corrected dashboard state', ...extra })
async function register(extra: Record<string, unknown> = {}) {
  writeFileSync(join(dir, 'agent/outputs/manifest.json'), JSON.stringify(manifest(extra)))
  return registerReleaseEvidence({ taskId: 'task', visitId: 'preview', manifestPath: join(dir, 'agent/outputs/manifest.json') })
}
beforeAll(() => {
  process.env.ATELIER_DATA = dir
  mkdirSync(join(dir, 'agent/outputs'), { recursive: true }); writeFileSync(join(dir, 'agent/outputs/image.png'), pngBytes(1))
  const db = initDb().$client; migrateReleaseEvidence(db)
  db.exec(`INSERT INTO workflows(id,name,created_at,updated_at) VALUES('wf','test',1,1);
    INSERT INTO tasks(id,title,status,workflow_id,created_at,updated_at) VALUES('task','test','in_progress','wf',1,1);
    INSERT INTO workflow_nodes(id,workflow_id,name,kind,assignee_type,created_at,updated_at) VALUES('review-node','wf','Review','stage','codex',1,1),('preview-node','wf','Frontend Preview UAT','stage','codex',1,1);
    INSERT INTO task_node_visits(id,task_id,node_id,status,arrived_at,created_at) VALUES('review','task','review-node','done',1,1),('preview','task','preview-node','active',2,2);
    INSERT INTO workflow_edges(id,workflow_id,from_node_id,to_node_id,created_at) VALUES('edge','wf','review-node','preview-node',1);
    INSERT INTO workflow_tokens(id,task_id,edge_id,from_node_id,to_node_id,source_visit_id,source_key,status,consumed_by_visit_id,created_at) VALUES('token','task','edge','review-node','preview-node','review','review','consumed','preview',1);
    INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,created_at) VALUES('preview-record','task','preview-node','preview','running',2);`)
  db.prepare("INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,output,created_at,completed_at) VALUES('review-record','task','review-node','review','done',?,1,1)").run(JSON.stringify({ pullRequestUrl: url, pushedCommitSha: head }))
})
afterAll(() => { getDb().$client.close(); if (previous === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = previous; rmSync(dir, { recursive: true, force: true }) })
it('rejects reviews from two consumed visits even when their outputs match', async () => {
  const db = getDb().$client
  db.exec(`INSERT INTO task_node_visits(id,task_id,node_id,status,arrived_at,created_at,round) VALUES('other-review','task','review-node','done',0,0,2);
    INSERT INTO workflow_tokens(id,task_id,edge_id,from_node_id,to_node_id,source_visit_id,source_key,status,consumed_by_visit_id,created_at)
      VALUES('other-token','task','edge','review-node','preview-node','other-review','other-review','consumed','preview',1);
    INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,output,created_at,completed_at)
      SELECT 'other-record','task','review-node','other-review','done',output,0,0 FROM task_stage_records WHERE id='review-record'`)
  try {
    await expect(register()).rejects.toThrow()
  } finally {
    db.exec(`DELETE FROM task_stage_records WHERE id='other-record';
      DELETE FROM workflow_tokens WHERE id='other-token'; DELETE FROM task_node_visits WHERE id='other-review'`)
  }
})
it('decodes and retains a task-bound screenshot and audits reads', async () => {
  const db = getDb().$client
  db.exec(`INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,output,created_at,completed_at)
    VALUES('old-record','task','review-node','review','done','invalid',0,0)`)
  const receipt = await register()
  expect(receipt).toMatchObject({ taskId: 'task', reviewRecordId: 'review-record', mimeType: 'image/png', width: 1, height: 1 })
  expect(receipt.path).not.toBe(manifest().path)
  expect(readReleaseEvidence({ taskId: 'task', evidenceId: receipt.id })).toMatchObject({ kind: 'image', dataBase64: pngBytes(1).toString('base64') })
  expect(releaseEvidenceForTask('task', ['review-record', 'preview-record'])).toHaveLength(1)
  expect(releaseEvidenceForTask('task', ['review-record'])).toHaveLength(0)
  expect(() => recheckReleaseEvidence(receipt.id, 'other')).toThrow()
  writeFileSync(receipt.path, pngBytes(2))
  expect(() => recheckReleaseEvidence(receipt.id, 'task')).toThrow()
  expect(() => readReleaseEvidence({ taskId: 'task', evidenceId: receipt.id })).toThrow()
})
it.each([
  { taskId: 'other' }, { headSha: 'b'.repeat(40) }, { pullRequestUrl: 'https://github.com/acme/other/pull/1' },
  { capturedAt: 'bad' }, { capturedAt: '1970-01-01T00:00:00.000Z' }, { capturedAt: '2099-01-01T00:00:00.000Z' },
  { scenario: 'x'.repeat(2001) }, { sourceUrl: 'https://token:secret@example.test/' }, { sourceUrl: 'https://example.test/?token=secret' },
  { sourceUrl: 'file:///etc/passwd' }, { result: 'ok' }, { environment: 'staging' }, { relevance: '' }
])('rejects incorrect subject, unbounded or unsafe metadata %j', async extra => { await expect(register(extra)).rejects.toThrow() })
it('rejects symlink escape, missing, oversize and truncated assets', async () => {
  const outside = join(dir, 'outside.png'); writeFileSync(outside, pngBytes(1)); symlinkSync(outside, join(dir, 'agent/outputs/link.png'))
  for (const path of [outside, join(dir, 'agent/outputs/link.png'), join(dir, 'agent/outputs/missing.png')]) await expect(register({ path })).rejects.toThrow()
  const bad = join(dir, 'agent/outputs/bad.png'); writeFileSync(bad, pngBytes(1).subarray(0, 40)); await expect(register({ path: bad })).rejects.toThrow()
  writeFileSync(bad, Buffer.alloc(12 * 1024 * 1024 + 1)); await expect(register({ path: bad })).rejects.toThrow()
})
it('fences a paused attempt and rejects an unrelated consumed-token history', async () => {
  const db = getDb().$client
  db.prepare("UPDATE task_stage_records SET user_paused_at=5 WHERE id='preview-record'").run()
  await expect(register()).rejects.toThrow()
  db.prepare("UPDATE task_stage_records SET user_paused_at=NULL WHERE id='preview-record'").run()
  db.prepare("UPDATE workflow_tokens SET status='pending' WHERE id='token'").run()
  await expect(register()).rejects.toThrow()
  db.prepare("UPDATE workflow_tokens SET status='consumed' WHERE id='token'").run()
})
it('deduplicates concurrent registration and refuses lost-response reuse after image mutation', async () => {
  const value = manifest({ scenario: 'Concurrent check' }); writeFileSync(join(dir, 'agent/outputs/manifest.json'), JSON.stringify(value))
  const input = { taskId: 'task', visitId: 'preview', manifestPath: join(dir, 'agent/outputs/manifest.json') }
  const [a, b] = await Promise.all([registerReleaseEvidence(input), registerReleaseEvidence(input)])
  expect(a.id).toBe(b.id)
  writeFileSync(a.path, pngBytes(3)); await expect(registerReleaseEvidence(input)).rejects.toThrow()
})

it('rejects forged compressed pixels and oversized decoded dimensions before real decoding', async () => {
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8]=8; header[9]=2
  const path = join(dir, 'agent/outputs/bomb.png')
  writeFileSync(path, Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(Buffer.alloc(1_000_000))),pngChunk('IEND',Buffer.alloc(0))]))
  await expect(register({ path })).rejects.toThrow()
  header.writeUInt32BE(8000,0); header.writeUInt32BE(8000,4)
  writeFileSync(path, Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(Buffer.alloc(4))),pngChunk('IEND',Buffer.alloc(0))]))
  await expect(register({ path })).rejects.toThrow()
})
it('accepts each declared companion repository only at its own head', async () => {
  const db = getDb().$client, companion = 'https://github.com/acme/worker/pull/2', otherHead = 'b'.repeat(40)
  db.prepare("UPDATE task_stage_records SET output=? WHERE id='review-record'").run(JSON.stringify({ pullRequestUrl:url,pushedCommitSha:head,companionPullRequests:[{url:companion,reviewedCommitSha:otherHead}] }))
  const receipt = await register({ pullRequestUrl:companion,headSha:otherHead,scenario:'Companion check' })
  expect(receipt.canonicalRepo).toBe('github.com/acme/worker')
  await expect(register({pullRequestUrl:companion,headSha:head})).rejects.toThrow()
})
it('bounds concurrent decodes and fences interruption during decode', async () => {
  const input = { taskId: 'task', visitId: 'preview', manifestPath: join(dir, 'agent/outputs/manifest.json') }
  writeFileSync(input.manifestPath, JSON.stringify(manifest({ scenario: 'Capacity check' })))
  const results = await Promise.allSettled([registerReleaseEvidence(input), registerReleaseEvidence(input), registerReleaseEvidence(input)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(2)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  writeFileSync(input.manifestPath, JSON.stringify(manifest({ scenario: 'Interrupted check' })))
  const pending = registerReleaseEvidence(input)
  getDb().$client.prepare("UPDATE task_stage_records SET user_paused_at=5 WHERE id='preview-record'").run()
  await expect(pending).rejects.toThrow()
  getDb().$client.prepare("UPDATE task_stage_records SET user_paused_at=NULL WHERE id='preview-record'").run()
})
it('requires the actual captured production version and forbids a differing preview version', async () => {
  await expect(register({environment:'production'})).rejects.toThrow()
  await expect(register({testedSha:'c'.repeat(40)})).rejects.toThrow()
  const evidence = await register({environment:'production',testedSha:'c'.repeat(40),scenario:'Actual production version'})
  expect(evidence.testedSha).toBe('c'.repeat(40))
})
