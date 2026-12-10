// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { initDb, getDb } from '@atelier-main/db'
import { tasks } from '@atelier-main/db/schema'
import { taskChatDispatch } from '@atelier-main/task-chat'
import { pendingTaskPriorities } from '@atelier-main/task-start'
import { diskCleanupHost, hostAgentDiskCleanupHost, syncHostDiskCleanup } from '@atelier-main/disk-cleanup'
import { createDiskCleanupService, sampleDisk, COOLDOWN_MS, SETTLE_GRACE_MS, PRUNE_INTERVAL_MS, SKILL_PATH, type ArtifactPruneSummary, type DiskCleanupDeps, type DiskCleanupHost } from '../src'
import { migrateDiskCleanup } from '../src/migration'

const { createMonitor: createDiskCleanupMonitor, status: getDiskCleanupStatus, saveSettings: saveDiskCleanupSettings,
  attention: diskCleanupAttention } = createDiskCleanupService(diskCleanupHost)

vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn(), on: vi.fn(), off: vi.fn() } }))
vi.mock('@atelier-main/jev-router', () => ({ decideWithJev: vi.fn(() => { throw new Error('Unexpected model call') }) }))
const directory = mkdtempSync(join(tmpdir(), 'atelier-disk-cleanup-'))
const previous = process.env.ATELIER_DATA
const total = 1_000_000_000_000
let now: number, used: number
let notify: Mock<DiskCleanupDeps['notify']>, log: Mock<DiskCleanupDeps['log']>, statfs: Mock<DiskCleanupDeps['statfs']>
let prune: Mock<DiskCleanupDeps['prune']>
let tick: ReturnType<typeof createDiskCleanupMonitor>
const sql = () => getDb().$client
const status = () => getDiskCleanupStatus()
const taskRuns = () => status().records.filter(r => r.kind === 'task')
const open = () => taskRuns().find(r => r.status === 'open')!
const task = (id = open().taskId!) => getDb().select().from(tasks).where(eq(tasks.id, id)).get()!
const deps = (): Partial<DiskCleanupDeps> => ({ now: () => now, statfs, path: () => directory, notify, log, prune })
beforeAll(() => { process.env.ATELIER_DATA = directory; initDb(); migrateDiskCleanup(getDb().$client) })
beforeEach(async () => {
  await new Promise(resolve => setImmediate(resolve))
  sql().exec('DELETE FROM disk_cleanup_runs; DELETE FROM token_usage_events; DELETE FROM agent_interactions; DELETE FROM conversations; DELETE FROM tasks; DELETE FROM workflows; DELETE FROM task_chat_tombstones;')
  sql().prepare('UPDATE disk_cleanup_state SET enabled=1,last_sample_at=NULL,last_below_at=NULL').run()
  pendingTaskPriorities.clear()
  now = 2_000_000_000_000; used = 93
  prune = vi.fn(async () => null)
  notify = vi.fn(); log = vi.fn(); statfs = vi.fn(() => ({ blocks: total, bavail: Math.round(total * (100 - used) / 100), bsize: 1 }))
  tick = createDiskCleanupMonitor(deps())
})
afterAll(async () => {
  await new Promise(resolve => setImmediate(resolve))
  getDb().$client.close()
  if (previous === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = previous
  rmSync(directory, { recursive: true, force: true })
})
function chat(completedAt: number | null = now - SETTLE_GRACE_MS - 1, rail = 'waiting', taskId = open().taskId!): string {
  const id = randomUUID()
  sql().prepare('INSERT INTO conversations(id,task_id,rail_state,created_at,updated_at) VALUES(?,?,?,?,?)').run(id, taskId, rail, now, now)
  sql().prepare("INSERT INTO chat_turns(id,conversation_id,runtime,draft_message_id,started_at,completed_at) VALUES(?,?,'codex',?,?,?)")
    .run(randomUUID(), id, randomUUID(), now - SETTLE_GRACE_MS - 60_000, completedAt)
  return id
}
const setRail = (conversationId: string, state: string) => sql().prepare('UPDATE conversations SET rail_state=? WHERE id=?').run(state, conversationId)

it('samples bavail with an unrounded threshold; low usage creates no run, task or notification', async () => {
  used = 89.9
  await tick()
  expect(status().lastSample?.usedPercent).toBe(89.9)
  expect(status().records).toEqual([])
  expect(sql().prepare('SELECT id FROM tasks').all()).toEqual([])
  expect(notify).not.toHaveBeenCalled()
})
it('creates exactly one model-free high-priority chat task at 90 and dispatches through normal pickup', async () => {
  used = 90; await tick()
  expect(taskRuns()).toHaveLength(1)
  const created = task()
  expect(created).toMatchObject({ title: '磁碟清理：使用率 90%', status: 'in_progress', priority: 'high', workflowId: null, projectId: null, incidentHandling: true })
  expect(created.notes).toContain(SKILL_PATH)
  await new Promise(resolve => setImmediate(resolve))
  expect(taskChatDispatch(created)).toMatchObject({ kind: 'start', runtime: 'claude', pinnedLane: null })
  const { decideWithJev } = await import('@atelier-main/jev-router')
  expect(decideWithJev).not.toHaveBeenCalled()
})
it('waits the grace period, measures freed space, closes through normal closure', async () => {
  await tick(); const id = open().taskId!
  chat(now - 5 * 60_000)
  used = 90; await tick()
  expect(task(id).status).toBe('in_progress')
  now += SETTLE_GRACE_MS; await tick()
  const closed = taskRuns().find(r => r.taskId === id)!
  expect(closed).toMatchObject({ outcome: 'freed', status: 'closed', freedBytes: 30_000_000_000 })
  expect(task(id).status).toBe('done')
  expect(task(id).closure?.summary).toContain('清理完成')
  await tick()
  expect(taskRuns()).toHaveLength(2)
})

/** Each row holds an otherwise settled cleanup chat open, then releases it. */
const settleHolds: Array<[string, boolean, (id: string, conversation: string) => void, (id: string, conversation: string) => void]> = [
  ['a running chat', false, (_, c) => setRail(c, 'running'), (_, c) => setRail(c, 'waiting')],
  ['a failed chat', true, (_, c) => setRail(c, 'failed'), (_, c) => setRail(c, 'waiting')]
]
it.each(settleHolds)('keeps cleanup open while it has %s and closes it once released', async (_, failed, hold, release) => {
  await tick(); const id = open().taskId!, conversation = chat()
  hold(id, conversation)
  await tick()
  expect(task(id).status).toBe('in_progress'); expect(open().chatFailed).toBe(failed)
  release(id, conversation); now += SETTLE_GRACE_MS
  await tick()
  expect(task(id).status).toBe('done'); expect(taskRuns()[0].status).toBe('closed')
})
it.each(['unknown after restart', 'older host without the hook'] as const)('preserves an account wait with %s and clears it when quota returns', async mode => {
  let wait: ReturnType<NonNullable<DiskCleanupHost['chatQuotaWait']>> = null
  let service = createDiskCleanupService({ ...diskCleanupHost, chatQuotaWait: () => wait })
  tick = service.createMonitor(deps())
  await tick(); const id = open().taskId!
  chat(null)
  expect(open().chatWait).toBeNull()
  wait = { since: now - 1000, accounts: ['Claude 工作帳號', 'Codex 工作帳號'], resumeAt: now + 3_600_000 }
  const firstWait = wait
  await tick(); now += 100; await tick()
  expect(open()).toMatchObject({ taskId: id, status: 'open', chatWait: firstWait })
  expect(taskRuns()).toHaveLength(1)
  expect(status().records.filter(row => row.outcome === 'waiting_account')).toHaveLength(1)
  expect(notify).toHaveBeenCalledTimes(1)
  expect(service.attention()).toMatchObject({ taskId: id })
  wait = undefined
  service = createDiskCleanupService({ ...diskCleanupHost, chatQuotaWait: mode === 'older host without the hook' ? undefined : () => wait })
  tick = service.createMonitor(deps()); await tick()
  expect(open().chatWait).toEqual(firstWait)
  expect(notify).toHaveBeenCalledTimes(1)
  service = createDiskCleanupService({ ...diskCleanupHost, chatQuotaWait: () => wait })
  tick = service.createMonitor(deps())
  for (const updated of [
    { ...firstWait, resumeAt: firstWait.resumeAt! + 1000 },
    { ...firstWait, accounts: ['另一個工作帳號'] },
    { ...firstWait, since: now }
  ]) {
    wait = updated
    await tick()
    expect(open().chatWait).toEqual(updated)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(status().records.filter(row => row.outcome === 'waiting_account')).toHaveLength(1)
  }
  wait = null
  await tick()
  expect(open()).toMatchObject({ status: 'open', chatWait: null })
  expect(service.attention()).toBeNull()
  expect(notify).toHaveBeenCalledTimes(1)
  expect(status().records.filter(row => row.outcome === 'waiting_account')).toHaveLength(1)
  wait = { ...firstWait, since: now, resumeAt: null }
  await Promise.all([tick(), service.createMonitor(deps())()])
  expect(open().chatWait).toEqual(wait)
  expect(notify).toHaveBeenCalledTimes(2)
  expect(status().records.filter(row => row.outcome === 'waiting_account')).toHaveLength(2)
  sql().prepare("UPDATE tasks SET status='canceled' WHERE id=?").run(id)
  used = 80; await tick()
  expect(taskRuns().find(row => row.taskId === id)).toMatchObject({ status: 'closed', outcome: 'canceled', chatWait: null })
  expect(service.attention()).toBeNull()
})

it.each(['waiting_account', 'in_progress'] as const)('applies a received %s update on the next sample after recreating the worker monitor', async receivedStatus => {
  let service = createDiskCleanupService(hostAgentDiskCleanupHost)
  tick = service.createMonitor(deps())
  await tick(); const id = open().taskId!
  chat(null)
  const chatWait = { since: now, accounts: ['工作帳號'], resumeAt: now + 1000 }
  if (receivedStatus === 'in_progress') {
    await syncHostDiskCleanup({ tasks: [{ id, status: 'waiting_account', chatWait }] })
    await tick()
    expect(open().chatWait).toEqual(chatWait)
  }
  await syncHostDiskCleanup({ tasks: [{ id, status: receivedStatus, chatWait }] })
  // The sync is acknowledged before the monitor consumes the state. A new monitor must still see it.
  service = createDiskCleanupService(hostAgentDiskCleanupHost)
  tick = service.createMonitor(deps())
  await tick()
  expect(open()).toMatchObject({ taskId: id, status: 'open', chatWait: receivedStatus === 'waiting_account' ? chatWait : null })
  await syncHostDiskCleanup({ tasks: [{ id, status: receivedStatus, chatWait }] })
  await tick()
  expect(notify).toHaveBeenCalledTimes(1)
  if (receivedStatus === 'waiting_account') expect(service.attention()).toMatchObject({ taskId: id })
  else expect(service.attention()).toBeNull()
  expect(status().records.filter(row => row.outcome === 'waiting_account')).toHaveLength(1)
})
it.each([
  [96, 93, 'freed', 30_000_000_000],
  [81, 81.5, 'below_threshold', -5_000_000_000]
] as const)('preserves the pre-dispatch baseline across restart: %s to %s gives %s', async (baseline, final, outcome, freedBytes) => {
  await tick(); used = baseline; now += 100; await tick()
  chat(); used = final
  tick = createDiskCleanupMonitor(deps()); await tick()
  expect(taskRuns().find(r => r.status === 'closed')).toMatchObject({ outcome, freedBytes })
})
it('notifies once on nothing freed across monitor restarts, hides it while disabled, and rearms on dip plus cooldown', async () => {
  await tick(); const id = open().taskId!; chat(); await tick()
  expect(taskRuns()[0]).toMatchObject({ outcome: 'nothing_freed', freedBytes: 0 })
  const attention = diskCleanupAttention()
  expect(attention).toMatchObject({ taskId: id })
  tick = createDiskCleanupMonitor(deps())
  for (let n = 0; n < 3; n++) { now += 100; await tick() }
  expect(notify).toHaveBeenCalledTimes(1); expect(taskRuns()).toHaveLength(1)
  expect(diskCleanupAttention()).toEqual(attention)
  saveDiskCleanupSettings({ enabled: false }); expect(diskCleanupAttention()).toBeNull()
  saveDiskCleanupSettings({ enabled: true })
  used = 85; await tick(); expect(diskCleanupAttention()).toBeNull()
  used = 92; now += COOLDOWN_MS; await tick(); expect(taskRuns()).toHaveLength(2)
  expect(diskCleanupAttention()).toBeNull()
})
it('keeps the cooldown measured from closure when the task previously waited for an account', async () => {
  const wait = { since: now, accounts: ['Claude'], resumeAt: null }
  const service = createDiskCleanupService({ ...diskCleanupHost, chatQuotaWait: () => wait })
  tick = service.createMonitor(deps())
  await tick(); const id = open().taskId!
  chat(null); await tick()
  now += COOLDOWN_MS
  sql().prepare("UPDATE tasks SET status='canceled' WHERE id=?").run(id)
  await tick()
  used += 3; await tick()
  expect(taskRuns()).toHaveLength(1)
  now += COOLDOWN_MS; await tick()
  expect(taskRuns()).toHaveLength(2)
})
it('caps four tasks per rolling day and records only one cap notification', async () => {
  used = 99; await tick()
  for (let n = 0; n < 4; n++) { chat(); used -= 1; now += 1; await tick() }
  expect(taskRuns()).toHaveLength(4)
  expect(status().records.filter(r => r.outcome === 'cap')).toHaveLength(1)
  await tick(); await tick(); expect(notify).toHaveBeenCalledTimes(1)
  now += 24 * 3_600_000; await tick(); expect(taskRuns()).toHaveLength(5)
})
it('off performs no statfs or reconciliation; resume retains the open task', async () => {
  saveDiskCleanupSettings({ enabled: false }); await tick(); expect(statfs).not.toHaveBeenCalled()
  saveDiskCleanupSettings({ enabled: true }); await tick(); chat()
  const before = status(); saveDiskCleanupSettings({ enabled: false }); now += SETTLE_GRACE_MS; await tick()
  expect(statfs).toHaveBeenCalledTimes(1); expect(status().records).toEqual(before.records)
  saveDiskCleanupSettings({ enabled: true }); await tick(); expect(taskRuns()[0].status).toBe('closed')
  expect(() => saveDiskCleanupSettings({ enabled: 'no' } as never)).toThrow()
})
it('failed and invalid statfs samples do not mutate state and log each distinct error once', async () => {
  statfs.mockImplementation(() => { throw new Error('disk unavailable') })
  await tick(); await tick(); expect(log).toHaveBeenCalledTimes(1)
  expect(status().lastSample).toBeNull(); expect(status().records).toEqual([])
  statfs.mockReturnValue({ blocks: 0, bavail: 0, bsize: 4096 }); await tick()
  expect(log).toHaveBeenCalledTimes(2); expect(status().lastSample).toBeNull()
})
it('serializes concurrent checks and separate monitors and enforces the unique database guard', async () => {
  const other = createDiskCleanupMonitor(deps())
  await Promise.all([tick(), tick(), other()]); expect(taskRuns()).toHaveLength(1)
  expect(() => sql().prepare(`INSERT INTO disk_cleanup_runs(id,kind,task_id,triggered_at,path,total_bytes,available_bytes,used_percent,status)
    VALUES('duplicate','task',NULL,1,'/',1,0,100,'open')`).run()).toThrow(/UNIQUE/)
})
it('rolls back task insertion when creation fails and retries without an orphan', async () => {
  const failing = createDiskCleanupMonitor({ ...deps(), createTask: () => {
    sql().prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES('partial','Partial','in_progress',1,1)").run()
    throw new Error('interrupted insertion')
  } })
  await expect(failing()).rejects.toThrow('interrupted insertion')
  expect(sql().prepare('SELECT id FROM tasks').all()).toEqual([]); expect(status().records).toEqual([])
  await tick(); expect(taskRuns()).toHaveLength(1)
})
it('marks simulated readings, never prunes for them and creates only one real task', async () => {
  used = 50; await tick({ simulateUsedPercent: 95 }); await tick({ simulateUsedPercent: 95 })
  expect(taskRuns()).toHaveLength(1); expect(open().simulated).toBe(true)
  expect(prune).not.toHaveBeenCalled()
  expect(task().notes).toContain('模擬量測')
  await expect(tick({ simulateUsedPercent: 120 })).rejects.toThrow()
  await expect(tick({ simulateUsedPercent: NaN })).rejects.toThrow()
  expect(() => sampleDisk({ statfs, path: () => directory, now: () => now }, null as never)).toThrow()
  // A real sample before pickup freezes the real available-space baseline.
  await tick(); chat(); await tick()
  expect(taskRuns()[0]).toMatchObject({ simulated: true, status: 'closed', outcome: 'below_threshold', freedBytes: 0 })
  expect(notify).not.toHaveBeenCalled()
})

const pruneResults: Array<[string, () => Promise<ArtifactPruneSummary | null>, string | null]> = [
  ['a summary', async () => ({ freedBytes: 3e9, deleted: 4, skipped: { testflight: 'release-running' } }), '3.0'],
  ['a rejected prune', async () => { throw new Error('retention child timed out') }, null]
]
it.each(pruneResults)('prunes before opening a high-disk task; with %s the notes report freed space only when known', async (_, result, freedGb) => {
  let runsDuringPrune = -1
  prune.mockImplementation(async () => { runsDuringPrune = taskRuns().length; return result() })
  await tick()
  expect(runsDuringPrune).toBe(0)
  expect(taskRuns()).toHaveLength(1)
  expect(/Atelier 已先自動清理.*釋出 ([\d.]+) GB/.exec(task().notes ?? '')?.[1] ?? null).toBe(freedGb)
})
it('persists the new reading and opens no cleanup task when pruning takes usage below 90 percent', async () => {
  prune.mockImplementation(async () => { used = 85; now += 1000; return { freedBytes: 80e9, deleted: 12, skipped: {} } })
  await tick()
  expect(status().lastSample).toMatchObject({ at: now, usedPercent: 85, availableBytes: 150e9 })
  expect(status().records).toEqual([])
  expect(sql().prepare('SELECT last_below_at FROM disk_cleanup_state WHERE id=1').get()).toEqual({ last_below_at: now })
  expect(sql().prepare('SELECT id FROM tasks').all()).toEqual([])
})
it('does not prune below the threshold or while an existing cleanup task is still open', async () => {
  used = 89; await tick(); expect(prune).not.toHaveBeenCalled()
  used = 93; await tick(); expect(prune).toHaveBeenCalledTimes(1)
  now += PRUNE_INTERVAL_MS; await tick(); expect(prune).toHaveBeenCalledTimes(1)
})
const slowPruneChecks: Array<[string, () => Promise<unknown>, number]> = [
  ['a restarted monitor', () => createDiskCleanupMonitor(deps())(), 1]
]
it.each(slowPruneChecks)('a check from %s during a slow prune leaves exactly one task', async (_, check, during) => {
  let finish!: (value: null) => void
  prune.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const first = tick()
  await check()
  expect(taskRuns()).toHaveLength(during)
  finish(null); await first
  expect(taskRuns()).toHaveLength(1)
})
it.each([
  'freed', 'rejected'
] as const)('does not create or schedule cleanup when disabled during a %s prune', async outcome => {
  let finish!: () => void
  prune.mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => outcome === 'rejected' ? reject(new Error('prune interrupted'))
      : resolve(outcome === 'freed' ? { freedBytes: 3e9, deleted: 1, skipped: {} } : null)
  }))
  const checking = tick()
  expect(prune).toHaveBeenCalledTimes(1)
  saveDiskCleanupSettings({ enabled: false })
  finish(); await checking
  await new Promise(resolve => setImmediate(resolve))
  expect(status().enabled).toBe(false)
  expect(status().records).toEqual([])
  expect(sql().prepare('SELECT id FROM tasks').all()).toEqual([])
  expect(pendingTaskPriorities.size).toBe(0)
  expect(notify).not.toHaveBeenCalled()
  saveDiskCleanupSettings({ enabled: true })
  await tick()
  expect(taskRuns()).toHaveLength(1)
})
