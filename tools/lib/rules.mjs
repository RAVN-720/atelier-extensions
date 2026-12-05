// Package rules shared by the tools. Mirrors the daemon's src/shared/extension-package.ts;
// CI must refuse everything the daemon would refuse when it reads the dist branch.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const LIMITS = Object.freeze({ files: 500, fileBytes: 5 * 1024 * 1024, totalBytes: 20 * 1024 * 1024, manifestBytes: 64 * 1024, indexBytes: 64 * 1024 })
export const EXTENSION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
/** Same alias key as the daemon: two paths with one key are the same file on some host. */
export const packagePathKey = path => path.normalize('NFD').toLowerCase()

export function assertPackagePath(path) {
  if (typeof path !== 'string' || !path || path.length > 1024 || /[\\\x00-\x1f\x7f-\x9f:]/u.test(path) || /[\ud800-\udfff]/u.test(path)
    || path.split('/').some(part => !part || part.startsWith('.'))) throw new Error(`invalid package path: ${JSON.stringify(path)}`)
}

/** Stricter than the daemon: dist paths are NFC so every host spells them the same way. */
export function assertDistPath(path) {
  assertPackagePath(path)
  if (path.normalize('NFC') !== path) throw new Error(`path is not NFC: ${JSON.stringify(path)}`)
}

export function packageFileLimit(path) {
  return path === 'extension.json' ? LIMITS.manifestBytes : path === 'index.json' ? LIMITS.indexBytes : LIMITS.fileBytes
}

/** Count, size and alias checks over a complete inventory, including file/directory collisions. */
export function assertPackageEntries(entries) {
  if (entries.length > LIMITS.files) throw new Error(`too many files: ${entries.length} > ${LIMITS.files}`)
  const paths = new Map()
  let total = 0
  for (const { path, size } of entries) {
    assertPackagePath(path)
    if (!Number.isSafeInteger(size) || size < 0 || size > packageFileLimit(path)) throw new Error(`file too large: ${path} (${size} bytes > ${packageFileLimit(path)})`)
    total += size
    if (total > LIMITS.totalBytes) throw new Error(`package too large: over ${LIMITS.totalBytes} bytes`)
    const parts = path.split('/')
    for (let i = 1; i <= parts.length; i++) {
      const spelling = parts.slice(0, i).join('/'), key = packagePathKey(spelling), file = i === parts.length, previous = paths.get(key)
      if (previous && (previous.spelling !== spelling || previous.file || file)) throw new Error(`duplicate or aliased path: ${path}`)
      paths.set(key, { spelling, file })
    }
  }
}

/** Walks a directory without following links. Returns files plus every problem found (never throws on content). */
export function inventory(dir) {
  const files = [], problems = []
  const walk = (directory, prefix) => {
    for (const raw of readdirSync(directory, { encoding: 'buffer' }).sort(Buffer.compare)) {
      let name
      try { name = new TextDecoder('utf-8', { fatal: true }).decode(raw) } catch { problems.push(`${prefix}<non-UTF-8 name>: invalid name`); continue }
      const path = prefix + name, full = join(directory, name)
      try { assertDistPath(path) } catch (error) { problems.push(error.message); continue }
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) problems.push(`${path}: symlink`)
      else if (stat.isDirectory()) walk(full, path + '/')
      else if (!stat.isFile()) problems.push(`${path}: not a regular file`)
      else {
        if (stat.mode & 0o111) problems.push(`${path}: executable bit set (mode ${(stat.mode & 0o777).toString(8)})`)
        if (stat.nlink !== 1) problems.push(`${path}: hard link`)
        files.push({ path, size: stat.size, full })
      }
    }
  }
  walk(dir, '')
  return { files, problems }
}

export function readFiles(entries) {
  return entries.map(entry => ({ path: entry.path, bytes: readFileSync(entry.full) }))
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  return 0
}
