import {registerOwnerMetrics} from '../../atelier-owner-metrics/test/extension'
// @vitest-environment node
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { PROMPT_SCORING_FEATURE_ID } from '@atelier-main/prompt-score-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '@atelier-main/db/schema'

const mocks = vi.hoisted(() => ({
  orm: null as unknown as { $client: import('better-sqlite3').Database },
  quota: vi.fn(), output: vi.fn(), reset: vi.fn(), run: vi.fn(), pending: vi.fn(), state: vi.fn(), mentions: vi.fn(), seedDispatch: vi.fn(() => null), seedPrompts: vi.fn(() => null), pace: vi.fn(), seed: 0
}))
vi.mock('@atelier-main/lane-quota', async importOriginal => ({ ...await importOriginal<typeof import('@atelier-main/lane-quota')>(), currentLaneQuota: mocks.quota }))
vi.mock('@atelier-main/chat-run', async importOriginal => ({ ...await importOriginal<typeof import('@atelier-main/chat-run')>(), readChatRunOutput: mocks.output, readChatRunLimitReset: mocks.reset }))
vi.mock('@atelier-main/dispatch-owner', () => ({ DISPATCH_HANDLE: 'dispatch', seedDispatchOwner: mocks.seedDispatch, upgradeDispatchMetrics: vi.fn() }))
vi.mock('@atelier-main/prompts-owner', () => ({ PROMPTS_HANDLE: 'prompts', seedPromptsOwner: mocks.seedPrompts }))
vi.mock('@atelier-main/project-owners', async importOriginal => ({ ...await importOriginal<typeof import('@atelier-main/project-owners')>(), seedProjectOwners: vi.fn(() => []) }))
// The pace cause snapshot comes from the quota-policy extension.
vi.mock('@atelier-main/quota-policy-feature', async () => { const { quotaPolicy } = await import('../../atelier-quota-policy/rust/host.mjs'); return { quotaPolicyFeature: () => quotaPolicy } })
vi.mock('@atelier-main/quota-pace', async importOriginal => ({ ...await importOriginal<typeof import('@atelier-main/quota-pace')>(), activePaceAlarms: mocks.pace }))
vi.mock('@atelier-main/user-mood', () => ({ classifyUserMoods: vi.fn(async () => ({ requests: 0, classified: 0, failed: false })), userMoodDone: () => true }))
vi.mock('@atelier-main/db', () => ({ getDb: () => mocks.orm }))
vi.mock('@atelier-main/chat-turn', () => ({ runChatTurn: mocks.run, pendingChatMessages: mocks.pending }))
vi.mock('@atelier-main/workflow-read-model', () => ({ getTaskWorkflowState: mocks.state, getTaskWorkflowStatus: mocks.state }))
vi.mock('@atelier-main/owner-mentions', async importOriginal => ({ ...await importOriginal<typeof import('@atelier-main/owner-mentions')>(), processQueuedMentions: mocks.mentions, setMentionKicks: vi.fn() }))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
vi.mock('@atelier-main/work-ledger', () => ({ reconcileWorkLedger: vi.fn(async () => {}) }))
vi.mock('@atelier-main/task-persistence', () => ({
  insertTaskRow: (input: { title: string; notes?: string; projectId?: string | null }) => {
    const id = `task-${++mocks.seed}`
    mocks.orm.$client.prepare('INSERT INTO tasks (id, project_id, title, notes, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)').run(id, input.projectId ?? null, input.title, input.notes ?? null, 'in_progress')
    return { id, ...input }
  }
}))
// atelier-owner pulls in git-backed measurement code that the sweep never calls.
vi.mock('@atelier-main/measurement-commit', () => ({ measurementCommit: async () => null, measurementVersion: async () => ({ score: null, counter: null }), commitAt: async () => null, MEASUREMENT_PATHS: [] }))
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteOwnerWakeFailure } from '@atelier-main/owner-wake-settlement'
import { residentBusy, sweepOwners } from '@atelier-main/owners'
import { ownerAutomation } from '@atelier-main/owner-automation'
import { createOwnerAutomationHost } from '@atelier-main/owner-automation-host'
import { createOwnerLoop, PROMPTS_OWNER_ON_FILE, OWNER_ROTATE_AFTER_MESSAGES } from '../src/owners'
import { registerOwnerAutomation } from './extension'
import { finishOwnerRun, settleOrphanedOwnerRuns } from '@atelier-main/owner-runs'
import { ChatRunError } from '@atelier-main/chat-run'
import { readOwnerState, writeOwnerState } from '@atelier-main/atelier-owner-store'
import { unknownLaneQuota } from '@atelier-main/lane-quota-policy'
import { accountQuotaUntil, resetOwnerRunAdmission, OwnerRunLimited } from '@atelier-main/owner-run-admission'
import { ownersHandlers } from '@atelier-main/owners-handlers'
import { insertOwnerRow, type OwnerRow } from '@atelier-main/owners-store'
import { claimTaskRecovery, reconcileTaskRecoveries, taskRecoveries, RECOVERY_GRACE_MS, RECOVERY_RECHECK_MS } from '@atelier-main/task-recovery'
import { OWNER_PROJECT } from '@atelier-main/atelier-owner'

const HOUR = 3_600_000
let db: Database.Database, seq = 0

/** 12:00 UTC+8 on 2026-10-20 unless told otherwise. */
const at = (iso: string) => vi.setSystemTime(new Date(iso))

function addOwner(handle: string, over: Partial<OwnerRow> = {}): OwnerRow {
  const conversationId = `conv-${handle}`
  db.prepare('INSERT INTO conversations (id, title, runtime, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(conversationId, handle, 'claude')
  const row: OwnerRow = { id: `owner-${handle}`, handle, name: handle, persona: '', loop: `Loop of ${handle}`, projectId: null, conversationId, avatarId: null, kind: 'loop', scope: 'loop', status: 'active', createdAt: seq++, updatedAt: 0, ...over }
  insertOwnerRow(db, row)
  return row
}
function addTask(id: string, status = 'in_progress') {
  db.prepare('INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(id, `Title ${id}`, status)
}
const link = (ownerId: string, taskId: string, source = 'dispatch') => db.prepare('INSERT INTO owner_loop_tasks VALUES (?, ?, ?, 0)').run(ownerId, taskId, source)
const wakeRows = (ownerId: string) => db.prepare('SELECT date, reason FROM owner_wake_log WHERE owner_id=? ORDER BY at, rowid').all(ownerId) as Array<{ date: string; reason: string }>
const runRows = (ownerId: string) => db.prepare('SELECT kind, title, status, conversation_id AS conversationId FROM owner_runs WHERE owner_id=? ORDER BY started_at, rowid').all(ownerId) as Array<{ kind: string; title: string; status: string; conversationId: string }>
const turns = () => mocks.run.mock.calls.map(call => call[0] as { conversationId: string; content: string; internal: boolean; runtime: string; model: string })
function fillMessages(conversationId: string, count: number) {
  const insert = db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'assistant', 'x', ?)")
  for (let i = 0; i < count; i++) insert.run(`m-${conversationId}-${i}`, conversationId, i)
}

beforeEach(() => {
  registerOwnerMetrics();registerOwnerAutomation()
  vi.useFakeTimers({ now: new Date('2026-10-20T04:00:00Z') })
  vi.clearAllMocks(); resetOwnerRunAdmission(); seq = 0; mocks.seed = 0
  mocks.quota.mockReturnValue(unknownLaneQuota()); mocks.output.mockReturnValue(null); mocks.reset.mockReturnValue(null)
  db = migratedMemoryDb()
  // Owners of a project that is gone take no account, so the fixtures' project exists.
  db.prepare("INSERT INTO projects (id, name, created_at) VALUES ('p-project', 'Project', 0)").run()
  mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
  mocks.pending.mockReturnValue([])
  mocks.mentions.mockResolvedValue(undefined)
  mocks.pace.mockReturnValue([])
  mocks.state.mockReturnValue({ running: true, activeStages: [], parked: false, escalation: null, standaloneStep: null })
  mocks.run.mockImplementation((_input: unknown, onQueued?: (id: string) => void) => { onQueued?.(`q${++seq}-user`); return Promise.resolve({ conversationId: 'c', reply: 'ok', finalReply: 'ok' }) })
})
afterEach(() => { resetExtensionsForTest(); vi.useRealTimers(); db.close() })

it('creates @prompts only on an install that opted in', async () => {
  const data = mkdtempSync(join(tmpdir(), 'owners-prompts-'))
  vi.stubEnv('ATELIER_DATA', data)
  try {
    await sweepOwners()
    expect(mocks.seedPrompts).not.toHaveBeenCalled()
    writeFileSync(join(data, PROMPTS_OWNER_ON_FILE), '')
    await sweepOwners()
    expect(mocks.seedPrompts).toHaveBeenCalledOnce()
  } finally { vi.unstubAllEnvs(); rmSync(data, { recursive: true, force: true }) }
})

describe('blocked-task responsibility', () => {
  function cap() {
    addTask('capped')
    db.prepare("INSERT INTO task_node_visits(id,task_id,node_id,round,status,arrived_at,created_at,escalation) VALUES('cap-visit','capped','review',1,'active',0,0,?)")
      .run(JSON.stringify({ reason: 'revisit_cap', at: 1, message: 'cap' }))
    mocks.state.mockReturnValue({ running: false, activeStages: [], parked: true, escalation: { reason: 'revisit_cap' }, standaloneStep: null })
  }

  it.each([
  false
])('wakes for an explicitly assigned old cap and retains responsibility (project owner: %s)', async projectOwner => {
    at('2026-10-20T00:00:00Z') // before daily review
    const owner = addOwner('dispatch'); cap(); link(owner.id, 'capped')
    if (projectOwner) db.prepare('INSERT INTO project_owners (project_id, owner_id, created_at) VALUES (?, ?, 0)').run('p-project', owner.id)
    await sweepOwners()
    const first = taskRecoveries(db)[0]
    expect(first.ownerId).toBe(owner.id)
    // Ignore the ordinary task-update wake; recovery has its own persisted clock.
    await vi.waitFor(() => expect(runRows(owner.id).every(run => run.status !== 'running')).toBe(true))
    vi.setSystemTime(Date.now() + RECOVERY_GRACE_MS)
    await sweepOwners()
    await vi.waitFor(() => expect(taskRecoveries(db)[0].attempts).toBe(1))
    expect(turns().some(turn => turn.content.includes('task_recovery:') && turn.content.includes('cap-visit'))).toBe(true)
    expect(taskRecoveries(db)[0].resolvedAt).toBeNull()
    const attempt = taskRecoveries(db)[0].lastAttemptAt!
    vi.setSystemTime(attempt + RECOVERY_RECHECK_MS)
    await sweepOwners()
    await vi.waitFor(() => expect(taskRecoveries(db)[0].attempts).toBe(2))
    expect(db.prepare('SELECT count(*) AS n FROM task_node_visits').get()).toEqual({ n: 1 })
  })

  it('refuses operator takeover while the owner is running that episode', async () => {
    at('2026-10-20T00:00:00Z')
    const owner = addOwner('dispatch'); cap(); link(owner.id, 'capped')
    reconcileTaskRecoveries(db, Date.now() - RECOVERY_GRACE_MS)
    mocks.run.mockImplementation((_input: unknown, onQueued?: (id: string) => void) => {
      onQueued?.('owner-recovery-queued'); return new Promise(() => {})
    })
    await sweepOwners()
    expect(runRows(owner.id)[0]).toMatchObject({ kind: 'task_recovery', status: 'running' })
    expect(() => claimTaskRecovery(db, { taskId: 'capped', holder: 'Codex', token: 't', note: 'Repair' })).toThrow('正在接手')
    await sweepOwners()
    expect(runRows(owner.id)).toHaveLength(1)
  })

  it('does not wake a recovery while a separately claimed executor owns it', async () => {
    at('2026-10-20T00:00:00Z')
    const owner = addOwner('dispatch'); cap(); link(owner.id, 'capped')
    claimTaskRecovery(db, { taskId: 'capped', holder: 'Codex', token: 't', note: 'Repair', minutes: 60 })
    vi.setSystemTime(Date.now() + RECOVERY_GRACE_MS)
    await sweepOwners()
    expect(turns().some(turn => turn.content.includes('task_recovery:'))).toBe(false)
    expect(taskRecoveries(db)[0].takeover?.holder).toBe('Codex')
    expect(runRows(owner.id).filter(run => run.kind === 'task_recovery')).toHaveLength(0)
  })
})

describe('dispatch owner seeding', () => {
  it('is attempted on every sweep, and a failure does not stop the sweep', async () => {
    // Clearing the legacy project now lives inside seedDispatchOwner (mocked here): dispatch-owner.test.ts covers it.
    addOwner('dispatch', { projectId: OWNER_PROJECT.id })
    await sweepOwners()
    expect(mocks.seedDispatch).toHaveBeenCalledTimes(1)
    mocks.seedDispatch.mockImplementationOnce(() => { throw new Error('boom') })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(sweepOwners()).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledWith('[owners] seeding the dispatch owner failed:', expect.any(Error))
    error.mockRestore()
  })
})

describe('an owner with settings of its own', () => {
  it('waits for its own pinned account while another owner starts', async () => {
    const own = addOwner('own'); addOwner('plain')
    db.prepare("UPDATE owners SET vendor='codex', account_id='codex1' WHERE id=?").run(own.id)
    await sweepOwners()
    expect(runRows(own.id)).toEqual([])
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })
})

describe('daily review', () => {
  it('fires once per local day at or after 09:00 and not before', async () => {
    const owner = addOwner('shop')
    at('2026-10-20T00:59:00Z') // 08:59 local
    await sweepOwners()
    expect(mocks.run).not.toHaveBeenCalled()
    at('2026-10-20T01:00:00Z') // 09:00
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(turns()[0]).toMatchObject({ conversationId: runRows(owner.id)[0].conversationId, internal: true, runtime: 'claude', model: 'claude-opus-5-5' })
    expect(runRows(owner.id)).toMatchObject([{ kind: 'daily_review', title: '每日評估' }])
    expect(turns()[0].conversationId).not.toBe(owner.conversationId)
    expect(turns()[0].content).toMatch(/^\[owner wake · daily_review\]\ndaily_review: 2026-10-20/)
    at('2026-10-20T08:00:00Z')
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(wakeRows(owner.id)).toEqual([{ date: '2026-10-20', reason: 'daily_review' }])
    at('2026-10-21T01:00:00Z') // next local day
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(2)
  })

})

describe('project progress', () => {
  function project() {
    const owner = addOwner('project', { projectId: 'p-project' })
    db.prepare('INSERT INTO project_owners (project_id, owner_id, created_at) VALUES (?, ?, 0)').run('p-project', owner.id)
    addTask('root')
    db.prepare("UPDATE tasks SET project_id='p-project' WHERE id='root'").run()
    return owner
  }
  function signal(id: string) {
    db.prepare(`INSERT INTO project_progress_signals
      (id, project_id, root_task_id, kind, subject_id, evidence_version, detail_json, first_seen_at, last_seen_at)
      VALUES (?, 'p-project', 'root', 'conflict', 'pull', ?, '{"taskId":"root"}', 0, 0)`).run(id, id)
  }

  it('keeps project progress independent of legacy review markers', async () => {
    const owner = project()
    writeOwnerState(db, 'delivery-limits:p-project', { development: null, verification: null, monitorOnly: true })
    db.prepare("UPDATE owners SET loop='Observe workflowConvergence' WHERE id=?").run(owner.id)
    at('2026-10-20T01:00:00Z')
    await sweepOwners()
    expect(runRows(owner.id)).toEqual([])
    signal('batch')
    await sweepOwners()
    await vi.waitFor(() => expect(wakeRows(owner.id)).toMatchObject([{ reason: 'project_progress' }]))
  })

  it('delegates contributed owner scheduling and uses the host brief', async () => {
    const owner = project()
    const loop = createOwnerAutomationHost().loop
    let review = false
    Object.assign(loop, { extensionOwnerDue: (id: string) => id !== owner.id ? undefined : review
      ? { detail: 'Inspect the repeated stage', fingerprint: 'first' } : null })
    const custom = createOwnerLoop(loop)
    at('2026-10-20T01:00:00Z')
    await custom.sweepOwners(Date.now())
    expect(runRows(owner.id)).toEqual([])
    review = true
    await custom.sweepOwners(Date.now())
    await vi.waitFor(() => expect(wakeRows(owner.id)).toMatchObject([{ reason: 'daily_review' }]))
    expect(turns()[0]).toMatchObject({ internal: true, content: expect.stringContaining('Inspect the repeated stage') })
  })

  it('leaves old hosts quiet while still consuming ordinary state changes', async () => {
    const owner = project()
    const loop = createOwnerAutomationHost().loop
    Reflect.deleteProperty(loop, 'dueProjectProgress')
    Reflect.deleteProperty(loop, 'projectProgressBrief')
    addTask('ordinary', 'done')
    link(owner.id, 'ordinary')
    await createOwnerLoop(loop).sweepOwners(Date.now())
    expect(runRows(owner.id)).toEqual([])
    expect(readOwnerState(db, `owners-cursor:${owner.id}`)).toMatchObject({ states: { ordinary: 'done' } })
  })

  it('settles open signals once across concurrent sweeps and waits three hours for new evidence', async () => {
    const owner = project()
    await sweepOwners()
    expect(runRows(owner.id)).toEqual([])
    signal('first')
    const started = Date.now()
    await Promise.all([sweepOwners(), sweepOwners()])
    await vi.waitFor(() => expect(wakeRows(owner.id)).toMatchObject([{ reason: 'project_progress' }]))
    expect(db.prepare("SELECT state FROM project_progress_signals WHERE id='first'").get()).toEqual({ state: 'delivered' })
    signal('second')
    vi.setSystemTime(started + 3 * HOUR - 1)
    await sweepOwners()
    expect(runRows(owner.id)).toHaveLength(1)
    vi.setSystemTime(Date.now() + 1)
    await sweepOwners()
    await vi.waitFor(() => expect(runRows(owner.id)).toMatchObject([
      { kind: 'project_progress', status: 'done' }, { kind: 'project_progress', status: 'done' }
    ]))
  })

  it.each(['quiet hours', 'failure backoff'])('retains open signals during %s', async gate => {
    const owner = project()
    signal('pending')
    if (gate === 'quiet hours') at('2026-10-20T15:00:00Z')
    if (gate === 'failure backoff') noteOwnerWakeFailure(db, owner.id, Date.now())
    await sweepOwners()
    expect(runRows(owner.id)).toEqual([])
    expect(db.prepare('SELECT state FROM project_progress_signals').get()).toEqual({ state: 'open' })
    at('2026-10-21T03:00:00Z')
    await sweepOwners()
    expect(runRows(owner.id)).toMatchObject([{ kind: 'project_progress' }])
  })
})

describe('task wakes', () => {
  it.each(['unlink', 'archive', 'restart'])('services a concurrent %s between linked tasks and retries only live work', async change => {
    vi.stubEnv('ATELIER_COORDINATOR_MODE', 'active')
    vi.stubEnv('ATELIER_OWNER_QUOTA_GATE', 'off')
    try {
      at('2026-10-20T00:00:00Z')
      const owner = addOwner('shop')
      for (const id of ['first', 'second']) { addTask(id); link(owner.id, id) }
      const host = createOwnerAutomationHost().loop
      const reads: string[] = []
      let interrupted: Promise<void> | undefined
      const loop = createOwnerLoop({ ...host, ownerTaskState(_db, id) {
        reads.push(id)
        interrupted ??= nextTurn().then(() => {
          if (change === 'unlink') db.prepare('DELETE FROM owner_loop_tasks WHERE owner_id=? AND task_id=?').run(owner.id, id)
          else if (change === 'archive') db.prepare("UPDATE owners SET status='archived' WHERE id=?").run(owner.id)
          else {
            const image = db.serialize()
            db.close()
            db = new Database(image)
            mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
          }
        })
        return reads.length === 1 ? 'waiting' : 'active'
      } })
      await loop.sweepOwners(Date.now())
      await interrupted
      expect(reads).toHaveLength(change === 'restart' ? 1 : 2)
      expect(runRows(owner.id)).toEqual([])
      const cursor = readOwnerState<{ states: Record<string, string> }>(db, `owners-cursor:${owner.id}`)
      expect(cursor?.states).toEqual(change === 'unlink' ? { [reads[1]]: 'active' } : undefined)

      db.prepare("UPDATE owners SET status='active' WHERE id=?").run(owner.id)
      db.prepare("UPDATE tasks SET status='done'").run()
      const restarted = createOwnerLoop(host)
      await Promise.all([restarted.sweepOwners(Date.now()), restarted.sweepOwners(Date.now())])
      expect(runRows(owner.id)).toMatchObject([{ kind: 'task_update', status: 'done' }])
      expect(readOwnerState(db, `owners-cursor:${owner.id}`)).toMatchObject({
        states: change === 'unlink' ? { [reads[1]]: 'done' } : { first: 'done', second: 'done' }
      })
    } finally { vi.unstubAllEnvs() }
  })

  it.each(['done', 'canceled', 'failed', 'waiting'].flatMap(state =>
    [false, true].map(existingCursor => ({ state, existingCursor }))
  ))('consumes project task $state without waking (existing cursor: $existingCursor)', async ({ state, existingCursor }) => {
    const project = addOwner('project', { projectId: 'p-project' })
    const loop = addOwner('loop', { projectId: 'p-project' })
    db.prepare('INSERT INTO project_owners (project_id, owner_id, created_at) VALUES (?, ?, 0)').run('p-project', project.id)
    addTask('settled')
    for (const owner of [project, loop]) {
      link(owner.id, 'settled')
      db.prepare("INSERT INTO owner_wake_log (owner_id, date, reason, at) VALUES (?, '2026-10-20', 'daily_review', 0)").run(owner.id)
      if (existingCursor) writeOwnerState(db, `owners-cursor:${owner.id}`, { states: { settled: 'active' }, lastTaskWake: 1 })
    }
    if (state === 'done' || state === 'canceled') db.prepare('UPDATE tasks SET status=? WHERE id=?').run(state, 'settled')
    else mocks.state.mockReturnValue({ running: false, activeStages: [{ state: state === 'failed' ? 'failed' : 'waiting_user' }], parked: state === 'waiting', escalation: null, standaloneStep: null })

    await Promise.all([sweepOwners(), sweepOwners()])
    expect(runRows(project.id)).toEqual([])
    expect(wakeRows(project.id).filter(wake => wake.reason === 'task_update')).toEqual([])
    expect(runRows(loop.id)).toMatchObject([{ kind: 'task_update', status: 'done' }])
    expect(readOwnerState(db, `owners-cursor:${project.id}`)).toEqual({ states: { settled: state }, lastTaskWake: existingCursor ? 1 : 0 })

    // A reopened database retains consumption, even if task wakes are enabled again.
    const data = mkdtempSync(join(tmpdir(), 'owners-cursor-'))
    try {
      const persisted = join(data, 'owners.sqlite')
      db.prepare('VACUUM INTO ?').run(persisted)
      db.close()
      db = new Database(persisted)
      mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
      await sweepOwners()
      db.prepare('DELETE FROM project_owners WHERE owner_id=?').run(project.id)
      vi.setSystemTime(Date.now() + 4 * HOUR)
      await sweepOwners()
      expect(runRows(project.id)).toEqual([])
      expect(runRows(loop.id)).toHaveLength(1)
    } finally { rmSync(data, { recursive: true, force: true }) }
  })

  it('wakes for a linked task that settled, once, and coalesces to 3 hours', async () => {
    const owner = addOwner('shop')
    addTask('t1'); link(owner.id, 't1')
    await sweepOwners() // daily review; t1 is active
    mocks.run.mockClear()
    db.prepare("UPDATE tasks SET status='done' WHERE id='t1'").run()
    await sweepOwners()
    expect(turns()[0].content).toMatch(/^\[owner wake · task_update\]\ntask_update: t1 "Title t1" done/)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    addTask('t2'); link(owner.id, 't2'); db.prepare("UPDATE tasks SET status='canceled' WHERE id='t2'").run()
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1) // inside the 3 h window
    vi.setSystemTime(Date.now() + 3 * HOUR)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(2)
    expect(turns()[1].content).toContain('t2 "Title t2" canceled')
  })

})

describe('pace alarm wake', () => {
  const alarm = (since: number) => ({ key: 'codex:account-b:pace', providerId: 'codex', accountKey: 'account-b', since })
  const request = (id: string, taskId: string, tokens: number, depth = 0) => db.prepare(`INSERT INTO model_requests (id, runtime, at, home, lane, root_session_id, thread_id, depth,
    input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, task_id, stage_record_id, created_at)
    VALUES (?, 'codex', ?, 'h', 'codex2', 'root', ?, ?, ?, 0, 0, 0, 0, ?, 'record-1', 0)`).run(id, Date.now() - HOUR, `thread-${id}`, depth, tokens, taskId)

  it('prunes inactive pace cursors even when the same alarm is repeated', async () => {
    const dispatch = addOwner('dispatch'), now = Date.now()
    const key = `owners-quota-pace:${dispatch.id}`
    db.prepare("INSERT INTO owner_wake_log (owner_id, date, reason, at) VALUES (?, '2026-10-20', 'daily_review', 0)").run(dispatch.id)
    writeOwnerState(db, key, { episodes: { old: 1, [alarm(now).key]: now } })
    mocks.pace.mockReturnValue([alarm(now), alarm(now)])
    await sweepOwners()
    expect(readOwnerState(db, key)).toEqual({ episodes: { [alarm(now).key]: now } })
    expect(runRows(dispatch.id)).toEqual([])
  })

  it('wakes the cost-efficiency owner once per episode with the cause snapshot', async () => {
    const dispatch = addOwner('dispatch'), other = addOwner('shop')
    for (const owner of [dispatch, other]) db.prepare("INSERT INTO owner_wake_log (owner_id, date, reason, at) VALUES (?, '2026-10-20', 'daily_review', 0)").run(owner.id)
    addTask('t-burn')
    request('r1', 't-burn', 2_400_000); request('r2', 't-burn', 600_000, 1)
    mocks.pace.mockReturnValue([alarm(Date.now())])
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(runRows(dispatch.id)).toMatchObject([{ kind: 'quota_pace', title: '額度消耗過快' }])
    expect(runRows(other.id)).toEqual([])
    expect(turns()[0].content).toMatch(/^\[owner wake · quota_pace\]\nquota_pace: Pace alarm codex \(account account-b\)/)
    expect(turns()[0].content).toContain('- t-burn "Title t-burn" 3.0M, rework rounds 0')
    expect(turns()[0].content).toContain('Sub-agents per stage run: 1 runs, average 1.0, max 1')
    // The fixture rows carry no attribution, so the owner is told the token figures are partial.
    expect(turns()[0].content).toMatch(/Token ledger: 0% of session tokens attributed .*figures below are partial\./)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })

})

describe('prompt score wake', () => {
  beforeEach(() => {
    registerExtension({ id: 'prompt-scoring-fixture', version: '1.0.0', source: 'installed' },
      hooks => hooks.feature(PROMPT_SCORING_FEATURE_ID, () => ({ contractVersion:2,createPromptScoreService() {},instructionWriteReason(){return null} })))
  })

  const scoreRun = (id: string, finishedAt: number, score: number) => db.prepare(`INSERT INTO prompt_score_runs (id, trigger, scorer_version, date, scores_json, findings_json, started_at, finished_at)
    VALUES (?, 'daily', 'v1', '2026-10-20', ?, '[]', ?, ?)`).run(id, JSON.stringify({ duplication: 90, contradiction: 90, length: 90, clarity: 90, layering: 90, score }), finishedAt, finishedAt)
  const reviewed = (ownerId: string) => db.prepare("INSERT INTO owner_wake_log (owner_id, date, reason, at) VALUES (?, '2026-10-20', 'daily_review', 0)").run(ownerId)

  it('wakes @prompts once per new low-scoring run, coalesced like task updates, and not again while the score stays as low', async () => {
    const prompts = addOwner('prompts'), other = addOwner('shop')
    reviewed(prompts.id); reviewed(other.id)
    scoreRun('run-1', Date.now() - HOUR, 72)
    await sweepOwners()
    expect(runRows(prompts.id)).toMatchObject([{ kind: 'prompt_score', title: '指令分數' }])
    expect(runRows(other.id)).toEqual([])
    expect(turns()[0].content).toMatch(/^\[owner wake · prompt_score\]\nprompt_score: run run-1 \(daily\) score 72; score 72 < 80/)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    // A second low run within three hours waits to ride along with the next standalone wake.
    vi.setSystemTime(Date.now() + HOUR)
    scoreRun('run-2', Date.now(), 70)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 3 * HOUR)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(2)
    // The same low score again is no news; a lower one is.
    for (const [id, score, runs] of [['run-3', 70, 2], ['run-4', 71, 2], ['run-5', 69, 3]] as const) {
      vi.setSystemTime(Date.now() + 3 * HOUR)
      scoreRun(id, Date.now(), score)
      await sweepOwners()
      expect(mocks.run, id).toHaveBeenCalledTimes(runs)
    }
  })

})

describe('no daily count', () => {
  const seedWakes = (ownerId: string, count: number) => { for (let i = 0; i < count; i++) db.prepare("INSERT INTO owner_wake_log (owner_id, date, reason, at) VALUES (?, '2026-10-20', 'task_update', ?)").run(ownerId, 1000 + i) }

  it('runs a wake with something new after many the same day, and nothing without news', async () => {
    const owner = addOwner('shop')
    seedWakes(owner.id, 12)
    await sweepOwners()
    expect(runRows(owner.id)).toMatchObject([{ kind: 'daily_review' }])
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(Date.now() + 20 * 60_000)
      await sweepOwners()
    }
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })

  it('retries a run that keeps failing ever less often', async () => {
    const owner = addOwner('shop'), started: number[] = []
    mocks.run.mockImplementation(() => { started.push(Date.now()); return Promise.reject(new Error('CLI failed')) })
    for (let minute = 0; minute < 11 * 60; minute += 5) {
      await sweepOwners()
      await vi.waitFor(() => expect(runRows(owner.id).some(run => run.status === 'running')).toBe(false))
      vi.setSystemTime(Date.now() + 5 * 60_000)
    }
    const waits = started.slice(1).map((time, i) => time - started[i])
    expect(waits.length).toBeGreaterThan(3)
    expect(waits.length).toBeLessThan(8)
    expect(waits).toEqual([...waits].sort((a, b) => a - b))
  })

  it('lets owners.wake through without logging it as an automatic wake', async () => {
    const owner = addOwner('shop')
    seedWakes(owner.id, 12)
    await expect(ownersHandlers['owners.wake']({ ownerId: owner.id, note: 'look now' } as never)).resolves.toEqual({ accepted: true })
    expect(turns()[0].content).toMatch(/^\[owner wake · manual\]\nNote from the user: look now/)
    expect(wakeRows(owner.id).at(-1)).toEqual({ date: '2026-10-20', reason: 'manual' })
  })

})

describe('busy owner', () => {

  it('treats any running automatic run as busy, so a combined run is never joined by a second one', async () => {
    const owner = addOwner('shop')
    db.prepare("INSERT INTO conversations (id, title, runtime, created_at, updated_at) VALUES ('c', 'run', 'claude', 0, 0)").run()
    db.prepare("INSERT INTO owner_runs (id, owner_id, conversation_id, kind, title, status, started_at) VALUES ('r', ?, 'c', 'task_update', '任務更新', 'running', 1)").run(owner.id)
    db.prepare("INSERT INTO chat_turns (id, conversation_id, host, runtime, started_at, user_message_id, draft_message_id) VALUES ('t', 'c', 'h', 'claude', 1, 'u', 'd')").run()
    await sweepOwners() // the daily review is due, but a task_update run is still going
    expect(mocks.run).not.toHaveBeenCalled()
    // A manual wake is not blocked by an automatic run.
    await expect(ownersHandlers['owners.wake']({ ownerId: owner.id } as never)).resolves.toEqual({ accepted: true })
  })

  it("wakes while the user's dialogue has a live turn: the dialogue never blocks a run", async () => {
    const owner = addOwner('shop')
    db.prepare("INSERT INTO chat_turns (id, conversation_id, host, runtime, started_at, user_message_id, draft_message_id) VALUES ('turn1', ?, 'h', 'claude', 1, 'u', 'd')").run(owner.conversationId)
    expect(residentBusy(db, owner.conversationId)).toBe(true)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(turns()[0].conversationId).not.toBe(owner.conversationId)
  })
})

describe('mention restart recovery through the service sweep', () => {
  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('@atelier-main/owner-mentions')>('@atelier-main/owner-mentions')
    mocks.mentions.mockImplementation(actual.processQueuedMentions)
    at('2026-10-20T00:00:00Z') // No automatic wake is due.
  })

  async function recoveredMention(handle: string, outcome: 'done' | 'failed' | 'running' | 'expired' = 'done') {
    const owner = addOwner(handle)
    const { recordOwnerMentions } = await vi.importActual<typeof import('@atelier-main/owner-mentions')>('@atelier-main/owner-mentions')
    const source = `source-${handle}`, run = `run-${handle}`, root = `root-${handle}`, child = `child-${handle}`, now = Date.now()
    db.prepare("INSERT INTO conversations (id, title, runtime, created_at, updated_at) VALUES (?, 'Source', 'claude', ?, ?), (?, 'Run', 'claude', ?, ?)").run(source, now, now, run, now, now)
    const [mention] = recordOwnerMentions(db, { sourceKind: 'chat', sourceId: source, sourceMessageId: `user-${handle}`, content: `@${handle}`, author: { kind: 'user' } } as Parameters<typeof recordOwnerMentions>[1])
    db.prepare("UPDATE owner_mentions SET status='thinking', resident_turn_id=? WHERE id=?").run(root, mention.id)
    db.prepare("INSERT INTO owner_past_conversations (owner_id, conversation_id, retired_at, purpose) VALUES (?, ?, ?, 'run')").run(owner.id, run, now)
    db.prepare("INSERT INTO owner_runs (id, owner_id, conversation_id, kind, title, status, mention_id, started_at) VALUES (?, ?, ?, 'mention', 'Mention', 'running', ?, ?)").run(run, owner.id, run, mention.id, now)
    db.prepare("INSERT INTO chat_turns (id, conversation_id, host, runtime, draft_message_id, started_at, completed_at, interrupted_at, interrupt_reason) VALUES (?, ?, 'daemon', 'claude', ?, ?, ?, ?, 'daemon_update')")
      .run(root, run, `draft-${root}`, now, now, outcome === 'expired' ? now - 86_400_001 : now)
    if (outcome !== 'expired') {
      db.prepare("INSERT INTO chat_turns (id, conversation_id, host, runtime, draft_message_id, started_at, completed_at, interrupted_at, interrupt_reason, continuation_of) VALUES (?, ?, 'daemon', 'claude', ?, ?, ?, ?, ?, ?)")
        .run(child, run, `draft-${child}`, now + 1, outcome === 'running' ? null : now + 2, outcome === 'failed' ? now + 2 : null, outcome === 'failed' ? 'daemon_update' : null, root)
      db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'assistant', 'Final continued answer', ?)").run(`draft-${child}`, run, now + 1)
      db.prepare("INSERT INTO token_usage_events (id, source, source_id, ref_id, status, started_at, created_at, updated_at) VALUES (?, 'chat', ?, ?, 'recorded', ?, ?, ?)").run(`usage-${handle}`, run, `draft-${child}`, now, now, now)
    }
    db.prepare('UPDATE conversations SET rail_state=?, rail_turn_id=? WHERE id=?').run(outcome === 'failed' ? 'failed' : 'waiting', outcome === 'expired' ? root : child, run)
    return { owner, mention, run, source, child }
  }
  const mentionState = (id: string) => db.prepare('SELECT status, error FROM owner_mentions WHERE id=?').get(id)
  const replies = (source: string) => db.prepare('SELECT content, author_owner_id AS ownerId FROM messages WHERE conversation_id=? AND author_owner_id IS NOT NULL').all(source)

  it.each([
  'archived'
] as const)('posts a persisted continuation after restart for an %s owner exactly once', async status => {
    const { owner, mention, run, source } = await recoveredMention('recovered')
    db.prepare('UPDATE owners SET status=? WHERE id=?').run(status, owner.id)
    // No original waiter or continuation hook survived the restart.
    await sweepOwners()
    await sweepOwners()
    expect(db.prepare('SELECT status FROM owner_runs WHERE id=?').get(run)).toEqual({ status: 'done' })
    expect(mentionState(mention.id)).toEqual({ status: 'replied', error: null })
    expect(replies(source)).toEqual([{ content: 'Final continued answer', ownerId: owner.id }])
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('retains an admitted continuation after archive, then delivers when it finishes', async () => {
    const { owner, mention, run, child, source } = await recoveredMention('ongoing', 'running')
    db.prepare("UPDATE owners SET status='archived' WHERE id=?").run(owner.id)
    await sweepOwners()
    expect(mentionState(mention.id)).toEqual({ status: 'thinking', error: null })
    expect(db.prepare('SELECT status FROM owner_runs WHERE id=?').get(run)).toEqual({ status: 'running' })
    expect(replies(source)).toEqual([])
    db.prepare('UPDATE chat_turns SET completed_at=? WHERE id=?').run(Date.now() + 2, child)
    await sweepOwners()
    expect(mentionState(mention.id)).toEqual({ status: 'replied', error: null })
    expect(replies(source)).toHaveLength(1)
    expect(mocks.run).not.toHaveBeenCalled()
  })

})

describe('rotation and a busy resident', () => {
  it('does not retire a long chat while it is running or has queued messages', async () => {
    const owner = addOwner('shop')
    fillMessages(owner.conversationId, OWNER_ROTATE_AFTER_MESSAGES + 1)
    mocks.pending.mockReturnValue([{}])
    await sweepOwners()
    expect(db.prepare('SELECT conversation_id AS id FROM owners WHERE id=?').get(owner.id)).toEqual({ id: owner.conversationId })
    expect(db.prepare("SELECT count(*) AS n FROM owner_chats WHERE archived_at IS NOT NULL").get()).toEqual({ n: 0 })
    mocks.pending.mockReturnValue([])
    await sweepOwners()
    expect(db.prepare("SELECT count(*) AS n FROM owner_chats WHERE archived_at IS NOT NULL").get()).toEqual({ n: 1 })
  })
})

describe('mentions hook and isolation', () => {

  it('starts mentions for the Atelier Owner too and never waits for them', async () => {
    addOwner('atelier', { id: 'atelier', kind: 'atelier' })
    mocks.mentions.mockReturnValue(new Promise(() => {}))
    await sweepOwners()
    expect(mocks.mentions).toHaveBeenCalledWith(expect.objectContaining({ id: 'atelier' }), expect.any(Number))
  })

})

describe('durable wake settlement', () => {
  const pendingKey = (id: string) => `owners-wake-pending:${id}`
  const failureRow = (ownerId: string) => db.prepare('SELECT status, error, error_code AS code, retry_at AS retryAt FROM owner_runs WHERE owner_id=? ORDER BY rowid DESC LIMIT 1').get(ownerId)
  const form = (id: string) => db.prepare("INSERT INTO agent_interactions (id,request_key,scope_kind,scope_id,scope_version,title,html,status,created_at,updated_at) VALUES (?,?,'workflow-stage','s','v','待處理表單','<form/>','pending',?,?)").run(id, id, Date.now() - 3 * HOUR, Date.now() - 3 * HOUR)
  const mood = () => {
    db.prepare("INSERT INTO conversations (id,title,created_at,updated_at) VALUES ('user-source','Chat',0,0)").run()
    db.prepare("INSERT INTO messages (id,conversation_id,role,content,created_at) VALUES ('annoyed','user-source','user','又沒處理',?)").run(Date.now() - 1000)
    db.prepare("INSERT INTO user_message_moods (source,source_id,occurred_at,mood,classified_at) VALUES ('message','annoyed',?,'annoyed',?)").run(Date.now() - 1000, Date.now())
  }

  it('keeps every wake item on a 429, gates all owners, and delivers the same items after reset', async () => {
    const owner = addOwner('coach', { scope: 'user' }), started = Date.now(), reset = started + 2 * HOUR
    addTask('settled', 'done'); link(owner.id, 'settled'); form('waiting'); mood()
    mocks.run.mockImplementationOnce((_input: unknown, queued?: (id: string) => void) => {
      queued?.('quota-user')
      return Promise.resolve({ conversationId: 'c', reply: "You've hit your monthly spend limit", failure: { code: 'rate_limit_error', message: "You've hit your monthly spend limit", resetsAt: reset } })
    })
    await sweepOwners()
    expect(failureRow(owner.id)).toMatchObject({ status: 'failed', code: 'claude_quota', retryAt: reset, error: 'Claude 額度已用完，10/20 14:00 後恢復' })
    expect(wakeRows(owner.id)).toEqual([])
    for (const key of [`owners-cursor:${owner.id}`, `owners-user-waits:${owner.id}`, `owners-user-mood:${owner.id}`, pendingKey(owner.id)]) expect(readOwnerState(db, key)).toBeNull()
    const second = addOwner('release')
    await sweepOwners(); vi.setSystemTime(reset - 1); await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(wakeRows(second.id)).toEqual([])
    vi.setSystemTime(reset); await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(3)
    const retried = turns()[1].content
    for (const reason of ['daily_review: 2026-10-20', 'task_update: settled', 'user_waiting: form:waiting', 'user_mood: message:annoyed']) expect(retried).toContain(reason)
    expect(readOwnerState(db, `owners-cursor:${owner.id}`)).toEqual({ states: { settled: 'done' }, lastTaskWake: reset })
    expect(readOwnerState(db, `owners-user-waits:${owner.id}`)).toEqual({ keys: { 'form:waiting': reset }, lastWake: reset })
    expect(readOwnerState(db, `owners-user-mood:${owner.id}`)).toEqual({ moodAt: started, lastWake: reset })
    expect(wakeRows(owner.id).map(row => row.reason)).toEqual(['daily_review', 'task_update', 'user_waiting', 'user_mood'])
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(3)
  })

  it.each([
  { knownReset: true, expired: false },
  { knownReset: false, expired: true }
])('recovers pending wake quota waits from the original failure time: %j', async ({ knownReset, expired }) => {
    const owner = addOwner('coach', { scope: 'user' }), started = Date.now(), observedAt = started + 1000
    const reset = observedAt + HOUR, deadline = knownReset ? reset : observedAt + 15 * 60_000
    addTask('settled', 'done'); link(owner.id, 'settled'); form('waiting'); mood()
    // Three real earlier wakes leave one slot; a known-reset failure must not consume it.
    if (knownReset) for (let i = 0; i < 3; i++) {
      db.prepare("INSERT INTO owner_wake_log (owner_id,date,reason,at) VALUES (?,'2026-10-20','task_update',?)").run(owner.id, i)
    }
    db.prepare("INSERT INTO conversations (id,title,runtime,created_at,updated_at) VALUES ('recovered-chat','Wake','claude',?,?)").run(started, started)
    db.prepare("INSERT INTO owner_runs (id,owner_id,conversation_id,kind,title,status,started_at) VALUES ('recovered-wake',?,'recovered-chat','user_waiting','Waiting','running',?)").run(owner.id, started)
    db.prepare("INSERT INTO chat_turns (id,conversation_id,runtime,draft_message_id,started_at,completed_at,internal) VALUES ('recovered-turn','recovered-chat','claude','recovered-draft',?,?,1)").run(started, observedAt)
    writeOwnerState(db, pendingKey(owner.id), { runId: 'recovered-wake', at: started,
      reasons: ['daily_review', 'task_update', 'user_waiting', 'user_mood'],
      commits: [{ reason: 'daily_review' }, { reason: 'task_update', states: { settled: 'done' } }, { reason: 'user_waiting', keys: ['form:waiting'] }, { reason: 'user_mood', moodAt: started }] })
    const failure = { code: 'rate_limit_error', message: "You've hit your monthly spend limit", ...(knownReset ? { resetsAt: reset } : {}) }
    mocks.output.mockReturnValue({ completed: true, failure }); mocks.reset.mockReturnValue(knownReset ? reset : null)
    const recoveredAt = expired ? deadline + 60_000 : observedAt + 60_000
    vi.setSystemTime(recoveredAt)
    settleOrphanedOwnerRuns(db, owner.id, recoveredAt)
    ownerAutomation()!.settleOwnerWake(db, owner.id, recoveredAt)
    expect(failureRow(owner.id)).toMatchObject({ status: 'failed', code: 'claude_quota', retryAt: knownReset ? reset : null })
    expect(db.prepare("SELECT finished_at AS at FROM owner_runs WHERE id='recovered-wake'").get()).toEqual({ at: observedAt })
    expect(accountQuotaUntil(db, 'claude', recoveredAt)).toBe(expired ? null : deadline)
    expect(readOwnerState(db, `owners-failure:${owner.id}`)).toBe(knownReset ? null : observedAt)
    for (const key of [`owners-cursor:${owner.id}`, `owners-user-waits:${owner.id}`, `owners-user-mood:${owner.id}`, pendingKey(owner.id)]) expect(readOwnerState(db, key)).toBeNull()
    expect(wakeRows(owner.id).filter(row => row.reason === 'failed')).toHaveLength(knownReset ? 0 : 1)
    mocks.output.mockReturnValue(null); mocks.reset.mockReturnValue(null)
    if (!expired) {
      await sweepOwners(); vi.setSystemTime(deadline - 1); await sweepOwners()
      expect(mocks.run).not.toHaveBeenCalled()
      vi.setSystemTime(deadline)
    }
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    for (const reason of ['daily_review: 2026-10-20', 'task_update: settled', 'user_waiting: form:waiting', 'user_mood: message:annoyed']) expect(turns()[0].content).toContain(reason)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(readOwnerState(db, `owners-user-waits:${owner.id}`)).toEqual({ keys: { 'form:waiting': Date.now() }, lastWake: Date.now() })
    expect(readOwnerState(db, `owners-failure:${owner.id}`)).toBeNull()
  })

  it.each([true, false].flatMap(knownReset => ['returned', 'thrown'].map(outcome => ({ knownReset, outcome }))))(
    'does not renew a quota wait when its live callback arrives late (known reset=$knownReset, $outcome)', async ({ knownReset, outcome }) => {
      const owner = addOwner('delayed-quota', { scope: 'user' }), started = Date.now(), observedAt = started + 1000
      const reset = observedAt + HOUR, deadline = knownReset ? reset : observedAt + 15 * 60_000
      addTask('settled', 'done'); link(owner.id, 'settled'); form('waiting'); mood()
      let complete!: (value: unknown) => void, reject!: (reason: unknown) => void
      mocks.run.mockImplementationOnce((input: { conversationId: string }, queued?: (id: string) => void) => {
        db.prepare("INSERT INTO chat_turns (id,conversation_id,runtime,draft_message_id,started_at,completed_at,internal) VALUES ('delayed-quota-turn',?,'claude','delayed-quota-draft',?,?,1)")
          .run(input.conversationId, started, observedAt)
        queued?.('delayed-quota-turn-user')
        return new Promise((resolve, fail) => { complete = resolve; reject = fail })
      })
      await sweepOwners()
      expect(runRows(owner.id)[0].status).toBe('running')
      expect(readOwnerState(db, pendingKey(owner.id))).not.toBeNull()
      vi.setSystemTime(deadline + 60_000)
      const message = "You've hit your monthly spend limit", code = 'rate_limit_error'
      if (outcome === 'returned') complete({ conversationId: 'c', reply: message,
        failure: { code, message, ...(knownReset ? { resetsAt: reset } : {}) } })
      else reject(new ChatRunError(message, code, knownReset ? reset : null))
      await settlePromises()
      expect(failureRow(owner.id)).toMatchObject({ status: 'failed', code: 'claude_quota', retryAt: knownReset ? reset : null })
      expect(db.prepare("SELECT finished_at AS at FROM owner_runs WHERE owner_id=?").get(owner.id)).toEqual({ at: observedAt })
      expect(accountQuotaUntil(db, 'claude')).toBeNull()
      expect(readOwnerState(db, `owners-failure:${owner.id}`)).toBe(knownReset ? null : observedAt)
      for (const key of [`owners-cursor:${owner.id}`, `owners-user-waits:${owner.id}`, `owners-user-mood:${owner.id}`, pendingKey(owner.id)]) expect(readOwnerState(db, key)).toBeNull()
      expect(wakeRows(owner.id).map(row => row.reason)).toEqual(knownReset ? [] : ['failed'])
      mocks.output.mockReturnValue(null); mocks.reset.mockReturnValue(null)
      await sweepOwners(); await settlePromises()
      expect(mocks.run).toHaveBeenCalledTimes(2)
      for (const reason of ['daily_review: 2026-10-20', 'task_update: settled', 'user_waiting: form:waiting', 'user_mood: message:annoyed']) expect(turns()[1].content).toContain(reason)
      expect(readOwnerState(db, `owners-user-waits:${owner.id}`)).toEqual({ keys: { 'form:waiting': Date.now() }, lastWake: Date.now() })
      expect(readOwnerState(db, `owners-failure:${owner.id}`)).toBeNull()
    })

  it.each([true, false])('recovers a completed pending wake on the sweep with extension installed=%s', async installed => {
    const owner = addOwner('durable'), started = Date.now()
    mocks.run.mockImplementation((_input: unknown, queued?: (id: string) => void) => { queued?.('durable-user'); return new Promise(() => {}) })
    await sweepOwners()
    const pending = readOwnerState<{ runId: string }>(db, pendingKey(owner.id))!
    expect(wakeRows(owner.id)).toEqual([])
    // Simulate a run persisted by a previous process, without its in-memory waiter.
    db.prepare("UPDATE owner_runs SET status='done',finished_at=? WHERE id=?").run(started + 1, pending.runId)
    if (!installed) resetExtensionsForTest()
    // Archived owners still finish their already accepted wake; no replacement wake is started.
    db.prepare("UPDATE owners SET status='archived' WHERE id=?").run(owner.id)
    vi.setSystemTime(started + HOUR)
    await sweepOwners(); await sweepOwners()
    expect(readOwnerState(db, pendingKey(owner.id))).toBeNull()
    expect(wakeRows(owner.id)).toEqual([{ date: '2026-10-20', reason: 'daily_review' }])
    expect(db.prepare('SELECT at FROM owner_wake_log WHERE owner_id=?').get(owner.id)).toEqual({ at: started })
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })

  it('merges deferred commits with current cursors and ignores a stale waiter', async () => {
    const owner = addOwner('merge'), started = Date.now()
    mocks.run.mockImplementation((_input: unknown, queued?: (id: string) => void) => { queued?.('merge-user'); return new Promise(() => {}) })
    addTask('settled', 'done'); link(owner.id, 'settled')
    await sweepOwners()
    const pending = readOwnerState<{ runId: string; commits: unknown[] }>(db, pendingKey(owner.id))!
    pending.commits.push({ reason: 'user_waiting', keys: ['form:old'] }, { reason: 'user_mood', moodAt: started })
    writeOwnerState(db, pendingKey(owner.id), pending)
    writeOwnerState(db, `owners-cursor:${owner.id}`, { states: { newer: 'active' }, lastTaskWake: 0 })
    writeOwnerState(db, `owners-user-waits:${owner.id}`, { keys: { 'form:new': started + 1 }, lastWake: 0 })
    writeOwnerState(db, `owners-user-mood:${owner.id}`, { moodAt: started + 1, lastWake: 0 })
    ownerAutomation()!.settleOwnerWake(db, owner.id, Date.now(), 'stale-run')
    expect(readOwnerState(db, pendingKey(owner.id))).not.toBeNull()
    finishOwnerRun(db, pending.runId, 'done')
    ownerAutomation()!.settleOwnerWake(db, owner.id)
    expect(readOwnerState(db, `owners-cursor:${owner.id}`)).toEqual({ states: { newer: 'active', settled: 'done' }, lastTaskWake: started })
    expect(readOwnerState(db, `owners-user-waits:${owner.id}`)).toEqual({ keys: { 'form:new': started + 1, 'form:old': started }, lastWake: started })
    expect(readOwnerState(db, `owners-user-mood:${owner.id}`)).toEqual({ moodAt: started + 1, lastWake: started })
    ownerAutomation()!.settleOwnerWake(db, owner.id)
    expect(wakeRows(owner.id)).toHaveLength(2)
  })

  it('does not start a second automatic wake while the first accepted turn is pending', async () => {
    const owner = addOwner('one-at-a-time')
    mocks.run.mockImplementation((_input: unknown, queued?: (id: string) => void) => { queued?.('pending-user'); return new Promise(() => {}) })
    await Promise.all([sweepOwners(), sweepOwners()])
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(readOwnerState(db, pendingKey(owner.id))).not.toBeNull()
    expect(wakeRows(owner.id)).toEqual([])
  })
})

describe('User owner wakes', () => {
  function coach() {
    const owner = addOwner('coach', { scope: 'user' })
    db.prepare("INSERT INTO owner_wake_log (owner_id, date, reason, at) VALUES (?, '2026-10-20', 'daily_review', 0)").run(owner.id)
    return owner
  }
  function form(id: string, start: number, taskId: string | null = null) {
    db.prepare("INSERT INTO agent_interactions (id,request_key,scope_kind,scope_id,scope_version,task_id,title,html,status,created_at,updated_at) VALUES (?,?,'workflow-stage','s','v',?,'待處理表單','<form/>','pending',?,?)").run(id, id, taskId, start, start)
  }
  function mood(id: string, feeling: 'upset' | 'annoyed') {
    db.prepare('INSERT OR IGNORE INTO conversations (id,title,created_at,updated_at) VALUES (?, ?, 0, 0)').run('plain-user', 'Chat')
    db.prepare("INSERT INTO messages (id,conversation_id,role,content,created_at) VALUES (?,'plain-user','user','為什麼又沒處理',?)").run(id, Date.now() - 1000)
    db.prepare("INSERT INTO user_message_moods (source,source_id,occurred_at,mood,classified_at) VALUES ('message',?,?,?,?)").run(id, Date.now() - 1000, feeling, Date.now())
  }
  it('waits exactly two waking hours, records delivered keys and coalesces new waits', async () => {
    const owner = coach()
    form('a', Date.now() - 2 * HOUR + 1)
    await sweepOwners(); expect(mocks.run).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 1)
    await sweepOwners(); expect(turns()[0].content).toContain('user_waiting: form:a')
    expect(turns()[0].content).toContain('User 2026-10-20 so far: score')
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(1)
    form('b', Date.now() - 2 * HOUR)
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 3 * HOUR)
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(2)
    expect(turns()[1].content).toContain('form:b'); expect(turns()[1].content).not.toContain('form:a')
    expect(wakeRows(owner.id).filter(item => item.reason === 'user_waiting')).toHaveLength(2)
  })
  it('quiet hours defer standalone waits, but an existing task wake carries them', async () => {
    const owner = coach()
    at('2026-10-20T15:00:00Z') // 23:00
    form('night', Date.now() - 3 * HOUR)
    await sweepOwners(); expect(mocks.run).not.toHaveBeenCalled()
    addTask('settled', 'done'); link(owner.id, 'settled')
    await sweepOwners()
    expect(turns()[0].content).toContain('user_waiting: form:night')
    expect(turns()[0].content).toContain('task_update:')
  })
  it('upset wakes alone, annoyed rides along, and mood wakes coalesce for three hours', async () => {
    coach(); mood('annoyed', 'annoyed')
    await sweepOwners(); expect(mocks.run).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 1000); mood('upset', 'upset')
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(turns()[0].content).toContain('message:annoyed conversation plain-user annoyed')
    expect(turns()[0].content).toContain('message:upset conversation plain-user upset')
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 1000); mood('later', 'upset')
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 3 * HOUR)
    await sweepOwners(); expect(mocks.run).toHaveBeenCalledTimes(2)
    expect(turns()[1].content).toContain('message:later')
    expect(turns()[1].content).not.toContain('message:annoyed')
  })
})

/** Let startOwnerRun's finished/settlement promise chain complete. */
const settlePromises = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

describe('quota-safe wake bookkeeping', () => {
  it('does not log a wake or ordinary backoff when quota rejection wins the accept race', async () => {
    const owner = addOwner('early-quota'), reset = Date.now() + HOUR
    mocks.run.mockRejectedValueOnce(new OwnerRunLimited(reset + 2 * 60_000, reset, 'Claude 額度已用完，重設後自動重試'))
    await sweepOwners()
    expect(wakeRows(owner.id)).toEqual([])
    expect(readOwnerState(db, `owners-failure:${owner.id}`)).toBeNull()
    expect(db.prepare('SELECT retry_at AS retryAt FROM owner_runs WHERE owner_id=?').get(owner.id)).toEqual({ retryAt: reset })
  })

  it('does not log a quota-gated review and starts it after reset, even with a stale sample', async () => {
    const owner = addOwner('gated-review'), reset = Date.now() + HOUR
    const quota = unknownLaneQuota()
    quota.claude = { ...quota.claude, state: 'over_cap', usedPercent: 95, resetAtMs: reset }
    mocks.quota.mockReturnValue(quota)
    await sweepOwners(); await sweepOwners()
    expect(mocks.run).not.toHaveBeenCalled()
    expect(wakeRows(owner.id)).toEqual([])
    expect(runRows(owner.id)).toEqual([])
    vi.setSystemTime(reset + 2 * 60_000)
    await sweepOwners()
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })

  it('treats legacy wake rows as done and serializes concurrent daily-review sweeps', async () => {
    const legacy = addOwner('legacy-review')
    db.prepare("INSERT INTO owner_wake_log (owner_id,date,reason,at) VALUES (?,'2026-10-20','daily_review',0)").run(legacy.id)
    const owner = addOwner('concurrent-review')
    await Promise.all([sweepOwners(), sweepOwners()])
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(runRows(legacy.id)).toEqual([])
    expect(wakeRows(owner.id)).toHaveLength(1)
  })

  it.each([
  true
])('lets a manual wake bypass a quota hold without advancing automatic cursors (project owner: %s)', async projectOwner => {
    const owner = addOwner('manual-quota')
    if (projectOwner) db.prepare('INSERT INTO project_owners (project_id, owner_id, created_at) VALUES (?, ?, 0)').run('p-project', owner.id)
    const quota = unknownLaneQuota()
    quota.claude = { ...quota.claude, state: 'over_cap', usedPercent: 100, resetAtMs: Date.now() + HOUR }
    mocks.quota.mockReturnValue(quota)
    await expect(ownersHandlers['owners.wake']({ ownerId: owner.id } as never)).resolves.toEqual({ accepted: true })
    expect(mocks.run).toHaveBeenCalledTimes(1)
    expect(wakeRows(owner.id)).toEqual([{ date: '2026-10-20', reason: 'manual' }])
  })
})
