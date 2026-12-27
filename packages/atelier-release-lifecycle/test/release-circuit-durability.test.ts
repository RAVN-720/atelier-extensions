// @vitest-environment node
import './extension'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
// Controls only cross-process timing: when another host's post-commit cleanup of its hold file lands.
const hooks = vi.hoisted(() => ({ afterScan: null as null | ((dir: string) => void), deferRemove: false, deferred: [] as string[] }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    unlinkSync: (path: Parameters<typeof fs.unlinkSync>[0]) => {
      if (hooks.deferRemove && String(path).includes('.release-held-failures/')) return void hooks.deferred.push(String(path))
      return fs.unlinkSync(path)
    },
    readdirSync: (...args: Parameters<typeof fs.readdirSync>) => {
      const names = fs.readdirSync(...args)
      hooks.afterScan?.(String(args[0]))
      return names
    },
  }
})
import Database from 'better-sqlite3'
import { existsSync, mkdirSync, readdirSync, rmSync, mkdtempSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { latchReleaseFailure, ReleaseInvariantError, ReleaseLifecycleStore } from '../src/release-lifecycle-store'

// Desktop and daemon share one SQLite file in WAL mode; a second connection plays the other process.
let root: string, path: string, db: Database.Database, writer: Database.Database, store: ReleaseLifecycleStore
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-circuit-durability-'))
  path = join(root, 'local.db')
  db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 1')
  db.exec("CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,workflow_id TEXT); INSERT INTO tasks VALUES('task','in_progress','workflow')")
  migrateReleaseLifecycle(db)
  writer = new Database(path)
  store = new ReleaseLifecycleStore(db)
  store.setMode(1, 'active', 'test')
  store.enroll({
    taskId: 'task', workflowId: 'workflow', reviewVisitId: 'review', humanVisitId: 'human', subjectDigest: 'd'.repeat(64),
    sourceIssue: { none: 'No issue' }, versionParts: [{ canonicalRepo: 'github.com/team/repo', commit: 'a'.repeat(40) }],
  })
})
afterEach(() => {
  hooks.afterScan = null
  hooks.deferRemove = false
  hooks.deferred = []
  if (db.inTransaction) db.exec('ROLLBACK')
  if (writer.inTransaction) writer.exec('ROLLBACK')
  if (writer.open) writer.close()
  if (db.open) db.close()
  rmSync(root, { recursive: true, force: true })
})

const durable = () => (db.prepare('SELECT circuit_reason FROM release_control WHERE id=1').get() as { circuit_reason: string | null }).circuit_reason
const audits = (kind: string) => (db.prepare('SELECT COUNT(*) AS n FROM release_audit WHERE kind=?').get(kind) as { n: number }).n
const admitted = () => {
  try {
    store.reserveRemote('task', 1, 'another-release', true)
    return true
  } catch {
    return false
  }
}
/** Holds the write lock from the other connection; this connection's writes fail with SQLITE_BUSY. */
function lockFromOtherProcess() {
  writer.exec('BEGIN IMMEDIATE')
  expect(() => db.exec('BEGIN IMMEDIATE')).toThrow(expect.objectContaining({ code: 'SQLITE_BUSY' }))
}
async function untilDurable(limitMs = 2000) {
  const start = Date.now()
  while (!durable() && Date.now() - start < limitMs) await new Promise((resolve) => setTimeout(resolve, 10))
}

const dir = () => `${path}.release-held-failures`
const failures = () =>
  (db.prepare("SELECT payload FROM release_audit WHERE kind='request-failure'").all() as Array<{ payload: string }>).map((r) => JSON.parse(r.payload))
// Let a vanished-hold recheck and any adoption it schedules finish before absence assertions.
const ticks = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)))
/** The other host commits `error` and has not yet removed its hold file. */
function committedByOtherHost(error: Error) {
  hooks.deferRemove = true
  latchReleaseFailure(new ReleaseLifecycleStore(writer), error)
  hooks.deferRemove = false
  expect(hooks.deferred).toHaveLength(1)
  return hooks.deferred[0]
}
/** That host's cleanup lands after this host listed the directory and before it read the file. */
function removeAfterScan(file: string) {
  hooks.afterScan = (scanned) => {
    if (scanned !== dir()) return
    hooks.afterScan = null
    unlinkSync(file)
  }
}
/** A well-formed hold file whose failure was never recorded. */
function unrecordedHold() {
  mkdirSync(dir(), { recursive: true })
  const file = join(dir(), `${randomUUID()}.json`)
  writeFileSync(file, JSON.stringify({ failureId: file.slice(-41, -5), category: 'service', reason: 'timeout' }))
  return file
}

it('holds a directly observed invariant while its first write loses to another writer, then makes it durable once', async () => {
  lockFromOtherProcess()
  latchReleaseFailure(store, new ReleaseInvariantError('retained_evidence_changed'))
  // Not durable yet, but this process already refuses every external operation.
  expect(durable()).toBeNull()
  expect(store.control().circuitReason).toBe('invariant:retained_evidence_changed')
  writer.exec('ROLLBACK')
  expect(admitted()).toBe(false)
  await untilDurable()
  expect(durable()).toBe('invariant:retained_evidence_changed')
  expect(audits('request-failure')).toBe(1)
  expect(audits('request-failure-persisted')).toBe(1)
  expect(admitted()).toBe(false)
  // A restart (fresh connection, no in-process hold) still sees the circuit.
  expect(new ReleaseLifecycleStore(writer).control().circuitReason).toBe('invariant:retained_evidence_changed')
})

it('confirms the held write immediately when another layer reports the same failure after the lock clears', () => {
  const error = new ReleaseInvariantError('retained_evidence_changed')
  lockFromOtherProcess()
  latchReleaseFailure(store, error)
  writer.exec('ROLLBACK')
  latchReleaseFailure(store, error)
  expect(durable()).toBe('invariant:retained_evidence_changed')
  expect(audits('request-failure')).toBe(1)
  expect(admitted()).toBe(false)
})

it('keeps a rolled-back invariant held while its replay meets another writer, then makes it durable once', async () => {
  expect(() =>
    db.transaction(() => {
      latchReleaseFailure(store, new ReleaseInvariantError('retained_evidence_changed'))
      throw new Error('Closure denied')
    })(),
  ).toThrow('Closure denied')
  expect(store.control().circuitReason).toBe('invariant:retained_evidence_changed')
  // The rejected closure released its lock; another valid writer wins it before the replay runs.
  lockFromOtherProcess()
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  expect(durable()).toBeNull()
  expect(store.control().circuitReason).toBe('invariant:retained_evidence_changed')
  expect(admitted()).toBe(false)
  writer.exec('ROLLBACK')
  await untilDurable()
  expect(durable()).toBe('invariant:retained_evidence_changed')
  expect(audits('request-failure')).toBe(1)
  expect(admitted()).toBe(false)
})

it('records a committed in-transaction latch exactly once and never holds an ordinary service failure as a circuit', async () => {
  db.transaction(() => latchReleaseFailure(store, new ReleaseInvariantError('original_issue_link_changed')))()
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  expect(durable()).toBe('invariant:original_issue_link_changed')
  expect(audits('request-failure')).toBe(1)
  expect(audits('request-failure-persisted')).toBe(0)

  const other = mkdtempSync(join(tmpdir(), 'release-circuit-service-'))
  const serviceDb = new Database(join(other, 'local.db'))
  try {
    serviceDb.exec("CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,workflow_id TEXT)")
    migrateReleaseLifecycle(serviceDb)
    const service = new ReleaseLifecycleStore(serviceDb)
    latchReleaseFailure(service, Object.assign(new Error('timeout'), { category: 'service', reason: 'timeout' }))
    expect(service.control().circuitReason).toBeNull()
    expect((serviceDb.prepare("SELECT COUNT(*) AS n FROM release_audit WHERE kind='request-failure'").get() as { n: number }).n).toBe(1)
  } finally {
    serviceDb.close()
    rmSync(other, { recursive: true, force: true })
  }
})

const holds = () => (existsSync(`${path}.release-held-failures`) ? readdirSync(`${path}.release-held-failures`) : [])
const auditsOn = (conn: Database.Database, kind: string) =>
  (conn.prepare('SELECT COUNT(*) AS n FROM release_audit WHERE kind=?').get(kind) as { n: number }).n
const durableOn = (conn: Database.Database) =>
  (conn.prepare('SELECT circuit_reason FROM release_control WHERE id=1').get() as { circuit_reason: string | null }).circuit_reason
const refuses = (host: ReleaseLifecycleStore, scope: string) => {
  try {
    host.reserveRemote('task', 1, scope, true)
    return false
  } catch {
    return true
  }
}
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
/** The hold this connection raised while the other process held the write lock, then the lock clears. */
function heldWhileBusy() {
  lockFromOtherProcess()
  latchReleaseFailure(store, new ReleaseInvariantError('retained_evidence_changed'))
  expect(durable()).toBeNull()
  expect(holds()).toHaveLength(1)
  writer.exec('COMMIT')
}

it('holds every other host on the same file before the deferred write lands, and records it once', async () => {
  heldWhileBusy()
  // The other process won the lock and committed; it must not admit an external write meanwhile.
  const otherHost = new ReleaseLifecycleStore(writer)
  expect(otherHost.control().circuitReason).toBe('invariant:retained_evidence_changed')
  expect(refuses(otherHost, 'other-host')).toBe(true)
  // Both hosts now hold it; whichever writes first records it, the other only confirms.
  await untilDurable()
  await tick(120)
  expect(durable()).toBe('invariant:retained_evidence_changed')
  expect(audits('request-failure')).toBe(1)
  expect(holds()).toEqual([])
  expect(refuses(otherHost, 'other-host')).toBe(true)
  expect(admitted()).toBe(false)
})

it('holds a restarted host when the original process exits before its retry, and the restart makes it durable', async () => {
  heldWhileBusy()
  db.close()
  await tick(100)
  const restarted = new Database(path)
  try {
    const fresh = new ReleaseLifecycleStore(restarted)
    expect(refuses(fresh, 'after-restart')).toBe(true)
    await tick(20)
    expect(durableOn(restarted)).toBe('invariant:retained_evidence_changed')
    expect(auditsOn(restarted, 'request-failure')).toBe(1)
    expect(auditsOn(restarted, 'request-failure-persisted')).toBe(1)
    expect(holds()).toEqual([])
    expect(refuses(fresh, 'after-restart')).toBe(true)
  } finally {
    restarted.close()
  }
})

it('keeps a rolled-back latch held across a restart when its replay lost the lock and the process exited', async () => {
  expect(() =>
    db.transaction(() => {
      latchReleaseFailure(store, new ReleaseInvariantError('original_issue_link_changed'))
      throw new Error('Closure denied')
    })(),
  ).toThrow('Closure denied')
  lockFromOtherProcess()
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  expect(durable()).toBeNull()
  db.close()
  writer.exec('COMMIT')
  const otherHost = new ReleaseLifecycleStore(writer)
  expect(refuses(otherHost, 'other-host')).toBe(true)
  await tick(20)
  expect(durableOn(writer)).toBe('invariant:original_issue_link_changed')
  expect(auditsOn(writer, 'request-failure')).toBe(1)
  expect(holds()).toEqual([])
})

it('holds on an unreadable shared hold as an invariant circuit, ignores an in-flight temporary write and clears a stale one', async () => {
  const dir = `${path}.release-held-failures`
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.tmp-in-flight'), '{"fail')
  expect(store.control().circuitReason).toBeNull()
  expect(admitted()).toBe(true)
  const stale = join(dir, '.tmp-crashed')
  writeFileSync(stale, '{')
  utimesSync(stale, new Date(Date.now() - 7_200_000), new Date(Date.now() - 7_200_000))
  writeFileSync(join(dir, '00000000-0000-0000-0000-000000000000.json'), '{"failureId":"00000000-0000-0000-0000-000000000000","categ')
  expect(store.control().circuitReason).toBe('invariant:held_failure_unreadable')
  expect(admitted()).toBe(false)
  await tick(20)
  expect(durable()).toBe('invariant:held_failure_unreadable')
  expect(audits('request-failure')).toBe(1)
  expect(holds()).toEqual(['.tmp-in-flight'])
  // A repeated look adds nothing.
  store.control()
  await tick(20)
  expect(audits('request-failure')).toBe(1)
})

it('writes no shared hold for an ordinary input error or an in-memory database, and refuses repair while a hold is not durable', async () => {
  latchReleaseFailure(store, new Error('bad input'))
  expect(holds()).toEqual([])
  const memory = new Database(':memory:')
  try {
    memory.exec('CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,workflow_id TEXT)')
    migrateReleaseLifecycle(memory)
    const inMemory = new ReleaseLifecycleStore(memory)
    latchReleaseFailure(inMemory, new ReleaseInvariantError('retained_evidence_changed'))
    expect(inMemory.control().circuitReason).toBe('invariant:retained_evidence_changed')
  } finally {
    memory.close()
  }
  expect(holds()).toEqual([])

  heldWhileBusy()
  const control = new ReleaseLifecycleStore(writer)
  const generation = control.control().generation
  writer.exec('BEGIN IMMEDIATE')
  writer.exec("UPDATE release_control SET mode='shadow' WHERE id=1")
  writer.exec("UPDATE release_control SET circuit_reason='auth:earlier' WHERE id=1")
  writer.exec('COMMIT')
  // Clearing the earlier circuit now would let the pending one latch right after the repair.
  expect(() => control.repairCircuit(generation, 'receipt')).toThrow(/仍在寫入/)
  await untilDurable()
  await tick(120)
  expect(holds()).toEqual([])
})

// Another host's post-commit cleanup of its hold file racing this host's directory scan.
it.each([
  ['an ordinary service failure', Object.assign(new Error('timeout'), { category: 'service', reason: 'timeout' }), null],
  ['a latched invariant', new ReleaseInvariantError('retained_evidence_changed'), 'invariant:retained_evidence_changed'],
] as const)('reads a hold the other host removed after recording %s as finished, adding no circuit of its own', async (_, error, circuit) => {
  removeAfterScan(committedByOtherHost(error))
  expect(store.control().circuitReason).toBe(circuit)
  await ticks()
  expect(durable()).toBe(circuit)
  expect(failures()).toHaveLength(1)
  expect(failures()[0]).toMatchObject({ category: error.category, reason: error.reason })
})

it('reads a hold another adopting host finished and removed as finished', async () => {
  // A host exited holding an ordinary failure; another host adopts and removes it while this one scans.
  const file = unrecordedHold()
  const adopter = new ReleaseLifecycleStore(writer)
  expect(adopter.control().circuitReason).toBeNull()
  hooks.deferRemove = true
  await vi.waitFor(() => expect(hooks.deferred).toEqual([file]), { interval: 10, timeout: 2000 })
  hooks.deferRemove = false
  removeAfterScan(file)
  expect(store.control().circuitReason).toBeNull()
  await ticks()
  expect(durable()).toBeNull()
  expect(failures()).toHaveLength(1)
})

it('still holds as unreadable a hold that vanished with no recorded failure', async () => {
  removeAfterScan(unrecordedHold())
  expect(store.control().circuitReason).toBe('invariant:held_failure_unreadable')
  await untilDurable()
  expect(durable()).toBe('invariant:held_failure_unreadable')
  expect(failures()).toEqual([expect.objectContaining({ category: 'invariant', reason: 'held_failure_unreadable' })])
})

it('holds the one call whose transaction snapshot predates the other host commit, then reads the hold as finished', async () => {
  db.exec('BEGIN')
  store.control()
  removeAfterScan(committedByOtherHost(Object.assign(new Error('timeout'), { category: 'service', reason: 'timeout' })))
  // This snapshot cannot see the other host's commit yet: refuse, record nothing.
  expect(store.control().circuitReason).toBe('invariant:held_failure_verifying')
  db.exec('COMMIT')
  await ticks()
  expect(store.control().circuitReason).toBeNull()
  expect(durable()).toBeNull()
  expect(failures()).toHaveLength(1)
})

it('latches as unreadable a hold that vanished inside a transaction and is still unrecorded once it ends', async () => {
  db.exec('BEGIN')
  store.control()
  removeAfterScan(unrecordedHold())
  expect(store.control().circuitReason).toBe('invariant:held_failure_verifying')
  expect(failures()).toHaveLength(0)
  db.exec('COMMIT')
  await untilDurable()
  expect(durable()).toBe('invariant:held_failure_unreadable')
  expect(failures()).toHaveLength(1)
})

it('releases the scheduled retry when a held failure becomes durable early', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const error = new ReleaseInvariantError('retained_evidence_changed')
    lockFromOtherProcess()
    latchReleaseFailure(store, error)
    expect(vi.getTimerCount()).toBe(1)
    writer.exec('ROLLBACK')
    latchReleaseFailure(store, error)
    expect(audits('request-failure')).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})
