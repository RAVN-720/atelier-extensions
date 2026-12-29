import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkRelease, eligible } from '../auto-dist.mjs'
import { fingerprint, releaseInputs } from '../public-dist.mjs'
import { sqlList } from '../sql-list.mjs'
import { manifest, writeTree } from './helpers.mjs'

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
  return { requests, logs, checks,
    check: checkOnly => checkRelease({run,scan,checkOnly,check,cache:null,log:line=>logs.push(line)}), output: () => output, cleaned: () => !source || !existsSync(source) }
}

test('a verified push can only dispatch the existing digest-bound publisher after scanning both trees', async () => {
  const f = fixture()
  await f.check()
  assert.deepEqual(f.requests, [['workflow','run','public-dist.yml','--repo',repo.full_name,'--ref','main','-f','source='+head,'-f','output='+f.output()]])
  assert(f.cleaned())
  assert.deepEqual(f.checks, [{ id: 'demo', statements: ['SELECT 1'] }])
})

test('manual inputs require a current build, matching scan and SQL approval without dispatch', async () => {
  const manual = f => releaseInputs(({ checkOnly }) => f.check(checkOnly))
  const ready = fixture()
  assert.equal(await manual(ready), 'source=' + head + ' output=' + ready.output())
  assert.equal(ready.checks.length, 1)
  assert.deepEqual(ready.requests, [])
  for (const options of [{ candidate: { ...build, conclusion: 'failure' } }, { advanced: true },
    { hits: true }, { tamper: true }, { missing: true }, { allow: () => false }]) {
    const f = fixture(options)
    await assert.rejects(manual(f))
    assert.deepEqual(f.requests, [])
    assert(f.cleaned())
  }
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
  assert.match(workflow, /npm run test:affected && npm run stage && npm run verify[^\n]*\n\s*NODE_OPTIONS="--require=\$PWD\/tools\/sql-record.cjs" npm run check:start \|\| exit 1\s+node tools\/sql-list/)
  const rebuild = readFileSync(new URL('../../.github/workflows/public-dist.yml', import.meta.url), 'utf8')
  assert.match(rebuild, /npm run verify && npm run check:start\s+- uses: actions\/upload-artifact/)
  assert.doesNotMatch(workflow,/self-hosted|secrets\.|contents: write|pull_request/)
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
