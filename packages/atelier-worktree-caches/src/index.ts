import { execFile, type ChildProcess } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { manifestFromOwners } from '../bin/worktree-owners.mjs'
import type { WorktreeCacheHost, WorktreeCacheSummary, WorktreeOwnersManifest, WorktreePressureSummary, WorktreePruneOptions } from './host'

export type { WorktreeCacheHost, WorktreeCacheSummary, WorktreePressureSummary, WorktreePruneOptions } from './host'
export const WORKTREE_CHILD_TIMEOUT_MS = 30 * 60_000

function normalized(value: unknown, home: string): string | null {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null
  const expanded = value.startsWith('~/') ? join(home, value.slice(2)) : value
  return isAbsolute(expanded) ? resolve(expanded) : null
}
/** Per-host values a profile package contributes for `atelier-worktree-caches` (SDK 1.17 `contributes.profiles`). */
export interface WorktreeCacheProfile {
  /** More directories (absolute or `~/`) whose worktrees this job never touches. */
  excludedRoots?: unknown
}


const runChild = promisify(execFile)

interface ChildDomain {
  status: 'pruned' | 'skipped'
  reason?: string
  deleted: unknown[]
  planned: unknown[]
  deletedCount?: number
  plannedCount?: number
  failed?: unknown[]
  failedCount?: number
  pressure?: WorktreePressureSummary
}
interface ChildScan {
  exclusions: Record<string, number>
  blockers: Record<string, number>
  queued: number
}
interface ChildReport {
  scan?: ChildScan
  freedBytes: number
  availableBefore: number | null
  availableAfter: number | null
  disabled?: boolean
  incomplete?: boolean
  error?: string
  // Reports from scripts older than whole-worktree removal have no removal domain.
  domains: { 'worktree-caches': ChildDomain; 'worktree-removal'?: ChildDomain }
}
const validDomain = (domain: ChildDomain | undefined): domain is ChildDomain => !!domain && Array.isArray(domain.deleted)
  && Array.isArray(domain.planned) && ['pruned', 'skipped'].includes(domain.status)
  && [[domain.deletedCount, domain.deleted], [domain.plannedCount, domain.planned]].every(([count, paths]) =>
    count === undefined || (Number.isSafeInteger(count) && (count as number) >= (paths as unknown[]).length))

const exclusions = new Set(['stale-gitdir', 'main-checkout', 'protected-group'])
const blockers = new Set(['discovery', 'ownership', 'process', 'budget', 'interrupted', 'peer', 'source-walk',
  'admin', 'collection', 'target-walk', 'git-proof', 'deletion', 'volume', 'refresh', 'pressure-inspection',
  'report-write', 'internal'])
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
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
const logReasons = new Set(['cleanup-busy', 'owners-invalid', 'owners-stale', 'inspection-failed',
  'process-scan-failed', 'caller-excluded', 'no-candidates', 'disabled', 'ordinary-incomplete', 'invalid-volume',
  'below-threshold', 'relief', 'budget', 'process-expired', 'refresh-error', 'partial-failure', 'walk-limit',
  'target-cap', 'completed', 'proof-rejected'])
const logReason = (reason?: string) => reason && logReasons.has(reason) ? reason : '-'

const CONTROL = 'ATELIER_REFRESH_OWNERS_V1'
const MAX_OWNER_AGE = 10 * 60_000
const MAX_REFRESH_BYTES = 16 * 1024 ** 2
const fresh = (manifest: WorktreeOwnersManifest, now: number) =>
  manifest.generatedAt <= now && now - manifest.generatedAt < MAX_OWNER_AGE

function sameRoots(a: WorktreeOwnersManifest, b: WorktreeOwnersManifest) {
  // The manifest builder sorts and deduplicates both lists on every read.
  return a.home === b.home && a.stableCheckout === b.stableCheckout && a.dataDir === b.dataDir &&
    JSON.stringify(a.repositories) === JSON.stringify(b.repositories) &&
    JSON.stringify(a.extraExcludedRoots) === JSON.stringify(b.extraExcludedRoots)
}

/** Trusted child protocol. Frame the exact control line independently of
 * execFile's final report, retaining at most one control-line prefix. */
function relay(child: ChildProcess, initial: WorktreeOwnersManifest, started: number,
  read: () => Promise<WorktreeOwnersManifest | null>) {
  if (!child?.stdin || !child.stdout) return () => false
  const { stdin, stdout } = child
  let pending = '', skip = false, requested = false, closed = false, failed = false, sent = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const refuse = () => {
    if (closed || failed) return
    failed = true
    clearTimeout(timer)
    if (stdin.writableEnded && !stdin.writableFinished) stdin.destroy()
    else if (!stdin.destroyed && !stdin.writableEnded) stdin.end()
  }
  const request = async () => {
    const at = Date.now()
    const deadline = Math.min(at + 90_000, started + 15 * 60_000, started + WORKTREE_CHILD_TIMEOUT_MS,
      initial.generatedAt + MAX_OWNER_AGE)
    if (requested || failed || at < started || deadline <= at) return refuse()
    requested = true
    timer = setTimeout(refuse, deadline - at)
    // The host call has its own timeout and no abort signal. Late results are
    // discarded even if the child exits or a duplicate frame arrives first.
    const next = await read()
    if (closed || failed) return
    if (!next || next.generatedAt < at || next.generatedAt <= initial.generatedAt || !sameRoots(initial, next)) return refuse()
    const line = JSON.stringify(next) + '\n'
    const now = Date.now()
    if (Buffer.byteLength(line) > MAX_REFRESH_BYTES || now >= deadline || !fresh(next, now) ||
        stdin.destroyed || !stdin.writable) return refuse()
    stdin.end(line, () => {
      if (Date.now() >= deadline || Date.now() < now) refuse()
      else sent = true
      clearTimeout(timer)
    })
  }
  const frame = (chunk: Buffer | string) => {
    const data = chunk.toString()
    let start = 0
    while (start < data.length) {
      const nl = data.indexOf('\n', start)
      const end = nl < 0 ? data.length : nl
      if (pending.length + end - start > CONTROL.length) skip = true
      if (!skip) pending += data.slice(start, end)
      if (nl < 0) return
      if (!skip && pending === CONTROL) void request().catch(refuse)
      pending = ''
      skip = false
      start = nl + 1
    }
  }
  stdin.on('error', refuse)
  stdout.on('data', frame)
  return () => {
    closed = true
    clearTimeout(timer)
    stdout.off('data', frame)
    stdin.off('error', refuse)
    return !failed && (!requested || sent)
  }
}

function validPressure(p: WorktreePressureSummary, domain: ChildDomain, freedBytes: number, dryRun: boolean, early: boolean) {
  if (!p || !['off', ...(early ? [dryRun ? 'preview' : 'apply'] : [])].includes(p.mode) ||
      typeof p.reason !== 'string' || !/^[a-z0-9-]{1,80}$/.test(p.reason) ||
      ![p.considered, p.planned, p.deleted, p.failed, p.deferred, p.allocatedBytes].every(count) ||
      p.considered > 8 || p.planned > p.considered || p.deleted > p.planned || p.failed + p.deleted > p.considered ||
      p.deleted > (domain.deletedCount ?? domain.deleted.length) || p.allocatedBytes > freedBytes ||
      p.mode === 'off' && p.considered !== 0 ||
      p.mode !== 'apply' && (p.deleted !== 0 || p.allocatedBytes !== 0) ||
      dryRun && p.planned > (domain.plannedCount ?? domain.planned.length)) return false
  const { availableBefore, availableAfter, deltaBytes } = p
  if (availableBefore !== null && !count(availableBefore) || availableAfter !== null && !count(availableAfter)) return false
  return availableBefore === null || availableAfter === null ? deltaBytes === null :
    Number.isSafeInteger(deltaBytes) && deltaBytes === availableAfter - availableBefore
}

export function createWorktreeCacheService(host: WorktreeCacheHost, script: string, profile: () => WorktreeCacheProfile = () => ({})) {
  const errors = new Set<string>()
  const markerPath = () => join(host.retentionDirectory(), 'worktree-caches-last-run.json')

  function logError(message: string): void {
    if (!errors.has(message)) {
      errors.add(message)
      console.warn('[worktree-caches]', message)
    }
  }

  async function snapshot(): Promise<WorktreeOwnersManifest | null> {
    const owners = await host.worktreeOwners!()
    if (!owners) return null
    const manifest = manifestFromOwners(owners, { home: host.home(), source: host.sourceRepository(),
      dataDir: host.dataPath(), excludedRoots: profile().excludedRoots, generatedAt: owners.generatedAt })
    return fresh(manifest, Date.now()) ? manifest : null
  }

  async function prune(options: WorktreePruneOptions, early: boolean): Promise<WorktreeCacheSummary | null> {
    let requestFile: string | undefined
    try {
      if (!existsSync(script)) throw new Error('Worktree cache script unavailable')
      let ownersArgument: '--owners-file' | '--owners-request'
      let manifest: WorktreeOwnersManifest | null = null
      if (typeof host.worktreeOwners === 'function') {
        manifest = await snapshot()
        if (!manifest) return { freedBytes: 0, deleted: 0, skipped: { 'worktree-caches': 'refs-unavailable' },
          availableBefore: 0, availableAfter: 0, dryRun: !!options.dryRun, reportPath: null,
          planned: 0, removedWorktrees: 0, plannedWorktrees: 0 }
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
          excludedRoots: profile().excludedRoots })
        ownersArgument = '--owners-request'
      }
      // Electron omits node:sqlite; use the supported standalone Node runtime there.
      const started = Date.now()
      const pending = runChild(process.versions.electron ? 'node' : process.execPath, [script, '--json', '--data', host.dataPath(), ownersArgument, requestFile,
        ...(options.dryRun ? ['--dry-run'] : []), ...(early && manifest ? ['--pressure-check'] : [])], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: WORKTREE_CHILD_TIMEOUT_MS, maxBuffer: 64 * 1024 ** 2
      })
      const finish = early && manifest ? relay(pending.child, manifest, started, snapshot) : () => true
      let report: ChildReport, relaySucceeded: boolean
      try {
        const { stdout } = await pending
        const output = stdout.trimEnd()
        report = JSON.parse(output.slice(output.lastIndexOf('\n') + 1))
      } finally { relaySucceeded = finish() }
      const domain = report.domains?.['worktree-caches'], removal = report.domains?.['worktree-removal']
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !validDomain(domain)
        || (report.scan !== undefined && !validScan(report.scan))
        || (report.incomplete !== undefined && typeof report.incomplete !== 'boolean')
        || (domain.pressure !== undefined && !validPressure(domain.pressure, domain, report.freedBytes, !!options.dryRun, early))
        || (removal !== undefined && !validDomain(removal))
        || !validAvailability(report)) throw new Error('Invalid worktree cache report')
      if (report.error) throw new Error('Child reported failure')
      const causes = Object.entries(report.scan?.blockers ?? {})
      const incomplete = !relaySucceeded || causes.length > 0 || report.incomplete || !!domain.pressure?.failed ||
        [domain, removal].some(d => d && (d.failed?.length || d.failedCount ||
          ['cleanup-busy', 'owners-invalid', 'owners-stale', 'inspection-failed', 'process-scan-failed'].includes(d.reason ?? '')))
      const removedWorktrees = removal ? removal.deletedCount ?? removal.deleted.length : 0
      const plannedWorktrees = removal ? removal.plannedCount ?? removal.planned.length : 0
      const summary: WorktreeCacheSummary = {
        freedBytes: report.freedBytes, deleted: (domain.deletedCount ?? domain.deleted.length) + removedWorktrees,
        skipped: domain.status === 'skipped' ? { 'worktree-caches': domain.reason ?? 'unknown' } : {},
        ...(domain.status === 'pruned' && incomplete && { failures: { 'worktree-caches': 'scan-incomplete' } }),
        availableBefore: report.availableBefore, availableAfter: report.availableAfter, dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled || incomplete ? null : join(host.retentionDirectory(), 'worktree-caches-latest.json'),
        ...(domain.pressure && { pressure: domain.pressure }),
        planned: (domain.plannedCount ?? domain.planned.length) + plannedWorktrees, removedWorktrees, plannedWorktrees
      }
      if (!options.dryRun && !report.disabled && !incomplete) {
        try { host.writePrivateJson(markerPath(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes }) }
        catch { logError('Could not persist the completion marker') }
      }
      const scan = causes.map(([code, n]) => `${code}=${n}`).join(',') ||
        (!relaySucceeded ? 'refresh=1' : incomplete ? 'incomplete' : 'complete')
      const p = domain.pressure
      console.info(`[worktree-caches] source=${options.source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted} worktrees=${removedWorktrees} skipped=${logReason(domain.reason)}` +
        ` scan=${scan} queued=${report.scan?.queued ?? '-'} pressure=${logReason(p?.reason)} considered=${p?.considered ?? '-'} planned=${p?.planned ?? '-'} available ${summary.availableBefore ?? 'unknown'} → ${summary.availableAfter ?? 'unknown'}`)
      return summary
    } catch { logError('Worktree cleanup or ownership validation failed'); return null }
    finally { if (requestFile) { try { rmSync(requestFile, { force: true }) } catch { logError('Could not remove the private request') } } }
  }
  let inFlight: { dryRun: boolean; early: boolean; promise: Promise<WorktreeCacheSummary | null> } | null = null
  async function run(options: WorktreePruneOptions): Promise<WorktreeCacheSummary | null> {
    const dryRun = !!options.dryRun
    const early = typeof host.worktreeOwners === 'function' &&
      (options.source === 'disk-check' && !dryRun || options.source === 'host' && dryRun)
    while (inFlight) {
      if (inFlight.dryRun === dryRun && inFlight.early === early) return inFlight.promise
      // A caller with a different intent needs a new snapshot after waiting.
      await inFlight.promise
    }
    const current = { dryRun, early, promise: prune(options, early) }
    inFlight = current
    try { return await current.promise }
    finally { if (inFlight === current) inFlight = null }
  }

  return { marker: markerPath, run }
}

export function activate(context: { features: { register(id: string, implementation: object): void }; profile?(): Readonly<Record<string, unknown>> }): void {
  context.features.register('worktree-caches', {
    createService(host: WorktreeCacheHost) {
      // Read on every run: a profile package may load after this one.
      return createWorktreeCacheService(host, join(__dirname, 'bin', 'worktree-caches.mjs'), () => context.profile?.() ?? {})
    }
  })
}
