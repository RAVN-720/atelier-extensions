import { execFile } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { manifestFromOwners } from '../bin/worktree-owners.mjs'
import type { WorktreeCacheHost, WorktreeCacheSummary, WorktreePruneOptions } from './host'

export type { WorktreeCacheHost, WorktreeCacheSummary, WorktreePruneOptions } from './host'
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

interface ChildDomain { status: 'pruned' | 'skipped'; reason?: string; deleted: unknown[]; planned: unknown[]; deletedCount?: number; plannedCount?: number }
interface ChildReport {
  freedBytes: number
  availableBefore: number
  availableAfter: number
  disabled?: boolean
  error?: string
  // Reports from scripts older than whole-worktree removal have no removal domain.
  domains: { 'worktree-caches': ChildDomain; 'worktree-removal'?: ChildDomain }
}
const validDomain = (domain: ChildDomain | undefined): domain is ChildDomain => !!domain && Array.isArray(domain.deleted)
  && Array.isArray(domain.planned) && ['pruned', 'skipped'].includes(domain.status)
  && [[domain.deletedCount, domain.deleted], [domain.plannedCount, domain.planned]].every(([count, paths]) =>
    count === undefined || (Number.isSafeInteger(count) && (count as number) >= (paths as unknown[]).length))

export function createWorktreeCacheService(host: WorktreeCacheHost, script: string, profile: () => WorktreeCacheProfile = () => ({})) {
  const errors = new Set<string>()
  const markerPath = () => join(host.retentionDirectory(), 'worktree-caches-last-run.json')

  function logError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    if (!errors.has(message)) {
      errors.add(message)
      console.warn('[worktree-caches]', message)
    }
  }

  async function prune(options: WorktreePruneOptions): Promise<WorktreeCacheSummary | null> {
    let requestFile: string | undefined
    try {
      if (!existsSync(script)) throw new Error('Worktree cache script unavailable')
      let ownersArgument: '--owners-file' | '--owners-request'
      if (typeof host.worktreeOwners === 'function') {
        const owners = await host.worktreeOwners()
        if (!owners) return { freedBytes: 0, deleted: 0, skipped: { 'worktree-caches': 'refs-unavailable' },
          availableBefore: 0, availableAfter: 0, dryRun: !!options.dryRun, reportPath: null,
          planned: 0, removedWorktrees: 0, plannedWorktrees: 0 }
        const manifest = manifestFromOwners(owners, { home: host.home(), source: host.sourceRepository(),
          dataDir: host.dataPath(), excludedRoots: profile().excludedRoots, generatedAt: owners.generatedAt })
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
      const { stdout } = await runChild(process.versions.electron ? 'node' : process.execPath, [script, '--json', '--data', host.dataPath(), ownersArgument, requestFile,
        ...(options.dryRun ? ['--dry-run'] : [])], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: WORKTREE_CHILD_TIMEOUT_MS, maxBuffer: 64 * 1024 ** 2
      })
      const report = JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as ChildReport
      const domain = report.domains?.['worktree-caches'], removal = report.domains?.['worktree-removal']
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !validDomain(domain)
        || (removal !== undefined && !validDomain(removal))
        || !Number.isFinite(report.availableBefore) || !Number.isFinite(report.availableAfter)
        || report.availableBefore < 0 || report.availableAfter < 0) throw new Error('Invalid worktree cache report')
      if (report.error) throw new Error(report.error)
      const incomplete = ['cleanup-busy', 'owners-invalid', 'owners-stale', 'inspection-failed'].includes(domain.reason ?? '')
      const removedWorktrees = removal ? removal.deletedCount ?? removal.deleted.length : 0
      const plannedWorktrees = removal ? removal.plannedCount ?? removal.planned.length : 0
      const summary: WorktreeCacheSummary = {
        freedBytes: report.freedBytes, deleted: (domain.deletedCount ?? domain.deleted.length) + removedWorktrees,
        skipped: domain.status === 'skipped' ? { 'worktree-caches': domain.reason ?? 'unknown' } : {},
        availableBefore: report.availableBefore, availableAfter: report.availableAfter, dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled || incomplete ? null : join(host.retentionDirectory(), 'worktree-caches-latest.json'),
        planned: (domain.plannedCount ?? domain.planned.length) + plannedWorktrees, removedWorktrees, plannedWorktrees
      }
      if (!options.dryRun && !report.disabled && !incomplete) {
        try { host.writePrivateJson(markerPath(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes }) }
        catch (error) { logError(error) }
      }
      console.info(`[worktree-caches] source=${options.source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted} worktrees=${removedWorktrees} skipped=${domain.reason ?? '-'} available ${summary.availableBefore} → ${summary.availableAfter}`)
      return summary
    } catch (error) { logError(error); return null }
    finally { if (requestFile) { try { rmSync(requestFile, { force: true }) } catch (error) { logError(error) } } }
  }
  let inFlight: { dryRun: boolean; promise: Promise<WorktreeCacheSummary | null> } | null = null
  async function run(options: WorktreePruneOptions): Promise<WorktreeCacheSummary | null> {
    const dryRun = !!options.dryRun
    while (inFlight) {
      if (inFlight.dryRun === dryRun) return inFlight.promise
      // A real run must never silently become a dry run, or vice versa.
      await inFlight.promise
    }
    const current = { dryRun, promise: prune(options) }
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
