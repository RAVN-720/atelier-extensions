#!/usr/bin/env node
import { accessSync, constants, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inUse, summaryLine } from './retention-primitives.mjs'
import { runArchiveJob, defaultHostLabel, requestRefs as requestArchiveRefs } from './archive-job.mjs'
export { LOCK_PERL, acquireRunLock, defaultHostLabel } from './archive-job.mjs'
// Finished evidence under agent/outputs is archived to B2 and only then
// deleted locally (docs/agent-outputs-retention.md). The daemon supplies the
// references it can see (open tasks, active visits, chat, configuration) through
// a local read-only source or a legacy refs file and IPC; this script owns every filesystem and B2 decision.
export const AGENT_OUTPUTS = Object.freeze({ minAgeMs: 7 * 86400_000, refsMaxAgeMs: 10 * 60_000, refsRequestTimeoutMs: 60_000, maxEntries: 5000, maxBatchBytes: 8 * 1024 ** 3, maxWalkEntries: 200_000, maxReported: 2000, prefixName: 'atelier-agent-outputs', zstd: '/opt/homebrew/bin/zstd' })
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

const outputsSpec = {
  domain: 'agent-outputs', caps: AGENT_OUTPUTS, validateRefs,
  localRefs: ({ reader, deps }) => reader.read(deps.now()),
  latestName: 'agent-outputs-latest.json', lockName: 'agent-outputs.lock', journalName: 'agent-outputs-run.json', deletionsName: 'agent-outputs-run-deleted.jsonl',
  disableNames: ['disabled', 'agent-outputs.disabled'],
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
    const extraProtected = new Set((Array.isArray(options?.protectedNames) ? options.protectedNames : []).filter(name => typeof name === 'string' && name).map(nameKey))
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
    return candidates
  },
  chunks: members => members.map(name => [name]),
  manifestMember: path => path.split('/')[0],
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
