import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { WorktreeCacheHost, WorktreeCacheSummary, WorktreeOwnersManifest, WorktreePruneOptions } from './host'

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

export function buildWorktreeOwnersManifest(host: WorktreeCacheHost, now = Date.now(), profile: WorktreeCacheProfile = {}): WorktreeOwnersManifest {
  const sql = host.db(), home = host.home(), source = host.sourceRepository()
  const repoRows = sql.prepare(`SELECT directory AS path FROM projects WHERE directory IS NOT NULL
    UNION SELECT path FROM project_resources WHERE kind='repo'`).all() as Array<{ path: unknown }>
  const repositories = [...new Set([...repoRows.map(row => normalized(row.path, home)), normalized(source, home)]
    .filter((path): path is string => path !== null))].sort()
  // A malformed legacy result might be the only record of an active owner.
  if (sql.prepare(`SELECT 1 FROM task_stage_records r JOIN tasks t ON t.id=r.task_id
    WHERE r.output IS NOT NULL AND NOT json_valid(r.output) LIMIT 1`).get()) {
    throw new Error('Invalid legacy worktree ownership record')
  }
  const rows = sql.prepare(`SELECT r.task_id, json_extract(r.output,'$.worktreePath') AS w,
    json_extract(r.output,'$.repositoryPath') AS p, t.status, t.completed_at, t.updated_at,
    EXISTS(SELECT 1 FROM task_node_visits v WHERE v.task_id=t.id AND v.status='active') AS active_visit
    FROM task_stage_records r JOIN tasks t ON t.id=r.task_id WHERE json_valid(r.output)`).all() as Array<{
      task_id: string; w: unknown; p: unknown; status: string; completed_at: number | null; updated_at: number; active_visit: number
    }>
  const owned = new Map<string, WorktreeOwnersManifest['owned'][number]>()
  for (const row of rows) {
    for (const value of [row.w, row.p]) {
      const path = normalized(value, home)
      if (!path) continue
      const active = !['done', 'canceled'].includes(row.status) || !!row.active_visit
      const at = row.completed_at ?? row.updated_at
      // Invalid legacy timestamps cannot establish a finished idle interval.
      const finished = Number.isFinite(at) && at >= 0
      const current = owned.get(path) ?? { path, state: 'finished', finishedAt: null, taskIds: [] }
      if (active || !finished) current.state = 'active'
      if (finished) current.finishedAt = Math.max(current.finishedAt ?? 0, at)
      if (!current.taskIds.includes(row.task_id)) current.taskIds.push(row.task_id)
      owned.set(path, current)
    }
  }
  const stableCheckout = normalized(source, home)
  if (!stableCheckout) throw new Error('Stable checkout unavailable')
  const extraExcludedRoots = [...new Set((Array.isArray(profile.excludedRoots) ? profile.excludedRoots : [])
    .map(path => normalized(path, home)).filter((path): path is string => path !== null))].sort()
  return { version: 1, generatedAt: now, home, dataDir: resolve(host.dataPath()),
    stableCheckout, repositories, ...(extraExcludedRoots.length ? { extraExcludedRoots } : {}),
    owned: [...owned.values()].sort((a, b) => a.path.localeCompare(b.path)) }
}

const runChild = promisify(execFile)

interface ChildDomain { status: 'pruned' | 'skipped'; reason?: string; deleted: unknown[]; planned: unknown[]; deletedCount?: number; plannedCount?: number }
interface ChildReport {
  freedBytes: number
  availableBefore: number
  availableAfter: number
  disabled?: boolean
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
    try {
      if (!existsSync(script)) throw new Error('Worktree cache script unavailable')
      const file = join(host.retentionDirectory(), 'worktree-owners.json')
      host.writePrivateJson(file, buildWorktreeOwnersManifest(host, Date.now(), profile()))
      const { stdout } = await runChild(process.execPath, [script, '--json', '--data', host.dataPath(), '--owners-file', file,
        ...(options.dryRun ? ['--dry-run'] : [])], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: WORKTREE_CHILD_TIMEOUT_MS, maxBuffer: 64 * 1024 ** 2
      })
      const report = JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as ChildReport
      const domain = report.domains?.['worktree-caches'], removal = report.domains?.['worktree-removal']
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !validDomain(domain)
        || (removal !== undefined && !validDomain(removal))
        || !Number.isFinite(report.availableBefore) || !Number.isFinite(report.availableAfter)
        || report.availableBefore < 0 || report.availableAfter < 0) throw new Error('Invalid worktree cache report')
      const removedWorktrees = removal ? removal.deletedCount ?? removal.deleted.length : 0
      const plannedWorktrees = removal ? removal.plannedCount ?? removal.planned.length : 0
      const summary: WorktreeCacheSummary = {
        freedBytes: report.freedBytes, deleted: (domain.deletedCount ?? domain.deleted.length) + removedWorktrees,
        skipped: domain.status === 'skipped' ? { 'worktree-caches': domain.reason ?? 'unknown' } : {},
        availableBefore: report.availableBefore, availableAfter: report.availableAfter, dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled ? null : join(host.retentionDirectory(), 'worktree-caches-latest.json'),
        planned: (domain.plannedCount ?? domain.planned.length) + plannedWorktrees, removedWorktrees, plannedWorktrees
      }
      if (!options.dryRun && !report.disabled) {
        try { host.writePrivateJson(markerPath(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes }) }
        catch (error) { logError(error) }
      }
      console.info(`[worktree-caches] source=${options.source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted} worktrees=${removedWorktrees} skipped=${domain.reason ?? '-'} available ${summary.availableBefore} → ${summary.availableAfter}`)
      return summary
    } catch (error) { logError(error); return null }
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
