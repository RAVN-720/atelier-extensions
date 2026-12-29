import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { compareSql, gate, production } from '../sql-gate.mjs'
import { sqlList } from '../sql-list.mjs'
import { manifest, tempDir, writeTree } from './helpers.mjs'

const approved = { approved: true, unknown: false, missingTables: [], missingRights: [] }
const result = (...results) => ({ applicable: true, results })
function fixture(t, before, after) {
  const root = tempDir(t), out = join(root, 'out'), dist = join(root, 'dist'), cache = join(root, 'cache')
  const write = (dir, source, version) => writeTree(dir, {
    'index.json': { extensions: ['demo'] },
    'demo/package.json': manifest('demo', { version }), 'demo/index.cjs': source
  })
  write(dist, before, '1.0.0')
  write(out, after, '1.1.0')
  const logs = []
  const run = (check, list = sqlList(out), readOnly = true, entries = []) => {
    writeTree(root, { 'sql-list.json': list, 'sql-exempt.json': entries })
    return gate({ out, dist, exemptions: join(root, 'sql-exempt.json'), artifact: join(root, 'sql-list.json'), cache, check, log: line => logs.push(line), readOnly })
  }
  return { out, dist, cache, write, logs, run }
}

test('unchanged SQL makes no requests and inherited gaps get just one summary', async t => {
  const source = 'db.prepare("SELECT 1")\ndb.exec(plan.sql)\ndb.exec(plan.sql)'
  const { run, logs, out, write, cache } = fixture(t, source, '\n' + source)
  assert(await run(() => assert.fail('no new statements')))
  assert.deepEqual(logs, ['existing demo@1.1.0 unverified call sites 2'])
  assert(!existsSync(cache))
  write(out, 'db.prepare("SELECT 2")', '1.0.0')
  assert(await run(() => assert.fail('unchanged version')))
})

test('only sends the distinct new SQL and reports missing columns and unknown reasons', async t => {
  const source = 'db.prepare("SELECT 1")'
  const { run, logs } = fixture(t, source, source + '\ndb.prepare("SELECT x FROM logs")\ndb.prepare("SELECT 2")\ndb.prepare("SELECT 2")')
  const calls = []
  assert(!await run(({ statements }) => {
    calls.push(statements)
    return result({ ...approved, missingColumns: ['x'] }, { ...approved, unknown: true, reason: 'timeout' })
  }))
  assert.deepEqual(calls, [['SELECT x FROM logs', 'SELECT 2']])
  assert.equal(logs.length, 2)
  assert.match(logs[0], /index.cjs:2 missing column x/)
  assert.match(logs[1], /index.cjs:3 unknown .*timeout/)
})

test('only unresolved calls can have empty non-SQL marks or exact reviewed exemptions', async t => {
  const { out, run } = fixture(t, '', 'pattern.exec(value)\ndb.prepare("SELECT 1")')
  const list = sqlList(out)
  const [dynamic, literal] = list.packages[0].sites
  const check = () => result(approved)
  dynamic.kind = 'nonSql'
  assert(await run(check, list))
  dynamic.statements = ['SELECT 2']
  assert(!await run(check, list))
  dynamic.statements = []
  dynamic.kind = 'exempt'
  assert(!await run(check, list))
  const entry = { package: 'demo', file: 'index.cjs', call: 'pattern.exec(value)', reason: 'Pattern matcher' }
  assert(await run(check, list, true, [entry]))
  assert(!await run(check, list, true, [{ ...entry, call: 'pattern.exec(other)' }]))
  dynamic.kind = 'recorded'
  dynamic.statements = ['SELECT 1']
  assert(!await run(check, list, true, [entry]))
  literal.kind = 'nonSql'
  literal.statements = []
  assert(!await run(check, list))
})

test('an exemption never hides SQL recorded at an identical call in the same file', async t => {
  const { out, run, logs } = fixture(t, '', 'helper.exec(value)\nhelper.exec(value)')
  const list = sqlList(out)
  const [a, b] = list.packages[0].sites
  a.kind = 'exempt'
  Object.assign(b, { kind: 'recorded', statements: ['SELECT 2'] })
  const entry = { package: 'demo', file: 'index.cjs', call: 'helper.exec(value)', reason: 'Pattern matcher' }
  assert(!await run(() => result({ ...approved, approved: false }), list, true, [entry]))
  assert.match(logs[0], /index.cjs:2 unapproved .*SELECT 2/)
})

test('a previously resolved argument becoming opaque is a new gap', async t => {
  const { run, logs } = fixture(t, 'const query = "SELECT 1"; db.prepare(query)', 'const query = plan.sql; db.prepare(query)')
  assert(!await run(() => result()))
  assert.match(logs[0], /blocked .*unverified/)
})

test('new statements, unknown results and a second identical unverified call fail closed', async t => {
  const { run, logs } = fixture(t, 'db.prepare(sql)', [
    'db.prepare(sql)', 'db.prepare(sql)', 'db.exec("UPDATE checks SET n=1")',
    'db.prepare("SELECT * FROM absent")', 'db.prepare("SELECT 2")'
  ].join('\n'))
  assert(!await run(() => result({ ...approved, missingRights: ['UPDATE checks'] },
    { ...approved, missingTables: ['absent'] }, { ...approved, unknown: true })))
  assert.match(logs.filter(line => line.startsWith('blocked')).join('\n'), /index.cjs:2 unverified.*\n.*missing right UPDATE checks.*\n.*missing table absent.*\n.*unknown operation/)
  for (const data of [result(), result({}), { applicable: false, results: [] }, null]) {
    assert(!await run(() => data))
    assert.match(logs.at(-1), /unavailable or invalid/)
  }
})

test('a recording is new on cold start and reused only after the exact bytes reach dist', async t => {
  const source = 'db.prepare(query)'
  const { out, dist, write, run, cache } = fixture(t, source, source)
  const list = sqlList(out)
  Object.assign(list.packages[0].sites[0], { kind: 'recorded', statements: ['SELECT 5'] })
  const rejected = () => result({ ...approved, approved: false })
  assert(!await run(rejected, list, false))
  assert(!existsSync(cache))
  assert(await run(() => result(approved), list, false))
  assert.equal(readdirSync(cache).length, 1)
  assert(!await run(rejected, list))
  write(dist, source, '1.1.0')
  write(out, source, '1.2.0')
  const next = { ...sqlList(out) }
  next.packages[0].sites = list.packages[0].sites
  assert(await run(rejected, next))
  write(dist, source + '\n', '1.1.0')
  assert(!await run(rejected, next))
})

test('digest and inventory bind the list even if all SQL has been removed from the artifact', async t => {
  const { run, out, logs } = fixture(t, '', 'db.exec("SELECT 1")')
  for (const alter of [list => list.digest = '', list => list.packages.pop(),
    list => list.packages[0].sites.pop(), list => list.packages[0].sites[0].statements = ['SELECT 2']]) {
    const list = sqlList(out)
    alter(list)
    assert(!await run(() => assert.fail('must not send'), list))
    assert.match(logs.at(-1), /invalid SQL artifact/)
  }
})

test('batches stay bounded and typed host fragments never change literal admission', async () => {
  const text = 'SELECT {{host.OWNER_TASK_IDS_SQL}}'
  const statements = Array.from({ length: 16 }, (_, i) => 'SELECT ' + i)
  const calls = []
  const candidate = { id: 'atelier-owner-metrics', version: '1.0.0',
    sites: [{ kind: 'static', statements }, { kind: 'recorded', statements: [text] }] }
  const check = input => { calls.push(input.statements); return result(...input.statements.map(() => approved)) }
  assert(await compareSql(candidate, undefined, check))
  assert.deepEqual(calls, [statements, [{ before: 'SELECT ', host: 'OWNER_TASK_IDS_SQL', after: '' }]])
  candidate.sites = [{ kind: 'static', statements: [text] }]
  assert(await compareSql(candidate, undefined, check))
  assert.deepEqual(calls.at(-1), [text])
})

test('only the authorization header receives the credential, never logs or errors', async t => {
  const root = tempDir(t), config = join(root, 'daemon.json')
  const token = 'fictional-credential'
  writeTree(root, { 'daemon.json': { url: 'https://coordinator.example.invalid/', token } })
  const input = { id: 'demo', statements: [] }
  const request = async (url, options) => {
    assert.equal(url.pathname, '/call')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, 'Bearer ' + token)
    assert.deepEqual(JSON.parse(options.body), { path: 'extensions.checkSql', input })
    return Response.json({ ok: true, result: result() })
  }
  assert.deepEqual(await production(input, { config, request }), result())
  const logs = []
  const broken = args => production(args, { config, request: () => { throw Error(token) } })
  const site = { file: 'index.cjs', line: 1, kind: 'static', statements: ['SELECT 1'] }
  assert(!await compareSql({ ...input, version: '1.0.0', sites: [site] }, undefined, broken, line => logs.push(line)))
  assert.match(logs[0], /unavailable or invalid/)
  assert(!logs.join('').includes(token))
  await assert.rejects(broken(input), { message: 'Production SQL check unavailable' })
})
