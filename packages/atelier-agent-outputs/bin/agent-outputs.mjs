#!/usr/bin/env node
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorText, inUse, lexicalExists, summaryLine } from './retention-primitives.mjs'
import { HOMEBREW_ZSTD, slashed } from './b2-archive.mjs'
import { runArchiveJob, defaultHostLabel, requestRefs as requestArchiveRefs } from './archive-job.mjs'
export { LOCK_PERL, acquireRunLock, defaultHostLabel } from './archive-job.mjs'
// Finished evidence under agent/outputs is archived to B2 and only then
// deleted locally (docs/agent-outputs-retention.md). The daemon supplies the
// references it can see (open tasks, active visits, chat, configuration) through
// a local read-only source or a legacy refs file and IPC; this script owns every filesystem and B2 decision.
export const AGENT_OUTPUTS = Object.freeze({ minAgeMs: 7 * 86400_000, captureQuietMs: 3600_000, maxPruneDirs: 5000, refsMaxAgeMs: 10 * 60_000, refsRequestTimeoutMs: 60_000, maxEntries: 5000, maxBatchBytes: 8 * 1024 ** 3, maxWalkEntries: 200_000, maxReported: 2000, prefixName: 'atelier-agent-outputs', zstd: HOMEBREW_ZSTD })
export const REF_KINDS = Object.freeze(['task', 'visit', 'chat', 'config'])
// Shared tool state and evidence other mechanisms own; never archived here.
// A host adds its own names with `--protect` (the daemon passes the profile's `protectedNames`).
export const PROTECTED_NAMES = Object.freeze(['attachments', 'stage-run-results', 'checks', 'release-evidence', 'design-mocks', 'review-canvas', 'linear-import', 'intake-deploy-watch'])
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
const CREDENTIAL_NAME = /^\.env(\.|$)|^id_(rsa|ed25519|ecdsa)|\.(pem|key|p12|p8|pfx|keychain(-db)?)$|credential|secret|^cookies(\.|$)|auth[-_]?token|api[-_]?key/i
const missing = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
const nameKey = value => value.normalize('NFD').toLowerCase()
export function validateRefs(value, data, now) {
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

export const requestRefs = timeout => requestArchiveRefs('agent-outputs', timeout)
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

const CAPTURE_FILE = /\.(png|jpe?g|webp|gz|txt|json|jsonl|log)$/i
const CAPTURE_SIGNATURE = 'Signature: 8a477f597d28d172789f06886806bc55\n'
function readCaptureMarker(dir) {
  let fd
  try {
    // NONBLOCK lets a forged FIFO fail fstat instead of stalling the job.
    fd = openSync(join(dir, 'CACHEDIR.TAG'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 4096) return false
    const buffer = Buffer.alloc(4097), size = readSync(fd, buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, size).toString('utf8')
    return size <= 4096 && text.startsWith(CAPTURE_SIGNATURE) && /^# atelier-regenerable: [a-z0-9-]{1,64}$/m.test(text)
  } catch { return false } finally { if (fd !== undefined) closeSync(fd) }
}

function inspectCapture(dir, cutoff, budget = { count: 0 }) {
  let bytes = 0
  const stack = [dir]
  while (stack.length) {
    const path = stack.pop()
    let stat
    try { stat = lstatSync(path) } catch (error) { return { reason: missing(error) ? 'vanished' : 'unreadable' } }
    if (++budget.count > AGENT_OUTPUTS.maxWalkEntries) return { reason: 'too-large' }
    if (CREDENTIAL_NAME.test(basename(path))) return { reason: 'credential-like' }
    if (stat.isSymbolicLink()) return { reason: 'capture-symlink' }
    if (stat.isDirectory()) {
      try { accessSync(path, constants.R_OK | constants.X_OK); for (const child of readdirSync(path)) stack.push(join(path, child)) } catch { return { reason: 'unreadable' } }
    } else if (stat.isFile()) {
      if (basename(path) !== 'CACHEDIR.TAG' && !CAPTURE_FILE.test(path)) return { reason: 'capture-unexpected-file' }
      try { accessSync(path, constants.R_OK) } catch { return { reason: 'unreadable' } }
      bytes += stat.blocks * 512
    } else return { reason: 'special-file' }
    if (stat.mtimeMs > cutoff) return { reason: 'recent' }
  }
  return { bytes }
}

function findCaptures(entryPath) {
  const paths = [], stack = [entryPath], budget = { count: 0 }
  while (stack.length) {
    const path = stack.pop()
    let stat
    try { stat = lstatSync(path) } catch (error) { return { reason: missing(error) ? 'vanished' : 'unreadable' } }
    if (++budget.count > AGENT_OUTPUTS.maxWalkEntries) return { reason: 'too-large' }
    if (CREDENTIAL_NAME.test(basename(path))) return { reason: 'credential-like' }
    if (!stat.isDirectory()) continue // lstat never traverses a linked parent
    if (readCaptureMarker(path)) { paths.push(path); continue }
    try { for (const child of readdirSync(path)) stack.push(join(path, child)) } catch { return { reason: 'unreadable' } }
  }
  return { paths: paths.sort(), budget }
}

function entryGate(name, { options, referenced, scan, entryPaths }) {
  const kinds = referenced.get(nameKey(name))
  if (name.startsWith('.')) return 'hidden'
  if (name.startsWith('-')) return 'unsafe-name'
  if (PROTECTED_NAMES.includes(nameKey(name)) || (Array.isArray(options?.protectedNames) ? options.protectedNames : []).some(value => typeof value === 'string' && nameKey(value) === nameKey(name))) return 'protected'
  if (kinds) return REF_KINDS.find(kind => kinds.has(kind))
  return inUse(entryPaths(name), scan) ? 'in-use' : null
}

async function pruneCaptures(ctx) {
  const { root, refs, options, result, report, started, scan, entryPaths, refreshScan, getScan, freshRefs, deps } = ctx
  const cutoff = started - AGENT_OUTPUTS.captureQuietMs, groups = []
  Object.assign(result, { pruned: [], prunedCount: 0, prunedBytes: 0, pruneKept: [], pruneFailed: [], prunePlanned: [], prunePlannedBytes: 0, pruneDeferred: 0 })
  const keep = (path, reason) => { if (result.pruneKept.length < AGENT_OUTPUTS.maxReported) result.pruneKept.push({ path: relative(root, path), reason }) }
  const names = readdirSync(root).sort(), referenced = referencedNames(refs.refs, names)
  let planned = 0
  for (const name of names) {
    if (entryGate(name, { options, referenced, scan, entryPaths })) continue
    const entry = join(root, name)
    const found = findCaptures(entry)
    if (found.reason) { keep(entry, found.reason); continue }
    const captures = []
    for (const path of found.paths) {
      const inspected = inspectCapture(path, cutoff, found.budget)
      if (inspected.reason) { keep(path, inspected.reason); continue }
      captures.push({ path, bytes: inspected.bytes })
    }
    // Exceeding the entry budget invalidates the entire plan for that entry.
    if (found.budget.count > AGENT_OUTPUTS.maxWalkEntries) { keep(entry, 'too-large'); continue }
    const admitted = captures.slice(0, Math.max(0, AGENT_OUTPUTS.maxPruneDirs - planned))
    result.pruneDeferred += captures.length - admitted.length
    planned += admitted.length
    if (admitted.length) groups.push({ name, captures: admitted })
  }
  if (options.dryRun) {
    result.prunePlanned = groups.flatMap(group => group.captures.map(({ path }) => relative(root, path)))
    result.prunePlannedBytes = groups.reduce((sum, group) => sum + group.captures.reduce((n, capture) => n + capture.bytes, 0), 0)
    return
  }
  for (const [index, { name, captures }] of groups.entries()) {
    const keepRemaining = reason => { for (const group of groups.slice(index)) for (const { path } of group.captures) keep(path, reason) }
    try { await refreshScan() } catch { keepRemaining('process-scan-failed'); break }
    if (inUse(entryPaths(name), getScan())) { for (const { path } of captures) keep(path, 'in-use'); continue }
    let fresh
    try {
      const refresh = freshRefs()
      fresh = refresh.read(await refresh.ready)
    } catch { keepRemaining('refs-refresh-failed'); break }
    // No await after the reference read until all deletions in this entry finish.
    const kinds = referencedNames(fresh.refs, [name]).get(nameKey(name))
    if (kinds) { for (const { path } of captures) keep(path, REF_KINDS.find(kind => kinds.has(kind))); continue }
    const budget = { count: 0 }
    for (const { path } of captures) {
      try {
        if (realpathSync(path) !== path) { keep(path, 'capture-symlink'); continue }
        if (!readCaptureMarker(path)) { keep(path, 'capture-marker-invalid'); continue }
        const inspected = inspectCapture(path, cutoff, budget)
        if (inspected.reason) { keep(path, inspected.reason); continue }
        let removed
        try { removed = deps.removeEntry(path) } catch (error) { removed = { bytes: 0, error: errorText(error) } }
        report.freedBytes += removed.bytes || 0
        if (removed.error) result.pruneFailed.push({ path: relative(root, path), error: removed.error })
        if (!removed.error || !lexicalExists(path)) result.pruned.push({ path: relative(root, path), bytes: removed.bytes || 0 })
      } catch (error) { keep(path, missing(error) ? 'vanished' : 'unreadable') }
    }
  }
  result.prunedCount = result.pruned.length
  result.prunedBytes = result.pruned.reduce((sum, capture) => sum + capture.bytes, 0)
}

const outputsSpec = {
  domain: 'agent-outputs', caps: AGENT_OUTPUTS, validateRefs,
  localRefs: ({ reader, deps }) => reader.read(deps.now()),
  latestName: 'agent-outputs-latest.json', lockName: 'agent-outputs.lock', journalName: 'agent-outputs-run.json', deletionsName: 'agent-outputs-run-deleted.jsonl',
  disableNames: ['disabled', 'agent-outputs.disabled'],
  pruneDisableNames: ['agent-outputs-prune.disabled'], prune: pruneCaptures,
  prefixFor: (options, config, hostLabel) => options.prefix || config.prefix || `${hostLabel}/${AGENT_OUTPUTS.prefixName}`,
  prepare({ options, result }) {
    const typedRoot = join(options.data, 'agent/outputs')
    try {
      if (!lstatSync(typedRoot).isDirectory()) { result.reason = 'root-not-directory'; return null }
      return { typedRoot, root: realpathSync(typedRoot) }
    } catch (error) { result.reason = missing(error) ? 'absent' : 'listing-failed'; return null }
  },
  collect({ root, refs, options, result, started, scan, entryPaths, keep }) {
    const cutoff = started - AGENT_OUTPUTS.minAgeMs, candidates = []
    const names = readdirSync(root).sort(), referenced = referencedNames(refs.refs, names)
    result.entries = names.length
    for (const name of names) {
      const reason = entryGate(name, { options, referenced, scan, entryPaths })
      if (reason) keep(name, reason)
      else {
        const inspected = inspectEntry(join(root, name), cutoff)
        if (inspected.reason) keep(name, inspected.reason)
        else candidates.push({ name, ...inspected })
      }
    }
    return candidates
  },
  chunks: members => members.map(name => [name]),
  manifestMember: path => slashed(path).split('/')[0],
  beforeManifest: ({ name, scan, entryPaths }) => inUse(entryPaths(name), scan) ? 'in-use' : null,
  recheck({ name, refs }) {
    const kinds = referencedNames(refs.refs, [name]).get(nameKey(name))
    return kinds ? REF_KINDS.find(kind => kinds.has(kind)) : null
  }
}
export const archiveAgentOutputs = (options, injected) => runArchiveJob(outputsSpec, options, injected)

async function cli() {
  const args = process.argv.slice(2), seen = new Set(), protectedNames = []
  let hostLabel
  for (let i = 0; i < args.length; i++) {
    const option = args[i]
    if (!['--refs-file', '--refs-source', '--database', '--data', '--dry-run', '--json', '--host-label', '--protect'].includes(option) || (option !== '--protect' && seen.has(option))) { console.error('Invalid arguments'); process.exitCode = 1; return }
    seen.add(option)
    if (['--refs-file', '--refs-source', '--database', '--data', '--host-label', '--protect'].includes(option)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { console.error('Option value required'); process.exitCode = 1; return }
      i++
      if (option === '--host-label') {
        if (!LABEL.test(args[i])) { console.error('Invalid host label'); process.exitCode = 1; return }
        hostLabel = args[i]
      } else if (option === '--protect') protectedNames.push(args[i])
    }
  }
  const file = args.indexOf('--refs-file'), data = args.indexOf('--data')
  const source = args.indexOf('--refs-source'), database = args.indexOf('--database')
  if ((file >= 0 && source >= 0) || (database >= 0 && source < 0)) { console.error('Invalid arguments'); process.exitCode = 1; return }
  if (source >= 0 && database < 0) { console.error('Database required'); process.exitCode = 1; return }
  if (file < 0 && source < 0) { console.error('Refs file or source required'); process.exitCode = 1; return }
  const report = await archiveAgentOutputs({ data: data < 0 ? process.env.ATELIER_DATA || join(homedir(), 'Library/Application Support/atelier') : args[data + 1], refsFile: file >= 0 ? args[file + 1] : undefined, refsSource: source >= 0 ? { module: args[source + 1], database: args[database + 1] } : undefined, dryRun: args.includes('--dry-run'), hostLabel, protectedNames })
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
