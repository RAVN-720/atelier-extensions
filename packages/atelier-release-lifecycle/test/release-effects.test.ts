// @vitest-environment node
import './extension'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { ReleaseLifecycleStore } from '../src/release-lifecycle-store'
import { executeReleaseEffect } from '../src/release-effects'
import { reconcileStoredReleaseEffects } from '../src/release-effect-recovery'
import { ReleaseRemoteError } from '@atelier-main/release-remote-error'
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import type { ReleaseSubject } from '@atelier-shared/release-lifecycle'
const mocks = vi.hoisted(() => ({
  db: null as unknown as Database.Database,
  evidence: null as any,
  issue: vi.fn(),
  comment: vi.fn(),
  createComment: vi.fn(),
  readAsset: vi.fn(),
  upload: vi.fn(),
  complete: vi.fn(),
  projectEnv: vi.fn((..._args: unknown[]) => ({ LINEAR_API_KEY: 'local-test' })),
  clientKeys: [] as string[],
}))
vi.mock('@atelier-main/db', () => ({ getDb: () => ({ $client: mocks.db }) }))
vi.mock('@atelier-main/project-env', () => ({ loadProjectEnvironment: (...args: unknown[]) => mocks.projectEnv(...args) }))
vi.mock('../src/release-evidence', () => ({
  recheckReleaseEvidence: (id: string, taskId: string) => {
    if (id !== 'image' || taskId !== 'task') throw Error('bad evidence')
    return mocks.evidence
  },
}))
function installTracker() {
  registerExtension({ id: 'test-linear-release', version: '1.0.0', source: 'installed' }, hooks => {
    hooks.releaseTrackerProvider('linear', () => ({
      assetUrl: value => new URL(value),
      createClient(options) {
        mocks.clientKeys.push(options.key)
        async function request<T>(mutation: boolean, run: () => Promise<T>): Promise<T> {
          options.current()
          options.reserve(mutation)
          options.current()
          const result = await run()
          options.current()
          if (!mutation) options.succeeded?.()
          return result
        }
        return {
          issue: (...args) => request(false, () => mocks.issue(...args)),
          comment: (...args) => request(false, () => mocks.comment(...args)),
          createComment: (...args) => request(true, () => mocks.createComment(...args)),
          readAsset: (...args) => request(false, () => mocks.readAsset(...args)),
          upload: (...args) => request(true, () => mocks.upload(...args)),
          complete: (...args) => request(true, () => mocks.complete(...args)),
        }
      },
    }))
  })
}
let store: ReleaseLifecycleStore, root: string
const subject: ReleaseSubject = {
  taskId: 'task',
  workflowId: 'workflow',
  reviewVisitId: 'review',
  humanVisitId: 'human',
  subjectDigest: 'd'.repeat(64),
  sourceIssue: { id: 'issue', teamId: 'team', workspaceId: 'workspace' },
  versionParts: [{ canonicalRepo: 'github.com/team/repo', commit: 'a'.repeat(40) }],
}
function setup(noIssue = false) {
  const s = { ...subject, sourceIssue: noIssue ? { none: 'No original issue' } : subject.sourceIssue }
  store.setMode(1, 'active', 'activation')
  store.enroll(s)
  if (!noIssue) mocks.db.prepare("INSERT INTO external_links VALUES('task','linear','task','issue')").run()
  store.registerEvidence({
    id: 'image',
    taskId: 'task',
    generation: 1,
    visitId: 'preview',
    subjectDigest: subject.subjectDigest,
    path: mocks.evidence.path,
    sha256: mocks.evidence.sha256,
    mime: 'image/png',
    bytes: 4,
    width: 1,
    height: 1,
    capturedAt: new Date().toISOString(),
    environment: 'preview',
    scenario: 'Scenario',
    sourceUrl: 'https://example.com',
    redaction: 'No secrets',
    relevance: 'Real screenshot',
    versionParts: subject.versionParts,
  })
  store.setProof('task', 1, 'merge', { subjectDigest: subject.subjectDigest })
}
const run = (kind: 'image_upload' | 'merged_notice', payload: Record<string, unknown>, logicalKey = kind) =>
  executeReleaseEffect({ taskId: 'task', generation: 1, kind, logicalKey, payload, current: () => {} })
beforeEach(() => {
  vi.clearAllMocks()
  resetExtensionsForTest()
  installTracker()
  mocks.clientKeys = []
  mocks.db = new Database(':memory:')
  mocks.db.exec(
    "CREATE TABLE tasks(id TEXT,status TEXT,workflow_id TEXT,project_id TEXT);INSERT INTO tasks VALUES('task','in_progress','workflow','shop');CREATE TABLE external_links(task_id TEXT,source TEXT,outcome TEXT,external_id TEXT)",
  )
  migrateReleaseLifecycle(mocks.db)
  store = new ReleaseLifecycleStore(mocks.db)
  root = mkdtempSync(join(tmpdir(), 'release-effect-'))
  const path = join(root, 'image.png')
  writeFileSync(path, 'test')
  mocks.evidence = {
    id: 'image',
    taskId: 'task',
    path,
    sha256: createHash('sha256').update('test').digest('hex'),
    mimeType: 'image/png',
  }
  mocks.issue.mockResolvedValue({ issueId: 'issue', teamId: 'team', workspaceId: 'workspace', stateType: 'started' })
  mocks.comment.mockResolvedValue(false)
  mocks.createComment.mockResolvedValue(undefined)
  mocks.readAsset.mockResolvedValue(true)
  mocks.upload.mockImplementation(async (_bytes, _mime, checkpoint) => {
    checkpoint('https://uploads.linear.app/example/image.png')
    return 'https://uploads.linear.app/example/image.png'
  })
})
afterEach(() => {
  resetExtensionsForTest()
  mocks.db.close()
  rmSync(root, { recursive: true, force: true })
})
it('records explicit no-issue disposition with no tracker installed', async () => {
  setup(true)
  resetExtensionsForTest()
  await run('image_upload', { evidenceId: 'image' })
  const result = await run('merged_notice', { body: '已修正並合併，正式部署待確認。', evidenceIds: ['image'] })
  expect(result.state).toBe('confirmed')
  expect(JSON.parse(result.readback!).notApplicable).toBe('No original issue')
  expect(mocks.issue).not.toHaveBeenCalled()
  expect(mocks.upload).not.toHaveBeenCalled()
  expect(mocks.createComment).not.toHaveBeenCalled()
})
it('asks the project environment for the task project as a release effect and signs Linear in with its key', async () => {
  setup()
  mocks.projectEnv.mockReturnValueOnce({ LINEAR_API_KEY: 'vault-wired-value-1' })
  await run('image_upload', { evidenceId: 'image' })
  expect(mocks.projectEnv).toHaveBeenCalledWith('shop', { source: 'release_effect', taskId: 'task' })
  expect(mocks.clientKeys[0]).toBe('vault-wired-value-1')
})
it('freezes comment identity before create and embeds verified uploaded image', async () => {
  setup()
  await run('image_upload', { evidenceId: 'image' })
  mocks.createComment.mockImplementation(async (commentId, _scope, body) => {
    const row = mocks.db.prepare("SELECT readback FROM release_effects WHERE kind='merged_notice'").get() as {
      readback: string
    }
    expect(JSON.parse(row.readback).commentId).toBe(commentId)
    expect(body).toContain('https://uploads.linear.app/example/image.png')
  })
  const result = await run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })
  expect(result.state).toBe('confirmed')
  expect(mocks.createComment).toHaveBeenCalledTimes(1)
  mocks.comment.mockResolvedValue(true)
  await run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })
  expect(mocks.createComment).toHaveBeenCalledTimes(1)
})
it('reconciles a lost create response using stored UUID without creating twice', async () => {
  setup()
  await run('image_upload', { evidenceId: 'image' })
  mocks.createComment.mockRejectedValueOnce(Error('connection lost'))
  await expect(run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })).rejects.toThrow()
  const first = mocks.db.prepare("SELECT readback FROM release_effects WHERE kind='merged_notice'").get() as {
    readback: string
  }
  mocks.db.prepare('UPDATE release_effects SET next_at=0').run()
  mocks.comment.mockResolvedValue(true)
  const result = await run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })
  expect(result.state).toBe('confirmed')
  expect(mocks.comment).toHaveBeenLastCalledWith(
    JSON.parse(first.readback).commentId,
    expect.anything(),
    expect.anything(),
  )
  expect(mocks.createComment).toHaveBeenCalledTimes(1)
})
it('keeps an uncertain effect intact while the tracker is missing and reads the original comment after installation', async () => {
  setup()
  await run('image_upload', { evidenceId: 'image' })
  const payload = { body: '已修正並合併。', evidenceIds: ['image'] }
  mocks.createComment.mockRejectedValueOnce(new ReleaseRemoteError('uncertain'))
  await expect(run('merged_notice', payload)).rejects.toBeInstanceOf(ReleaseRemoteError)
  const readEffect = () => mocks.db.prepare("SELECT * FROM release_effects WHERE kind='merged_notice'").get() as {
    id: string; state: string; remote_id: string | null; readback: string; payload: string
  }
  mocks.db.prepare("UPDATE release_effects SET next_at=0 WHERE kind='merged_notice'").run()
  const original = readEffect()
  const { commentId } = JSON.parse(original.readback)
  const frozen = JSON.parse(original.payload)
  const reservations = mocks.db.prepare('SELECT * FROM release_reservations').all()
  expect(original.state).toBe('uncertain')
  expect(commentId).toEqual(expect.any(String))

  resetExtensionsForTest()
  await expect(run('merged_notice', payload)).rejects.toMatchObject({ code: 'release_tracker_missing' })
  expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toMatchObject({ confirmed: 0 })
  expect(readEffect()).toEqual(original)
  expect(mocks.db.prepare('SELECT * FROM release_reservations').all()).toEqual(reservations)
  expect(mocks.db.prepare('SELECT * FROM release_effect_locks').all()).toEqual([])
  expect(mocks.comment).not.toHaveBeenCalled()

  installTracker()
  mocks.comment.mockResolvedValue(true)
  expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 1, confirmed: 1 })
  expect(readEffect()).toMatchObject({ id: original.id, state: 'confirmed', remote_id: commentId, payload: original.payload })
  expect(mocks.comment).toHaveBeenCalledExactlyOnceWith(commentId, { issueId: 'issue', teamId: 'team', workspaceId: 'workspace' }, frozen.body)
  expect(mocks.createComment).toHaveBeenCalledTimes(1)
})
it('keeps an uncertain absent comment unresolved and never retries create', async () => {
  setup()
  await run('image_upload', { evidenceId: 'image' })
  mocks.createComment.mockRejectedValueOnce(Error('connection lost'))
  await expect(run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })).rejects.toThrow()
  await expect(run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })).rejects.toThrow()
  expect(mocks.createComment).toHaveBeenCalledTimes(1)
})
it('reconciles an upload checkpoint without requesting another upload', async () => {
  setup()
  mocks.upload.mockImplementationOnce(async (_b, _m, checkpoint) => {
    checkpoint('https://uploads.linear.app/example/image.png')
    throw Error('lost put response')
  })
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toThrow()
  mocks.db.prepare('UPDATE release_effects SET next_at=0').run()
  mocks.readAsset.mockResolvedValueOnce(false)
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toMatchObject({ disposition: 'uncertain' })
  expect(mocks.db.prepare('SELECT state FROM release_effects').get()).toEqual({ state: 'uncertain' })
  mocks.db.prepare('UPDATE release_effects SET next_at=0').run()
  const result = await run('image_upload', { evidenceId: 'image' })
  expect(result.state).toBe('confirmed')
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.readAsset).toHaveBeenCalledTimes(2)
})
it('blocks the mutation when the tracker returns an issue outside the frozen scope', async () => {
  setup()
  mocks.issue.mockResolvedValueOnce({ issueId: 'issue', teamId: 'team', workspaceId: 'other', stateType: 'started' })
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toMatchObject({
    disposition: 'blocked', category: 'scope', reason: 'original_issue_scope_mismatch',
  })
  expect(mocks.upload).not.toHaveBeenCalled()
})
it('preserves the upload checkpoint when a tracker reports a different asset URL', async () => {
  setup()
  const asset = 'https://uploads.linear.app/example/image.png'
  mocks.upload.mockImplementationOnce(async (_bytes, _mime, checkpoint) => {
    checkpoint(asset)
    return 'https://uploads.linear.app/example/other.png'
  })
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toMatchObject({
    disposition: 'blocked', category: 'invariant', reason: 'upload_checkpoint_mismatch',
  })
  const effect = mocks.db.prepare('SELECT state, readback FROM release_effects').get() as { state: string; readback: string }
  expect(effect.state).toBe('blocked')
  expect(JSON.parse(effect.readback)).toMatchObject({ assetUrl: asset, blockedDispatch: 'possible' })
})
it('rejects missing images, changed source issue, local paths, secrets and externally supplied image markup', async () => {
  setup()
  for (const body of [
    '/home/alice/private.png',
    'Bearer secret',
    'api_key=secret',
    '![fake](https://evil.example/image.png)',
    'x'.repeat(40001),
  ])
    await expect(run('merged_notice', { body, evidenceIds: ['image'] })).rejects.toThrow()
  await expect(run('merged_notice', { body: '已修正', evidenceIds: [] })).rejects.toThrow()
  mocks.db.prepare("UPDATE external_links SET external_id='other'").run()
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toThrow()
  expect(mocks.upload).not.toHaveBeenCalled()
})
it('keeps one in-flight write per issue, also during reconciliation', async () => {
  setup()
  let resolve!: () => void
  mocks.upload.mockImplementationOnce(async (_b, _m, checkpoint) => {
    checkpoint('https://uploads.linear.app/example/image.png')
    await new Promise<void>((r) => {
      resolve = r
    })
    return 'https://uploads.linear.app/example/image.png'
  })
  const pending = run('image_upload', { evidenceId: 'image' })
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toThrow(/名額/)
  resolve()
  await pending
  expect(mocks.db.prepare('SELECT * FROM release_effect_locks').all()).toEqual([])
})

it('rechecks confirmed comments and invalidates deleted remote evidence instead of claiming success', async () => {
  setup()
  await run('image_upload', { evidenceId: 'image' })
  await run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })
  mocks.comment.mockResolvedValue(false)
  await expect(run('merged_notice', { body: '已修正並合併。', evidenceIds: ['image'] })).rejects.toThrow()
  expect(
    (mocks.db.prepare("SELECT state FROM release_effects WHERE kind='merged_notice'").get() as { state: string }).state,
  ).toBe('uncertain')
  expect(mocks.createComment).toHaveBeenCalledTimes(1)
})
it('checks original issue scope even for already confirmed effects', async () => {
  setup()
  await run('image_upload', { evidenceId: 'image' })
  mocks.db.prepare("UPDATE external_links SET external_id='other'").run()
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toThrow()
  expect(mocks.upload).toHaveBeenCalledTimes(1)
})

it('safely retries a persisted intent after a pre-mutation rate limit', async () => {
  setup()
  mocks.issue.mockRejectedValueOnce(new ReleaseRemoteError('retry', Date.now() + 60000))
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toThrow()
  const row = mocks.db
    .prepare("SELECT state,readback,next_at FROM release_effects WHERE kind='image_upload'")
    .get() as { state: string; readback: string; next_at: number }
  expect(row.state).toBe('pending')
  expect(JSON.parse(row.readback).safeRetry).toMatchObject({ kind: 'no_mutation_dispatched', modeGeneration: 2 })
  expect(row.next_at).toBeGreaterThan(Date.now())
  expect(mocks.upload).not.toHaveBeenCalled()
  mocks.db.prepare('UPDATE release_effects SET next_at=0').run()
  mocks.db.prepare('UPDATE release_control SET cooldown_until=0').run()
  expect(
    await reconcileStoredReleaseEffects(
      () => {},
      () => {},
    ),
  ).toEqual({ checked: 1, confirmed: 1 })
  expect(mocks.upload).toHaveBeenCalledTimes(1)
})
it('does not let an old no-dispatch receipt authorize worker writes after mode generation changes', async () => {
  setup()
  mocks.issue.mockRejectedValueOnce(new ReleaseRemoteError('retry', Date.now() + 60000))
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toThrow()
  mocks.db.prepare('UPDATE release_effects SET next_at=0').run()
  mocks.db.prepare('UPDATE release_control SET cooldown_until=0').run()
  store.setMode(2, 'off', 'kill')
  store.setMode(3, 'active', 'resume')
  expect(
    await reconcileStoredReleaseEffects(
      () => {},
      () => {},
    ),
  ).toEqual({ checked: 0, confirmed: 0 })
  expect(mocks.upload).not.toHaveBeenCalled()
})
it('keeps a mutation request rejection uncertain rather than incorrectly granting a no-dispatch retry', async () => {
  setup()
  mocks.upload.mockRejectedValueOnce(new ReleaseRemoteError('retry', Date.now() + 60000))
  await expect(run('image_upload', { evidenceId: 'image' })).rejects.toThrow()
  const row = mocks.db.prepare("SELECT state,readback FROM release_effects WHERE kind='image_upload'").get() as {
    state: string
    readback: string
  }
  expect(row.state).toBe('uncertain')
  expect(JSON.parse(row.readback).safeRetry).toBeNull()
})
