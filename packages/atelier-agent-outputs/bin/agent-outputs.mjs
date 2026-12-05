#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { accessSync, appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { errorText, inUse, lexicalExists, removeEntry, scanProcesses, summaryLine, writeRetentionReport } from './retention-primitives.mjs'
import { createB2Client, encodeManifest, loadB2Config, scanManifest, uploadArchive } from './b2-archive.mjs'

// Finished evidence under agent/outputs is archived to B2 and only then
// deleted locally (docs/agent-outputs-retention.md). The daemon supplies the
// references it can see (open tasks, active visits, chat, configuration) in a
// fresh refs file; this script owns every filesystem and B2 decision.
export const AGENT_OUTPUTS = Object.freeze({ minAgeMs: 14 * 86400_000, refsMaxAgeMs: 10 * 60_000, refsRequestTimeoutMs: 60_000, maxEntries: 5000, maxBatchBytes: 8 * 1024 ** 3, maxWalkEntries: 200_000, maxReported: 2000, prefixName: 'atelier-agent-outputs', zstd: '/opt/homebrew/bin/zstd' })
export const REF_KINDS = Object.freeze(['task', 'visit', 'chat', 'config'])
// Shared tool state and evidence other mechanisms own; never archived here.
// A host adds its own names with `--protect` (the daemon passes the profile's `protectedNames`).
export const PROTECTED_NAMES = Object.freeze(['attachments', 'stage-run-results', 'checks', 'release-evidence', 'design-mocks', 'review-canvas', 'linear-import', 'intake-deploy-watch'])
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
/** The name archives of this host go under and are recorded with: `--host-label`, else the machine's hostname. */
export function defaultHostLabel() {
  const label = hostname().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '')
  return LABEL.test(label) ? label : 'host'
}
const CREDENTIAL_NAME = /^\.env(\.|$)|^id_(rsa|ed25519|ecdsa)|\.(pem|key|p12|p8|pfx|keychain(-db)?)$|credential|secret|^cookies(\.|$)|auth[-_]?token|api[-_]?key/i
export const LOCK_PERL = "use Fcntl qw(:flock); use Errno qw(EAGAIN EWOULDBLOCK); open(my $lock, '+<&=3') or die $!; unless (flock($lock, LOCK_EX | LOCK_NB)) { exit 73 if $! == EAGAIN || $! == EWOULDBLOCK; die $!; }"
const missing = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
// APFS compares names case- and normalization-insensitively; matching the same
// way can only protect more entries, never fewer.
const nameKey = value => value.normalize('NFD').toLowerCase()
const freeBytes = (statfs, data) => { const stat = statfs(data); return Number(stat.bavail) * Number(stat.bsize) }
const stampOf = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

function writePrivate(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' })
  renameSync(temp, path)
}
const removeFile = path => { try { unlinkSync(path) } catch (error) { if (!missing(error)) throw error } }

/**
 * Exclusive run lock. flock belongs to this process's open file description,
 * so a crash releases it and a stale lock file never blocks a later run.
 */
export function acquireRunLock(path) {
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Run lock must be a regular file')
    execFileSync('/usr/bin/perl', ['-e', LOCK_PERL], { stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 5000 })
  } catch (error) { closeSync(fd); if (error.status === 73) return null; throw error }
  return { release: () => closeSync(fd) }
}

function validateRefs(value, data, now) {
  if (!value || value.version !== 1 || !Number.isFinite(value.generatedAt) || typeof value.dataDir !== 'string' || !Array.isArray(value.refs)
    || !value.refs.every(ref => ref && REF_KINDS.includes(ref.kind) && typeof ref.segment === 'string' && ref.segment.length <= 1024)) return 'refs-invalid'
  if (now - value.generatedAt > AGENT_OUTPUTS.refsMaxAgeMs || value.generatedAt > now + 60_000) return 'refs-stale'
  try { if (realpathSync(value.dataDir) !== data) return 'refs-invalid' } catch { return 'refs-invalid' }
  return null
}
/**
 * Which of `names` the references mean. A reference is the text after
 * `outputs/`; it names an entry when it starts with that name followed by its
 * end or a character outside [A-Za-z0-9_-]. Matching real names keeps spaces
 * and punctuation inside names, and `report.md.` in prose still protects
 * `report.md`.
 */
export function referencedNames(refs, names) {
  const wanted = new Set(names.map(nameKey)), found = new Map()
  for (const { kind, segment } of refs) {
    const key = nameKey(segment)
    for (let i = 1; i <= key.length; i++) {
      if (i < key.length && /[a-z0-9_-]/.test(key[i])) continue
      const name = key.slice(0, i)
      if (wanted.has(name)) found.set(name, new Set([...(found.get(name) || []), kind]))
    }
  }
  return found
}

/** Asks the daemon that launched this run for fresh references over IPC. */
export function requestRefs(timeoutMs = AGENT_OUTPUTS.refsRequestTimeoutMs) {
  if (typeof process.send !== 'function') return Promise.reject(new Error('No reference source'))
  const id = randomUUID()
  return new Promise((resolvePromise, reject) => {
    const finish = () => { clearTimeout(timer); process.off('message', onMessage) }
    const onMessage = message => {
      if (message?.type !== 'agent-outputs-refs' || message.id !== id) return
      finish(); if (message.error) reject(new Error(String(message.error))); else resolvePromise(message.refs)
    }
    const timer = setTimeout(() => { finish(); reject(new Error('Reference refresh timed out')) }, timeoutMs)
    process.on('message', onMessage)
    process.send({ type: 'agent-outputs-refs-request', id })
  })
}

/** Walk one entry without following links; stops at the first reason to keep it. */
function inspectEntry(path, cutoff) {
  let newest = 0, bytes = 0, count = 0
  const stack = [path]
  while (stack.length) {
    const current = stack.pop()
    let stat
    try { stat = lstatSync(current) } catch (error) { return { reason: missing(error) ? 'vanished' : 'unreadable' } }
    if (++count > AGENT_OUTPUTS.maxWalkEntries) return { reason: 'too-large' }
    newest = Math.max(newest, stat.mtimeMs)
    if (stat.mtimeMs > cutoff) return { reason: 'recent' }
    if (CREDENTIAL_NAME.test(basename(current))) return { reason: 'credential-like' }
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) {
      try { accessSync(current, constants.R_OK | constants.X_OK); for (const child of readdirSync(current)) stack.push(join(current, child)) } catch { return { reason: 'unreadable' } }
    } else if (stat.isFile()) {
      try { accessSync(current, constants.R_OK) } catch { return { reason: 'unreadable' } }
      bytes += stat.size
    } else return { reason: 'special-file' }
  }
  return { newest, bytes, count }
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
function recordInterruptedDeletions(data, root, previous, deletions) {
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
    freedBytes: archived.reduce((sum, entry) => sum + entry.bytes, 0), domains: { 'agent-outputs': result } }, { latestName: 'agent-outputs-latest.json', domainTag: 'agent-outputs',
    extra: { archive: { prefix: previous.prefix, objectName: previous.objectName, bytes: previous.bytes, sha256: previous.sha256 }, archived: archived.map(({ name, bytes }) => ({ name, bytes })),
      partial: partial.map(({ name, bytes }) => ({ name, bytes })), recovered: true } })
  return { archived: archived.length, partial: partial.length }
}

/** Never throws. Sources are deleted only after B2 accepted the archive and a
 * fresh scan still matches the uploaded manifest. Dependencies keep tests off
 * the network and the real process table. */
export async function archiveAgentOutputs(options, injected = {}) {
  const result = { status: 'skipped', entries: 0, kept: [], keptReasons: {}, planned: [], deleted: [], partial: [], failed: [], deferred: 0, archive: null }
  const report = { at: new Date().toISOString(), dryRun: !!options?.dryRun, availableBefore: 0, availableAfter: 0, freedBytes: 0, domains: { 'agent-outputs': result } }
  const deps = { now: Date.now, scan: scanProcesses, refreshRefs: requestRefs, statfs: statfsSync, removeEntry, uploadArchive, lock: acquireRunLock, loadConfig: loadB2Config, client: null, zstd: AGENT_OUTPUTS.zstd, ...injected }
  const log = line => { try { (injected.log || (line => console.error(`[artifact-retention] agent-outputs: ${line}`)))(line) } catch {} }
  let data, lock, journal, deletions, uploaded = false, keptCount = 0
  const hostLabel = typeof options?.hostLabel === 'string' && LABEL.test(options.hostLabel) ? options.hostLabel : defaultHostLabel()
  const extraProtected = new Set((Array.isArray(options?.protectedNames) ? options.protectedNames : []).filter(name => typeof name === 'string' && name).map(nameKey))
  const keep = (name, reason) => {
    keptCount++; result.keptReasons[reason] = (result.keptReasons[reason] || 0) + 1
    if (result.kept.length < AGENT_OUTPUTS.maxReported) result.kept.push({ name, reason })
  }
  try {
    data = realpathSync(options.data)
    const started = deps.now(); report.at = new Date(started).toISOString()
    const retention = join(data, 'artifact-retention')
    if (['disabled', 'agent-outputs.disabled'].some(name => lexicalExists(join(retention, name)))) { report.disabled = true; return report }
    let refs = options.refs
    try {
      if (!refs) {
        const stat = lstatSync(options.refsFile)
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Refs file must be regular')
        refs = JSON.parse(readFileSync(options.refsFile, 'utf8'))
      }
    } catch { result.reason = 'refs-invalid'; return report }
    const invalid = validateRefs(refs, data, started)
    if (invalid) { result.reason = invalid; return report }
    const typedRoot = join(options.data, 'agent/outputs')
    let root
    try {
      if (!lstatSync(join(data, 'agent/outputs')).isDirectory()) { result.reason = 'root-not-directory'; return report }
      root = realpathSync(join(data, 'agent/outputs'))
    } catch (error) { result.reason = missing(error) ? 'absent' : 'listing-failed'; return report }
    report.availableBefore = report.availableAfter = freeBytes(deps.statfs, data)

    let client, config
    if (!options.dryRun) {
      mkdirSync(retention, { recursive: true, mode: 0o700 })
      if (!lstatSync(retention).isDirectory()) throw new Error('Report directory is not a directory')
      lock = deps.lock(join(retention, 'agent-outputs.lock'))
      if (!lock) { result.reason = 'already-running'; return report }
      try { accessSync(deps.zstd, constants.X_OK) } catch { result.reason = 'zstd-missing'; return report }
      try { config = deps.loadConfig(); client = deps.client || createB2Client() } catch (error) { result.reason = 'b2-config-invalid'; log(errorText(error)); return report }
      // An earlier run stopped mid-upload or mid-delete. Its sources that still
      // exist are archived again under a new prefix; an unfinished large file
      // is canceled so it stops costing storage.
      journal = join(retention, 'agent-outputs-run.json'); deletions = join(retention, 'agent-outputs-run-deleted.jsonl')
      if (lexicalExists(journal)) {
        let previous = null
        try { previous = JSON.parse(readFileSync(journal, 'utf8')) } catch {}
        result.recovered = { state: previous?.state ?? 'unknown', prefix: previous?.prefix ?? null }
        if (previous?.state === 'uploading' && typeof previous.fileId === 'string') {
          try { await client.cancelLargeFile(previous.fileId); result.recovered.canceled = true }
          catch (error) { result.recovered.canceled = false; log(`cancel of unfinished upload failed: ${errorText(error)}`) }
        }
        if (previous?.state === 'uploaded') Object.assign(result.recovered, recordInterruptedDeletions(data, root, previous, deletions))
        removeFile(journal)
      }
      removeFile(deletions)
    }

    let scan
    const refreshScan = async () => {
      const value = await deps.scan()
      if (!value || ![value.commands, value.openPaths].every(list => Array.isArray(list) && list.every(path => typeof path === 'string'))) throw new Error('Invalid process scan')
      scan = value
    }
    try { await refreshScan() } catch { result.reason = 'process-scan-failed'; return report }
    const entryPaths = name => ({ path: join(root, name), typedPath: resolve(typedRoot, name) })

    const cutoff = started - AGENT_OUTPUTS.minAgeMs, candidates = []
    const names = readdirSync(root).sort(), referenced = referencedNames(refs.refs, names)
    result.entries = names.length
    for (const name of names) {
      const kinds = referenced.get(nameKey(name))
      if (name.startsWith('.')) keep(name, 'hidden')
      else if (name.startsWith('-')) keep(name, 'unsafe-name')
      else if (PROTECTED_NAMES.includes(nameKey(name)) || extraProtected.has(nameKey(name))) keep(name, 'protected')
      else if (kinds) keep(name, REF_KINDS.find(kind => kinds.has(kind)))
      else if (inUse(entryPaths(name), scan)) keep(name, 'in-use')
      else {
        const inspected = inspectEntry(join(root, name), cutoff)
        if (inspected.reason) keep(name, inspected.reason)
        else candidates.push({ name, ...inspected })
      }
    }
    candidates.sort((a, b) => a.newest - b.newest || a.name.localeCompare(b.name))
    const batch = []
    let batchBytes = 0
    for (const entry of candidates) {
      if (batch.length >= AGENT_OUTPUTS.maxEntries) { result.deferred++; continue }
      if (entry.bytes > AGENT_OUTPUTS.maxBatchBytes) { keep(entry.name, 'too-large'); continue }
      if (batchBytes + entry.bytes > AGENT_OUTPUTS.maxBatchBytes) { result.deferred++; continue }
      batch.push(entry); batchBytes += entry.bytes
    }
    result.status = 'archived'
    if (options.dryRun) { result.planned = batch.map(entry => entry.name); result.plannedBytes = batchBytes; return report }
    if (!batch.length) return report

    const members = batch.map(entry => entry.name)
    const manifest = scanManifest(root, members)
    const prefix = `${options.prefix || config.prefix || `${hostLabel}/${AGENT_OUTPUTS.prefixName}`}/${stampOf(started)}`
    writePrivate(journal, { state: 'uploading', prefix, startedAt: report.at, pid: process.pid })
    let completion
    try {
      completion = await deps.uploadArchive({ root, members, manifest: encodeManifest(manifest), prefix, bucketId: config.bucketId, host: config.host || hostLabel, client, zstd: deps.zstd, now: deps.now,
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
    for (const entry of manifest) lines.get(entry.path.split('/')[0]).push(JSON.stringify(entry))
    // Every check that can change while the upload runs is taken again for
    // each entry right before it is deleted: the process scan, the manifest,
    // and last the references, asked of the daemon for this entry alone, so no
    // await separates the reference answer from the deletion.
    const size = new Map(batch.map(({ name, bytes }) => [name, bytes]))
    for (const [index, name] of members.entries()) {
      try { await refreshScan() }
      catch { result.reason = 'process-scan-failed'; for (const rest of members.slice(index)) keep(rest, 'process-scan-failed'); break }
      if (inUse(entryPaths(name), scan)) { keep(name, 'in-use'); continue }
      let current
      try { current = scanManifest(root, [name]).map(entry => JSON.stringify(entry)) } catch { current = null }
      const expected = lines.get(name)
      if (!current || current.length !== expected.length || current.some((line, i) => line !== expected[i])) { keep(name, 'changed-after-manifest'); continue }
      let kinds
      try {
        const value = await deps.refreshRefs()
        if (validateRefs(value, data, deps.now())) throw new Error('Invalid refreshed references')
        kinds = referencedNames(value.refs, [name]).get(nameKey(name))
      } catch (error) {
        result.reason = 'refs-refresh-failed'; log(`reference refresh failed: ${errorText(error)}`)
        for (const rest of members.slice(index)) keep(rest, 'refs-refresh-failed')
        break
      }
      if (kinds) { keep(name, REF_KINDS.find(kind => kinds.has(kind))); continue }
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
  } catch (error) { report.error = errorText(error); result.reason ||= 'inspection-failed'; log(report.error) }
  finally {
    if (data && report.availableBefore) try { report.availableAfter = freeBytes(deps.statfs, data) } catch {}
    result.keptCount = keptCount
    result.deletedCount = result.deleted.length
    if (!options?.dryRun && data && !report.disabled) try {
      writeRetentionReport(data, report, { latestName: 'agent-outputs-latest.json', domainTag: 'agent-outputs',
        extra: { archive: result.archive && { prefix: result.archive.prefix, objectName: result.archive.objectName, bytes: result.archive.bytes, sha256: result.archive.sha256 },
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

async function cli() {
  const args = process.argv.slice(2), seen = new Set(), protectedNames = []
  let hostLabel
  for (let i = 0; i < args.length; i++) {
    const option = args[i]
    if (!['--refs-file', '--data', '--dry-run', '--json', '--host-label', '--protect'].includes(option) || (option !== '--protect' && seen.has(option))) { console.error('Invalid arguments'); process.exitCode = 1; return }
    seen.add(option)
    if (['--refs-file', '--data', '--host-label', '--protect'].includes(option)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { console.error('Option value required'); process.exitCode = 1; return }
      i++
      if (option === '--host-label') {
        if (!LABEL.test(args[i])) { console.error('Invalid host label'); process.exitCode = 1; return }
        hostLabel = args[i]
      } else if (option === '--protect') protectedNames.push(args[i])
    }
  }
  const file = args.indexOf('--refs-file'), data = args.indexOf('--data')
  if (file < 0) { console.error('Refs file required'); process.exitCode = 1; return }
  const report = await archiveAgentOutputs({ data: data < 0 ? process.env.ATELIER_DATA || join(homedir(), 'Library/Application Support/atelier') : args[data + 1], refsFile: args[file + 1], dryRun: args.includes('--dry-run'), hostLabel, protectedNames })
  console.log(args.includes('--json') ? JSON.stringify(report) : summaryLine(report))
  if (report.error) process.exitCode = 1
}
function calledDirectly() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
}
if (calledDirectly()) {
  // An open IPC channel would keep the process alive after the report.
  try { await cli() } finally { if (process.connected) process.disconnect() }
}
