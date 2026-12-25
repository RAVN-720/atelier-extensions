// @vitest-environment node
import './extension'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { ReleaseLifecycleStore } from '../src/release-lifecycle-store'
import { reconcileStoredReleaseEffects } from '../src/recovery-host'
import { recoverySql } from '../src/host'
const mocked = vi.hoisted(() => ({ db: null as unknown as Database.Database, execute: vi.fn() }))
vi.mock('@atelier-main/db', () => ({ getDb: () => ({ $client: mocked.db }) }))
vi.mock('../src/release-effects', () => ({ executeReleaseEffect: (input: unknown) => mocked.execute(input) }))
let store: ReleaseLifecycleStore
function add(taskId: string, state = 'uncertain', nextAt = 0) {
  mocked.db.prepare("INSERT INTO tasks VALUES(?,'in_progress','workflow')").run(taskId)
  const lifecycle = store.enroll({
    taskId,
    workflowId: 'workflow',
    reviewVisitId: 'review',
    humanVisitId: 'human',
    subjectDigest: 'd'.repeat(64),
    sourceIssue: { none: 'No issue' },
    versionParts: [{ canonicalRepo: 'github.com/team/repo', commit: 'a'.repeat(40) }],
  })
  const effect = store.ensureEffect(taskId, 1, 'image_upload', 'image', { evidenceId: 'image', sha256: 'c'.repeat(64) })
  mocked.db.prepare('UPDATE release_effects SET state=?,next_at=? WHERE id=?').run(state, nextAt, effect.id)
  return { effect, lifecycle }
}
beforeEach(() => {
  vi.clearAllMocks()
  mocked.db = new Database(':memory:')
  mocked.db.exec('CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,workflow_id TEXT)')
  migrateReleaseLifecycle(mocked.db)
  store = new ReleaseLifecycleStore(mocked.db)
  store.setMode(1, 'active', 'activation')
  mocked.execute.mockImplementation(async (input) => {
    input.current()
    return { state: 'confirmed' }
  })
})
afterEach(() => mocked.db.close())
it('only reconciles due uncertain/sending intents and preserves frozen upload identity', async () => {
  add('uncertain')
  add('sending', 'sending')
  add('pending', 'pending')
  add('blocked', 'blocked')
  add('later', 'uncertain', Date.now() + 60000)
  const settled = vi.fn()
  const result = await reconcileStoredReleaseEffects(() => {}, settled)
  expect(result).toEqual({ checked: 2, confirmed: 2 })
  expect(mocked.execute).toHaveBeenCalledTimes(2)
  expect(mocked.execute.mock.calls.map((call) => call[0].taskId).sort()).toEqual(['sending', 'uncertain'])
  expect(mocked.execute.mock.calls[0][0].payload).toEqual({ evidenceId: 'image' })
  expect(settled).toHaveBeenCalledTimes(2)
})
it('does not run under off/shadow or paused/current-owner denial', async () => {
  add('task')
  expect(
    await reconcileStoredReleaseEffects(
      () => {
        throw Error('paused')
      },
      () => {},
    ),
  ).toEqual({ checked: 0, confirmed: 0 })
  store.setMode(2, 'off', 'kill')
  expect(
    await reconcileStoredReleaseEffects(
      () => {},
      () => {},
    ),
  ).toEqual({ checked: 0, confirmed: 0 })
  expect(mocked.execute).not.toHaveBeenCalled()
})
it('holds at most two reconcilers across overlapping sweeps', async () => {
  add('a')
  add('b')
  add('c')
  const resolvers: Array<() => void> = []
  mocked.execute.mockImplementation(async (input) => {
    input.current()
    await new Promise<void>((resolve) => resolvers.push(resolve))
    return { state: 'confirmed' }
  })
  const first = reconcileStoredReleaseEffects(
    () => {},
    () => {},
  )
  await vi.waitFor(() => expect(resolvers).toHaveLength(2))
  expect(
    await reconcileStoredReleaseEffects(
      () => {},
      () => {},
    ),
  ).toEqual({ checked: 0, confirmed: 0 })
  for (const resolve of resolvers) resolve()
  expect((await first).checked).toBe(2)
})
it('never grants mutation permission if a stored intent changes to pending', async () => {
  const { effect } = add('task')
  mocked.execute.mockImplementation(async (input) => {
    mocked.db.prepare("UPDATE release_effects SET state='pending' WHERE id=?").run(effect.id)
    input.current()
    return { state: 'confirmed' }
  })
  expect(
    await reconcileStoredReleaseEffects(
      () => {},
      () => {},
    ),
  ).toEqual({ checked: 1, confirmed: 0 })
  expect(mocked.db.prepare("SELECT kind FROM release_audit WHERE kind='effect-recovery-held'").get()).toBeTruthy()
})
it('paces and reports malformed frozen payload instead of silently swallowing it', async () => {
  const { effect } = add('task')
  mocked.db.prepare("UPDATE release_effects SET payload='bad json' WHERE id=?").run(effect.id)
  expect(
    await reconcileStoredReleaseEffects(
      () => {},
      () => {},
    ),
  ).toEqual({ checked: 1, confirmed: 0 })
  expect(mocked.execute).not.toHaveBeenCalled()
  expect(
    (mocked.db.prepare('SELECT next_at FROM release_effects WHERE id=?').get(effect.id) as { next_at: number }).next_at,
  ).toBeGreaterThan(Date.now())
  expect(mocked.db.prepare("SELECT kind FROM release_audit WHERE kind='effect-recovery-held'").get()).toBeTruthy()
})
it.each([65535, 65536, 65537, 1048576])('checks frozen payload bytes before loading a %i-byte intent', async (size) => {
  const { effect } = add('task')
  const prefix = '{"evidenceId":"image","caption":"驗證"}'
  const payload = prefix.padEnd(prefix.length + size - Buffer.byteLength(prefix))
  mocked.db.prepare('UPDATE release_effects SET payload=? WHERE id=?').run(payload, effect.id)
  const expected = size <= 65536 ? 1 : 0
  expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: expected, confirmed: expected })
  expect(mocked.execute).toHaveBeenCalledTimes(expected)
  expect(!!mocked.db.prepare("SELECT kind FROM release_audit WHERE kind='effect-recovery-invalid'").get()).toBe(!expected)
})

it('reads only routing metadata until an unpaused completion actually needs output', () => {
  const db = mocked.db
  db.exec('CREATE TEMP TABLE task_stage_records(id TEXT, visit_id TEXT, status TEXT, output TEXT, user_paused_at INTEGER, created_at INTEGER)')
  const put = db.prepare("INSERT INTO task_stage_records VALUES (?, 'visit', ?, ?, ?, 1)")
  put.run('a', 'done', 'old', null)
  put.run('b', 'waiting', 'x'.repeat(1024 * 1024), null)
  const route = db.prepare(recoverySql.previous)
  const latest = db.prepare(recoverySql.record)
  expect(route.get('visit')).toEqual({ status: 'waiting', user_paused_at: null, created_at: 1 })
  expect(latest.get('visit')).toMatchObject({ id: 'b', output: null })
  put.run('c', 'done', 'paused', 0)
  expect(latest.get('visit')).toMatchObject({ id: 'c', output: null })
  put.run('d', 'done', 'committed', null)
  expect(latest.get('visit')).toMatchObject({ id: 'd', output: 'committed' })
  expect(route.get('visit')).not.toHaveProperty('output')
})
