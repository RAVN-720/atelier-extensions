// Filesystem guards and the existing on-disk retention report format.
import { execFile } from 'node:child_process'
import { appendFileSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'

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

/** lstat on every child: symlinks are unlinked, never traversed. Partial bytes
 * count only successful unlinks, so a failed attempt can safely be retried. */
export function removeEntry(path, unlink = unlinkSync, deferred = [], lstat = lstatSync) {
  let bytes = 0
  function walk(current) {
    let stat
    try { stat = lstat(current) } catch (error) { if (missing(error)) return; throw error }
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      // Keep ignore proof and tool identity until payload deletion completes,
      // so interruption does not hide remaining content from the next prune.
      const children = readdirSync(current), markers = ['CACHEDIR.TAG', 'PKG-INFO', '.gitignore', 'pyvenv.cfg', ...deferred]
      for (const child of children.filter(name => !markers.includes(name))) walk(join(current, child))
      for (const marker of markers) if (children.includes(marker)) walk(join(current, marker))
      try { rmdirSync(current) } catch (error) { if (!missing(error)) throw error }
    } else {
      // Some platforms report no block count; the apparent size is the remaining estimate.
      try { unlink(current); bytes += Number.isFinite(stat.blocks) ? stat.blocks * 512 : stat.size } catch (error) { if (!missing(error)) throw error }
    }
  }
  try { walk(path); return { bytes } } catch (error) { return { bytes, error: errorText(error) } }
}

/** `extra` adds mechanism-specific fields (such as archive locations) to the history line. */
export function writeRetentionReport(data, report, { latestName = 'latest.json', domainTag, extra = {} } = {}) {
  if (!/^[a-z0-9-]+\.json$/.test(latestName)) throw new Error('Invalid report filename')
  const root = join(data, 'artifact-retention')
  if (lexicalExists(root) && !lstatSync(root).isDirectory()) throw new Error('Report directory is not a directory')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const temp = join(root, `latest-${randomUUID()}.tmp`)
  writeFileSync(temp, JSON.stringify(report, null, 2), { mode: 0o600, flag: 'wx' })
  renameSync(temp, join(root, latestName))
  const history = join(root, 'history.jsonl')
  if (lexicalExists(history)) { if (!lstatSync(history).isFile()) throw new Error('History is not a regular file'); if (lstatSync(history).size > 2 * 1024 ** 2) renameSync(history, join(root, 'history.1.jsonl')) }
  appendFileSync(history, JSON.stringify({ ...(domainTag ? { domain: domainTag, deletedCount: Object.values(report.domains).reduce((sum, result) => sum + (result.deletedCount ?? result.deleted.length), 0) } : {}), at: report.at, freedBytes: report.freedBytes, availableBefore: report.availableBefore, availableAfter: report.availableAfter, deleted: Object.fromEntries(Object.entries(report.domains).map(([domain, result]) => [domain, result.deleted.slice(0, domainTag ? 200 : undefined).map(entry => entry.name)])), skipped: Object.fromEntries(Object.entries(report.domains).filter(([, result]) => result.reason && result.status !== 'failed').map(([domain, result]) => [domain, result.reason])), failures: Object.fromEntries(Object.entries(report.domains).filter(([, result]) => result.status === 'failed').map(([domain, result]) => [domain, result.reason ?? 'unknown'])), ...extra }) + '\n', { mode: 0o600 })
}

export const gb = bytes => `${((bytes || 0) / 1024 ** 3).toFixed(2)} GB`
export function summaryLine(report) { return `freed ${gb(report.freedBytes)}; available ${gb(report.availableBefore)} → ${gb(report.availableAfter)}${report.disabled ? '; disabled' : ''}${report.error ? `; error: ${report.error}` : ''}${Object.entries(report.domains || {}).filter(([, result]) => result.reason).map(([domain, result]) => `; ${result.status === 'failed' ? 'failed' : 'skipped'} ${domain}: ${result.reason}`).join('')}` }

