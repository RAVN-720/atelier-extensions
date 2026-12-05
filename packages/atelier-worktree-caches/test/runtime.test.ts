// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const host = vi.hoisted(() => ({ repo: null as string | null, home: '', data: '', script: '', db: null as Database.Database | null,
  output: '', error: null as Error | null, execFile: vi.fn() }))
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>()
  Object.defineProperty(host.execFile, Symbol.for('nodejs.util.promisify.custom'), { configurable: true,
    value: (...args: unknown[]) => new Promise((resolve, reject) => {
      host.execFile(...args, (error: Error | null, stdout: string, stderr: string) => error ? reject(error) : resolve({ stdout, stderr }))
    }) })
  return { ...real, execFile: host.execFile }
})
vi.mock('@atelier-main/paths', () => ({ dataDir: () => host.data }))
import { retentionDir, writePrivateJson } from '@atelier-main/retention-storage'
import { startDailyRetentionSchedule, RETENTION_STARTUP_DELAY_MS, RETENTION_CHECK_MS,
  type DailyRetentionJob } from '@atelier-main/retention-schedule'
import { buildWorktreeOwnersManifest as buildManifest, createWorktreeCacheService,
  WORKTREE_CHILD_TIMEOUT_MS } from '../src/index'

const dependencies = {
  db: () => host.db!,
  dataPath: () => host.data,
  home: () => host.home,
  sourceRepository: () => host.repo,
  retentionDirectory: retentionDir,
  writePrivateJson
}
let service: ReturnType<typeof createWorktreeCacheService>
const buildWorktreeOwnersManifest = (now?: number) => buildManifest(dependencies, now)
const runWorktreeCachePrune: typeof service.run = options => service.run(options)
const startWorktreeCacheSchedule = (jobs: DailyRetentionJob[] = []) =>
  startDailyRetentionSchedule([{ marker: service.marker, run: () => service.run({ source: 'daily' }) }, ...jobs])

let directory: string
let warn: ReturnType<typeof vi.spyOn>
let info: ReturnType<typeof vi.spyOn>
const marker = () => join(host.data, 'artifact-retention/worktree-caches-last-run.json')
const report = () => ({ freedBytes: 8192, availableBefore: 100, availableAfter: 8292,
  domains: { 'worktree-caches': { status: 'pruned', deleted: [{ name: 'old-cache' }], planned: [] } } })
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'worktree-cache-daemon-'))
  host.home = join(directory, 'home'); host.repo = join(host.home, 'source checkout'); host.data = join(host.home, 'Application Support/atelier')
  mkdirSync(host.repo, { recursive: true })
  host.script = join(directory, 'worktree-caches.mjs')
  writeFileSync(host.script, '// fixture only\n')
  service = createWorktreeCacheService(dependencies, host.script)
  host.db = new Database(':memory:')
  host.db.exec(`CREATE TABLE projects(directory TEXT); CREATE TABLE project_resources(kind TEXT,path TEXT);
    CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,completed_at INTEGER,updated_at INTEGER);
    CREATE TABLE task_stage_records(task_id TEXT,output TEXT); CREATE TABLE task_node_visits(task_id TEXT,status TEXT);`)
  host.output = JSON.stringify(report()) + '\n'; host.error = null
  host.execFile.mockReset().mockImplementation((_command, _args, _options, callback) => {
    queueMicrotask(() => callback(host.error, host.output, ''))
  })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  info = vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers(); warn.mockRestore(); info.mockRestore(); host.db!.close()
  rmSync(directory, { recursive: true, force: true })
})
function task(id: string, status: string, output: unknown, completed: number | null = 100, updated = 200): void {
  host.db!.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run(id, status, completed, updated)
  host.db!.prepare('INSERT INTO task_stage_records VALUES(?,?)').run(id, JSON.stringify(output))
}
it('refuses a manifest without a known stable checkout, so nothing is pruned around it', () => {
  for (const repo of [null, 'not/absolute']) { host.repo = repo; expect(() => buildWorktreeOwnersManifest(500)).toThrow('Stable checkout unavailable') }
})

it('builds a read-only manifest from both stage paths, finished tasks, all active statuses and visits', () => {
  task('finished', 'done', { worktreePath: '~/x', repositoryPath: '/absolute/review' })
  task('canceled', 'canceled', { worktreePath: '~/x' }, null, 300)
  task('ongoing', 'in_progress', { worktreePath: '~/active' })
  task('backlog', 'backlog', { worktreePath: '~/backlog' })
  task('visited', 'done', { worktreePath: '~/visit' })
  host.db!.prepare('INSERT INTO task_node_visits VALUES(?,?)').run('visited', 'active')
  task('relative', 'done', { worktreePath: 'not/absolute', repositoryPath: null })
  host.db!.prepare('INSERT INTO task_stage_records VALUES(?,?)').run('deleted', '{"worktreePath":"/deleted"}')
  host.db!.prepare('INSERT INTO projects VALUES(?)').run('~/project')
  host.db!.prepare('INSERT INTO project_resources VALUES(?,?)').run('repo', '~/project')
  host.db!.prepare('INSERT INTO project_resources VALUES(?,?)').run('repo', '/another')
  host.db!.prepare('INSERT INTO project_resources VALUES(?,?)').run('file', '/ignored')
  const manifest = buildWorktreeOwnersManifest(500)
  expect(manifest).toMatchObject({ version: 1, generatedAt: 500, home: host.home, dataDir: host.data, stableCheckout: host.repo })
  expect(manifest.repositories).toEqual(['/another', join(host.home, 'project'), host.repo].sort())
  expect(manifest.owned.find(x => x.path === join(host.home, 'x'))).toEqual({ path: join(host.home, 'x'), state: 'finished', finishedAt: 300, taskIds: ['finished', 'canceled'] })
  expect(manifest.owned.find(x => x.path === '/absolute/review')).toMatchObject({ state: 'finished', finishedAt: 100 })
  for (const path of ['active', 'backlog', 'visit']) expect(manifest.owned.find(x => x.path === join(host.home, path))?.state).toBe('active')
  expect(manifest.owned).toHaveLength(5)
  expect(manifest).not.toHaveProperty('extraExcludedRoots')
})
it('adds the profile\'s excluded roots to the manifest, keeping only absolute or home paths', () => {
  host.repo = join(host.home, 'source checkout')
  const manifest = buildManifest(dependencies, 500, { excludedRoots: ['~/other_workspaces', '/shared/work', 'relative', 7, '~/other_workspaces'] })
  expect(manifest.extraExcludedRoots).toEqual(['/shared/work', join(host.home, 'other_workspaces')].sort())
})
it('fails closed on malformed legacy ownership output instead of treating it as unowned', async () => {
  task('legacy', 'in_progress', {})
  host.db!.prepare('UPDATE task_stage_records SET output=?').run('not-json')
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toBeNull()
  expect(host.execFile).not.toHaveBeenCalled()
})
it('aggregates co-ownership conservatively and rejects invalid timestamps as active', () => {
  task('done', 'done', { worktreePath: '~/coowned' })
  task('active', 'in_progress', { worktreePath: '~/coowned' })
  task('invalid', 'done', { worktreePath: '~/invalid' }, null, Number.NaN)
  expect(buildWorktreeOwnersManifest().owned.every(x => x.state === 'active')).toBe(true)
})
it('writes a private atomic manifest and launches an asynchronous bounded child with argument arrays', async () => {
  host.output = `diagnostic\n${host.output}`
  const pending = runWorktreeCachePrune({ source: 'host' })
  expect(host.execFile).toHaveBeenCalledOnce()
  const [command, args, options] = host.execFile.mock.calls[0]
  const ownersFile = join(host.data, 'artifact-retention/worktree-owners.json')
  expect(command).toBe(process.execPath)
  expect(args).toEqual([host.script, '--json', '--data', host.data, '--owners-file', ownersFile])
  expect(options).toMatchObject({ env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: WORKTREE_CHILD_TIMEOUT_MS, maxBuffer: 64 * 1024 ** 2 })
  expect(options).not.toHaveProperty('shell')
  expect(statSync(ownersFile).mode & 0o777).toBe(0o600)
  expect(statSync(join(host.data, 'artifact-retention')).mode & 0o777).toBe(0o700)
  expect(JSON.parse(readFileSync(ownersFile, 'utf8'))).toMatchObject({ version: 1, home: host.home })
  await expect(pending).resolves.toMatchObject({ freedBytes: 8192, deleted: 1, skipped: {}, availableBefore: 100, availableAfter: 8292, dryRun: false, planned: 0 })
  expect(statSync(marker()).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(marker(), 'utf8'))).toMatchObject({ source: 'host', freedBytes: 8192 })
})
it('retains total counts when report path arrays are capped', async () => {
  const value = report()
  host.output = JSON.stringify({ ...value, domains: { 'worktree-caches': { ...value.domains['worktree-caches'], deletedCount: 12000, plannedCount: 13000 } } })
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toMatchObject({ deleted: 12000, planned: 13000 })
})
it.each([
  ['removal domain', { status: 'pruned', deleted: [{ name: '/w/a', bytes: 1 }], planned: [], deletedCount: 2, plannedCount: 0 }, { deleted: 3, removedWorktrees: 2, plannedWorktrees: 0 }],
  ['legacy report without a removal domain', undefined, { deleted: 1, removedWorktrees: 0, plannedWorktrees: 0 }]
])('counts whole-worktree removals from a %s', async (_, removal, expected) => {
  const value = report()
  host.output = JSON.stringify({ ...value, domains: { ...value.domains, ...(removal ? { 'worktree-removal': removal } : {}) } })
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toMatchObject(expected)
})
it.each([-1, 0, 1.5])('rejects invalid report total count %s', async deletedCount => {
  const value = report()
  host.output = JSON.stringify({ ...value, domains: { 'worktree-caches': { ...value.domains['worktree-caches'], deletedCount } } })
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toBeNull()
})
it('passes dry run and creates no daily marker or report path', async () => {
  await expect(runWorktreeCachePrune({ source: 'host', dryRun: true })).resolves.toMatchObject({ dryRun: true, reportPath: null })
  expect(host.execFile.mock.calls[0][1]).toContain('--dry-run')
  expect(existsSync(marker())).toBe(false)
})
it('maps skipped reports but leaves disabled runs without a marker', async () => {
  host.output = JSON.stringify({ ...report(), disabled: true, domains: { 'worktree-caches': { status: 'skipped', reason: 'disabled', deleted: [], planned: [] } } })
  await expect(runWorktreeCachePrune({ source: 'daily' })).resolves.toMatchObject({ deleted: 0, skipped: { 'worktree-caches': 'disabled' }, reportPath: null })
  expect(existsSync(marker())).toBe(false)
})
it('single-flights equal-mode callers across triggers', async () => {
  let complete: (() => void) | undefined
  host.execFile.mockImplementation((_command, _args, _options, callback) => { complete = () => callback(null, host.output, '') })
  const a = runWorktreeCachePrune({ source: 'daily' }), b = runWorktreeCachePrune({ source: 'disk-check' })
  expect(host.execFile).toHaveBeenCalledOnce()
  complete!()
  expect(await a).toEqual(await b)
})
it.each([false, true])('serializes mixed modes without changing the requested dryRun=%s', async dryRun => {
  const callbacks: Array<() => void> = []
  host.execFile.mockImplementation((_command, _args, _options, callback) => { callbacks.push(() => callback(null, host.output, '')) })
  const a = runWorktreeCachePrune({ source: 'daily', dryRun }), b = runWorktreeCachePrune({ source: 'host', dryRun: !dryRun })
  expect(host.execFile).toHaveBeenCalledOnce()
  callbacks[0]()
  await a
  await vi.waitFor(() => expect(callbacks).toHaveLength(2))
  callbacks[1]()
  await expect(b).resolves.toMatchObject({ dryRun: !dryRun })
  expect(host.execFile.mock.calls[1][1].includes('--dry-run')).toBe(!dryRun)
})
it.each(['not-json', JSON.stringify({ ...report(), freedBytes: -1 }), JSON.stringify({ freedBytes: 0, domains: {} }),
  JSON.stringify({ ...report(), availableBefore: -1 }), JSON.stringify({ ...report(), domains: { 'worktree-caches': null } }),
  JSON.stringify({ ...report(), domains: { ...report().domains, 'worktree-removal': { status: 'pruned', deleted: null, planned: [] } } })])('fails closed on malformed output %s', async output => {
  host.output = output
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toBeNull()
  expect(existsSync(marker())).toBe(false)
})
it('returns nothing on repeated timeouts and recovers for the next run', async () => {
  host.error = new Error('unique fixture cache child timeout')
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toBeNull()
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toBeNull()
  host.error = null
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toMatchObject({ deleted: 1 })
})
it.each(['repository', 'script', 'manifest'])('does not launch a child when %s is unavailable', async missing => {
  if (missing === 'repository') host.repo = null
  else if (missing === 'script') rmSync(host.script)
  else {
    mkdirSync(host.data, { recursive: true })
    symlinkSync(host.repo!, join(host.data, 'artifact-retention'))
  }
  await expect(runWorktreeCachePrune({ source: 'host' })).resolves.toBeNull()
  expect(host.execFile).not.toHaveBeenCalled()
})
it.each(['missing', 'old', 'recent', 'future', 'invalid'])('daily schedule honors persisted %s marker and startup delay', async state => {
  vi.useFakeTimers()
  const now = 2_000_000_000_000
  vi.setSystemTime(now)
  if (state !== 'missing') {
    mkdirSync(join(host.data, 'artifact-retention'), { recursive: true })
    writeFileSync(marker(), state === 'invalid' ? 'invalid' : JSON.stringify({ at: state === 'old' ? now - 25 * 3_600_000 : state === 'recent' ? now - 2 * 3_600_000 : now + 3_600_000 }))
  }
  const stop = startWorktreeCacheSchedule()
  await vi.advanceTimersByTimeAsync(RETENTION_STARTUP_DELAY_MS - 1)
  expect(host.execFile).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(host.execFile).toHaveBeenCalledTimes(state === 'recent' ? 0 : 1)
  await vi.advanceTimersByTimeAsync(RETENTION_CHECK_MS)
  expect(host.execFile).toHaveBeenCalledTimes(state === 'recent' ? 0 : 1)
  stop()
  await vi.advanceTimersByTimeAsync(48 * RETENTION_CHECK_MS)
  expect(host.execFile).toHaveBeenCalledTimes(state === 'recent' ? 0 : 1)
})
it('stopping before startup cancels the first run', async () => {
  vi.useFakeTimers()
  const stop = startWorktreeCacheSchedule(); stop()
  await vi.advanceTimersByTimeAsync(RETENTION_STARTUP_DELAY_MS + RETENTION_CHECK_MS)
  expect(host.execFile).not.toHaveBeenCalled()
})
it('runs extra daily jobs after the built-in prune and honors each job marker', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(2_000_000_000_000)
  const order: string[] = []
  host.execFile.mockImplementation((_command, _args, _options, callback) => { order.push('worktree-caches'); queueMicrotask(() => callback(null, host.output, '')) })
  mkdirSync(join(host.data, 'artifact-retention'), { recursive: true })
  const recent = join(host.data, 'artifact-retention/recent.json'); writeFileSync(recent, JSON.stringify({ at: Date.now() - 3_600_000 }))
  const due = vi.fn(async () => { order.push('due') }), skipped = vi.fn(async () => { order.push('skipped') })
  const stop = startWorktreeCacheSchedule([{ marker: () => join(host.data, 'artifact-retention/missing.json'), run: due }, { marker: () => recent, run: skipped }])
  await vi.advanceTimersByTimeAsync(RETENTION_STARTUP_DELAY_MS)
  await vi.waitFor(() => expect(due).toHaveBeenCalledOnce())
  expect(order).toEqual(['worktree-caches', 'due'])
  expect(skipped).not.toHaveBeenCalled()
  stop()
})
