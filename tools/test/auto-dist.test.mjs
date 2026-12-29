import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkRelease, eligible } from '../auto-dist.mjs'
import { fingerprint, releaseInputs } from '../public-dist.mjs'
import { sqlList } from '../sql-list.mjs'
import { startCheck } from '../start-check.mjs'
import { manifest, tempDir, writeTree } from './helpers.mjs'

const head = 'a'.repeat(40)
const repo = { id: 1484715650, owner: { id: 96278763 }, full_name: 'RAVN-720/atelier-extensions', private: false, fork: false }
const build = { id: 123, repository: repo, head_repository: repo, head_sha: head, head_branch: 'main', event: 'push',
  path: '.github/workflows/prepare-dist.yml', status: 'completed', conclusion: 'success' }
const released = { ...build, event: 'workflow_dispatch', path: '.github/workflows/public-dist.yml' }

function fixture({ candidate = build, previous = [], advanced = false, tamper = false, hits = false, missing = false, entries = [], allow = () => true } = {}) {
  const requests = [], logs = [], checks = []
  let output, source, scanned = false
  const run = (command, args) => {
    if (command === 'git') {
      if (args.includes('clone')) {
        if (args.includes('--branch=main')) source = args.at(-1)
        mkdirSync(args.at(-1))
        if (args.includes('--branch=main')) writeTree(source, { 'tools/sql-exempt.json': entries })
        return ''
      }
      if (args.includes('rev-parse')) return head
      if (args.includes('ls-files')) return '100644 abc 0\tdata\0'
      if (args.includes('status')) return ''
    }
    assert.equal(command, 'gh')
    if (args[0] === 'api') {
      if (args[1].endsWith('/commits/dist')) return JSON.stringify({ sha: head })
      if (args[1].endsWith('/commits/main')) return JSON.stringify({ sha: advanced && scanned ? 'b'.repeat(40) : head })
      if (args[1].includes('/actions/')) return JSON.stringify({ workflow_runs: args[1].includes('/prepare-dist.') ? [candidate] : previous })
      return JSON.stringify(repo)
    }
    if (args[0] === 'run') {
      const out = args.at(-1)
      mkdirSync(out)
      if (args.includes('sql-list')) {
        assert(scanned)
        assert.equal(args[2], String(build.id))
        if (missing) throw new Error('artifact expired')
        writeTree(out, { 'sql-list.json': sqlList(join(source, 'out')) })
        return ''
      }
      writeTree(out, {
        'index.json': { extensions: ['demo'] },
        'demo/package.json': manifest('demo'),
        'demo/index.cjs': 'throw new Error("untrusted"); db.prepare("SELECT 1")'
      })
      output = fingerprint(out)
      return ''
    }
    assert.equal(args[0], 'workflow')
    assert(scanned)
    requests.push(args)
  }
  const scan = async ({ root }) => {
    if (hits) throw new Error('blocked')
    if (tamper) writeFileSync(join(root, 'out', 'index.json'), 'changed')
    scanned = true
  }
  const check = async input => {
    assert(scanned)
    checks.push(input)
    return { applicable: true, results: [{ approved: allow(), unknown: false, missingTables: [], missingRights: [] }] }
  }
  const options = { run, scan, check, cache: null, log: line => logs.push(line) }
  return { requests, logs, checks, options,
    check: checkOnly => checkRelease({...options,checkOnly}), output: () => output, cleaned: () => !source || !existsSync(source) }
}

test('a verified push can only dispatch the existing digest-bound publisher after scanning both trees', async () => {
  const f = fixture()
  await f.check()
  assert.deepEqual(f.requests, [['workflow','run','public-dist.yml','--repo',repo.full_name,'--ref','main','-f','source='+head,'-f','output='+f.output()]])
  assert(f.cleaned())
  assert.deepEqual(f.checks, [{ id: 'demo', statements: ['SELECT 1'] }])
})

test('a rehearsal, existing publication, stale run or failed scan cannot dispatch', async () => {
  for (const previous of [[released], [{...released,status:'queued'}], Array(3).fill({...released,conclusion:'failure'})]) {
    const f = fixture({previous})
    await f.check()
    assert.equal(f.requests.length,0)
  }
  const rehearsal = fixture({ previous: [released] })
  assert.match(await rehearsal.check(true), /scan passed/)
  assert.equal(rehearsal.requests.length,0)
  assert.equal(rehearsal.checks.length, 1)
  for (const key of ['advanced','tamper','hits']) {
    const f = fixture({ [key]: true })
    await assert.rejects(f.check())
    assert.equal(f.requests.length,0)
    assert(f.cleaned())
  }
  for (const patch of [{ head_sha:'b'.repeat(40) }, { head_branch:'other' }, { head_repository:{id:1} }, { event:'pull_request' }, { path:released.path }]) {
    assert.equal(eligible({...build,...patch},head,'prepare-dist.yml'),false)
  }
  const failed = fixture({ candidate:{ ...build, conclusion:'failure' } })
  await failed.check()
  assert.equal(failed.requests.length,0)
})

test('the push build has read permissions on a hosted runner and no publishing credentials', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/prepare-dist.yml', import.meta.url),'utf8')
  assert.match(workflow, /push:\s+branches: \[main\]/)
  assert.match(workflow, /runs-on: ubuntu-latest/)
  assert.match(workflow, /contents: read/)
  assert.match(workflow, /npm run test:affected && npm run stage && npm run verify/)
  // A package that cannot start fails this build, so the scanner never sees a successful run to dispatch.
  assert.match(workflow, /npm run verify \|\| exit 1\n\s+NODE_OPTIONS="--require=\$PWD\/tools\/sql-record.cjs" npm run check:start \|\| exit 1\n\s+node tools\/sql-list.mjs/)
  assert.doesNotMatch(workflow,/self-hosted|secrets\.|contents: write|pull_request/)
  const publish = readFileSync(new URL('../../.github/workflows/public-dist.yml', import.meta.url),'utf8')
  assert.match(publish, /npm run stage && npm run verify && npm run check:start\n/)
  assert.equal(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url),'utf8')).scripts['check:start'], 'node tools/start-check.mjs out')
})

function startFixture(t, packages) {
  const out = tempDir(t)
  writeTree(out, { 'index.json': { extensions: Object.keys(packages) } })
  for (const [id, { source, extra = {}, files = {} }] of Object.entries(packages)) {
    writeTree(out, { [id + '/package.json']: manifest(id, extra), [id + '/index.cjs']: source, ...Object.fromEntries(Object.entries(files).map(([name, text]) => [id + '/' + name, text])) })
  }
  return out
}

test('the hosted start check activates each staged package once and blocks any that cannot start', t => {
  const good = `exports.activate = ctx => {
    const db = ctx.workspace.openStore()
    // Lowercase and assembled at run time, so a source text scan would not see it.
    db.exec(['create table if not exists', 'demo', '(id TEXT PRIMARY KEY)'].join(' '))
    ctx.features.register('demo', {})
    ctx.commands.register('started.list', async () => db.prepare('SELECT id FROM demo').all())
    const timer = setInterval(() => {}, 1000)
    ctx.onDispose(() => clearInterval(timer))
    ctx.workspace.taskOutbox.subscribe(() => {})
  }`
  const out = startFixture(t, {
    started: { source: good, extra: { contributes: { features: ['demo'], commands: ['started.list'], background: true } } },
    thrown: { source: "exports.activate = () => { require('./queue.cjs').createQueue() }", files: { 'queue.cjs': "exports.createQueue = () => { throw new Error('Unreviewed extension store statement') }" } },
    missing: { source: "exports.activate = ctx => { require('./workspace.cjs'); ctx.features.register('demo', {}) }" },
    pending: { source: 'exports.activate = async ctx => { ctx.features.register("demo", {}) }' },
    partial: { source: 'exports.activate = () => {}' },
    hung: { source: 'exports.activate = () => { for (;;) {} }' },
    manifest: { source: 'exports.activate = ctx => ctx.features.register("demo", {})', extra: { main: undefined } }
  })
  const logs = [], records = tempDir(t)
  const hook = new URL('../sql-record.cjs', import.meta.url).pathname
  const failures = startCheck({ out, timeout: 5_000, log: line => logs.push(line),
    env: { ...process.env, ATELIER_SQL_RECORDINGS: records, NODE_OPTIONS: '--require=' + JSON.stringify(hook) } })
  assert.deepEqual(logs, ['start ok started@1.0.0'])
  assert.deepEqual(failures, [
    'thrown@1.0.0 activate failed: Unreviewed extension store statement (at exports.createQueue (queue.cjs:1:37))',
    "missing@1.0.0 activate failed: Cannot find module './workspace.cjs' (at exports.activate (index.cjs:1:29))",
    'pending@1.0.0 activate failed: activate() must be synchronous',
    'partial@1.0.0 activate failed: Extension did not register every declared contribution: demo',
    'hung@1.0.0 activate failed: did not finish activation within 5 s'
  ])
  // Start-time statements join the SQL inventory the installed gate sends to production.
  const recorded = readdirSync(records).flatMap(name => readFileSync(join(records, name), 'utf8').trim().split('\n')).map(row => JSON.parse(row))
  assert.deepEqual(recorded.map(([[id, file], sql]) => [id, file, sql]), [
    ['started', 'index.cjs', 'create table if not exists demo (id TEXT PRIMARY KEY)']
  ])
  assert.deepEqual(startCheck({ out: startFixture(t, { started: { source: good, extra: { contributes: { features: ['demo'], commands: ['started.list'] } } } }), log: () => {} }), [])
})

test('manual recovery prints release inputs only when the scheduled checks pass', async () => {
  const printed = [], failed = []
  const manual = f => releaseInputs({ check: options => checkRelease({ ...f.options, ...options }), print: line => printed.push(line), fail: line => failed.push(line) })
  for (const f of [fixture({ allow: () => false }), fixture({ hits: true }), fixture({ missing: true }), fixture({ candidate: { ...build, conclusion: 'failure' } }), fixture({ advanced: true })]) {
    assert.equal(await manual(f), null)
    assert.equal(f.requests.length, 0)
  }
  assert.deepEqual(printed, [])
  assert.equal(failed.length, 5)
  assert.match(failed[3], /^No release inputs: waiting for a successful build/)
  const f = fixture()
  assert.equal(await manual(f), 'source=' + head + ' output=' + f.output())
  assert.deepEqual(printed, ['source=' + head + ' output=' + f.output()])
  assert.deepEqual(f.checks, [{ id: 'demo', statements: ['SELECT 1'] }])
  assert.equal(f.requests.length, 0)
})

test('blocking before dispatch never consumes publication attempts, including on repeated polls', async () => {
  let ready = false
  const f = fixture({ allow: () => ready })
  for (const checkOnly of [true, false, false, false, false]) {
    await assert.rejects(f.check(checkOnly), /SQL publication blocked/)
    assert.equal(f.requests.length, 0)
    assert.match(f.logs.at(-1), /demo@1.0.0 index.cjs:1 unapproved .*SELECT 1/)
  }
  ready = true
  await f.check(false)
  assert.equal(f.requests.length, 1)
  const expired = fixture({ missing: true })
  await assert.rejects(expired.check(false), /SQL publication blocked/)
  assert.match(expired.logs[0], /demo@1.0.0 sql-list.json:1 missing/)
  assert.equal(expired.requests.length, 0)
})

test('the installed gate checks the scanned checkout for stale exemptions', async () => {
  const f = fixture({ entries: [{ package: 'demo', file: 'index.cjs', call: 'r.exec(value)', reason: 'Pattern matcher' }] })
  await assert.rejects(f.check(), /SQL publication blocked/)
  assert.equal(f.requests.length, 0)
  assert.equal(f.checks.length, 0)
})
