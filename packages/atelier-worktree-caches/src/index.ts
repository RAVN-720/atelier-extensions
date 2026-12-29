import type { ChildProcess } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { compiled, runChild } from './child.mjs'
import { manifestFromOwners } from '../bin/worktree-owners.mjs'
import type { WorktreeCacheHost, WorktreeCacheSummary, WorktreeOwnersManifest, WorktreePressureSummary, WorktreePruneOptions } from './host'

export type { WorktreeCacheHost, WorktreeCacheSummary, WorktreePressureSummary, WorktreePruneOptions } from './host'

interface ReportPolicy {
  memory: WebAssembly.Memory
  codes_ptr(): number
  codes_len(): number
  blocked(finished: boolean, removal: boolean, retire: boolean): number
  task_limit(): number
  exact_report(success: boolean, reason: boolean, deleted: number, deletedCount: number,
    planned: number, plannedCount: number, failed: number, failedCount: number): number
  evidence(relay: boolean, time: boolean, mode: boolean, disabled: boolean, cacheOnly: number, pairs: number,
    caches: number, removal: number, deferred: number, failed: number, reason: number, pressureDeferred: number,
    onlyDiscovery: boolean, total: number, errors: number, digests: number, incomplete: number): number
  count(value: number, min: number): number
  child_timeout(): number
  request_timeout(): number
  control_step(state: number, unit: number, completion: boolean, requested: number, sent: number): number
  refresh_deadline(at: number, started: number, previous: number): number
  refresh_allowed(generated: number, now: number, deadline: number, bytes: number): number
  fresh(generated: number, now: number): number
  volume(before: number, after: number, delta: number): number
  pressure(mode: number, early: boolean, dry: boolean, disabled: boolean, queued: number,
    considered: number, planned: number, deleted: number, failed: number, deferred: number,
    allocated: number, freed: number, allDeleted: number, allPlanned: number): number
  consistent(hasDry: boolean, dry: boolean, expected: boolean, deleted: number, freed: number,
    cacheOnly: boolean, removal: boolean, plannedTrees: number, removedTrees: number): number
}
const policy = new WebAssembly.Instance(compiled).exports as unknown as ReportPolicy
const numeric = (value: unknown) => typeof value === 'number' ? value : NaN
const count = (value: unknown, minimum = 0) => !!policy.count(numeric(value), minimum)

function normalized(value: unknown, home: string): string | null {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null
  const expanded = value.startsWith('~/') ? join(home, value.slice(2)) : value
  return isAbsolute(expanded) ? resolve(expanded) : null
}
/** Per-host values a profile package contributes for `atelier-worktree-caches` (SDK 1.17 `contributes.profiles`). */
export interface WorktreeCacheProfile {
  /** More directories (absolute or `~/`) whose worktrees this job never touches. */
  excludedRoots?: unknown
  /** Idle worktrees kept per repository beyond those with open owners (default 20). */
  maxIdleWorktrees?: unknown
}



interface ChildDomain {
  /** `checked`: a completed pass that deleted and planned nothing. */
  status: 'pruned' | 'checked' | 'skipped'
  reason?: string
  deleted: unknown[]
  planned: unknown[]
  deletedCount?: number
  plannedCount?: number
  failed?: unknown[]
  failedCount?: number
  pressure?: WorktreePressureSummary
  worktrees?: Array<{ owner: string; removal?: string; retire?: string; taskIds: string[] }>
  worktreesCount?: number
  retire?: Record<string, unknown>
  cacheOnly?: boolean
  matchedCasePairs?: number
  attribution?: Record<string, number>
  discoveryErrors?: { name: string }[]
  deferred?: number
}
interface ChildScan {
  exclusions: Record<string, number>
  blockers: Record<string, number>
  queued: number
}
interface ChildReport {
  at?: string
  dryRun?: boolean
  scan?: ChildScan
  freedBytes: number
  availableBefore: number | null
  availableAfter: number | null
  disabled?: boolean
  incomplete?: boolean
  stopped?: 'signal' | 'deadline' | 'orphaned' | 'refresh'
  error?: string
  // Reports from scripts older than whole-worktree removal have no removal domain.
  domains: { 'worktree-caches': ChildDomain; 'worktree-removal'?: ChildDomain }
}
const validDomain = (domain: ChildDomain | undefined): domain is ChildDomain => !!domain && Array.isArray(domain.deleted)
  && Array.isArray(domain.planned) && ['pruned', 'checked', 'skipped'].includes(domain.status)
  && (domain.deletedCount === undefined || count(domain.deletedCount, domain.deleted.length))
  && (domain.plannedCount === undefined || count(domain.plannedCount, domain.planned.length))

const exclusions = new Set(['stale-gitdir', 'stale-registration', 'missing-repository', 'main-checkout', 'protected-group'])
const blockers = new Set(['boundary-changed', 'discovery', 'ownership', 'process', 'budget', 'interrupted', 'peer', 'source-walk',
  'admin', 'collection', 'target-walk', 'git-proof', 'deletion', 'volume', 'refresh', 'pressure-inspection',
  'report-write', 'internal'])
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const validCounts = (values: unknown, codes: Set<string>) =>
  isRecord(values) && Object.entries(values).every(([key, value]) => codes.has(key) && count(value))
const validScan = (scan: unknown): scan is ChildScan =>
  isRecord(scan) && Object.keys(scan).length === 3 && count(scan.queued) &&
  validCounts(scan.exclusions, exclusions) && validCounts(scan.blockers, blockers)

// A missing volume sample is valid only on an explicitly partial sweep.
function validAvailability(report: ChildReport) {
  const volumeFailure = report.incomplete === true && (report.scan?.blockers.volume ?? 0) > 0
  return [report.availableBefore, report.availableAfter].every(value => count(value) || (value === null && volumeFailure))
}

// The child can send free-form diagnostics. Only known codes belong in the host log.
const [logReasons, removalReasons, retireReasons] = Buffer.from(policy.memory.buffer, policy.codes_ptr(), policy.codes_len())
  .toString().split('\n').map(line => line.split(' '))
const taskLimit = policy.task_limit()
const logReason = (reason?: string) => reason && logReasons.includes(reason) ? reason : '-'
const flag = (value: unknown) => typeof value === 'boolean' ? Number(value) : -1

// The host log is the only durable preview evidence. A complete record may
// describe a partial sweep, but then every blocker must be a bounded discovery
// error. Keep the child paths, diagnostics and optional fields out of the RPC.
function runEvidence(report: ChildReport, home: string, started: number, dryRun: boolean, relaySucceeded: boolean) {
  const domain = report.domains['worktree-caches'], removal = report.domains['worktree-removal']
  const { discoveryErrors, pressure } = domain
  const stamp = report.at
  const time = typeof stamp === 'string' && stamp.length === 24 ? Date.parse(stamp) : NaN
  const at = time >= started && time <= Date.now() && new Date(time).toISOString() === stamp ? stamp : undefined
  const cacheOnly = typeof domain.cacheOnly === 'boolean' ? domain.cacheOnly : undefined
  const pairs = count(domain.matchedCasePairs) ? domain.matchedCasePairs : undefined
  const total = report.scan ? report.scan.blockers.discovery ?? 0 : undefined
  const digests: string[] = []
  if (Array.isArray(discoveryErrors)) {
    for (const entry of discoveryErrors.slice(0, 4)) {
      const path = entry?.name
      if (typeof path !== 'string' || path.length > 4096 || !isAbsolute(path) || path.includes('\0')) continue
      const name = path === home || path.startsWith(home + '/') ? '~' + path.slice(home.length) : path
      digests.push(createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 16))
    }
  }
  const exact = (part?: ChildDomain) => part ? policy.exact_report(part.status === 'pruned' || part.status === 'checked', !!part.reason,
    part.deleted.length, numeric(part.deletedCount), part.planned.length, numeric(part.plannedCount),
    Array.isArray(part.failed) ? part.failed.length : NaN, numeric(part.failedCount)) : 0
  const complete = policy.evidence(relaySucceeded, !!at, report.dryRun === dryRun, !!report.disabled, flag(cacheOnly), numeric(pairs),
    exact(domain), exact(removal), numeric(domain.deferred), numeric(pressure?.failed), logReasons.indexOf(pressure?.reason ?? ''),
    numeric(pressure?.deferred), !!report.scan && Object.keys(report.scan.blockers).every(code => code === 'discovery'),
    numeric(total), Array.isArray(discoveryErrors) ? discoveryErrors.length : NaN, digests.length, flag(report.incomplete))
  return `at=${at ?? '-'} dryRun=${dryRun} cacheOnly=${cacheOnly ?? '-'} matchedCasePairs=${pairs ?? '-'}` +
    ` plannedCaches=${domain.plannedCount ?? '-'} plannedWorktrees=${removal?.plannedCount ?? '-'}` +
    ` discoveryErrors=${total ?? '-'} errorDigests=${digests.join(',') || '-'} evidence=${complete ? 'complete' : 'incomplete'}`
}

const SKIP = -1, REJECT = -2, EOF = 65536
export const WORKTREE_CHILD_TIMEOUT_MS = policy.child_timeout()
const OWNER_REQUEST_MS = policy.request_timeout()
const fresh = (manifest: WorktreeOwnersManifest, now: number) =>
  !!policy.fresh(numeric(manifest.generatedAt), now)

function transientOwnerRead(error: unknown) {
  // The worker wraps a failed read after its archive poll in this error.
  // Never retry validation failures, rate limits or a missing snapshot.
  if (!(error instanceof Error)) return false
  const code = (error as NodeJS.ErrnoException).code
  return error.message === 'Archive references unavailable' ||
    !!code && ['EAGAIN', 'EINTR', 'ECONNRESET', 'ETIMEDOUT'].includes(code)
}

type Roots = Pick<WorktreeOwnersManifest, 'home' | 'stableCheckout' | 'dataDir' | 'repositories' | 'extraExcludedRoots'>
const samePaths = (a?: string[], b?: string[]) =>
  a === b || !!a && !!b && a.length === b.length && a.every((path, i) => path === b[i])
function sameRoots(a: Roots, b: Roots) {
  // The manifest builder sorts and deduplicates both lists on every read.
  return a.home === b.home && a.stableCheckout === b.stableCheckout && a.dataDir === b.dataDir &&
    samePaths(a.repositories, b.repositories) && samePaths(a.extraExcludedRoots, b.extraExcludedRoots)
}

/** Trusted child protocol. Frame the exact control line independently of
 * the final report, retaining at most one control-line prefix. */
function relay(child: ChildProcess, initial: WorktreeOwnersManifest, started: number,
  read: (deadline: number) => Promise<WorktreeOwnersManifest | null>, cancel: () => void, completion: boolean) {
  if (!child?.stdin || !child.stdout) return () => false
  const { stdin, stdout } = child
  let state = 0, closed = false, failed = false
  // A refresh needs the roots and previous timestamp, never the old task
  // graph. Keep them separate even if a coordinator read outlives the child.
  const { home, stableCheckout, dataDir, repositories, extraExcludedRoots } = initial
  const roots = { home, stableCheckout, dataDir, repositories, extraExcludedRoots }
  let requested = 0, sent = 0, previous = initial.generatedAt
  let timer: ReturnType<typeof setTimeout> | undefined
  const refuse = () => {
    if (closed || failed) return
    failed = true
    cancel()
    clearTimeout(timer)
    if (stdin.writableEnded && !stdin.writableFinished) stdin.destroy()
    else if (!stdin.destroyed && !stdin.writableEnded) stdin.end()
  }
  const request = async (seq: number) => {
    const at = Date.now()
    const deadline = policy.refresh_deadline(at, started, previous)
    if (closed || failed || at < started || deadline <= at) return refuse()
    requested = seq
    timer = setTimeout(refuse, deadline - at)
    const next = await read(deadline)
    if (closed || failed) return
    if (!next || next.generatedAt < at || next.generatedAt <= previous || !sameRoots(roots, next)) return refuse()
    const reply = JSON.stringify(completion ? { seq, manifest: next } : next) + '\n'
    const now = Date.now()
    if (!policy.refresh_allowed(numeric(next.generatedAt), now, deadline, Buffer.byteLength(reply)) ||
        stdin.destroyed || !stdin.writable) return refuse()
    const generatedAt = next.generatedAt
    const delivered = (error?: Error | null) => {
      if (error || Date.now() >= deadline || Date.now() < now) return refuse()
      sent = seq
      previous = generatedAt
      clearTimeout(timer)
    }
    // A completion child may exit after the first reply if no pressure
    // candidates survived. Its second request requires a fresh coordinator read.
    if (completion && seq === 1) stdin.write(reply, delivered)
    else stdin.end(reply, delivered)
  }
  const frame = (chunk: Buffer | string) => {
    for (let i = 0; i < chunk.length && !failed && !closed; i++) {
      if (state === SKIP) {
        i = chunk.indexOf('\n', i)
        if (i < 0) return
        state = 0
        continue
      }
      const unit = typeof chunk === 'string' ? chunk.charCodeAt(i) : chunk[i]
      state = policy.control_step(state, unit, completion, requested, sent)
      if (state === REJECT) return refuse()
      if (state < REJECT) {
        const seq = -state - 2
        state = 0
        void request(seq).catch(refuse)
      }
    }
  }
  stdin.on('error', refuse)
  stdout.on('data', frame)
  return () => {
    closed = true
    cancel()
    clearTimeout(timer)
    stdout.off('data', frame)
    stdin.off('error', refuse)
    if (!stdin.destroyed && !stdin.writableEnded) stdin.destroy()
    return !failed && requested === sent && (state === SKIP || policy.control_step(state, EOF, completion, requested, sent) === 0)
  }
}

function validPressure(p: WorktreePressureSummary, domain: ChildDomain, freedBytes: number, dryRun: boolean, early: boolean, queued = 0) {
  if (!p || typeof p.reason !== 'string' || !/^[a-z0-9-]{1,80}$/.test(p.reason)) return false
  const mode = ['off', 'preview', 'apply'].indexOf(p.mode)
  if (!policy.pressure(mode, early, dryRun, p.reason === 'disabled' || p.reason === 'caller-excluded', queued,
    numeric(p.considered), numeric(p.planned), numeric(p.deleted), numeric(p.failed), numeric(p.deferred),
    numeric(p.allocatedBytes), freedBytes, domain.deletedCount ?? domain.deleted.length, domain.plannedCount ?? domain.planned.length)) return false
  const { availableBefore, availableAfter, deltaBytes } = p
  if (availableBefore === null || availableAfter === null) return deltaBytes === null &&
    (availableBefore === null || count(availableBefore)) && (availableAfter === null || count(availableAfter))
  return !!policy.volume(numeric(availableBefore), numeric(availableAfter), numeric(deltaBytes))
}

export function createWorktreeCacheService(host: WorktreeCacheHost, script: string, profile: () => WorktreeCacheProfile = () => ({}),
  platform = process.platform) {
  let live: ReturnType<typeof runChild> | undefined
  let closing: Promise<void> | undefined
  let cancelRead: (() => void) | undefined
  function stopChildren() {
    cancelRead?.()
    return closing ??= live?.stop() ?? Promise.resolve()
  }

  const errors = new Set<string>()
  const markerPath = () => join(host.retentionDirectory(), 'worktree-caches-last-run.json')

  function logError(message: string): void {
    if (!errors.has(message)) {
      errors.add(message)
      console.warn('[worktree-caches]', message)
    }
  }

  // The service and relay serialize reads. Race the host promise directly
  // so a stalled remote call cannot retain the waiting child or run queue.
  async function snapshot(until?: number): Promise<WorktreeOwnersManifest | null> {
    const start = Date.now()
    const deadline = until ?? start + OWNER_REQUEST_MS
    if (closing || start >= deadline) return null
    const stopped = Promise.withResolvers<null>()
    let cancelled = false
    const cancel = cancelRead = () => { cancelled = true; stopped.resolve(null) }
    // Relay deadlines cover delivery too, and call cancel on refusal or exit.
    const timer = until === undefined ? setTimeout(cancel, OWNER_REQUEST_MS) : undefined
    const read = () => Promise.race([host.worktreeOwners!(), stopped.promise])
    let owners
    try {
      try { owners = await read() }
      catch (error) {
        const retryAt = Date.now()
        if (cancelled || !transientOwnerRead(error) || closing || retryAt < start || retryAt >= deadline) throw error
        owners = await read()
        if (!owners || owners.generatedAt < retryAt) return null
      }
    } finally {
      clearTimeout(timer)
      if (cancelRead === cancel) cancelRead = undefined
    }
    if (cancelled || closing || !owners || Date.now() >= deadline) return null
    const manifest = manifestFromOwners(owners, { home: host.home(), source: host.sourceRepository(),
      dataDir: host.dataPath(), excludedRoots: profile().excludedRoots, maxIdleWorktrees: profile().maxIdleWorktrees, generatedAt: owners.generatedAt })
    return fresh(manifest, Date.now()) ? manifest : null
  }

  async function prune(options: WorktreePruneOptions, early: boolean): Promise<WorktreeCacheSummary | null> {
    const skipped = (reason: string): WorktreeCacheSummary => ({
      freedBytes: 0, deleted: 0, skipped: { 'worktree-caches': reason },
      availableBefore: 0, availableAfter: 0, dryRun: !!options.dryRun, reportPath: null,
      planned: 0, removedWorktrees: 0, plannedWorktrees: 0
    })
    let requestFile: string | undefined
    try {
      if (!existsSync(script)) throw new Error('Worktree cache script unavailable')
      let ownersArgument: '--owners-file' | '--owners-request'
      let manifest: WorktreeOwnersManifest | null = null
      if (typeof host.worktreeOwners === 'function') {
        manifest = await snapshot()
        if (closing) return null
        if (!manifest) return skipped('refs-unavailable')
        requestFile = join(host.retentionDirectory(), `worktree-owners-${randomUUID()}.json`)
        host.writePrivateJson(requestFile, manifest)
        ownersArgument = '--owners-file'
      } else {
        const source = normalized(host.sourceRepository(), host.home())
        if (!source) throw new Error('Stable checkout unavailable')
        const database = host.db().name
        if (!database || database === ':memory:') throw new Error('File-backed ownership database required')
        requestFile = join(host.retentionDirectory(), `worktree-owners-${randomUUID()}.request.json`)
        host.writePrivateJson(requestFile, { database: resolve(database), home: host.home(), source,
          excludedRoots: profile().excludedRoots, maxIdleWorktrees: profile().maxIdleWorktrees })
        ownersArgument = '--owners-request'
      }
      // Electron omits node:sqlite; use the supported standalone Node runtime there.
      const started = Date.now()
      const completion = options.source === 'completed'
      const pending = live = runChild(process.versions.electron ? 'node' : process.execPath, [script, '--json', '--data', host.dataPath(), ownersArgument, requestFile,
        '--parent-pid', String(process.pid), '--deadline', String(started + WORKTREE_CHILD_TIMEOUT_MS - 60_000), '--source', options.source,
        ...(Number.isSafeInteger(options.targetFreeBytes) && options.targetFreeBytes! > 0 ? ['--target-free-bytes', String(options.targetFreeBytes)] : []),
        ...(options.dryRun ? ['--dry-run'] : []), ...(early && manifest ? ['--pressure-check'] : []),
        ...(completion && manifest ? ['--completion-refresh-v2'] : [])], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: WORKTREE_CHILD_TIMEOUT_MS, maxBuffer: 64 * 1024 ** 2, platform
      })
      const finish = early && manifest ? relay(pending.child, manifest, started, snapshot, () => cancelRead?.(), completion) : () => true
      manifest = null
      let report: ChildReport, relaySucceeded: boolean
      try {
        const stdout = await pending.output
        const output = stdout.trimEnd()
        report = JSON.parse(output.slice(output.lastIndexOf('\n') + 1))
      } finally { live = undefined; relaySucceeded = finish() }
      const domain = report.domains?.['worktree-caches'], removal = report.domains?.['worktree-removal']
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !validDomain(domain)
        || (report.scan !== undefined && !validScan(report.scan))
        || (report.stopped !== undefined && !['signal', 'deadline', 'orphaned', 'refresh'].includes(report.stopped))
        || (report.incomplete !== undefined && typeof report.incomplete !== 'boolean')
        || (domain.pressure !== undefined && !validPressure(domain.pressure, domain, report.freedBytes, !!options.dryRun, early, report.scan?.queued ?? 8))
        || (removal !== undefined && !validDomain(removal))
        || !validAvailability(report)) throw new Error('Invalid worktree cache report')
      if (report.error) throw new Error('Child reported failure')
      const causes = Object.entries(report.scan?.blockers ?? {})
      const authorityIntact = relaySucceeded && !closing && !(early && domain.pressure?.reason === 'caller-excluded')
      const incomplete = !authorityIntact || domain.pressure?.reason === 'disabled' || !!report.stopped ||
        causes.length > 0 || report.incomplete || !!domain.deferred || !!domain.pressure?.failed ||
        [domain, removal].some(d => d && (d.failed?.length || d.failedCount ||
          ['cleanup-busy', 'owners-invalid', 'owners-stale', 'inspection-failed', 'process-scan-failed'].includes(d.reason ?? '')))
      const removedWorktrees = removal ? removal.deletedCount ?? removal.deleted.length : 0
      const plannedWorktrees = removal ? removal.plannedCount ?? removal.planned.length : 0
      const deleted = (domain.deletedCount ?? domain.deleted.length) + removedWorktrees
      if ((report.dryRun !== undefined && typeof report.dryRun !== 'boolean') ||
          !policy.consistent(report.dryRun !== undefined, !!report.dryRun, !!options.dryRun, deleted, report.freedBytes,
            domain.cacheOnly === true, !!removal, plannedWorktrees, removedWorktrees)) {
        throw new Error('Inconsistent worktree cache report')
      }
      const evidence = runEvidence(report, host.home(), started, !!options.dryRun, authorityIntact)
      const blockedIds = new Set<string>()
      let blockedWorktrees = 0
      if (domain.worktrees !== undefined && !Array.isArray(domain.worktrees)) throw new Error('Invalid worktree list')
      // On Windows the child only discovers: every checkout it found stays, unproven idle.
      const unported = platform === 'win32' && domain.status === 'skipped' && domain.reason === 'unsupported-platform'
      if (unported) {
        const listed = domain.worktrees?.length ?? 0
        blockedWorktrees = count(domain.worktreesCount, listed) ? domain.worktreesCount! : listed
      }
      else for (const row of domain.worktrees ?? []) {
        if (!policy.blocked(row.owner === 'finished', removalReasons.includes(row.removal ?? ''), retireReasons.includes(row.retire ?? ''))) continue
        blockedWorktrees++
        if (options.source === 'completed' && blockedIds.size < taskLimit) {
          for (const id of row.taskIds) { blockedIds.add(id); if (blockedIds.size === taskLimit) break }
        }
      }
      const summary: WorktreeCacheSummary = {
        ...(options.source === 'completed' && { blockedWorktrees, blockedTaskIds: [...blockedIds] }),
        ...(unported && { blockedWorktrees }),
        freedBytes: report.freedBytes, deleted,
        skipped: domain.status === 'skipped' ? { 'worktree-caches': domain.reason ?? 'unknown' } : {},
        ...((report.stopped || domain.status !== 'skipped' && incomplete) && { failures: { 'worktree-caches': report.stopped ? 'stopped' : 'scan-incomplete' } }),
        availableBefore: report.availableBefore, availableAfter: report.availableAfter, dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled || incomplete ? null : join(host.retentionDirectory(), 'worktree-caches-latest.json'),
        ...(domain.pressure && { pressure: domain.pressure }),
        planned: (domain.plannedCount ?? domain.planned.length) + plannedWorktrees, removedWorktrees, plannedWorktrees,
        ...(isRecord(removal?.retire) && { retire: removal.retire })
      }
      if (options.source !== 'completed' && !options.dryRun && !report.disabled && !incomplete) {
        try { host.writePrivateJson(markerPath(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes,
          ...(domain.attribution && { attribution: domain.attribution }) }) }
        catch { logError('Could not persist the completion marker') }
      }
      const scan = causes.map(([code, n]) => `${code}=${n}`).join(',') ||
        (!relaySucceeded ? 'refresh=1' : incomplete ? 'incomplete' : 'complete')
      const p = domain.pressure
      const source = ['daily', 'host', 'disk-check', 'completed'].includes(options.source) ? options.source : '-'
      console.info(`[worktree-caches] source=${source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted} worktrees=${removedWorktrees} skipped=${logReason(domain.reason)}` +
        ` scan=${scan} stopped=${report.stopped ?? '-'} queued=${report.scan?.queued ?? '-'} pressure=${logReason(p?.reason)} considered=${p?.considered ?? '-'} planned=${p?.planned ?? '-'} available ${summary.availableBefore ?? 'unknown'} → ${summary.availableAfter ?? 'unknown'} ${evidence}`)
      return summary
    } catch { logError('Worktree cleanup or ownership validation failed'); return null }
    finally { if (requestFile) { try { rmSync(requestFile, { force: true }) } catch { logError('Could not remove the private request') } } }
  }
  let inFlight: { source: WorktreePruneOptions['source']; dryRun: boolean; promise: Promise<WorktreeCacheSummary | null> } | null = null
  async function run(options: WorktreePruneOptions): Promise<WorktreeCacheSummary | null> {
    const dryRun = !!options.dryRun
    const { source } = options
    const early = typeof host.worktreeOwners === 'function' &&
      (source === 'completed' || (source === 'disk-check' || source === 'daily') && !dryRun || source === 'host' && dryRun)
    while (inFlight) {
      if (inFlight.source === source && inFlight.dryRun === dryRun) return inFlight.promise
      // A caller with a different intent needs a new snapshot after waiting.
      await inFlight.promise
    }
    if (closing) return null
    const current = { source, dryRun, promise: prune({ source, dryRun, targetFreeBytes: options.targetFreeBytes }, early) }
    inFlight = current
    try { return await current.promise }
    finally { if (inFlight === current) inFlight = null }
  }

  return { supportsCompletion: true, marker: markerPath, run, stopChildren }
}

export function activate(context: { features: { register(id: string, implementation: object): void }; profile?(): Readonly<Record<string, unknown>>; onDispose?(fn: () => void): void }): void {
  const stops = new Set<() => Promise<void>>()
  let disposed = false
  context.onDispose?.(() => { disposed = true; for (const stop of stops) void stop(); stops.clear() })
  context.features.register('worktree-caches', {
    createService(host: WorktreeCacheHost) {
      // Read on every run: a profile package may load after this one.
      const service = createWorktreeCacheService(host, join(__dirname, 'bin', 'worktree-caches.mjs'), () => context.profile?.() ?? {})
      let callers = 0
      return { ...service, async run(options: WorktreePruneOptions) {
        if (disposed) return null
        if (++callers === 1) stops.add(service.stopChildren)
        try { return await service.run(options) }
        finally { if (--callers === 0) stops.delete(service.stopChildren) }
      } }
    }
  })
}
