// @vitest-environment node
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { copyFileSync,existsSync,lstatSync,lutimesSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,utimesSync,writeFileSync } from 'node:fs'
import { dirname,join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { acquireCleanupLock } from '../bin/worktree-lock.mjs'
import { buildWorktreeOwnersManifest, manifestFromOwners } from '../bin/worktree-owners.mjs'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { CACHE_NAMES,matchCacheEntry,pruneWorktreeCaches,WORKTREE_CACHES } from '../bin/worktree-caches.mjs'
const DAY = 86400000, HOUR = DAY / 24, NOW = 2_000_000_000_000
let root, home, data, repo, owners, deps, registered, tracked, unignored
function file(path, contents = 'fixture'.repeat(100)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents) }
function age(path, hours = 60) {
  const stat = lstatSync(path)
  if (stat.isDirectory()) for (const name of readdirSync(path)) age(join(path, name), hours)
  if (stat.isSymbolicLink()) lutimesSync(path, (NOW - hours * HOUR) / 1000, (NOW - hours * HOUR) / 1000)
  else utimesSync(path, (NOW - hours * HOUR) / 1000, (NOW - hours * HOUR) / 1000)
}
function worktree(name, options = {}) {
  const path = options.path || join(home, 'atelier-worktrees', name)
  const admin = join(repo, '.git/worktrees', name)
  file(join(admin, 'HEAD')); file(join(admin, 'index')); file(join(admin, 'logs/HEAD'))
  file(join(path, '.git'), `gitdir: ${admin}\n`)
  file(join(path, 'node_modules/lib/a.js'))
  file(join(path, 'src/a.ts')); file(join(path, '.env'), 'SECRET'); file(join(path, 'outputs/evidence.json'))
  registered.push({ path, locked: !!options.locked })
  if (options.owner !== null) owners.owned.push({ path, state: options.owner || 'finished', finishedAt: NOW - 60 * HOUR, taskIds: [name] })
  age(path); age(admin)
  return path
}
function fixture() {
  const path = worktree('finished')
  for (const name of ['pkg/__pycache__/a.pyc', '.venv/pyvenv.cfg', '.venv/lib/a.py', 'uv.lock', 'ios/Pods/a', 'ios/Podfile.lock', 'build/DerivedData/Build/a', 'build/DerivedData/Index.noindex/a', 'build/DerivedData/Logs/a', 'build/DerivedData/record.txt']) file(join(path, name))
  age(path, 30); return path
}
const prune = (extra = {}, injected = {}) => pruneWorktreeCaches({ data, owners, ...extra }, { ...deps, ...injected })
const domain = report => report.domains['worktree-caches']
const deleted = report => domain(report).deleted.map(entry => entry.name).sort()
function snapshot(path) {
  return readdirSync(path).sort().flatMap(name => { const entry = join(path, name), stat = lstatSync(entry); return [[entry, stat.mtimeMs, stat.isFile() ? readFileSync(entry, 'utf8') : ''], ...(stat.isDirectory() ? snapshot(entry) : [])] })
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree caches-')))
  home = join(root, 'home'); repo = join(home, 'project'); data = join(root, 'data')
  mkdirSync(join(repo, '.git/worktrees'), { recursive: true }); mkdirSync(data)
  registered = []; tracked = []; unignored = new Set()
  owners = { version: 1, generatedAt: NOW, home, dataDir: data, stableCheckout: join(home, 'atelier'), repositories: [repo], owned: [] }
  deps = { now: () => NOW, statfs: () => ({ bavail: 1024, bsize: 4096 }), scan: vi.fn(async () => ({ commands: [], openPaths: [] })), log: vi.fn(), git: vi.fn(async (args, cwd) => {
    if (args[0] === 'worktree') return `worktree ${repo}\0HEAD abc\0\0` + registered.map(entry => `worktree ${entry.path}\0HEAD abc\0${entry.locked ? 'locked\0' : ''}\0`).join('')
    if (args[0] === 'ls-files') {
      if (!args.includes('--others')) return tracked.join('\0') + '\0'
      const specs = args.slice(args.indexOf('--') + 1).map(spec => spec.slice(':(literal)'.length))
      return [...unignored].filter(name => specs.some(spec => name === spec || name.startsWith(spec + '/'))).map(name => name + '/\0').join('')
    }
    throw new Error('Unexpected fixture git command')
  }) }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it.each(['coordinator', 'legacy'])('folds %s ownership after expanding this worker home and preserves all co-owners', source => {
  const coordinator = manifestFromOwners({ repositories: ['~/project', repo, 'relative', null], owned: [
    { path: '~/atelier-worktrees/task', state: 'finished', finishedAt: 300, taskIds: ['done'] },
    { path: join(home, 'atelier-worktrees/task'), state: 'active', finishedAt: null, taskIds: ['live', 'done'] },
    { path: '~/atelier-worktrees/task', state: 'finished', finishedAt: 200, taskIds: ['older'] },
    { path: 'relative', state: 'active', finishedAt: null, taskIds: ['invalid'] }
  ] }, { home, source: owners.stableCheckout, dataDir: data, excludedRoots: ['~/excluded', 'relative'], generatedAt: NOW })
  const { sql, request } = ownershipDatabase()
  let legacy
  try {
    sql.prepare('INSERT INTO projects VALUES(?)').run('~/project')
    for (const path of [repo, 'relative', null]) sql.prepare('INSERT INTO project_resources VALUES(?,?)').run('repo', path)
    for (const [id, status, path, at] of [
      ['done', 'done', '~/atelier-worktrees/task', 300],
      ['live', 'in_progress', join(home, 'atelier-worktrees/task'), null],
      ['older', 'done', '~/atelier-worktrees/task', 200],
      ['invalid', 'in_progress', 'relative', null]
    ]) {
      sql.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run(id, status, at, at)
      sql.prepare('INSERT INTO task_stage_records VALUES(?,?)').run(id, JSON.stringify({ worktreePath: path }))
    }
    legacy = buildWorktreeOwnersManifest({ ...request, excludedRoots: ['~/excluded', 'relative'] }, data, NOW)
  } finally { sql.close() }
  // Task IDs are a set; SQL folds raw paths before worker-local path aliases merge.
  const canonical = manifest => ({ ...manifest, owned: manifest.owned.map(owner => ({ ...owner, taskIds: [...owner.taskIds].sort() })) })
  expect(canonical(coordinator)).toEqual(canonical(legacy))
  expect(canonical(source === 'coordinator' ? coordinator : legacy)).toMatchObject({ version: 1, generatedAt: NOW, home, dataDir: data, stableCheckout: owners.stableCheckout,
    repositories: [owners.stableCheckout, repo].sort(), extraExcludedRoots: [join(home, 'excluded')],
    owned: [{ path: join(home, 'atelier-worktrees/task'), state: 'active', finishedAt: 300, taskIds: ['done', 'live', 'older'] }] })
})
it('prunes only rebuildable ignored directories of a finished, idle task and is idempotent', async () => {
  const path = fixture(), before = ['src/a.ts', '.env', 'outputs/evidence.json', '.git', 'build/DerivedData/Logs/a', 'build/DerivedData/record.txt'].map(name => [name, readFileSync(join(path, name), 'utf8')])
  const report = await prune()
  expect(deleted(report)).toEqual(['node_modules', 'pkg/__pycache__', '.venv', 'ios/Pods', 'build/DerivedData/Build', 'build/DerivedData/Index.noindex'].map(name => join(path, name)).sort())
  expect(report.freedBytes).toBeGreaterThan(0)
  for (const [name, value] of before) expect(readFileSync(join(path, name), 'utf8')).toBe(value)
  const first = snapshot(path), second = await prune()
  expect(deleted(second)).toEqual([]); expect(second.freedBytes).toBe(0); expect(snapshot(path)).toEqual(first)
})
it.each(['active', 'co-owned', 'coordinator-file'])('keeps an %s task, including unfinished co-owners', async state => {
  const path = worktree('active', { owner: state === 'co-owned' ? 'finished' : 'active' })
  if (state === 'co-owned') owners.owned.push({ path: join(path, 'src'), state: 'active', finishedAt: null, taskIds: ['second'] })
  const ownersFile = join(root, 'coordinator-owners.json')
  file(ownersFile, JSON.stringify(manifestFromOwners(owners, { home, source: owners.stableCheckout, dataDir: data, generatedAt: NOW })))
  const report = await prune(state === 'coordinator-file' ? { owners: undefined, ownersFile } : {})
  expect(deleted(report)).toEqual([]); expect(domain(report).worktrees[0].reason).toBe('task-active')
})
it.each([['file', true], ['cwd', false], ['command', false]])('keeps a worktree used by a process through %s (alternate path casing=%s)', async (type, upper) => {
  const path = worktree('MixedTask'), seen = upper ? path.toUpperCase() : path
  deps.scan.mockResolvedValue({ commands: type === 'command' ? [`node ${seen}/script.mjs`] : [], openPaths: type === 'file' ? [join(seen, 'node_modules/lib/a.js')] : type === 'cwd' ? [seen] : [] })
  expect(domain(await prune({ dryRun: true })).planned).toEqual([])
  const report = await prune()
  expect(deleted(report)).toEqual([]); expect(domain(report).worktrees[0].reason).toBe('in-use')
})
it('fails closed for a failed or malformed process scan', async () => {
  worktree('idle')
  for (const scan of [async () => { throw new Error('lsof failed') }, async () => ({ openPaths: [] })]) {
    const report = await prune({}, { scan })
    expect(deleted(report)).toEqual([]); expect(domain(report).reason).toBe('process-scan-failed')
    expect(report.availableBefore).toBeGreaterThan(0); expect(report.availableAfter).toBe(report.availableBefore)
  }
})
it('keeps a symlinked cache and never follows links inside a cache during deletion', async () => {
  const path = worktree('link'), second = worktree('internal'), outside = join(home, 'outside-target')
  file(join(outside, 'sentinel'), 'safe')
  rmSync(join(path, 'node_modules'), { recursive: true }); symlinkSync(outside, join(path, 'node_modules'))
  symlinkSync(outside, join(second, 'node_modules/link')); age(path); age(second)
  const report = await prune()
  expect(lstatSync(join(path, 'node_modules')).isSymbolicLink()).toBe(true)
  expect(deleted(report)).toEqual([join(second, 'node_modules')]); expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('safe')
})
it('requires both a Python environment marker and a sibling lock or requirements file', async () => {
  const path = worktree('python')
  file(join(path, '.venv/pyvenv.cfg')); file(join(path, 'pyproject.toml')); file(join(path, 'pkg/venv/a')); file(join(path, 'pkg/requirements.txt')); file(join(path, 'other/.venv/pyvenv.cfg')); file(join(path, 'other/requirements.in')); age(path)
  await prune()
  for (const name of ['.venv', 'pkg/venv', 'other/.venv']) expect(existsSync(join(path, name))).toBe(true)
})
it.each([
  ['finished', 20, false],
  [null, 50, true]
])('applies idle thresholds owner=%s age=%s', async (owner, hours, qualifies) => {
  const path = worktree('threshold', { owner }); age(path, hours)
  if (owner) owners.owned[0].finishedAt = NOW - hours * HOUR
  const report = await prune()
  expect(deleted(report).includes(join(path, 'node_modules'))).toBe(qualifies)
})
it('excludes dataDir, stable checkout descendants, Library, Codex, the profile\'s extra roots and main checkouts', async () => {
  owners.extraExcludedRoots = [join(home, 'other_workspaces')]
  const paths = [join(data, 'daemon-releases/x/source'), join(home, 'atelier/.claude/worktrees/x'), join(home, 'Library/x'), join(home, 'Documents/Codex/x'), join(home, 'other_workspaces/x'), repo]
  for (const [i, path] of paths.entries()) {
    if (path === repo) { file(join(repo, 'node_modules/safe')); owners.owned.push({ path: repo, state: 'finished', finishedAt: NOW - 60 * HOUR, taskIds: ['main'] }) }
    else worktree(`excluded-${i}`, { path })
  }
  const report = await prune()
  expect(deleted(report)).toEqual([])
  expect(domain(report).worktrees.every(entry => entry.reason === 'excluded')).toBe(true)
  for (const path of paths) expect(existsSync(join(path, 'node_modules'))).toBe(true)
})
it('guards tracked or nonignored cache dirs without rejecting unrelated source edits', async () => {
  const path = fixture()
  tracked = ['src/a.ts', 'ios/Pods/a']; unignored.add('pkg/__pycache__')
  file(join(path, 'src/a.ts'), 'modified source'); age(join(path, 'src/a.ts'))
  const report = await prune()
  expect(domain(report).kept).toContainEqual({ name: join(path, 'ios/Pods'), reason: 'tracked-files' })
  expect(domain(report).kept).toContainEqual({ name: join(path, 'pkg/__pycache__'), reason: 'not-ignored' })
  expect(deleted(report)).toContain(join(path, 'node_modules'))
})
it('keeps a locked worktree and fails closed for git failure', async () => {
  const locked = worktree('locked', { locked: true }), unknown = worktree('unknown')
  const original = deps.git
  deps.git = async (...args) => { if (args[0][0] === 'ls-files' && args[1] === unknown) throw new Error('orphaned admin'); return original(...args) }
  const report = await prune()
  expect(deleted(report)).toEqual([])
  expect(domain(report).worktrees).toEqual(expect.arrayContaining([expect.objectContaining({ path: locked, reason: 'git-locked' }), expect.objectContaining({ path: unknown, reason: 'git-check-failed' })]))
})
it('records a deletion failure and continues to the next directory', async () => {
  const path = fixture()
  const { removeEntry } = await import('../bin/retention-primitives.mjs')
  const report = await prune({}, { removeEntry: target => { if (target === join(path, 'node_modules')) throw new Error('Permission denied'); return removeEntry(target) } })
  expect(domain(report).failed).toContainEqual({ name: join(path, 'node_modules'), error: 'Permission denied' })
  expect(deleted(report)).toContain(join(path, 'pkg/__pycache__'))
})
it('dry run writes no report and plans exactly what a real run deletes', async () => {
  fixture(); const before = snapshot(home), dry = await prune({ dryRun: true })
  expect(snapshot(home)).toEqual(before); expect(deleted(dry)).toEqual([])
  expect(readdirSync(join(data, 'artifact-retention'))).toEqual(['worktree-caches.lock.sqlite'])
  const real = await prune()
  expect(domain(dry).planned.sort()).toEqual(deleted(real))
})
it.each([
  'disabled'
])('honors the %s switch without writing reports', async name => {
  const path = worktree('disabled'); file(join(data, 'artifact-retention', name)); const before = snapshot(data)
  const report = await prune()
  expect(report.disabled).toBe(true); expect(snapshot(data)).toEqual(before); expect(existsSync(join(path, 'node_modules'))).toBe(true)
})
it('rejects stale, malformed and symlinked owner manifests', async () => {
  worktree('old')
  expect(domain(await prune({ owners: { ...owners, generatedAt: NOW - WORKTREE_CACHES.manifestMaxAgeMs - 1 } })).reason).toBe('owners-stale')
  expect(domain(await prune({ owners: { ...owners, owned: [{ path: 'relative' }] } })).reason).toBe('owners-invalid')
  expect(domain(await prune({ owners: { ...owners, extraExcludedRoots: ['relative'] } })).reason).toBe('owners-invalid')
  const source = join(root, 'owners.json'), link = join(root, 'link.json'); file(source, JSON.stringify(owners)); symlinkSync(source, link)
  expect(domain(await prune({ owners: undefined, ownersFile: link })).reason).toBe('owners-invalid')
})
it('discovers fixed-root worktrees and known repo submodules, stopping at nested repositories', async () => {
  const outer = worktree('outer'), nested = worktree('nested', { path: join(outer, 'nested'), owner: 'active' })
  // Not in git registration or manifest: discover through fixed roots alone.
  const orphan = worktree('orphan', { owner: null }); registered = registered.filter(entry => entry.path !== orphan)
  age(outer); const report = await prune()
  // An owner inside W protects W as well as its nested worktree.
  expect(domain(report).worktrees.find(entry => entry.path === outer).reason).toBe('task-active')
  expect(existsSync(join(nested, 'node_modules'))).toBe(true); expect(deleted(report)).toContain(join(orphan, 'node_modules'))
})
it('refreshes stale process evidence and stops further deletion when the refresh fails', async () => {
  worktree('a'); worktree('b'); let now = NOW
  deps.now = () => now
  const original = deps.git
  deps.git = async (...args) => { const answer = await original(...args); if (args[0][0] === 'ls-files') now += WORKTREE_CACHES.scanMaxAgeMs; return answer }
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockRejectedValueOnce(new Error('lsof disappeared'))
  const report = await prune()
  expect(domain(report).reason).toBe('process-scan-failed'); expect(deleted(report)).toEqual([])
})
it('rechecks ancestors after git yields, preserving a replacement symlink and its target', async () => {
  const path = worktree('race'), outside = join(home, 'safe-target'); file(join(outside, 'node_modules/secret'), 'safe')
  file(join(path, 'pkg/node_modules/lib')); age(path)
  const original = deps.git
  deps.git = async (...args) => { const answer = await original(...args); if (args[0].includes('--others')) { rmSync(join(path, 'pkg'), { recursive: true }); symlinkSync(outside, join(path, 'pkg')) }; return answer }
  await prune(); expect(readFileSync(join(outside, 'node_modules/secret'), 'utf8')).toBe('safe')
})
const ruffTag = 'Signature: 8a477f597d28d172789f06886806bc55\n'
const ruffIgnore = '# Automatically created by ruff.\n*\n'
const packageScript = script => JSON.stringify({ scripts: { build: script } })
const proof = (content = {}, children = [], outer = []) => ({
  files: new Set(Object.keys(content)), outerFiles: new Set(outer),
  childFile: name => children.includes(name), read: name => content[name] ?? null
})
// Shared negative evidence exercises the pure rule and both deletion tiers.
const unprovenBuildCases = [
  ['configured root', 'dist', 'vite build', { 'vite.config.ts': "export default {root: 'web'}" }],
  ['configured root with output flag', 'dist', 'vite build --outDir dist', { 'vite.config.ts': "export default {root: 'web'}" }],
  ['configured root with another output', 'out', 'vite build --outDir out', { 'vite.config.ts': "export default {root: 'web'}" }],
  ['dynamic root', 'dist', 'vite build --outDir dist', { 'vite.config.ts': "export default {root: resolve('web')}" }],
  ['electron renderer root', 'out', 'electron-vite build', { 'electron.vite.config.ts': "export default {renderer: {root: 'web'}}" }],
  ['wrapped echo', 'dist', 'env echo --outDir dist', {}],
  ['unknown builder', 'dist', 'custom-build --outDir dist', {}],
  ['no emit', 'dist', 'tsc --noEmit --outDir dist', {}],
  ['TypeScript missing local config', 'dist', 'tsc --outDir dist', {}],
  ['TypeScript output file elsewhere', 'dist', 'tsc --outDir dist', { 'tsconfig.json': '{"compilerOptions":{"outFile":"build/all.js"}}' }],
  ['TypeScript declarations elsewhere', 'dist', 'tsc --outDir dist', { 'tsconfig.json': '{"compilerOptions":{"emitDeclarationOnly":true,"declarationDir":"types"}}' }],
  ['configured no emit', 'dist', 'tsc --outDir dist', { 'tsconfig.json': '{"compilerOptions":{"noEmit":true}}' }],
  ['inherited TypeScript config', 'dist', 'tsc --outDir dist', { 'tsconfig.json': '{"extends":"./base.json"}' }],
  ['TypeScript list only', 'dist', 'tsc --listFilesOnly --outDir dist', {}],
  ['help', 'dist', 'vite build --help', {}],
  ['help with output flag', 'dist', 'vite build --outDir dist -h', {}],
  ['wrapped help', 'dist', 'pnpm exec vite build --help', {}],
  ['electron version', 'out', 'electron-vite build --version', {}],
  ['esbuild version', 'dist', 'esbuild src.ts --version --outfile=dist/main.js', {}],
  ['unsupported output option', 'dist', 'vite build --outfile dist/main.js', {}],
  ['alternate config and output flag', 'dist', 'vite build --config other.ts --outDir dist', {}],
  ['unknown mode', 'dist', 'vite build --unknown --outDir dist', {}],
  ['disabled write', 'dist', 'vite build', { 'vite.config.ts': 'export default {build: {write: false}}' }]
]
const markerCases = [
  ['ruff tag', '.ruff_cache', {}, { 'CACHEDIR.TAG': ruffTag }],
  ['ruff ignore', '.ruff_cache', {}, { '.gitignore': ruffIgnore }],
  ['egg-info', 'pkg.egg-info', { 'pyproject.toml': '' }, { 'PKG-INFO': 'Metadata-Version: 2.1' }],
  ['src egg-info', 'src/pkg.egg-info', { 'setup.py': '' }, { 'PKG-INFO': 'Metadata-Version: 2.1' }],
  ['dotnet bin', 'bin', { 'App.csproj': '' }, {}],
  ['dotnet obj', 'obj', { 'Lib.fsproj': '' }, {}],
  ['vite dist', 'dist', { 'package.json': packageScript('tsc --noEmit && vite build'), 'vite.config.ts': "export default {build: {outDir: 'dist'}}" }, {}],
  ['typescript dist', 'dist', { 'package.json': packageScript('tsc --outDir dist'), 'tsconfig.json': '{}' }, {}],
  ['explicit vite dist', 'dist', { 'package.json': packageScript('vite build --outDir dist'), 'vite.config.ts': "export default {root: '.'}" }, {}],
  ['electron out', 'out', { 'package.json': packageScript('electron-vite build') }, {}],
  ['tsbuildinfo', 'tsconfig.typecheck.tsbuildinfo', { 'tsconfig.typecheck.json': '{}' }, null]
]
function createMarkerCache(path, target, markers, children) {
  for (const [name, contents] of Object.entries(markers)) file(join(path, name), contents)
  if (children === null) file(join(path, target), 'incremental cache')
  else {
    for (const [name, contents] of Object.entries(children)) file(join(path, target, name), contents)
    file(join(path, target, 'a.bin'), 'first payload'); file(join(path, target, 'z.bin'), 'remaining payload')
  }
}
const cacheProofCases = [
  ...CACHE_NAMES.map(name => [name, 'dir', proof(), 'remove']),
  ['DerivedData', 'dir', proof(), 'derived-data'],
  ['Pods', 'dir', proof({ 'Podfile.lock': '' }), 'remove'],
  ['Pods', 'dir', proof(), null],
  ['.venv', 'dir', proof({ 'requirements-dev.txt': '' }, ['pyvenv.cfg']), 'remove'],
  ['.venv', 'dir', proof({ 'requirements.in': '' }, ['pyvenv.cfg']), null],
  ['.venv', 'dir', proof({ 'uv.lock': '' }), null],
  ['node_modules', 'link', proof(), null],
  ['node_modules', 'file', proof(), null],
  ['.ruff_cache', 'dir', proof({ '.ruff_cache/CACHEDIR.TAG': ruffTag }), 'remove'],
  ['.ruff_cache', 'dir', proof({ '.ruff_cache/.gitignore': ruffIgnore }), 'remove'],
  ['.ruff_cache', 'dir', proof(), null],
  ['.ruff_cache', 'dir', proof({ '.ruff_cache/CACHEDIR.TAG': 'wrong signature' }), null],
  ['pkg.egg-info', 'dir', proof({ 'pyproject.toml': '' }, ['PKG-INFO']), 'remove'],
  ['pkg.egg-info', 'dir', proof({}, ['PKG-INFO'], ['setup.py']), 'remove'],
  ['pkg.egg-info', 'dir', proof({}, ['PKG-INFO']), null],
  ['pkg.egg-info', 'dir', proof({ 'setup.cfg': '' }), null],
  ['bin', 'dir', proof({ 'App.csproj': '' }), 'remove'],
  ['obj', 'dir', proof({ 'Lib.fsproj': '' }), 'remove'],
  ['obj', 'dir', proof({ 'Lib.vbproj': '' }), 'remove'],
  ['bin', 'dir', proof({ 'package.json': '{}' }), null],
  ['Bin', 'dir', proof({ 'App.csproj': '' }), null],
  ['tsconfig.typecheck.tsbuildinfo', 'file', proof({ 'tsconfig.typecheck.json': '' }), 'remove'],
  ['tsconfig.typecheck.tsbuildinfo', 'file', proof({ 'tsconfig.json': '' }), null],
  ['tsconfig.typecheck.tsbuildinfo', 'dir', proof({ 'tsconfig.typecheck.json': '' }), null],
  ['tsconfig.typecheck.tsbuildinfo', 'link', proof({ 'tsconfig.typecheck.json': '' }), null],
  ...unprovenBuildCases.map(([, name, script, config]) => [name, 'dir', proof({ 'package.json': packageScript(script), ...config }), null]),
  ...[
    ['dist', 'vite build', {}, 'remove'],
    ['dist', 'npx vite build', {}, 'remove'],
    ['dist', 'vite build --outDir dist', { 'vite.config.ts': "export default {root: '.', build: {outDir: 'dist'}}" }, 'remove'],
    ['dist', 'vite build', { 'vite.config.ts': "export default {root: './'}" }, 'remove'],
    ['out', 'vite build --outDir out', {}, 'remove'],
    ['dist', 'pnpm exec vite build', {}, 'remove'],
    ['dist', 'yarn vite build', {}, 'remove'],
    ['dist', 'vite build', { 'vite.config.ts': "export default {outDir: 'dist'}" }, 'remove'],
    ['dist', 'vite build', { 'vite.config.ts': "export default {outDir: 'build'}" }, null],
    ['dist', 'vite build', { 'vite.config.ts': "export default {outDir: resolve('dist')}" }, null],
    ['dist', 'vite build', { 'vite.config.ts': "export default {outDir: 'dist' + suffix}" }, null],
    ['dist', 'vite build', { 'vite.config.ts': "export default {outDir: 'dist'}", 'vite.config.js': 'export default {outDir}' }, null],
    ['dist', 'tsc --noEmit && vite build', {}, 'remove'],
    ['dist', 'vite build --outDir web', {}, null],
    ['dist', 'vite build --config other.ts', {}, null],
    ['dist', 'vite build -c other.ts', {}, null],
    ['dist', 'vite build other-root', {}, null],
    ['dist', 'vite build other-root --outDir dist', {}, null],
    ['dist', 'vite build --outDir dist other-root', {}, null],
    ['dist', 'npx echo --outDir dist', {}, null],
    ['dist', 'cd apps/mobile && vite build', {}, null],
    ['dist', 'MODE=test cd apps/mobile && vite build', {}, null],
    ['dist', 'source setup.sh && vite build', {}, null],
    ['dist', `eval 'cd apps/mobile' && vite build`, {}, null],
    ['dist', 'node source.js # --outDir dist', {}, null],
    ['dist', '# tsc --outDir dist', {}, null],
    ['dist', 'vite build # ordinary comment', {}, 'remove'],
    ['dist', 'echo vite build', {}, null],
    ['dist', 'echo --outDir dist', {}, null],
    ['dist', `echo 'example; tsc --outDir dist; done'`, {}, null],
    ['dist', `printf 'example && vite build && done'`, {}, null],
    ['dist', 'tsc --outDir dist', { 'tsconfig.json': '{}' }, 'remove'],
    ['dist', 'tsc --outDir="./dist"', { 'tsconfig.json': '{}' }, 'remove'],
    ['dist', "tsc --outDir 'dist/nested'", { 'tsconfig.json': '{}' }, 'remove'],
    ['dist', 'tsc src.ts --outDir dist', { 'tsconfig.json': '{"compilerOptions":{"noEmit":true}}' }, 'remove'],
    ['dist', 'tsc --outDir dist/../source', {}, null],
    ['dist', 'tsc --outDir dist --outDir build', {}, null],
    ['dist', 'esbuild src.ts --outfile=dist/main.js', {}, 'remove'],
    ['dist', 'esbuild src.ts --outfile=dist', {}, null],
    ['out', 'electron-vite build', {}, 'remove'],
    ['out', 'electron-vite build', { 'electron.vite.config.ts': "export default {main: {build: {outDir: 'out/main'}}}" }, 'remove'],
    ['out', 'vite build', {}, null],
    ['dist', 'electron-vite build', {}, null]
  ].map(([name, script, config, expected]) => [name, 'dir', proof({ 'package.json': packageScript(script), ...config }), expected]),
  ['dist', 'dir', proof({ 'package.json': 'invalid' }), null],
  ['dist', 'dir', proof({ 'package.json': '{"scripts":[]}' }), null],
  ['dist', 'dir', proof({ 'package.json': '{"scripts":{"build":12}}' }), null],
  ['dist', 'dir', proof(), null]
]
it('recognizes only cache entries with rebuild evidence', () => {
  for (const [name, kind, evidence, expected] of cacheProofCases) {
    const stat = { isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link' }
    expect(matchCacheEntry(name, stat, evidence), `${name} (${kind})`).toBe(expected)
  }
})

it.each(markerCases.filter(([name]) => ['ruff tag', 'src egg-info', 'dotnet bin', 'explicit vite dist', 'tsbuildinfo'].includes(name)))('prunes only the marker-proven %s and keeps unmarked content', async (_, target, markers, children) => {
  const path = worktree('markers'), proven = join(path, 'proven'), unproven = join(path, 'unproven')
  rmSync(join(path, 'node_modules'), { recursive: true })
  createMarkerCache(proven, target, markers, children)
  createMarkerCache(unproven, target, {}, children === null ? null : {})
  age(path)
  const dry = await prune({ dryRun: true })
  expect(domain(dry).planned).toEqual([join(proven, target)])
  expect(deleted(await prune())).toEqual(domain(dry).planned)
  for (const name of [join('unproven', target), 'src/a.ts', '.env', 'outputs/evidence.json']) expect(existsSync(join(path, name))).toBe(true)
  expect(deleted(await prune())).toEqual([])
})
it.each([
  'symlink'
])('keeps a tsbuildinfo replaced by a %s during Git inspection', async kind => {
  const path = worktree('race-file'), target = join(path, 'tsconfig.tsbuildinfo'), outside = join(home, 'outside-cache')
  file(outside, 'safe'); file(join(path, 'tsconfig.json'), '{}'); file(target); age(path)
  const original = deps.git
  deps.git = async (...args) => {
    const answer = await original(...args)
    if (args[0].includes('--others')) { unlinkSync(target); if (kind === 'symlink') symlinkSync(outside, target); else mkdirSync(target) }
    return answer
  }
  expect(domain(await prune()).kept).toContainEqual({ name: target, reason: 'path-changed' })
  expect(readFileSync(outside, 'utf8')).toBe('safe'); expect(existsSync(target)).toBe(true)
})
it.each([
  'pyproject.toml',
  '.ruff_cache/CACHEDIR.TAG'
])('rejects a symlinked structural marker %s', async marker => {
  const path = worktree('linked-marker'), outside = join(home, 'marker')
  const target = marker === 'pyproject.toml' || marker.includes('PKG-INFO') ? 'pkg.egg-info' : marker === 'App.csproj' ? 'bin' : marker === 'tsconfig.json' ? 'tsconfig.tsbuildinfo' : marker === 'package.json' ? 'dist' : '.ruff_cache'
  createMarkerCache(path, target, { 'pyproject.toml': '' }, target.endsWith('tsbuildinfo') ? null : { 'PKG-INFO': '' })
  file(outside, marker.endsWith('CACHEDIR.TAG') ? ruffTag : packageScript('vite build'))
  rmSync(join(path, marker), { force: true }); symlinkSync(outside, join(path, marker)); age(path)
  expect(deleted(await prune())).not.toContain(join(path, target)); expect(existsSync(join(path, target))).toBe(true)
})
it.each([
  ['dist', { 'package.json': 'x'.repeat(256 * 1024 + 1) }, {}, 'oversized package'],
  ['bin', { 'App.csproj': '' }, {}, 'tracked'],
  ['tsconfig.tsbuildinfo', { 'tsconfig.json': '{}' }, null, 'tracked'],
  ['tsconfig.tsbuildinfo', { 'tsconfig.json': '{}' }, null, 'visible'],
  ['dist', { 'package.json': packageScript('vite build') }, { '.env.local': 'safe' }, 'protected'],
  ['out', { 'package.json': packageScript('electron-vite build') }, { 'outputs/evidence.json': 'safe' }, 'protected'],
  ['dist', { 'package.json': packageScript('vite build') }, { '.git/HEAD': 'safe' }, 'nested']
])('keeps %s when the existing guard rejects %s (%s)', async (target, markers, children, guard) => {
  const path = worktree('guarded-marker'); createMarkerCache(path, target, markers, children); age(path)
  if (guard === 'tracked') tracked = [children === null ? target : target + '/a.bin']
  if (guard === 'visible') unignored.add(target)
  const before = snapshot(join(path, target.endsWith('tsbuildinfo') ? '.' : target))
  expect(domain(await prune({ dryRun: true })).planned).not.toContain(join(path, target))
  const report = await prune()
  expect(deleted(report)).not.toContain(join(path, target))
  expect(existsSync(join(path, target))).toBe(true)
  if (!target.endsWith('tsbuildinfo')) expect(snapshot(join(path, target))).toEqual(before)
})
it.each([
  'deeper-src'
])('never searches beyond the approved egg-info project boundary: %s', async kind => {
  const path = worktree('src', { path: join(home, 'atelier-worktrees/src') })
  const target = kind === 'src-root' ? 'pkg.egg-info' : 'src/deep/pkg.egg-info'
  file(join(kind === 'src-root' ? dirname(path) : path, 'pyproject.toml'))
  createMarkerCache(path, target, {}, { 'PKG-INFO': '' }); age(path)
  expect(deleted(await prune())).not.toContain(join(path, target))
})
it.each(['outputs/proof.json', '.env', '.env.local', '.git/config', 'nested/.git/HEAD', 'pkg/.git/HEAD', 'a/b/.GIT/config', 'pkg/.git', 'Outputs/proof.json', '.ENV.local', '.GiT/config'])('keeps protected content %s inside a matched cache', async name => {
  const contents = name === 'pkg/.git' ? 'gitdir: /nested/repository' : 'safe'
  const path = worktree('protected'); file(join(path, 'node_modules', name), contents); age(path)
  expect(domain(await prune({ dryRun: true })).planned).toEqual([])
  const report = await prune()
  expect(deleted(report)).toEqual([])
  if (!/^\.git\//i.test(name)) expect(domain(report).kept).toContainEqual({ name: join(path, 'node_modules'), reason: 'protected-content' })
  expect(readFileSync(join(path, 'node_modules', name), 'utf8')).toBe(contents)
})
it.each([
  ['.venv', 'lib/python3.12/site-packages/langchain_core/outputs/__init__.py']
])('prunes package entries named like evidence deep inside %s: %s', async (cache, entry) => {
  const path = worktree('package'), target = join(path, cache)
  file(join(target, entry))
  if (cache === '.venv') { file(join(target, 'pyvenv.cfg')); file(join(path, 'uv.lock')) }
  const preserved = ['src/a.ts', '.env', 'outputs/evidence.json'].map(name => [name, readFileSync(join(path, name), 'utf8')])
  age(path)
  const dry = await prune({ dryRun: true })
  expect(domain(dry).planned).toContain(target); expect(existsSync(join(target, entry))).toBe(true)
  expect(deleted(await prune())).toEqual(domain(dry).planned.sort()); expect(existsSync(target)).toBe(false)
  for (const [name, contents] of preserved) expect(readFileSync(join(path, name), 'utf8')).toBe(contents)
  expect(deleted(await prune())).toEqual([])
})
it.each(['outputs/proof.json', '.env', 'Outputs/proof.json', '.ENV.local'])('keeps root evidence %s inside a validated venv', async name => {
  const path = worktree('venv-evidence'), target = join(path, '.venv')
  file(join(target, 'pyvenv.cfg')); file(join(path, 'uv.lock')); file(join(target, name), 'safe'); age(path)
  expect(domain(await prune({ dryRun: true })).planned).not.toContain(target)
  expect(domain(await prune()).kept).toContainEqual({ name: target, reason: 'protected-content' })
  expect(readFileSync(join(target, name), 'utf8')).toBe('safe')
})
it('keeps an actual repository nested inside a validated venv', async () => {
  const path = worktree('editable-venv'), target = join(path, '.venv'), nested = join(target, 'src/pkg')
  file(join(target, 'pyvenv.cfg')); file(join(path, 'uv.lock')); file(join(nested, 'source.py'), 'uncommitted')
  execFileSync('git', ['init', '-q', nested])
  age(path)
  expect(domain(await prune({ dryRun: true })).planned).not.toContain(target)
  expect(domain(await prune()).kept).toContainEqual({ name: target, reason: 'protected-content' })
  expect(readFileSync(join(nested, 'source.py'), 'utf8')).toBe('uncommitted')
  expect(existsSync(join(nested, '.git/HEAD'))).toBe(true)
})
it('isolates a broken legacy repository while pruning a healthy worktree', async () => {
  const broken = join(repo, 'legacy'); file(join(broken, '.git'), 'gitdir: /missing\n'); file(join(broken, '.worktrees/child/.git'), 'gitdir: /missing\n'); file(join(broken, '.worktrees/child/node_modules/a'), 'safe')
  const healthy = worktree('healthy'), original = deps.git
  deps.git = async (...args) => { if (args[0][0] === 'worktree' && args[1] === broken) throw new Error('not a git repository'); return original(...args) }
  const report = await prune()
  expect(deleted(report)).toEqual([join(healthy, 'node_modules')]); expect(domain(report).discoveryErrors).toEqual([{ name: broken, error: 'not a git repository' }])
  expect(existsSync(join(broken, '.worktrees/child/node_modules/a'))).toBe(true)
})
it.each([
  ['--dry-run'],
  ['--unknown'],
  ['--owners-file', 'x', '--owners-file', 'y']
])('refuses a CLI run without one explicit owners manifest or with malformed arguments %j', (...args) => {
  const bin = join(root, 'atelier-worktree-caches')
  symlinkSync(join(import.meta.dirname, '../bin/worktree-caches.mjs'), bin)
  try { execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8' }); throw new Error('Expected refusal') }
  catch (error) { expect(error.status).toBe(1) }
})
it.each(['cache deletion', 'target preflight'])('refreshes process evidence after a slow %s and keeps the newly busy caches', async slow => {
  const path = fixture(); let now = NOW
  const { removeEntry } = await import('../bin/retention-primitives.mjs')
  deps.now = () => now
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockResolvedValueOnce({ commands: [], openPaths: [path] })
  const injected = slow === 'cache deletion'
    ? { removeEntry: target => { const result = removeEntry(target); now += WORKTREE_CACHES.scanMaxAgeMs; return result } }
    : { inspectTarget: () => { now += WORKTREE_CACHES.scanMaxAgeMs; return null } }
  const report = await prune({}, injected)
  expect(domain(report).deleted).toHaveLength(slow === 'cache deletion' ? 1 : 0); expect(domain(report).worktrees[0].reason).toBe('in-use')
})
it('keeps all remaining worktrees when a proof outlives both ownership and runtime budgets', async () => {
  const a = worktree('a'), b = worktree('b'); let now = NOW
  deps.now = () => now
  const original = deps.git
  deps.git = async (...args) => { const answer = await original(...args); if (args[0][0] === 'ls-files') now += WORKTREE_CACHES.runBudgetMs; return answer }
  const report = await prune()
  expect(deleted(report)).toEqual([]); expect(domain(report).reason).toBe('owners-stale'); expect(domain(report).deferred).toBe(2)
  for (const path of [a, b]) expect(existsSync(join(path, 'node_modules'))).toBe(true)
})
it('keeps a worktree when source traversal exceeds the depth bound', async () => {
  const path = worktree('deep'); file(join(path, ...Array(WORKTREE_CACHES.maxWalkDepth + 2).fill('deep'), 'source.ts')); age(path)
  const report = await prune()
  expect(deleted(report)).toEqual([]); expect(domain(report).worktrees[0].reason).toBe('walk-limit')
})
it('recovers a partially deleted cache on the next run without resetting its idle clock', async () => {
  const path = worktree('partial'); file(join(path, 'node_modules/lib/b.js')); age(path)
  let unlinks = 0
  const first = await prune({}, { unlink: entry => { if (++unlinks === 2) throw new Error('interrupted'); unlinkSync(entry) } })
  expect(domain(first).failed).toHaveLength(1); expect(first.freedBytes).toBeGreaterThan(0)
  const second = await prune()
  expect(deleted(second)).toEqual([join(path, 'node_modules')]); expect(existsSync(join(path, 'src/a.ts'))).toBe(true)
  expect(deleted(await prune())).toEqual([])
})
it('keeps orphaned git metadata and malformed registration without risking source', async () => {
  const path = worktree('corrupt'); file(join(path, '.git'), 'not a git pointer'); age(path)
  const report = await prune()
  expect(deleted(report)).toEqual([]); expect(domain(report).worktrees[0].reason).toBe('walk-failed')
})

it.each(['atelier', 'Atelier'])('always protects the fixed %s stable checkout root when the configured source is a task checkout', async spelling => {
  const path = worktree('stable-nested', { path: join(home, spelling, '.claude/worktrees/task') })
  owners.stableCheckout = join(home, 'temporary-source-checkout')
  expect(domain(await prune({ dryRun: true })).planned).toEqual([])
  const report = await prune()
  expect(deleted(report)).toEqual([])
  expect(domain(report).worktrees.find(entry => entry.path === path).reason).toBe('excluded')
  expect(existsSync(join(path, 'node_modules'))).toBe(true)
})

it.each([
  'Outputs',
  '.ENV.local'
])('keeps protected DerivedData target root %s in dry runs, real runs and reruns', async name => {
  const path = worktree('protected-derived'), protectedFile = join(path, 'DerivedData', name, 'proof.json')
  file(protectedFile, 'safe'); file(join(path, 'DerivedData/Build/product')); age(path)
  const dry = await prune({ dryRun: true })
  expect(domain(dry).planned.sort()).toEqual(['node_modules', 'DerivedData/Build'].map(name => join(path, name)).sort())
  expect(readFileSync(protectedFile, 'utf8')).toBe('safe')
  const real = await prune()
  expect(deleted(real)).toEqual(domain(dry).planned.sort())
  expect(readFileSync(protectedFile, 'utf8')).toBe('safe')
  const before = snapshot(path), again = await prune()
  expect(deleted(again)).toEqual([]); expect(again.freedBytes).toBe(0); expect(snapshot(path)).toEqual(before)
})
it.each([
  'NODE_MODULES/lib/a.js'
])('keeps tracked cache paths despite index casing %s', async indexedPath => {
  const path = worktree('tracked-case'); tracked = [indexedPath]
  expect(domain(await prune({ dryRun: true })).planned).toEqual([])
  const report = await prune()
  expect(deleted(report)).toEqual([])
  expect(domain(report).kept).toContainEqual({ name: join(path, 'node_modules'), reason: 'tracked-files' })
  expect(existsSync(join(path, 'node_modules/lib/a.js'))).toBe(true)
})
it('protects tracked paths with canonically equivalent Unicode spelling', async () => {
  const path = worktree('unicode-index'), cache = join(path, 'caf\u00e9/node_modules')
  file(join(cache, 'tracked.js'), 'safe'); age(path); tracked = ['cafe\u0301/NODE_MODULES/tracked.js']
  expect(domain(await prune({ dryRun: true })).planned).not.toContain(cache)
  await prune(); expect(readFileSync(join(cache, 'tracked.js'), 'utf8')).toBe('safe')
})
it('protects a real Git index after a cache directory is renamed only by case', async () => {
  const realRepo = join(home, 'real-repo'), path = join(home, 'atelier-worktrees/real-case')
  mkdirSync(realRepo)
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  git(realRepo, 'init', '-q'); git(realRepo, 'config', 'core.ignorecase', 'true')
  file(join(realRepo, '.gitignore'), 'node_modules/\n'); file(join(realRepo, 'NODE_MODULES/tracked.js'), 'tracked source')
  git(realRepo, 'add', '-f', '.gitignore', 'NODE_MODULES/tracked.js')
  git(realRepo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  git(realRepo, 'worktree', 'add', '-q', '-b', 'fixture', path)
  renameSync(join(path, 'NODE_MODULES'), join(path, 'temporary-name')); renameSync(join(path, 'temporary-name'), join(path, 'node_modules'))
  age(realRepo); age(path)
  owners.repositories = [realRepo]; owners.owned = [{ path, state: 'finished', finishedAt: NOW - 60 * HOUR, taskIds: ['real-case'] }]
  expect(git(path, 'ls-files')).toContain('NODE_MODULES/tracked.js')
  const injected = { ...deps, git: async (args, cwd) => git(cwd, ...args) }
  const run = dryRun => pruneWorktreeCaches({ data, owners, dryRun }, injected)
  expect(domain(await run(true)).planned).toEqual([])
  expect(deleted(await run(false))).toEqual([])
  expect(readFileSync(join(path, 'node_modules/tracked.js'), 'utf8')).toBe('tracked source')
  expect(deleted(await run(false))).toEqual([])
})
it('deduplicates filesystem aliases and retains the active owner across path spellings', async context => {
  const path = worktree('MixedTask'), alias = join(dirname(path), 'mixedtask')
  if (!existsSync(alias)) { context.skip(); return }
  owners.owned = [{ path: join(alias, 'src/missing'), state: 'active', finishedAt: null, taskIds: ['active-alias'] }, { path: alias, state: 'finished', finishedAt: NOW - 60 * HOUR, taskIds: ['finished-alias'] }]
  const report = await prune({ dryRun: true })
  expect(domain(report).worktrees).toHaveLength(1)
  expect(domain(report).worktrees[0].reason).toBe('task-active'); expect(domain(report).planned).toEqual([])
})
it('retains a main checkout discovered through another case spelling', async context => {
  const path = worktree('MainTask'), alias = join(dirname(path), 'maintask')
  if (!existsSync(alias)) { context.skip(); return }
  owners.repositories.push(alias)
  expect(domain(await prune({ dryRun: true })).planned).toEqual([])
  expect(deleted(await prune())).toEqual([])
})
it('does not descend into evidence or environment directories with alternate casing', async () => {
  const path = worktree('protected-walk')
  file(join(path, 'Outputs/node_modules/proof'), 'safe'); file(join(path, '.ENV.local/node_modules/proof'), 'safe'); age(path)
  const report = await prune()
  expect(deleted(report)).toEqual([join(path, 'node_modules')])
  expect(readFileSync(join(path, 'Outputs/node_modules/proof'), 'utf8')).toBe('safe')
  expect(readFileSync(join(path, '.ENV.local/node_modules/proof'), 'utf8')).toBe('safe')
})
it.each(['', 'src'])('retains active ownership through a symlink to %s with a missing child', async descendant => {
  const path = worktree('symlink-owner', { owner: null }), alias = join(home, 'owner-alias')
  symlinkSync(join(path, descendant), alias)
  owners.owned = [{ path: join(alias, 'missing/child'), state: 'active', finishedAt: null, taskIds: ['aliased-owner'] }]
  const report = await prune({ dryRun: true })
  expect(domain(report).worktrees.find(entry => entry.path === path).reason).toBe('task-active')
  expect(domain(report).planned).toEqual([]); expect(deleted(await prune())).toEqual([])
})

// Use real linked worktrees: ignore rules must be proved by Git, not the mock.
function realWorktree(name, ignore = '') {
  const realRepo = join(home, 'real-repo'), path = join(home, 'atelier-worktrees', name)
  mkdirSync(realRepo)
  const git = (...args) => execFileSync('git', ['-C', realRepo, ...args], { encoding: 'utf8' })
  git('init', '-q')
  file(join(realRepo, '.gitignore'), ignore)
  file(join(realRepo, 'src/a.py'), 'original source')
  git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  git('worktree', 'add', '-q', '-b', 'fixture', path)
  file(join(path, 'src/a.py'), 'uncommitted source')
  file(join(path, '.env'), 'private fixture'); file(join(path, 'outputs/evidence.json'), 'evidence')
  owners.repositories = [realRepo]
  owners.owned = [{ path, state: 'finished', finishedAt: NOW - 60 * HOUR, taskIds: [name] }]
  return { path, realRepo }
}
const realDeps = () => ({ now: () => NOW, statfs: deps.statfs, scan: deps.scan, log: deps.log })

it.each([null, '.venv/lib/python3.12/site-packages/pkg/outputs/index.py'])('proves internal ignore content with real Git and preserves visible or tracked content (interrupt=%s)', async interrupted => {
  const { path, realRepo } = realWorktree('internal-ignore', '__pycache__/\nnode_modules/\n')
  for (const [name, content] of Object.entries({
    'uv.lock': 'lock', '.venv/pyvenv.cfg': 'home = fixture', '.venv/.gitignore': '*\n', '.venv/lib/0.py': 'first dependency', '.venv/lib/a.py': 'dependency', '.venv/share/man/m.1': 'manual',
    '.venv/lib/python3.12/site-packages/pkg/outputs/index.py': 'package output',
    '.mypy_cache/.gitignore': '*\n', '.mypy_cache/a.json': '{}', '.mypy_cache/x.json': '{}',
    '.pytest_cache/.gitignore': '*\n!keep.txt\n', '.pytest_cache/keep.txt': 'keep',
    'cache-src/.mypy_cache/x.json': 'visible', 'pkg/a.py': 'untracked source', 'pkg/__pycache__/a.pyc': 'bytecode',
    'we:ird* [x]/.mypy_cache/.gitignore': '*\n', 'we:ird* [x]/.mypy_cache/x.json': '{}',
    'we:ird* [x]/.pytest_cache/keep.txt': 'visible literal path', ':magic?/.mypy_cache/keep.txt': 'visible leading colon',
    'tracked/.mypy_cache/.gitignore': '*\n', 'tracked/.mypy_cache/source.json': 'tracked'
  })) file(join(path, name), content)
  execFileSync('git', ['-C', path, 'add', '-f', 'tracked/.mypy_cache/source.json'])
  mkdirSync(join(path, 'empty/node_modules/sub'), { recursive: true })
  age(realRepo); age(path)
  const run = dryRun => pruneWorktreeCaches({ data, owners, dryRun }, realDeps())
  const expected = ['.venv', '.mypy_cache', 'pkg/__pycache__', 'we:ird* [x]/.mypy_cache', 'empty/node_modules'].map(name => join(path, name)).sort()
  const before = snapshot(path)
  const dry = await run(true)
  expect(domain(dry).planned.sort()).toEqual(expected)
  expect(snapshot(path)).toEqual(before)
  expect(readdirSync(join(data, 'artifact-retention'))).toEqual(['worktree-caches.lock.sqlite'])
  let completed = []
  if (interrupted) {
    const partial = await pruneWorktreeCaches({ data, owners }, { ...realDeps(), unlink: entry => {
      if (entry === join(path, interrupted)) throw new Error('injected interruption')
      unlinkSync(entry)
    } })
    expect(domain(partial).failed).toHaveLength(1)
    expect(readFileSync(join(path, interrupted), 'utf8')).toBeTruthy()
    completed = deleted(partial)
  }
  const report = await run(false)
  expect([...completed, ...deleted(report)].sort()).toEqual(expected)
  for (const name of ['.pytest_cache', 'cache-src/.mypy_cache', 'we:ird* [x]/.pytest_cache', ':magic?/.mypy_cache']) expect(domain(report).kept).toContainEqual({ name: join(path, name), reason: 'not-ignored' })
  expect(domain(report).kept).toContainEqual({ name: join(path, 'tracked/.mypy_cache'), reason: 'tracked-files' })
  for (const [name, content] of [['src/a.py', 'uncommitted source'], ['.env', 'private fixture'], ['outputs/evidence.json', 'evidence'], ['.pytest_cache/keep.txt', 'keep'], ['cache-src/.mypy_cache/x.json', 'visible'], ['tracked/.mypy_cache/source.json', 'tracked']]) expect(readFileSync(join(path, name), 'utf8')).toBe(content)
  expect(deleted(await run(false))).toEqual([])
})

it.each(['legacy', 'coordinator'])('prunes real ASAR dependencies through the Electron host and standalone Node child with %s ownership', mode => {
  const { path, realRepo } = realWorktree('electron-child', 'node_modules/\n')
  const electron = createRequire(join(process.env.ATELIER_CORE_ROOT ?? process.cwd(), 'package.json'))('electron')
  const archive = join(path, 'node_modules/electron/dist/default_app.asar')
  mkdirSync(dirname(archive), { recursive: true })
  // The suite itself also runs in Electron; copy the archive's real bytes.
  const copyArchive = process.versions.electron ? createRequire(import.meta.url)('original-fs').copyFileSync : copyFileSync
  copyArchive(join(dirname(electron), '../Resources/default_app.asar'), archive)
  age(realRepo); age(path)
  const { sql, request } = ownershipDatabase()
  sql.prepare('INSERT INTO projects VALUES(?)').run(realRepo)
  sql.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run('asar', 'done', NOW - 60 * HOUR, NOW)
  sql.prepare('INSERT INTO task_stage_records VALUES(?,?)').run('asar', JSON.stringify({ worktreePath: path }))
  sql.close()
  const script = join(root, 'child.mjs')
  file(script, `
    import { pruneWorktreeCaches } from ${JSON.stringify(new URL('../bin/worktree-caches.mjs', import.meta.url).href)};
    const args = process.argv.slice(2);
    const options = { data: ${JSON.stringify(data)}, ...(args.includes('--owners-file') ? { ownersFile: args[args.indexOf('--owners-file') + 1] } : { ownersRequest: args[args.indexOf('--owners-request') + 1] }), dryRun: args.includes('--dry-run') };
    console.log(JSON.stringify(await pruneWorktreeCaches(options, { now: () => ${NOW}, scan: async () => ({ commands: [], openPaths: [] }), log: () => {} })));
  `)
  const driver = `
    import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
    const archive = ${JSON.stringify(archive)};
    if (!process.versions.electron || (existsSync(archive) && !lstatSync(archive).isDirectory())) throw new Error('ASAR view must be active before import');
    const { createWorktreeCacheService } = await import(${JSON.stringify(new URL('../index.cjs', import.meta.url).href)});
    const retention = ${JSON.stringify(join(data, 'artifact-retention'))};
    const host = { ${mode === 'coordinator' ? `worktreeOwners: async () => (${JSON.stringify(owners)}),` : ''} db: () => ({ name: ${JSON.stringify(request.database)}, prepare: () => { throw new Error('Host SQL forbidden') } }),
      home: () => ${JSON.stringify(home)}, dataPath: () => ${JSON.stringify(data)}, sourceRepository: () => ${JSON.stringify(owners.stableCheckout)},
      retentionDirectory: () => retention, writePrivateJson: (path, value) => { mkdirSync(retention, { recursive: true, mode: 0o700 }); writeFileSync(path, JSON.stringify(value), { mode: 0o600 }) } };
    console.log(JSON.stringify(await createWorktreeCacheService(host, ${JSON.stringify(script)}).run({ source: 'host', dryRun: process.argv[1] === 'dry' })));
  `
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  delete env.ELECTRON_NO_ASAR
  const run = mode => JSON.parse(execFileSync(electron, ['--input-type=module', '--eval', driver, mode], { encoding: 'utf8', env, timeout: 30_000 }).trim().split('\n').at(-1))
  expect(run('dry')).toMatchObject({ planned: 1, deleted: 0, dryRun: true })
  expect(existsSync(archive)).toBe(true)
  expect(readdirSync(join(data, 'artifact-retention'))).toEqual(['worktree-caches.lock.sqlite'])
  expect(run('apply')).toMatchObject({ deleted: 1, dryRun: false })
  expect(existsSync(join(path, 'node_modules'))).toBe(false)
  expect(readFileSync(join(path, 'src/a.py'), 'utf8')).toBe('uncommitted source')
  expect(run('apply').deleted).toBe(0)
})

it.each(['ancestor', 'case', 'unicode', 'failure'])('fails closed on ambiguous or unavailable ignore proof: %s', async kind => {
  const path = worktree('ignore-proof'), parent = 'caf\u00e9', target = join(path, parent, '.mypy_cache')
  file(join(target, 'safe.json')); age(path)
  const original = deps.git
  deps.git = async (...args) => {
    if (!args[0].includes('--others')) return original(...args)
    if (kind === 'failure') throw new Error('git failed')
    return (kind === 'ancestor' ? parent : kind === 'case' ? `${parent.toUpperCase()}/.MYPY_CACHE/SAFE.JSON` : 'cafe\u0301/.mypy_cache/safe.json') + '/\0'
  }
  const report = await prune()
  expect(existsSync(join(target, 'safe.json'))).toBe(true)
  if (kind === 'failure') { expect(deleted(report)).toEqual([]); expect(domain(report).worktrees[0].reason).toBe('git-check-failed') }
  else expect(domain(report).kept).toContainEqual({ name: target, reason: 'not-ignored' })
})
it('checks every ignore-proof batch before deleting any candidate', async () => {
  const path = worktree('many-caches')
  for (let i = 0; i < 257; i++) file(join(path, `pkg-${String(i).padStart(3, '0')}/__pycache__/a.pyc`))
  age(path)
  unignored.add('pkg-256/__pycache__/a.pyc')
  const dry = await prune({ dryRun: true })
  expect(domain(dry).planned).toHaveLength(257)
  expect(domain(dry).kept).toContainEqual({ name: join(path, 'pkg-256/__pycache__'), reason: 'not-ignored' })
  const original = deps.git; let batches = 0
  deps.git = async (...args) => { if (args[0].includes('--others') && ++batches === 2) throw new Error('second batch unavailable'); return original(...args) }
  const report = await prune()
  expect(deleted(report)).toEqual([]); expect(domain(report).worktrees[0].reason).toBe('git-check-failed')
  expect(existsSync(join(path, 'node_modules/lib/a.js'))).toBe(true)
})

// Whole-worktree removal: real linked worktrees with a bare remote, because the
// proof is Git's own status, stash and remote-tracking state.
const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const removal = report => report.domains['worktree-removal']
function pushedWorktree(name = 'pushed', { owner = 'finished', path = join(home, 'atelier-worktrees', name) } = {}) {
  const realRepo = join(home, 'pushed-repo'), remote = join(root, 'remote.git')
  if (!existsSync(realRepo)) {
    execFileSync('git', ['init', '-q', '--bare', remote]); mkdirSync(realRepo); sh(realRepo, 'init', '-q')
    file(join(realRepo, '.gitignore'), 'node_modules\n.env*\nout/\n*.egg-info/\nbin/\nobj/\ndist/\n*.tsbuildinfo\n'); file(join(realRepo, 'src/a.ts'), 'source')
    sh(realRepo, 'add', '.'); sh(realRepo, 'commit', '-qm', 'base'); sh(realRepo, 'remote', 'add', 'origin', remote)
    sh(realRepo, 'push', '-q', 'origin', 'HEAD:main'); sh(realRepo, 'fetch', '-q', 'origin')
  }
  sh(realRepo, 'worktree', 'add', '-q', '-b', name, path, 'origin/main')
  file(join(path, 'node_modules/lib/a.js'))
  owners.repositories = [realRepo]
  if (owner) owners.owned.push({ path, state: owner, finishedAt: NOW - 8 * DAY, taskIds: [name] })
  return { path, realRepo, remote }
}
const idle = (...paths) => { for (const path of paths) age(path, 8 * 24) }
const runReal = (extra = {}, injected = {}) => pruneWorktreeCaches({ data, owners, ...extra }, { ...realDeps(), ...injected })
// The isolation fence admits only reachable local remotes, so an unreachable
// remote is a Git runner whose transfers fail.
const gitRun = (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const unreachable = async (args, cwd) => {
  if (['fetch', 'ls-remote'].includes(args[0])) throw new Error('remote unreachable')
  return gitRun(args, cwd)
}
// Changes the worktree while the run waits on a Git command, then sets the
// mtimes outside the snapshotted src/ to `hours` ago. The idle age (8 days) hides the change from the
// activity walk so only the Git proof can catch it.
const during = (command, nth, change, hours = 0) => fixture => {
  let calls = 0
  return { git: async (args, cwd) => {
    if (args[0] === command && ++calls === nth) { change(fixture); for (const path of [fixture.realRepo, ...readdirSync(fixture.path).filter(name => name !== 'src').map(name => join(fixture.path, name))]) age(path, hours) }
    return gitRun(args, cwd)
  } }
}
const envFile = ({ path }) => file(join(path, '.env.local'), 'SECRET')
const detachedCommit = ({ path }) => { sh(path, 'checkout', '-q', '--detach'); file(join(path, 'b.ts'), 'new'); sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'local') }
const recordFor = (report, path) => domain(report).worktrees.find(entry => entry.path === path)

it.each(markerCases.filter(([name]) => ['ruff ignore', 'src egg-info', 'explicit vite dist', 'tsbuildinfo'].includes(name)))('removes a pushed worktree whose only ignored content is a marker-proven %s', async (_, target, markers, children) => {
  const { path, realRepo } = pushedWorktree()
  for (const [name, contents] of Object.entries(markers)) file(join(path, name), contents)
  sh(path, 'add', '.'); sh(path, 'commit', '--allow-empty', '-qm', 'cache markers'); sh(path, 'push', '-q', 'origin', 'HEAD:topic')
  createMarkerCache(path, target, {}, children)
  if (target === '.ruff_cache' && !children['.gitignore']) file(join(path, target, '.gitignore'), '*\n')
  idle(realRepo, path)
  const dry = await runReal({ dryRun: true })
  expect(removal(dry).planned).toEqual([path])
  expect(removal(await runReal()).deleted).toEqual([expect.objectContaining({ name: path })])
  expect(removal(await runReal()).deleted).toEqual([])
})
it.each([
  ['.ruff_cache', {}, { 'CACHEDIR.TAG': ruffTag, '.gitignore': ruffIgnore }, 'z.bin'],
  ['.ruff_cache', {}, { 'CACHEDIR.TAG': ruffTag, '.gitignore': ruffIgnore }, '.gitignore'],
  ['src/pkg.egg-info', { 'pyproject.toml': '' }, { 'PKG-INFO': 'metadata' }, 'z.bin']
])('recovers interrupted %s deletion at %s with real ignore proof', async (target, markers, children, stop) => {
  const { path, realRepo } = pushedWorktree()
  // A retained environment file selects the per-cache tier; ruff relies only
  // on its own generated .gitignore, including after CACHEDIR.TAG is gone.
  file(join(path, '.env'), 'safe'); createMarkerCache(path, target, markers, children); idle(realRepo, path)
  const first = await runReal({}, { unlink: entry => { if (entry === join(path, target, stop)) throw new Error('interrupted'); unlinkSync(entry) } })
  expect(domain(first).failed).toHaveLength(1)
  if (stop === '.gitignore') expect(existsSync(join(path, target, 'CACHEDIR.TAG'))).toBe(false)
  const second = await runReal()
  expect(deleted(second)).toEqual([join(path, target)])
  expect(deleted(await runReal())).toEqual([]); expect(readFileSync(join(path, '.env'), 'utf8')).toBe('safe')
})
it.each([['finished', 'memory'], [null, 'memory'], [null, 'coordinator-file']])('removes a clean, pushed, idle worktree (owner=%s, source=%s) through git and keeps its branch', async (owner, source) => {
  const { path, realRepo } = pushedWorktree('pushed', { owner }), outside = join(home, 'shared-deps')
  file(join(outside, 'sentinel'), 'safe'); mkdirSync(join(path, 'apps')); symlinkSync(outside, join(path, 'apps/node_modules'))
  idle(realRepo, path)
  const ownersFile = join(root, 'coordinator-owners.json')
  file(ownersFile, JSON.stringify(manifestFromOwners(owners, { home, source: owners.stableCheckout, dataDir: data, generatedAt: NOW })))
  const options = source === 'coordinator-file' ? { owners: undefined, ownersFile } : {}
  const before = snapshot(path), dry = await runReal({ ...options, dryRun: true })
  expect(removal(dry).planned).toEqual([path]); expect(snapshot(path)).toEqual(before)
  const report = await runReal(options)
  expect(removal(report).deleted).toEqual([expect.objectContaining({ name: path, proof: 'remote-verified' })])
  expect(removal(report).deleted[0].bytes).toBeGreaterThan(0); expect(report.freedBytes).toBeGreaterThanOrEqual(removal(report).deleted[0].bytes)
  expect(existsSync(path)).toBe(false); expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('safe')
  expect(sh(realRepo, 'worktree', 'list', '--porcelain')).not.toContain(path)
  expect(sh(realRepo, 'rev-parse', '--verify', 'refs/heads/pushed').trim()).toBe(sh(realRepo, 'rev-parse', 'origin/main').trim())
  const history = JSON.parse(readFileSync(join(data, 'artifact-retention/history.jsonl'), 'utf8').trim())
  expect(history.deleted['worktree-removal']).toEqual([path]); expect(history.deletedCount).toBe(1)
  expect(removal(await runReal(options)).deleted).toEqual([])
})
it.each([
  ['tracked modification', ({ path }) => file(join(path, 'src/a.ts'), 'edited'), 'uncommitted-changes'],
  ['untracked file', ({ path }) => file(join(path, 'notes.md'), 'draft'), 'untracked-files'],
  ['detached unpushed commit', ({ path }) => { sh(path, 'checkout', '-q', '--detach'); file(join(path, 'src/b.ts'), 'new'); sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'local') }, 'unpushed-commits'],
  ['stash entry', ({ path }) => { file(join(path, 'src/a.ts'), 'edited'); sh(path, 'stash', '-q') }, 'stash'],
  ...unprovenBuildCases.filter(([label]) => ['configured root with output flag', 'no emit', 'unknown builder'].includes(label)).map(([label, target, script, config]) => [label, ({ path }) => {
    for (const [name, content] of Object.entries({ 'package.json': packageScript(script), ...config })) file(join(path, name), content)
    sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'build proof'); sh(path, 'push', '-q', 'origin', 'HEAD:topic')
    file(join(path, target, 'main.js'), 'keep unproven content')
  }, 'ignored-content']),
  ['non-cache ignored .env', ({ path }) => file(join(path, '.env.local'), 'SECRET'), 'ignored-content'],
  ['bin without a project file', ({ path }) => file(join(path, 'bin/app.dll')), 'ignored-content'],
  ['assume-unchanged edit', ({ path }) => { sh(path, 'update-index', '--assume-unchanged', 'src/a.ts'); file(join(path, 'src/a.ts'), 'hidden edit') }, 'hidden-index-flags'],
  ['dirty nested repository', ({ path }) => { mkdirSync(join(path, 'node_modules/../vendor/lib'), { recursive: true }); execFileSync('git', ['init', '-q', join(path, 'vendor/lib')]); file(join(path, 'vendor/lib/x'), 'dirty') }, 'nested-repository'],
  ['remote branch deleted after push', ({ path, remote }) => { file(join(path, 'src/b.ts'), 'new'); sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'pushed'); sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/topic'); sh(remote, 'branch', '-D', 'topic') }, 'remote-unverified'],
  ['fetch failure without proof', ({ path }) => { file(join(path, 'src/b.ts'), 'new'); sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'local'); return { git: unreachable } }, 'unpushed-commits'],
  ['active owner', () => { owners.owned[0].state = 'active'; owners.owned[0].finishedAt = null }, 'task-active'],
  ['git lock', ({ path, realRepo }) => sh(realRepo, 'worktree', 'lock', path), 'git-locked'],
  ['detached commit created during fetch', during('fetch', 1, detachedCommit), 'changed-during-check'],
  ['backdated detached commit created during fetch', during('fetch', 1, detachedCommit, 8 * 24), 'unpushed-commits'],
  ['change between the proof and removal', during('status', 2, envFile, 8 * 24), 'changed-during-check'],
  ['ownership expiring during fetch', () => {
    let now = NOW
    return { now: () => now, git: async (args, cwd) => { const result = await gitRun(args, cwd); if (args[0] === 'fetch') now += WORKTREE_CACHES.manifestMaxAgeMs + 1; return result } }
  }, 'owners-stale'],
  ['process starting during fetch', ({ path }) => {
    let fetched = false
    return { git: async (args, cwd) => { if (args[0] === 'fetch') fetched = true; return gitRun(args, cwd) }, scan: async () => ({ commands: [], openPaths: fetched ? [path] : [] }) }
  }, 'in-use']
])('retains a worktree with a %s', async (_, setup, reason) => {
  const fixture = pushedWorktree(), injected = setup(fixture) || {}; idle(fixture.realRepo, fixture.path)
  if (reason === 'recent-activity') age(join(fixture.path, 'src/a.ts'), 100)
  const before = snapshot(join(fixture.path, 'src'))
  const report = await runReal({}, injected)
  expect(removal(report).deleted).toEqual([]); expect(existsSync(join(fixture.path, '.git'))).toBe(true)
  expect(recordFor(report, fixture.path).removal ?? recordFor(report, fixture.path).reason).toBe(reason)
  expect(snapshot(join(fixture.path, 'src'))).toEqual(before)
  const unproven = unprovenBuildCases.find(([label]) => label === _)
  if (unproven) expect(readFileSync(join(fixture.path, unproven[1], 'main.js'), 'utf8')).toBe('keep unproven content')
  if (_ === 'fetch failure without proof') expect(removal(report).fetchErrorsCount).toBe(1)
})
it('removes with existing remote-tracking refs when fetch fails but they contain HEAD', async () => {
  const { path, realRepo } = pushedWorktree(); idle(realRepo, path)
  const report = await runReal({}, { git: unreachable })
  expect(removal(report).deleted).toEqual([expect.objectContaining({ name: path, proof: 'tracking-refs' })]); expect(existsSync(path)).toBe(false)
})
it.each([['main checkout'], ['excluded root']])('never removes a %s', async kind => {
  if (kind === 'excluded root') owners.extraExcludedRoots = [join(home, 'other_workspaces')]
  const { path, realRepo } = pushedWorktree('excluded', { path: kind === 'excluded root' ? join(home, 'other_workspaces/excluded') : undefined })
  if (kind === 'main checkout') owners.owned = [{ path: realRepo, state: 'finished', finishedAt: NOW - 8 * DAY, taskIds: ['main'] }]
  idle(realRepo, path)
  const report = await runReal(), target = kind === 'main checkout' ? realRepo : path
  expect(removal(report).deleted.map(entry => entry.name)).not.toContain(target); expect(recordFor(report, target).reason).toBe('excluded')
  expect(existsSync(join(target, '.git'))).toBe(true)
})

function ownershipDatabase() {
  const database = join(root, 'ownership.sqlite')
  const sql = new DatabaseSync(database)
  sql.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE projects(directory TEXT); CREATE TABLE project_resources(kind TEXT,path TEXT);
    CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,completed_at INTEGER,updated_at INTEGER);
    CREATE TABLE task_stage_records(task_id TEXT,output TEXT); CREATE TABLE task_node_visits(task_id TEXT,status TEXT);`)
  const request = { database, home, source: owners.stableCheckout, excludedRoots: [join(home, 'protected')] }
  const requestFile = join(root, 'request.json')
  file(requestFile, JSON.stringify(request))
  return { sql, request, requestFile }
}
it('keeps every historical owner beyond report limits, including old rows and late active visits, without writing the database', () => {
  const { sql, request } = ownershipDatabase()
  try {
    sql.exec('BEGIN')
    const task = sql.prepare('INSERT INTO tasks VALUES(?,?,?,?)'), output = sql.prepare('INSERT INTO task_stage_records VALUES(?,?)')
    for (let i = 0; i < 12000; i++) {
      task.run(String(i), 'done', 100, 200)
      output.run(String(i), JSON.stringify({ worktreePath: join(home, `w-${i}`), repositoryPath: join(home, 'shared'), detail: 'x'.repeat(4096) }))
    }
    sql.prepare('INSERT INTO task_node_visits VALUES(?,?)').run('11999', 'active')
    sql.exec('COMMIT')
    const before = sql.prepare('PRAGMA data_version').get().data_version
    const manifest = buildWorktreeOwnersManifest(request, data, NOW)
    expect(manifest.owned).toHaveLength(12001)
    expect(manifest.owned.find(row => row.path === join(home, 'shared'))).toMatchObject({ state: 'active', finishedAt: 100 })
    expect(manifest.owned.find(row => row.path === join(home, 'shared')).taskIds).toHaveLength(12000)
    for (const i of [0, 11999]) expect(manifest.owned.find(row => row.path === join(home, `w-${i}`))).toMatchObject({ state: i ? 'active' : 'finished' })
    expect(manifest.extraExcludedRoots).toEqual(request.excludedRoots)
    expect(sql.prepare('PRAGMA data_version').get().data_version).toBe(before)
  } finally { sql.close() }
})
it.each(['invalid JSON', 'missing database', 'missing schema'])('fails closed for %s even with a previous valid manifest, then recovers from fresh committed data', async failure => {
  const path = worktree('owned', { owner: null })
  const { sql, request, requestFile } = ownershipDatabase()
  sql.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run('owner', 'done', NOW - 60 * HOUR, NOW)
  sql.prepare('INSERT INTO task_stage_records VALUES(?,?)').run('owner', JSON.stringify({ worktreePath: path }))
  file(join(data, 'artifact-retention/worktree-owners.json'), JSON.stringify(owners))
  if (failure === 'invalid JSON') sql.prepare('UPDATE task_stage_records SET output=?').run('{invalid')
  else if (failure === 'missing schema') sql.exec('DROP TABLE task_node_visits')
  else file(requestFile, JSON.stringify({ ...request, database: join(root, 'missing.sqlite') }))
  try {
    const failed = await prune({ ownersRequest: requestFile })
    expect(domain(failed).reason).toBe('owners-invalid')
    expect(deleted(failed)).toEqual([])
    expect(existsSync(join(path, 'node_modules'))).toBe(true)
    if (failure === 'missing schema') sql.exec('CREATE TABLE task_node_visits(task_id TEXT,status TEXT)')
    sql.prepare('UPDATE task_stage_records SET output=?').run(JSON.stringify({ worktreePath: path }))
    sql.prepare('INSERT INTO task_node_visits VALUES(?,?)').run('owner', 'active')
    file(requestFile, JSON.stringify(request))
    const recovered = await prune({ ownersRequest: requestFile })
    expect(domain(recovered).worktrees.find(row => row.path === path).reason).toBe('task-active')
    expect(deleted(recovered)).toEqual([])
    expect(existsSync(join(root, 'missing.sqlite'))).toBe(false)
  } finally { sql.close() }
})
it('excludes overlapping cleanup before ownership reads and preserves the running report', async () => {
  const path = fixture()
  let resume
  const pending = prune({}, { scan: () => new Promise(resolve => { resume = () => resolve({ commands: [], openPaths: [] }) }) })
  await vi.waitFor(() => expect(resume).toBeTypeOf('function'))
  const second = await prune({ ownersRequest: join(root, 'not-readable.json') })
  expect(domain(second).reason).toBe('cleanup-busy')
  expect(existsSync(join(data, 'artifact-retention/worktree-caches-latest.json'))).toBe(false)
  expect(existsSync(join(path, 'node_modules'))).toBe(true)
  resume()
  const first = await pending
  expect(deleted(first)).toContain(join(path, 'node_modules'))
  expect(JSON.parse(readFileSync(join(data, 'artifact-retention/worktree-caches-latest.json'), 'utf8')).freedBytes).toBe(first.freedBytes)
})
it('releases the process lock after interruption and uses fresh ownership on restart', async () => {
  const path = worktree('restart', { owner: null })
  const { sql, requestFile } = ownershipDatabase()
  const module = new URL('../bin/worktree-lock.mjs', import.meta.url).href
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { acquireCleanupLock } from ${JSON.stringify(module)}; const release = acquireCleanupLock(process.argv[1]); if (!release) throw new Error('Lock unavailable'); console.log('locked'); setInterval(() => { if (!release) process.exit(1) }, 1000)`, data], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise(resolve => child.once('close', resolve))
  try {
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); child.once('exit', () => reject(new Error('Lock child exited early'))) })
    expect(domain(await prune({ ownersRequest: requestFile })).reason).toBe('cleanup-busy')
    sql.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run('new', 'in_progress', null, NOW)
    sql.prepare('INSERT INTO task_stage_records VALUES(?,?)').run('new', JSON.stringify({ repositoryPath: path }))
    child.kill('SIGKILL'); await closed
    const restarted = await prune({ ownersRequest: requestFile })
    expect(domain(restarted).worktrees.find(row => row.path === path).reason).toBe('task-active')
    expect(existsSync(join(path, 'node_modules'))).toBe(true)
  } finally { child.kill('SIGKILL'); await closed; sql.close() }
})
it('stops deletion if ownership expires during an asynchronous proof', async () => {
  const path = fixture()
  let now = NOW
  const git = async (...args) => {
    const result = await deps.git(...args)
    if (args[0][0] === 'ls-files') now += WORKTREE_CACHES.manifestMaxAgeMs + 1
    return result
  }
  const report = await prune({}, { git, now: () => now })
  expect(domain(report).reason).toBe('owners-stale')
  expect(deleted(report)).toEqual([])
  expect(existsSync(join(path, 'node_modules'))).toBe(true)
})
