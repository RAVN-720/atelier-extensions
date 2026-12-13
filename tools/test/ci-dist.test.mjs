import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assertTrustedJob, publisherConfig } from '../ci-policy.mjs'
import { publishDist } from '../ci-publish.mjs'
import { runScan, scanDist } from '../ci-scan.mjs'
import { manifest, rootWithVendor, tempDir, writeTree } from './helpers.mjs'

const repository = 'RAVN-720/atelier-extensions'

test('runner admission only accepts the private main dist push or manual run', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY_ID: '1484715650', GITHUB_REPOSITORY_OWNER_ID: '96278763', GITHUB_REPOSITORY: repository, GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/dist.yml@refs/heads/main`, GITHUB_EVENT_NAME: 'push' }
  const event = { repository: { id: 1484715650, owner: { id: 96278763 }, full_name: repository, private: true, fork: false } }
  for (const name of ['push', 'workflow_dispatch']) assert.doesNotThrow(() => assertTrustedJob({ ...env, GITHUB_EVENT_NAME: name }, event))
  for (const change of [
    { GITHUB_ACTIONS: 'false' }, { GITHUB_REPOSITORY_ID: '1' }, { GITHUB_REPOSITORY_OWNER_ID: '2' }, { GITHUB_REPOSITORY: 'other/repo' }, { GITHUB_REF: 'refs/heads/topic' },
    { GITHUB_REF: 'refs/tags/main' }, { GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/test.yml@refs/heads/main` },
    { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_EVENT_NAME: 'pull_request_target' }, { GITHUB_EVENT_NAME: 'workflow_run' },
  ]) assert.throws(() => assertTrustedJob({ ...env, ...change }, event))
  for (const change of [{ id: 1 }, { owner: { id: 2 } }, { private: false }, { fork: true }, { full_name: 'other/repo' }, { private: undefined }]) {
    assert.throws(() => assertTrustedJob(env, { repository: { ...event.repository, ...change } }))
  }
  assert.throws(() => assertTrustedJob(env, { ...event, pull_request: {} }))
  assert.throws(() => assertTrustedJob(env, { ...event, deleted: true }))
})

test('CI refuses an enabled or unreadable local publisher and retains host scan exceptions', t => {
  const data = tempDir(t), path = join(data, 'extensions-dist/config.json')
  assert.deepEqual(publisherConfig(data), {})
  mkdirSync(join(data, 'extensions-dist'))
  const config = { enabled: false, repository: `https://github.com/${repository}.git`, allow: ['sample.txt:2'] }
  writeFileSync(path, JSON.stringify(config))
  assert.deepEqual(publisherConfig(data).allow, ['sample.txt:2'])
  for (const content of [JSON.stringify({ ...config, enabled: true }), JSON.stringify({ ...config, enabled: null }), '{',
    JSON.stringify({ ...config, repository: 'other' }), JSON.stringify({ ...config, allow: [3] })]) {
    writeFileSync(path, content)
    assert.throws(() => publisherConfig(data))
  }
})

function fixture(t) {
  const root = rootWithVendor(t), remote = join(tempDir(t), 'remote.git')
  const git = (args, cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  git(['init', '--bare', remote])
  git(['init', '-b', 'main'])
  git(['config', 'user.name', 'CI test']); git(['config', 'user.email', 'ci@example.invalid'])
  git(['config', 'commit.gpgsign', 'false'])
  writeTree(root, { 'source.txt': 'source', '.gitignore': 'out/\n' })
  git(['add', '.']); git(['commit', '-qm', 'source']); git(['remote', 'add', 'origin', remote]); git(['push', 'origin', 'main'])
  const sourceSha = git(['rev-parse', 'HEAD'])
  const stage = (version = '1.0.0', text = 'module.exports = {}\n') => writeTree(join(root, 'out'), {
    'index.json': { extensions: ['demo'] }, 'demo/package.json': manifest('demo', { version }), 'demo/index.cjs': text,
  })
  stage()
  return { root, git, sourceSha, stage, head: () => git(['rev-parse', 'refs/heads/dist'], remote) }
}

test('publication creates an orphan dist, reruns without changes, and appends with provenance', t => {
  const f = fixture(t)
  const first = publishDist(f)
  assert.equal(first.status, 'published')
  assert.equal(f.head(), first.distSha)
  assert.equal(f.git(['rev-list', '--count', first.distSha]), '1')
  assert.match(f.git(['show', '-s', '--format=%B', first.distSha]), new RegExp(`Source-Commit: ${f.sourceSha}`))
  assert.deepEqual(f.git(['ls-tree', '--name-only', first.distSha]).split('\n'), ['demo', 'index.json'])
  assert.equal(publishDist(f).status, 'unchanged')
  assert.equal(f.head(), first.distSha)
  f.stage('1.0.1')
  const second = publishDist(f)
  assert.equal(f.git(['rev-parse', `${second.distSha}^`]), first.distSha)
  assert.equal(f.git(['worktree', 'list', '--porcelain']).match(/^worktree /gm).length, 1)
  assert.equal(f.git(['branch', '--list', 'ci-dist-*']), '')
})

test('failed verification, interruption and competing writer never overwrite dist; rerun recovers', t => {
  const f = fixture(t), first = publishDist(f)
  f.stage('1.0.0', 'module.exports = { changed: true }\n')
  assert.throws(() => publishDist(f))
  assert.equal(f.head(), first.distSha)
  f.stage('1.0.1')
  assert.throws(() => publishDist({ ...f, beforePush: () => { throw new Error('interrupted') } }))
  assert.equal(f.head(), first.distSha)
  // A killed process cannot run finally. Its leftover worktree must not poison the next attempt.
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { publishDist } from ${JSON.stringify(new URL('../ci-publish.mjs', import.meta.url).href)};
     publishDist({ root: process.argv[1], sourceSha: process.argv[2], beforePush: () => process.kill(process.pid, 'SIGKILL') })`,
    f.root, f.sourceSha], { encoding: 'utf8' })
  assert.equal(child.signal, 'SIGKILL')
  assert.equal(f.head(), first.distSha)
  const abandoned = f.git(['worktree', 'list', '--porcelain']).split('\n').filter(line => line.startsWith('worktree '))
    .map(line => line.slice(9)).filter(path => realpathSync(path) !== realpathSync(f.root))
  assert.equal(abandoned.length, 1)
  t.after(() => { for (const path of abandoned) rmSync(dirname(path), { recursive: true, force: true }) })
  let competitor
  assert.throws(() => publishDist({ ...f, beforePush: () => { competitor = publishDist(f) } }))
  assert.equal(f.head(), competitor.distSha)
  assert.equal(f.git(['rev-parse', `${f.head()}^`]), first.distSha)
  assert.equal(publishDist(f).status, 'unchanged')
  // Remove only this test's deliberately abandoned worktree, after proving recovery.
  for (const path of abandoned) f.git(['worktree', 'remove', '--force', path])
  assert.equal(f.git(['worktree', 'list', '--porcelain']).match(/^worktree /gm).length, 1)
  assert.throws(() => publishDist({ ...f, sourceSha: 'a'.repeat(40) }))
  f.git(['remote', 'set-url', 'origin', join(f.root, 'unavailable.git')])
  assert.throws(() => publishDist(f))
})

function scanFixture(t, hits = ['withheld']) {
  const core = tempDir(t), root = tempDir(t), data = tempDir(t)
  writeTree(core, {
    'package.json': { type: 'module' },
    'scripts/extensions-dist.ts': `import { existsSync } from 'node:fs'; import { join } from 'node:path';
      export async function readTerms(data) {
        if (existsSync(join(data, 'unreadable'))) {
          throw Object.assign(new Error('private-test-pattern'), { hits: ['private-test-pattern'] })
        }
        return 'private-test-pattern'
      }
      export function sanitizedEnv() { return {} }`,
    'scripts/lib/forbidden-terms.mjs': 'export function parseTerms(text) { if (!text) throw new Error(); return [new RegExp(text)] }',
    'scripts/lib/extensions-dist-scan-worker.mjs': `import { parentPort, workerData } from 'node:worker_threads';
      import { readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path';
      writeFileSync(new URL('../../started', import.meta.url), '');
      parentPort.on('message', ({ id, input }) => {
        if (!input.tracked || input.dirs.join() !== 'out' || Object.keys(process.env).length) throw new Error();
        const mode = readFileSync(join(input.root, 'mode'), 'utf8');
        if (mode === 'hang') return;
        if (mode === 'crash') throw new Error('private-test-pattern');
        if (mode === 'exit') process.exit(0);
        parentPort.postMessage({ id, value: workerData.terms[0].test(mode) ? ${JSON.stringify(hits)} : [] });
      })`,
  })
  return { core, root, data }
}

test('host scan gates publication on clean sources and out; missing terms, failures and hangs fail closed', async t => {
  const { core, root, data } = scanFixture(t)
  for (const mode of ['clean', 'private-test-pattern', 'crash', 'exit', 'hang']) {
    writeFileSync(join(root, 'mode'), mode)
    const check = scanDist({ root, core, data, timeoutMs: mode === 'hang' ? 100 : 5000 })
    if (mode === 'clean') await check
    else await assert.rejects(check, error => {
      assert.ok(!error.message.includes('private-test-pattern'))
      assert.deepEqual(error.hits, mode === 'private-test-pattern' ? ['withheld'] : undefined)
      return true
    })
  }
  writeFileSync(join(data, 'unreadable'), '')
  await assert.rejects(scanDist({ root, core, data }))
})

test('local report names hit locations without term text; CI output stays generic', async t => {
  const hit = 'packages/x/test/a.mjs:3: forbidden term #1'
  const { core, root, data } = scanFixture(t, [hit])
  const started = join(core, 'started')
  const passed = 'Forbidden-term scan passed'
  const stopped = 'Forbidden-term scan failed or unavailable; publication stopped'
  const unavailable = 'Forbidden-term scan unavailable (terms, scanner or timeout); nothing was checked'

  async function check(argv, code, ...expected) {
    const stdout = [], stderr = []
    const status = await runScan({ argv, root, core, data, out: line => stdout.push(line), err: line => stderr.push(line) })
    assert.equal(status, code)
    assert.ok(![...stdout, ...stderr].join('\n').includes('private-test-pattern'))
    assert.deepEqual(stdout, code === 0 ? expected : [])
    assert.deepEqual(stderr, code === 1 ? expected : [])
  }

  const report = ['--report']
  await check(report, 1, 'No staged output: run npm run stage first')
  assert.equal(existsSync(started), false)
  mkdirSync(join(root, 'out'))
  writeFileSync(join(root, 'mode'), 'clean')
  await check(report, 0, passed)
  assert.equal(existsSync(started), true)
  await check([], 0, passed)

  writeFileSync(join(root, 'mode'), 'private-test-pattern')
  await check(report, 1, 'Forbidden-term scan: 1 hit(s)', hit,
    'Replace the matching text with fictional data; do not add allow-list exceptions for it')
  await check([], 1, stopped)
  writeFileSync(join(root, 'mode'), 'crash')
  await check(report, 1, unavailable)

  writeFileSync(join(data, 'unreadable'), '')
  await check(report, 1, unavailable)
  await check([], 1, stopped)
})
