// @vitest-environment node
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { closeSync,copyFileSync,existsSync,openSync,lstatSync,lutimesSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,utimesSync,writeFileSync } from 'node:fs'
import { dirname,join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { DOMAINS,removeEntry,pruneArtifacts,scanProcesses } from '../artifact-retention.mjs'
const DAY = 86400000, NOW = 2_000_000_000_000
const formats = ['source.noindex', 'source']
const podPairStatus = ' M apps/mobile/ios/App/Podfile\n M apps/mobile/ios/App/Podfile.lock\n'
let root, data, repo, deps, ages, newest
const sha = n => n.toString(16).padStart(40, '0')
const releaseName = n => `${sha(n)}-00000000-0000-0000-0000-${n.toString(16).padStart(12, '0')}`
const buildName = n => `${n}-${sha(n).slice(-12)}`
const json = (path, value) => writeFileSync(path, JSON.stringify(value))
function old(path, age = 10 * DAY) {
  const stat = lstatSync(path)
  if (stat.isDirectory()) for (const child of readdirSync(path)) old(join(path, child), age)
  if (stat.isSymbolicLink()) lutimesSync(path, (NOW - age) / 1000, (NOW - age) / 1000)
  else utimesSync(path, (NOW - age) / 1000, (NOW - age) / 1000)
}
function touchAll() { for (const domain of DOMAINS) old(join(data, domain)) }
function release(n, { age = 10 * DAY, recovery = true } = {}) {
  const name = releaseName(n), path = join(data, 'daemon-releases', name)
  mkdirSync(join(path, 'source/out/daemon'), { recursive: true }); mkdirSync(join(path, 'source/node_modules'), { recursive: true })
  writeFileSync(join(path, 'source/out/daemon/index.cjs'), `module.exports = '${sha(n)}'`)
  if (recovery) json(join(path, 'recovery.json'), { state: 'activated' })
  ages.set(path, age); old(path)
  return { name, path, bundle: join(path, 'source/out/daemon/index.cjs') }
}
function live(current, backup) {
  const link = join(repo, 'out/daemon/index.cjs'), back = `${link}.previous-00000000-0000-0000-0000-000000000001`
  symlinkSync(current.bundle, link); symlinkSync(backup.bundle, back)
  json(join(current.path, 'recovery.json'), { state: 'activated', backup: back })
  old(current.path); old(back)
  deps.health.mockResolvedValue({ bundleCommit: current.name.slice(0, 40) })
  return back
}
function build(n, state = { status: 'uploaded' }, { age = 10 * DAY, format = 'source' } = {}) {
  const name = buildName(n), path = join(data, 'testflight', name)
  const source = join(path, format)
  mkdirSync(source, { recursive: true }); writeFileSync(join(path, 'payload'), 'x'.repeat(8192))
  if (state !== null) json(join(path, 'release.json'), { build: n, ...state })
  ages.set(path, age); old(path)
  return { name, path, source }
}
function ci(n, age = 5 * DAY) {
  const name = `${n}-1`, path = join(data, 'testflight-ci', name)
  mkdirSync(path); writeFileSync(join(path, 'payload'), 'x'.repeat(8192)); ages.set(path, age); old(path)
  return { name, path }
}
function latest(b, extra = {}) { json(join(data, 'testflight/latest.json'), { root: b.path, status: 'uploaded', ...extra }); old(join(data, 'testflight/latest.json')) }
const kept = (report, domain) => report.domains[domain].kept.map(entry => entry.name).sort()
const deleted = (report, domain) => report.domains[domain].deleted.map(entry => entry.name).sort()
const prune = (domains = DOMAINS, extra = {}, overrides = {}) => pruneArtifacts({ data, repo, domains, ...extra }, { ...deps, ...overrides })
function admin(id, target, { locked = false, recent = false } = {}) {
  const path = join(repo, '.git/worktrees', id); mkdirSync(path); writeFileSync(join(path, 'gitdir'), target)
  if (locked) writeFileSync(join(path, 'locked'), 'fixture')
  old(path, recent ? 600000 : 10 * DAY); return path
}
function nestedAdmin(id, target) {
  const path = admin(id, target); mkdirSync(join(path, 'nested/cache'), { recursive: true }); writeFileSync(join(path, 'nested/cache/index'), 'old index')
  old(path); return path
}
// One old deletion candidate per domain, with an owned Git admin dir and a deep cache file.
function candidate(domain, format = 'source') {
  let entry
  if (domain === 'daemon-releases') { const backup = release(1), current = release(2); live(current, backup); entry = release(99, { recovery: false }) }
  else if (domain === 'testflight') { const builds = Array.from({ length: 8 }, (_, i) => build(i + 1, undefined, { format })); latest(builds[1]); entry = builds[0] }
  else entry = ci(1)
  const source = domain === 'testflight-ci' ? entry.path : join(entry.path, format)
  const meta = nestedAdmin('candidate', join(source, '.git')); writeFileSync(join(source, '.git'), `gitdir: ${meta}`)
  const file = join(source, 'nested/cache/chunks/existing.bin'); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'old content')
  old(data); old(repo)
  return { ...entry, source, meta, file }
}
const fresh = path => { writeFileSync(path, 'changed existing file'); utimesSync(path, NOW / 1000, NOW / 1000) }
const keptReasons = (report, domain, name) => report.domains[domain].kept.find(entry => entry.name === name)?.reasons
function snapshot(path) {
  return readdirSync(path).sort().flatMap(name => { const p = join(path, name), s = lstatSync(p); return [name, ...(s.isDirectory() ? snapshot(p).map(child => `${name}/${child}`) : [])] })
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'artifact retention-'))); data = join(root, 'data'); repo = join(root, 'repo'); ages = new Map()
  for (const domain of DOMAINS) mkdirSync(join(data, domain), { recursive: true })
  mkdirSync(join(repo, 'out/daemon'), { recursive: true }); mkdirSync(join(repo, '.git/worktrees'), { recursive: true })
  deps = { now: () => NOW, age: path => ages.get(path) ?? 10 * DAY, scan: vi.fn(async () => ({ commands: [], openPaths: [] })), health: vi.fn(), acquireOwner: vi.fn(async () => ({})), releaseOwner: vi.fn(), gitCommonDir: vi.fn(() => join(repo, '.git')), statfs: vi.fn(() => ({ bavail: 1000, bsize: 4096 })), worktreeStatus: vi.fn(async () => ''), log: vi.fn() }
  // The two newest builds and CI workdirs are always kept; these make every fixture entry an older candidate.
  newest = [...[9001, 9002].map(n => build(n, undefined, { age: 3600000 })), ...[9001, 9002].map(n => ci(n, 3600000))]
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('plans the exact daemon keep set, including live rollback and transitive dependency owner', async () => {
  const owner = release(1), backup = release(2), running = release(3), recent = release(4), liveEntry = release(20)
  const historical = Array.from({ length: 6 }, (_, i) => release(10 + i, { age: (10 - i) * DAY }))
  const failed = release(30, { recovery: false }), youngStage = release(31, { recovery: false, age: 12 * 3600000 })
  live(liveEntry, backup)
  rmSync(join(liveEntry.path, 'source/node_modules'), { recursive: true }); symlinkSync(join(owner.path, 'source/node_modules'), join(liveEntry.path, 'source/node_modules'))
  const outside = join(root, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'safe'), 'safe')
  const alias = releaseName(99); symlinkSync(outside, join(data, 'daemon-releases', alias)); mkdirSync(join(data, 'daemon-releases/unknown'))
  touchAll(); utimesSync(join(recent.path, 'source'), (NOW - 600000) / 1000, (NOW - 600000) / 1000)
  deps.scan.mockResolvedValue({ commands: [], openPaths: [join(running.path, 'source/out/daemon/index.cjs')] })
  const report = await prune(['daemon-releases'])
  const wanted = [owner, backup, running, recent, liveEntry, youngStage, ...historical.slice(1)].map(e => e.name).sort()
  expect(kept(report, 'daemon-releases')).toEqual(wanted)
  expect(deleted(report, 'daemon-releases')).toEqual([historical[0].name, failed.name].sort())
  const reasons = Object.fromEntries(report.domains['daemon-releases'].kept.map(e => [e.name, e.reasons]))
  expect(reasons[liveEntry.name]).toContain('live'); expect(reasons[backup.name]).toContain('live-backup'); expect(reasons[owner.name]).toContain('node-modules-owner')
  expect(report.domains['daemon-releases'].ignored.sort()).toEqual([alias, 'unknown'].sort())
  expect(readFileSync(join(outside, 'safe'), 'utf8')).toBe('safe')
  expect(deps.releaseOwner).toHaveBeenCalledOnce()
})

it('never follows internal or top-level symlinks during deletion', async () => {
  const candidate = ci(1), outside = join(root, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'safe'), 'safe')
  symlinkSync(outside, join(candidate.path, 'outside')); symlinkSync(outside, join(data, 'testflight-ci/2-1')); touchAll()
  const report = await prune(['testflight-ci'])
  expect(deleted(report, 'testflight-ci')).toEqual([candidate.name]); expect(lstatSync(join(data, 'testflight-ci/2-1')).isSymbolicLink()).toBe(true)
  expect(readFileSync(join(outside, 'safe'), 'utf8')).toBe('safe')
})

it.each(['', podPairStatus])('plans the exact TestFlight keep set and preserves all root records (status=%s)', async status => {
  const uploaded = Array.from({ length: 7 }, (_, i) => build(i + 1, undefined, { format: formats[i % 2] }))
  const timestamp = age => new Date(NOW - age).toISOString()
  const nonFinal = [
    { status: 'running' }, { status: 'upload-unconfirmed' }, { status: 'failed', step: 'upload' }
  ].flatMap((state, index) => [
    { label: 'expired', dates: { startedAt: timestamp(10 * DAY) }, keep: false },
    { label: 'boundary', dates: { startedAt: timestamp(7 * DAY) }, keep: false },
    { label: 'recent start', dates: { startedAt: timestamp(7 * DAY - 1) }, keep: true },
    { label: 'recent finish', dates: { startedAt: timestamp(10 * DAY), finishedAt: timestamp(DAY) }, keep: true },
    { label: 'future start', dates: { startedAt: timestamp(-DAY), finishedAt: timestamp(10 * DAY) }, keep: true },
    { label: 'legacy', dates: {}, keep: false },
    { label: 'invalid dates', dates: { startedAt: 'invalid', finishedAt: 'invalid' }, keep: false },
    { label: 'recent mtime', dates: { startedAt: timestamp(10 * DAY) }, age: 2 * DAY, keep: true }
  ].map((row, offset) => ({ ...row, ...build(100 + index * 10 + offset, { ...state, ...row.dates }) })))
  const protectedRoots = ['process', 'handle', 'dirty', 'latest', 'modified'].map((guard, index) => ({ guard, ...build(200 + index, { status: 'running', startedAt: timestamp(10 * DAY) }) }))
  latest(protectedRoots.find(entry => entry.guard === 'latest'), { status: 'running' })
  const expired = build(23, { status: 'failed', step: 'archive', finishedAt: new Date(NOW - 3 * DAY).toISOString() })
  const failedRecent = build(24, { status: 'failed', step: 'archive', finishedAt: new Date(NOW - DAY).toISOString() })
  const unknownFailures = formats.flatMap((format, i) => ['unknown-step', '   '].map((step, j) =>
    build(30 + i * 2 + j, { status: 'failed', step, finishedAt: timestamp(10 * DAY) }, { format })))
  const malformed = build(25, null), recent = build(26, { status: 'uploaded' })
  for (const entry of [...uploaded, ...nonFinal, ...protectedRoots, ...unknownFailures, expired, failedRecent, malformed, recent]) {
    const pointer = join(entry.source, '.git'), metadata = admin(entry.name, pointer)
    writeFileSync(pointer, `gitdir: ${metadata}`)
  }
  deps.worktreeStatus.mockImplementation(async path => path === join(protectedRoots.find(entry => entry.guard === 'dirty').path, 'source') ? ' M src/main/real-work.ts\n' : status)
  writeFileSync(join(malformed.path, 'release.json'), '{bad'); mkdirSync(join(data, 'testflight/commits')); json(join(data, 'testflight/build-number.json'), { next: 50 }); json(join(data, 'testflight/cleanup-latest.json'), {})
  touchAll(); utimesSync(join(recent.path, 'release.json'), (NOW - 600000) / 1000, (NOW - 600000) / 1000)
  for (const entry of nonFinal) if (entry.age) old(entry.path, entry.age)
  old(protectedRoots.find(entry => entry.guard === 'modified').path, 600000)
  deps.scan.mockResolvedValue({ commands: [`42 node ${protectedRoots.find(entry => entry.guard === 'process').path}/source/scripts/testflight.mjs`], openPaths: [join(protectedRoots.find(entry => entry.guard === 'handle').path, 'payload')] })
  const commitFile = `commits/${sha(110)}.json`
  json(join(data, 'testflight', commitFile), { root: nonFinal.find(entry => entry.name === buildName(110)).path, status: 'upload-unconfirmed' })
  const files = ['latest.json', 'build-number.json', 'cleanup-latest.json', commitFile].map(name => [name, readFileSync(join(data, 'testflight', name), 'utf8')])
  const dry = await prune(['testflight'], { dryRun: true })
  const report = await prune(['testflight'])
  expect(dry.domains.testflight.planned.sort()).toEqual(deleted(report, 'testflight'))
  // Only the newest two, unfinished uploads (including unknown steps and records) and live use keep a build.
  const guarded = guard => protectedRoots.find(entry => entry.guard === guard)
  expect(kept(report, 'testflight')).toEqual([...newest.slice(0, 2), ...nonFinal.filter(entry => entry.keep), ...['process', 'handle', 'modified'].map(guarded), ...unknownFailures, malformed].map(e => e.name).sort())
  expect(deleted(report, 'testflight')).toEqual([...uploaded, ...nonFinal.filter(entry => !entry.keep), guarded('dirty'), guarded('latest'), expired, failedRecent, recent].map(e => e.name).sort())
  expect(keptReasons(report, 'testflight', guarded('modified').name)).toEqual(['upload-not-final'])
  for (const entry of newest.slice(0, 2)) expect(keptReasons(report, 'testflight', entry.name)).toEqual(['newest'])
  for (const entry of unknownFailures) expect(existsSync(join(entry.source, '.git'))).toBe(true)
  for (const [name, value] of files) expect(readFileSync(join(data, 'testflight', name), 'utf8')).toBe(value)
  const again = await prune(['testflight'])
  expect(deleted(again, 'testflight')).toEqual([])
})

it('keeps the newest two, unfinished, process-used and open-handle CI dirs and deletes the rest', async () => {
  const expired = ci(1), unfinished = ci(2), process = ci(3), opened = ci(4), young = ci(5, DAY)
  const b = build(1, { status: 'running', workdir: unfinished.path }); latest(b, { status: 'running', workdir: unfinished.path })
  deps.scan.mockResolvedValue({ commands: [`42 node ${process.path}/scripts/testflight.mjs`], openPaths: [join(opened.path, 'payload')] })
  const report = await prune(['testflight-ci'])
  expect(deleted(report, 'testflight-ci')).toEqual([expired, young].map(e => e.name).sort()); expect(kept(report, 'testflight-ci')).toEqual([unfinished, process, opened, ...newest.slice(2)].map(e => e.name).sort())
})

it.each(['scan', 'health', 'owner', 'lock', 'regular-link'])('fails closed for unavailable safety evidence, keeping skipped-domain metadata: %s', async failure => {
  const b = release(1), l = release(2), oldRelease = release(3, { recovery: false }); live(l, b); const t = build(1); latest(t); const workdir = ci(1)
  const orphan = admin('skipped', failure === 'lock' ? join(data, 'testflight', buildName(90), 'source/.git') : join(data, 'daemon-releases', releaseName(90), 'source/.git'))
  if (failure === 'scan') deps.scan.mockRejectedValue(new Error('scan failed'))
  if (failure === 'health') deps.health.mockRejectedValue(new Error('unreachable'))
  if (failure === 'owner') deps.acquireOwner.mockResolvedValue(null)
  if (failure === 'lock') writeFileSync(join(data, 'testflight/release.lock'), 'locked')
  if (failure === 'regular-link') { unlinkSync(join(repo, 'out/daemon/index.cjs')); writeFileSync(join(repo, 'out/daemon/index.cjs'), 'legacy') }
  const report = await prune()
  if (failure === 'scan') {
    for (const domain of DOMAINS) expect(report.domains[domain].reason).toBe('process-scan-failed')
    expect(existsSync(workdir.path)).toBe(true)
    expect(report.availableAfter).toBe(report.availableBefore); expect(report.availableAfter).toBeGreaterThan(0)
  }
  else if (failure === 'lock') expect(report.domains.testflight.reason).toBe('release-running')
  else { expect(report.domains['daemon-releases'].reason).toBe(({ health: 'live-daemon-unverified', owner: 'updater-busy', 'regular-link': 'live-release-unknown' })[failure]); expect(existsSync(workdir.path)).toBe(false) }
  expect(existsSync(oldRelease.path)).toBe(failure !== 'lock')
  expect(existsSync(orphan)).toBe(true); expect(report.adminDirsRemoved).toBe(0)
})

it.each([
  ['live recovery is missing', 'live-recovery-unknown'],
  ['a retained dependency alias cannot be resolved', 'dependency-owner-unknown']
])('preserves every release and the live rollback when %s', async (scenario, reason) => {
  const backup = release(1), current = release(2); live(current, backup)
  for (let i = 10; i < 17; i++) release(i, { age: DAY * (30 - i) })
  release(3, { recovery: false })
  if (scenario === 'live recovery is missing') unlinkSync(join(current.path, 'recovery.json'))
  if (scenario === 'live recovery is malformed') writeFileSync(join(current.path, 'recovery.json'), '{bad')
  if (scenario === 'the live backup is broken') json(join(current.path, 'recovery.json'), { backup: join(root, 'missing') })
  if (reason === 'dependency-owner-unknown') { rmSync(join(current.path, 'source/node_modules'), { recursive: true }); symlinkSync(join(root, 'missing'), join(current.path, 'source/node_modules')) }
  touchAll(); const report = await prune(['daemon-releases'])
  expect(report.domains['daemon-releases'].reason).toBe(reason); expect(existsSync(backup.path)).toBe(true); expect(report.domains['daemon-releases'].deleted).toEqual([])
})

it('logs partial failed deletes, continues to the next entry and retries without losing its admin', async () => {
  const first = ci(1), next = ci(2), meta = admin('first', join(first.path, '.git')); writeFileSync(join(first.path, '.git'), `gitdir: ${meta}`); touchAll()
  const report = await prune(['testflight-ci'], {}, { unlink: path => { if (path === join(first.path, 'payload')) throw new Error('denied'); unlinkSync(path) } })
  expect(report.domains['testflight-ci'].failed).toMatchObject([{ name: first.name, error: 'denied' }]); expect(deleted(report, 'testflight-ci')).toEqual([next.name]); expect(existsSync(meta)).toBe(true)
  // The partial walk changed the directory mtime: wait for its quiet period.
  old(first.path); const retry = await prune(['testflight-ci']); expect(deleted(retry, 'testflight-ci')).toEqual([first.name]); expect(existsSync(meta)).toBe(false)
})

it('removes only validated owned and old orphan Git admin dirs', async () => {
  const dir = ci(1), owned = admin('owned', join(dir.path, '.git')); writeFileSync(join(dir.path, '.git'), `gitdir: ${owned}`)
  const orphan = admin('orphan', join(data, 'testflight-ci/55-1/.git'))
  const outside = admin('outside', join(root, 'elsewhere/.git')), locked = admin('locked', join(data, 'testflight-ci/56-1/.git'), { locked: true }), recent = admin('recent', join(data, 'testflight-ci/57-1/.git'), { recent: true })
  const forged = admin('forged', join(root, 'other/.git')); writeFileSync(join(dir.path, 'extra'), 'safe'); touchAll()
  const report = await prune(['testflight-ci'])
  expect(report.adminDirsRemoved).toBe(2); expect(existsSync(owned)).toBe(false); expect(existsSync(orphan)).toBe(false)
  for (const path of [outside, locked, recent, forged]) expect(existsSync(path)).toBe(true)
})

it('dry run writes nothing and returns the identical candidate plan', async () => {
  const backup = release(1), current = release(2); live(current, backup); const failed = release(3, { recovery: false }); const workdir = ci(1)
  const before = snapshot(root), dry = await prune(['daemon-releases', 'testflight-ci'], { dryRun: true }, { acquireOwner: undefined })
  expect(snapshot(root)).toEqual(before); expect(dry.freedBytes).toBe(0); expect(existsSync(join(data, 'artifact-retention'))).toBe(false)
  const real = await prune(['daemon-releases', 'testflight-ci'])
  expect(dry.domains['daemon-releases'].planned).toEqual([failed.name]); expect(dry.domains['testflight-ci'].planned).toEqual([workdir.name])
  for (const domain of ['daemon-releases', 'testflight-ci']) expect(dry.domains[domain].planned.sort()).toEqual(deleted(real, domain))
})

it('the off switch stops scanning, locks, deletion and report writes', async () => {
  const entry = ci(1); mkdirSync(join(data, 'artifact-retention')); writeFileSync(join(data, 'artifact-retention/disabled'), '')
  const report = await prune(); expect(report.disabled).toBe(true); expect(existsSync(entry.path)).toBe(true); expect(deps.scan).not.toHaveBeenCalled(); expect(deps.acquireOwner).not.toHaveBeenCalled(); expect(readdirSync(join(data, 'artifact-retention'))).toEqual(['disabled'])
})

it('loads the live and rollback bundles after pruning their shared dependency graph', async () => {
  const releases = Array.from({ length: 8 }, (_, i) => release(i + 1, { age: (20 - i) * DAY }))
  const graph = join(releases[0].path, 'source/node_modules')
  const dependency = join(graph, 'fixture-dependency')
  mkdirSync(dependency); writeFileSync(join(dependency, 'index.js'), "module.exports = 'dependencies-ok'")
  for (const entry of releases.slice(1)) {
    const modules = join(entry.path, 'source/node_modules')
    rmSync(modules, { recursive: true }); symlinkSync(graph, modules)
    writeFileSync(entry.bundle, `module.exports = { sha: '${entry.name.slice(0, 40)}', dependency: require('fixture-dependency') }`)
  }
  const current = releases.at(-1), rollback = releases.at(-2), backup = live(current, rollback)
  release(99, { recovery: false }); touchAll(); old(join(repo, 'out/daemon'))
  const report = await prune(['daemon-releases'])
  expect(report.domains['daemon-releases'].deleted).toHaveLength(1)
  expect(keptReasons(report, 'daemon-releases', releases[0].name)).toContain('node-modules-owner')
  const require = createRequire(import.meta.url)
  expect(require(realpathSync(join(repo, 'out/daemon/index.cjs')))).toEqual({ sha: sha(8), dependency: 'dependencies-ok' })
  expect(require(realpathSync(backup))).toEqual({ sha: sha(7), dependency: 'dependencies-ok' })
})

it('keeps in-use, recently modified and locked worktree admin directories', async () => {
  const a = ci(1), b = ci(2), owned = admin('owned-open', join(a.path, '.git')), recent = admin('owned-recent', join(b.path, '.git'), { recent: true })
  writeFileSync(join(a.path, '.git'), `gitdir: ${owned}`); writeFileSync(join(b.path, '.git'), `gitdir: ${recent}`)
  const orphan = admin('orphan-open', join(data, 'testflight-ci/99-1/.git'))
  deps.scan.mockResolvedValue({ commands: [], openPaths: [join(owned, 'HEAD'), join(orphan, 'HEAD')] }); touchAll()
  const report = await prune(['testflight-ci'])
  expect(deleted(report, 'testflight-ci')).toEqual([a.name, b.name].sort()); expect(report.adminDirsRemoved).toBe(0)
  for (const path of [owned, recent, orphan]) expect(existsSync(path)).toBe(true)
})

it('aborts before deleting a newly live release if the live link changes during pruning', async () => {
  const historical = Array.from({ length: 7 }, (_, i) => release(i + 1, { age: (20 - i) * DAY })), backup = release(8), current = release(9); live(current, backup)
  let switched = false
  const report = await prune(['daemon-releases'], {}, { unlink: path => {
    unlinkSync(path)
    if (!switched) { switched = true; unlinkSync(join(repo, 'out/daemon/index.cjs')); symlinkSync(historical[1].bundle, join(repo, 'out/daemon/index.cjs')) }
  } })
  expect(report.domains['daemon-releases'].reason).toBe('live-changed'); expect(existsSync(historical[1].bundle)).toBe(true)
})

it.each(formats.flatMap(format => [' M src/main/x.ts\n', '?? notes.txt\n', null].map(status => [format, status])))('deletes an old %s build without consulting its worktree status (%s)', async (format, status) => {
  const entry = candidate('testflight', format)
  deps.worktreeStatus.mockResolvedValue(status)
  const report = await prune(['testflight'])
  expect(deleted(report, 'testflight')).toContain(entry.name)
  expect(existsSync(entry.path)).toBe(false); expect(existsSync(entry.meta)).toBe(false)
  expect(deps.worktreeStatus).not.toHaveBeenCalled()
})

it('two concurrent runs preserve updater ownership and never double-count CI deletion', async () => {
  const backup = release(1), current = release(2); live(current, backup); const failed = release(3, { recovery: false }), workdir = ci(1)
  let ownerHeld = false
  deps.acquireOwner.mockImplementation(async () => { if (ownerHeld) return null; ownerHeld = true; return {} })
  deps.releaseOwner.mockImplementation(() => { ownerHeld = false })
  let scans = 0, releaseScans
  const ready = new Promise(resolve => { releaseScans = resolve })
  deps.scan.mockImplementation(async () => { if (++scans === 2) releaseScans(); await ready; return { commands: [], openPaths: [] } })
  const reports = await Promise.all([prune(['daemon-releases', 'testflight-ci']), prune(['daemon-releases', 'testflight-ci'])])
  expect(reports.reduce((sum, r) => sum + r.domains['daemon-releases'].deleted.length, 0)).toBe(1)
  expect(reports.reduce((sum, r) => sum + r.domains['testflight-ci'].deleted.length, 0)).toBe(1)
  expect(reports.some(r => r.domains['daemon-releases'].reason === 'updater-busy')).toBe(true)
  expect(existsSync(failed.path)).toBe(false); expect(existsSync(workdir.path)).toBe(false)
})

it.each([
  'missing',
  'malformed'
])('plans TestFlight roots without reading latest.json when it is %s', async scenario => {
  const builds = Array.from({ length: 8 }, (_, i) => build(i + 1))
  if (scenario !== 'missing') writeFileSync(join(data, 'testflight/latest.json'), ({ null: 'null', array: '[]', malformed: '{bad' })[scenario])
  const report = await prune(['testflight']); expect(report.domains.testflight.status).toBe('pruned'); expect(deleted(report, 'testflight')).toEqual(builds.map(e => e.name).sort())
  expect(existsSync(join(data, 'testflight/latest.json'))).toBe(scenario !== 'missing')
})

it.each([
  '{}'
])('preserves unknown TestFlight records: %s', async content => {
  const builds = Array.from({ length: 8 }, (_, i) => build(i + 1)); latest(builds[1]); writeFileSync(join(builds[0].path, 'release.json'), content); touchAll()
  const report = await prune(['testflight']); expect(kept(report, 'testflight')).toContain(builds[0].name); expect(existsSync(builds[0].path)).toBe(true)
})

it('dry run probes an existing vacant kernel owner without writing files', async () => {
  const backup = release(1), current = release(2); live(current, backup)
  const mutex = join(data, 'daemon-update-owner'), lock = `${mutex}.lock`
  writeFileSync(lock, ''); symlinkSync(lock, mutex)
  const before = snapshot(root), report = await prune(['daemon-releases'], { dryRun: true }, { acquireOwner: undefined })
  expect(snapshot(root)).toEqual(before)
  expect(report.domains['daemon-releases'].status).toBe('pruned')
  expect(existsSync(join(data, 'artifact-retention'))).toBe(false)
})

it('retains its own still-running CI checkout after upload and does not mutate injected scan evidence', async () => {
  const own = ci(1), expired = ci(2), uploaded = build(1); latest(uploaded)
  const observed = { commands: [], openPaths: [] }; deps.scan.mockResolvedValue(observed)
  const report = await prune(['testflight-ci'], {}, { selfPaths: () => ({ commands: [`node ${own.path}/scripts/testflight.mjs`], openPaths: [join(own.path, 'source')] }) })
  expect(kept(report, 'testflight-ci')).toEqual([own, ...newest.slice(2)].map(e => e.name).sort()); expect(deleted(report, 'testflight-ci')).toEqual([expired.name]); expect(observed).toEqual({ commands: [], openPaths: [] })
})

it('keeps the dependency owner of a release first opened after planning', async () => {
  const backup = release(1), current = release(2); live(current, backup)
  const owner = release(90, { recovery: false }), used = release(99, { recovery: false })
  rmSync(join(used.path, 'source/node_modules'), { recursive: true }); symlinkSync(join(owner.path, 'source/node_modules'), join(used.path, 'source/node_modules')); touchAll()
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockResolvedValue({ commands: [], openPaths: [used.bundle] })
  const report = await prune(['daemon-releases'])
  expect(deleted(report, 'daemon-releases')).toEqual([])
  expect(kept(report, 'daemon-releases')).toEqual([backup, current, owner, used].map(e => e.name).sort())
  expect(existsSync(join(owner.path, 'source/node_modules'))).toBe(true)
})

it.each(DOMAINS)('fails closed when the pre-delete %s scan fails', async domain => {
  const entry = candidate(domain)
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockRejectedValue(new Error('late scan unavailable'))
  const report = await prune([domain])
  expect(existsSync(entry.path)).toBe(true); expect(report.domains[domain].reason).toBe('process-scan-failed')
  expect(existsSync(entry.meta)).toBe(true); expect(report.adminDirsRemoved).toBe(0)
})

const absentAll = Object.fromEntries(DOMAINS.map(domain => [domain, 'absent']))
it.each([
  { platform: 'darwin', present: [], expected: absentAll },
  { platform: 'win32', present: [], expected: absentAll },
  { platform: 'linux', present: ['daemon-releases'], expected: { ...absentAll, 'daemon-releases': 'live-release-unknown' } },
  { platform: 'win32', present: ['testflight'], expected: { ...absentAll, testflight: 'unsupported-platform' } },
  { platform: 'win32', present: DOMAINS, expected: Object.fromEntries(DOMAINS.map(domain => [domain, 'unsupported-platform'])) }
])('without a repository on $platform, roots $present stop before any process, Git or lock access', async ({ platform, present, expected }) => {
  for (const domain of DOMAINS) if (!present.includes(domain)) rmSync(join(data, domain), { recursive: true })
  const entries = present.map(domain => domain === 'daemon-releases' ? release(99, { recovery: false }) : domain === 'testflight' ? build(1) : ci(1))
  for (const domain of present) old(join(data, domain))
  const spawn = vi.fn(async () => { throw new Error('unexpected spawn') })
  const overrides = { platform, scan: vi.fn(() => scanProcesses(spawn)), gitCommonDir: vi.fn(), probeOwner: vi.fn(), acquireOwner: undefined, releaseOwner: undefined }
  const report = await pruneArtifacts({ data, domains: DOMAINS }, { ...deps, ...overrides })
  expect(Object.fromEntries(DOMAINS.map(domain => [domain, report.domains[domain].reason]))).toEqual(expected)
  expect(DOMAINS.map(domain => report.domains[domain].status)).toEqual(DOMAINS.map(() => 'skipped'))
  expect(report.freedBytes).toBe(0); expect(report.error).toBeUndefined()
  expect(spawn).not.toHaveBeenCalled(); expect(overrides.scan).not.toHaveBeenCalled()
  expect(overrides.gitCommonDir).not.toHaveBeenCalled(); expect(overrides.probeOwner).not.toHaveBeenCalled(); expect(deps.health).not.toHaveBeenCalled()
  // The real update-owner lock (perl flock) creates its lock file first; it was never reached.
  expect(existsSync(join(data, 'daemon-update-owner.lock'))).toBe(false); expect(existsSync(join(data, 'daemon-update-owner'))).toBe(false)
  for (const entry of [...entries, ...newest.filter(entry => present.some(domain => dirname(entry.path) === join(data, domain)))]) expect(existsSync(entry.path)).toBe(true)
})

it('without a repository keeps TestFlight entries whose Git ownership needs the checkout', async () => {
  rmSync(join(data, 'daemon-releases'), { recursive: true })
  const build1 = candidate('testflight'), workdir = ci(1), plain = ci(2)
  workdir.meta = nestedAdmin('ci-owned', join(workdir.path, '.git')); writeFileSync(join(workdir.path, '.git'), `gitdir: ${workdir.meta}`)
  workdir.file = join(workdir.path, 'payload')
  old(join(data, 'testflight')); old(join(data, 'testflight-ci'))
  const overrides = { platform: 'linux', gitCommonDir: vi.fn() }
  const report = await pruneArtifacts({ data, domains: DOMAINS }, { ...deps, ...overrides })
  expect(report.domains['daemon-releases'].reason).toBe('absent')
  expect(overrides.gitCommonDir).not.toHaveBeenCalled()
  expect(keptReasons(report, 'testflight', build1.name)).toContain('worktree-pointer-unknown')
  expect(keptReasons(report, 'testflight-ci', workdir.name)).toContain('worktree-pointer-unknown')
  expect(deleted(report, 'testflight-ci')).toEqual([plain.name])
  for (const entry of [build1, workdir]) { expect(existsSync(entry.file)).toBe(true); expect(existsSync(entry.meta)).toBe(true) }
  expect(existsSync(plain.path)).toBe(false); expect(report.adminDirsRemoved).toBe(0)
})

it('counts apparent size when the platform reports no block count', () => {
  const tree = join(root, 'no-blocks'); mkdirSync(join(tree, 'nested'), { recursive: true })
  writeFileSync(join(tree, 'a.bin'), 'x'.repeat(1000)); writeFileSync(join(tree, 'nested/b.bin'), 'y'.repeat(24))
  const result = removeEntry(tree, undefined, [], path => { const stat = lstatSync(path); stat.blocks = undefined; return stat })
  expect(result).toEqual({ bytes: 1024 }); expect(existsSync(tree)).toBe(false)
})

it('retains actual open descriptors owned by the pruning process itself', async () => {
  const candidate = ci(1), file = join(candidate.path, 'payload'), fd = openSync(file, 'r')
  try {
    const execute = vi.fn(async command => ({ stdout: command === '/bin/ps'
      ? `${process.pid} node retention.mjs\n42 unrelated-process\n`
      : `p${process.pid}\nn${file}\np42\nn/not-managed\n` }))
    deps.scan.mockImplementation(() => scanProcesses(execute))
    const report = await prune(['testflight-ci'])
    expect(kept(report, 'testflight-ci')).toContain(candidate.name)
    expect(existsSync(file)).toBe(true)
    expect(execute).toHaveBeenCalledWith('/usr/sbin/lsof', ['-nP', '-Fpn'], expect.any(Object))
  } finally { closeSync(fd) }
})

it('respects a TestFlight lock acquired during the orphan pre-delete scan', async () => {
  const b = build(1); latest(b)
  const meta = admin('late-lock', join(data, 'testflight', buildName(99), 'source/.git'))
  deps.scan.mockImplementationOnce(async () => ({ commands: [], openPaths: [] })).mockImplementation(async () => {
    writeFileSync(join(data, 'testflight/release.lock'), 'busy')
    return { commands: [], openPaths: [] }
  })
  const report = await prune(['testflight'])
  expect(existsSync(meta)).toBe(true); expect(report.adminDirsRemoved).toBe(0)
})

it('stops metadata cleanup if the fresh scan cannot be verified', async () => {
  const meta = admin('orphan-scan-failed', join(data, 'testflight-ci/99-1/.git'))
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockRejectedValue(new Error('scan unavailable'))
  const report = await prune(['testflight-ci'])
  expect(report.domains['testflight-ci'].reason).toBe('process-scan-failed')
  expect(existsSync(meta)).toBe(true); expect(report.adminDirsRemoved).toBe(0)
})

it.each([
  'ci-reference',
  'live-backup'
])('rechecks mutable retention pointers after the final scan: %s', async scenario => {
  let domain, candidate, change
  if (scenario === 'ci-reference') {
    domain = 'testflight-ci'; candidate = ci(1)
    change = () => build(99, { status: 'running', workdir: candidate.path })
  } else if (scenario === 'live-backup') {
    domain = 'daemon-releases'
    const backup = release(1), current = release(2), back = live(current, backup)
    candidate = release(99, { recovery: false })
    change = () => { unlinkSync(back); symlinkSync(candidate.bundle, back); old(back) }
  } else {
    domain = 'testflight'
    const builds = Array.from({ length: 8 }, (_, i) => build(i + 1)); latest(builds[1]); candidate = builds[0]
    change = scenario === 'latest-build' ? () => latest(candidate)
      : () => { json(join(candidate.path, 'release.json'), { status: 'running', startedAt: new Date(NOW).toISOString() }); old(candidate.path) }
  }
  let changed = false
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockImplementation(async () => {
    if (!changed) { changed = true; change() }
    return { commands: [], openPaths: [] }
  })
  const report = await prune([domain])
  expect(existsSync(candidate.path)).toBe(true); expect(kept(report, domain)).toContain(candidate.name)
})

// Recency: any deep modification, even during the final checks, keeps the entry.

const ciAdmin = kind => kind === 'owned' ? candidate('testflight-ci') : { meta: nestedAdmin('orphan', join(data, 'testflight-ci/99-1/.git')) }

it('retains the older dependency owner of a release modified during the final scan', async () => {
  const entry = candidate('daemon-releases'), owner = release(98, { recovery: false })
  rmSync(join(entry.source, 'node_modules'), { recursive: true })
  symlinkSync(join(owner.path, 'source/node_modules'), join(entry.source, 'node_modules')); old(data)
  let scans = 0
  deps.scan.mockImplementation(async () => { if (++scans === 2) fresh(entry.file); return { commands: [], openPaths: [] } })
  const report = await prune(['daemon-releases'])
  expect(existsSync(entry.path)).toBe(true); expect(existsSync(owner.path)).toBe(true)
  expect(keptReasons(report, 'daemon-releases', owner.name)).toContain('node-modules-owner')
})

it.skipIf(process.platform !== 'darwin' || !process.env.ATELIER_RETENTION_ELECTRON)('removes a real ASAR tree in the deployed Electron child runtime', () => {
  const electron = process.env.ATELIER_RETENTION_ELECTRON, tree = join(root, 'asar-tree')
  mkdirSync(join(tree, 'electron/dist'), { recursive: true })
  const copyArchive = process.versions.electron ? createRequire(import.meta.url)('original-fs').copyFileSync : copyFileSync
  copyArchive(join(dirname(electron), '../Resources/default_app.asar'), join(tree, 'electron/dist/default_app.asar'))
  const driver = `
    import { lstatSync } from 'node:fs';
    if (!process.versions.electron || !lstatSync(${JSON.stringify(join(tree, 'electron/dist/default_app.asar'))}).isDirectory()) throw new Error('ASAR view must be active before import');
    const { removeEntry } = await import(${JSON.stringify(new URL('../artifact-retention.mjs', import.meta.url).href)});
    console.log(JSON.stringify(removeEntry(${JSON.stringify(tree)})));
  `
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  delete env.ELECTRON_NO_ASAR
  const result = JSON.parse(execFileSync(electron, ['--input-type=module', '--eval', driver], { encoding: 'utf8', env, timeout: 30_000 }))
  expect(result.error).toBeFalsy(); expect(result.bytes).toBeGreaterThan(0)
  expect(existsSync(tree)).toBe(false)
})

it.each([
  ['', ['pyvenv.cfg']],
  ['nested', ['pyvenv.cfg']]
])('preserves ignore proof and tool identity after interrupted content deletion at %s', (nested, markers) => {
  const tree = join(root, 'ignore-tree'), target = join(tree, nested)
  mkdirSync(target, { recursive: true })
  writeFileSync(join(tree, '.gitignore'), '*\n')
  writeFileSync(join(target, '.gitignore'), '*\n')
  for (const marker of markers) { writeFileSync(join(tree, marker), 'tool identity'); writeFileSync(join(target, marker), 'tool identity') }
  writeFileSync(join(target, 'a.bin'), 'first payload')
  writeFileSync(join(target, 'z.bin'), 'remaining payload')
  const partial = removeEntry(tree, entry => {
    if (entry === join(target, 'z.bin')) throw new Error('injected interruption')
    unlinkSync(entry)
  })
  expect(partial.error).toBeTruthy(); expect(existsSync(join(target, 'a.bin'))).toBe(false)
  expect(readFileSync(join(tree, '.gitignore'), 'utf8')).toBe('*\n')
  expect(readFileSync(join(target, '.gitignore'), 'utf8')).toBe('*\n')
  for (const marker of markers) { expect(readFileSync(join(tree, marker), 'utf8')).toBe('tool identity'); expect(readFileSync(join(target, marker), 'utf8')).toBe('tool identity') }
  expect(readFileSync(join(target, 'z.bin'), 'utf8')).toBe('remaining payload')
  expect(removeEntry(tree).error).toBeFalsy(); expect(existsSync(tree)).toBe(false)
})

it.each(formats)('protects conflicting or unverifiable %s worktrees while still collecting empty remnants', async format => {
  const other = formats.find(name => name !== format)
  const rows = ['both', 'missing-pointer', 'backlink', 'lock', 'query', 'dangling', 'link', 'file', 'forward', 'alias-back', 'alias-forward', 'untracked', 'empty', 'absent']
  const builds = Object.fromEntries(rows.map((key, i) => [key, build(i + 1, undefined, { format })]))
  const last = Array.from({ length: 5 }, (_, i) => build(i + 100))
  latest(last[4])
  const external = join(root, 'outside')
  mkdirSync(external)
  writeFileSync(join(external, 'code'), 'safe')
  for (const [key, { path, source }] of Object.entries(builds)) {
    if (key === 'empty') continue
    if (['absent', 'dangling', 'link', 'file'].includes(key)) {
      rmSync(source, { recursive: true })
      if (key === 'file') writeFileSync(source, 'safe')
      if (key === 'link') symlinkSync(external, source)
      if (key === 'dangling') symlinkSync(join(root, 'missing'), source)
      continue
    }
    writeFileSync(join(source, 'code'), 'keep')
    if (key === 'missing-pointer') continue
    const pointer = join(source, '.git')
    const target = key === 'backlink' ? join(builds.lock.source, '.git') : pointer
    const metadata = admin(key, target, { locked: key === 'lock' })
    writeFileSync(pointer, 'gitdir: ' + (key === 'forward' ? join(repo, '.git/worktrees/query') : metadata))
    if (key === 'alias-back') {
      symlinkSync(source, join(root, 'alias'))
      writeFileSync(join(metadata, 'gitdir'), join(root, 'alias/.git'))
    }
    if (key === 'alias-forward') {
      symlinkSync(dirname(metadata), join(root, 'admins'))
      writeFileSync(pointer, 'gitdir: ' + join(root, 'admins', key))
    }
    if (key === 'both') {
      mkdirSync(join(path, other))
      const second = join(path, other, '.git')
      writeFileSync(second, 'gitdir: ' + admin('other', second))
      writeFileSync(join(path, other, 'edits'), 'keep')
    }
  }
  touchAll()
  deps.worktreeStatus.mockImplementation(async source => {
    if (source === builds.query.source) throw new Error('unavailable')
    if (source === builds.untracked.source || source === join(builds.both.path, other)) return '?? edits\n'
    return ''
  })
  const dry = await prune(['testflight'], { dryRun: true })
  const real = await prune(['testflight'])
  expect(dry.domains.testflight.planned.sort()).toEqual(deleted(real, 'testflight'))
  // Worktree status is not consulted: an untracked file or a failing status query no longer keeps a build.
  const deletable = ['query', 'untracked', 'empty', 'absent']
  expect(deleted(real, 'testflight')).toEqual([...deletable.map(key => builds[key]), ...last].map(e => e.name).sort())
  for (const key of rows.filter(key => !deletable.includes(key))) expect(existsSync(builds[key].path)).toBe(true)
  expect(readFileSync(join(builds.both.path, other, 'edits'), 'utf8')).toBe('keep')
  expect(readFileSync(join(external, 'code'), 'utf8')).toBe('safe')
})

// Exercise the real index, stored outside the build tree. No global Git
// identity, signing key, hook or network access is needed.
function trackedCandidate(format) {
  const entry = build(1, undefined, { format })
  latest(Array.from({ length: 5 }, (_, i) => build(i + 2)).at(-1))
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  })
  git(repo, 'init', '-q')
  writeFileSync(join(repo, '.gitignore'), 'ignored.bin\n')
  for (const name of ['a file', 'b file', 'c file']) writeFileSync(join(repo, name), name)
  git(repo, 'add', '.gitignore', 'a file', 'b file', 'c file')
  git(repo, '-c', 'user.name=Example', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  git(repo, 'worktree', 'add', '-q', '--detach', entry.source, 'HEAD')
  const meta = git(entry.source, 'rev-parse', '--absolute-git-dir').trim()
  writeFileSync(join(entry.source, 'ignored.bin'), 'private')
  old(entry.path)
  old(meta)
  delete deps.worktreeStatus
  return { ...entry, meta, git: (...args) => git(entry.source, ...args) }
}

it.each(formats.flatMap(format => ['directory', 'pointer', 'second', 'locked', 'index-lock', 'release-lock', 'stage-ignored'].map(change => [format, change])))('rechecks %s after the last async scan changes %s', async (format, change) => {
  const entry = change === 'stage-ignored' ? trackedCandidate(format) : candidate('testflight', format)
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockImplementationOnce(async () => {
    if (change === 'stage-ignored') {
      entry.git('add', '-f', 'ignored.bin')
      return { commands: [], openPaths: [] }
    }
    if (change === 'directory') {
      renameSync(entry.source, join(root, 'retired'))
      mkdirSync(entry.source)
      renameSync(join(root, 'retired/.git'), join(entry.source, '.git'))
      writeFileSync(join(entry.source, 'edits'), 'keep')
    }
    if (change === 'pointer') writeFileSync(join(entry.meta, 'gitdir'), join(root, 'external/.git'))
    if (change === 'second') mkdirSync(join(entry.path, formats.find(name => name !== format)))
    if (change === 'index-lock') writeFileSync(join(entry.meta, 'index.lock'), 'busy')
    if (change === 'locked') writeFileSync(join(entry.meta, 'locked'), 'busy')
    if (change === 'release-lock') writeFileSync(join(data, 'testflight/release.lock'), 'busy')
    old(entry.path)
    old(entry.meta)
    return { commands: [], openPaths: [] }
  })
  const report = await prune(['testflight'])
  expect(deleted(report, 'testflight')).not.toContain(entry.name)
  expect(existsSync(entry.path)).toBe(true)
  expect(existsSync(entry.meta)).toBe(true)
  if (change === 'stage-ignored') {
    expect(readFileSync(join(entry.source, 'ignored.bin'), 'utf8')).toBe('private')
    expect(entry.git('show', ':ignored.bin')).toBe('private')
  }
  if (change === 'directory') expect(readFileSync(join(entry.source, 'edits'), 'utf8')).toBe('keep')
})

it.each(formats)('finishes its own partial %s deletion on the next run before removing its Git registration', async format => {
  const entry = trackedCandidate(format)
  const tracked = ['a file', 'b file', 'c file'].map(name => join(entry.source, name))
  let removed, remaining
  const report = await prune(['testflight'], {}, { unlink(path) {
    if (tracked.includes(path)) {
      if (removed) { remaining = path; throw new Error('denied') }
      removed = path
    }
    unlinkSync(path)
  } })
  expect(report.domains.testflight.failed).toMatchObject([{ name: entry.name }])
  expect(tracked).toContain(removed)
  expect(existsSync(removed)).toBe(false)
  expect(existsSync(remaining)).toBe(true)
  expect(existsSync(entry.meta)).toBe(true)
  expect(existsSync(join(entry.source, '.git'))).toBe(true)
  expect(existsSync(join(entry.path, 'release.json'))).toBe(true)
  old(entry.path)
  old(entry.meta)
  expect((await prune(['testflight'], { dryRun: true })).domains.testflight.planned).toEqual([entry.name])
  const again = await prune(['testflight'])
  expect(deleted(again, 'testflight')).toEqual([entry.name])
  expect(existsSync(entry.path)).toBe(false)
  expect(existsSync(entry.meta)).toBe(false)
})

it('sweeps only exact, unambiguous TestFlight orphan registrations', async () => {
  const active = newest[0]
  const base = join(data, 'testflight', buildName(10))
  const valid = formats.map(name => admin(name, join(base, name, '.git') + '\n'))
  const invalid = [
    base + '/source.noindex-old/.git', base + '/other/../source/.git',
    base + '/source.noindex/deeper/.git', base + '//source.noindex/.git',
    base + '/source.noindex/.git ', base + '/source.noindex/.git/child',
    base + '-other/source/.git', join(root, 'elsewhere', buildName(1), 'source/.git'),
    join(active.path, 'source.noindex/.git')
  ].map((target, i) => admin('keep' + i, target))
  const report = await prune(['testflight'])
  expect(report.adminDirsRemoved).toBe(2)
  for (const path of valid) expect(existsSync(path)).toBe(false)
  for (const path of invalid) expect(existsSync(path)).toBe(true)
})
