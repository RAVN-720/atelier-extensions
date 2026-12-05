import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { contentSha, contentShaOfDirectory } from '../content-sha.mjs'
import { tempDir, writeTree } from './helpers.mjs'

// Vectors were computed with core's contentSha (src/main/extensions/content-hash.ts); see content-sha-vectors.json.
const vectors = JSON.parse(readFileSync(new URL('./content-sha-vectors.json', import.meta.url), 'utf8'))
const filesOf = c => c.files.map(f => ({ path: f.path, bytes: f.base64 !== undefined ? Buffer.from(f.base64, 'base64') : Buffer.from(f.text, 'utf8') }))

for (const c of vectors.cases) {
  test(`core parity: ${c.name}`, () => {
    if (c.throws) assert.throws(() => contentSha(filesOf(c)))
    else assert.equal(contentSha(filesOf(c)), c.sha)
  })
}

test('empty input hashes the empty stream', () => {
  assert.equal(contentSha([]), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
})

test('directory hash equals the hash of its files', t => {
  const dir = tempDir(t)
  const c = vectors.cases.find(item => item.name === 'utf8 paths sort by bytes')
  writeTree(dir, Object.fromEntries(filesOf(c).map(f => [f.path, f.bytes])))
  assert.equal(contentShaOfDirectory(dir), c.sha)
})

test('directory hash refuses exec bits, symlinks and hidden files', t => {
  const exec = tempDir(t)
  writeTree(exec, { 'bin/tool.mjs': 'x' })
  chmodSync(join(exec, 'bin/tool.mjs'), 0o755)
  assert.throws(() => contentShaOfDirectory(exec), /executable bit/)
  const link = tempDir(t)
  writeTree(link, { 'a.txt': 'a' })
  symlinkSync('a.txt', join(link, 'b.txt'))
  assert.throws(() => contentShaOfDirectory(link), /symlink/)
  const hidden = tempDir(t)
  writeTree(hidden, { '.DS_Store': '' })
  assert.throws(() => contentShaOfDirectory(hidden), /invalid package path/)
})
