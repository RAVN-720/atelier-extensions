// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { reportStream } from '../src/child.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeRetentionReport } from '../bin/retention-primitives.mjs'
import { acquireCleanupLock } from '../bin/worktree-lock.mjs'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync, realpathSync, utimesSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'

const host = vi.hoisted(() => ({ repo: null as string | null, home: '', data: '', script: '', db: null as (DatabaseSync & { name: string }) | null,
  output: '', error: null as Error | null, real: false, execFile: vi.fn() }))
vi.mock('../src/child.mjs', async original => {
  const real = await original<typeof import('../src/child.mjs')>()
  return { ...real, runChild: (...args: Parameters<typeof real.runChild>) => {
    if (host.real) return real.runChild(...args)
    let child
    const output = new Promise<string>((resolve, reject) => {
      child = host.execFile(...args, (error: Error | null, stdout: string) => error ? reject(error) : resolve(stdout))
    })
    return { output, child: child ?? { stdin: new PassThrough(), stdout: new PassThrough() } }
  } }
})
vi.mock('@atelier-main/paths', () => ({ dataDir: () => host.data }))
import { retentionDir, writePrivateJson } from '@atelier-main/retention-storage'
import { startDailyRetentionSchedule, RETENTION_STARTUP_DELAY_MS, RETENTION_CHECK_MS,
  type DailyRetentionJob } from '@atelier-main/retention-schedule'
import { buildWorktreeOwnersManifest as buildSnapshot } from '../bin/worktree-owners.mjs'
import { pruneWorktreeCaches } from '../bin/worktree-caches.mjs'
import { createWorktreeCacheService,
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
const buildManifest = (_host: unknown, now?: number, profile: { excludedRoots?: unknown } = {}) => buildSnapshot({ database: host.db!.name, home: host.home, source: host.repo, ...profile }, host.data, now)
const buildWorktreeOwnersManifest = (now?: number) => buildManifest(dependencies, now)
const runWorktreeCachePrune: typeof service.run = options => service.run(options)
const startWorktreeCacheSchedule = (jobs: DailyRetentionJob[] = []) =>
  startDailyRetentionSchedule([{ marker: service.marker, run: () => service.run({ source: 'daily' }) }, ...jobs])

let directory: string
let warn: ReturnType<typeof vi.spyOn>
let info: ReturnType<typeof vi.spyOn>
const marker = () => join(host.data, 'artifact-retention/worktree-caches-last-run.json')
const incompleteFailures = { 'worktree-caches': 'scan-incomplete' }
const completeScan = { exclusions: { 'main-checkout': 1 }, blockers: {}, queued: 0 }
const report = () => ({ freedBytes: 8192, availableBefore: 100, availableAfter: 8292,
  domains: { 'worktree-caches': { status: 'pruned', deleted: [{ name: 'old-cache' }], planned: [] } } })
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'worktree-cache-daemon-'))
  host.home = join(directory, 'home'); host.repo = join(host.home, 'source checkout'); host.data = join(host.home, 'Application Support/atelier')
  mkdirSync(host.repo, { recursive: true })
  host.script = join(directory, 'worktree-caches.mjs')
  writeFileSync(host.script, '// fixture only\n')
  service = createWorktreeCacheService(dependencies, host.script, undefined, 'darwin')
  host.db = Object.assign(new DatabaseSync(join(directory, 'ownership.sqlite')), { name: join(directory, 'ownership.sqlite') })
  host.db.exec('PRAGMA journal_mode=WAL')
  host.db.exec(`CREATE TABLE projects(directory TEXT); CREATE TABLE project_resources(kind TEXT,path TEXT);
    CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,completed_at INTEGER,updated_at INTEGER);
    CREATE TABLE task_stage_records(task_id TEXT,output TEXT); CREATE TABLE task_node_visits(task_id TEXT,status TEXT);`)
  host.output = JSON.stringify(report()) + '\n'; host.error = null
  host.real = false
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
  expect(() => buildWorktreeOwnersManifest()).toThrow('Invalid legacy worktree ownership record')
})
it('aggregates co-ownership conservatively and rejects invalid timestamps as active', () => {
  task('done', 'done', { worktreePath: '~/coowned' })
  task('active', 'in_progress', { worktreePath: '~/coowned' })
  task('invalid', 'done', { worktreePath: '~/invalid' }, null, Number.NaN)
  expect(buildWorktreeOwnersManifest().owned.every(x => x.state === 'active')).toBe(true)
})
const tree = (path: string): string[] => readdirSync(path, { recursive: true, encoding: 'utf8' }).map(name => join(path, name)).sort()
// A Windows host agent has no checkout of its own, and the coordinator's
// repositories are paths on another machine. Run the real child in process.
function windowsCheckouts(count: number, platform = 'win32') {
  const project = join(host.home, 'atelier-work', 'harbor-notes'), names: string[] = []
  mkdirSync(join(project, '.git/worktrees'), { recursive: true })
  for (let i = 0; i < count; i++) {
    const name = `lantern-${i}`, path = join(host.home, 'atelier-worktrees', name), admin = join(project, '.git/worktrees', name)
    mkdirSync(join(admin, 'logs'), { recursive: true }); mkdirSync(join(path, 'node_modules/lib'), { recursive: true })
    for (const file of ['HEAD', 'index', 'logs/HEAD']) writeFileSync(join(admin, file), 'fixture')
    writeFileSync(join(admin, 'commondir'), '../..\n'); writeFileSync(join(admin, 'gitdir'), join(path, '.git') + '\n')
    writeFileSync(join(path, '.git'), `gitdir: ${admin}\n`); writeFileSync(join(path, 'node_modules/lib/a.js'), 'cache')
    names.push(path)
  }
  const head = 'HEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0detached\0'
  const git = vi.fn(async (args: string[]) => {
    if (args[0] !== 'worktree') throw new Error('Unexpected fixture git command')
    return [project, ...names].map(path => `worktree ${path}\0${head}\0`).join('')
  })
  const probes = { scan: vi.fn(async () => ({ commands: [], openPaths: [] })), sightings: vi.fn(async () => []), du: vi.fn(), git }
  host.execFile.mockImplementation((_command, args: string[], _options, callback) => {
    const value = (name: string) => args[args.indexOf(name) + 1]
    pruneWorktreeCaches({ data: value('--data'), ownersFile: value('--owners-file'), source: value('--source'),
      dryRun: args.includes('--dry-run'), completionRefreshV2: args.includes('--completion-refresh-v2') },
    { ...probes, platform, log: () => {} }).then(report => callback(null, JSON.stringify(report) + '\n'), callback)
  })
  const worktreeOwners = vi.fn(async () => ({ version: 1 as const, generatedAt: Date.now(),
    repositories: [project, '/Users/fictional-owner/atelier'], owned: [] }))
  return { names, probes, worktreeOwners }
}
it.each([
  ['daily', 0], ['host', 0], ['completed', 0], ['daily', 2], ['host', 2], ['completed', 2]
] as const)('discovers without changing anything on Windows: %s with %i candidates', async (source, count) => {
  host.repo = null
  const { names, probes, worktreeOwners } = windowsCheckouts(count)
  const windows = createWorktreeCacheService({ ...dependencies, worktreeOwners }, host.script, undefined, 'win32')
  mkdirSync(host.data, { recursive: true })
  const before = tree(host.home)
  const result = await windows.run({ source })
  expect(worktreeOwners).toHaveBeenCalled()
  expect(host.execFile).toHaveBeenCalledOnce()
  expect(result).toMatchObject({ freedBytes: 0, deleted: 0, planned: 0, removedWorktrees: 0, plannedWorktrees: 0,
    skipped: { 'worktree-caches': count ? 'unsupported-platform' : 'absent' } })
  expect(result).not.toHaveProperty('failures')
  if (count) expect(result!.blockedWorktrees).toBe(count)
  else if (source !== 'completed') expect(result).not.toHaveProperty('blockedWorktrees')
  // Only the cleanup lock and the run report are new; every checkout file stays.
  expect(tree(host.home).filter(path => !path.startsWith(host.data))).toEqual(before.filter(path => !path.startsWith(host.data)))
  for (const path of names) expect(existsSync(join(path, 'node_modules/lib/a.js'))).toBe(true)
  expect(probes.scan).not.toHaveBeenCalled()
  expect(probes.sightings).not.toHaveBeenCalled()
  expect(probes.du).not.toHaveBeenCalled()
})
it('runs the unchanged process-scan path on macOS when the host has no stable checkout', async () => {
  host.repo = null
  const { names, probes, worktreeOwners } = windowsCheckouts(2, 'darwin')
  const mac = createWorktreeCacheService({ ...dependencies, worktreeOwners }, host.script, undefined, 'darwin')
  const result = await mac.run({ source: 'host' })
  expect(result).toMatchObject({ freedBytes: 0, deleted: 0, skipped: {} })
  expect(result).not.toHaveProperty('blockedWorktrees')
  expect(probes.scan).toHaveBeenCalled()
  for (const path of names) expect(existsSync(join(path, 'node_modules/lib/a.js'))).toBe(true)
})
it.each(['legacy', 'coordinator', 'coordinator retry'])('writes private %s ownership and launches an asynchronous bounded child with argument arrays', async mode => {
  const snapshot = { ...buildWorktreeOwnersManifest(), runsStatus: 'ok' as const, runs: {
    complete: true, from: null, marginMs: 120000,
    tasks: { sample: { state: 'active' as const, finishedAt: null, repositories: [host.repo!] } },
    windows: [{ taskId: 'sample', startedAt: 1, endedAt: null }]
  } }
  const db = vi.fn(() => { throw new Error('Worker database forbidden') })
  const worktreeOwners = vi.fn(async () => {
    snapshot.generatedAt = Date.now()
    return snapshot
  })
  if (mode === 'coordinator retry') worktreeOwners.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ECONNRESET' }))
  if (mode !== 'legacy') service = createWorktreeCacheService({ ...dependencies, db, worktreeOwners }, host.script)
  host.output = `diagnostic\n${host.output}`
  let finish: () => void
  host.execFile.mockImplementation((_command, _args, _options, callback) => { finish = () => callback(host.error, host.output, '') })
  const pending = runWorktreeCachePrune({ source: 'host' })
  await vi.waitFor(() => expect(host.execFile).toHaveBeenCalledOnce())
  const [command, args, options] = host.execFile.mock.calls[0]
  const argument = mode !== 'legacy' ? '--owners-file' : '--owners-request'
  const ownersFile = args[args.indexOf(argument) + 1]
  expect(command).toBe(process.execPath)
  expect(args).toEqual([host.script, '--json', '--data', host.data, argument, ownersFile,
    '--parent-pid', String(process.pid), '--deadline', expect.stringMatching(/^\d+$/), '--source', 'host'])
  expect(options).toMatchObject({ env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: WORKTREE_CHILD_TIMEOUT_MS, maxBuffer: 64 * 1024 ** 2 })
  expect(options).not.toHaveProperty('shell')
  expect(statSync(ownersFile).mode & 0o777).toBe(0o600)
  expect(statSync(join(host.data, 'artifact-retention')).mode & 0o777).toBe(0o700)
  expect(JSON.parse(readFileSync(ownersFile, 'utf8'))).toMatchObject(mode !== 'legacy' ? snapshot : { database: host.db!.name, home: host.home, source: host.repo })
  expect(db).not.toHaveBeenCalled()
  finish!()
  await expect(pending).resolves.toMatchObject({ freedBytes: 8192, deleted: 1, skipped: {}, availableBefore: 100, availableAfter: 8292, dryRun: false, planned: 0 })
  expect(existsSync(ownersFile)).toBe(false)
  expect(statSync(marker()).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(marker(), 'utf8'))).toMatchObject({ source: 'host', freedBytes: 8192 })
})
it.each([[123456789, ['--target-free-bytes', '123456789']], [0, []], [1.5, []]])('passes the host cleanup start line %s to the child', async (target, extra) => {
  const result = service.run({ source: 'disk-check', targetFreeBytes: target })
  await vi.waitFor(() => expect(host.execFile).toHaveBeenCalledOnce())
  const args = host.execFile.mock.calls[0][1] as string[]
  const at = args.indexOf('--source')
  expect(args.slice(at + 2, at + 2 + extra.length)).toEqual(extra)
  expect(args.includes('--target-free-bytes')).toBe(extra.length > 0)
  await result
})
it.each(['unavailable', 'request-failure', '429', 'child-failure'])('leaves no marker and cleans private files after coordinator %s', async failure => {
  const db = vi.fn(() => { throw new Error('Worker database forbidden') })
  const write = vi.fn(writePrivateJson)
  service = createWorktreeCacheService({ ...dependencies, db, writePrivateJson: write, worktreeOwners: async () => {
    if (failure === '429') throw new Error('429')
    if (failure === 'request-failure') throw new Error('Coordinator unavailable')
    return failure === 'unavailable' ? null : buildWorktreeOwnersManifest()
  } }, host.script)
  host.error = new Error('Child interrupted')
  const result = await service.run({ source: 'host' })
  if (failure === 'unavailable') expect(result).toMatchObject({ freedBytes: 0, deleted: 0,
    skipped: { 'worktree-caches': 'refs-unavailable' }, reportPath: null })
  else expect(result).toBeNull()
  if (failure === 'child-failure') {
    expect(host.execFile).toHaveBeenCalledOnce()
    expect(existsSync(write.mock.calls[0][0])).toBe(false)
  } else {
    expect(host.execFile).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  }
  expect(db).not.toHaveBeenCalled()
  expect(existsSync(marker())).toBe(false)
})
it('retains total counts when report path arrays are capped', async () => {
  const value = report()
  const deleted = Array.from({ length: 10_000 }, (_, i) => ({ name: 'cache-' + i }))
  const capped = { ...value, domains: { 'worktree-caches': { ...value.domains['worktree-caches'], deleted, deletedCount: 12000, plannedCount: 13000 } } }
  const pressure = sample()
  writeRetentionReport(host.data, capped, { latestName: 'worktree-caches-latest.json', domainTag: 'worktree-caches', extra: { pressure } })
  const history = JSON.parse(readFileSync(join(retentionDir(), 'history.jsonl'), 'utf8'))
  expect(history).toMatchObject({ deletedCount: 12000, pressure })
  expect(history.deleted['worktree-caches']).toEqual(deleted.slice(0, 200).map(row => row.name))
  const latest = JSON.parse(readFileSync(join(retentionDir(), 'worktree-caches-latest.json'), 'utf8'))
  expect(latest.domains['worktree-caches'].deleted).toHaveLength(10_000)
  host.output = JSON.stringify(latest)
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
it.each([false, true])('accepts a metadata exclusion report with registration change=%s', async changed => {
  const scan = { queued: 0, exclusions: { 'missing-repository': 1, 'stale-registration': 1 },
    blockers: changed ? { 'boundary-changed': 1 } : {} }
  host.output = JSON.stringify({ ...report(), scan, incomplete: changed })
  const result = await service.run({ source: 'disk-check' })
  expect(result).toMatchObject({ deleted: 1, freedBytes: 8192, skipped: {} })
  expect(result?.failures).toEqual(changed ? incompleteFailures : undefined)
  expect(existsSync(marker())).toBe(!changed)
})
it.each(['bounded', 'oversize', 'malformed'])('keeps %s discovery details private and returns the aggregate preview', async mode => {
  const path = join(host.home, 'Project', 'missing')
  const errors = Array.from({ length: mode === 'oversize' ? 5 : 4 }, (_, i) => ({ name: path + i, error: path }))
  const part = { status: 'pruned', planned: [], deleted: [], failed: [], plannedCount: 0, deletedCount: 0, failedCount: 0 }
  host.execFile.mockImplementation((_cmd, _args, _opts, done) => {
    const fields = mode === 'malformed'
      ? { at: path, cacheOnly: path, matchedCasePairs: path }
      : { at: new Date().toISOString(), cacheOnly: true, matchedCasePairs: 1 }
    const { at, ...flags } = fields
    const result = { ...report(), dryRun: true, incomplete: true, at, freedBytes: 0,
      scan: { ...completeScan, blockers: { discovery: errors.length } }, domains: {
        'worktree-caches': { ...part, ...flags, discoveryErrors: errors, plannedCount: 1, planned: [path], deferred: 0,
          pressure: { ...sample(), mode: 'off', reason: 'caller-excluded', considered: 0, planned: 0, deleted: 0, deferred: 0, allocatedBytes: 0 } },
        'worktree-removal': part
      } }
    done(null, JSON.stringify(result), '')
  })
  const result = await service.run({ source: 'host', dryRun: true })
  expect(result).toMatchObject({ dryRun: true, deleted: 0, planned: 1, plannedWorktrees: 0, reportPath: null, failures: incompleteFailures })
  expect(JSON.stringify([result, info.mock.calls, warn.mock.calls])).not.toContain(host.home)
  expect(existsSync(marker())).toBe(false)
})
it('maps skipped reports but leaves disabled runs without a marker', async () => {
  host.output = JSON.stringify({ ...report(), disabled: true, domains: { 'worktree-caches': { status: 'skipped', reason: 'disabled', deleted: [], planned: [] } } })
  await expect(runWorktreeCachePrune({ source: 'daily' })).resolves.toMatchObject({ deleted: 0, skipped: { 'worktree-caches': 'disabled' }, reportPath: null })
  expect(existsSync(marker())).toBe(false)
})
it('shares duplicate daily requests from legacy callers', async () => {
  let complete: (() => void) | undefined
  host.execFile.mockImplementation((_command, _args, _options, callback) => { complete = () => callback(null, host.output, '') })
  const a = runWorktreeCachePrune({ source: 'daily' }), b = runWorktreeCachePrune({ source: 'daily' })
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
it.each(['not-json', JSON.stringify({ ...report(), freedBytes: -1 }),
  JSON.stringify({ ...report(), dryRun: true }),
  ...[{ planned: ['tree'], deleted: [] }, { planned: [], deleted: ['tree'] }, { planned: [], deleted: [], plannedCount: 1 }]
    .map(removal => JSON.stringify({ ...report(), domains: {
      'worktree-caches': { ...report().domains['worktree-caches'], cacheOnly: true },
      'worktree-removal': { status: 'pruned', ...removal }
    } })), JSON.stringify({ freedBytes: 0, domains: {} }),
  ...[null, [], { blockers: {}, queued: 0 }, { ...completeScan, extra: 1 }, { ...completeScan, queued: -1 },
    { ...completeScan, queued: Number.MAX_SAFE_INTEGER + 1 }, { ...completeScan, exclusions: [] },
    { ...completeScan, exclusions: { 'main-checkout': 0.5 } }, { ...completeScan, exclusions: { ownership: 1 } },
    { ...completeScan, blockers: [] }, { ...completeScan, blockers: { 'main-checkout': 1 } },
    { ...completeScan, blockers: { admin: '1' } }].map(scan => JSON.stringify({ ...report(), scan })),
  JSON.stringify({ ...report(), availableBefore: null, incomplete: true }),
  ...[{}, { volume: 0 }, { admin: 1 }].map(blockers => JSON.stringify({
    ...report(), incomplete: true, availableAfter: null, scan: { ...completeScan, blockers }
  })),
  ...[{ incomplete: false, availableAfter: null }, { availableBefore: '0' }, { availableAfter: undefined },
    { availableAfter: -1 }, { availableBefore: 0.25 }].map(fields => JSON.stringify({
    ...report(), incomplete: true, scan: { ...completeScan, blockers: { volume: 1 } }, ...fields
  })),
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

it.each(['legacy', 'coordinator'])('never reads host SQL and keeps simultaneous %s ownership requests distinct', async mode => {
  const snapshot = buildWorktreeOwnersManifest()
  const deps = mode === 'coordinator' ? { ...dependencies, worktreeOwners: async () => snapshot } : dependencies
  service = createWorktreeCacheService(deps, host.script)
  const prepare = vi.spyOn(host.db!, 'prepare').mockImplementation(() => { throw new Error('Host SQL forbidden') })
  const callbacks: Array<() => void> = []
  host.execFile.mockImplementation((_command, _args, _options, callback) => { callbacks.push(() => callback(null, host.output, '')) })
  const other = createWorktreeCacheService(deps, host.script)
  const first = service.run({ source: 'host' }), second = other.run({ source: 'daily' })
  await vi.waitFor(() => expect(host.execFile).toHaveBeenCalledTimes(2))
  const argument = mode === 'coordinator' ? '--owners-file' : '--owners-request'
  const files = host.execFile.mock.calls.map(call => call[1][call[1].indexOf(argument) + 1])
  expect(new Set(files).size).toBe(2)
  expect(files.every(existsSync)).toBe(true)
  expect(prepare).not.toHaveBeenCalled()
  callbacks.forEach(done => done())
  await Promise.all([first, second])
  expect(files.some(existsSync)).toBe(false)
})
it.each(['cleanup-busy', 'owners-invalid', 'owners-stale', 'inspection-failed', 'process-scan-failed'])('does not mark an incomplete %s run as completed', async reason => {
  host.output = JSON.stringify({ ...report(), domains: { 'worktree-caches': { status: 'skipped', reason, deleted: [], planned: [] } } })
  const result = await service.run({ source: 'daily' })
  expect(result).toMatchObject({ skipped: { 'worktree-caches': reason }, reportPath: null })
  expect(result).not.toHaveProperty('failures')
  expect(existsSync(marker())).toBe(false)
})
it('reports a revoked completion stream as a stopped run without losing prior credit', async () => {
  host.output = JSON.stringify({ ...report(), stopped: 'refresh', incomplete: true, scan: { ...completeScan, blockers: { refresh: 1 } } })
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners: async () => refs() }, host.script)
  await expect(service.run({ source: 'completed' })).resolves.toMatchObject({
    freedBytes: 8192, deleted: 1, failures: { 'worktree-caches': 'stopped' }, reportPath: null
  })
  expect(existsSync(marker())).toBe(false)
})
it.each(['legacy', 'coordinator'])('cleans failed %s requests and a recreated service reads fresh request settings', async mode => {
  const snapshot = buildWorktreeOwnersManifest()
  const deps = mode === 'coordinator' ? { ...dependencies, worktreeOwners: async () => snapshot } : dependencies
  service = createWorktreeCacheService(deps, host.script)
  host.error = new Error('Interrupted child')
  await service.run({ source: 'daily' })
  const first = host.execFile.mock.calls[0][1][5]
  expect(existsSync(first)).toBe(false)
  expect(existsSync(marker())).toBe(false)
  host.error = null
  const restarted = createWorktreeCacheService(deps, host.script, () => ({ excludedRoots: ['~/protected'] }))
  let finish: () => void
  host.execFile.mockImplementation((_command, _args, _options, callback) => { finish = () => callback(null, host.output, '') })
  const pending = restarted.run({ source: 'daily' })
  await vi.waitFor(() => expect(host.execFile).toHaveBeenCalledTimes(2))
  const next = host.execFile.mock.calls[1][1][5]
  expect(next).not.toBe(first)
  const request = JSON.parse(readFileSync(next, 'utf8'))
  expect(mode === 'coordinator' ? request.extraExcludedRoots : request.excludedRoots).toEqual(mode === 'coordinator' ? [join(host.home, 'protected')] : ['~/protected'])
  finish!()
  await expect(pending).resolves.toMatchObject({ deleted: 1 })
})
it('stops the current child group, releases the lock and cancels queued launches', async () => {
  host.real = true
  const module = new URL('../bin/worktree-lock.mjs', import.meta.url).href
  const ready = join(directory, 'ready')
  writeFileSync(host.script, `import { writeFileSync } from 'node:fs'
    import { acquireCleanupLock } from ${JSON.stringify(module)}
    const release = acquireCleanupLock(${JSON.stringify(host.data)})
    if (!release) throw new Error('Busy')
    process.on('SIGTERM', () => {
      release()
      console.log(${JSON.stringify(JSON.stringify({ ...report(), stopped: 'signal', incomplete: true }))})
      process.exit(0)
    })
    writeFileSync(${JSON.stringify(ready)}, String(process.pid))
    setInterval(() => {}, 1000)`)
  const pending = service.run({ source: 'daily' })
  const queued = service.run({ source: 'host', dryRun: true })
  try {
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 5000 })
    const pid = Number(readFileSync(ready, 'utf8'))
    expect(acquireCleanupLock(host.data)).toBeNull()
    await Promise.all([service.stopChildren(), service.stopChildren()])
    expect(() => process.kill(pid, 0)).toThrow()
    expect(() => process.kill(-pid, 0)).toThrow()
    await expect(pending).resolves.toMatchObject({ freedBytes: 8192, deleted: 1,
      failures: { 'worktree-caches': 'stopped' }, reportPath: null })
    await expect(queued).resolves.toBeNull()
    expect(existsSync(marker())).toBe(false)
    const release = acquireCleanupLock(host.data)
    expect(release).toBeTypeOf('function')
    release()
  } finally { await service.stopChildren() }
}, 15000)

it('does not launch a child when stopped during the ownership request', async () => {
  let resolve!: (snapshot: ReturnType<typeof refs>) => void
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners: () => new Promise(done => { resolve = done }) }, host.script)
  const pending = service.run({ source: 'disk-check' })
  await service.stopChildren()
  resolve(refs())
  await expect(pending).resolves.toBeNull()
  expect(host.execFile).not.toHaveBeenCalled()
})

it('keeps the host responsive while a real child reads a large history and returns every owner', async () => {
  host.real = true
  {
    host.db!.exec('BEGIN')
    const insert = host.db!.prepare('INSERT INTO task_stage_records VALUES(?,?)')
    host.db!.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run('history', 'done', 100, 200)
    for (let i = 0; i < 12000; i++) insert.run('history', JSON.stringify({ worktreePath: join(host.home, `history-${i}`), detail: 'x'.repeat(4096) }))
    host.db!.exec('COMMIT')
  }
  const snapshotModule = new URL('../bin/worktree-owners.mjs', import.meta.url).href
  const evidence = join(directory, 'observed.json')
  writeFileSync(host.script, `import { readFileSync, writeFileSync } from 'node:fs';
    import { buildWorktreeOwnersManifest } from ${JSON.stringify(snapshotModule)};
    const args = process.argv.slice(2);
    const request = JSON.parse(readFileSync(args[args.indexOf('--owners-request') + 1], 'utf8'));
    const manifest = buildWorktreeOwnersManifest(request, args[args.indexOf('--data') + 1]);
    writeFileSync(${JSON.stringify(evidence)}, JSON.stringify(manifest));
    console.log(${JSON.stringify(JSON.stringify(report()))});`)
  const prepare = vi.spyOn(host.db!, 'prepare').mockImplementation(() => { throw new Error('Host SQL forbidden') })
  let ticks = 0
  const heartbeat = setInterval(() => ticks++, 1)
  try {
    await expect(service.run({ source: 'host' })).resolves.toMatchObject({ deleted: 1 })
    expect(ticks).toBeGreaterThan(0)
    expect(prepare).not.toHaveBeenCalled()
    const manifest = JSON.parse(readFileSync(evidence, 'utf8'))
    expect(manifest.owned).toHaveLength(12000)
    expect(manifest.owned.some((owner: { path: string }) => owner.path === join(host.home, 'history-11999'))).toBe(true)
  } finally { clearInterval(heartbeat) }
}, 30000)
it.each([false, true])('runs the shipped CLI request path with invalid legacy output=%s', async invalid => {
  host.real = true
  task('live', 'in_progress', { worktreePath: join(host.home, 'worktree') })
  if (invalid) host.db!.prepare('UPDATE task_stage_records SET output=?').run('invalid')
  const realService = createWorktreeCacheService(dependencies, new URL('../bin/worktree-caches.mjs', import.meta.url).pathname)
  const prepare = vi.spyOn(host.db!, 'prepare').mockImplementation(() => { throw new Error('Host SQL forbidden') })
  const isolation = createRequire(import.meta.url)(join(process.env.ATELIER_CORE_ROOT!, 'scripts/test-isolation-preload.cjs'))
  const release = isolation.registerCommand('/usr/sbin/lsof', ['-nP', '-Fpn'])
  let result
  try { result = await realService.run({ source: 'host', dryRun: true }) } finally { release() }
  expect(result).toMatchObject({ deleted: 0, planned: 0, dryRun: true })
  expect(result?.skipped).toEqual(invalid ? { 'worktree-caches': 'owners-invalid' } : {})
  expect(prepare).not.toHaveBeenCalled()
  expect(existsSync(marker())).toBe(false)
}, 30000)

const refs = (generatedAt = Date.now()) => ({ version: 1 as const, generatedAt, repositories: [host.repo!], owned: [] })
const control = 'ATELIER_REFRESH_OWNERS_V1\n'
const sample = () => ({ mode: 'apply', reason: 'complete', considered: 1, planned: 1, deleted: 1, failed: 0, deferred: 11,
  allocatedBytes: 4096, availableBefore: 500, availableAfter: 120, deltaBytes: -380 })
function output(changes: object) {
  const base = report()
  return JSON.stringify({ ...base, domains: { 'worktree-caches': { ...base.domains['worktree-caches'], ...changes } } })
}

it.each([
  ['daily', false, true], ['daily', true, false], ['disk-check', false, true],
  ['completed', false, true], ['completed', true, true],
  ['disk-check', true, false], ['host', false, false], ['host', true, true]
] as const)('admits only eligible %s dryRun=%s calls and does not poll on empty work', async (source, dryRun, eligible) => {
  const worktreeOwners = vi.fn(async () => refs())
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners }, host.script)
  await service.run({ source, dryRun })
  expect(host.execFile.mock.calls[0][1].includes('--pressure-check')).toBe(eligible)
  expect(host.execFile.mock.calls[0][1].includes('--completion-refresh-v2')).toBe(source === 'completed')
  expect(worktreeOwners).toHaveBeenCalledOnce()
  expect(existsSync(marker())).toBe(!dryRun && source !== 'completed')
})

it.each(['disabled', 'caller-excluded'])('preserves the last daily marker when automatic pressure is %s', async reason => {
  writePrivateJson(marker(), { at: 1 })
  const service = createWorktreeCacheService({ ...dependencies, worktreeOwners: async () => refs() }, host.script)
  host.output = output({ pressure: { ...sample(), reason, mode: 'off', considered: 0, planned: 0, deleted: 0, allocatedBytes: 0, deferred: 0 } })
  const result = await service.run({ source: 'daily' })
  expect(result).toMatchObject({ deleted: 1, freedBytes: 8192, failures: incompleteFailures, reportPath: null })
  expect(JSON.parse(readFileSync(marker(), 'utf8'))).toEqual({ at: 1 })
})

it.each([
  [{ source: 'host', dryRun: true }, { source: 'disk-check' }],
  [{ source: 'disk-check' }, { source: 'host', dryRun: true }],
  [{ source: 'daily' }, { source: 'disk-check' }],
  [{ source: 'completed' }, { source: 'daily' }],
  [{ source: 'disk-check' }, { source: 'completed' }],
  [{ source: 'completed', dryRun: true }, { source: 'completed' }],
  [{ source: 'disk-check' }, { source: 'daily' }],
  [{ source: 'host', dryRun: true }, { source: 'host' }],
  [{ source: 'host' }, { source: 'host', dryRun: true }]
] as const)('joins duplicate and serializes distinct relay calls %j then %j', async (first, next) => {
  const worktreeOwners = vi.fn(async () => refs())
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners }, host.script)
  const callbacks: Array<() => void> = []
  host.execFile.mockImplementation((_cmd, _args, _opts, done) => { callbacks.push(() => done(null, host.output, '')) })
  const one = service.run(first), duplicate = service.run(first), two = service.run(next)
  await vi.waitFor(() => expect(callbacks).toHaveLength(1))
  expect(worktreeOwners).toHaveBeenCalledOnce()
  callbacks[0]()
  expect(await one).toEqual(await duplicate)
  await vi.waitFor(() => expect(callbacks).toHaveLength(2))
  expect(worktreeOwners).toHaveBeenCalledTimes(2)
  callbacks[1]()
  await expect(two).resolves.toMatchObject({ dryRun: 'dryRun' in next && next.dryRun })
  expect(host.execFile.mock.calls.map(call => call[1].includes('--pressure-check'))).toEqual(
    [first, next].map(call => call.source !== 'host' || ('dryRun' in call && call.dryRun)))
  expect(host.execFile.mock.calls.map(([, args]) => args[args.indexOf('--source') + 1])).toEqual([first.source, next.source])
})

function mergedReport(preview: boolean, checkoutOnly: boolean, failed: boolean) {
  const caches = checkoutOnly ? 0 : 1
  const removed = preview || failed ? 0 : 1
  const pressure = { ...sample(), mode: preview ? 'preview' : 'apply', reason: checkoutOnly ? 'no-candidates' : 'completed',
    considered: caches, planned: caches, deleted: preview ? 0 : caches, allocatedBytes: preview ? 0 : caches * 4096, deferred: 0 }
  const merged = { considered: 1, planned: 1, deleted: removed, failed: Number(failed), deferred: 0,
    reasons: { [failed ? 'partial-failure' : preview ? 'planned' : 'deleted']: 1 } }
  return JSON.stringify({
    ...report(), freedBytes: pressure.allocatedBytes + removed * 8192, incomplete: failed,
    scan: { ...completeScan, queued: caches, blockers: failed ? { deletion: 1 } : {} },
    domains: {
      'worktree-caches': { status: 'pruned', pressure, planned: preview && caches ? ['packs'] : [],
        deleted: pressure.deleted ? [{ name: 'packs', bytes: 4096 }] : [] },
      'worktree-removal': { status: 'pruned', merged, planned: preview ? ['orchard'] : [],
        deleted: removed ? [{ name: 'orchard', bytes: 8192 }] : [], failed: failed ? [{ name: 'orchard' }] : [] }
    }
  })
}

it.each(['success', 'transient', 'persistent', 'stale retry', 'mixed preview', 'mixed apply', 'mixed failure', 'checkout only',
  'missing', '429', 'oversize', 'duplicate', 'roots', 'profile', 'stale', 'same', 'future',
  'malformed', 'EPIPE', 'timeout', 'child-exit'])('frames a split request and settles %s without reusing ownership', async scenario => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const at = Date.now()
  let rejectLate: (error: Error) => void
  const worktreeOwners = vi.fn().mockResolvedValueOnce(refs(at - 100)).mockImplementation(async () => {
    if (scenario === 'persistent' || (['transient', 'stale retry'].includes(scenario) && worktreeOwners.mock.calls.length === 2))
      throw new Error('Archive references unavailable')
    if (scenario === 'stale retry') return refs(at - 1)
    if (scenario === 'missing') return null
    if (scenario === '429') throw new Error('429 private response')
    if (scenario === 'timeout' || scenario === 'child-exit') return new Promise((_, reject) => { rejectLate = reject })
    if (scenario === 'roots') return { ...refs(), repositories: ['/changed'] }
    if (scenario === 'stale') return refs(at - 1)
    if (scenario === 'same') return refs(at - 100)
    if (scenario === 'future') return refs(at + 1)
    if (scenario === 'malformed') return { ...refs(), owned: [{ path: 'relative', state: 'active', finishedAt: null, taskIds: ['x'] }] }
    return { ...refs(), owned: [{ path: '~/work', state: 'finished', taskIds: [scenario === 'oversize' ? 'x'.repeat(16 * 1024 ** 2) : 'id'], finishedAt: 200 }] }
  })
  const profile = () => ({ excludedRoots: scenario === 'profile' && worktreeOwners.mock.calls.length > 1 ? ['~/new'] : [] })
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners }, host.script, profile)
  const preview = scenario === 'mixed preview', checkoutOnly = scenario === 'checkout only'
  const mixed = checkoutOnly || scenario.startsWith('mixed '), partial = scenario === 'mixed failure'
  if (mixed) host.output = mergedReport(preview, checkoutOnly, partial)
  const stdin = new PassThrough(), stdout = new PassThrough()
  let response = ''
  stdin.on('data', chunk => { response += chunk })
  host.execFile.mockImplementation((_cmd, _args, _opts, done) => {
    const finish = () => done(null, 'diagnostic\n' + (scenario === 'success' ? output({ pressure: sample() }) : host.output), '')
    stdin.once('finish', () => queueMicrotask(finish))
    queueMicrotask(() => {
      stdout.write('noise'.repeat(100) + control + 'prefix' + control)
      for (const char of control) stdout.write(Buffer.from(char))
      if (scenario === 'duplicate') stdout.write(control)
      if (scenario === 'EPIPE') stdin.emit('error', Object.assign(new Error('broken'), { code: 'EPIPE' }))
      if (scenario === 'child-exit') finish()
    })
    return { stdin, stdout }
  })
  const pending = service.run(preview ? { source: 'host', dryRun: true } : { source: 'disk-check' })
  await vi.advanceTimersByTimeAsync(0)
  if (scenario === 'timeout') await vi.advanceTimersByTimeAsync(90_001)
  const result = await pending
  if (scenario === 'timeout' || scenario === 'child-exit') {
    rejectLate!(new Error('Archive references unavailable'))
    await vi.advanceTimersByTimeAsync(0)
  }
  expect(worktreeOwners).toHaveBeenCalledTimes(['transient', 'persistent', 'stale retry'].includes(scenario) ? 3 : 2)
  const refreshed = mixed || scenario === 'success' || scenario === 'transient'
  if (refreshed) {
    expect(response.split('\n')).toHaveLength(2)
    expect(JSON.parse(response)).toMatchObject({ generatedAt: at, owned: [{ path: join(host.home, 'work'), taskIds: ['id'] }] })
  } else expect(response).toBe('')
  if (mixed) {
    const caches = checkoutOnly || preview ? 0 : 1
    const removed = partial || preview ? 0 : 1
    expect(result).toMatchObject({
      dryRun: preview, deleted: caches + removed, freedBytes: caches * 4096 + removed * 8192,
      planned: preview ? 2 : 0, plannedWorktrees: preview ? 1 : 0, removedWorktrees: removed,
      pressure: { considered: checkoutOnly ? 0 : 1, deleted: caches, allocatedBytes: caches * 4096 }
    })
    expect(result).not.toHaveProperty('merged')
    if (preview) expect(result?.reportPath).toBeNull()
  } else {
    expect(result).toMatchObject({ freedBytes: 8192, deleted: 1, removedWorktrees: 0, plannedWorktrees: 0 })
    if (scenario === 'success') expect(result?.pressure).toEqual(sample())
  }
  if (refreshed && !partial) expect(result).not.toHaveProperty('failures')
  else expect(result).toMatchObject({ failures: incompleteFailures, reportPath: null })
  expect(existsSync(marker())).toBe(refreshed && !preview && !partial)
  expect(existsSync(host.execFile.mock.calls[0][1][5])).toBe(false)
  expect(stdout.listenerCount('data')).toBe(0)
  expect(stdin.listenerCount('error')).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private response')
})

it.each(['one', 'two', 'transient', 'order', 'duplicate', 'interleaved', 'timeout', '429', 'same', 'roots', 'v1'])(
  'authorizes each completion request separately and releases the relay on %s', async scenario => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const at = Date.now()
    const worktreeOwners = vi.fn().mockResolvedValueOnce(refs(at - 100)).mockResolvedValueOnce(refs(at))
      .mockImplementation(async () => {
        if (scenario === 'transient' && worktreeOwners.mock.calls.length === 3) throw new Error('Archive references unavailable')
        if (scenario === 'timeout') return new Promise(() => {})
        if (scenario === '429') throw new Error('429')
        if (scenario === 'same') return refs(at)
        if (scenario === 'roots') return { ...refs(), repositories: ['/changed'] }
        return refs()
      })
    const stdin = new PassThrough(), stdout = new PassThrough()
    const replies: Array<{ seq: number; manifest: { generatedAt: number } }> = []
    stdin.on('data', chunk => replies.push(JSON.parse(chunk)))
    let finish!: () => void
    host.execFile.mockImplementation((_cmd, _args, _opts, done) => {
      finish = () => done(null, output({ worktrees: [
        { owner: 'finished', taskIds: ['blocked'], removal: 'unpushed-commits' },
        { owner: 'finished', taskIds: ['other'], removal: 'remote-unverified' }
      ] }))
      return { stdin, stdout }
    })
    const service = createWorktreeCacheService({ ...dependencies, worktreeOwners }, host.script)
    const pending = service.run({ source: 'completed' })
    await vi.advanceTimersByTimeAsync(0)
    const request = (seq: number) => {
      for (const char of `ATELIER_REFRESH_OWNERS_V2 ${seq}\n`) stdout.write(char)
    }
    if (scenario === 'v1') stdout.write(control)
    else request(scenario === 'order' ? 2 : 1)
    if (scenario === 'interleaved') request(2)
    await vi.advanceTimersByTimeAsync(10)
    if (replies.length && scenario !== 'one') request(scenario === 'duplicate' ? 1 : 2)
    await vi.advanceTimersByTimeAsync(scenario === 'timeout' ? 90_001 : 0)
    finish()
    const result = await pending
    const badFirst = ['order', 'v1'].includes(scenario)
    const count = badFirst || scenario === 'interleaved' ? 0 : ['two', 'transient'].includes(scenario) ? 2 : 1
    expect(replies).toHaveLength(count)
    replies.forEach((reply, i) => expect(reply).toMatchObject({ seq: i + 1, manifest: { generatedAt: at + i * 10 } }))
    expect(worktreeOwners).toHaveBeenCalledTimes(scenario === 'transient' ? 4 : badFirst ? 1 : ['one', 'duplicate', 'interleaved'].includes(scenario) ? 2 : 3)
    expect(result).toMatchObject({ blockedWorktrees: 1, blockedTaskIds: ['blocked'] })
    if (['one', 'two', 'transient'].includes(scenario)) expect(result).not.toHaveProperty('failures')
    else expect(result).toMatchObject({ failures: incompleteFailures, reportPath: null })
    expect(existsSync(marker())).toBe(false)
    expect(readdirSync(retentionDir()).some(name => name.startsWith('worktree-owners-'))).toBe(false)
    expect(stdout.listenerCount('data')).toBe(0)
    expect(stdin.listenerCount('error')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

it.each(['split', 'v1', 'short', 'duplicate', 'order', 'invalid-utf8', 'eof', 'orphan', 'single', 'late-duplicate', 'late-eof'])(
  'handles %s on the shipped completion child without reusing authority', async scenario => {
    const apply = ['single', 'late-duplicate', 'late-eof'].includes(scenario)
    // Git reports the canonical path. A second spelling via /var would
    // independently veto this checkout before the stream can be tested.
    host.home = realpathSync(host.home)
    host.repo = realpathSync(host.repo!)
    const tree = join(host.home, 'atelier-worktrees', 'fixture')
    const preload = join(directory, 'receipt.cjs')
    if (apply) {
      const repo = host.repo!, origin = join(directory, 'origin.git')
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
      git('init', '-q', '--bare', '-b', 'main', origin)
      git('init', '-q', '-b', 'main')
      writeFileSync(join(repo, 'source.py'), 'x = 1\n')
      git('add', '.')
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base')
      git('remote', 'add', 'origin', origin)
      git('push', '-q', 'origin', 'main')
      git('worktree', 'add', '-q', '-b', 'fixture', tree)
      task('finished', 'done', { worktreePath: tree })
      // Acknowledge the first data event so the two replies cannot coalesce.
      writeFileSync(preload, `process.stdin.once('data', () => setImmediate(() => process.stdout.write('received\\n')))`)
    }
    const owners = buildWorktreeOwnersManifest(Date.now() - 100)
    const file = join(retentionDir(), 'manifest.json')
    writePrivateJson(file, owners)
    const script = new URL('../bin/worktree-caches.mjs', import.meta.url).pathname
    const isolation = createRequire(import.meta.url)(join(process.env.ATELIER_CORE_ROOT!, 'scripts/test-isolation-preload.cjs'))
    const release = isolation.registerCommand('/usr/sbin/lsof', ['-nP', '-Fpn'])
    try {
      const legacy = scenario === 'v1'
      const child = spawn(process.execPath, [...(apply ? ['--require', preload] : []), script, '--owners-file', file, '--data', host.data, '--json',
        '--source', 'completed', '--pressure-check', '--parent-pid', String(scenario === 'orphan' ? 99999999 : process.pid),
        ...(apply ? [] : ['--dry-run']), ...(legacy ? [] : ['--completion-refresh-v2'])], { timeout: 10_000 })
      let output = '', replies = 0, first = '', received = false
      child.stdout.on('data', data => {
        output += data
        if (apply && !received && output.includes('received\n')) {
          received = true
          if (scenario === 'late-duplicate') child.stdin.write(first)
          if (scenario === 'late-eof') child.stdin.end()
        }
        if (replies || !output.startsWith(legacy ? control : 'ATELIER_REFRESH_OWNERS_V2 1\n')) return
        replies++
        const manifest = { ...owners, generatedAt: Date.now() }
        const line = JSON.stringify({ seq: scenario === 'order' ? 2 : 1, manifest }) + '\n'
        if (apply) { first = line; child.stdin.write(line) }
        else if (legacy) child.stdin.end(JSON.stringify(manifest) + '\n')
        else if (scenario === 'split') {
          child.stdin.write(line.slice(0, 3))
          setImmediate(() => child.stdin.write(line.slice(3)))
          // The V2 child must exit even when its parent never ends stdin.
        } else if (scenario === 'short') child.stdin.end(line.slice(0, -1))
        else if (scenario === 'duplicate') child.stdin.end(line + line)
        else if (scenario === 'invalid-utf8') child.stdin.end(Buffer.from([0xff, 10]))
        else child.stdin.end(scenario === 'eof' ? '' : line)
      })
      expect((await once(child, 'close'))[0]).toBe(0)
      const result = JSON.parse(output.trim().split('\n').at(-1)!)
      if (apply) {
        expect(received).toBe(true)
        expect(output).not.toContain('ATELIER_REFRESH_OWNERS_V2 2')
        const removed = scenario === 'single'
        expect(result.domains['worktree-removal'].deleted.map((row: { name: string }) => row.name),
          JSON.stringify(result)).toEqual(removed ? [tree] : [])
        expect(existsSync(join(tree, 'source.py'))).toBe(!removed)
        expect(result.incomplete).toBe(!removed)
        if (!removed) {
          expect(result).toMatchObject({ stopped: 'refresh', freedBytes: 0, scan: { blockers: { refresh: 1 } } })
          expect(JSON.parse(readFileSync(join(retentionDir(), 'history.jsonl'), 'utf8'))).toMatchObject({
            at: result.at, incomplete: true, failures: incompleteFailures, freedBytes: 0, scan: result.scan
          })
        }
        return
      }
      expect(replies).toBe(scenario === 'orphan' ? 0 : 1)
      expect(result).toMatchObject({ freedBytes: 0, domains: { 'worktree-caches': { deleted: [] } } })
      if (scenario === 'orphan') expect(result.stopped).toBe('orphaned')
      else if (scenario === 'split' || legacy) {
        expect(result.incomplete).toBe(false)
        expect(result.domains['worktree-caches'].pressure.mode).toBe(legacy ? 'off' : 'preview')
      } else expect(result).toMatchObject({ incomplete: true, scan: { blockers: { refresh: 1 } } })
      expect(existsSync(join(retentionDir(), 'history.jsonl'))).toBe(false)
    } finally { release() }
  }, 15_000)

it.each([{ mode: 'preview' }, { mode: 'off' }, { deltaBytes: 380 }, { considered: 9 }, { planned: 2 },
  { deleted: 2 }, { failed: 1 }, { deferred: -1 }, { allocatedBytes: 9000 }, { availableBefore: null },
  { availableAfter: 0.5 }, { reason: 'x'.repeat(300) }])('rejects inconsistent pressure totals %j', async changes => {
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners: async () => refs() }, host.script)
  host.output = output({ pressure: { ...sample(), ...changes } })
  await expect(service.run({ source: 'disk-check' })).resolves.toBeNull()
  expect(existsSync(marker())).toBe(false)
})
it.each([8, 9])('validates multi-batch pressure counts against %i queued caches', async queued => {
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners: async () => refs() }, host.script)
  host.output = JSON.stringify({ ...JSON.parse(output({ pressure: { ...sample(), considered: 9, deferred: 0 } })),
    scan: { ...completeScan, queued } })
  const result = await service.run({ source: 'disk-check' })
  if (queued === 8) expect(result).toBeNull()
  else expect(result?.pressure?.considered).toBe(9)
})

it('accepts unknown samples and rejects deletions in preview', async () => {
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners: async () => refs() }, host.script)
  host.output = output({ pressure: { ...sample(), availableBefore: null, deltaBytes: null } })
  await expect(service.run({ source: 'disk-check' })).resolves.toMatchObject({ pressure: { deltaBytes: null } })
  host.output = JSON.stringify({ ...report(), dryRun: true })
  await expect(service.run({ source: 'host', dryRun: true })).resolves.toBeNull()
  host.output = output({ pressure: { ...sample(), mode: 'preview' }, planned: ['path'] })
  await expect(service.run({ source: 'host', dryRun: true })).resolves.toBeNull()
})
it.each(['invalid', 'stale', 'future', 'retry timeout'])('refuses %s initial authority even when a previous request remains', async scenario => {
  const old = join(retentionDir(), 'worktree-owners-old.json')
  writePrivateJson(old, buildWorktreeOwnersManifest())
  const worktreeOwners = vi.fn(async () => scenario === 'invalid' ? { ...refs(), repositories: ['bad'] } :
    refs(Date.now() + (scenario === 'future' ? 60_000 : -600_000)))
  if (scenario === 'retry timeout') {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    worktreeOwners.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 60_000))
      throw new Error('Archive references unavailable')
    }).mockImplementationOnce(() => new Promise(() => {}))
  }
  service = createWorktreeCacheService({ ...dependencies, worktreeOwners }, host.script)
  const pending = service.run({ source: 'disk-check' })
  if (scenario === 'retry timeout') await vi.advanceTimersByTimeAsync(90_001)
  await pending
  expect(worktreeOwners).toHaveBeenCalledTimes(scenario === 'retry timeout' ? 2 : 1)
  expect(host.execFile).not.toHaveBeenCalled()
  expect(readdirSync(retentionDir())).toEqual(['worktree-owners-old.json'])
})
it.each(['cache', 'tree', 'deferred', 'legacy flag', 'registration', 'source walk', 'publication', 'initial volume', 'final volume', 'both volumes', 'marker'])('preserves last successful marker after %s failure and recovers', async failure => {
  writePrivateJson(marker(), { at: 1 })
  const write = vi.fn((path: string, value: unknown) => {
    if (failure === 'marker' && path === marker()) throw new Error('marker unavailable')
    writePrivateJson(path, value)
  })
  service = createWorktreeCacheService({ ...dependencies, writePrivateJson: write }, host.script)
  const value = report()
  const failed = { status: 'pruned', planned: [], deleted: [], failed: [{ name: 'partial' }] }
  if (failure === 'cache') host.output = output({ failed: failed.failed })
  if (failure === 'deferred') host.output = output({ deferred: 1 })
  if (failure === 'tree') host.output = JSON.stringify({ ...value, domains: { ...value.domains, 'worktree-removal': failed } })
  if (failure === 'legacy flag') host.output = JSON.stringify({ ...value, incomplete: true })
  if (failure === 'registration') host.output = JSON.stringify({
    ...value, incomplete: true, scan: { ...completeScan, blockers: { discovery: 1 } },
    domains: { 'worktree-caches': { ...value.domains['worktree-caches'], discoveryErrors: [{ name: 'duplicate', error: 'conflict' }] } }
  })
  if (failure === 'source walk') host.output = JSON.stringify({
    ...value, incomplete: false, scan: { ...completeScan, blockers: { 'source-walk': 1 } }
  })
  if (failure === 'publication') host.output = JSON.stringify({
    ...value, incomplete: true, scan: { ...completeScan, blockers: { 'report-write': 1 } }
  })
  const availableBefore = ['initial volume', 'both volumes'].includes(failure) ? null : value.availableBefore
  const availableAfter = ['final volume', 'both volumes'].includes(failure) ? null : value.availableAfter
  if (availableBefore === null || availableAfter === null) host.output = JSON.stringify({
    ...value, incomplete: true, availableBefore, availableAfter,
    scan: { ...completeScan, blockers: { volume: failure === 'both volumes' ? 2 : 1 } }
  })
  const first = service.run({ source: 'daily' }), duplicate = service.run({ source: 'daily' })
  const result = await first
  expect(await duplicate).toEqual(result)
  expect(host.execFile).toHaveBeenCalledOnce()
  expect(result).toMatchObject({ deleted: 1, freedBytes: 8192, skipped: {}, availableBefore, availableAfter })
  if (failure !== 'marker') expect(result).toMatchObject({ failures: incompleteFailures, reportPath: null })
  expect(JSON.parse(readFileSync(marker(), 'utf8'))).toEqual({ at: 1 })
  expect(write.mock.calls.filter(([path]) => path === marker())).toHaveLength(failure === 'marker' ? 1 : 0)
  host.output = JSON.stringify(failure === 'legacy flag' ? value : { ...value, scan: completeScan })
  const retry = await createWorktreeCacheService(dependencies, host.script).run({ source: 'daily' })
  expect(retry).toMatchObject({ deleted: 1, reportPath: join(retentionDir(), 'worktree-caches-latest.json') })
  expect(retry).not.toHaveProperty('failures')
  expect(JSON.parse(readFileSync(marker(), 'utf8')).at).toBeGreaterThan(1)
})

it.each([
  ['preview', 'daily', false, false], ['preview', 'disk-check', false, true], ['preview', 'host', false, true],
  ['missing', 'host', true, true], ['malformed', 'disk-check', false, true], ['link', 'host', true, false]
] as const)('keeps prior completion and rejects a %s policy for %s dryRun=%s coordinator=%s', async (state, source, dryRun, coordinator) => {
  host.real = true
  writePrivateJson(marker(), { at: 1 })
  const policy = join(retentionDir(), 'worktree-caches.policy')
  writeFileSync(policy + '-required', '', { mode: 0o600 })
  if (state === 'link') {
    writeFileSync(policy + '.target', 'cache-only', { mode: 0o600 })
    symlinkSync(policy + '.target', policy)
  } else if (state !== 'missing') {
    writeFileSync(policy, state === 'preview' ? state : 'cache-only\n\n', { mode: 0o600 })
  }
  const deps = coordinator ? { ...dependencies, worktreeOwners: async () => refs() } : dependencies
  const realService = createWorktreeCacheService(deps, new URL('../bin/worktree-caches.mjs', import.meta.url).pathname)
  const result = await realService.run({ source, dryRun })
  expect(result).toMatchObject({ dryRun, deleted: 0, planned: 0, removedWorktrees: 0, plannedWorktrees: 0, reportPath: null })
  expect(result?.skipped).toHaveProperty('worktree-caches')
  expect(JSON.parse(readFileSync(marker(), 'utf8'))).toEqual({ at: 1 })
  expect(existsSync(join(retentionDir(), 'history.jsonl'))).toBe(false)
  expect(existsSync(join(retentionDir(), 'worktree-caches-latest.json'))).toBe(false)
  expect(existsSync(policy + '-required')).toBe(true)
}, 30_000)

it.each([
  ['disk-check', false, false], ['disk-check', 'history', false], ['disk-check', false, true],
  ['disk-check', 'final', false], ['disk-check', 'append', false],
  ['daily', false, false], ['completed', false, false]
] as const)('runs %s through the release bundle, shared lock and shipped child with publication failure=%s policy=%s', async (source, blocked, guarded) => {
  const completed = source === 'completed'
  const reads = completed ? 3 : 2
  const require = createRequire(import.meta.url)
  const { activate } = require('../index.cjs')
  const isolation = require(join(process.env.ATELIER_CORE_ROOT!, 'scripts/test-isolation-preload.cjs'))
  const repo = join(realpathSync(host.home), 'project'), tree = join(repo, '.worktrees', 'job')
  const cache = join(tree, '.mypy_cache'), clone = join(realpathSync(host.home), 'independent')
  // The shipped child also lists process cwds for task sightings and ranks
  // pressure units with du. Task-end removal and the daily ledger have their
  // own tests; here they stay off so the cache rules are what runs.
  const releases = [isolation.registerCommand('/usr/sbin/lsof', ['-nP', '-Fpn']),
    isolation.registerCommand('/usr/sbin/lsof', ['-nP', '-a', '-d', 'cwd', '-Fpn']),
    isolation.registerCommand('/usr/bin/du', ['-skx', cache])]
  const release = () => { for (const done of releases) done() }
  mkdirSync(retentionDir(), { recursive: true })
  writeFileSync(join(retentionDir(), 'worktree-retire.disabled'), '')
  writeFileSync(join(retentionDir(), 'worktree-ledger.json'), JSON.stringify({ at: Date.now() }))
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
  const old = new Date(Date.now() - 15 * 3600_000)
  function age(path: string) {
    if (statSync(path).isDirectory()) for (const name of readdirSync(path)) age(join(path, name))
    utimesSync(path, old, old)
  }
  try {
    mkdirSync(join(repo, 'src'), { recursive: true })
    git('init', '-q')
    writeFileSync(join(repo, 'pyproject.toml'), '[project]\nname = "fixture"\nversion = "0.1.0"\n')
    writeFileSync(join(repo, 'uv.lock'), 'version = 1\n')
    writeFileSync(join(repo, 'src/a.py'), 'x: int = 1\n')
    writeFileSync(join(repo, '.gitignore'), '.mypy_cache/\n.worktrees/\n')
    git('add', '.')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
    git('clone', '-q', repo, host.repo!)
    git('clone', '-q', repo, clone)
    // The idle check reads reflog events, independent of log file mtime.
    vi.stubEnv('GIT_COMMITTER_DATE', old.toISOString())
    git('worktree', 'add', '-q', '-b', 'fixture', tree)
    mkdirSync(join(cache, '3.12'), { recursive: true })
    writeFileSync(join(cache, 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag automatically created by mypy.\n')
    writeFileSync(join(cache, '3.12/a.meta.json'), JSON.stringify({ id: 'a', version_id: '1.19.1', hash: 'abc', dependencies: [] }))
    age(tree)
    age(git('-C', tree, 'rev-parse', '--absolute-git-dir'))
    // Supply a deterministic pressure reading to the fixture child alone.
    const fault = join(directory, 'fault')
    const preload = join(directory, 'volume.cjs')
    writeFileSync(preload, `const fs = require('node:fs'), stat = fs.statfsSync
      fs.statfsSync = (path, opts) => {
        if (fs.realpathSync(path) !== fs.realpathSync(${JSON.stringify(host.data)})) return stat(path, opts)
        return opts?.bigint ? { bsize: 4096n, blocks: 120586240n, bavail: 15099494n }
          : { bsize: 4096, blocks: 120586240, bavail: 15099494 }
      }
      if (fs.existsSync(${JSON.stringify(fault)})) {
        const rename = fs.renameSync, append = fs.appendFileSync
        const fail = () => { throw Object.assign(new Error('report I/O'), { code: 'EIO' }) }
        let replacements = 0
        fs.renameSync = (from, to) => {
          if (${blocked === 'final'} && to.endsWith('/worktree-caches-latest.json') && ++replacements === 2) fail()
          return rename(from, to)
        }
        fs.appendFileSync = (file, ...args) => {
          if (${blocked === 'append'} && file.endsWith('/history.jsonl')) fail()
          return append(file, ...args)
        }
      }
      require('node:module').syncBuiltinESMExports()`)
    vi.stubEnv('NODE_OPTIONS', `${process.env.NODE_OPTIONS ?? ''} --require=${JSON.stringify(preload)}`)
    const worktreeOwners = vi.fn(async () => ({ ...refs(), repositories: [repo], owned: [
      { path: realpathSync(tree), state: 'finished' as const, finishedAt: old.getTime(), taskIds: ['done'] },
      { path: clone, state: 'finished' as const, finishedAt: old.getTime(), taskIds: ['independent'] }
    ] }))
    const db = vi.fn(() => { throw new Error('No worker SQL') })
    const latest = join(retentionDir(), 'worktree-caches-latest.json'), history = join(retentionDir(), 'history.jsonl')
    const atMarker: boolean[] = []
    const write = (path: string, value: unknown) => {
      if (path === marker()) atMarker.push(existsSync(latest) && existsSync(history))
      writePrivateJson(path, value)
    }
    const startService = () => activate({ features: { register(_: string, implementation: { createService: Function }) {
      service = implementation.createService({ ...dependencies, worktreeOwners, db, writePrivateJson: write })
    } } })
    startService()
    const unlock = acquireCleanupLock(host.data)
    try {
      await expect(service.run({ source: 'disk-check' })).resolves.toMatchObject({ skipped: { 'worktree-caches': 'cleanup-busy' } })
    } finally { unlock() }
    expect(worktreeOwners).toHaveBeenCalledOnce()
    worktreeOwners.mockClear()
    const policy = join(retentionDir(), 'worktree-caches.policy')
    const setPolicy = (mode: string) => {
      writeFileSync(policy + '.next', mode + '\n', { mode: 0o600 })
      renameSync(policy + '.next', policy)
    }
    if (guarded) {
      writeFileSync(policy + '-required', '', { mode: 0o600 })
      setPolicy('preview')
    }
    const preview = await service.run({ source: completed ? 'completed' : 'host', dryRun: true })
    expect(preview).toMatchObject({ dryRun: true, planned: 1, deleted: 0, plannedWorktrees: 0, removedWorktrees: 0 })
    expect(preview?.pressure).toMatchObject({ mode: 'preview', considered: 1, planned: 1, deleted: 0 })
    expect(worktreeOwners).toHaveBeenCalledTimes(reads)
    expect(existsSync(cache)).toBe(true)
    expect([latest, history, marker()].some(existsSync)).toBe(false)
    if (guarded) {
      rmSync(policy)
      const disabled = await service.run({ source: 'disk-check' })
      expect(disabled).toMatchObject({ deleted: 0, planned: 0, reportPath: null })
      expect(disabled?.skipped).toHaveProperty('worktree-caches')
      expect(existsSync(cache)).toBe(true)
      expect([latest, history, marker()].some(existsSync)).toBe(false)
      setPolicy('cache-only')
    }
    worktreeOwners.mockClear()
    // A failed second read closes stdin. The real child must settle on EOF
    // without falling back to the first request or crediting a deletion.
    const read = worktreeOwners.getMockImplementation()!
    for (let i = 1; i < reads; i++) worktreeOwners.mockImplementationOnce(read)
    worktreeOwners.mockRejectedValueOnce(new Error('429'))
    const refused = await service.run({ source })
    expect(refused).toMatchObject({ deleted: 0, failures: incompleteFailures, reportPath: null,
      pressure: { reason: 'refresh-error', deleted: 0 } })
    expect(worktreeOwners).toHaveBeenCalledTimes(reads)
    expect(existsSync(cache)).toBe(true)
    expect(existsSync(marker())).toBe(false)
    const partial = JSON.parse(readFileSync(latest, 'utf8'))
    expect(partial).toMatchObject({ incomplete: true, scan: { blockers: { refresh: 1 }, queued: 1 } })
    expect(JSON.parse(readFileSync(history, 'utf8'))).toMatchObject({
      at: partial.at, incomplete: true, failures: incompleteFailures, scan: partial.scan, pressure: refused?.pressure
    })
    worktreeOwners.mockClear()
    if (guarded) {
      // Identical content in a different inode still invalidates every plan.
      worktreeOwners.mockImplementationOnce(read).mockImplementationOnce(async () => {
        setPolicy('cache-only')
        return read()
      })
      const changed = await service.run({ source: 'disk-check' })
      expect(changed).toMatchObject({ deleted: 0, planned: 0, reportPath: null })
      expect(worktreeOwners).toHaveBeenCalledTimes(reads)
      expect(existsSync(cache)).toBe(true)
      expect(existsSync(marker())).toBe(false)
      expect(JSON.parse(readFileSync(latest, 'utf8'))).toMatchObject({ incomplete: true })
      worktreeOwners.mockClear()
    }
    const previous = { at: 100, source, freedBytes: 0 }
    if (blocked) writePrivateJson(marker(), previous)
    if (blocked === 'history') {
      renameSync(history, history + '.saved')
      mkdirSync(history)
    } else if (blocked) writeFileSync(fault, '')
    const applied = await service.run({ source })
    expect(applied).toMatchObject({ deleted: 1, pressure: { mode: 'apply', deleted: 1, deltaBytes: 0 } })
    expect(worktreeOwners).toHaveBeenCalledTimes(reads)
    expect(existsSync(cache)).toBe(false)
    expect(statSync(join(clone, '.git')).isDirectory()).toBe(true)
    const published = JSON.parse(readFileSync(latest, 'utf8'))
    if (guarded) {
      expect(published.domains['worktree-caches']).toMatchObject({ cacheOnly: true, matchedCasePairs: 0 })
      expect(applied).toMatchObject({ plannedWorktrees: 0, removedWorktrees: 0 })
      expect(existsSync(join(tree, 'src/a.py'))).toBe(true)
      expect(existsSync(join(tree, '.git'))).toBe(true)
      expect(existsSync(policy + '-required') && existsSync(policy)).toBe(true)
    }
    expect(published.scan.exclusions['main-checkout']).toBeGreaterThan(0)
    expect(published.freedBytes).toBeGreaterThan(0)
    expect(applied?.freedBytes).toBe(published.freedBytes)
    const rows = () => readFileSync(history, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const lastHistory = () => rows().at(-1)
    if (blocked) {
      expect(published).toMatchObject({ incomplete: true, scan: { blockers: { 'report-write': 1 } },
        domains: { 'worktree-caches': { deleted: [{ name: cache, bytes: published.freedBytes }] } } })
      expect(applied).toMatchObject({ failures: incompleteFailures, reportPath: null })
      expect(atMarker).toEqual([])
      expect(JSON.parse(readFileSync(marker(), 'utf8'))).toEqual(previous)
      if (blocked === 'history') {
        rmSync(history, { recursive: true })
        renameSync(history + '.saved', history)
      } else rmSync(fault)
      if (blocked === 'final') {
        expect(lastHistory()).toMatchObject({ source, at: published.at, incomplete: true,
          failures: incompleteFailures, scan: published.scan, pressure: applied?.pressure,
          deletedCount: 1, deleted: { 'worktree-caches': [cache] }, freedBytes: published.freedBytes })
      } else expect(lastHistory().at).toBe(partial.at)
      expect(readdirSync(retentionDir()).filter(name => name.endsWith('.tmp'))).toEqual([])
      await service.stopChildren()
      startService()
    } else {
      expect(applied).not.toHaveProperty('failures')
      expect(atMarker).toEqual(completed ? [] : [true])
      expect(existsSync(marker())).toBe(!completed)
      expect(lastHistory()).toMatchObject({ source, at: published.at, incomplete: false, scan: published.scan,
        failures: {}, pressure: applied?.pressure })
    }
    worktreeOwners.mockClear()
    const retry = await service.run({ source })
    expect(retry).toMatchObject({ deleted: 0, freedBytes: 0, reportPath: latest })
    expect(retry).not.toHaveProperty('failures')
    expect(lastHistory()).toMatchObject({ incomplete: false, failures: {}, scan: { queued: 0 }, freedBytes: 0, deletedCount: 0 })
    expect(JSON.parse(readFileSync(latest, 'utf8'))).toMatchObject({ at: lastHistory().at, incomplete: false, freedBytes: 0 })
    if (blocked === 'final') {
      expect(rows().map(row => row.freedBytes)).toEqual([0, published.freedBytes, 0])
      expect(rows().map(row => row.incomplete)).toEqual([true, true, false])
    }
    expect(atMarker).toEqual(completed ? [] : blocked ? [true] : [true, true])
    for (const file of [latest, history, ...(completed ? [] : [marker()])]) expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(worktreeOwners).toHaveBeenCalledTimes(reads - 1)
    expect(readdirSync(retentionDir()).some(name => name.startsWith('worktree-owners-'))).toBe(false)
    expect(db).not.toHaveBeenCalled()
  } finally { vi.unstubAllEnvs(); release() }
}, 60_000)

it('counts every blocked worktree while retaining only the first twenty distinct task IDs', async () => {
  const worktrees = Array.from({ length: 80 }, (_, i) => ({
    owner: 'finished', taskIds: ['first', 'task-' + i], removal: 'uncommitted-changes'
  }))
  host.output = output({ worktrees })
  await expect(runWorktreeCachePrune({ source: 'completed' })).resolves.toMatchObject({
    blockedWorktrees: 80, blockedTaskIds: ['first', ...Array.from({ length: 19 }, (_, i) => 'task-' + i)]
  })
})

it('matches a full UTF-8 decode across every boundary including partial characters and trailing whitespace', () => {
  for (const text of ['text\r\n{"line":"字🙂"} \n\uFEFF\n', 'x\n\t \n\n', 'x\ny\n z', '\n \n', 'a\u0085  ']) {
    const bytes = Buffer.from(text)
    for (let i = 0; i <= bytes.length; i++) {
      const stream = reportStream(bytes.length)
      expect(stream.write(bytes.subarray(0, i))).toBe(true)
      expect(stream.write(bytes.subarray(i))).toBe(true)
      expect(stream.finish()).toBe(text.trimEnd().split('\n').at(-1))
    }
  }
})

it('preserves malformed input replacement and lines larger than the scratch buffer', () => {
  const bytes = Buffer.concat([Buffer.from('x\n' + 'a'.repeat(8189) + '🙂界'.repeat(18000)), Buffer.from([0xe2, 0x82])])
  const stream = reportStream(bytes.length)
  stream.write(bytes)
  expect(stream.finish()).toBe(bytes.toString().slice(2))
})

it('counts even discarded diagnostics and refuses an incomplete or oversized report', () => {
  const stream = reportStream(6)
  expect(stream.write(Buffer.from('x\n{}\n'))).toBe(true)
  expect(stream.write(Buffer.from('  '))).toBe(false)
  expect(stream.write(Buffer.from('{}'))).toBe(false)
  expect(stream.finish()).toBeNull()
})

it('keeps byte ceilings and last-line whitespace exact at a Wasm page boundary', () => {
  const bytes = Buffer.from('x\n' + ' '.repeat(65532) + '🙂\u202f\n\u3000')
  for (const size of [bytes.length - 1, bytes.length]) {
    const stream = reportStream(size)
    expect(stream.write(bytes)).toBe(size === bytes.length)
    expect(stream.finish()).toBe(size === bytes.length ? bytes.toString().trimEnd().slice(2) : null)
    expect(stream.finish()).toBeNull()
    expect(stream.write(Buffer.alloc(0))).toBe(false)
  }
})
