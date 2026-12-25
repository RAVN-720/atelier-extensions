import { createHash, randomUUID } from 'node:crypto'
import { requestAllowed, runnerAllowed, getDb, text, key, repo, commit, timestamp, ValidationError, isDeploymentProviderId, ReleaseInvariantError, ReleaseWait } from './host'
import type Database from 'better-sqlite3'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ObservationDecision,
  LifecycleEvidenceReceipt,
  ReleaseSubject,
  ReleaseMode,
  ReleaseRoundClaim,
  ReleaseRoundSubmission,
  ReleaseEffectKind,
  ReleaseVersionPart,
} from '@atelier-shared/release-lifecycle'
import type { ReleaseTrackerFailureCategory } from '@atelier/extension-sdk'
type Lifecycle = {
  id: string
  task_id: string
  generation: number
  workflow_id: string
  subject_digest: string
  subject: string
  state: string
  plan_revision: number
}
type Round = {
  lifecycle_id: string
  plan_revision: number
  slot_id: string
  due_at: number
  status: string
  fence: number
  visit_id: string | null
  lease_until: number | null
  result: string | null
  definition: string
}
type Effect = {
  id: string
  lifecycle_id: string
  kind: ReleaseEffectKind
  logical_key: string
  payload: string
  payload_hash: string
  state: string
  fence: number
  mode_generation: number | null
  remote_id: string | null
  readback: string | null
  next_at: number
}
/**
 * service: counts toward the 5-in-15-minutes circuit. auth/scope/invariant latch the
 * persisted global circuit immediately; only an explicit repair clears it, never a restart.
 */
export type ReleaseFailureCategory = ReleaseTrackerFailureCategory
const FAILURE_CATEGORIES: readonly ReleaseFailureCategory[] = ['service', 'auth', 'scope', 'invariant']
/** Host-owned identities: an invariant break (changed issue link, foreign/changed evidence) and a durable wait. */
export { ReleaseInvariantError, ReleaseWait }
const latchedFailures = new WeakSet<object>()
type ClassifiedFailure = { reason: string; category: ReleaseFailureCategory; retryAt?: number; failureId: string }
/** `file` names the shared hold file when it is not this failure's own (an unreadable one). */
type HeldFailure = ClassifiedFailure & { attempts: number; shared: boolean; file?: string; transient?: boolean }
/**
 * Classified failures not yet confirmed durable, keyed per connection. A latching one already holds this
 * process (control() reports it) and is dropped only once its audit row is readable from the file.
 */
const pendingFailures = new WeakMap<Database.Database, Map<string, HeldFailure>>()
const persistTimers = new WeakMap<Database.Database, ReturnType<typeof setTimeout>>()
const adoptionsQueued = new WeakSet<Database.Database>()
const PERSIST_RETRY_BASE_MS = 50
const PERSIST_RETRY_MAX_MS = 30_000
const HELD_FILE = /^[0-9a-f-]{36}\.json$/
const HELD_MAX_BYTES = 4096
const HELD_SCAN_MAX = 200
const HELD_TMP_STALE_MS = 3_600_000
const durableFailure = (db: Database.Database, failureId: string) =>
  !!db.prepare("SELECT 1 FROM release_audit WHERE kind='request-failure' AND json_extract(payload,'$.failureId')=?").get(failureId)
/**
 * Write-ahead hold shared by every connection to the same database file (desktop and daemon) and by a
 * restarted host: one small file per classified failure beside the database, written atomically and
 * flushed before any SQL write, removed only once that failure's audit row is durable. An in-memory
 * database has no file to share and keeps the process hold only.
 */
const heldDirectory = (db: Database.Database) => (db.memory || !db.name ? null : `${db.name}.release-held-failures`)
function writeHeldFile(db: Database.Database, failure: ClassifiedFailure): boolean {
  const dir = heldDirectory(db)
  if (!dir) return false
  const tmp = join(dir, `.tmp-${failure.failureId}`)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const fd = openSync(tmp, 'wx', 0o600)
    try {
      const { reason, category, retryAt, failureId } = failure
      writeSync(fd, JSON.stringify({ failureId, category, reason, retryAt }))
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, join(dir, `${failure.failureId}.json`))
    try {
      const d = openSync(dir, 'r')
      try {
        fsyncSync(d)
      } finally {
        closeSync(d)
      }
    } catch {
      /* Directory flush is best effort where the platform refuses it. */
    }
    return true
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      /* Nothing written. */
    }
    console.warn(`[release] shared circuit hold not written (${failure.category}:${failure.reason}):`, (error as { code?: string })?.code ?? error)
    return false
  }
}
function removeHeldFile(db: Database.Database, failure: HeldFailure): void {
  const dir = heldDirectory(db)
  if (!dir) return
  try {
    unlinkSync(join(dir, failure.file ?? `${failure.failureId}.json`))
  } catch (error) {
    if ((error as { code?: string })?.code !== 'ENOENT') console.warn('[release] durable circuit hold not removed:', (error as { code?: string })?.code ?? error)
  }
}
/**
 * Every held failure another connection or an earlier process left beside the file. A file that cannot be
 * read back as one classified failure (truncated, oversized, foreign) holds as an invariant circuit rather
 * than being ignored; an in-flight temporary write is not a hold, a stale one is cleaned up.
 */
function sharedHeldFailures(db: Database.Database): HeldFailure[] {
  const dir = heldDirectory(db)
  if (!dir || !existsSync(dir)) return []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return [unreadableHold('directory')]
  }
  const held: HeldFailure[] = []
  for (const name of names.slice(0, HELD_SCAN_MAX)) {
    const path = join(dir, name)
    if (name.startsWith('.tmp-')) {
      try {
        if (statSync(path).mtimeMs < Date.now() - HELD_TMP_STALE_MS) unlinkSync(path)
      } catch {
        /* Gone already. */
      }
      continue
    }
    const failure = readHeldFile(db, path, name)
    if (failure) held.push(failure)
  }
  if (names.length > HELD_SCAN_MAX) held.push(unreadableHold('overflow'))
  return held
}
function readHeldFile(db: Database.Database, path: string, name: string): HeldFailure | null {
  try {
    if (!HELD_FILE.test(name) || statSync(path).size > HELD_MAX_BYTES) return unreadableHold(name)
    const v = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    if (
      !v ||
      `${v.failureId}.json` !== name ||
      !FAILURE_CATEGORIES.includes(v.category as ReleaseFailureCategory) ||
      typeof v.reason !== 'string' ||
      !/^[A-Za-z0-9_.:-]{1,160}$/.test(v.reason) ||
      (v.retryAt !== undefined && !Number.isSafeInteger(v.retryAt))
    )
      return unreadableHold(name)
    return {
      failureId: v.failureId as string,
      category: v.category as ReleaseFailureCategory,
      reason: v.reason,
      retryAt: v.retryAt as number | undefined,
      attempts: 1,
      shared: true,
    }
  } catch (error) {
    return (error as { code?: string })?.code === 'ENOENT' && HELD_FILE.test(name) ? vanishedHold(db, name) : unreadableHold(name)
  }
}
/**
 * A listed hold gone before it was read. A host removes its file only once that failure's audit row is
 * committed, so a committed row means the hold was finished and cleaned up normally. Without one it was
 * removed some unsupported way and holds as unreadable. Inside a transaction this connection's snapshot
 * may predate the other host's commit, so that call is held and the hold is checked again once the
 * transaction ends.
 */
function vanishedHold(db: Database.Database, name: string): HeldFailure | null {
  const failureId = name.slice(0, -'.json'.length)
  if (durableFailure(db, failureId)) return null
  if (!db.inTransaction) return unreadableHold(name)
  const recheck = () => {
    if (!db.open) return
    if (db.inTransaction) return void setImmediate(recheck)
    const dir = heldDirectory(db)
    if (durableFailure(db, failureId) || (dir && existsSync(join(dir, name)))) return
    adoptSharedHolds(new ReleaseLifecycleStore(db), [unreadableHold(name)])
  }
  setImmediate(recheck)
  return { failureId, category: 'invariant', reason: 'held_failure_verifying', attempts: 1, shared: true, file: name, transient: true }
}
/** Its failure identity derives from the file name, so every host adopting it records it once. */
function unreadableHold(name: string): HeldFailure {
  const failureId = `held-file:${createHash('sha256').update(name).digest('hex').slice(0, 32)}`
  return { failureId, category: 'invariant', reason: 'held_failure_unreadable', attempts: 1, shared: true, file: name }
}
/**
 * Writes every held failure that is not yet durable. A write that loses to another connection (desktop and
 * daemon share the file) or meets any other error stays held, in process and in the shared hold file, and
 * is retried on a capped backoff, or sooner when another layer reports the same failure or another host
 * sees the hold; the hold is never dropped on a failed write.
 */
function persistPendingFailures(store: ReleaseLifecycleStore): void {
  const db = store.db
  const pending = pendingFailures.get(db)
  if (!pending?.size) return
  // Still inside a transaction (an unusual async caller): try again once the stack unwinds.
  if (db.inTransaction) return void setImmediate(() => persistPendingFailures(store))
  let next = 0
  for (const [failureId, failure] of [...pending]) {
    if (!failure.shared) failure.shared = writeHeldFile(db, failure)
    try {
      // Check and write under one write lock: another host adopting the same hold must not record it twice.
      db.transaction(() => {
        // A committed caller already stored it; writing again would count the same failure twice.
        if (durableFailure(db, failureId)) return
        store.recordClassifiedFailure(failure)
        if (failure.attempts > 0)
          store.audit('request-failure-persisted', null, { failureId, category: failure.category, attempts: failure.attempts })
      }).immediate()
      pending.delete(failureId)
      removeHeldFile(db, failure)
    } catch (error) {
      failure.attempts += 1
      next = Math.max(next, Math.min(PERSIST_RETRY_MAX_MS, PERSIST_RETRY_BASE_MS * 2 ** Math.min(failure.attempts - 1, 10)))
      console.warn(`[release] circuit not yet durable (${failure.category}:${failure.reason}, attempt ${failure.attempts}):`, (error as { code?: string })?.code ?? error)
    }
  }
  if (!next || persistTimers.has(db)) return
  const timer = setTimeout(() => {
    persistTimers.delete(db)
    if (db.open) persistPendingFailures(new ReleaseLifecycleStore(db, store.now))
  }, next)
  timer.unref?.()
  persistTimers.set(db, timer)
}
/** Takes over holds this connection did not raise, so whichever host sees one first makes it durable. */
function adoptSharedHolds(store: ReleaseLifecycleStore, held: HeldFailure[]): void {
  const pending = pendingFailures.get(store.db) ?? new Map<string, HeldFailure>()
  pendingFailures.set(store.db, pending)
  let added = false
  for (const failure of held)
    if (!failure.transient && !pending.has(failure.failureId)) {
      pending.set(failure.failureId, failure)
      added = true
    }
  if (!added || adoptionsQueued.has(store.db)) return
  adoptionsQueued.add(store.db)
  setImmediate(() => {
    adoptionsQueued.delete(store.db)
    if (store.db.open) persistPendingFailures(store)
  })
}
/**
 * A latching failure not yet durable holds every host: this process's own, or one any connection to the
 * same file (including an earlier, exited process) left in the shared hold.
 */
function pendingCircuit(store: ReleaseLifecycleStore): string | null {
  const latching = (failures: Iterable<HeldFailure>) => {
    for (const failure of failures) if (failure.category !== 'service') return `${failure.category}:${failure.reason}`
    return null
  }
  const own = latching(pendingFailures.get(store.db)?.values() ?? [])
  if (own) return own
  const shared = sharedHeldFailures(store.db)
  if (!shared.length) return null
  adoptSharedHolds(store, shared)
  return latching(shared)
}
/**
 * The one place a classified failure reaches the circuit. Each error object is recorded once, however
 * many layers see it; caller input errors carry no category and never latch. The failure is held in
 * process and in the shared hold file before any SQL write, and released only once its audit row is
 * durable: inside a caller's transaction the write joins it and is confirmed (or replayed) right after
 * that transaction ends, so a rejected operation's rollback cannot erase it; a write that meets a busy or
 * failing database retries, and another host or a restart sees and finishes the hold meanwhile.
 */
export function latchReleaseFailure(store: ReleaseLifecycleStore, error: unknown): void {
  if (!error || typeof error !== 'object') return
  // Another layer seeing the same failure is a good moment to confirm a held write.
  if (latchedFailures.has(error)) return persistPendingFailures(store)
  const { category, reason, retryAt } = error as { category?: unknown; reason?: unknown; retryAt?: unknown }
  if (!FAILURE_CATEGORIES.includes(category as ReleaseFailureCategory) || typeof reason !== 'string') return
  latchedFailures.add(error)
  const failure: HeldFailure = {
    reason,
    category: category as ReleaseFailureCategory,
    retryAt: typeof retryAt === 'number' ? retryAt : undefined,
    failureId: randomUUID(),
    attempts: 0,
    shared: false,
  }
  const pending = pendingFailures.get(store.db) ?? new Map<string, HeldFailure>()
  pendingFailures.set(store.db, pending)
  pending.set(failure.failureId, failure)
  failure.shared = writeHeldFile(store.db, failure)
  if (!store.db.inTransaction) return persistPendingFailures(store)
  try {
    store.recordClassifiedFailure(failure)
  } catch {
    /* Held above; confirmed or retried once the caller's transaction ends. */
  }
  queueMicrotask(() => persistPendingFailures(store))
}
const fail = (message: string): never => {
  throw new ValidationError(message)
}
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const bounded = (v: unknown, max = 262144) => {
  let s: string
  try {
    s = JSON.stringify(v)
  } catch {
    return fail('資料無法序列化。')
  }
  if (!s || Buffer.byteLength(s) > max) fail('資料過大。')
  return s
}
const strings = (v: unknown, max = 100): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= max && v.every((x) => text(x)) && new Set(v).size === v.length
type BlockedEffect = { id: string; lifecycle_id: string; payload_hash: string; readback: string | null; subject_digest: string }
/** Accepted PASS carries forward only while its recorded checks cover the current required criteria. */
function passingCriteriaCovered(resultJson: string | null, criteria: unknown): boolean {
  if (!resultJson || !strings(criteria)) return false
  let result: ReleaseRoundSubmission
  try {
    result = JSON.parse(resultJson) as ReleaseRoundSubmission
  } catch {
    return false
  }
  if (
    !result ||
    result.result !== 'pass' ||
    !strings(result.evidenceIds) ||
    !Array.isArray(result.checks) ||
    result.checks.length < 1 ||
    result.checks.length > 100
  )
    return false
  if (
    result.checks.some(
      (check) =>
        !check ||
        !text(check.name) ||
        check.result !== 'pass' ||
        !strings(check.evidenceIds) ||
        check.evidenceIds.some((id) => !result.evidenceIds.includes(id)),
    )
  )
    return false
  return criteria.every((criterion) => result.checks.some((check) => check.name === criterion))
}
const versions = (v: unknown): v is ReleaseVersionPart[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((p) => p && repo(p.canonicalRepo) && commit(p.commit)) &&
  new Set(v.map((p) => p.canonicalRepo)).size === v.length
const sameVersions = (a: ReleaseVersionPart[], b: ReleaseVersionPart[]) =>
  hash([...a].sort((x, y) => x.canonicalRepo.localeCompare(y.canonicalRepo))) ===
  hash([...b].sort((x, y) => x.canonicalRepo.localeCompare(y.canonicalRepo)))
export function validateObservationDecision(value: unknown): asserts value is ObservationDecision {
  bounded(value)
  const d = value as ObservationDecision | null
  if (
    !d ||
    typeof d !== 'object' ||
    typeof d.required !== 'boolean' ||
    !text(d.rationale) ||
    !text(d.originalProblem) ||
    !strings(d.criteria) ||
    !Array.isArray(d.slots) ||
    d.slots.length > 1000 ||
    d.required !== d.slots.length > 0
  )
    fail('觀察計畫缺少理由、原問題、條件或必要時程。')
  const ids = new Set<string>()
  for (const s of d!.slots) {
    if (
      !s ||
      !key(s.slotId) ||
      s.slotId === 'initial' ||
      ids.has(s.slotId) ||
      !text(s.window) ||
      !text(s.latePolicy) ||
      !text(s.method) ||
      !strings(s.passCriteria)
    )
      fail('觀察時段缺漏、重複或內容過長。')
    timestamp(s.dueAt)
    ids.add(s.slotId)
  }
}
/** Internal host API: caller scope, real provider proof and image decoding must be established by adapters before calling. */
export class ReleaseLifecycleStore {
  constructor(
    readonly db: Database.Database,
    readonly now: () => number = Date.now,
  ) {}
  control() {
    const r = this.db
      .prepare(
        'SELECT mode,generation,circuit_reason AS circuitReason,cooldown_until AS cooldownUntil,failures,recovery_required AS recoveryRequired,probe_scope AS probeScope,probe_until AS probeUntil FROM release_control WHERE id=1',
      )
      .get() as
      | {
          mode: ReleaseMode
          generation: number
          circuitReason: string | null
          cooldownUntil: number
          failures: string
          recoveryRequired: number
          probeScope: string | null
          probeUntil: number
        }
      | undefined
    if (!r || !['shadow', 'active', 'off'].includes(r.mode) || !Number.isSafeInteger(r.generation))
      return fail('發布控制資料缺失或損毀。')
    return r.circuitReason ? r : { ...r, circuitReason: pendingCircuit(this) }
  }
  /**
   * Whether a committed result stamped with `issuedModeGeneration` still carries authority. The current
   * mode generation does; an earlier one only once this lifecycle generation has been re-attested under
   * the current mode generation. Results, tokens and handoffs are never rewritten to renew authority.
   */
  authorityCurrent(lifecycleId: string, generation: number, issuedModeGeneration: unknown): boolean {
    const current = this.control().generation
    if (!Number.isSafeInteger(issuedModeGeneration)) return false
    const issued = issuedModeGeneration as number
    if (issued < 1 || issued > current) return false
    return issued === current || this.reattested(lifecycleId, generation)
  }
  reattested(lifecycleId: string, generation: number): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM release_reattestations WHERE lifecycle_id=? AND generation=? AND mode_generation=?')
      .get(lifecycleId, generation, this.control().generation)
  }
  /**
   * Records that the host re-read this lifecycle under the current active mode generation. Callers do the
   * re-reading first; this only refuses a stale lifecycle or mode and keeps one row per mode generation.
   */
  recordReattestation(taskId: string, generation: number, modeGeneration: number, payload: Record<string, unknown>): boolean {
    return this.db
      .transaction(() => {
        const l = this.scope(taskId, generation)
        if (this.control().generation !== modeGeneration) fail('控制版本已變更。')
        const inserted = this.db
          .prepare('INSERT OR IGNORE INTO release_reattestations VALUES(?,?,?,?,?,?)')
          .run(randomUUID(), l.id, generation, modeGeneration, bounded(payload, 16384), this.now()).changes
        if (inserted) this.audit('release-reattested', l.id, { generation, modeGeneration, ...payload })
        return inserted === 1
      })
      .immediate()
  }
  audit(kind: string, lifecycleId: string | null, payload: unknown) {
    this.db
      .prepare('INSERT INTO release_audit VALUES(?,?,?,?,?)')
      .run(randomUUID(), lifecycleId, kind, bounded(payload, 16384), this.now())
  }
  lifecycle(taskId: string): Lifecycle | undefined {
    if (!key(taskId)) fail('任務識別無效。')
    return this.db.prepare("SELECT * FROM release_lifecycles WHERE task_id=? AND state='active'").get(taskId) as
      Lifecycle | undefined
  }
  scope(taskId: string, generation: number, active = true): Lifecycle {
    const l = this.lifecycle(taskId)
    if (!l || l.generation !== generation) return fail('發布版本已失效或不存在。')
    const task = this.db.prepare('SELECT status,workflow_id FROM tasks WHERE id=?').get(taskId) as
      | {
          status: string
          workflow_id: string
        }
      | undefined
    if (!task || task.status !== 'in_progress' || task.workflow_id !== l.workflow_id)
      return fail('任務已取消、完成或更換流程。')
    const c = this.control()
    if (active && (c.mode !== 'active' || c.circuitReason || c.cooldownUntil > this.now()))
      throw new ReleaseWait('發布驗證尚未啟用或已暫停。', Math.max(this.now() + 60000, c.cooldownUntil))
    return l
  }
  enroll(subject: ReleaseSubject): Lifecycle {
    bounded(subject)
    if (
      !key(subject.taskId) ||
      !key(subject.workflowId) ||
      !key(subject.reviewVisitId) ||
      !key(subject.humanVisitId) ||
      !/^[a-f0-9]{64}$/.test(subject.subjectDigest) ||
      !versions(subject.versionParts)
    )
      fail('發布對象無效。')
    const issue = subject.sourceIssue
    if (!issue || !('none' in issue ? text(issue.none) : key(issue.id) && key(issue.teamId) && key(issue.workspaceId)
      && (issue.provider === undefined || isDeploymentProviderId(issue.provider))))
      fail('缺少原始議題或不適用原因。')
    return this.db
      .transaction(() => {
        const prior = this.lifecycle(subject.taskId)
        if (prior) {
          if (prior.subject_digest !== subject.subjectDigest || prior.subject !== bounded(subject))
            fail('更換發布對象必須先明確撤銷舊版本。')
          return prior
        }
        const generation =
          ((
            this.db
              .prepare('SELECT MAX(generation) AS n FROM release_lifecycles WHERE task_id=?')
              .get(subject.taskId) as {
              n: number | null
            }
          ).n ?? 0) + 1
        const id = randomUUID()
        this.db
          .prepare(
            'INSERT INTO release_lifecycles(id,task_id,generation,workflow_id,subject_digest,subject,created_at) VALUES(?,?,?,?,?,?,?)',
          )
          .run(id, subject.taskId, generation, subject.workflowId, subject.subjectDigest, bounded(subject), this.now())
        this.db
          .prepare(
            "INSERT INTO release_rounds(lifecycle_id,plan_revision,slot_id,due_at,definition,created_at) VALUES(?,0,'initial',?,?,?)",
          )
          .run(id, this.now(), JSON.stringify({ slotId: 'initial', window: 'initial production check' }), this.now())
        this.audit('enrolled', id, { generation, subjectDigest: subject.subjectDigest })
        return this.scope(subject.taskId, generation, false)
      })
      .immediate()
  }
  setMode(expectedGeneration: number, mode: ReleaseMode, activationReceipt: string) {
    if (!['active', 'shadow', 'off'].includes(mode) || !text(activationReceipt, 160)) fail('缺少模式變更證據。')
    return this.db
      .transaction(() => {
        const c = this.control()
        if (c.generation !== expectedGeneration) fail('控制版本已變更。')
        if (mode === 'active' && c.circuitReason) fail('熔斷仍待修復。')
        this.db
          .prepare(
            'UPDATE release_control SET mode=?,generation=generation+1,activation_receipt=? WHERE id=1 AND generation=?',
          )
          .run(mode, activationReceipt, expectedGeneration)
        this.audit('mode', null, { mode, activationReceipt })
        return this.control()
      })
      .immediate()
  }
  /** Clears a latched circuit only outside active mode; writes still wait for a read-only recovery probe. */
  repairCircuit(expectedGeneration: number, repairReceipt: string) {
    if (!text(repairReceipt, 160)) fail('缺少熔斷修復證據。')
    return this.db
      .transaction(() => {
        const c = this.control()
        if (c.generation !== expectedGeneration) fail('控制版本已變更。')
        if (!c.circuitReason) fail('目前沒有待修復的熔斷。')
        // A hold not yet durable would latch again right after this repair.
        if (pendingCircuit(this)) fail('熔斷仍在寫入，請稍後再修復。')
        if (c.mode === 'active') fail('請先切換為暫停或僅記錄模式再修復熔斷。')
        this.db
          .prepare(
            "UPDATE release_control SET circuit_reason=NULL,failures='[]',cooldown_until=0,recovery_required=1,probe_scope=NULL,probe_until=0,generation=generation+1 WHERE id=1 AND generation=?",
          )
          .run(expectedGeneration)
        this.resumeBlockedEffects(repairReceipt)
        this.audit('circuit-repaired', null, { previous: c.circuitReason, repairReceipt })
        return this.control()
      })
      .immediate()
  }
  /**
   * Operator-only, scoped to one operation: an effect a service error blocked (no global circuit, for
   * example an unusable issue read or a remote comment a person has since restored) resumes under its
   * original identity and payload once the operator records the repaired cause. A latched circuit is
   * repaired as a whole instead. Nothing is sent here.
   */
  repairBlockedEffect(effectId: string, repairReceipt: string) {
    if (!key(effectId) || !text(repairReceipt, 160)) fail('缺少操作修復證據。')
    return this.db
      .transaction(() => {
        if (this.control().circuitReason) fail('熔斷仍待修復，請先修復熔斷。')
        const row = this.db
          .prepare(
            "SELECT e.id,e.lifecycle_id,e.payload_hash,e.readback,l.subject_digest FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE e.id=? AND e.state='blocked' AND l.state='active'",
          )
          .get(effectId) as BlockedEffect | undefined
        if (!row) fail('找不到待修復的外部回報。')
        return this.rearmBlockedEffect(row!, repairReceipt, 'effect')
      })
      .immediate()
  }
  /** A circuit repair re-arms every effect the circuit blocked; see rearmBlockedEffect. */
  private resumeBlockedEffects(repairReceipt: string): void {
    // Keep only the ordered identity snapshot across updates. No live cursor
    // can observe its own writes, and large checkpoints die after each repair.
    const ids = this.db.prepare(
      "SELECT e.id FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE e.state='blocked' AND l.state='active'",
    ).pluck().all() as string[]
    const detail = this.db.prepare(
      "SELECT e.id,e.lifecycle_id,e.payload_hash,e.readback,l.subject_digest FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE e.id=? AND e.state='blocked' AND l.state='active'",
    )
    for (const id of ids) {
      const row = detail.get(id) as BlockedEffect | undefined
      if (row) this.rearmBlockedEffect(row, repairReceipt, 'circuit')
    }
  }
  /**
   * Keeps the effect's id, logical key and frozen payload. An intent that provably never left the process
   * gets a repair-bound safe retry; anything that might have reached Linear is only read back first.
   * Writes still pass the normal admission (active mode, no circuit, read-only probe after a circuit).
   */
  private rearmBlockedEffect(row: BlockedEffect, repairReceipt: string, scope: 'circuit' | 'effect') {
    let readback: Record<string, unknown> = {}
    try {
      const parsed = row.readback ? JSON.parse(row.readback) : {}
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) readback = parsed
      else throw new Error('not an object')
    } catch {
      // An unreadable checkpoint cannot prove anything stayed local: read back only.
      readback = { unreadableCheckpoint: true }
    }
    const unsent = readback.blockedDispatch === 'none' && !readback.unreadableCheckpoint
    const { safeRetry: _old, ...rest } = readback
    const next = unsent
      ? {
          ...rest,
          safeRetry: {
            kind: 'no_mutation_dispatched',
            repairReceipt,
            payloadHash: row.payload_hash,
            subjectDigest: row.subject_digest,
          },
        }
      : { ...rest, repairReceipt }
    const state = unsent ? 'pending' : 'uncertain'
    this.db
      .prepare("UPDATE release_effects SET state=?,next_at=0,readback=? WHERE id=? AND state='blocked'")
      .run(state, bounded(next, 65536), row.id)
    const resume = unsent ? 'safe_retry' : 'readback_first'
    this.audit('effect-repair-resume', row.lifecycle_id, { effectId: row.id, resume, repairReceipt, scope })
    return { effectId: row.id, state, resume }
  }
  cancel(taskId: string, generation: number, superseded = false) {
    const l = this.scope(taskId, generation, false)
    this.db
      .transaction(() => {
        this.db
          .prepare('UPDATE release_lifecycles SET state=? WHERE id=?')
          .run(superseded ? 'superseded' : 'canceled', l.id)
        this.db
          .prepare(
            "UPDATE release_rounds SET status='canceled',fence=fence+1 WHERE lifecycle_id=? AND status NOT IN ('pass','superseded')",
          )
          .run(l.id)
        this.audit('revoked', l.id, { superseded })
      })
      .immediate()
  }
  registerEvidence(receipt: LifecycleEvidenceReceipt) {
    bounded(receipt)
    const l = this.scope(receipt.taskId, receipt.generation, false)
    if (
      !key(receipt.id) ||
      !key(receipt.visitId) ||
      receipt.subjectDigest !== l.subject_digest ||
      !text(receipt.path, 8192) ||
      !/^[a-f0-9]{64}$/.test(receipt.sha256) ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(receipt.mime) ||
      !Number.isSafeInteger(receipt.bytes) ||
      receipt.bytes < 1 ||
      receipt.bytes > 12 * 1024 * 1024 ||
      ![receipt.width, receipt.height].every((x) => Number.isSafeInteger(x) && x > 0) ||
      receipt.width * receipt.height > 40000000 ||
      !text(receipt.environment, 200) ||
      !text(receipt.scenario) ||
      !text(receipt.redaction) ||
      !text(receipt.relevance) ||
      !versions(receipt.versionParts)
    )
      fail('截圖證據無效或超過限制。')
    timestamp(receipt.capturedAt)
    const subject = JSON.parse(l.subject) as ReleaseSubject
    if (
      receipt.versionParts.some(
        (part) =>
          !subject.versionParts.some(
            (expected) => expected.canonicalRepo === part.canonicalRepo && expected.commit === part.commit,
          ),
      )
    )
      fail('截圖與發布版本不符。')
    const old = this.db.prepare('SELECT payload FROM release_evidence WHERE id=?').get(receipt.id) as
      | {
          payload: string
        }
      | undefined
    if (old && old.payload !== bounded(receipt)) fail('截圖識別已被不同內容使用。')
    this.db
      .prepare('INSERT OR IGNORE INTO release_evidence VALUES(?,?,?,?)')
      .run(receipt.id, l.id, bounded(receipt), this.now())
    return receipt.id
  }
  /** Provider adapters own these immutable receipts; never expose this method as an agent assertion. */
  setProof(
    taskId: string,
    generation: number,
    kind: 'merge' | 'deployment' | 'version' | 'independent_review',
    payload: Record<string, unknown>,
  ): string {
    const l = this.scope(taskId, generation)
    const id = randomUUID()
    if (payload.subjectDigest !== l.subject_digest) fail('證據對象不符。')
    if (kind === 'version' && !versions(payload.versionParts)) fail('缺少實際受驗版本。')
    const stored =
      kind === 'independent_review'
        ? { ...payload, planRevision: l.plan_revision, roundDigest: this.roundDigest(l) }
        : payload
    this.db.prepare('INSERT INTO release_proofs VALUES(?,?,?,?,?)').run(id, l.id, kind, bounded(stored), this.now())
    return id
  }
  submitPlan(
    taskId: string,
    generation: number,
    expectedRevision: number,
    decision: ObservationDecision,
  ): {
    revision: number
  } {
    validateObservationDecision(decision)
    return this.db
      .transaction(() => {
        const l = this.scope(taskId, generation)
        this.assertPlanMutable(l)
        if (l.plan_revision !== expectedRevision) fail('觀察計畫已更新，請重新讀取。')
        if (expectedRevision > 0) {
          if (!text(decision.supersessionReason)) fail('替換計畫須說明原因。')
          const old = JSON.parse(
            (
              this.db
                .prepare('SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=?')
                .get(l.id, expectedRevision) as {
                decision: string
              }
            ).decision,
          ) as ObservationDecision
          // Required criteria and stable slots survive revisions; a failed requirement cannot disappear.
          if (
            old.criteria.some((c) => !decision.criteria.includes(c)) ||
            old.slots.some(
              (s) =>
                !decision.slots.some(
                  (n) =>
                    n.slotId === s.slotId &&
                    n.window === s.window &&
                    JSON.stringify(n.passCriteria) === JSON.stringify(s.passCriteria),
                ),
            )
          )
            fail('新計畫不可移除原有必要查驗條件或時段。')
        }
        const initial = this.db
          .prepare(
            "SELECT status,result FROM release_rounds WHERE lifecycle_id=? AND plan_revision=0 AND slot_id='initial'",
          )
          .get(l.id) as { status: string; result: string | null } | undefined
        if (initial?.status === 'pass' && !passingCriteriaCovered(initial.result, decision.criteria))
          fail('已通過的首輪未涵蓋新增條件；請將新查驗列為必要觀察時段，保留既有驗證結果。')
        const revision = expectedRevision + 1
        this.db.prepare('INSERT INTO release_plans VALUES(?,?,?,?)').run(l.id, revision, bounded(decision), this.now())
        for (const slot of decision.slots) {
          const prior = this.db
            .prepare('SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?')
            .get(l.id, expectedRevision, slot.slotId) as Round | undefined
          // A PASS carries only with verifiable provenance; otherwise the slot is checked again.
          const origin =
            prior?.status === 'pass' && JSON.stringify(JSON.parse(prior.definition)) === JSON.stringify(slot)
              ? this.carryOrigin(l.id, prior)
              : null
          this.db
            .prepare(
              'INSERT INTO release_rounds(lifecycle_id,plan_revision,slot_id,due_at,status,visit_id,result,definition,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
            )
            .run(
              l.id,
              revision,
              slot.slotId,
              timestamp(slot.dueAt),
              origin ? 'pass' : 'pending',
              origin ? origin.visitId : null,
              origin ? prior!.result : null,
              bounded(slot),
              this.now(),
            )
          if (origin)
            this.db
              .prepare('INSERT INTO release_round_carries VALUES(?,?,?,?,?,?,?,?,?,?)')
              .run(
                l.id,
                revision,
                slot.slotId,
                expectedRevision,
                origin.revision,
                origin.fence,
                origin.attemptId,
                origin.visitId,
                hash(prior!.result),
                this.now(),
              )
        }
        this.db
          .prepare(
            "UPDATE release_rounds SET status='superseded',fence=fence+1 WHERE lifecycle_id=? AND plan_revision=? AND slot_id<>'initial'",
          )
          .run(l.id, expectedRevision)
        this.db.prepare('UPDATE release_lifecycles SET plan_revision=? WHERE id=?').run(revision, l.id)
        this.audit('plan', l.id, { revision, required: decision.required, slots: decision.slots.length })
        return { revision }
      })
      .immediate()
  }
  /** Where an accepted PASS was actually checked: the original attempt, never the revision that carried it. */
  private carryOrigin(
    lifecycleId: string,
    prior: Round,
  ): { revision: number; fence: number; attemptId: string; visitId: string } | null {
    if (!prior.result || !prior.visit_id) return null
    if (this.carryRecord(lifecycleId, prior.plan_revision, prior.slot_id)) {
      const carried = this.carriedRound(lifecycleId, prior.plan_revision, prior.slot_id)
      return carried
        ? {
            revision: carried.originRevision,
            fence: carried.originFence,
            attemptId: carried.originAttemptId,
            visitId: carried.visitId,
          }
        : null
    }
    const attempt = this.db
      .prepare(
        'SELECT id FROM release_attempts WHERE lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=? AND visit_id=?',
      )
      .get(lifecycleId, prior.plan_revision, prior.slot_id, prior.fence, prior.visit_id) as { id: string } | undefined
    return attempt
      ? { revision: prior.plan_revision, fence: prior.fence, attemptId: attempt.id, visitId: prior.visit_id }
      : null
  }
  private carryRecord(lifecycleId: string, planRevision: number, slotId: string) {
    return this.db
      .prepare('SELECT * FROM release_round_carries WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?')
      .get(lifecycleId, planRevision, slotId) as
      | {
          source_revision: number
          origin_revision: number
          origin_fence: number
          origin_attempt_id: string
          visit_id: string
          result_digest: string
        }
      | undefined
  }
  /**
   * Verified provenance of a carried PASS, or null when the row was accepted in its own revision or its chain
   * no longer matches (changed result, visit or missing original attempt). Never a new check or count.
   */
  carriedRound(
    lifecycleId: string,
    planRevision: number,
    slotId: string,
  ): {
    sourceRevision: number
    originRevision: number
    originFence: number
    originAttemptId: string
    visitId: string
  } | null {
    const carry = this.carryRecord(lifecycleId, planRevision, slotId)
    if (!carry) return null
    const row = (revision: number) =>
      this.db
        .prepare('SELECT status,visit_id,result FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?')
        .get(lifecycleId, revision, slotId) as { status: string; visit_id: string | null; result: string | null } | undefined
    const current = row(planRevision),
      source = row(carry.source_revision),
      origin = row(carry.origin_revision)
    const attempt = this.db
      .prepare(
        'SELECT id FROM release_attempts WHERE id=? AND lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=? AND visit_id=?',
      )
      .get(carry.origin_attempt_id, lifecycleId, carry.origin_revision, slotId, carry.origin_fence, carry.visit_id)
    if (
      !attempt ||
      carry.source_revision >= planRevision ||
      current?.status !== 'pass' ||
      current.visit_id !== carry.visit_id ||
      [current, source, origin].some((r) => !r?.result || hash(r.result) !== carry.result_digest)
    )
      return null
    return {
      sourceRevision: carry.source_revision,
      originRevision: carry.origin_revision,
      originFence: carry.origin_fence,
      originAttemptId: carry.origin_attempt_id,
      visitId: carry.visit_id,
    }
  }
  readyForRound(taskId: string, role: 'initial' | 'observation') {
    const l = this.lifecycle(taskId)
    if (!l) return null
    const round = this.db
      .prepare(
        `SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND ${role === 'initial' ? "slot_id='initial'" : "slot_id<>'initial'"} AND status NOT IN ('pass','superseded','canceled') ORDER BY due_at,slot_id LIMIT 1`,
      )
      .get(l.id, role === 'initial' ? 0 : l.plan_revision) as Round | undefined
    return round
      ? {
          slotId: round.slot_id,
          planRevision: round.plan_revision,
          dueAt: round.due_at,
          status: round.status,
          generation: l.generation,
          definition: JSON.parse(round.definition),
        }
      : null
  }
  claimDue(
    taskId: string,
    generation: number,
    visitId: string,
    runnerAlive: (visitId: string) => boolean,
    role: 'initial' | 'observation' = 'observation',
  ): ReleaseRoundClaim | null {
    if (!key(visitId)) fail('查驗執行識別無效。')
    return this.db
      .transaction(() => {
        const l = this.scope(taskId, generation),
          c = this.control(),
          now = this.now(),
          next = this.readyForRound(taskId, role)
        if (!next || next.dueAt > now) return null
        const r = this.db
          .prepare('SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?')
          .get(l.id, next.planRevision, next.slotId) as Round
        if (['fail', 'blocked'].includes(r.status)) return null
        if (['claimed', 'running'].includes(r.status)) {
          if (r.visit_id && runnerAlive(r.visit_id)) return null
          if ((r.lease_until ?? Infinity) > now) return null
        }
        const active = this.db
          .prepare(
            "SELECT task_id,visit_id,lease_until FROM release_rounds r JOIN release_lifecycles l ON l.id=r.lifecycle_id WHERE r.status IN ('claimed','running') AND l.state='active' AND NOT (r.lifecycle_id=? AND r.plan_revision=? AND r.slot_id=?)",
          )
          .all(l.id, r.plan_revision, r.slot_id) as Array<{
          task_id: string
          visit_id: string | null
          lease_until: number
        }>
        // Never reclaim another live runner merely because its lease expired.
        active.push(
          ...(this.db.prepare('SELECT task_id,visit_id,lease_until FROM release_recovery_leases').all() as Array<{
            task_id: string
            visit_id: string | null
            lease_until: number
          }>),
        )
        const occupied = active.filter((x) => (x.visit_id && runnerAlive(x.visit_id)) || x.lease_until > now)
        if (!runnerAllowed(occupied.length, occupied.some((x) => x.task_id === taskId)))
          throw new ReleaseWait('等待查驗執行名額。', now + 60000)
        const attempts = this.db
          .prepare('SELECT COUNT(*) AS n FROM release_attempts WHERE lifecycle_id=? AND slot_id=? AND started_at>?')
          .get(l.id, r.slot_id, now - 86400000) as {
          n: number
        }
        if (attempts.n >= 3) throw new ReleaseWait('此輪今日自動重試額度已用完。', now + 3600000)
        this.reserve(l, 'model', taskId)
        const fence = r.fence + 1
        this.db
          .prepare(
            "UPDATE release_rounds SET status='claimed',fence=?,visit_id=?,lease_until=? WHERE lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=?",
          )
          .run(fence, visitId, now + 900000, l.id, r.plan_revision, r.slot_id, r.fence)
        this.db
          .prepare(
            'INSERT INTO release_attempts(id,lifecycle_id,plan_revision,slot_id,fence,visit_id,started_at) VALUES(?,?,?,?,?,?,?)',
          )
          .run(randomUUID(), l.id, r.plan_revision, r.slot_id, fence, visitId, now)
        return {
          lifecycleId: l.id,
          taskId,
          generation,
          modeGeneration: c.generation,
          planRevision: r.plan_revision,
          slotId: r.slot_id,
          visitId,
          fence,
        }
      })
      .immediate()
  }
  reserveRecovery(
    taskId: string,
    generation: number,
    visitId: string,
    runnerAlive: (visitId: string) => boolean,
  ): void {
    if (!key(visitId)) fail('執行識別無效。')
    this.db
      .transaction(() => {
        const l = this.scope(taskId, generation),
          now = this.now()
        const recovery = this.db
          .prepare('SELECT visit_id,task_id,lease_until FROM release_recovery_leases')
          .all() as Array<{ visit_id: string; task_id: string; lease_until: number }>
        const rounds = this.db
          .prepare(
            "SELECT r.visit_id,l.task_id,r.lease_until FROM release_rounds r JOIN release_lifecycles l ON l.id=r.lifecycle_id WHERE r.status IN ('claimed','running') AND l.state='active'",
          )
          .all() as Array<{ visit_id: string; task_id: string; lease_until: number }>
        const active = [...recovery, ...rounds].filter((row) => runnerAlive(row.visit_id) || row.lease_until > now)
        if (!runnerAllowed(active.length, active.some((row) => row.task_id === taskId)))
          throw new ReleaseWait('等待查驗回報執行名額。', now + 60000)
        const attempts = this.db
          .prepare(
            'SELECT COUNT(*) AS n FROM release_recovery_attempts WHERE lifecycle_id=? AND visit_id=? AND created_at>?',
          )
          .get(l.id, visitId, now - 86400000) as { n: number }
        if (attempts.n >= 3) throw new ReleaseWait('此階段今日自動回復額度已用完。', now + 3600000)
        this.reserve(l, 'model', taskId)
        this.db
          .prepare('INSERT OR REPLACE INTO release_recovery_leases VALUES(?,?,?,?)')
          .run(visitId, taskId, l.id, now + 900000)
        this.db.prepare('INSERT INTO release_recovery_attempts VALUES(?,?,?,?)').run(randomUUID(), l.id, visitId, now)
      })
      .immediate()
  }
  releaseRecovery(taskId: string, visitId: string): void {
    this.db.prepare('DELETE FROM release_recovery_leases WHERE task_id=? AND visit_id=?').run(taskId, visitId)
  }
  private claimed(claim: ReleaseRoundClaim): {
    l: Lifecycle
    r: Round
  } {
    const l = this.scope(claim.taskId, claim.generation)
    if (
      l.id !== claim.lifecycleId ||
      this.control().generation !== claim.modeGeneration ||
      (claim.slotId !== 'initial' && l.plan_revision !== claim.planRevision)
    )
      fail('查驗執行授權已失效。')
    const r = this.db
      .prepare('SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?')
      .get(l.id, claim.planRevision, claim.slotId) as Round | undefined
    if (!r || r.fence !== claim.fence || r.visit_id !== claim.visitId || !['claimed', 'running'].includes(r.status))
      return fail('查驗輪次已提交或已由其他執行接手。')
    return { l, r }
  }
  deferRound(claim: ReleaseRoundClaim, dueAt: string, reason: string) {
    const due = timestamp(dueAt)
    if (due <= this.now() || !text(reason)) fail('等待須有未來時間及原因。')
    this.db
      .transaction(() => {
        const { l } = this.claimed(claim)
        this.db
          .prepare(
            "UPDATE release_rounds SET status='pending',due_at=?,lease_until=NULL,visit_id=NULL,fence=fence+1 WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?",
          )
          .run(due, l.id, claim.planRevision, claim.slotId)
        this.endAttempt(claim, { result: 'blocked', reason, dueAt })
        this.audit('deferred', l.id, { slotId: claim.slotId, dueAt, reason })
      })
      .immediate()
  }
  private endAttempt(claim: ReleaseRoundClaim, result: unknown) {
    this.db
      .prepare(
        'UPDATE release_attempts SET ended_at=?,outcome=? WHERE lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=?',
      )
      .run(this.now(), bounded(result), claim.lifecycleId, claim.planRevision, claim.slotId, claim.fence)
  }
  completeRound(claim: ReleaseRoundClaim, result: ReleaseRoundSubmission) {
    bounded(result)
    return this.db
      .transaction(() => {
        const { l, r } = this.claimed(claim)
        if (
          !['pass', 'fail', 'blocked'].includes(result.result) ||
          !Array.isArray(result.checks) ||
          result.checks.length < 1 ||
          result.checks.length > 100 ||
          !strings(result.evidenceIds) ||
          !versions(result.actualVersionParts) ||
          !key(result.versionReceiptId) ||
          !text(result.windowEvidence)
        )
          fail('查驗結果缺少檢查、版本或證據。')
        for (const check of result.checks)
          if (
            !text(check.name) ||
            !['pass', 'fail', 'blocked'].includes(check.result) ||
            !strings(check.evidenceIds) ||
            check.evidenceIds.some((id) => !result.evidenceIds.includes(id))
          )
            fail('查驗項目證據不完整。')
        if (result.result === 'pass' && result.checks.some((c) => c.result !== 'pass'))
          fail('未通過的項目不得計為通過。')
        if (result.result === 'pass') {
          const accepted = this.db
            .prepare(
              "SELECT result FROM release_rounds WHERE lifecycle_id=? AND slot_id<>? AND status='pass' AND (slot_id='initial' OR plan_revision=?)",
            )
            .iterate(l.id, r.slot_id, l.plan_revision) as Iterable<{ result: string }>
          const sampleKey = (sample: ReleaseRoundSubmission) =>
            hash({
              evidenceIds: [...sample.evidenceIds].sort(),
              windowEvidence: sample.windowEvidence.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase(),
            })
          const submitted = sampleKey(result)
          for (const row of accepted)
            if (sampleKey(JSON.parse(row.result)) === submitted)
              fail('相同樣本不能重複計為不同觀察時段；請提供各時段的獨立查驗證據。')
        }
        const proof = this.db
          .prepare("SELECT payload FROM release_proofs WHERE id=? AND lifecycle_id=? AND kind='version'")
          .get(result.versionReceiptId, l.id) as
          | {
              payload: string
            }
          | undefined
        if (!proof || !sameVersions(JSON.parse(proof.payload).versionParts, result.actualVersionParts))
          fail('受驗版本尚未由主機確認。')
        for (const id of result.evidenceIds)
          if (!this.db.prepare('SELECT id FROM release_evidence WHERE id=? AND lifecycle_id=?').get(id, l.id))
            fail('查驗使用了缺失或其他任務的證據。')
        if (r.slot_id === 'initial') {
          const plan = this.db
            .prepare('SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=?')
            .get(l.id, l.plan_revision) as { decision: string } | undefined
          if (
            !plan ||
            (JSON.parse(plan.decision) as ObservationDecision).criteria.some(
              (criterion) => !result.checks.some((check) => check.name === criterion),
            )
          )
            fail('首輪查驗未涵蓋計畫的所有通過條件。')
        }
        if (r.slot_id !== 'initial') {
          const definition = JSON.parse(r.definition) as {
            passCriteria: string[]
          }
          if (definition.passCriteria.some((c) => !result.checks.some((x) => x.name === c)))
            fail('查驗未涵蓋本輪所有通過條件。')
        }
        this.db
          .prepare(
            'UPDATE release_rounds SET status=?,result=?,lease_until=NULL WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?',
          )
          .run(result.result, bounded({ ...result, completedAt: this.now() }), l.id, claim.planRevision, claim.slotId)
        this.endAttempt(claim, result)
        this.audit('round', l.id, { slotId: claim.slotId, result: result.result })
        return { slotId: claim.slotId, result: result.result }
      })
      .immediate()
  }
  private reserve(l: Lifecycle, kind: 'model' | 'read' | 'write', scope: string) {
    const control = this.control()
    if (kind !== 'model' && control.recoveryRequired) {
      if (kind === 'write' || control.probeUntil > this.now())
        throw new ReleaseWait('等待唯讀服務恢復查證。', Math.max(this.now() + 60000, control.probeUntil))
      this.db
        .prepare('UPDATE release_control SET probe_scope=?,probe_until=? WHERE id=1')
        .run(scope, this.now() + 60000)
    }
    const now = this.now()
    const counts = this.db.prepare(`
      SELECT COUNT(*) FILTER (WHERE kind='model') AS models,
             COUNT(*) FILTER (WHERE kind!='model') AS remote,
             COUNT(*) FILTER (WHERE kind!='model' AND created_at>?) AS recent,
             COUNT(*) FILTER (WHERE kind!='model' AND scope=?) AS scoped,
             COUNT(*) FILTER (WHERE kind='write') AS writes
      FROM release_reservations WHERE created_at>?
    `).get(now - 60000, scope, now - 3600000) as {
      models: number; remote: number; recent: number; scoped: number; writes: number
    }
    if (!requestAllowed(kind === 'model', kind === 'write', counts.models, counts.remote, counts.recent, counts.scoped, counts.writes))
      throw new ReleaseWait('發布驗證已達請求額度，稍後續查。', now + 60000)
    this.db.prepare('INSERT INTO release_reservations VALUES(?,?,?,?,?)').run(randomUUID(), l.id, scope, kind, now)
  }
  recordRequestFailure(
    reason: string,
    options: { category?: ReleaseFailureCategory; retryAfterMs?: number; failureId?: string } = {},
  ) {
    const { category = 'service', retryAfterMs, failureId } = options
    if (
      !/^[a-z0-9_]{1,80}$/.test(reason) ||
      !FAILURE_CATEGORIES.includes(category) ||
      (retryAfterMs !== undefined && (!Number.isFinite(retryAfterMs) || retryAfterMs < 0 || retryAfterMs > 86400000))
    )
      fail('請求失敗資料無效。')
    this.db
      .transaction(() => {
        const c = this.control(),
          now = this.now()
        let failures: number[]
        try {
          failures = JSON.parse(c.failures)
        } catch {
          return fail('請求失敗紀錄損毀。')
        }
        if (!Array.isArray(failures) || !failures.every(Number.isFinite)) fail('請求失敗紀錄損毀。')
        failures = [...failures.filter((at) => at > now - 900000), now]
        // The first latched cause stays visible until an explicit repair clears it.
        const circuit = category === 'service' ? c.circuitReason : (c.circuitReason ?? `${category}:${reason}`)
        const cooldown = Math.max(
          c.cooldownUntil,
          retryAfterMs === undefined ? (failures.length >= 5 ? now + 900000 : 0) : now + retryAfterMs,
        )
        this.db
          .prepare(
            'UPDATE release_control SET circuit_reason=?,cooldown_until=?,failures=?,recovery_required=?,probe_scope=NULL,probe_until=0 WHERE id=1',
          )
          .run(
            circuit,
            cooldown,
            JSON.stringify(failures.slice(-100)),
            c.recoveryRequired || failures.length >= 5 ? 1 : 0,
          )
        this.audit('request-failure', null, { reason, category, latched: category !== 'service', cooldown, failureId })
      })
      .immediate()
  }
  /** Shared by every remote caller: a classified transport or invariant error, never provider text. */
  recordClassifiedFailure(failure: { reason: string; category: ReleaseFailureCategory; retryAt?: number; failureId?: string }) {
    const wait = failure.retryAt ? Math.min(86400000, Math.max(0, failure.retryAt - this.now())) : undefined
    this.recordRequestFailure(failure.reason, { category: failure.category, retryAfterMs: wait, failureId: failure.failureId })
  }
  recordRequestSuccess(scope: string): void {
    const control = this.control()
    if (control.recoveryRequired && control.probeScope === scope && control.probeUntil > this.now()) {
      this.db
        .prepare(
          "UPDATE release_control SET recovery_required=0,probe_scope=NULL,probe_until=0,failures='[]' WHERE id=1",
        )
        .run()
      this.audit('service-recovered', null, { scope })
    }
  }
  reserveRequest(taskId: string, generation: number, scope: string, mutation = false) {
    this.db
      .transaction(() => {
        const l = this.scope(taskId, generation)
        this.reserve(l, mutation ? 'write' : 'read', scope)
      })
      .immediate()
  }
  reserveRemote(taskId: string, generation: number, scope: string, mutation = false) {
    this.reserveRequest(taskId, generation, scope, mutation)
  }
  reserveBootstrap(taskId: string, scope: string) {
    if (!key(taskId) || !text(scope, 160)) fail('請求範圍無效。')
    this.db
      .transaction(() => {
        const c = this.control()
        if (c.mode !== 'active' || c.circuitReason || c.cooldownUntil > this.now())
          throw new ReleaseWait('發布驗證尚未啟用或已暫停。', Math.max(this.now() + 60000, c.cooldownUntil))
        this.reserve({ id: `bootstrap:${taskId}` } as Lifecycle, 'read', scope)
      })
      .immediate()
  }
  effect(taskId: string, generation: number, effectId: string): Effect {
    const l = this.scope(taskId, generation, false)
    const e = this.db.prepare('SELECT * FROM release_effects WHERE id=? AND lifecycle_id=?').get(effectId, l.id) as
      Effect | undefined
    if (!e) return fail('操作不屬於此任務。')
    return e
  }
  checkpointEffect(
    taskId: string,
    generation: number,
    effectId: string,
    fence: number,
    modeGeneration: number,
    checkpoint: Record<string, unknown>,
  ) {
    this.db
      .transaction(() => {
        const e = this.effect(taskId, generation, effectId)
        if (e.fence !== fence || e.mode_generation !== modeGeneration || !['sending', 'uncertain'].includes(e.state))
          fail('外部操作執行已失效。')
        this.db.prepare('UPDATE release_effects SET readback=? WHERE id=?').run(bounded(checkpoint, 65536), e.id)
      })
      .immediate()
  }
  reserveRead(taskId: string, generation: number, scope: string) {
    this.db
      .transaction(() => {
        const l = this.scope(taskId, generation)
        this.reserve(l, 'read', scope)
      })
      .immediate()
  }
  verificationBlocker(taskId: string): string | null {
    const l = this.lifecycle(taskId)
    if (!l) return '發布紀錄不存在。'
    try {
      this.scope(taskId, l.generation)
    } catch (e) {
      return e instanceof Error ? e.message : '發布控制無效。'
    }
    if (!l.plan_revision) return '尚未決定是否需要觀察。'
    for (const kind of ['merge', 'deployment'])
      if (!this.db.prepare('SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind=?').get(l.id, kind))
        return '尚未確認實際合併與部署。'
    if (!this.db.prepare('SELECT id FROM release_evidence WHERE lifecycle_id=?').get(l.id)) return '缺少有效截圖。'
    if (!this.confirmed(l.id, 'merged_notice')) return '修正通知尚未回讀確認。'
    const rounds = this.db
      .prepare(
        "SELECT slot_id,status,result FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?) AND status<>'superseded'",
      )
      .iterate(l.id, l.plan_revision) as Iterable<Pick<Round, 'slot_id' | 'status' | 'result'>>
    const decision = JSON.parse(
      (
        this.db
          .prepare('SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=?')
          .get(l.id, l.plan_revision) as {
          decision: string
        }
      ).decision,
    ) as ObservationDecision
    // Preserve blocker priority even if an earlier pass has stale criteria.
    const slots: string[] = []
    let covered = true
    for (const round of rounds) {
      if (round.status !== 'pass' || !round.result) return '必要查驗尚未全部通過。'
      slots.push(round.slot_id)
      const criteria = round.slot_id === 'initial' ? decision.criteria :
        decision.slots.find(slot => slot.slotId === round.slot_id)?.passCriteria
      if (covered && !passingCriteriaCovered(round.result, criteria)) covered = false
    }
    if (slots.length !== decision.slots.length + 1) return '必要查驗尚未全部通過。'
    if (!covered) return '已保存的查驗結果未涵蓋目前計畫的必要條件，需重新確認。'

    if (
      this.db
        .prepare(
          "SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed' AND kind NOT IN ('final_report','complete_issue')",
        )
        .get(l.id)
    )
      return '仍有外部操作未確認。'
    for (const slot of slots)
      if (!this.confirmed(l.id, 'round_report', this.roundReportKey(taskId, slot))) return '查驗回報尚未確認。'
    return null
  }
  completionBlocker(taskId: string): string | null {
    const blocker = this.verificationBlocker(taskId)
    if (blocker) return blocker
    const l = this.lifecycle(taskId)!
    if (!this.confirmed(l.id, 'final_report') || !this.confirmed(l.id, 'complete_issue'))
      return '最終回報與完成狀態尚未回讀確認。'
    const final = this.db
      .prepare(
        "SELECT readback FROM release_effects WHERE lifecycle_id=? AND kind='complete_issue' AND state='confirmed'",
      )
      .get(l.id) as { readback: string | null } | undefined
    if (!this.completionReadbackFresh(final?.readback ?? null)) return 'Linear 完成狀態的回讀已過期，需重新確認。'

    if (this.db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed'").get(l.id))
      return '仍有外部操作未確認。'
    return null
  }
  private completionReadbackFresh(readback: string | null): boolean {
    let confirmedAt: unknown = null
    try {
      confirmedAt = readback ? JSON.parse(readback).confirmedAt : null
    } catch {
      return false
    }
    return (
      Number.isSafeInteger(confirmedAt) &&
      (confirmedAt as number) <= this.now() &&
      (confirmedAt as number) >= this.now() - 300000
    )
  }
  /**
   * The completed-issue effect whose readback alone keeps an otherwise verified, reported release from
   * completing: confirmed but aged out, or an earlier refresh left it unconfirmed and its retry is due.
   * Host recovery may only re-read it; the report and completion writes are never repeated.
   */
  completionReadbackDue(taskId: string): { effectId: string; logicalKey: string } | null {
    if (this.verificationBlocker(taskId)) return null
    const l = this.lifecycle(taskId)!
    if (!this.confirmed(l.id, 'final_report')) return null
    const completion = this.db
      .prepare(
        "SELECT id,logical_key,state,readback,next_at FROM release_effects WHERE lifecycle_id=? AND kind='complete_issue' LIMIT 2",
      )
      .all(l.id) as Array<{ id: string; logical_key: string; state: string; readback: string | null; next_at: number }>
    if (completion.length !== 1) return null
    const [effect] = completion
    if (
      this.db
        .prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed' AND id<>?")
        .get(l.id, effect.id)
    )
      return null
    const due =
      effect.state === 'confirmed'
        ? !this.completionReadbackFresh(effect.readback)
        : effect.state === 'uncertain' && effect.next_at <= this.now()
    return due ? { effectId: effect.id, logicalKey: effect.logical_key } : null
  }
  roundReportKey(taskId: string, slotId: string): string {
    const l = this.lifecycle(taskId)
    if (!l) return fail('發布紀錄不存在。')
    const round = this.db
      .prepare('SELECT result FROM release_rounds WHERE lifecycle_id=? AND slot_id=? AND plan_revision=?')
      .get(l.id, slotId, slotId === 'initial' ? 0 : l.plan_revision) as { result: string | null } | undefined
    if (!round?.result) return fail('此輪尚無已提交查驗結果。')
    return `round:${hash({ slotId, result: JSON.parse(round.result) })}`
  }
  resumeRound(
    taskId: string,
    generation: number,
    slotId: string,
    revision: number,
    dueAt: string,
    reason: string,
  ): void {
    const due = timestamp(dueAt)
    if (!key(slotId) || due <= this.now() || !text(reason)) return fail('續查須有未來時間及修正理由。')
    this.db
      .transaction(() => {
        const l = this.scope(taskId, generation)
        this.assertPlanMutable(l)
        if (revision !== (slotId === 'initial' ? 0 : l.plan_revision)) return fail('觀察計畫已變更。')
        const row = this.db
          .prepare('SELECT status FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?')
          .get(l.id, revision, slotId) as { status: string } | undefined
        if (!row || !['fail', 'blocked'].includes(row.status)) return fail('只有已失敗或受阻的輪次可明確安排續查。')
        this.db
          .prepare(
            "UPDATE release_rounds SET status='pending',due_at=?,result=NULL,lease_until=NULL,visit_id=NULL,fence=fence+1 WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?",
          )
          .run(due, l.id, revision, slotId)
        this.audit('resume-round', l.id, { slotId, revision, dueAt, reason })
      })
      .immediate()
  }
  passedCount(taskId: string): number {
    const l = this.lifecycle(taskId)
    if (!l) return 0
    return (
      this.db
        .prepare(
          "SELECT COUNT(DISTINCT slot_id) AS n FROM release_rounds WHERE lifecycle_id=? AND status='pass' AND (slot_id='initial' OR plan_revision=?)",
        )
        .get(l.id, l.plan_revision) as {
        n: number
      }
    ).n
  }
  private confirmed(lifecycleId: string, kind: ReleaseEffectKind, logicalKey?: string) {
    return !!this.db
      .prepare(
        `SELECT id FROM release_effects WHERE lifecycle_id=? AND kind=? AND state='confirmed'${logicalKey ? ' AND logical_key=?' : ''}`,
      )
      .get(...(logicalKey ? [lifecycleId, kind, logicalKey] : [lifecycleId, kind]))
  }
  ensureEffect(
    taskId: string,
    generation: number,
    kind: ReleaseEffectKind,
    logicalKey: string,
    payload: Record<string, unknown>,
  ): Effect {
    if (
      !['image_upload', 'merged_notice', 'round_report', 'final_report', 'complete_issue'].includes(kind) ||
      !key(logicalKey)
    )
      fail('外部操作類別無效。')
    bounded(payload, 65536)
    return this.db
      .transaction(() => {
        const l = this.scope(taskId, generation)
        const prior = this.db
          .prepare('SELECT * FROM release_effects WHERE lifecycle_id=? AND kind=? AND logical_key=?')
          .get(l.id, kind, logicalKey) as Effect | undefined
        if (prior) {
          if (prior.payload_hash !== hash(payload)) fail('已送出的操作內容不可直接替換。')
          return prior
        }
        const id = randomUUID()
        this.db
          .prepare(
            'INSERT INTO release_effects(id,lifecycle_id,kind,logical_key,payload,payload_hash,created_at) VALUES(?,?,?,?,?,?,?)',
          )
          .run(id, l.id, kind, logicalKey, bounded(payload), hash(payload), this.now())
        return this.db.prepare('SELECT * FROM release_effects WHERE id=?').get(id) as Effect
      })
      .immediate()
  }
  private roundDigest(l: Lifecycle): string {
    const rows = this.db
      .prepare(
        "SELECT slot_id,result,status FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?) ORDER BY slot_id",
      )
      .iterate(l.id, l.plan_revision)
    // Stream exactly JSON.stringify(rows), preserving column order and UTF-8 bytes.
    const digest = createHash('sha256').update('[')
    let first = true
    for (const row of rows) {
      if (!first) digest.update(',')
      digest.update(JSON.stringify(row))
      first = false
    }
    return digest.update(']').digest('hex')
  }
  private assertPlanMutable(l: Lifecycle): void {
    if (this.db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed'").get(l.id))
      fail('仍有對外操作尚未確認，先查證再修訂查驗計畫。')
    if (
      this.db
        .prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND kind IN ('final_report','complete_issue')")
        .get(l.id)
    )
      fail('已進入對外結案，須先查證既有操作；不能修改同一發布的查驗計畫。')
  }
  private effectPrerequisite(l: Lifecycle, e: Effect): string | null {
    if (e.kind === 'final_report') {
      const proofs = this.db
        .prepare("SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='independent_review'")
        .iterate(l.id) as Iterable<{ payload: string }>
      let digest: string | undefined
      let reviewed = false
      for (const row of proofs) {
        const proof = JSON.parse(row.payload)
        if (proof.planRevision !== l.plan_revision) continue
        digest ??= this.roundDigest(l)
        if (proof.roundDigest === digest) {
          reviewed = true
          break
        }
      }
      if (!reviewed)
        return '尚未完成本次計畫與結果的獨立收尾驗證。'
    }
    if (e.kind === 'final_report' || e.kind === 'complete_issue') {
      const blocker = this.verificationBlocker(l.task_id)
      if (blocker) return blocker
      if (e.kind === 'complete_issue' && !this.confirmed(l.id, 'final_report')) return '最終回報尚未確認。'
    }
    if (e.kind === 'merged_notice' || e.kind === 'image_upload') {
      if (!this.db.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='merge'").get(l.id))
        return '尚未確認實際合併。'
      if (!this.db.prepare('SELECT id FROM release_evidence WHERE lifecycle_id=?').get(l.id)) return '缺少截圖。'
    }
    if (
      e.kind === 'merged_notice' &&
      !('none' in JSON.parse(l.subject).sourceIssue) &&
      !this.confirmed(l.id, 'image_upload')
    )
      return '截圖上傳尚未回讀確認。'
    if (
      e.kind === 'round_report' &&
      !this.db.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='deployment'").get(l.id)
    )
      return '部署尚未確認。'
    if (e.kind === 'round_report') {
      const rounds = this.db
        .prepare(
          "SELECT slot_id,status,result FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?)",
        )
        .iterate(l.id, l.plan_revision) as Iterable<{ slot_id: string; status: string; result: string | null }>
      let r: { status: string } | undefined
      for (const round of rounds) {
        if (round.result && this.roundReportKey(l.task_id, round.slot_id) === e.logical_key) {
          r = round
          break
        }
      }
      if (!r || !['pass', 'fail', 'blocked'].includes(r.status) || !this.confirmed(l.id, 'merged_notice'))
        return '查驗結果或修正通知尚未確認。'
    }
    return null
  }
  claimEffect(
    taskId: string,
    generation: number,
    effectId: string,
  ): {
    effect: Effect
    modeGeneration: number
  } | null {
    return this.db
      .transaction(() => {
        const l = this.scope(taskId, generation),
          e = this.db.prepare('SELECT * FROM release_effects WHERE id=? AND lifecycle_id=?').get(effectId, l.id) as
            Effect | undefined
        if (!e) return fail('操作不屬於此任務。')
        if (e.state === 'confirmed') return null
        if (e.state !== 'pending' || e.next_at > this.now())
          throw new ReleaseWait('操作結果待查證，不能重複送出。', Math.max(this.now() + 60000, e.next_at))
        const blocker = this.effectPrerequisite(l, e)
        if (blocker) fail(blocker)
        const issue = JSON.parse(l.subject).sourceIssue
        if (!('none' in issue)) {
          const busy = this.db
            .prepare(
              "SELECT e.id FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE e.state='sending' AND json_extract(l.subject,'$.sourceIssue.id')=?",
            )
            .get(issue.id)
          const global = (
            this.db.prepare("SELECT COUNT(*) AS n FROM release_effects WHERE state='sending'").get() as {
              n: number
            }
          ).n
          if (busy || global >= 2) throw new ReleaseWait('等待外部操作名額。', this.now() + 60000)
        }
        const c = this.control()
        this.db
          .prepare("UPDATE release_effects SET state='sending',fence=fence+1,mode_generation=? WHERE id=?")
          .run(c.generation, e.id)
        return {
          effect: { ...e, state: 'sending', fence: e.fence + 1, mode_generation: c.generation },
          modeGeneration: c.generation,
        }
      })
      .immediate()
  }
  deferUnsentEffect(
    taskId: string,
    generation: number,
    effectId: string,
    fence: number,
    modeGeneration: number,
    nextAt: number,
    checkpoint: Record<string, unknown>,
  ): void {
    if (!Number.isSafeInteger(nextAt) || nextAt <= this.now() || nextAt > this.now() + 86400000)
      fail('安全重試時間無效。')
    this.db
      .transaction(() => {
        const l = this.db
          .prepare('SELECT id,subject_digest FROM release_lifecycles WHERE task_id=? AND generation=?')
          .get(taskId, generation) as { id: string; subject_digest: string } | undefined
        if (!l) fail('發布版本不存在。')
        const e = this.db
          .prepare(
            "SELECT payload_hash FROM release_effects WHERE id=? AND lifecycle_id=? AND fence=? AND mode_generation=? AND state='sending'",
          )
          .get(effectId, l!.id, fence, modeGeneration) as { payload_hash: string } | undefined
        if (!e) fail('外部操作執行已失效。')
        const readback = {
          ...checkpoint,
          safeRetry: {
            kind: 'no_mutation_dispatched',
            modeGeneration,
            payloadHash: e!.payload_hash,
            subjectDigest: l!.subject_digest,
          },
        }
        this.db
          .prepare("UPDATE release_effects SET state='pending',next_at=?,readback=? WHERE id=? AND fence=?")
          .run(nextAt, bounded(readback, 65536), effectId, fence)
        this.audit('effect-unsent-retry', l!.id, { effectId, nextAt, modeGeneration })
      })
      .immediate()
  }
  reopenConfirmation(taskId: string, generation: number, effectId: string): void {
    this.db
      .transaction(() => {
        const l = this.scope(taskId, generation),
          effect = this.effect(taskId, generation, effectId)
        if (effect.state !== 'confirmed') return fail('操作尚未確認。')
        this.db
          .prepare(
            "UPDATE release_effects SET state='uncertain',next_at=0 WHERE id=? AND lifecycle_id=? AND state='confirmed'",
          )
          .run(effectId, l.id)
        this.audit('effect-recheck', l.id, { effectId })
      })
      .immediate()
  }
  claimReconciliation(
    taskId: string,
    generation: number,
    effectId: string,
  ): { effect: Effect; modeGeneration: number } {
    return this.db
      .transaction(() => {
        const l = this.scope(taskId, generation),
          e = this.effect(taskId, generation, effectId)
        if (e.next_at > this.now()) throw new ReleaseWait('等待下一次外部回讀。', e.next_at)
        if (!['sending', 'uncertain'].includes(e.state)) return fail('此操作沒有待查證結果。')
        const blocker = this.effectPrerequisite(l, e)
        if (blocker) fail(blocker)
        const c = this.control()
        this.db
          .prepare("UPDATE release_effects SET state='uncertain',fence=fence+1,mode_generation=? WHERE id=?")
          .run(c.generation, e.id)
        return {
          effect: { ...e, state: 'uncertain', fence: e.fence + 1, mode_generation: c.generation },
          modeGeneration: c.generation,
        }
      })
      .immediate()
  }
  settleEffect(
    taskId: string,
    generation: number,
    effectId: string,
    fence: number,
    modeGeneration: number,
    outcome: {
      state: 'confirmed' | 'uncertain' | 'blocked'
      remoteId?: string
      readback?: Record<string, unknown>
      nextAt?: number
    },
  ) {
    this.db
      .transaction(() => {
        const l = this.db
          .prepare('SELECT * FROM release_lifecycles WHERE task_id=? AND generation=?')
          .get(taskId, generation) as Lifecycle | undefined
        if (!l) return fail('發布版本不存在。')
        const e = this.db.prepare('SELECT * FROM release_effects WHERE id=? AND lifecycle_id=?').get(effectId, l.id) as
          Effect | undefined
        if (
          !e ||
          e.fence !== fence ||
          e.mode_generation !== modeGeneration ||
          !['sending', 'uncertain'].includes(e.state)
        )
          fail('外部操作執行已失效。')
        const current = this.control()
        const task = this.db.prepare('SELECT status,workflow_id FROM tasks WHERE id=?').get(taskId) as
          { status: string; workflow_id: string } | undefined
        if (
          l.state !== 'active' ||
          task?.status !== 'in_progress' ||
          task.workflow_id !== l.workflow_id ||
          current.mode !== 'active' ||
          current.generation !== modeGeneration ||
          current.circuitReason
        ) {
          this.db.prepare("UPDATE release_effects SET state='uncertain',readback=? WHERE id=?").run(
            bounded({
              ...(e!.readback ? JSON.parse(e!.readback) : {}),
              ...outcome.readback,
              lateOutcome: { state: outcome.state, remoteId: outcome.remoteId ?? null },
            }),
            e!.id,
          )
          this.audit('late-effect', l.id, { effectId })
          return
        }
        if (!['confirmed', 'uncertain', 'blocked'].includes(outcome.state)) fail('操作結果無效。')
        if (outcome.state === 'confirmed') {
          if (
            !text(outcome.remoteId, 500) ||
            !outcome.readback ||
            outcome.readback.payloadHash !== e!.payload_hash ||
            outcome.readback.subjectDigest !== l.subject_digest
          )
            fail('缺少正確的外部回讀證據。')
          const blocker = this.effectPrerequisite(l, e!)
          if (blocker) fail(blocker)
        }
        this.db
          .prepare('UPDATE release_effects SET state=?,remote_id=?,readback=?,next_at=? WHERE id=?')
          .run(
            outcome.state,
            outcome.remoteId ?? null,
            outcome.readback
              ? bounded(
                  outcome.state === 'confirmed' ? { ...outcome.readback, confirmedAt: this.now() } : outcome.readback,
                  65536,
                )
              : null,
            outcome.nextAt ?? 0,
            e!.id,
          )
      })
      .immediate()
  }
  recoverSendingEffects() {
    this.db.prepare("UPDATE release_effects SET state='uncertain' WHERE state='sending'").run()
  }
  status(taskId: string) {
    const l = this.lifecycle(taskId)
    if (!l) return null
    this.audit('read', l.id, {})
    return {
      lifecycleId: l.id,
      generation: l.generation,
      planRevision: l.plan_revision,
      mode: this.control().mode,
      passedCount: this.passedCount(taskId),
      completionBlocker: this.completionBlocker(taskId),
      initial: this.readyForRound(taskId, 'initial'),
      observation: this.readyForRound(taskId, 'observation'),
    }
  }
}

export function getReleaseLifecycleStore(): ReleaseLifecycleStore {
  return new ReleaseLifecycleStore(getDb().$client)
}
