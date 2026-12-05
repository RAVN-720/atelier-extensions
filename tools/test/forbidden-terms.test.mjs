import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { formatHits, parseAllow, parseTerms, scan, scanFile } from '../forbidden-terms.mjs'
import { REPO, tempDir, writeTree } from './helpers.mjs'

const SECRET = 'Zyxwv-Secret'

function repo(t, files) {
  const root = tempDir(t)
  writeTree(root, files)
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
  execFileSync('git', ['add', '-A'], { cwd: root })
  return root
}

test('parseTerms: one case-insensitive expression per line, invalid ones literal, blanks skipped', () => {
  const terms = parseTerms(`\n${SECRET}\n  \nfoo\\d+bar\n(unclosed\n`)
  assert.equal(terms.length, 3)
  assert.ok(terms[0].test('zyxwv-secret'))
  assert.ok(terms[1].test('FOO12BAR'))
  assert.ok(terms[2].test('x (unclosed y'))
})

test('scanFile reports line numbers and term indexes, and the path itself as line 0', () => {
  const terms = parseTerms(`alpha\n${SECRET}`)
  assert.deepEqual(scanFile('docs/zyxwv-secret.md', Buffer.from('one\nsay ALPHA\nthree'), terms), [
    { path: 'docs/zyxwv-secret.md', line: 0, term: 2 }, { path: 'docs/zyxwv-secret.md', line: 2, term: 1 }])
})

test('scanFile looks inside gzip archives', () => {
  assert.equal(scanFile('vendor/sdk.tgz', gzipSync(Buffer.from(`x\n${SECRET}`)), parseTerms(SECRET)).length, 1)
})

test('scan covers tracked files and extra dirs; the allow list exempts path:line pairs', t => {
  const root = repo(t, { 'README.md': `ok\n${SECRET}\n`, 'CODEOWNERS': `* @${SECRET}\n`, '.forbidden-terms-allow': '# owners\nCODEOWNERS:1\n' })
  writeTree(root, { 'out/pkg/README.md': SECRET, 'untracked.txt': SECRET })
  const { hits } = scan({ root, terms: parseTerms(SECRET), tracked: true, dirs: ['out'] })
  assert.deepEqual(hits.map(h => `${h.path}:${h.line}`), ['README.md:2', 'out/pkg/README.md:1'])
})

test('scan refuses an empty term list', t => {
  assert.throws(() => scan({ root: repo(t, { a: 'b' }), terms: parseTerms('  \n'), tracked: true }), /FORBIDDEN_TERMS is empty/)
})

test('parseAllow rejects entries without a line number', () => {
  assert.deepEqual([...parseAllow('a.md:3 # why\n\nb/c.md:10')], ['a.md:3', 'b/c.md:10'])
  assert.throws(() => parseAllow('a.md'), /expected path:line/)
})

test('formatHits withholds a file name that matches a term', () => {
  const list = ['a.md', 'zyxwv-secret.md']
  const lines = formatHits([{ path: 'a.md', line: 3, term: 1 }, { path: 'zyxwv-secret.md', line: 0, term: 1 }, { path: 'zyxwv-secret.md', line: 4, term: 1 }], list)
  assert.deepEqual(lines, ['a.md:3: forbidden term #1', '<scanned file #2, name withheld>:0: forbidden term #1', '<scanned file #2, name withheld>:4: forbidden term #1'])
})

test('CLI fails on a hit and never prints the term or the matching text', t => {
  // The real tool, copied into a temp repo so it scans that repo.
  const root = repo(t, { 'notes.md': `hello ${SECRET} world\n`, 'tools/forbidden-terms.mjs': readFileSync(join(REPO, 'tools/forbidden-terms.mjs')) })
  const run = spawnSync(process.execPath, ['tools/forbidden-terms.mjs', '--tracked'], { cwd: root, env: { ...process.env, FORBIDDEN_TERMS: `other\n${SECRET}` }, encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /notes\.md:1: forbidden term #2/)
  assert.ok(!(run.stdout + run.stderr).toLowerCase().includes(SECRET.toLowerCase()))
  const empty = spawnSync(process.execPath, ['tools/forbidden-terms.mjs'], { cwd: root, env: { ...process.env, FORBIDDEN_TERMS: '' }, encoding: 'utf8' })
  assert.equal(empty.status, 1)
  assert.match(empty.stderr, /FORBIDDEN_TERMS is empty/)
})
