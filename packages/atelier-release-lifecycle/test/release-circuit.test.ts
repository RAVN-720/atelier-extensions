// @vitest-environment node
// Exercise the circuit through the effect writer and evidence recheck with a registered tracker fixture.
import './extension'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { migrateReleaseEvidence } from '@atelier-main/db/release-evidence'
import { ReleaseInvariantError, ReleaseLifecycleStore, ReleaseWait } from '../src/release-lifecycle-store'
import { ReleaseRemoteError } from '@atelier-main/release-remote-error'
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { executeReleaseEffect } from '../src/release-effects'
import { reconcileStoredReleaseEffects } from '../src/release-effect-recovery'
import { agentDir } from '@atelier-main/paths'
import { ValidationError } from '@atelier-main/validation'
import type { ReleaseEffectKind, ReleaseSubject } from '@atelier-shared/release-lifecycle'

const mocks = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('@atelier-main/db', () => ({ getDb: () => ({ $client: mocks.db }) }))
vi.mock('@atelier-main/project-env', () => ({ loadProjectEnvironment: () => ({ LINEAR_API_KEY: 'local-test-key' }) }))

const SCOPES = {
  task: { id: 'issue', teamId: 'team', workspaceId: 'workspace' },
  other: { id: 'issue2', teamId: 'team', workspaceId: 'workspace' },
} as const
type TaskId = keyof typeof SCOPES
const BYTES = Buffer.from('real screenshot bytes')
const SHA = createHash('sha256').update(BYTES).digest('hex')
const ASSET = 'https://uploads.linear.app/asset/evidence.png'
const old = process.env.ATELIER_DATA
type RemoteRequest =
  | { kind: 'issue'; issueId: string }
  | { kind: 'comment' | 'create_comment'; commentId: string; body: string }
  | { kind: 'allocate_upload' | 'put' | 'read_asset' | 'complete_issue' }

let root: string, store: ReleaseLifecycleStore
let remote: ReturnType<typeof vi.fn<(request: RemoteRequest) => unknown>>
let respond: (request: RemoteRequest) => unknown

const issueSnapshot = (issueId: string) => ({
  issueId, teamId: 'team', workspaceId: 'workspace', stateId: 'open', stateType: 'started', completedStateId: 'done',
})

function healthy(request: RemoteRequest) {
  if (request.kind === 'issue') return issueSnapshot(request.issueId)
  if (request.kind === 'allocate_upload') return ASSET
  if (request.kind === 'read_asset') return true
}

function installTracker() {
  registerExtension({ id: 'test-linear-release', version: '1.0.0', source: 'installed' }, hooks => {
    hooks.releaseTrackerProvider('linear', () => ({
      assetUrl: value => new URL(value),
      createClient(options) {
        async function request<T>(call: RemoteRequest, mutation: boolean): Promise<T> {
          options.current()
          options.reserve(mutation)
          options.current()
          const result = await remote(call) as T
          options.current()
          if (!mutation) options.succeeded?.()
          return result
        }
        const issue = (issueId: string) => request<ReturnType<typeof issueSnapshot>>({ kind: 'issue', issueId }, false)
        const readAsset = () => request<boolean>({ kind: 'read_asset' }, false)
        const comment = (commentId: string, _scope: unknown, body: string) =>
          request<boolean>({ kind: 'comment', commentId, body }, false)
        return {
          issue,
          comment,
          async createComment(commentId, scope, body) {
            await issue(scope.issueId)
            await request({ kind: 'create_comment', commentId, body }, true)
            if (!(await comment(commentId, scope, body))) throw new ReleaseRemoteError('uncertain')
          },
          readAsset,
          async upload(_bytes, _mime, checkpoint) {
            const asset = await request<string>({ kind: 'allocate_upload' }, true)
            checkpoint(asset)
            await request({ kind: 'put' }, true)
            await readAsset()
            return asset
          },
          complete: () => request<void>({ kind: 'complete_issue' }, true),
        }
      },
    }))
  })
}

const authDenied = () => new ReleaseRemoteError('blocked', undefined, 'auth', 'http_401')

function enroll(taskId: TaskId) {
  const subject: ReleaseSubject = {
    taskId,
    workflowId: 'workflow',
    reviewVisitId: 'review',
    humanVisitId: 'human',
    subjectDigest: 'd'.repeat(64),
    sourceIssue: SCOPES[taskId],
    versionParts: [{ canonicalRepo: 'github.com/team/repo', commit: 'a'.repeat(40) }],
  }
  store.enroll(subject)
  mocks.db.prepare("INSERT INTO external_links VALUES(?,'linear','task',?)").run(taskId, SCOPES[taskId].id)
  const dir = join(agentDir(), 'outputs', taskId)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'evidence.png')
  writeFileSync(path, BYTES)
  const id = `${taskId}-image`
  const receipt = { id, taskId, path, sha256: SHA, bytes: BYTES.length, mimeType: 'image/png' }
  mocks.db
    .prepare('INSERT INTO release_evidence_assets VALUES(?,?,?,?,?,?,?,?)')
    .run(id, taskId, 'preview', `${taskId}-record`, 'review-record', JSON.stringify(receipt), 'm'.repeat(64), 1)
  store.registerEvidence({
    id,
    taskId,
    generation: 1,
    visitId: 'preview',
    subjectDigest: subject.subjectDigest,
    path,
    sha256: SHA,
    mime: 'image/png',
    bytes: BYTES.length,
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
  store.setProof(taskId, 1, 'merge', { subjectDigest: subject.subjectDigest })
  return path
}
const run = (taskId: TaskId, kind: ReleaseEffectKind, payload: Record<string, unknown>, logicalKey: string = kind) =>
  executeReleaseEffect({ taskId, generation: 1, kind, logicalKey, payload, current: () => {} })
const restarted = () => new ReleaseLifecycleStore(mocks.db).control()
const effectState = (taskId: TaskId, logicalKey: string) =>
  (
    mocks.db
      .prepare(
        'SELECT e.state FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE l.task_id=? AND e.logical_key=?',
      )
      .get(taskId, logicalKey) as { state: string } | undefined
  )?.state

/** Once latched, nothing else may reach Linear: another task, the recovery sweep or a bootstrap read. */
async function expectLatched(reason: string) {
  expect(store.control().circuitReason).toBe(reason)
  const calls = remote.mock.calls.length
  await expect(run('other', 'image_upload', { evidenceId: 'other-image' }, 'after-latch')).rejects.toBeInstanceOf(
    ReleaseWait,
  )
  expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 0, confirmed: 0 })
  expect(() => store.reserveBootstrap('other', 'issue2')).toThrow(ReleaseWait)
  expect(remote.mock.calls.length).toBe(calls)
  // A restart is a new store on the same database; it neither clears nor reactivates past the circuit.
  const fresh = new ReleaseLifecycleStore(mocks.db)
  expect(fresh.control().circuitReason).toBe(reason)
  expect(() => fresh.setMode(fresh.control().generation, 'active', 'restart-without-repair')).toThrow(/熔斷/)
  const audit = mocks.db.prepare("SELECT payload FROM release_audit WHERE kind='request-failure'").all() as Array<{
    payload: string
  }>
  expect(audit.some((row) => JSON.parse(row.payload).latched === true)).toBe(true)
  expect(JSON.stringify(audit)).not.toMatch(/secret|local-test-key/)
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'release-circuit-')))
  process.env.ATELIER_DATA = root
})
afterAll(() => {
  if (old === undefined) delete process.env.ATELIER_DATA
  else process.env.ATELIER_DATA = old
  rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  resetExtensionsForTest()
  installTracker()
  mocks.db = new Database(':memory:')
  mocks.db.exec(
    "CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,workflow_id TEXT,project_id TEXT);INSERT INTO tasks VALUES('task','in_progress','workflow','shop'),('other','in_progress','workflow','shop');CREATE TABLE external_links(task_id TEXT,source TEXT,outcome TEXT,external_id TEXT)",
  )
  migrateReleaseLifecycle(mocks.db)
  migrateReleaseEvidence(mocks.db)
  store = new ReleaseLifecycleStore(mocks.db)
  store.setMode(1, 'active', 'activation')
  enroll('task')
  enroll('other')
  respond = healthy
  remote = vi.fn(request => respond(request))
})
afterEach(() => {
  resetExtensionsForTest()
  mocks.db.close()
  rmSync(join(root, 'agent'), { recursive: true, force: true })
})

describe('authentication and scope failures from Linear latch the global circuit at once', () => {
  it.each([
    ['the tracker denied credentials', authDenied, 'auth:http_401'],
    ['the issue belongs to another scope', () => new ReleaseRemoteError('blocked', undefined, 'scope', 'issue_scope_mismatch'), 'scope:issue_scope_mismatch'],
  ])('%s', async (_name, failure, reason) => {
    respond = () => { throw failure() }
    const error = await run('task', 'image_upload', { evidenceId: 'task-image' }).catch((e) => e)
    expect(error).toBeInstanceOf(ReleaseRemoteError)
    expect(String(error.message)).not.toMatch(/secret/)
    expect(remote).toHaveBeenCalledTimes(1)
    expect(effectState('task', 'image_upload')).toBe('blocked')
    await expectLatched(reason)
  })
  it('an uploaded asset whose readback bytes differ latches an invariant circuit', async () => {
    respond = request => {
      if (request.kind === 'read_asset') throw new ReleaseRemoteError('blocked', undefined, 'invariant', 'asset_hash_mismatch')
      return healthy(request)
    }
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(ReleaseRemoteError)
    expect(effectState('task', 'image_upload')).toBe('blocked')
    await expectLatched('invariant:asset_hash_mismatch')
  })
})

describe('local lifecycle invariants latch the circuit before any request', () => {
  it.each([
    ['changed', "UPDATE external_links SET external_id='elsewhere' WHERE task_id='task'"],
    ['duplicated', "INSERT INTO external_links VALUES('task','linear','task','issue')"],
    ['removed', "DELETE FROM external_links WHERE task_id='task'"],
  ])('%s original-issue link', async (_name, sql) => {
    mocks.db.prepare(sql).run()
    const error = await run('task', 'image_upload', { evidenceId: 'task-image' }).catch((e) => e)
    expect(error).toBeInstanceOf(ReleaseInvariantError)
    expect(error).toBeInstanceOf(ValidationError)
    expect(remote).not.toHaveBeenCalled()
    await expectLatched('invariant:original_issue_link_changed')
  })
  it('a link changed after the effect claim, between remote calls', async () => {
    respond = request => {
      if (request.kind === 'allocate_upload')
        mocks.db.prepare("UPDATE external_links SET external_id='elsewhere' WHERE task_id='task'").run()
      return healthy(request)
    }
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(
      ReleaseInvariantError,
    )
    // The handshake mutation may have left; the effect stays for reconciliation, never retried blindly.
    expect(effectState('task', 'image_upload')).toBe('uncertain')
    await expectLatched('invariant:original_issue_link_changed')
  })
  it('a retained screenshot whose bytes no longer match its recorded hash', async () => {
    writeFileSync(join(agentDir(), 'outputs', 'task', 'evidence.png'), 'tampered screenshot')
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(
      ReleaseInvariantError,
    )
    expect(remote).not.toHaveBeenCalled()
    await expectLatched('invariant:retained_evidence_changed')
  })
  it("another task's screenshot", async () => {
    await expect(run('task', 'image_upload', { evidenceId: 'other-image' })).rejects.toBeInstanceOf(
      ReleaseInvariantError,
    )
    expect(remote).not.toHaveBeenCalled()
    await expectLatched('invariant:foreign_evidence')
  })
  it('a screenshot of this task that was never registered for this lifecycle', async () => {
    mocks.db.prepare("DELETE FROM release_evidence WHERE id='task-image'").run()
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(
      ReleaseInvariantError,
    )
    await expectLatched('invariant:evidence_outside_lifecycle')
  })
})

describe('ordinary failures do not latch', () => {
  it('malformed caller input is rejected without touching the circuit', async () => {
    for (const [kind, payload] of [
      ['merged_notice', { body: '/home/alice/private.png', evidenceIds: ['task-image'] }],
      ['merged_notice', { body: 'Bearer secret', evidenceIds: ['task-image'] }],
      ['merged_notice', { body: '已修正', evidenceIds: [] }],
      ['merged_notice', { body: '已修正', evidenceIds: Array.from({ length: 9 }, (_, i) => `id${i}`) }],
      ['merged_notice', { body: '已修正', evidenceIds: ['task-image'] }],
      ['image_upload', { evidenceId: 'task-image', extra: true }],
      ['image_upload', { evidenceId: 'no-such-image' }],
    ] as const) {
      const error = await run('task', kind, payload as Record<string, unknown>).catch((e) => e)
      expect(error).toBeInstanceOf(Error)
      expect(error).not.toBeInstanceOf(ReleaseInvariantError)
    }
    expect(store.control().circuitReason).toBeNull()
    expect(remote).not.toHaveBeenCalled()
    expect((await run('task', 'image_upload', { evidenceId: 'task-image' })).state).toBe('confirmed')
  })
  it('paces isolated service failures and opens a cooldown after five within 15 minutes', async () => {
    respond = () => { throw new ReleaseRemoteError('retry') }
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' }, 'k0')).rejects.toBeInstanceOf(
      ReleaseRemoteError,
    )
    expect(store.control()).toMatchObject({ circuitReason: null, cooldownUntil: 0 })
    respond = healthy
    expect((await run('other', 'image_upload', { evidenceId: 'other-image' })).state).toBe('confirmed')
    respond = () => { throw new ReleaseRemoteError('retry') }
    for (let i = 1; i < 5; i++)
      await expect(run('task', 'image_upload', { evidenceId: 'task-image' }, `k${i}`)).rejects.toBeInstanceOf(
        ReleaseRemoteError,
      )
    const control = restarted()
    expect(control.circuitReason).toBeNull()
    expect(control.cooldownUntil).toBeGreaterThan(Date.now())
    expect(control.recoveryRequired).toBe(1)
    const calls = remote.mock.calls.length
    await expect(run('other', 'merged_notice', { body: '已修正', evidenceIds: ['other-image'] })).rejects.toBeInstanceOf(
      ReleaseWait,
    )
    expect(remote.mock.calls.length).toBe(calls)
  })
})

describe('a circuit repair re-arms blocked effects without repeating any remote write', () => {
  const comments = new Map<string, string>()
  const requestCount = (kind: RemoteRequest['kind']) => remote.mock.calls.filter(([request]) => request.kind === kind).length
  function withComments(request: RemoteRequest) {
    if (request.kind === 'create_comment') comments.set(request.commentId, request.body)
    if (request.kind === 'comment') {
      const stored = comments.get(request.commentId)
      if (stored === undefined) return false
      if (stored !== request.body) throw new ReleaseRemoteError('blocked')
      return true
    }
    return healthy(request)
  }
  const row = (logicalKey: string) =>
    mocks.db
      .prepare('SELECT e.id,e.state,e.payload_hash,e.readback FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE l.task_id=? AND e.logical_key=?')
      .get('task', logicalKey) as { id: string; state: string; payload_hash: string; readback: string }
  function repairAndReactivate() {
    store.setMode(store.control().generation, 'shadow', 'pause-receipt')
    const calls = remote.mock.calls.length
    store.repairCircuit(store.control().generation, 'repair-receipt')
    store.setMode(store.control().generation, 'active', 'reactivation-receipt')
    // Re-arming itself sends nothing.
    expect(remote.mock.calls.length).toBe(calls)
  }
  beforeEach(() => comments.clear())

  it('a pre-dispatch auth failure resumes as a repair-bound safe retry of the same operation, sent once', async () => {
    respond = () => { throw authDenied() }
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(ReleaseRemoteError)
    const blocked = row('image_upload')
    expect(blocked.state).toBe('blocked')
    expect(JSON.parse(blocked.readback).blockedDispatch).toBe('none')
    // Without a repair nothing moves: the stage and the sweep both hold.
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(ReleaseWait)
    expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 0, confirmed: 0 })
    repairAndReactivate()
    const armed = row('image_upload')
    expect(armed).toMatchObject({ id: blocked.id, state: 'pending', payload_hash: blocked.payload_hash })
    expect(JSON.parse(armed.readback).safeRetry).toMatchObject({ kind: 'no_mutation_dispatched', repairReceipt: 'repair-receipt' })
    expect(store.control().recoveryRequired).toBe(1)
    respond = healthy
    const settled: string[] = []
    expect(await reconcileStoredReleaseEffects(() => {}, (taskId) => settled.push(taskId))).toEqual({ checked: 1, confirmed: 1 })
    expect(settled).toEqual(['task'])
    expect(row('image_upload')).toMatchObject({ id: blocked.id, state: 'confirmed' })
    expect(requestCount('allocate_upload')).toBe(1)
    // The resumed operation's own read was the half-open probe.
    expect(store.control()).toMatchObject({ circuitReason: null, recoveryRequired: 0 })
    // The stage asking again only reconciles the confirmed upload; it never uploads twice.
    expect((await run('task', 'image_upload', { evidenceId: 'task-image' })).state).toBe('confirmed')
    expect(requestCount('allocate_upload')).toBe(1)
  })

  it('reads back a possibly sent auth-blocked write after repair', async () => {
    respond = withComments
    expect((await run('task', 'image_upload', { evidenceId: 'task-image' })).state).toBe('confirmed')
    respond = request => {
      const result = withComments(request)
      if (request.kind === 'create_comment') throw authDenied()
      return result
    }
    await expect(run('task', 'merged_notice', { body: '已修正', evidenceIds: ['task-image'] }, 'merged')).rejects.toBeInstanceOf(
      ReleaseRemoteError,
    )
    const blocked = row('merged')
    expect(blocked.state).toBe('blocked')
    expect(JSON.parse(blocked.readback)).toMatchObject({ blockedDispatch: 'possible' })
    expect(store.control().circuitReason).toBe('auth:http_401')
    repairAndReactivate()
    expect(row('merged')).toMatchObject({ id: blocked.id, state: 'uncertain', payload_hash: blocked.payload_hash })
    respond = withComments
    expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 1, confirmed: 1 })
    expect(row('merged')).toMatchObject({ id: blocked.id, state: 'confirmed' })
    expect(requestCount('create_comment')).toBe(1)
    expect(comments.size).toBe(1)
  })

  const effectAudits = () =>
    (mocks.db.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE kind='effect-repair-resume' AND json_extract(payload,'$.scope')='effect'").get() as { n: number }).n

  it('a service-blocked read before any write resumes once through the scoped effect repair, with no circuit', async () => {
    respond = request => {
      if (request.kind === 'issue') throw new ReleaseRemoteError('blocked')
      return withComments(request)
    }
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(ReleaseRemoteError)
    const blocked = row('image_upload')
    expect(blocked.state).toBe('blocked')
    expect(JSON.parse(blocked.readback)).toMatchObject({ blockedDispatch: 'none' })
    expect(store.control().circuitReason).toBeNull()
    // The writer and the sweep both refuse it until a person records the repair.
    respond = withComments
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(ReleaseWait)
    expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 0, confirmed: 0 })
    // There is no circuit to repair; the whole-circuit repair is not the path.
    store.setMode(store.control().generation, 'shadow', 'pause-receipt')
    expect(() => store.repairCircuit(store.control().generation, 'repair-receipt')).toThrow(/沒有待修復/)
    store.setMode(store.control().generation, 'active', 'reactivation-receipt')
    const calls = remote.mock.calls.length
    expect(store.repairBlockedEffect(blocked.id, 'effect-repair-receipt')).toEqual({ effectId: blocked.id, state: 'pending', resume: 'safe_retry' })
    expect(remote.mock.calls.length).toBe(calls)
    expect(row('image_upload')).toMatchObject({ id: blocked.id, state: 'pending', payload_hash: blocked.payload_hash })
    expect(effectAudits()).toBe(1)
    expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 1, confirmed: 1 })
    expect(row('image_upload')).toMatchObject({ id: blocked.id, state: 'confirmed' })
    expect(requestCount('allocate_upload')).toBe(1)
    expect(requestCount('put')).toBe(1)
    // Repeated repair of a no-longer-blocked effect is refused, not re-run.
    expect(() => store.repairBlockedEffect(blocked.id, 'effect-repair-receipt')).toThrow(/找不到待修復/)
    expect(effectAudits()).toBe(1)
  })

  it('a service-blocked comment that may have been created is only read back after the scoped repair', async () => {
    respond = withComments
    expect((await run('task', 'image_upload', { evidenceId: 'task-image' })).state).toBe('confirmed')
    respond = request => {
      const result = withComments(request)
      if (request.kind === 'create_comment') throw new ReleaseRemoteError('uncertain')
      return result
    }
    await expect(run('task', 'merged_notice', { body: '已修正', evidenceIds: ['task-image'] }, 'merged')).rejects.toBeInstanceOf(ReleaseRemoteError)
    expect(row('merged').state).toBe('uncertain')
    // Someone edits the remote comment; the readback no longer matches, so the effect is held without a circuit.
    const [commentId, original] = [...comments.entries()][0]
    comments.set(commentId, 'edited by a person')
    respond = withComments
    // The paced readback comes due.
    mocks.db.prepare('UPDATE release_effects SET next_at=0 WHERE id=?').run(row('merged').id)
    expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 1, confirmed: 0 })
    const blocked = row('merged')
    expect(blocked.state).toBe('blocked')
    expect(JSON.parse(blocked.readback)).toMatchObject({ blockedDispatch: 'possible' })
    expect(store.control().circuitReason).toBeNull()
    // The person restores the comment and records the repair: the effect is read back, never re-created.
    comments.set(commentId, original)
    expect(store.repairBlockedEffect(blocked.id, 'effect-repair-receipt')).toMatchObject({ state: 'uncertain', resume: 'readback_first' })
    expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 1, confirmed: 1 })
    expect(row('merged')).toMatchObject({ id: blocked.id, state: 'confirmed', payload_hash: blocked.payload_hash })
    expect(requestCount('create_comment')).toBe(1)
    expect(comments.size).toBe(1)
  })

  it('the scoped effect repair is refused while a circuit is latched and for unknown or malformed ids', async () => {
    respond = request => {
      if (request.kind === 'issue') throw authDenied()
      return withComments(request)
    }
    await expect(run('task', 'image_upload', { evidenceId: 'task-image' })).rejects.toBeInstanceOf(ReleaseRemoteError)
    const blocked = row('image_upload')
    expect(store.control().circuitReason).toBe('auth:http_401')
    expect(() => store.repairBlockedEffect(blocked.id, 'effect-repair-receipt')).toThrow(/熔斷仍待修復/)
    expect(row('image_upload').state).toBe('blocked')
    for (const bad of ['', 'x'.repeat(161), 'bad id', 'missing-effect'])
      expect(() => store.repairBlockedEffect(bad, 'effect-repair-receipt')).toThrow(ValidationError)
    expect(() => store.repairBlockedEffect(blocked.id, '')).toThrow(ValidationError)
    expect(effectAudits()).toBe(0)
  })

  it('an unconfirmable possibly-sent write stays visibly held instead of being posted again', async () => {
    respond = withComments
    expect((await run('task', 'image_upload', { evidenceId: 'task-image' })).state).toBe('confirmed')
    respond = request => {
      if (request.kind === 'create_comment') throw authDenied()
      return withComments(request)
    }
    await expect(run('task', 'merged_notice', { body: '已修正', evidenceIds: ['task-image'] }, 'merged')).rejects.toBeInstanceOf(
      ReleaseRemoteError,
    )
    repairAndReactivate()
    respond = withComments
    // The comment never landed: readback cannot confirm it, so the effect waits; it is never re-created.
    expect(await reconcileStoredReleaseEffects(() => {}, () => {})).toEqual({ checked: 1, confirmed: 0 })
    await expect(run('task', 'merged_notice', { body: '已修正', evidenceIds: ['task-image'] }, 'merged')).rejects.toBeInstanceOf(Error)
    expect(row('merged').state).toBe('uncertain')
    expect(requestCount('create_comment')).toBe(1)
    expect(comments.size).toBe(0)
  })
})
