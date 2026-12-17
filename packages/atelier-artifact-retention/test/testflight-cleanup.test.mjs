import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, lstatSync, existsSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupTestflight } from '../testflight-cleanup.mjs'

const formats = ['source.noindex', 'source']
const installs = ['node_modules', 'apps/mobile/node_modules']
const now = Date.now()
let root, outside
function install(source) {
  for (const name of installs) {
    mkdirSync(join(source, name), { recursive: true })
    writeFileSync(join(source, name, 'package.json'), name)
  }
  writeFileSync(join(source, 'code'), 'source')
}
function make(n, format, status, days, step = 'tests') {
  const dir = join(root, n + '-aaaaaaaaaaaa'), source = join(dir, format)
  install(source)
  mkdirSync(join(dir, 'App.xcarchive'))
  const record = JSON.stringify({ status, step, startedAt: new Date(now - days * 86400000).toISOString() })
  writeFileSync(join(dir, 'release.json'), record)
  return { dir, source, record }
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-cleanup-'))
  outside = join(root, 'outside')
  install(outside)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('cleans each eligible install once and preserves records, active runs and the last three archives across formats', () => {
  let n = 0
  const rows = formats.flatMap(format => [
    [make(++n, format, 'uploaded', 20), true, false],
    [make(++n, format, 'failed', 7), true, false],
    [make(++n, format, 'failed', 6), false, true],
    [make(++n, format, 'running', 20), false, true],
    ...['upload', 'unknown-step', '   '].map(step => [make(++n, format, 'failed', 20, step), false, true]),
    [make(++n, format, 'upload-unconfirmed', 20, 'upload'), false, true],
    [make(++n, format, 'unknown', 20), false, true],
    [make(++n, format, 'uploaded', 20), false, true, 'busy']
  ])
  for (const step of ['source', 'root-dependencies', 'sqlite-abi', 'mobile-dependencies', 'typecheck', 'mobile-sync', 'archive', 'verify-signature']) {
    rows.push([make(++n, formats[n % 2], 'failed', 7, step), true, false])
  }
  for (let i = 0; i < 3; i++) rows.push([make(++n, formats[i % 2], 'uploaded', i + 1), true, true])
  const processes = rows.filter(row => row[3] === 'busy').map(([run]) => run.source).join('\n')
  cleanupTestflight(root, { now, processes })
  assert.deepEqual(cleanupTestflight(root, { now, processes }).removed, [])
  for (const [{ dir, source, record }, cleaned, archived] of rows) {
    for (const path of installs) assert.equal(existsSync(join(source, path, 'package.json')), !cleaned)
    assert.equal(existsSync(join(dir, 'App.xcarchive')), archived)
    assert.equal(readFileSync(join(dir, 'release.json'), 'utf8'), record)
    assert.equal(readFileSync(join(source, 'code'), 'utf8'), 'source')
  }
})

test.each(formats)('refuses ambiguous, linked and swapped %s directories', format => {
  const both = make(1, format, 'failed', 10)
  const other = join(both.dir, formats.find(name => name !== format))
  install(other)
  const linked = ['', 'apps', 'apps/mobile', ...installs].map((part, i) => {
    const run = make(i + 2, format, 'failed', 10)
    const path = join(run.source, part)
    rmSync(path, { recursive: true })
    symlinkSync(join(outside, part), path)
    return path
  })
  const replacement = join(root, 'replacement')
  install(replacement)
  const swapped = make(7, format, 'uploaded', 10)
  const report = cleanupTestflight(root, { now, processes: '', remove(path, options) {
    rmSync(path, options)
    if (path === join(swapped.source, 'node_modules')) {
      renameSync(join(swapped.source, 'apps'), join(swapped.source, 'retired'))
      renameSync(join(replacement, 'apps'), join(swapped.source, 'apps'))
    }
  } })
  assert.ok(report.skipped.includes(both.dir))
  assert.ok(existsSync(join(both.dir, 'App.xcarchive')))
  for (const path of linked) assert.ok(lstatSync(path).isSymbolicLink())
  for (const source of [both.source, other]) {
    for (const path of installs) assert.ok(existsSync(join(source, path, 'package.json')))
  }
  for (const path of installs) assert.equal(readFileSync(join(outside, path, 'package.json'), 'utf8'), path)
  assert.equal(readFileSync(join(swapped.source, 'apps/mobile/node_modules/package.json'), 'utf8'), 'apps/mobile/node_modules')
})
