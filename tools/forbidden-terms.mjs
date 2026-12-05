#!/usr/bin/env node
// Fails when a tracked file (or a staged dist tree) contains a forbidden term.
// Terms come only from the FORBIDDEN_TERMS environment variable (an Actions secret): one per line, each a
// case-insensitive regular expression (a line that is not a valid expression is matched literally).
// Output names file:line and the term's 1-based index, never the term or the matching text.
//   node tools/forbidden-terms.mjs [--tracked] [--dir <path>]...
// Exemptions: .forbidden-terms-allow lists `path:line` pairs (repository-relative), one per line; `#` starts a comment.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const ALLOW_FILE = '.forbidden-terms-allow'

export function parseTerms(value) {
  return (value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    try { return new RegExp(line, 'iu') } catch { return new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu') }
  })
}

export function parseAllow(text) {
  const allowed = new Set()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    if (!/^.+:\d+$/.test(line)) throw new Error(`${ALLOW_FILE}: expected path:line, got an invalid entry`)
    allowed.add(line)
  }
  return allowed
}

/** Text to scan: gzip archives (vendored tarballs) are decompressed so their contents are covered too. */
function textOf(bytes, path) {
  if (/\.(?:tgz|gz)$/i.test(path)) { try { bytes = gunzipSync(bytes) } catch { /* scan raw bytes */ } }
  return Buffer.from(bytes).toString('utf8').normalize('NFC')
}

/** Returns hits as { path, line, term } (line 0 = the path itself). */
export function scanFile(path, bytes, terms) {
  const hits = []
  terms.forEach((term, index) => { if (term.test(path.normalize('NFC'))) hits.push({ path, line: 0, term: index + 1 }) })
  textOf(bytes, path).split('\n').forEach((text, i) => {
    terms.forEach((term, index) => { if (term.test(text)) hits.push({ path, line: i + 1, term: index + 1 }) })
  })
  return hits
}

export function trackedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
}

export function treeFiles(dir) {
  const files = []
  const walk = current => {
    for (const name of readdirSync(current).sort()) {
      const full = join(current, name), stat = lstatSync(full)
      if (stat.isDirectory()) { if (name !== '.git') walk(full) } else files.push(full)
    }
  }
  walk(dir)
  return files
}

export function scan({ root = REPO_ROOT, terms, tracked = false, dirs = [] }) {
  if (!terms.length) throw new Error('FORBIDDEN_TERMS is empty; refusing to pass without a term list')
  const allowPath = join(root, ALLOW_FILE)
  const allowed = existsSync(allowPath) ? parseAllow(readFileSync(allowPath, 'utf8')) : new Set()
  const paths = new Set()
  if (tracked) for (const path of trackedFiles(root)) paths.add(path)
  for (const dir of dirs) for (const full of treeFiles(resolve(root, dir))) paths.add(relative(root, full))
  const hits = [], list = [...paths].sort()
  for (const path of list) {
    const full = join(root, path)
    if (!existsSync(full) || lstatSync(full).isDirectory()) continue
    const bytes = lstatSync(full).isSymbolicLink() ? Buffer.alloc(0) : readFileSync(full)
    for (const hit of scanFile(path, bytes, terms)) if (!allowed.has(`${hit.path}:${hit.line}`)) hits.push(hit)
  }
  return { hits, scanned: list.length, list }
}

/** file:line per hit; a file whose name matches a term is shown by its position in the scan list instead. */
export function formatHits(hits, list) {
  const withheld = new Set(hits.filter(hit => hit.line === 0).map(hit => hit.path))
  return hits.map(hit => `${withheld.has(hit.path) ? `<scanned file #${list.indexOf(hit.path) + 1}, name withheld>` : hit.path}:${hit.line}: forbidden term #${hit.term}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), dirs = []
  for (let i = 0; i < args.length; i++) if (args[i] === '--dir') dirs.push(args[++i])
  const tracked = args.includes('--tracked') || !dirs.length
  try {
    const { hits, scanned, list } = scan({ terms: parseTerms(process.env.FORBIDDEN_TERMS), tracked, dirs })
    for (const line of formatHits(hits, list)) console.error(line)
    if (hits.length) { console.error(`forbidden-terms: ${hits.length} hit(s) in ${scanned} file(s)`); process.exit(1) }
    console.log(`forbidden-terms: ok (${scanned} files)`)
  } catch (error) { console.error(`forbidden-terms: ${error.message}`); process.exit(1) }
}
