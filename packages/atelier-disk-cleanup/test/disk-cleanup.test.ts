// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it, vi, type Mock } from 'vitest'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { initDb, getDb } from '@atelier-main/db'
import { tasks } from '@atelier-main/db/schema'
import * as features from '@atelier-main/disk-cleanup-feature'
import { taskChatDispatch } from '@atelier-main/task-chat'
import { pendingTaskPriorities } from '@atelier-main/task-start'
import { diskCleanupHost as coreHost, hostAgentDiskCleanupHost as coreHostAgent, syncHostDiskCleanup } from '@atelier-main/disk-cleanup'
import { activate, migrateDiskCleanup, createDiskCleanupService, sampleDisk, DISK_POLL_MS, COOLDOWN_MS, SETTLE_GRACE_MS, PRUNE_INTERVAL_MS, SKILL_PATH, type ArtifactPruneSummary, type DiskCleanupDeps, type DiskCleanupHost } from '../src'

// Pin the original lines (retention below max(30 GiB, 15%), task at 90% usage) so these cases
// do not move with the core's thresholds; the two-line case below sets both lines itself.
const legacyLines = (host: DiskCleanupHost): DiskCleanupHost => ({ ...host, taskFreeBytes: undefined,
  pressureFreeBytes: total => Math.max(30 * 1024 ** 3, 0.15 * total) })
const diskCleanupHost = legacyLines(coreHost)
const hostAgentDiskCleanupHost = legacyLines(coreHostAgent)

const { createMonitor: createDiskCleanupMonitor, status: getDiskCleanupStatus, saveSettings: saveDiskCleanupSettings,
  attention: diskCleanupAttention } = createDiskCleanupService(diskCleanupHost)

vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn(), on: vi.fn(), off: vi.fn() } }))
vi.mock('@atelier-main/jev-router', () => ({ decideWithJev: vi.fn(() => { throw new Error('Unexpected model call') }) }))
const directory = mkdtempSync(join(tmpdir(), 'atelier-disk-cleanup-'))
const marker = join(directory, 'artifact-retention', 'disk-pressure-prune.json')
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
  rmSync(marker, { force: true })
  for (const file of ['history.jsonl', 'history.1.jsonl']) rmSync(join(directory, 'artifact-retention', file), { force: true })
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
it.each(['win32', 'darwin'] as const)('keeps %s cleanup instructions when a restarted monitor refreshes the measurement', async platform => {
  const monitor = () => createDiskCleanupService({ ...diskCleanupHost, taskFreeBytes: () => 150e9 }, platform).createMonitor(deps())
  const first = await monitor()()
  expect(first.available).toBe(platform === 'win32' ? true : undefined)
  expect(first.lastSample?.at).toBe(now)
  const { id, notes } = task()
  expect(notes).toContain('可用空間低於警戒線 150.0 GB')
  expect(notes).toContain('這些由 Atelier 自己管理，請不要手動刪除')
  expect(notes).toMatch(/最新量測：.*93%/)
  if (platform === 'win32') {
    expect(notes).not.toMatch(/task-cache-recycler|\bdf\b|~\/.codex\/skills/)
    for (const term of ['唯讀盤點', 'pagefile.sys', '記憶體警告', '可重建', '沒有程式在使用', '原始碼', '未提交', '對話', '帳號', '憑證', '瀏覽器設定檔', '備份', '私人檔名']) {
      expect(notes).toContain(term)
    }
  } else {
    expect(notes).toContain(SKILL_PATH)
    expect(notes).toContain('task-cache-recycler')
    expect(notes).toContain('df')
  }
  now += DISK_POLL_MS; used = 94
  const next = await monitor()()
  expect(next.lastSample?.at).toBe(now)
  expect(taskRuns()).toHaveLength(1)
  expect(task(id).notes).toMatch(/最新量測：.*94%/)
  expect(task(id).notes!.split('最新量測：')).toEqual([notes!.split('最新量測：')[0], expect.any(String)])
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
it.each([
  ['before the next poll', 'in_progress', 0],
  ['after two polls during quota wait', 'waiting_account', 0],
  ['only with completion', 'done', 0],
  ['after automatic retention', 'done', 3e9],
  ['during a zero-byte pass', 'start-in-prune', 0],
  ['during a pass that frees space', 'start-in-prune', 3e9],
  ['before restart in the middle of a pass', 'restart-in-prune', 3e9],
  ['during recovery of an earlier pass', 'start-on-recovery', 0],
  ['with completion inside a pass', 'done-in-prune', 0],
  ['with completion and independent retention', 'done-in-prune', 3e9],
  ['with completion before interruption', 'stop-on-done', 3e9],
  ['with completion and a locked recovery before history arrives', 'busy-on-recovery', 3e9],
  ['with completion before queue failure and restart', 'retry-report', 0]
] as const)('measures the worker without local turns when dispatch arrives %s', async (_, delivery, retention) => {
  let writable = delivery !== 'retry-report'
  const host: DiskCleanupHost = { ...hostAgentDiskCleanupHost,
    reportRemoteClosure: row => writable && hostAgentDiskCleanupHost.reportRemoteClosure!(row) }
  const monitor = () => {
    const service = createDiskCleanupService(host, 'win32')
    return { ...service, check: service.createMonitor(deps()) }
  }
  let service = monitor()
  const feature = vi.spyOn(features, 'diskCleanupFeature')
  function install() {
    feature.mockReturnValue({ migrate: migrateDiskCleanup, createService: () => service })
    tick = service.check
  }
  function restart() {
    service.stop()
    migrateDiskCleanup(sql())
    service = monitor()
    install()
  }
  try {
    install()
    await tick()
    const id = open().taskId!
    if (delivery === 'start-on-recovery') {
      now += PRUNE_INTERVAL_MS
      prune.mockImplementationOnce(async () => {
        used = 92.7
        service.stop()
        return { ...completed, freedBytes: 3e9 }
      })
      await tick()
      restart()
    }
    const startInPrune = delivery === 'start-in-prune' || delivery === 'restart-in-prune' || delivery === 'start-on-recovery'
    const busyRecovery = delivery === 'busy-on-recovery'
    const doneInPrune = busyRecovery || delivery === 'done-in-prune' || delivery === 'stop-on-done' || delivery === 'retry-report'
    // Free space moved from 70 to 80 GB before dispatch. Only the later 2 GB count.
    now += startInPrune ? PRUNE_INTERVAL_MS : DISK_POLL_MS
    used = 92
    const chatStartedAt = now + 1
    const done = { id, status: 'done', ...(delivery === 'done' ? { chatStartedAt } : {}) }
    const start = { id, status: 'in_progress', chatStartedAt }
    if (startInPrune) prune.mockImplementationOnce(async () => {
      now++
      await syncHostDiskCleanup({ tasks: [start] })
      used -= retention / 1e10
      if (delivery === 'restart-in-prune') service.stop()
      return { ...completed, freedBytes: retention }
    })
    await tick()
    if (delivery === 'restart-in-prune') restart()
    if (delivery === 'in_progress' || doneInPrune) await syncHostDiskCleanup({ tasks: [start] })
    const separateGain = startInPrune ? retention / 1e10 : 0
    now += DISK_POLL_MS; used = 91.9 - separateGain; await tick()
    now += PRUNE_INTERVAL_MS; used = 91.8 - separateGain
    if (doneInPrune) {
      used = 91.9
      prune.mockImplementationOnce(async () => {
        now++
        used = 91.8 - retention / 1e10
        await syncHostDiskCleanup({ tasks: [done] })
        if (busyRecovery) {
          service.stop()
          return null // The previous CLI has not written its history yet.
        }
        if (delivery === 'stop-on-done') service.stop()
        return { ...completed, freedBytes: retention }
      })
    } else if (retention && !startInPrune) prune.mockImplementationOnce(async () => {
      used -= retention / 1e10
      return { ...completed, freedBytes: retention }
    })
    await tick()
    if (delivery === 'waiting_account') {
      const chatWait = { since: now, accounts: [], resumeAt: null }
      await syncHostDiskCleanup({ tasks: [{ id, status: delivery, chatStartedAt, chatWait }] })
    }
    const reports = join(directory, 'reports')
    const closes = () => fs.readdirSync(reports).map(file => JSON.parse(fs.readFileSync(join(reports, file), 'utf8')).payload)
      .filter(row => row.taskId === id && row.op === 'close')
    if (doneInPrune) expect(closes()).toHaveLength(delivery === 'done-in-prune' ? 1 : 0)
    if (!writable) {
      expect(taskRuns()[0]).toMatchObject({ status: 'closed', freedBytes: 2e9 })
      used = 94 // Retry must use the original closing measurement.
      writable = true
    }
    restart()
    if (busyRecovery) {
      const at = new Date(now).toISOString()
      now += DISK_POLL_MS
      prune.mockResolvedValueOnce({ ...completed, skipped: { 'worktree-caches': 'cleanup-busy' } })
      await tick()
      expect(open().taskId).toBe(id)
      expect(closes()).toHaveLength(0)
      expect(notify).not.toHaveBeenCalled()
      const entry = { domain: 'worktree-caches', source: 'disk-check', at, freedBytes: retention }
      fs.writeFileSync(join(directory, 'artifact-retention', 'history.jsonl'), JSON.stringify(entry) + '\n')
      restart()
    }
    now += DISK_POLL_MS
    await Promise.all([tick(), tick()])
    if (doneInPrune) expect(closes()).toHaveLength(1)
    else if (delivery !== 'done') await syncHostDiskCleanup({ tasks: [{ id, status: 'in_progress' }] })
    expect(sql().prepare('SELECT COUNT(*) FROM chat_turns').pluck().get()).toBe(0)
    await Promise.all([syncHostDiskCleanup({ tasks: [done] }), syncHostDiskCleanup({ tasks: [done] })])
    restart()
    await tick()
    await syncHostDiskCleanup({ tasks: [done] })
    expect(taskRuns()).toMatchObject([{ taskId: id, status: 'closed', freedBytes: 2e9, outcome: 'nothing_freed' }])
    expect(status().records.filter(row => row.kind === 'notice' && row.outcome === 'nothing_freed')).toHaveLength(1)
    expect(notify.mock.calls.filter(([row]) => row.outcome === 'nothing_freed')).toHaveLength(1)
    expect(closes()).toHaveLength(1)
    expect(closes()[0].summary).toContain('淨增加 1.86 GiB')
  } finally { feature.mockRestore() }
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
const completed = { freedBytes: 0, deleted: 0, skipped: {} }
it('starts retention at the earlier line and opens a task only under the warning line after retention', async () => {
  tick = createDiskCleanupService({ ...diskCleanupHost, pressureFreeBytes: () => 250e9, taskFreeBytes: () => 150e9 }).createMonitor(deps())
  prune.mockResolvedValue(completed)
  used = 70; await tick()
  expect(prune).not.toHaveBeenCalled()
  now += PRUNE_INTERVAL_MS; used = 80; await tick()
  expect(prune).toHaveBeenCalledTimes(1)
  expect(status().records).toEqual([])
  expect(sql().prepare('SELECT last_below_at FROM disk_cleanup_state WHERE id=1').get()).toEqual({ last_below_at: now })
  now += PRUNE_INTERVAL_MS; used = 88
  prune.mockImplementationOnce(async () => { used = 84; return { ...completed, freedBytes: 40e9 } })
  await tick()
  expect(prune).toHaveBeenCalledTimes(2)
  expect(taskRuns()).toEqual([])
  now += PRUNE_INTERVAL_MS; used = 88; await tick()
  expect(prune).toHaveBeenCalledTimes(3)
  expect(taskRuns()).toHaveLength(1)
  expect(task().notes).toContain('可用空間低於警戒線 150.0 GB')
})
it.each([
  { host: 'current', free: 100e9, calls: 0, tasks: 0 },
  { host: 'current', free: 69e9, calls: 0, tasks: 0 },
  { host: 'current', free: 60e9, calls: 1, tasks: 0 },
  { host: 'waiting', free: 23e9, calls: 1, tasks: 1 },
  { host: 'legacy', free: 50.6e9, calls: 0, tasks: 0 },
  { host: 'legacy', free: 32.2e9, calls: 1, tasks: 1 }
])('prunes under the pressure line on a $host host with $free bytes free', async row => {
  const wait = { since: now, accounts: ['Example'], resumeAt: null }
  tick = createDiskCleanupService({
    ...diskCleanupHost, pressureFreeBytes: row.host === 'legacy' ? undefined : () => 69e9,
    chatQuotaWait: () => wait
  }).createMonitor(deps())
  statfs.mockReturnValue({ blocks: 460e9, bsize: 1, bavail: row.free })
  prune.mockResolvedValue(completed)
  if (row.host === 'waiting') {
    await tick()
    chat(null)
    await tick()
    expect(open().chatWait).toEqual(wait)
    now += PRUNE_INTERVAL_MS
    prune.mockClear()
  }
  await tick()
  expect(prune).toHaveBeenCalledTimes(row.calls)
  expect(taskRuns()).toHaveLength(row.tasks)
  if (row.host === 'waiting') expect(open().chatWait).toEqual(wait)
})
it('persists the interval from finish across restarts even after an incomplete scan', async () => {
  prune.mockImplementationOnce(async () => {
    now += 25 * 60_000
    return { ...completed, failures: { 'worktree-caches': 'scan-incomplete' } }
  })
  await tick()
  expect(fs.statSync(marker).mode & 0o777).toBe(0o600)
  now += 10 * 60_000
  await createDiskCleanupMonitor(deps())()
  expect(prune).toHaveBeenCalledTimes(1)
  now += 21 * 60_000
  await createDiskCleanupMonitor(deps())()
  expect(prune).toHaveBeenCalledTimes(2)
})
it.each(['{', '{"finishedAt":"broken"}', '{"finishedAt":3000000000000}'])('ignores a corrupt or future marker %s', async content => {
  fs.mkdirSync(join(directory, 'artifact-retention'), { recursive: true })
  fs.writeFileSync(marker, content)
  await tick()
  expect(prune).toHaveBeenCalledOnce()
})
it.each([
  { reason: 'missing child report', summary: { ...completed, failures: { 'worktree-caches': 'no-report' } } },
  { reason: 'extension unavailable', summary: { ...completed, skipped: { 'worktree-caches': 'extension-unavailable' } } },
  { reason: 'busy', summary: { ...completed, skipped: { 'worktree-caches': 'cleanup-busy' } } },
  { reason: 'stopped', summary: { ...completed, failures: { 'worktree-caches': 'stopped' } } }
])('retries a $reason prune at the next poll', async ({ summary }) => {
  prune.mockResolvedValueOnce(summary).mockResolvedValue(completed)
  await tick()
  expect(fs.existsSync(marker)).toBe(false)
  now += DISK_POLL_MS
  await tick()
  expect(prune).toHaveBeenCalledTimes(2)
})
function pressureHost() {
  const repo = join(directory, 'fixture')
  fs.mkdirSync(join(repo, 'scripts'), { recursive: true })
  fs.writeFileSync(join(repo, 'scripts/artifact-retention.mjs'), '')
  const release = vi.fn(async () => ({ stdout: JSON.stringify({ freedBytes: 0, domains: {} }) }))
  const archive = vi.fn(async () => completed)
  const host = { ...diskCleanupHost, sourceRepository: () => repo, bundleCommit: () => null,
    runChild: release, pruneWorktrees: prune, archiveAgentOutputs: archive }
  const monitor = () => createDiskCleanupService(host).createMonitor({ now: () => now, statfs, log, notify })
  return { monitor, release, archive }
}
it.each([false, true])('retries when ownership becomes available on the next poll (restart=%s)', async restart => {
  const { monitor } = pressureHost()
  tick = monitor()
  prune.mockResolvedValueOnce({ ...completed, skipped: { 'worktree-caches': 'refs-unavailable' } }).mockResolvedValue(completed)
  await tick()
  expect(fs.existsSync(marker)).toBe(false)
  if (restart) tick = monitor()
  now += DISK_POLL_MS
  await tick()
  expect(prune).toHaveBeenCalledTimes(2)
  now += DISK_POLL_MS
  await monitor()()
  expect(prune).toHaveBeenCalledTimes(2)
})
it.each(['release', 'archive', 'archive failure'])('retries a busy lock while the %s is still running', async slow => {
  const { monitor, release, archive } = pressureHost()
  tick = monitor()
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const delay = async () => { started.resolve(); await gate.promise }
  if (slow === 'release') release.mockImplementationOnce(async () => {
    await delay()
    return { stdout: JSON.stringify({ freedBytes: 0, domains: {} }) }
  })
  else archive.mockImplementationOnce(async () => {
    await delay()
    if (slow === 'archive failure') throw new Error('archive rejected')
    return completed
  })
  prune.mockResolvedValueOnce({ ...completed, skipped: { 'worktree-caches': 'cleanup-busy' } })
    .mockImplementationOnce(async () => { used = 89; return { ...completed, freedBytes: 40e9 } })
    .mockResolvedValue(completed)
  const pending = tick()
  try {
    await started.promise
    expect(prune).toHaveBeenCalledOnce()
    await new Promise(resolve => setImmediate(resolve))
    now += DISK_POLL_MS
    await tick({ simulateUsedPercent: 99 })
    expect(prune).toHaveBeenCalledOnce()
    await Promise.all([tick(), tick()])
    expect(prune).toHaveBeenCalledTimes(2)
    now += DISK_POLL_MS
    await tick()
    expect(prune).toHaveBeenCalledTimes(2)
    now += PRUNE_INTERVAL_MS
    await tick()
    expect(prune).toHaveBeenCalledTimes(3)
  } finally { gate.resolve(); await pending }
  expect(release).toHaveBeenCalledOnce()
  expect(archive).toHaveBeenCalledOnce()
  expect(taskRuns()).toHaveLength(0)
})
it('retries a thrown prune once before backing off locally', async () => {
  prune.mockRejectedValue(new Error('prune failed'))
  await tick()
  now += DISK_POLL_MS; await tick()
  now += DISK_POLL_MS; await tick()
  expect(prune).toHaveBeenCalledTimes(2)
  expect(fs.existsSync(marker)).toBe(false)
  now += PRUNE_INTERVAL_MS; await tick()
  expect(prune).toHaveBeenCalledTimes(3)
})
it('continues pressure retention if SQLite cannot persist the initial sample', async () => {
  const db = sql()
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, 'prepare').mockImplementation(query => {
    if (query.startsWith('UPDATE disk_cleanup_state')) throw Object.assign(new Error('full'), { code: 'SQLITE_FULL' })
    return prepare(query)
  })
  try { await tick() } finally { spy.mockRestore() }
  expect(status().lastSample).toBeNull()
  expect(prune).toHaveBeenCalledOnce()
})
it('ignores a late completion from a stopped service and retries immediately on restart', async () => {
  const service = createDiskCleanupService(diskCleanupHost)
  prune.mockResolvedValue(completed)
  const pending = service.createMonitor(deps())()
  service.stop()
  await pending
  expect(fs.existsSync(marker)).toBe(false)
  expect(taskRuns()).toHaveLength(0)
  await createDiskCleanupMonitor(deps())()
  expect(prune).toHaveBeenCalledTimes(2)
  expect(taskRuns()).toHaveLength(1)
})
it('keeps pruning when the throttle file cannot be written', async () => {
  prune.mockResolvedValue(completed)
  const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('full'), { code: 'ENOSPC' })
  })
  try { await tick() } finally { write.mockRestore() }
  expect(fs.existsSync(marker)).toBe(false)
  now += DISK_POLL_MS; await tick()
  expect(prune).toHaveBeenCalledOnce()
  now += PRUNE_INTERVAL_MS; await tick()
  expect(prune).toHaveBeenCalledTimes(2)
  expect(fs.existsSync(marker)).toBe(true)
})
it.each(['settling', 'running', 'before pickup'] as const)('excludes automatic gains from a task %s', async phase => {
  used = 91
  prune.mockResolvedValue(completed)
  await tick()
  const id = open().taskId!
  const conversation = phase === 'before pickup' ? null : chat(undefined, phase === 'running' ? 'running' : 'waiting')
  now += PRUNE_INTERVAL_MS
  prune.mockImplementationOnce(async () => {
    used = 89
    return { freedBytes: 20e9, deleted: 1, skipped: {} }
  })
  await tick()
  if (phase !== 'settling') {
    if (conversation) setRail(conversation, 'waiting')
    else chat()
    await createDiskCleanupMonitor(deps())()
  }
  expect(taskRuns().find(row => row.taskId === id)).toMatchObject({ outcome: 'below_threshold', freedBytes: 0 })
})
it.each(['stop', 'lost parent', 'unframed history', 'late history', 'resample', 'resample and restart', 'resample at closure'] as const)(
  'deducts an interrupted automatic gain once from the original chat after %s', async failure => {
    const service = createDiskCleanupService(diskCleanupHost)
    tick = service.createMonitor(deps())
    prune.mockResolvedValue(completed)
    used = 93
    await tick()
    const id = open().taskId!
    const conversation = chat(undefined, failure === 'resample at closure' ? 'waiting' : 'running')
    now += PRUNE_INTERVAL_MS
    const started = now
    const writeHistory = () => {
      const entry = { domain: 'worktree-caches', at: new Date(started).toISOString(), source: 'disk-check', stopped: 'orphaned', freedBytes: 20e9 }
      const unrelated = [{ ...entry, source: 'daily' }, { ...entry, domain: 'other' }, { ...entry, at: new Date(started - 1).toISOString() }]
      if (failure === 'unframed history') {
        const records = ['', '', '{', JSON.stringify({ ...entry, freedBytes: '90000000000' }),
          JSON.stringify({ ...entry, freedBytes: 0.5 }), JSON.stringify({ ...entry, detail: '清理完成' })]
        fs.writeFileSync(join(directory, 'artifact-retention', 'history.jsonl'), records.join('\n'))
        return
      }
      fs.writeFileSync(join(directory, 'artifact-retention', 'history.1.jsonl'), JSON.stringify(entry) + '\n')
      fs.writeFileSync(join(directory, 'artifact-retention', 'history.jsonl'), unrelated.map(row => JSON.stringify(row)).join('\n') + '\n{')
    }
    prune.mockImplementationOnce(async () => {
      used = 91
      if (failure.startsWith('resample')) {
        statfs.mockImplementationOnce(() => { throw new Error('volume unavailable') })
      } else service.stop()
      if (failure === 'lost parent' || failure === 'unframed history') { writeHistory(); return null }
      if (failure === 'late history') return null
      if (failure.startsWith('resample')) return { ...completed, freedBytes: 20e9 }
      return { freedBytes: 20e9, deleted: 1, skipped: {}, failures: { 'worktree-caches': 'stopped' } }
    })
    await tick()
    expect(open().taskId).toBe(id)
    if (failure === 'late history') {
      prune.mockResolvedValueOnce({ ...completed, skipped: { 'worktree-caches': 'cleanup-busy' } })
      await createDiskCleanupMonitor(deps())()
      writeHistory()
    }
    used = 90 // The chat itself freed another 10 GB.
    now += DISK_POLL_MS
    if (failure !== 'resample') tick = createDiskCleanupMonitor(deps())
    await tick()
    now += DISK_POLL_MS
    setRail(conversation, 'waiting')
    await createDiskCleanupMonitor(deps())()
    expect(taskRuns().find(row => row.taskId === id)).toMatchObject({ status: 'closed', outcome: 'freed', freedBytes: 10e9 })
  })
const slowPruneChecks: Array<[string, () => Promise<unknown>, number]> = [
  ['a restarted monitor', () => createDiskCleanupMonitor(deps())(), 1]
]
it.each(slowPruneChecks)('a check from %s during a slow prune leaves exactly one task', async (_, check, during) => {
  let finish!: (value: null) => void
  prune.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const first = tick()
  expect(fs.existsSync(marker)).toBe(false)
  await check()
  expect(prune).toHaveBeenCalledTimes(2)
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

it('drops expired error fingerprints and leaves recent repeated warnings suppressed', async () => {
  let code = 0
  statfs.mockImplementation(() => { throw new Error('unavailable ' + code) })
  for (; code < 128; code++) await tick()
  code = 0
  await tick()
  expect(log).toHaveBeenCalledTimes(128)
  code = 128
  await tick()
  code = 0
  await tick()
  expect(log).toHaveBeenCalledTimes(130)
})

it('invalidates one-shot monitors on disposal even with no polling timer', async () => {
  let dispose = () => {}
  let make!: typeof createDiskCleanupService
  activate({
    features: { register(_id, implementation) {
      make = (implementation as { createService: typeof createDiskCleanupService }).createService
    } },
    onDispose(stop) { dispose = stop }
  })
  const service = make(diskCleanupHost)
  prune.mockResolvedValue(completed)
  const pending = service.createMonitor(deps())()
  dispose()
  await pending
  await service.createMonitor(deps())()
  expect(fs.existsSync(marker)).toBe(false)
  expect(prune).toHaveBeenCalledTimes(1)
  expect(taskRuns()).toHaveLength(0)
})

it.each([
  ['最新量測：first\nbody\n最新量測：old\nfooter\n', '最新量測：first\nbody\n', '\nfooter\n'],
  ['最新量測：old\nfooter', '', '\nfooter'],
  ['inline 最新量測：old', 'inline 最新量測：old\n', '']
])('replaces only the last complete reading line in %j', async (notes, before, after) => {
  await tick()
  getDb().update(tasks).set({ notes }).where(eq(tasks.id, open().taskId!)).run()
  now += DISK_POLL_MS
  used = 94
  await tick()
  const updated = task().notes!
  expect(updated.startsWith(before)).toBe(true)
  expect(updated.endsWith(after)).toBe(true)
  expect(updated.slice(before.length, updated.length - after.length)).toMatch(/^最新量測：.*94%.*$/)
})

it('folds repeated probes while an archive is stalled, preserving totals and latest reasons', async () => {
  const { monitor, archive } = pressureHost()
  tick = monitor()
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  archive.mockImplementationOnce(async () => { started.resolve(); await gate.promise; return completed })
  let calls = 0
  prune.mockImplementation(async () => ({
    freedBytes: 10, deleted: 1, skipped: { probe: String(++calls) },
    failures: { domain: String(calls), ...(calls === 2 ? { once: 'kept' } : {}) }
  }))
  const pending = tick()
  try {
    await started.promise
    for (let i = 0; i < 24; i++) {
      now += PRUNE_INTERVAL_MS
      await tick()
    }
  } finally { gate.resolve(); await pending }
  const report = log.mock.calls.find(([name]) => name === 'artifact prune failed')
  expect(JSON.parse(String(report?.[1]))).toMatchObject({
    freedBytes: 250, deleted: 25, skipped: { probe: '25' }, failures: { domain: '25', once: 'kept' }
  })
})
