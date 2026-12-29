#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { accessSync, appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statfsSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { errorText, lexicalExists, removeEntry, scanProcesses, summaryLine, writeRetentionReport } from './retention-primitives.mjs'
import { createB2Client, encodeManifest, loadB2Config, locateZstd, scanManifest, uploadArchive } from './b2-archive.mjs'

const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
/** The name archives of this host go under and are recorded with: `--host-label`, else the machine's hostname. */
export function defaultHostLabel() {
  const label = hostname().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '')
  return LABEL.test(label) ? label : 'host'
}
export const LOCK_PERL = "use Fcntl qw(:flock); use Errno qw(EAGAIN EWOULDBLOCK); open(my $lock, '+<&=3') or die $!; unless (flock($lock, LOCK_EX | LOCK_NB)) { exit 73 if $! == EAGAIN || $! == EWOULDBLOCK; die $!; }"
const missing = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
const freeBytes = (statfs, data) => { const stat = statfs(data); return Number(stat.bavail) * Number(stat.bsize) }
const stampOf = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

function writePrivate(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' })
  renameSync(temp, path)
}
const removeFile = path => { try { unlinkSync(path) } catch (error) { if (!missing(error)) throw error } }

/** A Windows run lock older than this belongs to a run that cannot still be going. */
export const STALE_LOCK_MS = 6 * 3600_000
/**
 * Exclusive run lock. flock belongs to this process's open file description,
 * so a crash releases it and a stale lock file never blocks a later run.
 * Windows has no perl flock: there the lock is a file only one process can
 * create, holding its pid and start time (windowsRunLock).
 */
export function acquireRunLock(path, { platform = process.platform, exec = execFileSync, kill = process.kill.bind(process), now = Date.now, pid = process.pid } = {}) {
  if (platform === 'win32') return windowsRunLock(path, { kill, now, pid })
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Run lock must be a regular file')
    exec('/usr/bin/perl', ['-e', LOCK_PERL], { stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 5000 })
  } catch (error) { closeSync(fd); if (error.status === 73) return null; throw error }
  return { release: () => closeSync(fd) }
}
/**
 * A crash leaves the file behind, so a holder whose pid is gone, or which
 * started more than STALE_LOCK_MS ago, is moved aside to `.stale-<ms>` and the
 * lock is tried once more. A file without readable contents (a crash between
 * create and write) counts from its modification time and has no pid.
 */
function windowsRunLock(path, { kill, now, pid }) {
  const read = file => { try { return readFileSync(file, 'utf8') } catch (error) { if (missing(error)) return null; throw error } }
  // Whether the holder `text` records can no longer be running.
  const stale = text => {
    let holder = null, startedAt
    try { holder = JSON.parse(text) } catch {}
    try { startedAt = Number.isFinite(holder?.startedAt) ? holder.startedAt : lstatSync(path).mtimeMs } catch { return false }
    if (now() - startedAt > STALE_LOCK_MS) return true
    if (!Number.isSafeInteger(holder?.pid) || holder.pid <= 0) return false
    try { kill(holder.pid, 0); return false } catch (error) { return error?.code === 'ESRCH' }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd
    try { fd = openSync(path, 'wx', 0o600) } catch (error) {
      if (error?.code !== 'EEXIST' || attempt) { if (error?.code === 'EEXIST') return null; throw error }
      const text = read(path)
      if (text !== null) {
        if (!stale(text)) return null
        const aside = `${path}.stale-${now()}`
        try { renameSync(path, aside) } catch (error) { if (!missing(error)) throw error; continue }
        // Another run reclaimed it first and now holds a fresh lock under
        // this name: that run keeps going and this one stops.
        if (read(aside) !== text) return null
      }
      continue
    }
    try { writeSync(fd, JSON.stringify({ pid, startedAt: now() })) }
    catch (error) { closeSync(fd); removeFile(path); throw error }
    closeSync(fd)
    // Also unlinked when the process exits without reaching release.
    const release = () => { process.off('exit', release); removeFile(path) }
    process.once('exit', release)
    return { release }
  }
  return null
}

/** Asks the daemon that launched this run for fresh references over IPC. */
export function requestRefs(domain, timeoutMs = 60_000) {
  if (typeof process.send !== 'function') return Promise.reject(new Error('No reference source'))
  const id = randomUUID()
  return new Promise((resolvePromise, reject) => {
    const finish = () => { clearTimeout(timer); process.off('message', onMessage) }
    const onMessage = message => {
      if (message?.type !== `${domain}-refs` || message.id !== id) return
      finish(); if (message.error) reject(new Error(String(message.error))); else resolvePromise(message.refs)
    }
    const timer = setTimeout(() => { finish(); reject(new Error('Reference refresh timed out')) }, timeoutMs)
    process.on('message', onMessage)
    process.send({ type: `${domain}-refs-request`, id })
  })
}

/** Homes are host configuration; fetch them before the synchronous local read. */
export function requestHomes(domain, timeoutMs = 60_000) {
  if (typeof process.send !== 'function') return Promise.reject(new Error('No homes source'))
  const id = randomUUID()
  return new Promise((resolvePromise, reject) => {
    const finish = () => { clearTimeout(timer); process.off('message', onMessage) }
    const onMessage = message => {
      if (message?.type !== `${domain}-homes` || message.id !== id) return
      finish(); if (message.error) reject(new Error(String(message.error))); else resolvePromise(message.homes)
    }
    const timer = setTimeout(() => { finish(); reject(new Error('Homes request timed out')) }, timeoutMs)
    process.on('message', onMessage)
    // A daemon restart can close IPC before send or while its callback is pending.
    try { process.send({ type: `${domain}-homes-request`, id }, error => { if (error) { finish(); reject(error) } }) }
    catch (error) { finish(); reject(error) }
  })
}

export function openRefsSource(domain, { module, database, dataDir }) {
  if (typeof module !== 'string' || !isAbsolute(module) || !module.endsWith('.cjs')) throw new Error('Reference source must be a regular .cjs file')
  const sourceStat = lstatSync(module)
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) throw new Error('Reference source must be a regular .cjs file')
  if (typeof database !== 'string' || !isAbsolute(database)) throw new Error('Reference database must be the data directory database')
  const databaseStat = lstatSync(database)
  if (!databaseStat.isFile() || databaseStat.isSymbolicLink() || realpathSync(dirname(database)) !== dataDir) throw new Error('Reference database must be the data directory database')
  const source = createRequire(import.meta.url)(module)
  if (typeof source?.openArchiveRefs !== 'function') throw new Error('Reference source must export openArchiveRefs')
  const reader = source.openArchiveRefs(domain, { database, dataDir })
  if (typeof reader?.read !== 'function' || typeof reader?.close !== 'function') {
    if (typeof reader?.close === 'function') reader.close()
    throw new Error('Reference reader must provide read and close')
  }
  return reader
}

/**
 * A run was killed after its upload was accepted. The journal lists every
 * member with its object; the deletion log says which deletions started and
 * which finished. A member logged deleted, or gone entirely, was reclaimed; one
 * whose deletion started but which still exists is partial: its full copy is
 * in this object, and only what it reclaimed is unknown, so it adds no freed
 * bytes. Both go to the history under that prefix so they stay findable;
 * whatever is still present goes through the full policy again in this run.
 */
function recordInterruptedDeletions(spec, data, root, previous, deletions) {
  const deleted = new Map(), started = new Set()
  try {
    for (const line of readFileSync(deletions, 'utf8').split('\n')) {
      try {
        const value = JSON.parse(line)
        if (typeof value?.name !== 'string') continue
        if (value.state === 'deleting') started.add(value.name)
        else if (Number.isSafeInteger(value.bytes)) deleted.set(value.name, value.bytes)
      } catch {}
    }
  } catch (error) { if (!missing(error)) throw error }
  const members = Array.isArray(previous.members) ? previous.members.filter(member => typeof member?.name === 'string' && Number.isSafeInteger(member.bytes)) : []
  const archived = [], partial = []
  for (const { name, bytes } of members) {
    if (deleted.has(name) || !lexicalExists(join(root, name))) archived.push({ name, bytes: deleted.get(name) ?? bytes, object: previous.objectName })
    else if (started.has(name)) partial.push({ name, bytes, object: previous.objectName })
  }
  const result = { status: 'archived', reason: 'recovered-after-interruption', deleted: archived, deletedCount: archived.length, partial, kept: [], planned: [], failed: [], archive: null }
  writeRetentionReport(data, { at: typeof previous.startedAt === 'string' ? previous.startedAt : new Date().toISOString(), dryRun: false, availableBefore: 0, availableAfter: 0,
    freedBytes: archived.reduce((sum, entry) => sum + entry.bytes, 0), domains: { [spec.domain]: result } }, { latestName: spec.latestName, domainTag: spec.domain,
    extra: { archive: { prefix: previous.prefix, objectName: previous.objectName, bytes: previous.bytes, sha256: previous.sha256 }, archived: archived.map(({ name, bytes }) => ({ name, bytes })),
      partial: partial.map(({ name, bytes }) => ({ name, bytes })), recovered: true } })
  return { archived: archived.length, partial: partial.length }
}

/** Never throws. Sources are deleted only after B2 accepted the archive and a
 * fresh scan still matches the uploaded manifest. Dependencies keep tests off
 * the network and the real process table. */
export async function runArchiveJob(spec, options, injected = {}) {
  const result = { status: 'skipped', entries: 0, kept: [], keptReasons: {}, planned: [], deleted: [], partial: [], failed: [], deferred: 0, archive: null }
  const report = { at: new Date().toISOString(), dryRun: !!options?.dryRun, availableBefore: 0, availableAfter: 0, freedBytes: 0, domains: { [spec.domain]: result } }
  const deps = { now: Date.now, scan: scanProcesses, refreshRefs: () => requestRefs(spec.domain), openRefsSource, requestHomes: () => requestHomes(spec.domain), statfs: statfsSync, removeEntry, uploadArchive, scanManifest, lock: acquireRunLock, loadConfig: loadB2Config, client: null, platform: process.platform, zstd: undefined, locateZstd, ...injected }
  const log = line => { try { (injected.log || (line => console.error(`[artifact-retention] ${spec.domain}: ${line}`)))(line) } catch {} }
  let context, data, lock, journal, deletions, reader, uploaded = false, keptCount = 0
  const hostLabel = typeof options?.hostLabel === 'string' && LABEL.test(options.hostLabel) ? options.hostLabel : defaultHostLabel()
  const keep = (name, reason) => {
    keptCount++; result.keptReasons[reason] = (result.keptReasons[reason] || 0) + 1
    if (result.kept.length < spec.caps.maxReported) result.kept.push({ name, reason })
  }
  try {
    data = realpathSync(options.data)
    const started = deps.now(); report.at = new Date(started).toISOString()
    const retention = join(data, 'artifact-retention')
    if (spec.disableNames.some(name => lexicalExists(join(retention, name)))) { report.disabled = true; return report }
    let refs = options.refs
    try {
      if (!refs && options.refsSource) {
        reader = deps.openRefsSource(spec.domain, { ...options.refsSource, dataDir: data })
        const preparedRefs = spec.prepareLocalRefs ? await spec.prepareLocalRefs({ deps }) : undefined
        refs = spec.localRefs({ reader, deps, data, preparedRefs })
      } else if (!refs) {
        const stat = lstatSync(options.refsFile)
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Refs file must be regular')
        refs = JSON.parse(readFileSync(options.refsFile, 'utf8'))
      }
    } catch (error) { result.reason = 'refs-invalid'; log(`reference source failed: ${errorText(error)}`); return report }
    const invalid = spec.validateRefs(refs, data, started)
    if (invalid) { result.reason = invalid; return report }
    const prepared = spec.prepare({ options, deps, refs, report, result })
    if (!prepared) return report
    const { root, typedRoot } = prepared
    context = { options, deps, refs, report, result, root, typedRoot, started, keep, prepared }
    report.availableBefore = report.availableAfter = freeBytes(deps.statfs, data)

    // Await only preparation (local) or the original IPC promise. Reading and
    // validating the answer stays in the caller's synchronous deletion section.
    function freshRefs() {
      return {
        ready: reader ? spec.prepareLocalRefs?.({ deps }) : deps.refreshRefs(),
        read(answer) {
          const fresh = reader ? spec.localRefs({ reader, deps, data, preparedRefs: answer }) : answer
          if (spec.validateRefs(fresh, data, deps.now())) throw new Error('Invalid refreshed references')
          return fresh
        }
      }
    }
    let client, config, archiveBlocked
    if (!options.dryRun) {
      mkdirSync(retention, { recursive: true, mode: 0o700 })
      if (!lstatSync(retention).isDirectory()) throw new Error('Report directory is not a directory')
      lock = deps.lock(join(retention, spec.lockName), { platform: deps.platform })
      if (!lock) { result.reason = 'already-running'; return report }
      // Found after the references were checked and before any source is touched.
      deps.zstd ??= deps.locateZstd({ preferred: spec.caps.zstd, platform: deps.platform })
      try { accessSync(deps.zstd, constants.X_OK) } catch { archiveBlocked = 'zstd-missing' }
      if (!archiveBlocked) try { config = deps.loadConfig(); client = deps.client || createB2Client() } catch (error) { archiveBlocked = 'b2-config-invalid'; log(errorText(error)) }
      // Windows has no ps/lsof process scan yet, and the prune needs one: a
      // blocked archive reports its own reason there instead of process-scan-failed.
      if (archiveBlocked && (!spec.prune || deps.platform === 'win32')) { result.reason = archiveBlocked; return report }
      if (!archiveBlocked) {
        // An earlier run stopped mid-upload or mid-delete. Its sources that still
        // exist are archived again under a new prefix; an unfinished large file
        // is canceled so it stops costing storage.
        journal = join(retention, spec.journalName); deletions = join(retention, spec.deletionsName)
        if (lexicalExists(journal)) {
          let previous = null
          try { previous = JSON.parse(readFileSync(journal, 'utf8')) } catch {}
          result.recovered = { state: previous?.state ?? 'unknown', prefix: previous?.prefix ?? null }
          if (previous?.state === 'uploading' && typeof previous.fileId === 'string') {
            try { await client.cancelLargeFile(previous.fileId); result.recovered.canceled = true }
            catch (error) { result.recovered.canceled = false; log(`cancel of unfinished upload failed: ${errorText(error)}`) }
          }
          if (previous?.state === 'uploaded') Object.assign(result.recovered, recordInterruptedDeletions(spec, data, root, previous, deletions))
          removeFile(journal)
        }
        removeFile(deletions)
      }
    }

    let scan
    const refreshScan = async () => {
      const value = await deps.scan()
      if (!value || ![value.commands, value.openPaths].every(list => Array.isArray(list) && list.every(path => typeof path === 'string'))) throw new Error('Invalid process scan')
      scan = value
    }
    try { await refreshScan() } catch { result.reason = 'process-scan-failed'; return report }
    const entryPaths = name => ({ path: join(root, name), typedPath: resolve(typedRoot, name) })

    if (spec.prune && !spec.pruneDisableNames.some(name => lexicalExists(join(retention, name))))
      await spec.prune({ ...context, scan, entryPaths, refreshScan, getScan: () => scan, freshRefs })
    if (archiveBlocked) { result.reason = archiveBlocked; return report }

    const candidates = spec.collect({ ...context, scan, entryPaths })
    candidates.sort((a, b) => a.newest - b.newest || a.name.localeCompare(b.name))
    const batch = []
    let batchBytes = 0
    for (const entry of candidates) {
      if (batch.length >= spec.caps.maxEntries) { result.deferred++; continue }
      if (entry.bytes > spec.caps.maxBatchBytes) { keep(entry.name, 'too-large'); continue }
      if (batchBytes + entry.bytes > spec.caps.maxBatchBytes) { result.deferred++; continue }
      batch.push(entry); batchBytes += entry.bytes
    }
    result.status = 'archived'
    if (options.dryRun) { result.planned = batch.map(entry => entry.name); result.plannedBytes = batchBytes; return report }
    if (!batch.length) return report

    const members = batch.map(entry => entry.name)
    const manifest = deps.scanManifest(root, members)
    const prefix = `${spec.prefixFor(options, config, hostLabel)}/${stampOf(started)}`
    writePrivate(journal, { state: 'uploading', prefix, startedAt: report.at, pid: process.pid })
    let completion
    try {
      completion = await deps.uploadArchive({ root, members, manifest: encodeManifest(manifest), prefix, bucketId: config.bucketId, host: config.host || hostLabel, client, zstd: deps.zstd, platform: deps.platform, now: deps.now,
        beforeProduce: () => spec.beforeProduce?.({ ...context, members, manifest }),
        onLargeFile: fileId => writePrivate(journal, { state: 'uploading', prefix, fileId, startedAt: report.at, pid: process.pid }) })
    } catch (error) {
      // uploadArchive already canceled its unfinished large file; every
      // source stays until a later run uploads it successfully.
      removeFile(journal)
      result.status = 'failed'; result.reason = 'upload-failed'; result.error = report.error = errorText(error)
      for (const name of members) keep(name, 'upload-failed')
      log(`upload failed: ${result.error}`)
      return report
    }
    // Members, sizes and the object are durable before the first deletion,
    // and each deletion is logged when it starts and when it finishes, so a
    // run killed mid-delete, even inside a directory, still reaches the history
    // (recordInterruptedDeletions).
    writePrivate(journal, { state: 'uploaded', prefix, bucket: config.bucketName, objectName: completion.objectName, fileId: completion.fileId, bytes: completion.bytes, sha256: completion.sha256,
      startedAt: report.at, pid: process.pid, members: batch.map(({ name, bytes }) => ({ name, bytes })) })
    uploaded = true
    result.archive = { bucket: config.bucketName, prefix, objectName: completion.objectName, fileId: completion.fileId, bytes: completion.bytes, sha256: completion.sha256,
      manifestSha256: completion.manifestSha256, members: members.length, sourceBytes: batchBytes, uploadAccepted: true, readbackVerified: false }
    log(`archived ${members.length} entries to ${completion.objectName} (${(completion.bytes / 1024 ** 3).toFixed(2)} GB)`)

    const lines = new Map(members.map(name => [name, []]))
    for (const entry of manifest) lines.get(spec.manifestMember(entry.path)).push(JSON.stringify(entry))
    const size = new Map(batch.map(({ name, bytes }) => [name, bytes]))
    const chunks = spec.chunks(members)
    for (const [index, chunk] of chunks.entries()) {
      try { await refreshScan() }
      catch { result.reason = 'process-scan-failed'; for (const rest of chunks.slice(index).flat()) keep(rest, 'process-scan-failed'); break }
      const unchanged = []
      for (const name of chunk) {
        const before = spec.beforeManifest?.({ ...context, name, scan, entryPaths })
        if (before) { keep(name, before); continue }
        let current
        try { current = deps.scanManifest(root, [name]).map(entry => JSON.stringify(entry)) } catch { current = null }
        const expected = lines.get(name)
        if (!current || current.length !== expected.length || current.some((line, i) => line !== expected[i])) { keep(name, 'changed-after-manifest'); continue }
        unchanged.push(name)
      }
      if (!unchanged.length) continue
      let fresh
      try {
        const refresh = freshRefs()
        fresh = refresh.read(await refresh.ready)
      } catch (error) {
        result.reason = 'refs-refresh-failed'; log(`reference refresh failed: ${errorText(error)}`)
        for (const rest of [...unchanged, ...chunks.slice(index + 1).flat()]) keep(rest, 'refs-refresh-failed')
        break
      }
      // No await after this reference answer until every member in the chunk
      // has been rechecked and synchronously deleted or kept. Local preparation
      // is awaited before the synchronous read, never after it (even a microtask).
      for (const name of unchanged) {
        const reason = spec.recheck({ ...context, name, scan, refs: fresh, entryPaths, expected: lines.get(name) })
        if (reason) { keep(name, reason); continue }
        appendFileSync(deletions, JSON.stringify({ name, bytes: size.get(name), state: 'deleting' }) + '\n', { mode: 0o600 })
        let removed
        try { removed = deps.removeEntry(join(root, name)) } catch (error) { removed = { bytes: 0, error: errorText(error) } }
        // Measured blocks actually reclaimed, also for a deletion that stopped partway.
        report.freedBytes += removed.bytes || 0
        if (removed.error) {
          result.failed.push({ name, error: removed.error }); log(`failed ${name}: ${removed.error}`)
          if (lexicalExists(join(root, name))) result.partial.push({ name, bytes: size.get(name), freedBytes: removed.bytes || 0, object: completion.objectName })
          else result.deleted.push({ name, bytes: removed.bytes || 0, object: completion.objectName })
        } else result.deleted.push({ name, bytes: removed.bytes, object: completion.objectName })
        if (!lexicalExists(join(root, name))) appendFileSync(deletions, JSON.stringify({ name, bytes: removed.bytes || 0, state: 'deleted' }) + '\n', { mode: 0o600 })
      }
    }
    spec.afterDeletes?.(context)
  } catch (error) { report.error = errorText(error); result.reason ||= 'inspection-failed'; log(report.error) }
  finally {
    if (context) try { spec.finish?.(context) } catch (error) { report.error ||= errorText(error) }
    if (reader) try { reader.close() } catch (error) { log(`reference source close failed: ${errorText(error)}`) }
    if (data && report.availableBefore) try { report.availableAfter = freeBytes(deps.statfs, data) } catch {}
    result.keptCount = keptCount
    result.deletedCount = result.deleted.length
    if (!options?.dryRun && data && !report.disabled) try {
      writeRetentionReport(data, report, { latestName: spec.latestName, domainTag: spec.domain,
        extra: { ...(spec.prune ? { pruned: (result.pruned || []).slice(0, 200).map(({ path, bytes }) => ({ path, bytes })), prunedCount: result.prunedCount ?? 0, prunedBytes: result.prunedBytes ?? 0 } : {}), archive: result.archive && { prefix: result.archive.prefix, objectName: result.archive.objectName, bytes: result.archive.bytes, sha256: result.archive.sha256 },
          archived: result.deleted.map(({ name, bytes }) => ({ name, bytes })), partial: result.partial.map(({ name, bytes }) => ({ name, bytes })) } })
      // The history now holds this run's deletions; until then the journal
      // lets the next run record them.
      if (uploaded) { removeFile(deletions); removeFile(journal) }
    } catch (error) { log(`Report write failed: ${errorText(error)}`) }
    // Released last: the journal and deletion log are this run's until it has
    // removed them, and a successor may write its own the moment it locks.
    if (lock) try { lock.release() } catch {}
    log(summaryLine(report))
  }
  return report
}

