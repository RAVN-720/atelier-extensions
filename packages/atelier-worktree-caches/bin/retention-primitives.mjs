// Retention filesystem and report helpers shared with Atelier's artifact retention CLI.
import { execFile } from 'node:child_process'
import { appendFileSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, readSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'

// Under Electron-as-Node, treat ASAR dependencies as ordinary archived files.
process.noAsar = true

const run = promisify(execFile)
export const inside = (path, parent) => path === parent || path.startsWith(parent + sep)
export const errorText = error => error instanceof Error ? error.message : String(error)
const missing = error => error?.code === 'ENOENT'
export const lexicalExists = path => { try { lstatSync(path); return true } catch (error) { if (missing(error) || error?.code === 'ENOTDIR') return false; throw error } }

export function inUse(entry, scan) {
  return [entry.path, entry.typedPath].some(path => scan.openPaths.some(open => inside(open, path)) || scan.commands.some(command => {
    // ps includes arguments and cwd is supplied by lsof. Match full paths with a
    // boundary so /123-1 does not accidentally protect /123-10.
    let index = command.indexOf(path)
    while (index >= 0) { const next = command[index + path.length]; if (!next || next === '/' || /[\s"']/.test(next)) return true; index = command.indexOf(path, index + 1) }
    return false
  }))
}

export async function scanProcesses(execute = run) {
  const options = { encoding: 'utf8', timeout: 120000, maxBuffer: 256 * 1024 ** 2 }
  const [ps, files] = await Promise.all([
    execute('/bin/ps', ['-axww', '-o', 'pid=,command='], options),
    execute('/usr/sbin/lsof', ['-nP', '-Fpn'], options).catch(error => { if (error.code === 1 && /^p\d+$/m.test(error.stdout || '')) return { stdout: error.stdout }; throw error })
  ])
  const commands = ps.stdout.split('\n').filter(Boolean)
  const openPaths = []; let pid
  for (const line of files.stdout.split('\n')) {
    if (/^p\d+$/.test(line)) pid = Number(line.slice(1))
    if (pid && line[0] === 'n' && isAbsolute(line.slice(1))) openPaths.push(line.slice(1))
  }
  if (!/^p\d+$/m.test(files.stdout)) throw new Error('Open-file scan returned no process records')
  return { commands, openPaths }
}

// A pressure candidate is one deletion unit. An outside hard link disqualifies
// the entire unit. The normal retention path keeps its own idempotent semantics.
const recoveryFiles = new Set(['RECORD', 'PKG-INFO', '.package-lock.json', 'CACHEDIR.TAG', 'pyvenv.cfg', '.gitignore'])
function requireGuard(condition, reason = 'path-changed') {
  if (!condition) throw Object.assign(new Error(reason), { reason })
}
const statOf = path => lstatSync(path, { bigint: true })
const sameNode = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode
const sameVersion = (a, b) => sameNode(a, b) && a.size === b.size && a.nlink === b.nlink && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.link === b.link && a.digest === b.digest

function markerDigest(path, stat) {
  requireGuard(stat.size <= 16n * 1024n ** 2n, 'walk-limit')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    requireGuard(sameVersion(stat, fstatSync(fd, { bigint: true })))
    const buffer = Buffer.alloc(Number(stat.size))
    let offset = 0
    while (offset < buffer.length) {
      const length = readSync(fd, buffer, offset, buffer.length - offset)
      requireGuard(length > 0)
      offset += length
    }
    requireGuard(sameVersion(stat, fstatSync(fd, { bigint: true })))
    return createHash('sha256').update(buffer).digest('hex')
  } finally { closeSync(fd) }
}

function inspectNode(path, device) {
  const stat = statOf(path)
  requireGuard(stat.dev === device, 'cross-device')
  const type = stat.isFile() ? 'file' : stat.isDirectory() ? 'dir' : stat.isSymbolicLink() ? 'link' : null
  requireGuard(type, 'special-file')
  const { dev, ino, mode, nlink, size, mtimeNs, ctimeNs } = stat
  requireGuard(mtimeNs >= 0n && Number.isSafeInteger(Number(mtimeNs / 1000000n)), 'invalid-activity')
  requireGuard(Number.isSafeInteger(Number(size)) && size >= 0n && nlink > 0n)
  const entry = { dev, ino, mode, nlink, type, size: Number(size), mtimeNs, ctimeNs }
  if (type === 'link') {
    requireGuard(nlink === 1n, 'external-link')
    entry.link = readlinkSync(path)
    requireGuard(!entry.link.includes('\uFFFD'))
  }
  if (type === 'file' && recoveryFiles.has(basename(path))) entry.digest = markerDigest(path, stat)
  return entry
}

export function inspectGuard(path, device, enabled = () => true, maxEntries = 3_000_000) {
  const limit = Math.min(maxEntries, 3_000_000)
  requireGuard(path === resolve(path) && path !== sep)
  requireGuard(enabled(), 'disabled')
  const ancestors = new Map(), entries = new Map(), links = new Map()
  let current = sep, activityAt = 0
  // Guard directory identities above the cache, without tying the decision to
  // unrelated writes elsewhere in a shared workspace or temporary directory.
  for (const segment of dirname(path).split(sep).filter(Boolean)) {
    current = join(current, segment)
    const stat = statOf(current)
    requireGuard(stat.isDirectory())
    ancestors.set(current, stat)
  }
  function visit(name, depth) {
    requireGuard(depth <= 100 && entries.size <= limit, 'walk-limit')
    if (entries.size % 256 === 0) requireGuard(enabled(), 'disabled')
    const full = join(path, name), entry = inspectNode(full, device)
    if (!name) requireGuard(entry.type === 'dir' && ancestors.get(dirname(path))?.dev === device)
    entries.set(name, entry)
    activityAt = Math.max(activityAt, Number(entry.mtimeNs / 1000000n) + Number(entry.mtimeNs % 1000000n) / 1e6)
    if (entry.type === 'dir') {
      entry.children = new Set(readdirSync(full))
      requireGuard(entries.size + entry.children.size <= limit + 1, 'walk-limit')
      for (const child of entry.children) {
        requireGuard(!child.includes('\uFFFD'))
        visit(join(name, child), depth + 1)
      }
      requireGuard(sameVersion(entry, inspectNode(full, device)))
    } else if (entry.nlink > 1n) {
      const names = links.get(entry.ino) ?? new Set()
      names.add(name)
      links.set(entry.ino, names)
    }
  }
  visit('', 0)
  for (const names of links.values()) {
    for (const name of names) requireGuard(entries.get(name).nlink === BigInt(names.size), 'external-link')
  }
  return { path, entries, activityAt, ancestors, enabled, links, device }
}

export function sameGuard(a, b) {
  if (a.path !== b.path || a.device !== b.device || a.entries.size !== b.entries.size || a.ancestors.size !== b.ancestors.size) return false
  for (const [path, stat] of a.ancestors) if (!b.ancestors.has(path) || !sameNode(stat, b.ancestors.get(path))) return false
  // The relative keys of a complete walk encode every directory's membership.
  for (const [name, entry] of a.entries) if (!b.entries.has(name) || !sameVersion(entry, b.entries.get(name))) return false
  return true
}

function removeGuarded(path, unlink, guard) {
  let bytes = 0
  const { ancestors, entries, links, device, enabled } = guard
  const linkUpdates = new Map()
  const checkParents = () => {
    for (const [dir, stat] of ancestors) requireGuard(sameNode(stat, statOf(dir)))
  }
  const checkChildren = (dir, children) => {
    const names = readdirSync(dir)
    requireGuard(names.length === children.size && names.every(name => children.has(name)))
  }
  const check = name => {
    const entry = entries.get(name)
    if (entry.nlink > 1n && entry.type === 'file') Object.assign(entry, linkUpdates.get(entry.ino))
    requireGuard(sameVersion(entry, inspectNode(join(path, name), device)))
    return entry
  }
  const parentOf = name => dirname(name) === '.' ? '' : dirname(name)
  function checkAncestors(name) {
    requireGuard(enabled(), 'disabled')
    checkParents()
    const parents = []
    for (let current = name; current; ) {
      current = parentOf(current)
      parents.push(current)
    }
    for (let i = parents.length - 1; i >= 0; i--) check(parents[i])
  }
  function remove(name) {
    checkAncestors(name)
    const entry = check(name), full = join(path, name)
    if (entry.type === 'dir') {
      requireGuard(!entry.children.size)
      rmdirSync(full)
    } else {
      const stat = statOf(full)
      requireGuard(sameNode(entry, stat) && entry.nlink === stat.nlink && entry.ctimeNs === stat.ctimeNs)
      unlink(full)
      if (entry.type === 'file' && entry.nlink === 1n) bytes += Number(stat.blocks * 512n)
    }
    entries.delete(name)
    if (!name) return

    // Advance just the affected directory. APFS counts each directory entry
    // as a link. Check that delta in O(1), and verify exact sets at phase
    // boundaries and on filesystems without that invariant.
    const parent = parentOf(name), dir = join(path, parent), expected = entries.get(parent)
    const next = inspectNode(dir, device)
    requireGuard(sameNode(expected, next))
    const counted = process.platform === 'darwin' && expected.nlink === BigInt(expected.children.size + 2)
    requireGuard(expected.children.delete(basename(name)))
    if (counted) requireGuard(next.nlink === expected.nlink - 1n)
    else checkChildren(dir, expected.children)
    Object.assign(expected, next)

    // The remaining names of a hard-linked inode share the unlink's new
    // ctime. Their identity, size and mtime must stay unchanged.
    if (entry.type === 'file' && entry.nlink > 1n) {
      const names = links.get(entry.ino)
      names.delete(name)
      const remaining = names.values().next().value
      checkAncestors(remaining)
      const peer = inspectNode(join(path, remaining), device)
      requireGuard(sameNode(entry, peer) && entry.size === peer.size && entry.mtimeNs === peer.mtimeNs && peer.nlink === entry.nlink - 1n)
      linkUpdates.set(entry.ino, { nlink: peer.nlink, ctimeNs: peer.ctimeNs })
    }
  }
  function verifyRemaining() {
    checkParents()
    for (const [name, entry] of entries) {
      check(name)
      if (entry.children) checkChildren(join(path, name), entry.children)
    }
  }
  function* removalOrder() {
    const directories = [], markers = []
    for (const [name, entry] of entries) {
      if (entry.type === 'dir') directories.push(name)
      else if (recoveryFiles.has(basename(name))) markers.push(name)
      else yield name
    }
    // Keep every recovery marker until all payloads are gone.
    verifyRemaining()
    for (const name of markers) if (basename(name) !== '.gitignore') yield name
    for (const name of markers) if (basename(name) === '.gitignore') yield name
    yield* directories.reverse()
  }
  const failure = error => ({ bytes, error: errorText(error) })
  try {
    requireGuard(path === guard.path && !guard.consumed && entries.has(''))
    guard.consumed = true
    requireGuard(enabled(), 'disabled')
    verifyRemaining()
    // Standalone callers have a synchronous contract. The runner may pause
    // between files to renew its process scan, never inside a link update.
    if (guard.renew) return (async () => {
      for (const name of removalOrder()) {
        const renewal = guard.renew()
        if (renewal) {
          requireGuard(await renewal, 'disabled')
          verifyRemaining()
        }
        remove(name)
      }
      return { bytes }
    })().catch(failure)
    for (const name of removalOrder()) remove(name)
    return { bytes }
  } catch (error) { return failure(error) }
}

/** lstat on every child: symlinks are unlinked, never traversed. Partial bytes
 * count only successful unlinks, so a failed attempt can safely be retried. */
export function removeEntry(path, unlink = unlinkSync, guard) {
  if (guard) return removeGuarded(path, unlink, guard)
  let bytes = 0
  function walk(current) {
    let stat
    try { stat = lstatSync(current) } catch (error) { if (missing(error)) return; throw error }
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      // Keep ignore proof and tool identity until payload deletion completes,
      // so interruption does not hide remaining content from the next prune.
      const children = readdirSync(current), markers = ['CACHEDIR.TAG', 'PKG-INFO', '.gitignore', 'pyvenv.cfg']
      for (const child of children.filter(name => !markers.includes(name))) walk(join(current, child))
      for (const marker of markers) if (children.includes(marker)) walk(join(current, marker))
      try { rmdirSync(current) } catch (error) { if (!missing(error)) throw error }
    } else {
      try { unlink(current); bytes += stat.blocks * 512 } catch (error) { if (!missing(error)) throw error }
    }
  }
  try { walk(path); return { bytes } } catch (error) { return { bytes, error: errorText(error) } }
}

/** `extra` adds mechanism-specific fields (such as archive locations) to the history line. */
export function writeRetentionReport(data, report, { latestName = 'latest.json', domainTag, extra = {}, pending } = {}) {
  if (!/^[a-z0-9-]+\.json$/.test(latestName)) throw new Error('Invalid report filename')
  const root = join(data, 'artifact-retention')
  if (lexicalExists(root) && !lstatSync(root).isDirectory()) throw new Error('Report directory is not a directory')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const latest = join(root, latestName)
  const stage = value => {
    const temp = join(root, `latest-${randomUUID()}.tmp`)
    try {
      writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' })
      return temp
    } catch (error) {
      if (error.code !== 'EEXIST') discard(temp)
      throw error
    }
  }
  const discard = path => { try { unlinkSync(path) } catch {} }
  // History is shared with other cleanup tools. Append exactly once, after
  // resolving the latest report. Never patch or truncate another writer's log.
  const receipt = stage(pending ?? report)
  try { renameSync(receipt, latest) }
  catch (error) { discard(receipt); throw error }

  const history = join(root, 'history.jsonl')
  if (lexicalExists(history)) {
    const info = lstatSync(history)
    if (!info.isFile()) throw new Error('History is not a regular file')
    if (info.size > 2 * 1024 ** 2) renameSync(history, join(root, 'history.1.jsonl'))
  }
  const domains = Object.entries(report.domains)
  const row = {
    ...(domainTag && { domain: domainTag, deletedCount: domains.reduce((sum, [, result]) => sum + (result.deletedCount ?? result.deleted.length), 0) }),
    at: report.at, freedBytes: report.freedBytes, availableBefore: report.availableBefore, availableAfter: report.availableAfter,
    deleted: Object.fromEntries(domains.map(([domain, result]) => [domain, result.deleted.slice(0, domainTag ? 200 : undefined).map(entry => entry.name)])),
    skipped: Object.fromEntries(domains.filter(([, result]) => result.reason && result.status !== 'failed').map(([domain, result]) => [domain, result.reason])),
    failures: Object.fromEntries(domains.filter(([, result]) => result.status === 'failed').map(([domain, result]) => [domain, result.reason ?? 'unknown'])),
    ...extra
  }
  const append = value => appendFileSync(history, JSON.stringify(value) + '\n', { mode: 0o600 })
  if (!pending) return append(row)

  // Reserve the existing incomplete receipt before publishing. Restoring it
  // after a failed append needs no new report data, even on a full volume.
  const rollback = join(root, `latest-${randomUUID()}.tmp`)
  linkSync(latest, rollback)
  let final
  try {
    final = stage(report)
    renameSync(final, latest)
  } catch (error) {
    if (final) discard(final)
    discard(rollback)
    append({ ...row, incomplete: true, scan: pending.scan,
      failures: { ...(domainTag && { [domainTag]: 'scan-incomplete' }), ...row.failures } })
    throw error
  }
  try { append(row) }
  catch (error) {
    renameSync(rollback, latest)
    throw error
  }
  discard(rollback)
}

const gb = bytes => bytes === null ? 'unknown' : `${((bytes || 0) / 1024 ** 3).toFixed(2)} GB`
export function summaryLine(report) { return `freed ${gb(report.freedBytes)}; available ${gb(report.availableBefore)} → ${gb(report.availableAfter)}${report.disabled ? '; disabled' : ''}${report.error ? `; error: ${report.error}` : ''}${Object.entries(report.domains || {}).filter(([, result]) => result.reason).map(([domain, result]) => `; ${result.status === 'failed' ? 'failed' : 'skipped'} ${domain}: ${result.reason}`).join('')}` }

// RECORD has three CSV fields. A quoted file name can include commas and escaped
// quotes. Reject ambiguous rows, including multiline names.
export function wheelRow(line) {
  const fields = []
  let offset = 0
  for (let i = 0; i < 3; i++) {
    const quoted = line[offset] === '"'
    let field = ''
    if (quoted) {
      offset++
      for (;;) {
        const end = line.indexOf('"', offset)
        if (end < 0) return []
        field += line.slice(offset, end)
        offset = end + 1
        if (line[offset] !== '"') break
        field += '"'
        offset++
      }
    } else {
      const end = line.indexOf(',', offset)
      field = line.slice(offset, end === -1 ? line.length : end)
      if (field.includes('"')) return []
      offset += field.length
    }
    if (i < 2 ? line[offset++] !== ',' : offset !== line.length) return []
    fields.push(field)
  }
  return fields
}
