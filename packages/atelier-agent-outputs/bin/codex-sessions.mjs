#!/usr/bin/env node
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, rmdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HOMEBREW_ZSTD, scanManifest, slashed } from './b2-archive.mjs'
import { runArchiveJob } from './archive-job.mjs'
import { inUse, summaryLine } from './retention-primitives.mjs'

export const CODEX_SESSIONS = Object.freeze({ minAgeMs: 30 * 86400_000, refsMaxAgeMs: 10 * 60_000, refsRequestTimeoutMs: 60_000,
  maxEntries: 20_000, maxBatchBytes: 8 * 1024 ** 3, maxWalkEntries: 400_000, maxReported: 2000, chunkSize: 500,
  prefixName: 'atelier-codex-sessions', headerMaxBytes: 1 << 20, zstd: HOMEBREW_ZSTD })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ROLLOUT = /^rollout-[0-9T:-]+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/
const KINDS = ['chat', 'task', 'subagent']
const missing = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'

export function validateSessionRefs(value, data, now) {
  if (!value || value.version !== 1 || !Number.isFinite(value.generatedAt) || typeof value.dataDir !== 'string'
    || !Array.isArray(value.homes) || !value.homes.every(home => typeof home?.lane === 'string' && typeof home.home === 'string' && isAbsolute(home.home))
    || !Array.isArray(value.threads) || !value.threads.every(ref => typeof ref?.id === 'string' && UUID.test(ref.id) && KINDS.includes(ref.kind))) return 'refs-invalid'
  if (now - value.generatedAt > CODEX_SESSIONS.refsMaxAgeMs || value.generatedAt > now + 60_000) return 'refs-stale'
  try { if (realpathSync(value.dataDir) !== data) return 'refs-invalid' } catch { return 'refs-invalid' }
  return null
}

// Every ancestor is inspected, including the home and sessions root. Checking
// only the leaf with O_NOFOLLOW would still traverse a replaced day directory.
// Names are compared as `/` paths: on Windows relative() and member names use `\`.
function safeDirectory(root, directory) {
  const parts = slashed(relative(root, directory)).split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) return false
  let path = root
  try {
    for (const part of parts) {
      path = join(path, part)
      if (!lstatSync(path).isDirectory()) return false
    }
    return true
  } catch { return false }
}

/** Whether `name` is `<home>/sessions/YYYY/MM/DD/<file>` of real directories and a regular file. */
export function safeMember(root, name, separator = sep) {
  const parts = slashed(name, separator).split('/')
  if (parts.length !== 6 || parts.some(part => !part || part === '.' || part === '..')) return false
  let path = root
  try {
    for (let i = 0; i < parts.length; i++) {
      path = join(path, parts[i])
      const stat = lstatSync(path)
      if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) return false
    }
    return true
  } catch { return false }
}

function familyOf(path, filenameId) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (!fstatSync(fd).isFile()) return null
    const chunks = []
    let offset = 0, header
    while (offset < CODEX_SESSIONS.headerMaxBytes) {
      const bytes = Buffer.alloc(Math.min(64 * 1024, CODEX_SESSIONS.headerMaxBytes - offset))
      const length = readSync(fd, bytes, 0, bytes.length, offset)
      if (!length) return null
      const end = bytes.subarray(0, length).indexOf(10)
      chunks.push(bytes.subarray(0, end < 0 ? length : end))
      if (end >= 0) { header = JSON.parse(Buffer.concat(chunks).toString('utf8')); break }
      offset += length
    }
    if (!header) return null
    if (header.type !== 'session_meta' || typeof header.payload?.id !== 'string' || !UUID.test(header.payload.id)) return null
    const p = header.payload
    return [...new Set([filenameId, p.id, p.session_id, p.parent_thread_id, p.source?.subagent?.thread_spawn?.parent_thread_id].filter(id => typeof id === 'string' && UUID.test(id)))]
  } catch { return null } finally { if (fd !== undefined) closeSync(fd) }
}
const refIndexes = new WeakMap()
function referenceIndex(refs) {
  if (refIndexes.has(refs)) return refIndexes.get(refs)
  const index = new Map()
  for (const { id, kind } of refs.threads) {
    const old = index.get(id)
    if (!old || KINDS.indexOf(kind) < KINDS.indexOf(old)) index.set(id, kind)
  }
  refIndexes.set(refs, index)
  return index
}
function referenced(family, index) {
  return KINDS.find(kind => family.some(id => index.get(id) === kind))
}
function busy(family, paths, scan) {
  if (family.some(id => scan.commands.some(command => new RegExp(`(^|[^A-Za-z0-9_-])${id}($|[^A-Za-z0-9_-])`).test(command)))) return 'running'
  return inUse(paths, scan) ? 'in-use' : null
}

function prepare({ deps, refs, report }) {
  const root = realpathSync(deps.homeDir || homedir()), homes = []
  report.homes = []; report.removedDirectories = []
  const seen = new Set()
  for (const ref of refs.homes) {
    const home = resolve(ref.home)
    if (seen.has(home)) continue
    seen.add(home)
    const record = { lane: ref.lane, home, filesBefore: 0, bytesBefore: 0, bytesAfter: 0 }
    report.homes.push(record)
    try {
      const stat = lstatSync(home)
      if (!stat.isDirectory() || stat.isSymbolicLink() || dirname(realpathSync(home)) !== root) { record.skipped = 'home-not-direct-child'; continue }
    } catch (error) { record.skipped = missing(error) ? 'absent' : 'home-unreadable'; continue }
    try {
      const stat = lstatSync(join(home, 'sessions'))
      if (!stat.isDirectory() || stat.isSymbolicLink()) { record.skipped = 'sessions-not-directory'; continue }
    } catch (error) { record.skipped = missing(error) ? 'sessions-absent' : 'sessions-unreadable'; continue }
    homes.push(record)
  }
  return { root, typedRoot: root, homes }
}
function collect({ root, prepared, refs, result, started, keep, scan, entryPaths }) {
  const candidates = [], index = referenceIndex(refs)
  let walked = 0
  for (const home of prepared.homes) {
    const sessions = join(home.home, 'sessions'), stack = [sessions]
    while (stack.length) {
      const directory = stack.pop()
      if (!safeDirectory(root, directory)) { keep(relative(root, directory), 'not-regular'); continue }
      let children
      try { children = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)) }
      catch { keep(relative(root, directory), 'unreadable'); continue }
      for (const child of children) {
        if (++walked > CODEX_SESSIONS.maxWalkEntries) { result.reason = 'walk-cap'; return candidates }
        const path = join(directory, child.name), name = relative(root, path)
        let stat
        try { stat = lstatSync(path) } catch { keep(name, 'unreadable'); continue }
        if (child.isDirectory() && stat.isDirectory() && !stat.isSymbolicLink()) { stack.push(path); continue }
        result.entries++
        if (!stat.isFile() || stat.isSymbolicLink()) { keep(name, 'not-regular'); continue }
        home.filesBefore++
        home.bytesBefore += stat.blocks * 512; home.bytesAfter += stat.blocks * 512
        if (!/^\d{4}\/\d{2}\/\d{2}$/.test(slashed(relative(sessions, directory)))) { keep(name, 'unexpected-path'); continue }
        const match = ROLLOUT.exec(child.name)
        if (!match) { keep(name, 'unexpected-name'); continue }
        if (stat.mtimeMs > started - CODEX_SESSIONS.minAgeMs) { keep(name, 'recent'); continue }
        if (!safeMember(root, name)) { keep(name, 'not-regular'); continue }
        const family = familyOf(path, match[1])
        if (!family) { keep(name, 'unreadable-header'); continue }
        const reason = referenced(family, index) || busy(family, entryPaths(name), scan)
        if (reason) { keep(name, reason); continue }
        candidates.push({ name, bytes: stat.size, newest: stat.mtimeMs })
      }
    }
  }
  return candidates
}
function chunks(members) {
  const days = new Map()
  for (const name of members) {
    const day = dirname(name)
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(name)
  }
  return [...days.values()].flatMap(day => {
    const result = []
    for (let i = 0; i < day.length; i += CODEX_SESSIONS.chunkSize) result.push(day.slice(i, i + CODEX_SESSIONS.chunkSize))
    return result
  })
}
const sessionsSpec = {
  // Complete IPC preparation first; archive-job calls localRefs synchronously.
  prepareLocalRefs: ({ deps }) => deps.requestHomes(),
  localRefs: ({ reader, deps, data, preparedRefs: homes }) => {
    const now = deps.now()
    return { version: 1, generatedAt: now, dataDir: data, homes, threads: reader.read(now).threads }
  },
  domain: 'codex-sessions', caps: CODEX_SESSIONS, validateRefs: validateSessionRefs,
  latestName: 'codex-sessions-latest.json', lockName: 'codex-sessions.lock', journalName: 'codex-sessions-run.json', deletionsName: 'codex-sessions-run-deleted.jsonl',
  disableNames: ['disabled', 'codex-sessions.disabled'],
  // Ignore atelierPrefix and arbitrary prefix overrides: this source has its own namespace.
  prefixFor: (_options, config, host) => `${config.host || host}/${CODEX_SESSIONS.prefixName}`,
  prepare, collect, chunks, manifestMember: path => path,
  beforeProduce({ root, members, manifest }) {
    if (members.some(name => !safeMember(root, name))) throw new Error('Session path changed before archive')
    if (JSON.stringify(scanManifest(root, members)) !== JSON.stringify(manifest)) throw new Error('Sessions changed before archive')
  },
  beforeManifest: ({ root, name }) => safeMember(root, name) ? null : 'changed-after-manifest',
  recheck({ root, name, prepared, refs, scan, entryPaths, expected, started }) {
    if (!safeMember(root, name)) return 'changed-after-manifest'
    const current = scanManifest(root, [name]).map(entry => JSON.stringify(entry))
    if (current.length !== expected.length || current.some((line, i) => line !== expected[i])) return 'changed-after-manifest'
    const home = prepared.homes.find(home => basename(home.home) === slashed(name).split('/')[0])
    if (!home || !refs.homes.some(ref => resolve(ref.home) === home.home)) return 'refs-refresh-failed'
    if (lstatSync(join(root, name)).mtimeMs > started - CODEX_SESSIONS.minAgeMs) return 'recent'
    const family = familyOf(join(root, name), ROLLOUT.exec(basename(name))[1])
    if (!family) return 'unreadable-header'
    return referenced(family, referenceIndex(refs)) || busy(family, entryPaths(name), scan)
  },
  afterDeletes({ root, result, report }) {
    const dirs = new Set()
    for (const { name } of result.deleted) {
      let dir = dirname(name)
      for (let depth = 0; depth < 3; depth++, dir = dirname(dir)) dirs.add(dir)
    }
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
      // Recheck each ancestor; rmdir must never traverse a replaced date root.
      let path = root, safe = true
      for (const part of slashed(dir).split('/')) {
        path = join(path, part)
        try { if (!lstatSync(path).isDirectory()) { safe = false; break } } catch { safe = false; break }
      }
      if (safe) try { rmdirSync(path); report.removedDirectories.push(dir) } catch (error) { if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) throw error }
    }
  },
  finish({ report, prepared, root }) {
    for (const home of prepared.homes) {
      const sessions = join(home.home, 'sessions'), stack = [sessions]
      let bytes = 0, walked = 0
      while (stack.length) {
        const directory = stack.pop()
        if (!safeDirectory(root, directory)) continue
        for (const child of readdirSync(directory, { withFileTypes: true })) {
          if (++walked > CODEX_SESSIONS.maxWalkEntries) throw new Error('Home size walk limit reached')
          const path = join(directory, child.name)
          let stat
          try { stat = lstatSync(path) } catch (error) { if (missing(error)) continue; throw error }
          if (child.isDirectory() && stat.isDirectory()) stack.push(path)
          else if (stat.isFile()) bytes += stat.blocks * 512
        }
      }
      home.bytesAfter = bytes
    }
  }
}
export const archiveCodexSessions = (options, injected) => runArchiveJob(sessionsSpec, options, injected)

async function cli() {
  const args = process.argv.slice(2), values = {}, seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (!['--refs-file', '--refs-source', '--database', '--data', '--dry-run', '--json', '--host-label'].includes(flag) || seen.has(flag)) throw new Error('Invalid arguments')
    seen.add(flag)
    if (['--refs-file', '--refs-source', '--database', '--data', '--host-label'].includes(flag)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Option value required')
      values[flag] = args[++i]
    }
  }
  if ((values['--refs-file'] && values['--refs-source']) || (values['--database'] && !values['--refs-source'])) throw new Error('Invalid arguments')
  if (values['--refs-source'] && !values['--database']) throw new Error('Database required')
  if (!values['--refs-file'] && !values['--refs-source']) throw new Error('Refs file or source required')
  const report = await archiveCodexSessions({ data: values['--data'] || process.env.ATELIER_DATA || join(homedir(), 'Library/Application Support/atelier'),
    refsFile: values['--refs-file'], refsSource: values['--refs-source'] ? { module: values['--refs-source'], database: values['--database'] } : undefined, hostLabel: values['--host-label'], dryRun: seen.has('--dry-run') })
  console.log(seen.has('--json') ? JSON.stringify(report) : summaryLine(report))
  if (report.error) process.exitCode = 1
}
let direct = false
try { direct = !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch {}
if (direct) try { await cli() } catch (error) { console.error(error.message); process.exitCode = 1 } finally { if (process.connected) process.disconnect() }
