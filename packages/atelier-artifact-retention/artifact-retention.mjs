import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readlinkSync, readFileSync, readdirSync, realpathSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { inspectTestflightSource, isFinalTestflightState, testflightSourceNames } from './lib/testflight-source.mjs'
import { acquireUpdateOwner, releaseUpdateOwner } from './lib/update-owner.mjs'
import { errorText, gb, inside, inUse, lexicalExists, removeEntry, scanProcesses, summaryLine, writeRetentionReport } from './lib/retention-filesystem.mjs'
export { removeEntry, scanProcesses, summaryLine } from './lib/retention-filesystem.mjs'

export const RETENTION = Object.freeze({ rollbackReleases: 5, uploadedBuilds: 5, failedBuildAgeMs: 2 * 86400000, nonFinalBuildAgeMs: 7 * 86400000, ciAgeMs: 2 * 86400000, failedStageAgeMs: 86400000, quietMs: 3600000, maxDeletesPerDomain: 100, maxAdminSweep: 1000 })
export const DOMAINS = Object.freeze(['daemon-releases', 'testflight', 'testflight-ci'])
// cap sync regenerates these paths inside the TestFlight build's own install.
const PRODUCER_GENERATED = { testflight: new Set([' M apps/mobile/ios/App/Podfile', ' M apps/mobile/ios/App/Podfile.lock']) }
const patterns = { 'daemon-releases': /^[0-9a-f]{40}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, testflight: /^\d+-[0-9a-f]{12}$/, 'testflight-ci': /^\d+-\d+$/ }
const run = promisify(execFile)
const missing = error => error?.code === 'ENOENT'
const persist = (data, report) => writeRetentionReport(data, report)
const regularJson = path => { try { if (!lstatSync(path).isFile()) return null; const value = JSON.parse(readFileSync(path, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : null } catch { return null } }
const reason = (keep, name, value) => keep.set(name, [...new Set([...(keep.get(name) || []), value])])
function basePlan(ctx) {
  const keep = new Map()
  for (const entry of ctx.entries) {
    if (entry.worktreeGuard) reason(keep, entry.name, entry.worktreeGuard)
    if (entry.recencyGuard) reason(keep, entry.name, entry.recencyGuard)
    if (inUse(entry, ctx.scan)) reason(keep, entry.name, 'in-use')
    if (entry.modified > ctx.now - RETENTION.quietMs) reason(keep, entry.name, 'recently-modified')
  }
  return keep
}
const finishPlan = (ctx, keep) => ({ keep, delete: ctx.entries.filter(entry => !keep.has(entry.name)).sort((a, b) => a.born - b.born || a.name.localeCompare(b.name)).map(entry => entry.name) })
function retainDependencyOwners(entries, keep) {
  let changed = true
  while (changed) {
    changed = false
    for (const entry of entries) if (keep.has(entry.name) && entry.ownerName && !keep.has(entry.ownerName)) { reason(keep, entry.ownerName, 'node-modules-owner'); changed = true }
  }
}
export function planDaemonReleases(ctx) {
  if (ctx.skipped) return { keep: new Map(), delete: [], skipped: ctx.skipped }
  const keep = basePlan(ctx)
  reason(keep, ctx.liveName, 'live')
  if (ctx.backupName) reason(keep, ctx.backupName, 'live-backup')
  for (const entry of ctx.entries) {
    if (entry.name.slice(0, 40) === ctx.liveCommit) reason(keep, entry.name, 'running-commit')
    if (!entry.recovery && ctx.now - entry.born < RETENTION.failedStageAgeMs) reason(keep, entry.name, 'staging-recent')
  }
  for (const entry of ctx.entries.filter(entry => entry.recovery?.state === 'activated' && !keep.has(entry.name)).sort((a, b) => b.born - a.born || a.name.localeCompare(b.name)).slice(0, RETENTION.rollbackReleases)) reason(keep, entry.name, 'rollback')
  retainDependencyOwners(ctx.entries, keep)
  return finishPlan(ctx, keep)
}
export function planTestflight(ctx) {
  if (ctx.skipped) return { keep: new Map(), delete: [], skipped: ctx.skipped }
  const keep = basePlan(ctx)
  if (ctx.latestName) reason(keep, ctx.latestName, 'latest')
  for (const entry of ctx.entries) {
    if (!entry.state) reason(keep, entry.name, 'record-unknown')
    else if (!isFinalTestflightState(entry.state)) {
      const known = entry.state.status === 'running' || entry.state.status === 'upload-unconfirmed' || (entry.state.status === 'failed' && entry.state.step === 'upload')
      // Root artifacts can expire; commits/<sha>.json remains the retry guard.
      // Use the newest evidence, falling back to mtime for legacy timestamps.
      const time = Math.max(...[Date.parse(entry.state.startedAt), Date.parse(entry.state.finishedAt), entry.modified].filter(Number.isFinite))
      if (!known || !Number.isFinite(time) || ctx.now - time < RETENTION.nonFinalBuildAgeMs) reason(keep, entry.name, 'upload-not-final')
    }
    else if (entry.state.status === 'failed') {
      const time = Date.parse(entry.state.finishedAt || entry.state.startedAt)
      if (!Number.isFinite(time) || ctx.now - time < RETENTION.failedBuildAgeMs) reason(keep, entry.name, 'failed-recent')
    }
  }
  const uploaded = ctx.entries.filter(entry => entry.state?.status === 'uploaded').sort((a, b) => (Number(b.state.build) || parseInt(b.name)) - (Number(a.state.build) || parseInt(a.name)))
  for (const entry of uploaded.slice(0, RETENTION.uploadedBuilds)) reason(keep, entry.name, 'newest-uploaded')
  return finishPlan(ctx, keep)
}
export function planTestflightCi(ctx) {
  if (ctx.skipped) return { keep: new Map(), delete: [], skipped: ctx.skipped }
  const keep = basePlan(ctx)
  for (const entry of ctx.entries) {
    if ((ctx.workdirs || []).some(path => inside(path, entry.path) || inside(path, entry.typedPath))) reason(keep, entry.name, 'job-unfinished')
    if (ctx.now - entry.born < RETENTION.ciAgeMs) reason(keep, entry.name, 'recent')
  }
  return finishPlan(ctx, keep)
}

// Dry runs must not create the update owner's permanent lock/fence. Probe an
// existing descriptor only; an absent lock is advisory-free because no deletion
// follows. An extant legacy owner is always busy.
async function probeUpdateOwner(path) {
  if (lexicalExists(path) && (!lstatSync(path).isSymbolicLink() || readlinkSync(path) !== `${path}.lock`)) return false
  if (!lexicalExists(`${path}.lock`)) return !lexicalExists(path)
  const fd = openSync(`${path}.lock`, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (!fstatSync(fd).isFile()) return false
    try {
      execFileSync('/usr/bin/perl', ['-e', 'use Fcntl qw(:flock); open(my $f, "<&=3") or die $!; exit(flock($f, LOCK_EX | LOCK_NB) ? 0 : 73);'], { stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 3000 })
      return true
    } catch (error) { if (error.status === 73) return false; throw error }
  } finally { closeSync(fd) }
}
async function readHealth() {
  let last
  for (let attempt = 0; attempt < 3; attempt++) {
    try { const response = await fetch(process.env.ATELIER_HEALTH_URL || 'http://127.0.0.1:8787/health', { signal: AbortSignal.timeout(3000) }); if (!response.ok) throw new Error(`Health ${response.status}`); return await response.json() }
    catch (error) { last = error; if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 150)) }
  }
  throw last
}
// Overwriting an existing deep file leaves ancestor mtimes unchanged. Inspect
// every descendant (including symlinks themselves), never its link target. A
// failed/incomplete walk cannot prove a quiet tree and must retain it.
function modificationGuard(path, now) {
  const pending = [path], cutoff = now - RETENTION.quietMs
  try {
    while (pending.length) {
      const current = pending.pop(), stat = lstatSync(current)
      if (!Number.isFinite(stat.mtimeMs)) throw new Error('Unknown modification time')
      if (stat.mtimeMs > cutoff) return 'recently-modified'
      if (stat.isDirectory() && !stat.isSymbolicLink()) for (const name of readdirSync(current)) pending.push(join(current, name))
    }
  } catch { return 'modification-unverified' }
  return null
}
function listEntries(root, typedRoot, domain, now, age) {
  const entries = [], ignored = []
  for (const name of readdirSync(root)) {
    const path = join(root, name), stat = lstatSync(path)
    if (!patterns[domain].test(name) || !stat.isDirectory() || stat.isSymbolicLink()) { ignored.push(name); continue }
    const entry = { name, path, typedPath: join(typedRoot, name), modified: stat.mtimeMs, recencyGuard: modificationGuard(path, now), born: age ? now - age(path) : stat.birthtimeMs || stat.mtimeMs }
    if (domain === 'daemon-releases') entry.recovery = regularJson(join(path, 'recovery.json'))
    if (domain === 'testflight') {
      entry.state = regularJson(join(path, 'release.json'))
      entry.dev = stat.dev
      entry.ino = stat.ino
    }
    entries.push(entry)
  }
  return { entries, ignored }
}
function latestBuild(root) {
  const latest = regularJson(join(root, 'latest.json'))
  return latest && typeof latest.root === 'string' && patterns.testflight.test(basename(latest.root)) ? basename(latest.root) : null
}
function unfinishedWorkdirs(data) {
  const tf = join(data, 'testflight'), records = [], workdirs = []
  if (lexicalExists(tf)) {
    if (!lstatSync(tf).isDirectory()) throw Object.assign(new Error('TestFlight records root is not a directory'), { code: 'WORKDIR_UNKNOWN' })
    for (const name of readdirSync(tf)) {
      const path = join(tf, name)
      if (patterns.testflight.test(name) && lstatSync(path).isDirectory()) records.push(regularJson(join(path, 'release.json')))
    }
    if (lexicalExists(join(tf, 'latest.json'))) records.push(regularJson(join(tf, 'latest.json')))
  }
  // Legacy records predate workdir; running jobs still have ps/lsof protection.
  for (const state of records) if (!isFinalTestflightState(state) && typeof state?.workdir === 'string' && isAbsolute(state.workdir)) {
    workdirs.push(resolve(state.workdir)); try { workdirs.push(realpathSync(state.workdir)) } catch {}
  }
  return workdirs
}
function containing(entries, path) { return entries.find(entry => inside(path, entry.path))?.name }
function liveRelease(repo, entries) {
  const link = join(repo, 'out/daemon/index.cjs')
  if (!lstatSync(join(repo, 'out')).isDirectory() || !lstatSync(join(repo, 'out/daemon')).isDirectory()) return null
  if (!lstatSync(link).isSymbolicLink()) return null
  return containing(entries, realpathSync(link))
}
function resolveBackup(entry, entries) {
  if (typeof entry.recovery?.backup !== 'string' || !isAbsolute(entry.recovery.backup)) throw new Error('Live recovery backup unknown')
  const target = realpathSync(entry.recovery.backup)
  const name = containing(entries, target)
  if (!name && (!lstatSync(entry.recovery.backup).isFile() || dirname(entry.recovery.backup) !== dirname(entry.entryLink))) throw new Error('Live recovery backup outside managed bundles')
  return name
}
function dependencyOwners(entries, root) {
  for (const entry of entries) {
    try {
      // Read-only realpath is needed for ownership; the deletion walk never uses it.
      const source = join(entry.path, 'source')
      if (lexicalExists(source) && !lstatSync(source).isDirectory()) { entry.ownerUnknown = true; continue }
      const target = realpathSync(join(source, 'node_modules'))
      entry.ownerName = containing(entries, target)
      if (inside(target, root) && !entry.ownerName) entry.ownerUnknown = true
    } catch (error) {
      // A missing install in an unfinished staging is expected; a broken alias
      // or inaccessible installed graph cannot prove the retained owners.
      if (!missing(error) || lexicalExists(join(entry.path, 'source/node_modules'))) entry.ownerUnknown = true
    }
  }
}
// Git can record macOS's system spelling of /private/var. No arbitrary
// alias, traversal or normalized path can substitute for either pointer.
function canonicalGitPath(path) {
  return process.platform === 'darwin' && path.startsWith('/var/') ? '/private' + path : path
}
function adminFor(source, domain, common) {
  if (!common) return null
  try {
    if (!lstatSync(source).isDirectory()) return null
    const dotgit = join(source, '.git')
    const file = lstatSync(dotgit)
    if (!file.isFile()) return null
    const raw = readFileSync(dotgit, 'utf8')
    const match = domain === 'testflight' ? /^gitdir: (.+)\n?$/.exec(raw) : /^gitdir: (.+)\s*$/.exec(raw.trim())
    if (!match) return null
    const admin = resolve(source, match[1])
    if (domain === 'testflight' && canonicalGitPath(match[1]) !== join(common, 'worktrees', basename(admin))) return null
    const directory = lstatSync(admin)
    if (!directory.isDirectory() || realpathSync(dirname(admin)) !== join(common, 'worktrees')) return null
    const pointer = join(admin, 'gitdir')
    const reverse = lstatSync(pointer)
    if (!reverse.isFile() || lexicalExists(join(admin, 'locked'))) return null
    const rawBack = readFileSync(pointer, 'utf8')
    const back = domain === 'testflight' ? rawBack.replace(/\n$/, '') : rawBack.trim()
    if (basename(back) !== '.git' || realpathSync(dirname(back)) !== realpathSync(source)) return null
    if (domain === 'testflight' && canonicalGitPath(back) !== dotgit) return null
    if (domain === 'testflight' && lexicalExists(join(admin, 'index.lock'))) return null
    return { admin, back, ids: [file, directory, reverse].map(stat => [stat.dev, stat.ino]) }
  } catch { return null }
}
async function sweepAdmins(common, domain, root, refreshScan, report, deps, log, budget) {
  const admins = join(common, 'worktrees')
  if (!lexicalExists(admins)) return
  if (!lstatSync(admins).isDirectory()) throw new Error('Worktree admin root is not a directory')
  for (const id of readdirSync(admins)) {
    if (report.adminDirsRemoved >= RETENTION.maxAdminSweep || budget.attempted >= RETENTION.maxAdminSweep) break
    const admin = join(admins, id), pointer = join(admin, 'gitdir')
    // Cheap confinement checks avoid a full scan for unrelated metadata. Repeat
    // every check after the async scan, including the pointer and lock.
    const eligible = () => {
      if (domain === 'testflight' && (realpathSync(admins) !== admins || realpathSync(root) !== root)) return false
      const stat = lstatSync(admin)
      if (!stat.isDirectory() || lexicalExists(join(admin, 'locked')) || !lstatSync(pointer).isFile()) return false
      if (domain === 'testflight' && !deps.testflightLockHeld && lexicalExists(join(root, 'release.lock'))) return false
      const raw = readFileSync(pointer, 'utf8')
      const target = domain === 'testflight' ? raw.replace(/\n$/, '') : raw.trim()
      if (!isAbsolute(target) || !inside(resolve(target), root)) return false
      const segments = resolve(target).slice(root.length + 1).split(sep)
      if (!patterns[domain].test(segments[0])) return false
      if (domain === 'testflight') {
        if (target !== resolve(target) || segments.length !== 3 || !testflightSourceNames.includes(segments[1]) || segments[2] !== '.git') return false
      } else if (segments.slice(1).join('/') !== (domain === 'testflight-ci' ? '.git' : 'source/.git')) return false
      if (lexicalExists(target)) return false
      // A partial deletion may already lack .git. Keep registration until the
      // artifact is fully gone. Its absent entry path may still be in ps/lsof.
      const entryPath = join(root, segments[0])
      if (lexicalExists(entryPath)) return false
      if (modificationGuard(admin, deps.now())) return false
      return { entryPath, target, dev: stat.dev, ino: stat.ino }
    }
    try {
      const before = eligible()
      if (!before) continue
      const scan = await refreshScan(), target = eligible()
      if (!target || (domain === 'testflight' && !isDeepStrictEqual(before, target)) || inUse({ path: admin, typedPath: admin }, scan) || inUse({ path: target.entryPath, typedPath: target.entryPath }, scan)) continue
      budget.attempted++
      const removed = removeEntry(admin, deps.unlink); report.freedBytes += removed.bytes
      if (!removed.error) { report.adminDirsRemoved++; log(`deleted orphan admin ${id} ${gb(removed.bytes)}`) } else log(`Admin sweep failed: ${removed.error}`)
    } catch (error) { if (error?.code === 'PROCESS_SCAN_FAILED') throw error; if (!missing(error)) log(`Admin sweep skipped ${id}: ${errorText(error)}`) }
  }
}
// A producer can fail before creating its worktree. An empty remnant can
// also survive interrupted cleanup. Any other content needs Git ownership.
function testflightEvidence(entry, common) {
  try {
    const root = lstatSync(entry.path)
    if (!root.isDirectory() || root.dev !== entry.dev || root.ino !== entry.ino || realpathSync(entry.path) !== entry.path) return null
    const source = inspectTestflightSource(entry.path)
    if (source.kind === 'unsafe') return null
    if (source.kind === 'missing' || !readdirSync(source.path).length) return { source }
    const owner = adminFor(source.path, 'testflight', common)
    if (!owner) return null
    // The final recursive freshness check can take time too. Keep the
    // external index identity stable across status, that walk and deletion.
    const index = lstatSync(join(owner.admin, 'index'), { throwIfNoEntry: false })
    if (index && !index.isFile()) return null
    return { source, owner, index: index && [index.dev, index.ino, index.ctimeMs, index.size] }
  } catch { return null }
}

function verifyTestflight(entry, common) {
  const evidence = testflightEvidence(entry, common)
  if (!evidence || (entry.evidence && !isDeepStrictEqual(entry.evidence, evidence))) {
    entry.worktreeGuard = 'worktree-pointer-unknown'
    return
  }
  entry.evidence = evidence
  if (evidence.owner) return evidence.source.path
}

async function statusLines(source, deps) {
  if (deps.worktreeStatus) {
    const status = await deps.worktreeStatus(source)
    if (typeof status !== 'string') throw new Error('Unknown worktree status')
    return status.split('\n').filter(Boolean)
  }
  // NUL boundaries keep spaces, quotes and newlines in a pathname unambiguous.
  const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', source, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 ** 2, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
  return stdout.split('\0').filter(Boolean)
}

// Bind an exact set of successful unlinks to the worktree and revision. The
// private receipt lives with Git's registration, outside the payload, and is
// collected by the existing orphan sweep. A failed write grants no exception.
function deletionReceipt(entry, paths) {
  const { admin } = entry.evidence.owner
  const head = join(admin, 'HEAD')
  if (!lstatSync(head).isFile()) throw new Error('Unknown worktree revision')
  // A later Git refresh may rewrite the index without changing tracked content.
  const { source, owner } = entry.evidence
  const key = JSON.stringify([entry.dev, entry.ino, source, owner, readFileSync(head, 'utf8'), [...paths].sort()])
  const digest = createHash('sha256').update(key).digest('hex')
  return join(admin, 'atelier-pruned-' + digest)
}

async function removeTestflight(entry, common, deps, log) {
  const deferred = ['release.json', '.git']
  if (!entry.evidence.owner) return removeEntry(entry.path, deps.unlink, deferred)
  const source = entry.evidence.source.path
  const unlinked = new Set(entry.priorDeletions)
  const result = removeEntry(entry.path, path => {
    (deps.unlink ?? unlinkSync)(path)
    if (inside(path, source)) unlinked.add(path.slice(source.length + 1))
  }, deferred)
  if (result.error && unlinked.size && verifyTestflight(entry, common)) {
    try {
      const lines = await statusLines(source, deps)
      const deleted = lines.filter(line => line.startsWith(' D ')).map(line => line.slice(3))
      if (deleted.length && deleted.every(path => unlinked.has(path)) && verifyTestflight(entry, common)) {
        writeFileSync(deletionReceipt(entry, deleted), 'v1', { flag: 'wx', mode: 0o600 })
      }
    } catch (error) { if (error.code !== 'EEXIST') log('Partial cleanup evidence unavailable: ' + errorText(error)) }
  }
  return result
}

async function guardWorktrees(entries, domain, common, deps) {
  for (const entry of entries) {
    let source
    if (domain === 'testflight') {
      source = verifyTestflight(entry, common)
      if (!source) continue
    } else {
      source = domain === 'testflight-ci' ? entry.path : join(entry.path, 'source')
      if (!lexicalExists(source) || !lstatSync(source).isDirectory() || !lexicalExists(join(source, '.git'))) continue
      if (!adminFor(source, domain, common)) { entry.worktreeGuard = 'worktree-pointer-unknown'; continue }
    }
    try {
      entry.priorDeletions = undefined
      const lines = (await statusLines(source, deps)).filter(line => !PRODUCER_GENERATED[domain]?.has(line))
      if (!lines.length) continue
      if (domain === 'testflight' && lines.every(line => line.startsWith(' D ')) && verifyTestflight(entry, common)) {
        const deleted = lines.map(line => line.slice(3))
        const receipt = deletionReceipt(entry, deleted)
        if (lstatSync(receipt, { throwIfNoEntry: false })?.isFile() && readFileSync(receipt, 'utf8') === 'v1') {
          entry.priorDeletions = deleted
          continue
        }
      }
      entry.worktreeGuard = 'worktree-dirty'
    } catch { entry.worktreeGuard = 'worktree-status-unknown' }
  }
}
/** Never throws. Failures are reported per domain or entry. Dependencies keep
 * policy tests hermetic, including the age override for unsettable birthtime. */
export async function pruneArtifacts(options, injected = {}) {
  const report = { at: new Date().toISOString(), dryRun: !!options?.dryRun, availableBefore: 0, availableAfter: 0, freedBytes: 0, domains: {}, backupLinksRemoved: 0, backupLinkNames: [], adminDirsRemoved: 0 }
  let data, repo, owner
  const log = line => { try { (injected.log || (line => console.error(`[artifact-retention] ${line}`)))(line) } catch {} }
  const deps = { now: Date.now, scan: scanProcesses, selfPaths: () => ({ commands: [process.argv.join(' ')], openPaths: [process.cwd()] }), health: readHealth, statfs: statfsSync, ...injected }
  try {
    data = realpathSync(options.data); repo = realpathSync(options.repo)
    const now = deps.now(); report.at = new Date(now).toISOString()
    if (lexicalExists(join(data, 'artifact-retention/disabled'))) { report.disabled = true; return report }
    const available = () => { const stat = deps.statfs(data); return Number(stat.bavail) * Number(stat.bsize) }
    report.availableBefore = available()
    const domains = [...new Set(options.domains || DOMAINS)]
    if (!domains.every(domain => DOMAINS.includes(domain))) throw new Error('Unknown retention domain')
    const roots = {}, listings = {}
    for (const domain of domains) {
      const result = report.domains[domain] = { status: 'skipped', kept: [], deleted: [], failed: [], ignored: [], deferred: 0 }
      const typed = join(options.data, domain)
      try {
        if (!lstatSync(typed).isDirectory()) { result.reason = 'root-not-directory'; continue }
        roots[domain] = realpathSync(typed)
        listings[domain] = listEntries(roots[domain], resolve(typed), domain, now, deps.age)
        result.ignored = listings[domain].ignored
      } catch (error) { result.reason = missing(error) ? 'absent' : 'listing-failed'; log(`${domain}: ${errorText(error)}`) }
    }
    let scan
    const refreshScan = async () => {
      try {
        const observed = await deps.scan(), own = deps.selfPaths()
        if (![observed.commands, observed.openPaths, own.commands, own.openPaths].every(paths => Array.isArray(paths) && paths.every(path => typeof path === 'string'))) throw new Error('Invalid process scan')
        // Include the observer's real descriptors too. No PID-wide exclusion:
        // TestFlight may hold files in another otherwise disposable build.
        scan = { commands: [...observed.commands, ...own.commands], openPaths: [...observed.openPaths, ...own.openPaths] }
        return scan
      } catch (error) { throw Object.assign(new Error(`Process scan failed: ${errorText(error)}`), { code: 'PROCESS_SCAN_FAILED' }) }
    }
    try { await refreshScan() }
    catch (error) { for (const result of Object.values(report.domains)) result.reason = 'process-scan-failed'; throw error }
    let common
    try { common = realpathSync(await (deps.gitCommonDir ? deps.gitCommonDir() : run('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', timeout: 15000 }).then(result => result.stdout.trim()))) }
    catch (error) { log(`Worktree admin scan skipped: ${errorText(error)}`) }
    const sweepBudget = { attempted: 0 }
    const base = domain => ({ ...listings[domain], scan, now })
    for (const domain of domains) {
      const result = report.domains[domain]
      if (!listings[domain]) continue
      let plan, verifiedLiveCommit
      try {
        if (domain === 'daemon-releases') {
          if (!options.ownerHeld) {
            if (options.dryRun && !deps.acquireOwner) {
              if (!await (deps.probeOwner || probeUpdateOwner)(join(data, 'daemon-update-owner'))) { result.reason = 'updater-busy'; continue }
            } else {
              owner = await (deps.acquireOwner ? deps.acquireOwner() : acquireUpdateOwner(join(data, 'daemon-update-owner'), { wait: false }))
              if (!owner) { result.reason = 'updater-busy'; continue }
            }
          }
          const entries = listings[domain].entries
          await guardWorktrees(entries, domain, common, deps)
          let liveName
          try { liveName = liveRelease(repo, entries) } catch {}
          if (!liveName) { result.reason = 'live-release-unknown'; continue }
          let liveCommit = options.liveCommit
          try { liveCommit ||= (await deps.health()).bundleCommit } catch {}
          if (!/^[0-9a-f]{40}$/.test(liveCommit || '') || !entries.some(entry => entry.name.startsWith(liveCommit + '-'))) { result.reason = 'live-daemon-unverified'; continue }
          verifiedLiveCommit = liveCommit
          const live = entries.find(entry => entry.name === liveName)
          let backupName
          try { live.entryLink = join(repo, 'out/daemon/index.cjs'); backupName = resolveBackup(live, entries) }
          catch { result.reason = 'live-recovery-unknown'; continue }
          dependencyOwners(entries, roots[domain])
          plan = planDaemonReleases({ ...base(domain), liveName, liveCommit, backupName })
          if (entries.some(entry => plan.keep.has(entry.name) && entry.ownerUnknown)) { result.reason = 'dependency-owner-unknown'; continue }
        } else if (domain === 'testflight') {
          if (!options.testflightLockHeld && lexicalExists(join(roots[domain], 'release.lock'))) { result.reason = 'release-running'; continue }
          const latestName = latestBuild(roots[domain])
          if (!latestName) { result.reason = 'latest-unknown'; continue }
          await guardWorktrees(listings[domain].entries, domain, common, deps)
          for (const entry of listings[domain].entries) verifyTestflight(entry, common)
          plan = planTestflight({ ...base(domain), latestName })
        } else {
          await guardWorktrees(listings[domain].entries, domain, common, deps)
          plan = planTestflightCi({ ...base(domain), workdirs: unfinishedWorkdirs(data) })
        }
        result.status = 'pruned'; delete result.reason
        result.kept = [...plan.keep].map(([name, reasons]) => ({ name, reasons }))
        const names = plan.delete.slice(0, RETENTION.maxDeletesPerDomain)
        result.deferred = Math.max(0, plan.delete.length - names.length)
        if (options.dryRun) { result.planned = names; continue }
        for (const name of names) {
          const entry = listings[domain].entries.find(entry => entry.name === name)
          // Git status and scans both yield. Finish them before the final
          // synchronous validation and deletion, never reuse the initial scan.
          if (domain !== 'testflight') await guardWorktrees([entry], domain, common, deps)
          await refreshScan()
          // Staging an ignored file changes only the external Git index.
          if (domain === 'testflight') await guardWorktrees([entry], domain, common, deps)
          const freshEntries = listEntries(roots[domain], resolve(options.data, domain), domain, deps.now(), deps.age).entries
          const fresh = freshEntries.find(item => item.name === name)
          if (!fresh) continue
          if (entry.worktreeGuard) reason(plan.keep, name, entry.worktreeGuard)
          const ctx = { entries: freshEntries, scan, now: deps.now() }
          let freshPlan
          if (domain === 'daemon-releases') {
            let liveName, backupName
            try { liveName = liveRelease(repo, freshEntries) } catch {}
            if (!liveName || names.includes(liveName)) { result.status = 'skipped'; result.reason = 'live-changed'; break }
            try { const live = freshEntries.find(item => item.name === liveName); live.entryLink = join(repo, 'out/daemon/index.cjs'); backupName = resolveBackup(live, freshEntries) }
            catch { result.status = 'skipped'; result.reason = 'live-recovery-unknown'; break }
            dependencyOwners(freshEntries, roots[domain])
            freshPlan = planDaemonReleases({ ...ctx, liveName, backupName, liveCommit: verifiedLiveCommit })
          } else if (domain === 'testflight') {
            const latestName = latestBuild(roots[domain])
            if (!latestName) { result.status = 'skipped'; result.reason = 'latest-unknown'; break }
            freshPlan = planTestflight({ ...ctx, latestName })
          } else freshPlan = planTestflightCi({ ...ctx, workdirs: unfinishedWorkdirs(data) })
          // Protection only grows during a run. Reuse the pure planners for
          // mutable records as well as handles; owners of earlier kept entries
          // must survive even when that handle has since closed.
          for (const [keptName, reasons] of freshPlan.keep) for (const value of reasons) reason(plan.keep, keptName, value)
          // The listing may walk other large entries before returning. Confirm
          // this candidate again after planning, adjacent to its deletion.
          const recencyGuard = modificationGuard(entry.path, deps.now())
          if (recencyGuard) reason(plan.keep, name, recencyGuard)
          if (domain === 'daemon-releases') {
            retainDependencyOwners(freshEntries, plan.keep)
            if (freshEntries.some(item => plan.keep.has(item.name) && item.ownerUnknown)) { result.status = 'skipped'; result.reason = 'dependency-owner-unknown'; break }
          }
          if (domain === 'testflight') {
            verifyTestflight(entry, common)
            if (entry.worktreeGuard) reason(plan.keep, name, entry.worktreeGuard)
          }
          result.kept = [...plan.keep].map(([name, reasons]) => ({ name, reasons }))
          if (plan.keep.has(name)) continue
          if (domain === 'testflight' && !options.testflightLockHeld && lexicalExists(join(roots[domain], 'release.lock'))) { result.status = 'skipped'; result.reason = 'release-running'; break }
          // Keep the release record and Git pointer until their payloads
          // are gone so a partial run can be evaluated again after quiet.
          const removed = domain === 'testflight'
            ? await removeTestflight(entry, common, deps, log)
            : removeEntry(entry.path, deps.unlink)
          report.freedBytes += removed.bytes
          if (removed.error) { result.failed.push({ name, error: removed.error, bytes: removed.bytes }); log(`Failed ${domain}/${name}: ${removed.error}`); continue }
          result.deleted.push({ name, bytes: removed.bytes }); log(`deleted ${domain}/${name} ${gb(removed.bytes)}`)
        }
        if (result.status === 'pruned' && domain === 'daemon-releases') {
          const out = join(repo, 'out/daemon')
          for (const name of readdirSync(out)) if (/^index\.cjs\.previous-[0-9a-f-]{36}$/.test(name)) {
            const path = join(out, name)
            try {
              const before = lstatSync(path)
              if (!before.isSymbolicLink() || before.mtimeMs > deps.now() - RETENTION.quietMs || existsSync(path)) continue
            } catch { continue }
            await refreshScan()
            try { const stat = lstatSync(path); if (stat.isSymbolicLink() && stat.mtimeMs <= deps.now() - RETENTION.quietMs && !inUse({ path, typedPath: path }, scan) && !existsSync(path)) { unlinkSync(path); report.backupLinksRemoved++; report.backupLinkNames.push(name); log(`deleted dangling backup ${name}`) } } catch (error) { log(`Backup cleanup skipped: ${errorText(error)}`) }
          }
        }
        // Sweep only verified domains, while their owning lock is still held.
        if (common && result.status === 'pruned') {
          if (domain !== 'testflight' || options.testflightLockHeld || !lexicalExists(join(roots[domain], 'release.lock'))) {
            try { await sweepAdmins(common, domain, roots[domain], refreshScan, report, { ...deps, testflightLockHeld: options.testflightLockHeld }, log, sweepBudget) }
            catch (error) { if (error?.code === 'PROCESS_SCAN_FAILED') throw error; log(`Admin sweep skipped: ${errorText(error)}`) }
          }
        }
      } catch (error) { result.status = 'skipped'; result.reason = error?.code === 'PROCESS_SCAN_FAILED' ? 'process-scan-failed' : error?.code === 'WORKDIR_UNKNOWN' ? 'unfinished-workdir-unknown' : 'domain-failed'; log(`${domain}: ${errorText(error)}`) }
      finally {
        if (domain === 'daemon-releases' && owner) { try { if (deps.releaseOwner) deps.releaseOwner(owner); else releaseUpdateOwner(join(data, 'daemon-update-owner'), owner) } catch (error) { log(`Owner release failed: ${errorText(error)}`) }; owner = null }
      }
    }
    report.availableAfter = available()
  } catch (error) { report.error = errorText(error); log(report.error) }
  finally {
    if (data && !report.disabled) try { const stat = deps.statfs(data); report.availableAfter = Number(stat.bavail) * Number(stat.bsize) } catch (error) { log(`Final space sample failed: ${errorText(error)}`) }
    if (!options?.dryRun && data && !report.disabled) try { persist(data, report) } catch (error) { log(`Report write failed: ${errorText(error)}`) }
    log(summaryLine(report))
  }
  return report
}
