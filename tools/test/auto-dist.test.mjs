import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkRelease, eligible } from '../auto-dist.mjs'
import { fingerprint } from '../public-dist.mjs'

const head = 'a'.repeat(40)
const repo = { id: 1484715650, owner: { id: 96278763 }, full_name: 'RAVN-720/atelier-extensions', private: false, fork: false }
const build = { id: 123, repository: repo, head_repository: repo, head_sha: head, head_branch: 'main', event: 'push',
  path: '.github/workflows/prepare-dist.yml', status: 'completed', conclusion: 'success' }
const released = { ...build, event: 'workflow_dispatch', path: '.github/workflows/public-dist.yml' }

function fixture({ candidate = build, previous = [], advanced = false, tamper = false, hits = false } = {}) {
  const requests = []
  let output, source, scanned = false
  const run = (command, args) => {
    if (command === 'git') {
      if (args.includes('clone')) { source = args.at(-1); mkdirSync(source); return '' }
      if (args.includes('rev-parse')) return head
      if (args.includes('ls-files')) return '100644 abc 0\tdata\0'
      if (args.includes('status')) return ''
    }
    assert.equal(command, 'gh')
    if (args[0] === 'api') {
      if (args[1].endsWith('/commits/main')) return JSON.stringify({ sha: advanced && scanned ? 'b'.repeat(40) : head })
      if (args[1].includes('/actions/')) return JSON.stringify({ workflow_runs: args[1].includes('/prepare-dist.') ? [candidate] : previous })
      return JSON.stringify(repo)
    }
    if (args[0] === 'run') {
      const out = args.at(-1)
      mkdirSync(out)
      writeFileSync(join(out, 'index.json'), '{}')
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
  return { requests, check: checkOnly => checkRelease({run,scan,checkOnly}), output: () => output, cleaned: () => !source || !existsSync(source) }
}

test('a verified push can only dispatch the existing digest-bound publisher after scanning both trees', async () => {
  const f = fixture()
  await f.check()
  assert.deepEqual(f.requests, [['workflow','run','public-dist.yml','--repo',repo.full_name,'--ref','main','-f','source='+head,'-f','output='+f.output()]])
  assert(f.cleaned())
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
  assert.doesNotMatch(workflow,/self-hosted|secrets\.|contents: write|pull_request/)
})
