import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { gate } from '../sql-gate.mjs'
import { sqlList } from '../sql-list.mjs'
import { checkStart } from '../start-check.mjs'
import { manifest, REPO, tempDir, writeTree } from './helpers.mjs'

function fixture(t, packages) {
  const out = join(tempDir(t), 'out')
  writeTree(out, { 'index.json': { extensions: Object.keys(packages).sort() } })
  for (const [id, source] of Object.entries(packages)) {
    writeTree(join(out, id), { 'package.json': manifest(id), 'index.cjs': source })
  }
  return out
}

test('activates shipped SDK code once, records startup SQL and stops background timers', async t => {
  const out = fixture(t, {
    demo: `exports.activate = ({ workspace, features }) => {
      if (process.env.PRIVATE_BUILD_DATA) throw new Error('Inherited private environment')
      const db = workspace.openStore()
      db.exec('CREATE TABLE items (id INTEGER)')
      db.close()
      require('./queue.cjs')(workspace.openStore(), 'SELECT id FROM items')
      features.register('demo', {})
      setInterval(() => {}, 1000)
    }`,
    managed: 'throw new Error("managed package")',
    data: 'throw new Error("no main")'
  })
  writeTree(out, {
    'demo/queue.cjs': 'module.exports = (db, sql) => db.prepare(sql).all()',
    'managed/extension.json': { id: 'managed', version: '1.0.0' },
    'data/package.json': manifest('data', { main: undefined, contributes: {} })
  })
  const recordings = tempDir(t)
  execFileSync(process.execPath, [join(REPO, 'tools/start-check.mjs'), '--out', out], {
    env: { ...process.env, PRIVATE_BUILD_DATA: 'fixture', NODE_OPTIONS: '--require=' + JSON.stringify(join(REPO, 'tools/sql-record.cjs')), ATELIER_SQL_RECORDINGS: recordings }
  })
  const list = sqlList(out, recordings)
  const demo = list.packages.find(pkg => pkg.id === 'demo')
  const site = demo.sites.find(item => item.file === 'queue.cjs')
  assert.equal(site.kind, 'recorded')
  assert.deepEqual(site.statements, ['SELECT id FROM items'])
  const dir = tempDir(t), failures = []
  writeTree(dir, { 'sql-list.json': list })
  const passed = await gate({ out, dist: tempDir(t), artifact: join(dir, 'sql-list.json'),
    log: message => failures.push(message),
    check: async ({ statements }) => ({ applicable: true, results: statements.map(sql => ({
      approved: sql !== 'SELECT id FROM items', unknown: false, missingTables: [], missingRights: []
    })) })
  })
  assert.equal(passed, false)
  assert.match(failures.join('\n'), /demo@1.0.0 queue.cjs:1 unapproved .*SELECT id FROM items/)
  assert.deepEqual(await Promise.all([checkStart({ out }), checkStart({ out })]), [[], []])
})

test('reports each failure with its package and the shipped frame, even after an early child exit', async t => {
  const out = fixture(t, {
    absent: 'exports.activate = () => require("./missing.cjs")',
    async: 'exports.activate = async ctx => { ctx.workspace.openStore().exec("SELECT 1") }',
    broken: 'console.warn("an earlier warning"); exports.activate = ctx => require("./workspace.cjs").activateWorkspace(ctx)',
    duplicate: 'exports.activate = ({features}) => { features.register("demo", {}); features.register("demo", {}) }',
    early: 'process.exit(0)',
    missing: 'exports.activate = ({features}) => features.register("demo", {})',
    wrong: 'exports.activate = ({features}) => features.register("other", {})'
  })
  writeTree(out, {
    'broken/workspace.cjs': 'exports.activateWorkspace = ctx => require("./queue.cjs").createQueue(ctx.workspace.openStore())',
    'broken/queue.cjs': 'exports.createQueue = function createQueue(db) { db.exec("SELECT 1"); throw new Error("Unreviewed extension store statement") }',
    'missing/package.json': manifest('missing', { contributes: { features: ['demo'], commands: ['missing.read'] } })
  })
  const failures = await checkStart({ out })
  assert.equal(failures.length, 7)
  assert.match(failures[0], /absent@.*missing.cjs[\s\S]*index.cjs:1/)
  assert.match(failures[1], /async@.*synchronous[\s\S]*index.cjs:1/)
  assert.match(failures[2], /broken@.*Unreviewed extension store statement[\s\S]*createQueue.*queue.cjs:1[\s\S]*activateWorkspace.*workspace.cjs:1/)
  assert.match(failures[3], /duplicate@.*duplicate.*demo/)
  assert.match(failures[4], /early@.*index.cjs/)
  assert.match(failures[5], /missing@.*missing.read[\s\S]*index.cjs:1/)
  assert.match(failures[6], /wrong@.*other/)
})

test('a synchronous loop is stopped and the next package can activate', async t => {
  const out = fixture(t, {
    blocked: 'exports.activate = () => { while (true) {} }',
    healthy: 'exports.activate = ({commands}) => commands.register("healthy.read", () => {})'
  })
  writeTree(out, { 'healthy/package.json': manifest('healthy', { contributes: { commands: [{ command: 'healthy.read', title: 'Read' }] } }) })
  const failures = await checkStart({ out, timeoutMs: 1500 })
  assert.equal(failures.length, 1)
  assert.match(failures[0], /blocked@.*timed out[\s\S]*index.cjs:1/)
})
