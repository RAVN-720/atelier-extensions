import {beforeEach as beforePolicies} from 'vitest'
import {registerOwnerAutomation} from './extension'
import {registerOwnerMetrics} from '../../atelier-owner-metrics/test/extension'
beforePolicies(()=>{registerOwnerMetrics();registerOwnerAutomation()})
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { hostname } from 'node:os'
import * as schema from '@atelier-main/db/schema'

const mocks = vi.hoisted(() => ({
  quota: vi.fn(),
  orm: null as unknown as { $client: import('better-sqlite3').Database },
  run: vi.fn(), pending: vi.fn(), state: vi.fn(), createTask: vi.fn(), counter: 'K' as string | null
}))
vi.mock('@atelier-main/lane-quota', () => ({ currentLaneQuota: mocks.quota }))
vi.mock('@atelier-main/db', () => ({ getDb: () => mocks.orm }))
vi.mock('@atelier-main/chat-turn', () => ({ runChatTurn: mocks.run, pendingChatMessages: mocks.pending }))
vi.mock('@atelier-main/workflow-read-model', () => ({ getTaskWorkflowState: mocks.state }))
vi.mock('@atelier-main/task-persistence', () => ({ insertTaskRow: mocks.createTask }))
vi.mock('@atelier-main/measurement-commit', () => ({ measurementVersion: async () => ({ counter: mocks.counter }), MEASUREMENT_PATHS: [] }))
vi.mock('@atelier-main/workflow-handlers', () => ({ workflowHandlers: { 'workflow.nodeUpdate': (input: { id: string; goal: string }) =>
  mocks.orm.$client.prepare('UPDATE workflow_nodes SET goal=? WHERE id=?').run(input.goal, input.id) } }))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
import { ownerHandlers, ownerSweep, OWNER_PROJECT } from '@atelier-main/atelier-owner'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { ATELIER_TIER_WORKFLOWS } from '@atelier-shared/workflow-tiers'
import { verdictReadyAt } from '@atelier-main/atelier-owner-scoreboard'
import { resetOwnerRunAdmission } from '@atelier-main/owner-run-admission'
import { unknownLaneQuota } from '@atelier-main/lane-quota-policy'
import { isOwnerTask } from '@atelier-main/system-conversations'
import { archiveOwnerChat, createOwnerChat, listOwnerChats } from '@atelier-main/owner-chats'
import { currentOwnerConversation } from '@atelier-main/atelier-owner-store'
import type { OwnerKpiId } from '@atelier-shared/contracts/atelier-owner'

let db: Database.Database, seq = 0

beforeEach(() => {
  // 12:00 UTC+8 on 2026-10-20.
  vi.useFakeTimers({ now: new Date('2026-10-20T04:00:00Z') })
  vi.clearAllMocks(); resetOwnerRunAdmission(); seq = 0; mocks.counter = 'K'
  db = migratedMemoryDb()
  mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
  mocks.quota.mockReturnValue(unknownLaneQuota())
  mocks.pending.mockReturnValue([])
  mocks.state.mockReturnValue({ running: true, activeStages: [] })
  mocks.run.mockImplementation((input: TestChatInput, onQueued?: (id: string) => void) => Promise.resolve(writeTurn(input, onQueued)))
  mocks.createTask.mockImplementation((input: { title: string; notes: string }) => {
    const id = `task-${++seq}`
    db.prepare("INSERT INTO tasks (id, title, notes, status, created_at, updated_at) VALUES (?, ?, ?, 'in_progress', 0, 0)").run(id, input.title, input.notes)
    return { id }
  })
})
afterEach(() => { vi.useRealTimers(); db.close() })

interface TestChatInput { conversationId: string; content: string; internal?: boolean; runtime?: string }
/** Persist the same evidence the real runner leaves, so run isolation and answer reads are exercised. */
function writeTurn(input: TestChatInput, onQueued?: (id: string) => void, completed = true) {
  const id = `message-${++seq}`, draft = `${id}-draft`, now = Date.now(), prefix = 'Working...\n'
  const finalReply = 'No action needed.'
  db.prepare('INSERT INTO messages (id,conversation_id,role,content,created_at) VALUES (?,?,?,?,?)')
    .run(id, input.conversationId, 'user', input.content, now)
  db.prepare('INSERT INTO messages (id,conversation_id,role,content,created_at) VALUES (?,?,?,?,?)')
    .run(draft, input.conversationId, 'assistant', prefix + finalReply, now + 1)
  // The host now selects the runtime for a manual owner message at dispatch.
  const runtime = input.runtime ?? (db.prepare('SELECT runtime FROM conversations WHERE id=?').get(input.conversationId) as { runtime: string }).runtime
  db.prepare('INSERT INTO chat_turns (id,conversation_id,runtime,user_message_id,draft_message_id,internal,started_at,completed_at,answer_start) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, input.conversationId, runtime, id, draft, input.internal ? 1 : 0, now, completed ? now + 1 : null, prefix.length)
  onQueued?.(id)
  return { conversationId: input.conversationId, finalReply }
}

const enable = (patch: Record<string, unknown> = {}) => ownerHandlers['owner.configure']({ enabled: true, ...patch })
function signal(id: string, updatedAt = Date.now()) {
  db.prepare('INSERT OR REPLACE INTO workflow_incidents VALUES (?, ?, ?, ?, ?, ?)').run(id, hostname(), `conv-${id}`, 'signal', updatedAt,
    JSON.stringify({ id, host: hostname(), kind: 'workflow', sourceId: `end-${id}`, summary: 'Agent asked an avoidable question', conversationId: `conv-${id}`, status: 'signal', createdAt: updatedAt, updatedAt, ask: 'avoidable_wrong_workflow' }))
}
const status = () => ownerHandlers['owner.status']()

describe('owner ledger writes', () => {
  const open = (requestId: string, counter = 'lead_time', title = 'Faster delivery') =>
    ownerHandlers['owner.bet.open']({ requestId, title, hypothesis: 'Routing picks the wrong workflow', counter: counter as OwnerKpiId, expectedEffect: 'Half the asks' })
  function seedIntake() {
    db.prepare('INSERT INTO projects (id, name, created_at) VALUES (?, ?, 0)').run(OWNER_PROJECT.id, OWNER_PROJECT.name)
    for (const [tier, name] of Object.entries(ATELIER_TIER_WORKFLOWS)) db.prepare("INSERT INTO workflows (id, name, status, created_at, updated_at) VALUES (?, ?, 'active', 0, 0)").run(`tier-${tier}`, name)
  }
  function seedNode(goal: string | null) {
    db.prepare("INSERT OR IGNORE INTO workflows (id, name, status, created_at, updated_at) VALUES ('wf', 'Flow', 'active', 0, 0)").run()
    db.prepare("INSERT INTO workflow_nodes (id, workflow_id, name, kind, assignee_type, goal, created_at, updated_at) VALUES ('node', 'wf', 'Build', 'stage', 'codex', ?, 0, 0)").run(goal)
  }

  it('replays the same requestId and payload; refuses a different payload', () => {
    const bet = open('r1')
    expect(open('r1')).toEqual(bet)
    expect(() => open('r1', 'lead_time', 'Other title')).toThrow('Request ID already used')
    expect(db.prepare('SELECT count(*) AS n FROM owner_bets').get()).toEqual({ n: 1 })
  })

  it('applies an exact node goal change and refuses a stale before', () => {
    seedNode('Old goal')
    const bet = open('r1')
    expect(() => ownerHandlers['owner.bet.applyNode']({ requestId: 'n1', betId: bet.id, nodeId: 'node', before: 'Stale', after: 'New goal' })).toThrow('no longer matches')
    const changed = ownerHandlers['owner.bet.applyNode']({ requestId: 'n1', betId: bet.id, nodeId: 'node', before: 'Old goal', after: 'New goal' })
    expect(changed.changes).toEqual([{ kind: 'workflow_node', nodeId: 'node', before: 'Old goal', after: 'New goal', at: Date.now() }])
    expect(db.prepare("SELECT goal FROM workflow_nodes WHERE id='node'").get()).toEqual({ goal: 'New goal' })
    // A lost reply replays without re-checking the now-changed goal.
    expect(ownerHandlers['owner.bet.applyNode']({ requestId: 'n1', betId: bet.id, nodeId: 'node', before: 'Old goal', after: 'New goal' }).changes).toHaveLength(1)
  })

  const dispatchFix = (patch: Record<string, unknown> = {}) => ownerHandlers['owner.fix.dispatch']({
    requestId: 'fix-r1', tier: 'small', title: '[eval] Fix reproduced routing error', instructions: 'Correct the routing condition',
    reproduction: 'A completed stage is retried after its lease ends', rootCause: 'The completed state is omitted from admission', signalIds: ['s1'], ...patch
  } as Parameters<typeof ownerHandlers['owner.fix.dispatch']>[0])

  it('dispatches a confirmed fix with all bet slots occupied, links ownership, and replays once', async () => {
    seedIntake(); signal('s1'); open('b1'); open('b2', 'points_per_attention_hour'); open('b3', 'self_initiated_share')
    const result = dispatchFix()
    expect(result.fix).toMatchObject({ tier: 'small', status: 'dispatched', taskId: result.taskId, signalIds: ['s1'] })
    expect(mocks.createTask).toHaveBeenCalledWith(expect.objectContaining({ title: '[eval] Fix reproduced routing error', workflowId: 'tier-small', projectId: OWNER_PROJECT.id,
      notes: expect.stringContaining('Reproduction: A completed stage is retried') }))
    expect(db.prepare('SELECT bet_id FROM owner_task_links WHERE task_id=?').get(result.taskId)).toEqual({ bet_id: result.fix.id })
    expect(isOwnerTask(db, result.taskId)).toBe(true)
    expect(ownerHandlers['owner.signals']({})[0]).toMatchObject({ updatedAt: Date.now(), triage: { fixId: result.fix.id, decision: 'linked' } })
    expect(dispatchFix()).toEqual(result)
    expect(mocks.createTask).toHaveBeenCalledTimes(1)
    expect(() => dispatchFix({ rootCause: 'Different root cause' })).toThrow('Request ID already used')
    expect((await status()).fixes).toEqual([result.fix])
    expect(db.prepare('SELECT count(*) AS n FROM owner_bets').get()).toEqual({ n: 3 })
  })

  it.each([
    [{ tier: 'large' }, 'tier must be small or medium'],
    [{ signalIds: undefined }, 'signalIds must name at least one signal'],
    [{ signalIds: ['unknown'] }, 'does not exist']
  ])('refuses invalid confirmed fix input without any writes: %j', (patch, message) => {
    seedIntake(); signal('s1')
    expect(() => dispatchFix(patch)).toThrow(message)
    expect(mocks.createTask).not.toHaveBeenCalled()
    expect(db.prepare('SELECT count(*) AS n FROM owner_fixes').get()).toEqual({ n: 0 })
    expect(db.prepare("SELECT count(*) AS n FROM owner_state WHERE id LIKE 'receipt:%'").get()).toEqual({ n: 0 })
  })

  it('lands with the measurement stamp, a scheduled check and one change record', async () => {
    seedNode('Old goal')
    const bet = open('r1')
    await expect(ownerHandlers['owner.bet.land']({ requestId: 'l0', betId: bet.id, summary: 'Nothing yet' })).rejects.toThrow('Record the change first')
    ownerHandlers['owner.bet.applyNode']({ requestId: 'n1', betId: bet.id, nodeId: 'node', before: 'Old goal', after: 'New goal' })
    const landed = await ownerHandlers['owner.bet.land']({ requestId: 'l1', betId: bet.id, summary: 'Routing goal rewritten', refs: ['abc1234'] })
    expect(landed).toMatchObject({ status: 'landed', landedAt: Date.now(), checkAt: verdictReadyAt(Date.now(), 7), counterCommit: 'K' })
    expect(landed.changes.map(change => change.kind)).toEqual(['workflow_node', 'commit'])
    expect(await ownerHandlers['owner.bet.land']({ requestId: 'l1', betId: bet.id, summary: 'Routing goal rewritten', refs: ['abc1234'] })).toEqual(landed)
    const records = db.prepare('SELECT request_id, title, category, refs FROM change_records').all()
    expect(records).toEqual([{ request_id: 'owner.bet.land:l1', title: '[owner] Faster delivery', category: 'atelier', refs: JSON.stringify(['abc1234', `owner-bet:${bet.id}`]) }])
    expect(() => ownerHandlers['owner.bet.close']({ requestId: 'c1', betId: bet.id, note: 'Give up' })).toThrow('the daemon judges it')
    expect(ownerHandlers['owner.bet.revert']({ requestId: 'v1', betId: bet.id, note: 'Undo' })).toMatchObject({ status: 'reverted', checkAt: null })
  })

})

describe('concurrent Atelier chats', () => {
  const owner = { id: 'atelier', name: 'Atelier Owner', kind: 'atelier' as const }
  it('selects latest activity, accepts an explicit open chat, and refuses archived or foreign chats', async () => {
    const first = ownerHandlers['owner.openChat']().conversationId
    const second = createOwnerChat(db, owner, Date.now() + 1).conversationId
    expect(currentOwnerConversation(db)).toBe(second)
    db.prepare('UPDATE conversations SET updated_at=? WHERE id=?').run(Date.now() + 2, first)
    expect(ownerHandlers['owner.openChat']().conversationId).toBe(first)
    expect(await ownerHandlers['owner.send']({ content: 'hello', conversationId: second })).toMatchObject({ accepted: true, conversationId: second, messageId: expect.any(String) })
    // The user's message is an ordinary queued turn, never an internal wake.
    expect(mocks.run.mock.calls[0][0]).toEqual({ conversationId: second, queueIfBusy: true, content: 'hello' })
    archiveOwnerChat(db, owner, second, Date.now() + 3)
    await expect(ownerHandlers['owner.send']({ content: 'hello', conversationId: second })).rejects.toThrow('這個對話已封存')
    await expect(ownerHandlers['owner.send']({ content: 'hello', conversationId: 'foreign' })).rejects.toThrow('找不到')
    archiveOwnerChat(db, owner, first, Date.now() + 4)
    expect(currentOwnerConversation(db)).toBeNull()
    const accepted = await ownerHandlers['owner.send']({ content: 'new chat' })
    expect([first, second]).not.toContain(accepted.conversationId)
    expect(listOwnerChats(db, 'atelier', { archived: false })).toHaveLength(1)
    expect(db.prepare('SELECT 1 FROM owner_conversations WHERE conversation_id=?').get(accepted.conversationId)).toBeTruthy()
  })
})

it('keeps automatic wakes off but manual wakes working without an automation extension', async () => {
  resetExtensionsForTest(); registerOwnerMetrics()
  enable()
  signal('s1')
  await ownerSweep()
  expect(mocks.run).not.toHaveBeenCalled()
  expect((await status()).openSignals).toBe(1)
  // docs/atelier-owner.md: manual wakes and chat work independently of the extension.
  await expect(ownerHandlers['owner.wake']({ note: 'Check manually' })).resolves.toMatchObject({ outcome: 'sent', reasons: ['manual'] })
})

it('keeps stored monitor views and cancel without an automation extension', async () => {
  resetExtensionsForTest(); registerOwnerMetrics()
  const { conversationId } = enable()
  const monitorId = 'persisted-monitor'
  db.prepare(`INSERT INTO owner_monitors (id, owner_id, request_id, status, conversation_id, source_turn_id, delivery, note, target, cursor, fired, created_at, updated_at)
    VALUES (?, 'atelier', 'stored', 'active', ?, 'old-turn', 'same_session', 'Historical watch', ?, '{}', 0, 1, 1)`)
    .run(monitorId, conversationId, JSON.stringify({ kind: 'task', taskId: 'old-task', states: ['done'], stageNodeId: null, repeat: false }))
  expect(ownerHandlers['owner.monitor.list']().monitors).toMatchObject([{ id: monitorId, status: 'active' }])
  expect(() => ownerHandlers['owner.monitor.create']({ requestId: 'new', sourceTurnId: 'old-turn', note: 'Test', delivery: 'same_session', task: {} }))
    .toThrow(expect.objectContaining({ code: 'owner_automation_unavailable' }))
  const canceled = ownerHandlers['owner.monitor.cancel']({ requestId: 'cancel-existing', monitorId })
  expect(canceled).toMatchObject({ id: monitorId, status: 'canceled' })
  expect(ownerHandlers['owner.monitor.cancel']({ requestId: 'cancel-existing', monitorId })).toEqual(canceled)
})

it('summarizes large signal backlogs without committing early or rolling back a newer cursor', async () => {
  const { createAtelierOwnerSchedule } = await import('../src/owners')
  const state = new Map<string, number>([['cursor:signals', 10]])
  const signal = { id: 'item', updatedAt: 20, kind: 'workflow', ask: 'check' }
  const rows = Array(160000).fill(signal)
  rows.push({ ...signal, id: 'later', updatedAt: 300 }, { ...signal, id: 'older', updatedAt: 10 })
  const host = {
    openOwnerSignals: () => rows,
    readOwnerState: (_db: Database.Database, key: string) => state.get(key),
    writeOwnerState: (_db: Database.Database, key: string, value: number) => state.set(key, value),
    dueTaskRecoveries: () => [],
    incidentState: () => null,
    OWNER_TIMING: { signalCoalesceMs: 50 }
  }
  const schedule = createAtelierOwnerSchedule(host as unknown as Parameters<typeof createAtelierOwnerSchedule>[0])
  const [wake] = schedule.collectAtelierDue(db, 500)
  expect(wake.detail).toEqual(`signals: 160001 new or recurring (${Array(8).fill('item workflow/check').join(', ')}, …); 160002 open`)
  expect(state.get('cursor:signals')).toBe(10)
  state.set('cursor:signals', 400)
  wake.commit('run')
  expect(state.get('cursor:signals')).toBe(400)
  expect(state.get('last-signals-wake')).toBe(500)
  expect(schedule.collectAtelierDue(db, 520)).toEqual([])
})

it('uses the bounded reader for wakes and keeps the cursor at the newest change, including unseen rows', async () => {
  const { createAtelierOwnerSchedule } = await import('../src/owners')
  const state = new Map<string, number>([['cursor:signals', 15]])
  const ownerSignalWindow = vi.fn(() => ({
    total: 120000, updated: 91000, latest: 500,
    rows: Array.from({ length: 8 }, (_, i) => ({ id: String(i), kind: 'workflow', updatedAt: 500 - i })),
    untriaged: 0, newestUntriaged: []
  }))
  const host = {
    openOwnerSignals: () => { throw new Error('Unexpected full signal read') },
    ownerSignalWindow,
    readOwnerState: (_db: Database.Database, key: string) => state.get(key),
    writeOwnerState: (_db: Database.Database, key: string, value: number) => state.set(key, value),
    dueTaskRecoveries: () => [],
    incidentState: () => null,
    OWNER_TIMING: { signalCoalesceMs: 50 }
  }
  const schedule = createAtelierOwnerSchedule(host as unknown as Parameters<typeof createAtelierOwnerSchedule>[0])
  const [wake] = schedule.collectAtelierDue(db, 510)
  expect(ownerSignalWindow).toHaveBeenCalledWith(db, 8, 15)
  expect(wake.detail).toMatch(/^signals: 91000 new or recurring .*7 workflow, …\); 120000 open$/)
  expect(state.get('cursor:signals')).toBe(15)
  wake.commit('run')
  expect(state.get('cursor:signals')).toBe(500)
})

it('samples untriaged signals independently of the change cursor on legacy hosts', async () => {
  const { signalWindow } = await import('../src/owners')
  const rows = [{ updatedAt: 30, triage: {} }, { updatedAt: 20 }, { updatedAt: 10 }]
  const store = { openOwnerSignals: () => rows } as unknown as Parameters<typeof signalWindow>[0]
  expect(signalWindow(store, db, 1, 20)).toEqual({
    total: 3, updated: 1, latest: 30, rows: [rows[0]], untriaged: 2, newestUntriaged: [rows[1]]
  })
  expect(signalWindow(store, db, 3, 30)).toMatchObject({ updated: 0, latest: null, rows: [] })
  expect(signalWindow(store, db, 5)).toMatchObject({ updated: 3, latest: 30, rows })
})

it('limits recovery lookups to linked tasks and preserves the legacy exclusion set', async () => {
  const { eligibleTaskIds } = await import('../src/owners')
  const links = ['done', 'held', 'other', 'held']
  const history = [
    { taskId: 'done', resolvedAt: 0 }, { taskId: 'held', resolvedAt: null }, { taskId: 'past', resolvedAt: null },
  ]
  const taskRecoveries = vi.fn(() => history)
  type Host = Parameters<typeof eligibleTaskIds>[0]
  const legacy = eligibleTaskIds({ taskRecoveries } as unknown as Host, db, links)
  let closed = false
  const openTaskRecoveryIds = vi.fn(function* () {
    try { yield 'held'; yield 'held' } finally { closed = true }
  })
  const result = eligibleTaskIds({ taskRecoveries, openTaskRecoveryIds } as unknown as Host, db, links)
  expect(openTaskRecoveryIds).toHaveBeenCalledWith(db, links)
  expect(taskRecoveries).toHaveBeenCalledTimes(1)
  expect(closed).toBe(true)
  expect([...result]).toEqual(['done', 'other'])
  expect(result).toEqual(legacy)
  openTaskRecoveryIds.mockImplementationOnce(function* () { throw new Error('reader failed') })
  expect(() => eligibleTaskIds({ taskRecoveries, openTaskRecoveryIds } as unknown as Host, db, links)).toThrow('reader failed')
  expect(taskRecoveries).toHaveBeenCalledTimes(1)
})

it('retries a wake that cannot start ever less often, and runs once per new signal', async () => {
  enable(); signal('s1')
  const started: number[] = []
  mocks.run.mockImplementation(() => { started.push(Date.now()); throw new Error('CLI unavailable') })
  const sweepFor = async (minutes: number) => {
    for (let minute = 0; minute < minutes; minute += 5) { await ownerSweep(); vi.setSystemTime(Date.now() + 5 * 60_000) }
  }
  await sweepFor(11 * 60)
  const waits = started.slice(1).map((time, i) => time - started[i])
  expect(waits.length).toBeGreaterThan(3)
  expect(waits.length).toBeLessThan(8)
  expect(waits).toEqual([...waits].sort((a, b) => a - b))
  // Once it runs, the same signal is settled; only a new one wakes the owner again.
  mocks.run.mockImplementation((input: TestChatInput, onQueued?: (id: string) => void) => { started.push(Date.now()); return Promise.resolve(writeTurn(input, onQueued)) })
  await sweepFor(5 * 60)
  const settled = started.length
  await sweepFor(8 * 60)
  expect(started).toHaveLength(settled)
  signal('s2')
  await sweepFor(30)
  expect(started).toHaveLength(settled + 1)
})
