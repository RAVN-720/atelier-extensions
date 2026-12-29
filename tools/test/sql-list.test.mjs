import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { selection } from '../affected.mjs'
import { applyExemptions, sqlList } from '../sql-list.mjs'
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

test('argument-free and non-string literal calls cannot be SQL', t => {
  const { out } = fixture(t, [
    'session.prepare()', 'spec.prepare({ options })', 'db.exec([1])', 'db.prepare(function () {})',
    'db.exec(() => 1)', 'db.prepare(42)', 'db.prepare(-2)', 'db.exec((/x/))', 'db.prepare(plan.sql)',
    'let mixed = /test/', 'mixed = db', 'mixed.exec(plan.update)'
  ].join(';'))
  assert.deepEqual(sqlList(out).packages[0].sites.map(site => site.call), ['db.prepare(plan.sql)', 'mixed.exec(plan.update)'])
})

test('recording distinguishes receivers and arguments without changing this or evaluation order', t => {
  const source = `
    module.exports = (pattern, row, db, events) => {
      const read = () => { events.push('receiver'); return db }
      const arg = () => { events.push('argument'); return row.sql }
      pattern.exec(row.text)
      pattern.exec('abc')
      db.prepare(row.count)
      for (const value of [row.count, row.sql]) db.prepare(value)
      row.absent?.prepare(arg()).all()
      row.prepare?.(arg())
      return read()['prepare'](arg(), 3)
    }`
  const { root, out, records } = fixture(t, source)
  writeTree(root, {
    'packages/demo/index.cjs': source,
    'packages/demo/run.test.cjs': `
      const assert = require('node:assert/strict')
      const events = []
      const db = { get prepare() {
        events.push('getter')
        return function(value, n) {
          assert.equal(this, db)
          events.push('invoke')
          return n
        }
      } }
      const row = { text: 'SELECT fixture', sql: 'SELECT 1', count: 2 }
      assert.equal(require('./index.cjs')(/abc/, row, db, events), 3)
      assert.deepEqual(events, [...Array(3).fill(['getter', 'invoke']).flat(), 'receiver', 'getter', 'argument', 'invoke'])
    `
  })
  execFileSync(process.execPath, ['--require', join(REPO, 'tools/sql-record.cjs'), 'packages/demo/run.test.cjs'],
    { cwd: root, env: { ...process.env, NODE_OPTIONS: '', ATELIER_SQL_RECORDINGS: records } })
  const list = sqlList(out, records)
  assert.deepEqual(list.packages[0].sites.map(site => [site.kind, site.statements]), [
    ['nonSql', []], ['nonSql', []], ['nonSql', []], ['recorded', ['SELECT 1']],
    ['unverified', []], ['unverified', []], ['recorded', ['SELECT 1']]
  ])
  const entry = { package: 'demo', file: 'index.cjs', call: 'db.prepare(value)', reason: 'Wrong claim' }
  writeTree(root, { 'exceptions.json': [entry] })
  assert.throws(() => applyExemptions(list, join(root, 'exceptions.json')), /Unused/)
})

test('reviewed exemptions match package, file and exact unresolved call only', t => {
  const { root, out } = fixture(t, 'helper.prepare(item.key); db.prepare("SELECT 1")')
  const entry = { package: 'demo', file: 'index.cjs', call: 'helper.prepare(item.key)', reason: 'A queue key' }
  function apply(entries) {
    writeTree(root, { 'exceptions.json': entries })
    return applyExemptions(sqlList(out), join(root, 'exceptions.json')).packages[0].sites
  }
  assert.deepEqual(apply([entry]).map(site => site.kind), ['exempt', 'static'])
  assert.throws(() => apply([entry, entry]), /Unused/)
  // The same entry stays valid when this run's tests already proved the call is not SQL.
  const observed = sqlList(out)
  observed.packages[0].sites[0].kind = 'nonSql'
  writeTree(root, { 'exceptions.json': [entry] })
  assert.deepEqual(applyExemptions(observed, join(root, 'exceptions.json')).packages[0].sites.map(site => site.kind), ['nonSql', 'static'])
  for (const patch of [{ package: 'other' }, { file: 'other.js' }, { call: 'helper.prepare( item.key )' },
    { call: 'db.prepare("SELECT 1")' }, { reason: ' ' }, { extra: 'x' }]) {
    assert.throws(() => apply([{ ...entry, ...patch }]), /SQL exemption/)
  }
})
