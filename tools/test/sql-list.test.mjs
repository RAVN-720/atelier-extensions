import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { selection } from '../affected.mjs'
import { sqlList } from '../sql-list.mjs'
import { manifest, REPO, tempDir, writeTree } from './helpers.mjs'

function fixture(t, source) {
  const root = tempDir(t), out = join(root, 'out'), records = join(root, 'records')
  writeTree(out, {
    'index.json': { extensions: ['demo'] },
    'demo/package.json': manifest('demo', { contributes: { views: [{ script: './view.js' }] } }),
    'demo/index.cjs': source,
    'demo/view.js': 'db.exec("view")',
    'demo/test/setup.cjs': 'db.exec("fixture")'
  })
  return { root, out, records }
}

test('literal SQL is scoped, folded and located without evaluating candidate code', t => {
  const source = [
    'throw new Error("must never execute")',
    'const name = "records"',
    'db.prepare("SELECT * FROM " + name)',
    'db["exec"](`DELETE FROM ${name}`)',
    'function read(name) { return db.prepare(name) }',
    'db.prepare(dynamic()); db.prepare(dynamic())',
    'const pattern = /foo/; pattern.exec("bar")'
  ].join('\n')
  const { out } = fixture(t, source)
  const [{ sites }] = sqlList(out).packages
  assert.deepEqual(sites.map(s => [s.file, s.line, s.kind, s.statements]), [
    ['index.cjs', 3, 'static', ['SELECT * FROM records']],
    ['index.cjs', 4, 'static', ['DELETE FROM records']],
    ['index.cjs', 5, 'unverified', []],
    ['index.cjs', 6, 'unverified', []],
    ['index.cjs', 6, 'unverified', []]
  ])
  assert.equal(new Set(sites.map(s => s.key)).size, 5)
  writeTree(out, { 'demo/index.cjs': '\n' + source })
  assert.deepEqual(sqlList(out).packages[0].sites.map(s => s.key), sites.map(s => s.key))
})

test('test recordings match shipped bytes and exact offsets, including two calls on one line', t => {
  const source = 'module.exports = (db, plan) => { db.prepare(plan.sql); if (plan.extra) db.prepare(plan.extra) }'
  const { root, out, records } = fixture(t, source)
  writeTree(root, {
    'packages/demo/index.cjs': source,
    'packages/demo/plan.json': [{ sql: 'SELECT 2' }, { sql: 'SELECT 1' }, { sql: 'SELECT 2' }],
    'packages/demo/unshipped.cjs': 'module.exports = db => db.prepare("SELECT 77")',
    'packages/demo/run.test.cjs': `
      const db = { prepare() {} }
      db.prepare('CREATE TABLE fixture(dummy TEXT)')
      require('./unshipped.cjs')(db)
      for (const plan of require('./plan.json')) require('./index.cjs')(db, plan)
    `
  })
  const baseline = sqlList(out)
  execFileSync(process.execPath, ['--require', join(REPO, 'tools/sql-record.cjs'), 'packages/demo/run.test.cjs'],
    { cwd: root, env: { ...process.env, NODE_OPTIONS: '', ATELIER_SQL_RECORDINGS: records } })
  const list = sqlList(out, records)
  assert.equal(list.digest, baseline.digest)
  assert.deepEqual(list.packages[0].sites.map(site => [site.kind, site.statements]),
    [['recorded', ['SELECT 1', 'SELECT 2']], ['unverified', []]])
  assert.deepEqual(sqlList(out, records), list)
  writeTree(out, { 'demo/index.cjs': source + '\n' })
  assert.deepEqual(sqlList(out, records).packages, baseline.packages)
})

test('rejects incomplete inventories, invalid versions and unreadable JavaScript', t => {
  const { out } = fixture(t, 'const x = 1')
  for (const extensions of [[], ['demo', 'demo']]) {
    writeTree(out, { 'index.json': { extensions } })
    assert.throws(() => sqlList(out), /inventory/)
  }
  writeTree(out, { 'index.json': { extensions: ['demo'] }, 'demo/package.json': manifest('demo', { version: 'x' }) })
  assert.throws(() => sqlList(out), /version/)
  writeTree(out, { 'demo/package.json': manifest('demo'), 'demo/index.cjs': 'db.prepare(' })
  assert.throws(() => sqlList(out), /parse/)
})

test('owner metrics bumps exercise the shipped service in affected tests', () => {
  assert(selection(['packages/atelier-owner-metrics/package.json'], new Map()).checks.includes('tools/test/owner-sql.test.mjs'))
})
