// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest'
import { existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { envCopy, pruneWorktreeCaches, readTaskMarker, taskSightings, TASK_MARKER, WORKTREE_CACHES } from '../bin/worktree-caches.mjs'

const DAY = 86400000, HOUR = DAY / 24, NOW = 2_000_000_000_000
let root, home, data, repo, owners

function file(path, contents = 'fixture'.repeat(100)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents) }
function age(path, hours) {
  const stat = lstatSync(path), at = (NOW - hours * HOUR) / 1000
  if (stat.isDirectory() && !stat.isSymbolicLink()) for (const name of readdirSync(path)) age(join(path, name), hours)
  if (stat.isSymbolicLink()) lutimesSync(path, at, at)
  else utimesSync(path, at, at)
}
const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const adminOf = path => sh(path, 'rev-parse', '--absolute-git-dir').trim()
const domain = report => report.domains['worktree-caches']
const removal = report => report.domains['worktree-removal']
const record = (report, path) => domain(report).worktrees.find(row => row.path === path)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree retire-')))
  home = join(root, 'home'); repo = join(home, 'orchard'); data = join(root, 'data')
  mkdirSync(repo, { recursive: true }); mkdirSync(data)
  sh(repo, 'init', '-q', '-b', 'main')
  file(join(repo, '.gitignore'), 'node_modules/\n.env*\noutputs/\nscratch/\n')
  file(join(repo, 'src/app.ts'), 'export const app = 1\n')
  file(join(repo, '.env'), 'PLUM_TOKEN=fixture\n')
  sh(repo, 'add', '.gitignore', 'src'); sh(repo, 'commit', '-qm', 'Orchard')
  owners = { version: 1, generatedAt: NOW, home, dataDir: data, stableCheckout: join(home, 'atelier'), repositories: [repo], owned: [] }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

// A linked checkout on its own branch with a dependency cache, aged so
// every time-based rule other than the one under test is satisfied.
function tree(name, { owner = 'finished', finishedAt = NOW - 60 * HOUR, hours = 60, env = 'copy', under = 'atelier-worktrees' } = {}) {
  const path = join(home, under, name)
  sh(repo, 'worktree', 'add', '-q', '-b', name, path, 'main')
  file(join(path, 'node_modules/leaf/index.js'))
  if (env === 'copy') file(join(path, '.env'), readFileSync(join(repo, '.env')))
  if (env === 'own') file(join(path, '.env'), 'PLUM_TOKEN=different\n')
  if (owner) owners.owned.push({ path, state: owner, finishedAt: owner === 'active' ? null : finishedAt, taskIds: [name],
    ...(owner === 'active' ? { activeTaskIds: [name] } : {}) })
  age(path, hours); age(adminOf(path), hours)
  return path
}
const settle = (...paths) => { for (const path of paths) { age(path, 60); age(adminOf(path), 60) } }
const run = (extra = {}, injected = {}) => pruneWorktreeCaches({ data, owners, ...extra }, {
  now: () => NOW, ledger: false, statfs: () => ({ bavail: 1024 ** 3, blocks: 2 * 1024 ** 3, bsize: 4096 }),
  scan: async () => ({ commands: [], openPaths: [] }), log: () => {}, ...injected
})
const registered = () => sh(repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9))

it('archives a finished task checkout with uncommitted work, keeps its branch and removes it', async () => {
  const path = tree('pear')
  file(join(path, 'src/app.ts'), 'export const app = 2\n')
  file(join(path, 'notes/plan.md'), 'draft\n')
  file(join(path, 'scratch/big.bin'), 'x'.repeat(4096))
  settle(path)
  const report = await run()
  expect(existsSync(path)).toBe(false)
  expect(registered()).not.toContain(path)
  expect(sh(repo, 'rev-parse', '--verify', 'refs/heads/pear').trim()).toMatch(/^[0-9a-f]{40}$/)
  const [deleted] = removal(report).deleted
  expect(deleted).toMatchObject({ name: path, reason: 'task-ended', proof: 'archived', branch: 'refs/heads/pear', archive: 'refs/atelier/archive/pear/pear', taskIds: ['pear'] })
  expect(report.freedBytes).toBeGreaterThan(0)
  // The archive holds tracked edits and untracked files; ignored content and the .env copy stay out.
  const archive = 'refs/atelier/archive/pear/pear'
  expect(sh(repo, 'show', `${archive}:src/app.ts`)).toBe('export const app = 2\n')
  expect(sh(repo, 'show', `${archive}:notes/plan.md`)).toBe('draft\n')
  expect(sh(repo, 'ls-tree', '-r', '--name-only', archive)).not.toMatch(/scratch|\.env|node_modules/)
  expect(sh(repo, 'log', '-1', '--format=%B', archive)).toContain('base ' + sh(repo, 'rev-parse', 'pear').trim())
  // The documented restore puts the work back.
  const back = join(home, 'restored')
  sh(repo, 'worktree', 'add', '-q', back, 'pear')
  sh(back, 'checkout', archive, '--', '.')
  expect(readFileSync(join(back, 'src/app.ts'), 'utf8')).toBe('export const app = 2\n')
  expect(readFileSync(join(back, 'notes/plan.md'), 'utf8')).toBe('draft\n')
  expect(sh(repo, 'stash', 'list')).toBe('')
  expect(sh(repo, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort()).toEqual(['main', 'pear'])
})

it('removes a clean finished checkout on its branch without an archive', async () => {
  const path = tree('quince')
  const report = await run()
  expect(existsSync(path)).toBe(false)
  expect(removal(report).deleted[0]).toMatchObject({ name: path, proof: 'branch' })
  expect(removal(report).deleted[0].archive).toBeUndefined()
  expect(sh(repo, 'for-each-ref', 'refs/atelier')).toBe('')
})

it('keeps a detached HEAD reachable when it archives', async () => {
  const path = tree('fig')
  sh(path, 'checkout', '-q', '--detach')
  file(join(path, 'src/extra.ts'), 'export {}\n')
  sh(path, '-c', 'commit.gpgsign=false', 'add', 'src/extra.ts'); sh(path, 'commit', '-qm', 'Detached work')
  const head = sh(path, 'rev-parse', 'HEAD').trim()
  file(join(path, 'loose.txt'), 'loose\n')
  settle(path)
  const report = await run()
  expect(existsSync(path)).toBe(false)
  expect(removal(report).deleted[0].branch).toBeNull()
  expect(sh(repo, 'rev-parse', 'refs/atelier/archive/fig/fig-head').trim()).toBe(head)
  expect(sh(repo, 'show', 'refs/atelier/archive/fig/fig:loose.txt')).toBe('loose\n')
})

it('plans without archiving or removing on a dry run', async () => {
  const path = tree('plum')
  file(join(path, 'notes.md'), 'draft\n'); settle(path)
  const report = await run({ dryRun: true })
  expect(existsSync(join(path, 'notes.md'))).toBe(true)
  expect(removal(report).planned).toEqual([path])
  expect(removal(report).retire).toMatchObject({ planned: 1, removed: 0 })
  expect(removal(report).retire.plannedBytes).toBeGreaterThan(0)
  expect(report.freedBytes).toBe(0)
  expect(sh(repo, 'for-each-ref', 'refs/atelier')).toBe('')
})

it.each([
  ['a live process', path => ({ scan: async () => ({ commands: [], openPaths: [join(path, 'src/app.ts')] }) }), 'in-use'],
  ['outputs evidence', path => { file(join(path, 'outputs/run.json'), '{}'); settle(path) }, 'outputs-evidence'],
  ['its own .env', null, 'protected-content'],
  ['a merge in progress', path => { file(join(adminOf(path), 'MERGE_HEAD'), sh(path, 'rev-parse', 'HEAD')) }, 'git-in-progress'],
  ['a nested repository', path => { sh(repo, 'init', '-q', join(path, 'vendor/inner')); settle(path) }, 'nested-repository'],
  ['an open task', null, 'task-active']
])('keeps a finished checkout with %s', async (_, change, reason) => {
  const path = tree('cherry', { env: reason === 'protected-content' ? 'own' : 'copy', owner: reason === 'task-active' ? 'active' : 'finished' })
  const injected = change?.(path) ?? {}
  const report = await run({}, injected)
  expect(existsSync(join(path, 'src/app.ts'))).toBe(true)
  expect(removal(report).deleted).toEqual([])
  const row = record(report, path)
  expect(reason === 'task-active' ? row.reason : row.retire).toBe(reason)
})

it('waits five minutes after the task ends', async () => {
  const path = tree('apricot', { finishedAt: NOW - WORKTREE_CACHES.retireGraceMs + 1 })
  await run()
  expect(existsSync(path)).toBe(true)
})

it('honors the off switch', async () => {
  const path = tree('lime')
  mkdirSync(join(data, 'artifact-retention'), { recursive: true })
  writeFileSync(join(data, 'artifact-retention', 'worktree-retire.disabled'), '')
  await run()
  expect(existsSync(path)).toBe(true)
})

it('reads the owner task from the checkout marker', async () => {
  const path = tree('date', { owner: null })
  writeFileSync(join(adminOf(path), TASK_MARKER), 'task-date\n')
  owners.runs = { complete: true, from: null, marginMs: 0, windows: [],
    tasks: { 'task-date': { state: 'finished', finishedAt: NOW - 10 * HOUR, repositories: [repo] } } }
  owners.runsStatus = 'ok'
  const report = await run()
  expect(existsSync(path)).toBe(false)
  expect(removal(report).deleted[0]).toMatchObject({ reason: 'task-ended', taskIds: ['task-date'] })
  expect(domain(report).attribution.marker).toBe(1)
})

it('protects a marker task that is still open', async () => {
  const path = tree('kiwi', { owner: null })
  writeFileSync(join(adminOf(path), TASK_MARKER), 'task-kiwi\n')
  owners.runs = { complete: true, from: null, marginMs: 0, windows: [],
    tasks: { 'task-kiwi': { state: 'active', finishedAt: null, repositories: [repo] } } }
  owners.runsStatus = 'ok'
  const report = await run()
  expect(existsSync(path)).toBe(true)
  expect(record(report, path)).toMatchObject({ owner: 'active', marker: 'present', ownerSource: 'marker' })
})

it('records a sighted task in the marker and treats an unknown one as open', async () => {
  const path = tree('melon', { owner: null })
  const sightings = async roots => {
    expect(roots).toContain(join(home, 'atelier-worktrees'))
    return [{ cwd: join(path, 'src'), taskId: 'task-melon' }]
  }
  const dry = await run({ dryRun: true }, { sightings })
  expect(existsSync(join(adminOf(path), TASK_MARKER))).toBe(false)
  expect(record(dry, path)).toMatchObject({ owner: 'active', marker: 'sighted' })
  const report = await run({}, { sightings })
  expect(readTaskMarker(adminOf(path))).toBe('task-melon')
  expect(record(report, path)).toMatchObject({ owner: 'active', marker: 'recorded', ownerSource: 'process' })
  expect(existsSync(path)).toBe(true)
})

it('stops protecting by run windows two days after the last change', async () => {
  const stale = tree('lemon', { owner: null, hours: 49 }), fresh = tree('orange', { owner: null, hours: 47 })
  owners.runs = { complete: true, from: null, marginMs: 120000,
    tasks: { long: { state: 'active', finishedAt: null, repositories: [repo] } },
    windows: [{ taskId: 'long', startedAt: 0, endedAt: null }] }
  owners.runsStatus = 'ok'
  const report = await run({ dryRun: true }, { retire: false })
  expect(record(report, stale)).toMatchObject({ expired: 'run-window', candidateTaskIds: ['long'] })
  expect(record(report, stale).owner).toBe('unowned')
  expect(record(report, fresh)).toMatchObject({ owner: 'unattributed', reason: 'unattributed' })
  expect(domain(report).attribution).toMatchObject({ expired: 1, unattributed: 1 })
  // Attribution can expire, but an unfinished run still vetoes both passes.
  owners.maxIdleWorktrees = 1
  tree('plum', { owner: null, hours: 24 })
  await run()
  expect(registered()).toContain(stale)
  expect(existsSync(join(stale, 'node_modules/leaf/index.js'))).toBe(true)
})

it('keeps the most recently used idle checkouts of each repository', async () => {
  const paths = ['a1', 'a2', 'a3', 'a4'].map((name, i) => tree(name, { owner: null, hours: 100 - i * 10 }))
  const busy = tree('a5', { owner: 'active', hours: 200 })
  owners.maxIdleWorktrees = 2
  const report = await run()
  // a1 and a2 are the oldest idle ones; the open task's checkout is not counted.
  expect(paths.map(existsSync)).toEqual([false, false, true, true])
  expect(existsSync(busy)).toBe(true)
  expect(removal(report).deleted.map(row => row.reason)).toEqual(['budget', 'budget'])
  expect(removal(report).retire.budget[repo]).toEqual({ idle: 4, limit: 2, evicted: 2 })
})

it('rejects an invalid idle budget', async () => {
  owners.maxIdleWorktrees = -1
  const report = await run()
  expect(domain(report).reason).toBe('owners-invalid')
})

it('vetoes only the checkouts whose registration changed during the run', async () => {
  const keep = tree('grape'), other = tree('mango'), gone = tree('banana', { owner: 'active' })
  let changed = false
  const git = async (args, cwd, options) => {
    if (!changed && args[0] === 'status' && cwd === keep) {
      changed = true
      // Another agent adds a checkout of an unrelated name mid-run.
      sh(repo, 'worktree', 'add', '-q', '-b', 'papaya', join(home, 'atelier-worktrees', 'papaya'), 'main')
      // ...and removes its own.
      sh(repo, 'worktree', 'remove', '--force', gone)
    }
    return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...options?.env }, stdio: ['ignore', 'pipe', 'pipe'] })
  }
  const report = await run({}, { git })
  expect(changed).toBe(true)
  expect(existsSync(keep)).toBe(false)
  expect(existsSync(other)).toBe(false)
  expect(domain(report).worktrees.filter(row => row.reason === 'boundary-changed')).toEqual([])
})

it('treats symlinked and copied .env files as replaceable', () => {
  const path = tree('peach', { owner: null })
  const admin = adminOf(path)
  expect(envCopy(path, '.env', { admin, main: repo })).toBe(true)
  file(join(path, '.env.local'), 'LOCAL=1\n')
  expect(envCopy(path, '.env.local', { admin, main: repo })).toBe(false)
  file(join(root, 'shared.env'), 'LOCAL=1\n')
  writeFileSync(join(admin, 'atelier-env-source'), join(root, 'shared.env') + '\n')
  expect(envCopy(path, '.env.local', { admin, main: repo })).toBe(true)
  symlinkSync(join(repo, '.env'), join(path, '.env.test'))
  expect(envCopy(path, '.env.test', { admin })).toBe(true)
  // A source inside the checkout proves nothing.
  writeFileSync(join(admin, 'atelier-env-source'), join(path, '.env.local') + '\n')
  expect(envCopy(path, '.env.local', { admin })).toBe(false)
})

it('labels checked passes and writes one ledger line a day', async () => {
  const path = tree('olive', { owner: 'active' })
  const first = await run({}, { ledger: true })
  expect(domain(first).status).toBe('checked')
  expect(record(first, path).reason).toBe('task-active')
  const history = () => readFileSync(join(data, 'artifact-retention', 'history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const ledger = history().filter(row => row.domain === 'worktree-ledger')
  expect(ledger).toHaveLength(1)
  expect(ledger[0].worktrees[repo].count).toBe(1)
  expect(ledger[0].worktrees[repo].bytes).toBeGreaterThan(0)
  expect(ledger[0].caches[repo]).toBeGreaterThanOrEqual(0)
  expect(Object.keys(ledger[0].roots)).toEqual([join(home, 'atelier-worktrees')])
  await run({}, { ledger: true })
  expect(history().filter(row => row.domain === 'worktree-ledger')).toHaveLength(1)
})

// macOS workers export ~/atelier-worktrees.noindex as ATELIER_WORKTREE_ROOT; checkouts there get the same rules.
it('finds checkouts under the macOS .noindex root and protects them like the others', async () => {
  const under = 'atelier-worktrees.noindex', noindex = join(home, under)
  const done = tree('nectarine', { under }), open = tree('apricot', { under, owner: 'active' })
  const busy = tree('date', { under }), draft = tree('lime', { under })
  file(join(draft, 'notes/plan.md'), 'draft\n'); settle(draft)
  const seen = []
  const report = await run({}, {
    ledger: true,
    scan: async () => ({ commands: [], openPaths: [join(busy, 'src/app.ts')] }),
    sightings: async roots => { seen.push(...roots); return [] }
  })
  expect(seen).toContain(noindex)
  expect(existsSync(done)).toBe(false)
  expect(removal(report).deleted.map(row => row.name).sort()).toEqual([draft, done].sort())
  expect(sh(repo, 'show', 'refs/atelier/archive/lime/lime:notes/plan.md')).toBe('draft\n')
  expect(readFileSync(join(open, 'src/app.ts'), 'utf8')).toBe('export const app = 1\n')
  expect(record(report, open).reason).toBe('task-active')
  expect(existsSync(join(busy, 'src/app.ts'))).toBe(true)
  expect(record(report, busy).retire).toBe('in-use')
  const ledger = readFileSync(join(data, 'artifact-retention', 'history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(row => row.domain === 'worktree-ledger')
  expect(Object.keys(ledger[0].roots)).toEqual([noindex])
})

it('reads task ids from process environments under the roots', async () => {
  const calls = []
  const execute = async (command, args) => {
    calls.push([command, ...args])
    if (command.endsWith('lsof')) return { stdout: 'p11\nn/w/one/src\np12\nn/elsewhere\np13\nn/w/two\n' }
    return { stdout: '11 node app.js HOME=/h ATELIER_TASK_ID=task-one\n13 zsh ATELIER_TASK_ID=bad id ATELIER_TASK_ID=task-two\n' }
  }
  expect(await taskSightings(['/w'], execute)).toEqual([{ cwd: '/w/one/src', taskId: 'task-one' }, { cwd: '/w/two', taskId: 'task-two' }])
  expect(calls[1].slice(-2)).toEqual(['-p', '11,13'])
})
