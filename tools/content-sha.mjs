#!/usr/bin/env node
// Content hash the daemon stores in install receipts (docs/extensions.md, "Source and manifest foundations"):
// paths sorted by UTF-8 bytes; each record is UTF8(path) || 0x00 || ASCII(lowercase hex SHA-256 of the bytes),
// concatenated with no separator; the result is the lowercase hex SHA-256 of that stream. Empty input hashes the empty stream.
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { assertPackageEntries, inventory, readFiles } from './lib/rules.mjs'

/** @param {ReadonlyArray<{ path: string, bytes: Uint8Array }>} files */
export function contentSha(files) {
  assertPackageEntries(files.map(file => ({ path: file.path, size: file.bytes.byteLength })))
  const hash = createHash('sha256')
  for (const file of [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')))) {
    hash.update(file.path, 'utf8').update('\0').update(createHash('sha256').update(file.bytes).digest('hex'), 'ascii')
  }
  return hash.digest('hex')
}

/** Throws on anything the daemon's readPackageDirectory refuses (links, exec bits, hidden or aliased paths, limits). */
export function contentShaOfDirectory(dir) {
  const { files, problems } = inventory(dir)
  if (problems.length) throw new Error(problems.join('\n'))
  return contentSha(readFiles(files))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dirs = process.argv.slice(2)
  if (!dirs.length) { console.error('usage: node tools/content-sha.mjs <package-dir> [...]'); process.exit(2) }
  for (const dir of dirs) console.log(`${contentShaOfDirectory(dir)}  ${dir}`)
}
