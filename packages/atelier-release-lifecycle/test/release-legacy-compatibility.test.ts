// @vitest-environment node
import './extension'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDb, initDb } from '@atelier-main/db'
import { tasks, workflows, workflowNodes } from '@atelier-main/db/schema'
import {
  claimReleaseRun,
  releaseCompletionBlocker,
  releaseOwned,
  releasePolicy,
  releasePrompt,
  releaseStore,
  releaseVisitReady,
} from '../src/release-runtime'
import { closeTask } from '@atelier-main/task-closure'
import { RELEASE_ROLES } from './release-policy'
const root = mkdtempSync(join(tmpdir(), 'release-legacy-')),
  old = process.env.ATELIER_DATA
beforeAll(() => {
  process.env.ATELIER_DATA = root
  initDb()
})
afterAll(() => {
  getDb().$client.close()
  if (old === undefined) delete process.env.ATELIER_DATA
  else process.env.ATELIER_DATA = old
  rmSync(root, { recursive: true, force: true })
})
function task(id: string, workflowId?: string) {
  getDb().insert(tasks).values({ id, title: id, workflowId, status: 'in_progress', createdAt: 1, updatedAt: 1 }).run()
}
it.each(['legacy task with spaces', '舊任務 / #42', "legacy' ; -- comment"])(
  'keeps ordinary task IDs outside release-only mutation validation: %s',
  (id) => {
    task(id)
    expect(releasePolicy(id)).toMatchObject({ enrolled: false, hasLifecycle: false })
    expect(releaseOwned(id)).toBe(false)
    expect(releaseVisitReady(id, 'legacy visit')).toBe(true)
    expect(releaseCompletionBlocker(id)).toBeNull()
    expect(releasePrompt(id, 'legacy record')).toBeNull()
    expect(() => claimReleaseRun(id, 'legacy visit', 'legacy record', () => false)).not.toThrow()
    expect(() => releaseStore().releaseRecovery(id, 'legacy visit')).not.toThrow()
    expect(() => releaseStore().lifecycle(id)).toThrow(/識別/)
    expect(getDb().$client.prepare('SELECT COUNT(*) AS n FROM release_lifecycles').get()).toEqual({ n: 0 })
  },
)
it.each(['done', 'canceled'] as const)('preserves ordinary task closure with legacy IDs: %s', (status) => {
  const id = `legacy closure / ${status} 中文`
  task(id)
  expect(closeTask({ taskId: id, status, summary: 'Verified ordinary task closure.' })).toMatchObject({ id, status })
  expect(getDb().$client.prepare('SELECT COUNT(*) AS n FROM release_audit').get()).toEqual({ n: 0 })
})
it('still detects a persisted release after its graph mapping disappeared and blocks completion', () => {
  const id = 'persisted-orphan'
  task(id)
  getDb()
    .$client.prepare(
      'INSERT INTO release_lifecycles(id,task_id,generation,workflow_id,subject_digest,subject,created_at) VALUES(?,?,1,?,?,?,1)',
    )
    .run('lifecycle', id, 'missing-workflow', 'd'.repeat(64), '{}')
  expect(releasePolicy(id)).toMatchObject({ enrolled: false, hasLifecycle: true })
  expect(releaseOwned(id)).toBe(true)
  expect(releaseVisitReady(id, 'visit')).toBe(false)
  expect(releaseCompletionBlocker(id)).not.toBeNull()
  expect(() => closeTask({ taskId: id, status: 'done', summary: 'Must not pass.' })).toThrow()
})
it('still recognizes explicit release roles even without lifecycle rows or a replacement mapping', () => {
  const db = getDb(),
    id = 'enrolled-without-record'
  db.insert(workflows).values({ id: 'release', name: 'release', createdAt: 1, updatedAt: 1 }).run()
  db.insert(workflowNodes)
    .values({
      id: 'release-node',
      workflowId: 'release',
      name: 'Agent UAT',
      role: RELEASE_ROLES.initial,
      createdAt: 1,
      updatedAt: 1,
    })
    .run()
  task(id, 'release')
  expect(releasePolicy(id)).toMatchObject({ enrolled: true, hasLifecycle: false })
  expect(releaseOwned(id)).toBe(true)
  expect(releaseVisitReady(id, 'visit')).toBe(false)
  expect(releaseCompletionBlocker(id)).not.toBeNull()
})
