// @vitest-environment node
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { chmodSync,copyFileSync,existsSync,lstatSync,lutimesSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,utimesSync,writeFileSync } from 'node:fs'
import fs, { truncateSync } from 'node:fs'
import { dirname,join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerFixtureCommand } from '@atelier-test/isolation-fixtures'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { acquireCleanupLock } from '../bin/worktree-lock.mjs'
import { buildWorktreeOwnersManifest, manifestFromOwners } from '../bin/worktree-owners.mjs'
import childProcess, { execFile, execFileSync, spawn } from 'node:child_process'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { auditCacheActions, classifyWorktree, mypyQuery, CACHE_NAMES,matchCacheEntry,pruneWorktreeCaches,WORKTREE_CACHES } from '../bin/worktree-caches.mjs'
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
  file(join(admin, 'commondir'), '../..\n'); file(join(admin, 'gitdir'), join(path, '.git') + '\n')
  file(join(path, '.git'), `gitdir: ${admin}\n`)
  file(join(path, 'node_modules/lib/a.js'))
  file(join(path, 'src/a.ts')); file(join(path, '.env'), 'SECRET'); file(join(path, 'outputs/evidence.json'))
  registered.push({ path, locked: !!options.locked })
  if (options.owner !== null) owners.owned.push({ path, state: options.owner || 'finished', finishedAt: NOW - 60 * HOUR, taskIds: [name],
    ...(options.owner === 'active' ? { activeTaskIds: [name] } : {}) })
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
  // Whole-checkout retirement, run-window expiry and the daily ledger have
  // their own tests in retire.test.mjs.
  deps = { now: () => NOW, retire: false, ledger: false, runWindowMaxMs: Infinity, statfs: () => ({ bavail: 1024, bsize: 4096 }), scan: vi.fn(async () => ({ commands: [], openPaths: [] })), log: vi.fn(), git: vi.fn(async (args, cwd) => {
    if (args[0] === 'worktree') return `worktree ${repo}\0HEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0detached\0\0` + registered.map(entry => `worktree ${entry.path}\0HEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0detached\0${entry.locked ? 'locked\0' : ''}\0`).join('')
    if (args[0] === 'ls-files') {
      if (!args.includes('--others')) return tracked.join('\0') + '\0'
      const specs = args.slice(args.indexOf('--') + 1).map(spec => spec.slice(':(literal)'.length))
      return [...unignored].filter(name => specs.some(spec => name === spec || name.startsWith(spec + '/'))).map(name => name + '/\0').join('')
    }
    throw new Error('Unexpected fixture git command')
  }) }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function nextInputs(dir) {
  const manifest = { name: 'fixture', version: '1.0.0', scripts: { build: 'if [ "$MODE" = release ]; then export FLAGS="build $FLAGS"; fi; next build' }, dependencies: { next: '15.5.28' } }
  file(join(dir, 'package.json'), JSON.stringify(manifest))
  file(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': manifest, 'node_modules/next': { version: '15.5.28' } }
  }))
}

function compilerFiles(path, name, payload) {
  const target = join(path, '.next/cache/webpack', name)
  for (const [fileName, bytes] of Object.entries(webpackFixtureFiles(payload))) file(join(target, fileName), bytes)
  return target
}

function mergedTree(name = 'example', hours = 13, compilers = ['client-production'], realRepo = join(home, 'storefront'), format = 'sha1') {
  const remote = join(root, 'storefront.git'), path = join(home, 'storefront', '.worktrees', name)
  if (!existsSync(realRepo)) {
    mkdirSync(realRepo, { recursive: true })
    sh(realRepo, 'init', '-q', '-b', 'main', '--object-format=' + format)
    sh(realRepo, 'init', '-q', '--bare', '-b', 'main', '--object-format=' + format, remote)
    sh(realRepo, 'remote', 'add', 'origin', remote)
    file(join(realRepo, '.gitignore'), '.worktrees/\n.next/\nnode_modules/\n.hooks/\n')
    nextInputs(realRepo)
    file(join(realRepo, 'src/page.js'), 'export default 1\n')
    sh(realRepo, 'add', '.')
    sh(realRepo, 'commit', '-qm', 'Storefront')
    sh(realRepo, 'push', '-q', 'origin', 'main')
    owners.repositories = [realRepo]
    owners.generatedAt = NOW - 1
  }
  sh(realRepo, 'worktree', 'add', '-qb', name, path, 'origin/main')
  const targets = compilers.map(compiler => compilerFiles(path, compiler))
  const owner = { path, state: 'finished', finishedAt: NOW - hours * HOUR, taskIds: [name] }
  owners.owned.push(owner)
  idle(path, adminOf(path))
  return { realRepo, remote, path, targets, owner }
}

it('previews and removes just the three merged production builds beside a protected install', async () => {
  const { path, targets, remote, realRepo } = mergedTree('release', 13, ['client-production', 'server-production', 'edge-server-production'])
  // An older HEAD contained by a non-main live default is sufficient.
  sh(realRepo, 'commit', '--allow-empty', '-qm', 'Next release')
  sh(realRepo, 'push', '-q', 'origin', 'HEAD:stable')
  sh(remote, 'symbolic-ref', 'HEAD', 'refs/heads/stable')
  const key = join(path, 'node_modules/tool/key.pem'), other = compilerFiles(path, 'client-development')
  file(key, 'keep')
  file(join(path, '.next/server/pages.js'), 'output')
  idle(path)
  const before = snapshot(path)
  const dry = await pressureRun(true)
  expect(domain(dry).planned.sort()).toEqual([...targets].sort())
  expect(domain(dry).pressure).toMatchObject({ considered: 4, planned: 3, deleted: 0 })
  expect(snapshot(path)).toEqual(before)
  for (const name of ['worktree-caches-latest.json', 'history.jsonl', 'worktree-caches-last-run.json'])
    expect(existsSync(join(data, 'artifact-retention', name))).toBe(false)
  const report = await pressureRun()
  expect(deleted(report)).toEqual([...targets].sort())
  expect(domain(report).pressure).toMatchObject({ planned: 3, deleted: 3, allocatedBytes: report.freedBytes })
  expect(removal(report).merged.cacheReasons).toEqual({ deleted: 3, 'protected-content': 1 })
  expect(targets.some(existsSync)).toBe(false)
  expect(readFileSync(key, 'utf8')).toBe('keep')
  expect(existsSync(join(other, 'index.pack'))).toBe(true)
  expect(readFileSync(join(path, '.next/server/pages.js'), 'utf8')).toBe('output')
  expect((await pressureRun()).freedBytes).toBe(0)
}, 30000)

it('rebuilds the day-old checkout from the saved branch and lock without pruning unrelated registrations', async () => {
  const { path, realRepo } = mergedTree('retained', 24, [])
  const { rebuild, status } = localFixture(path, 'node_modules', false, 'orchard')
  sh(path, 'push', '-q', 'origin', 'HEAD:main')
  const sha = sh(path, 'rev-parse', 'HEAD'), stale = join(home, 'obsolete')
  sh(realRepo, 'worktree', 'add', '-qb', 'obsolete', stale)
  const registration = join(adminOf(stale), 'gitdir')
  renameSync(stale, stale + '-parked')
  file(join(stale, 'source.txt'), 'keep')
  idle(path, adminOf(path))
  const preview = await pressureRun(true)
  expect(domain(preview).planned).toEqual([])
  expect(removal(preview).planned).toEqual([])
  const partial = await pressureRun()
  expect(deleted(partial)).toEqual([])
  expect(partial.incomplete).toBe(true)
  expect(partial.freedBytes).toBe(0)
  expect(existsSync(join(path, 'node_modules'))).toBe(true)
  expect(removal(partial).deleted).toEqual([])
  expect(readFileSync(registration, 'utf8').trim()).toBe(join(stale, '.git'))
  expect(readFileSync(join(stale, 'source.txt'), 'utf8')).toBe('keep')
  renameSync(stale, stale + '-saved')
  const cacheOnly = await pressureRun()
  expect(deleted(cacheOnly)).toEqual([join(path, 'node_modules')])
  expect(removal(cacheOnly).deleted).toEqual([])
  expect(cacheOnly.freedBytes).toBe(domain(cacheOnly).deleted[0].bytes)
  const report = await pressureRun()
  expect(report.scan.exclusions['stale-registration']).toBe(1)
  expect(removal(report).deleted.map(row => row.name)).toEqual([path])
  expect(removal(report).merged).toMatchObject({ considered: 1, planned: 1, deleted: 1, failed: 0, deferred: 0 })
  expect(report.freedBytes).toBe(removal(report).deleted[0].bytes)
  expect(domain(report).pressure).toMatchObject({ considered: 0, deleted: 0, allocatedBytes: 0 })
  expect(report.scan.queued).toBe(0)
  expect(existsSync(path)).toBe(false)
  expect(sh(realRepo, 'worktree', 'list', '--porcelain')).not.toContain(path)
  expect(readFileSync(registration, 'utf8').trim()).toBe(join(stale, '.git'))
  expect(sh(realRepo, 'rev-parse', 'refs/heads/retained')).toBe(sha)
  expect((await pressureRun()).freedBytes).toBe(0)
  sh(realRepo, 'worktree', 'add', '-q', path, 'retained')
  expect(sh(path, 'rev-parse', 'HEAD')).toBe(sha)
  rebuild()
  expect(status()).toBe('')
}, 60000)

it.each([12 * HOUR - 1, 12 * HOUR, DAY - 1, DAY])('applies the correct build cache rule after %i ms', async elapsed => {
  const { path, targets, owner } = mergedTree()
  owner.finishedAt = NOW - elapsed
  const report = await pressureRun()
  expect(deleted(report)).toEqual(elapsed < 12 * HOUR ? [] : elapsed < DAY ? targets : [join(path, '.next')])
  expect(domain(report).pressure.deleted).toBe(elapsed >= 12 * HOUR && elapsed < DAY ? 1 : 0)
  expect(existsSync(targets[0])).toBe(elapsed < 12 * HOUR)
})

function pushToolInputs(path) {
  sh(path, 'add', '.')
  sh(path, 'commit', '-qm', 'Track tool configuration')
  sh(path, 'push', '-q', 'origin', 'HEAD:main')
}

function generatedDeclaration(path, locked = true) {
  nextInputs(path)
  const lock = join(path, 'package-lock.json')
  const value = JSON.parse(readFileSync(lock, 'utf8'))
  if (locked) Object.assign(value.packages['node_modules/next'], {
    resolved: 'https://registry.npmjs.org/next/-/next-15.5.28.tgz',
    integrity: 'sha512-JjhLBBY1PNnuwPtcZ7t8yxVeJVYvD2Jyp633J+gRCNbzSt7N0E+xqCf6uQiff3+3qmUkwcF/ksfSsK1xsZ76Tw=='
  })
  file(lock, JSON.stringify(value))
  file(join(path, 'tsconfig.json'), JSON.stringify({ include: ['next-env.d.ts', '**/*.ts'] }))
  const ignore = join(path, '.gitignore')
  file(ignore, readFileSync(ignore, 'utf8') + 'next-env.d.ts\n/public/vendor/pdfjs/\n')
  pushToolInputs(path)
  file(join(path, 'next-env.d.ts'), [
    '/// <reference types="next" />', '/// <reference types="next/image-types/global" />',
    '/// <reference path="./.next/types/routes.d.ts" />', '', '// NOTE: This file should not be edited',
    '// see https://nextjs.org/docs/app/api-reference/config/typescript for more information.', ''
  ].join('\n'))
}

function generatedHooks(path, declared = true) {
  file(join(path, 'package.json'), JSON.stringify(declared ? { scripts: { prepare: 'husky' } } : {}))
  file(join(path, '.husky/pre-commit'), 'npm test\n')
  pushToolInputs(path)
  file(join(path, '.husky/_/.gitignore'), '*')
  file(join(path, '.husky/_/pre-commit'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"')
}

const providerFile = 'infra/.terraform/providers/registry.terraform.io/example/cloud/1.0.0/darwin_arm64/terraform-provider-cloud_v1.0.0'
const moduleManifest = 'infra/.terraform/modules/modules.json'
function generatedTerraform(path, { lockOnly = false, ignored = lockOnly ? '.terraform.lock.hcl' : '' } = {}) {
  file(join(path, 'infra/.gitignore'), '.terraform/\n' + (ignored ? ignored + '\n' : ''))
  file(join(path, 'infra/main.tf'), 'module "network" {\n  source = "example/network/cloud"\n  version = "1.0.0"\n}\n')
  file(join(path, 'infra/.terraform.lock.hcl'), [
    '# This file is maintained automatically by "terraform init".',
    '# Manual edits may be lost in future updates.', '',
    'provider "registry.terraform.io/example/cloud" {', '  version = "1.0.0"',
    '  hashes = [', '    "h1:3Fdn8bXuCMVjCxfaSInb2+2GmiXRc3Ny+EYeI6aKqx8=",', '    "zh:' + 'a'.repeat(64) + '",', '  ]', '}', ''
  ].join('\n'))
  if (!lockOnly) {
    file(join(path, providerFile), 'fixture provider')
    file(join(path, 'infra/.terraform/modules/network/main.tf'), 'terraform {}\n')
    file(join(path, moduleManifest), JSON.stringify({
      Modules: [{ Key: '', Source: '', Dir: '.' }, { Key: 'network', Source: 'registry.terraform.io/example/network/cloud', Version: '1.0.0', Dir: '.terraform/modules/network' }]
    }))
    file(join(path, 'infra/SHA256SUMS'), ['modules.json', 'network/main.tf'].map(name => {
      const rel = '.terraform/modules/' + name
      return createHash('sha256').update(readFileSync(join(path, 'infra', rel))).digest('hex') + '  ' + rel + '\n'
    }).join(''))
  }
  pushToolInputs(path)
}

const terraformEdits = {
  'Terraform provider draft': join(dirname(providerFile), 'terraform-provider-draft.tf'),
  'Terraform module draft before manifest rewrite': 'infra/.terraform/modules/network/draft.tf',
  'Terraform replaced provider': providerFile,
  'Terraform edited module': 'infra/.terraform/modules/network/main.tf'
}
function editTerraform(path, kind) {
  generatedTerraform(path)
  file(join(path, terraformEdits[kind]), 'locals { draft = true }')
  const manifest = join(path, moduleManifest)
  file(manifest, readFileSync(manifest))
}

it.each([
  [DAY - 1, 'none'], [DAY, 'none'], [7 * DAY - 1, 'none'], [7 * DAY, 'none'], [DAY, 'Husky'], [DAY, 'Terraform'], [DAY, 'Next'],
  [2 * DAY, 'detached'], [7 * DAY, 'detached'], [DAY, 'tracked cache']
])('uses the merged checkout rule from one day until day seven (%i ms, generated %s)', async (elapsed, tool) => {
  const { path, owner } = mergedTree('limit', 24, [])
  if (tool === 'detached') {
    sh(path, 'checkout', '-q', '--detach')
    sh(path, 'commit', '--allow-empty', '-qm', 'merged')
    sh(path, 'push', '-q', 'origin', 'HEAD:main')
    sh(path, 'checkout', '-q', '--detach', 'HEAD^')
  }
  const head = sh(path, 'rev-parse', 'HEAD').trim()
  if (tool === 'tracked cache') {
    file(join(path, 'tools/__pycache__/sample.pyc'))
    sh(path, 'add', '-f', 'tools/__pycache__/sample.pyc')
    pushToolInputs(path)
  }
  if (tool === 'Husky') generatedHooks(path)
  if (tool === 'Next') generatedDeclaration(path)
  if (tool === 'Terraform') generatedTerraform(path)
  if (tool !== 'none') idle(path, adminOf(path))
  owner.finishedAt = NOW - elapsed
  const dry = await pressureRun(true)
  expect(removal(dry).planned).toEqual(elapsed >= DAY ? [path] : [])
  expect(existsSync(path)).toBe(true)
  const report = await pressureRun()
  expect(removal(report).merged.deleted).toBe(elapsed >= DAY && elapsed < 7 * DAY ? 1 : 0)
  expect(existsSync(path)).toBe(elapsed < DAY)
  if (tool === 'detached') expect(removal(report).deleted).toEqual([
    expect.objectContaining({ name: path, proof: 'remote-default', branch: null, head })
  ])
  expect(domain(report).pressure.deleted).toBe(0)
}, 15000)

function commitLinks(path, directory = false) {
  if (directory) {
    file(join(path, 'skills/a.md'))
    mkdirSync(join(path, '.tools'))
    symlinkSync('../skills', join(path, '.tools/skills'))
    const shared = join(home, 'shared-notes')
    file(join(shared, 'memo'), 'outside')
    symlinkSync(shared, join(path, 'external'))
  } else {
    file(join(path, 'README.md'))
    symlinkSync('README.md', join(path, 'guide.md'))
  }
  sh(path, 'add', '.')
  sh(path, 'commit', '-qm', 'Track links')
  sh(path, 'push', '-q', 'origin', 'HEAD:main')
  age(path, 25); age(adminOf(path), 25)
}

it.each([['file link', 'sha1'], ['directory link', 'sha1'], ['file link', 'sha256']])('removes a merged checkout with a verified %s (%s)', async (kind, format) => {
  const { path } = mergedTree('guides', 25, [], undefined, format)
  commitLinks(path, kind === 'directory link')
  expect(removal(await pressureRun(true)).planned).toEqual([path])
  const report = await pressureRun()
  expect(removal(report).deleted.map(row => row.name)).toEqual([path])
  expect(removal(report).merged.considered).toBe(1)
  expect(report.freedBytes).toBeGreaterThan(0)
  expect(existsSync(path)).toBe(false)
  if (kind === 'directory link') expect(readFileSync(join(home, 'shared-notes/memo'), 'utf8')).toBe('outside')
}, 30000)

it('rejects a different link blob even when Git reports a clean checkout', async () => {
  const { path } = mergedTree('link-proof', 25, [])
  commitLinks(path)
  const report = await pressureRun(false, { git(args, cwd) {
    const output = gitRun(args, cwd)
    if (cwd === path && args.includes('--stage')) return output.replace(/120000 [a-f0-9]+ /, '120000 ' + '0'.repeat(40) + ' ')
    return output
  } })
  expect(removal(report).merged.reasons).toEqual({ 'protected-content': 1 })
  expect(fs.readlinkSync(join(path, 'guide.md'))).toBe('README.md')
}, 15000)

it.each(['secret across chunks', 'hard link', 'fifo', 'extra directory', 'nested Git', 'tracked pack', 'negated ignore',
  'untracked lock', 'different lock', 'no Next build', 'dirty inputs', 'replaced ancestor', 'replaced pack', 'recent pack'])(
  'keeps the build when the proof encounters %s', async kind => {
    const { path, targets: [target], realRepo } = mergedTree()
    const pack = join(target, '0.pack'), index = join(target, 'index.pack'), lock = join(path, 'package-lock.json')
    if (kind === 'secret across chunks') {
      const payload = Buffer.concat([Buffer.alloc(1024 * 1024 - 16), Buffer.from(':_auth' + 'Token=fixture')])
      compilerFiles(path, 'client-production', payload)
    }
    if (kind === 'hard link') createGuardLink(pack, join(home, 'duplicate'))
    if (kind === 'fifo') offlineTool('mkfifo', [join(target, 'pipe')])
    if (kind === 'extra directory') mkdirSync(join(target, 'empty'))
    if (kind === 'nested Git') file(join(dirname(target), '.git/HEAD'), 'contents')
    if (kind === 'tracked pack') sh(path, 'add', '-f', pack)
    if (kind === 'negated ignore') file(join(path, '.gitignore'), '*.pack\n!0.pack\n')
    if (kind === 'untracked lock') {
      unlinkSync(lock)
      file(join(path, '.gitignore'), '.next/\npackage-lock.json\n')
    }
    if (kind === 'different lock') {
      const value = JSON.parse(readFileSync(lock, 'utf8'))
      value.packages[''].dependencies.next = '14.0.0'
      file(lock, JSON.stringify(value))
    }
    if (kind === 'no Next build') {
      const manifest = join(path, 'package.json')
      file(manifest, readFileSync(manifest, 'utf8').replace('next build', 'echo next build'))
    }
    if (['tracked pack', 'negated ignore', 'untracked lock', 'different lock', 'no Next build'].includes(kind)) {
      sh(path, 'commit', '-qam', 'Alternate build')
      sh(path, 'push', '-q', 'origin', 'HEAD:main')
    }
    if (kind === 'untracked lock') copyFileSync(join(realRepo, 'package-lock.json'), lock)
    if (kind === 'dirty inputs') file(lock, readFileSync(lock, 'utf8') + '\n')
    idle(path, adminOf(path))
    if (kind === 'recent pack') age(pack, 1)
    const bytes = readFileSync(pack), descriptor = readFileSync(index)
    let swapped = false
    const report = await pressureRun(false, {
      refreshOwners: async () => {
        if (kind.startsWith('replaced ')) {
          const original = kind === 'replaced ancestor' ? dirname(target) : pack
          const saved = join(home, 'preserve')
          renameSync(original, saved)
          symlinkSync(saved, original)
          swapped = true
        }
        return { ...structuredClone(owners), generatedAt: NOW }
      }
    })
    expect(swapped).toBe(kind.startsWith('replaced '))
    expect(deleted(report)).toEqual([])
    expect(readFileSync(index)).toEqual(descriptor)
    expect(readFileSync(pack).equals(bytes)).toBe(true)
  }, 15000)

it.each(['active', 'active co-owner', 'unowned', 'descendant', 'excluded', 'excluded child', 'empty directory', 'ignored hook',
  'stash', 'per-worktree ref', 'detached', 'detached unpushed', 'detached previous local',
  'assume-unchanged', 'skip-worktree', 'hardlinked source', 'dirty', 'untracked',
  'retargeted link', 'link replaced by file', 'file replaced by link', 'untracked link', 'gitlink',
  ...[...Object.keys(terraformEdits), 'untracked', 'dirty', 'unpushed', 'stash', '.env.local', 'runs/result', 'outputs/report', 'nested', 'recent',
    'busy', 'direct active', 'direct on refresh', 'skip-worktree', 'per-worktree ref', 'late disable'].map(name => 'released ' + name)])(
  'keeps the linked checkout and Git state with %s', async kind => {
    const { realRepo, path, owner } = mergedTree('protected', 25, [])
    const source = join(path, 'src/page.js')
    const inferred = kind.startsWith('released '), injected = {}
    if (inferred) {
      kind = kind.slice('released '.length)
      runWindows(path, realRepo)
      if (kind === 'direct active') Object.assign(owners.runs.tasks.first, { state: 'active', finishedAt: null })
      if (kind === 'direct active') Object.assign(owner, { state: 'active', finishedAt: null, activeTaskIds: owner.taskIds })
      else owners.owned = []
      if (kind === 'direct on refresh') injected.refreshOwners = async () => ({
        ...structuredClone(owners), generatedAt: NOW, owned: [{ ...owner, state: 'active', finishedAt: null, activeTaskIds: owner.taskIds }]
      })
      if (kind === 'late disable') injected.scan = async () => {
        file(join(data, 'artifact-retention/worktree-pressure.disabled'))
        return { commands: [], openPaths: [] }
      }
      if (kind === 'busy') injected.scan = async () => ({ commands: [], openPaths: [path] })
      if (terraformEdits[kind]) editTerraform(path, kind)
      if (kind === 'unpushed') sh(path, 'commit', '--allow-empty', '-qm', 'local')
      if (kind === 'nested') sh(path, 'init', '-q', 'nested')
      if (['.env.local', 'runs/result', 'outputs/report'].includes(kind)) {
        file(join(path, '.gitignore'), '.env*\nruns/\noutputs/\n')
        pushToolInputs(path)
        file(join(path, kind), 'keep')
      }
    }
    if (kind === 'active') Object.assign(owner, { state: 'active', activeTaskIds: owner.taskIds })
    if (kind === 'active co-owner') owners.owned.push({ ...owner, state: 'active', taskIds: ['busy'], activeTaskIds: ['busy'] })
    if (kind === 'unowned') owners.owned = []
    if (kind === 'descendant') owner.path = join(path, 'src')
    if (kind === 'excluded') owners.extraExcludedRoots = [path]
    if (kind === 'excluded child') owners.extraExcludedRoots = [join(path, 'src')]
    if (kind === 'empty directory') mkdirSync(join(path, 'empty'))
    if (kind === 'ignored hook') file(join(path, '.hooks/check'))
    if (kind === 'stash') { file(source, 'private edit'); sh(path, 'stash', 'push', '-q') }
    if (kind === 'per-worktree ref') sh(path, 'update-ref', 'refs/worktree/saved', 'HEAD')
    if (kind.startsWith('detached')) sh(path, 'checkout', '-q', '--detach')
    if (kind.startsWith('detached ')) {
      sh(path, 'commit', '--allow-empty', '-qm', 'private')
      if (kind === 'detached previous local') sh(path, 'checkout', '-q', '--detach', 'HEAD^')
      owner.finishedAt = NOW - 50 * HOUR
    }
    if (kind === 'assume-unchanged' || kind === 'skip-worktree') sh(path, 'update-index', '--' + kind, 'src/page.js')
    if (['dirty', 'assume-unchanged', 'skip-worktree'].includes(kind)) file(source, 'private edit')
    if (kind === 'untracked') file(join(path, 'notes.txt'))
    if (kind === 'retargeted link' || kind === 'link replaced by file') {
      commitLinks(path)
      const guide = join(path, 'guide.md')
      unlinkSync(guide)
      if (kind === 'retargeted link') symlinkSync('src/page.js', guide)
      else file(guide, 'README.md')
    }
    if (kind === 'file replaced by link') { unlinkSync(source); symlinkSync('../package.json', source) }
    if (kind === 'untracked link') symlinkSync('src/page.js', join(path, 'guide.md'))
    if (kind === 'gitlink') {
      mkdirSync(join(path, 'vendor/mod'), { recursive: true })
      sh(path, 'update-index', '--add', '--cacheinfo', '160000,' + sh(path, 'rev-parse', 'HEAD').trim() + ',vendor/mod')
      sh(path, 'commit', '-qm', 'Track module')
      sh(path, 'push', '-q', 'origin', 'HEAD:main')
    }
    if (kind === 'hardlinked source') createGuardLink(source, join(root, 'source'))
    const hours = kind.startsWith('detached ') ? 50 : 25
    age(path, hours); age(adminOf(path), hours)
    const localRefs = () => sh(path, 'show-ref').split('\n').filter(line => !line.includes(' refs/remotes/'))
    if (kind === 'recent') age(source, 12)
    const before = snapshot(path), refs = localRefs()
    const report = await pressureRun(false, injected)
    if (inferred) {
      const record = recordFor(report, path)
      if (kind === 'direct active') {
        expect(record.reason).toBe('task-active')
        expect(record.release).toBeUndefined()
      } else expect(record).toMatchObject({ owner: 'finished', ownerSource: 'run-window', release: 'pressure' })
      if (kind === 'busy') expect(record.reason).toBe('in-use')
      if (kind === 'recent') expect(record.reason).toBe('recent-activity')
      if (kind === 'direct on refresh') expect(removal(report).merged.reasons).toEqual({ 'ownership-changed': 1 })
      if (kind === 'late disable') expect(report.incomplete).toBe(true)
    }
    expect(removal(report).deleted).toEqual([])
    expect(sh(realRepo, 'worktree', 'list', '--porcelain')).toContain('worktree ' + path + '\n')
    expect(localRefs()).toEqual(refs)
    expect(snapshot(path)).toEqual(before)
  }, 15000)

it('keeps legacy database calls ordinary and accepts a canceled task in a refreshed coordinator snapshot', async () => {
  const { path, realRepo } = mergedTree('canceled', 25, [])
  const { request, requestFile, sql } = ownershipDatabase()
  mkdirSync(request.source)
  try {
    sql.prepare('INSERT INTO projects VALUES(?)').run(realRepo)
    sql.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run('retired', 'canceled', NOW - 25 * HOUR, NOW - 25 * HOUR)
    sql.prepare('INSERT INTO task_stage_records VALUES(?,?)').run('retired', JSON.stringify({ worktreePath: path }))
    const { owned } = buildWorktreeOwnersManifest(request, data, NOW - 1)
    owners.owned = owned
  } finally { sql.close() }
  const legacy = await runReal({ ownersRequest: requestFile }, { statfs: () => volume(), refreshOwners: async () => owners })
  expect(domain(legacy).pressure.mode).toBe('off')
  expect(existsSync(path)).toBe(true)
  expect(removal(await pressureRun()).deleted.map(row => row.name)).toEqual([path])
}, 15000)

it.each(['local only', 'feature only', 'squash', 'moved default', 'no origin', 'two remotes', 'shallow', 'ambiguous default',
  'mismatched tip', 'tracking drift', 'fetch timeout', '429', 'process during fetch', 'new HEAD', 'hook added between proofs', 'late ignored file', 'late empty directory', 'late retargeted link',
  'late branch', 'late webpack branch', 'late worktree ref', 'late tracking ref', 'crossed seven days'])(
  'requires current remote ancestry and stable local evidence for %s', async kind => {
    const { realRepo, path, remote, owner } = kind === 'late webpack branch' ? mergedTree('reviewed') : mergedTree('reviewed', 25, [])
    if (kind === 'late retargeted link') commitLinks(path)
    if (kind === 'hook added between proofs') generatedHooks(path)
    const lateRef = {
      'late branch': 'refs/heads/reviewed',
      'late webpack branch': 'refs/heads/reviewed',
      'late tracking ref': 'refs/remotes/origin/main',
      'late worktree ref': 'refs/worktree/saved'
    }[kind]
    let unsent, before
    if (lateRef) {
      // Same tree, different commit. Neither the checkout nor its HEAD file changes.
      sh(realRepo, 'commit', '--allow-empty', '-qm', 'Unsent')
      unsent = sh(realRepo, 'rev-parse', 'HEAD').trim()
      mkdirSync(join(adminOf(path), 'refs/worktree'), { recursive: true })
    }
    const change = (dir, message) => { file(join(dir, 'src/page.js'), 'export default 200\n'); sh(dir, 'commit', '-qam', message) }
    if (['local only', 'feature only', 'squash', 'moved default'].includes(kind)) {
      change(path, 'Feature')
      if (kind !== 'local only') sh(path, 'push', '-q', 'origin', 'HEAD:topic')
      if (kind === 'squash') {
        change(realRepo, 'Squashed feature')
        sh(realRepo, 'push', '-q', 'origin', 'main')
        expect(sh(path, 'rev-parse', 'HEAD^{tree}')).toBe(sh(realRepo, 'rev-parse', 'HEAD^{tree}'))
      }
      if (kind === 'moved default') {
        sh(path, 'push', '-q', 'origin', 'origin/main:refs/heads/stable')
        sh(path, 'push', '-q', 'origin', 'HEAD:main')
        sh(remote, 'symbolic-ref', 'HEAD', 'refs/heads/stable')
      }
    }
    if (kind === 'no origin') sh(path, 'remote', 'rename', 'origin', 'elsewhere')
    if (kind === 'two remotes') sh(path, 'remote', 'add', 'also', remote)
    if (kind === 'crossed seven days') owner.finishedAt = NOW - 7 * DAY + 1
    idle(path, adminOf(path))
    let now = NOW, fetches = 0, advertisements = 0, proofs = 0, changed = false
    const original = sh(path, 'rev-parse', 'HEAD')
    const report = await pressureRun(false, {
      now: () => now,
      statfs: () => {
        if (proofs === 2 && !changed && kind.startsWith('late ')) {
          if (lateRef) {
            before = snapshot(path)
            sh(kind === 'late worktree ref' ? path : realRepo, 'update-ref', lateRef, unsent)
          } else if (kind === 'late ignored file') file(join(path, '.hooks/check'), 'save')
          else if (kind === 'late retargeted link') {
            unlinkSync(join(path, 'guide.md'))
            symlinkSync('src/page.js', join(path, 'guide.md'))
          }
          else mkdirSync(join(path, 'empty'))
          changed = true
        }
        return volume(10)
      },
      refreshOwners: async () => ({ ...structuredClone(owners), generatedAt: now }),
      scan: async () => {
        if (kind === 'hook added between proofs' && proofs === 1 && !changed) {
          file(join(path, '.husky/_/custom'), 'save')
          idle(join(path, '.husky/_/custom'))
          changed = true
        }
        return { commands: [], openPaths: kind === 'process during fetch' && fetches ? [join(path, 'src/page.js')] : [] }
      },
      git: async (args, cwd) => {
        if (args[0] === 'fetch') {
          fetches++
          if (kind === 'fetch timeout') throw new Error('timed out')
          if (kind === 'crossed seven days') now++
        }
        if (args[0] === 'ls-remote') {
          advertisements++
          if (kind === '429') throw new Error('429 private-server-details')
        }
        const output = gitRun(args, cwd)
        if (args[0] === 'ls-remote') {
          if (kind === 'ambiguous default') return output + 'ref: refs/heads/main\tHEAD\n'
          if (kind === 'mismatched tip') return output.replace(/^[0-9a-f]+\tHEAD$/m, 'a'.repeat(40) + '\tHEAD')
          if (kind === 'tracking drift') sh(path, 'update-ref', '-d', 'refs/remotes/origin/main')
        }
        if (kind === 'shallow' && args.includes('--is-shallow-repository')) return 'true\n'
        if (args[0] === 'merge-base') proofs++
        if (kind === 'new HEAD' && args[0] === 'merge-base' && !changed) {
          change(path, 'New unsent work')
          changed = true
          idle(path, adminOf(path))
        }
        return output
      }
    })
    expect(fetches).toBe(['no origin', 'two remotes'].includes(kind) ? 0 : 1)
    expect(advertisements).toBeLessThanOrEqual(1)
    if (kind === '429') {
      expect(advertisements).toBe(1)
      expect(JSON.stringify(report)).not.toContain('private-server-details')
    }
    expect(changed).toBe(kind === 'new HEAD' || kind === 'hook added between proofs' || kind.startsWith('late '))
    if (kind === 'hook added between proofs') {
      expect(removal(report).merged.reasons).toEqual({ 'changed-during-check': 1 })
      expect(readFileSync(join(path, '.husky/_/custom'), 'utf8')).toBe('save')
    }
    if (kind === '429' || kind === 'fetch timeout') expect(report.incomplete).toBe(true)
    expect(removal(report).deleted).toEqual([])
    expect(existsSync(join(path, '.git'))).toBe(true)
    expect(sh(realRepo, 'worktree', 'list', '--porcelain')).toContain('worktree ' + path + '\n')
    if (kind === 'late ignored file') expect(readFileSync(join(path, '.hooks/check'), 'utf8')).toBe('save')
    if (kind === 'late retargeted link') {
      expect(removal(report).merged.reasons).toEqual({ 'changed-during-check': 1 })
      expect(fs.readlinkSync(join(path, 'guide.md'))).toBe('src/page.js')
    }
    if (kind === 'late empty directory') expect(readdirSync(join(path, 'empty'))).toEqual([])
    if (lateRef) {
      expect(snapshot(path)).toEqual(before)
      expect(sh(path, 'rev-parse', '--verify', lateRef).trim()).toBe(unsent)
      expect(sh(path, 'symbolic-ref', 'HEAD').trim()).toBe('refs/heads/reviewed')
      expect(sh(path, 'rev-parse', 'HEAD').trim()).toBe(lateRef === 'refs/heads/reviewed' ? unsent : original.trim())
      expect(domain(report).pressure).toMatchObject({ planned: 0, deleted: 0, allocatedBytes: 0 })
      const { merged } = removal(report)
      expect(merged).toMatchObject({ planned: 0, deleted: 0 })
      expect(kind === 'late webpack branch' ? merged.cacheReasons : merged.reasons).toEqual({ 'changed-during-check': 1 })
      expect(report.freedBytes).toBe(0)
    } else if (kind === 'new HEAD') expect(sh(path, 'rev-parse', 'HEAD')).not.toBe(original)
    else expect(sh(path, 'rev-parse', 'HEAD')).toBe(original)
  }, 15000)

it.each(['verified', 'missing', 'co-owned', 'dirty', 'locked', 'reopened', 'changed task', 'unmerged', 'new target', 'late peer ref', 'checkout'])(
  'rechecks every submodule before processing a group with a %s third peer', async kind => {
    const checkout = kind === 'checkout'
    const { modules, trees, caches, sentinel } = supplyGroup(checkout ? 25 : 13, false, true)
    for (const cache of caches) rmSync(cache, { recursive: true })
    rmSync(join(trees[0], '.next'), { recursive: true })
    nextInputs(trees[0])
    sh(trees[0], 'add', '.')
    sh(trees[0], 'commit', '-qm', 'Frontend build')
    for (const [i, dir] of modules.entries()) {
      const remote = join(root, 'module-' + i + '.git')
      sh(dir, 'init', '-q', '--bare', '-b', 'main', remote)
      sh(dir, 'remote', 'add', 'origin', remote)
      sh(trees[i], 'push', '-q', 'origin', 'HEAD:main')
    }
    const target = checkout ? trees[0] : compilerFiles(trees[0], 'server-production')
    if (!checkout) file(sentinel, 'other output')
    const last = trees[2]
    if (kind === 'missing') owners.owned.pop()
    if (kind === 'co-owned') owners.owned.push({ path: last, state: 'active', finishedAt: null, taskIds: ['busy'], activeTaskIds: ['busy'] })
    if (kind === 'dirty') file(join(last, 'src/a.py'), 'changed')
    if (kind === 'locked') sh(modules[2], 'worktree', 'lock', last)
    if (kind === 'unmerged') sh(last, 'commit', '--allow-empty', '-qm', 'Unsent')
    for (const path of trees) idle(path, adminOf(path))
    // Exercise the early veto without qualifying the unowned checkout for ordinary removal.
    if (kind === 'missing') { age(last, 48); age(adminOf(last), 48) }
    let refreshes = 0, proofs = 0, saved
    if (kind === 'late peer ref') mkdirSync(join(adminOf(last), 'refs/worktree'), { recursive: true })
    const latePeer = {
      git: async (args, cwd) => {
        const output = gitRun(args, cwd)
        if (args[0] === 'merge-base' && cwd === last) proofs++
        return output
      },
      statfs: () => {
        if (proofs === 2 && !saved) {
          saved = sh(last, 'rev-parse', 'HEAD').trim()
          sh(last, 'update-ref', 'refs/worktree/saved', saved)
        }
        return volume()
      }
    }
    const report = await pressureRun(false, {
      ...(kind === 'late peer ref' ? latePeer : {}),
      refreshOwners: async () => {
        refreshes++
        const next = { ...structuredClone(owners), generatedAt: NOW }
        if (kind === 'reopened') next.owned[3].state = 'active'
        if (kind === 'changed task') next.owned[3].taskIds = ['replacement']
        if (kind === 'new target') compilerFiles(last, 'client-production')
        return next
      }
    })
    if (kind === 'late peer ref') {
      expect(saved).toBeTruthy()
      expect(sh(last, 'rev-parse', '--verify', 'refs/worktree/saved').trim()).toBe(saved)
      expect(removal(report).merged.cacheReasons).toEqual({ 'changed-during-check': 1 })
    }
    if (['verified', 'reopened', 'changed task', 'new target'].includes(kind)) expect(refreshes).toBe(1)
    expect(existsSync(target)).toBe(kind !== 'verified')
    expect(domain(report).pressure.deleted).toBe(kind === 'verified' ? 1 : 0)
    expect(trees.every(path => existsSync(join(path, '.git')))).toBe(true)
    if (!checkout) expect(readFileSync(sentinel, 'utf8')).toBe('other output')
  }, 30000)

it('retains an otherwise valid sparse pack beyond the compiler proof budget', async () => {
  const { targets: [target] } = mergedTree()
  const pack = join(target, '0.pack'), size = 4096 * 1024 ** 2 + 20
  const header = Buffer.alloc(20)
  ;[0x01637077, 3, 0x7fffffff, 0x7fffffff, 2].forEach((n, i) => header.writeUInt32LE(n, i * 4))
  file(pack, header)
  truncateSync(pack, size)
  file(join(target, 'index.pack'), webpackFixturePack(webpackFixtureMarker, { stem: '0', size }))
  idle(target)
  expect(deleted(await pressureRun())).toEqual([])
  expect(lstatSync(pack).size).toBe(size)
}, 15000)

it.each([
  { path: 'relative' }, { path: '/bad\0path' }, { state: 'unknown' }, { taskIds: [] }, { taskIds: ['live', ' '] },
  { taskIds: undefined }, { finishedAt: NaN }, { finishedAt: -1 }, { finishedAt: NOW + 1 }, { state: 'finished' },
  { activeTaskIds: ['other'] }, { inUseTaskIds: [] }, { unclearTaskIds: 'live' }
])('refuses malformed ownership before folding %j', invalid => {
  const rows = [
    { path: repo, state: 'finished', finishedAt: 200, taskIds: ['done'] },
    { path: '~/project', state: 'active', finishedAt: null, taskIds: ['live'], ...invalid }
  ]
  expect(() => manifestFromOwners({ ...owners, owned: rows }, { home, source: owners.stableCheckout,
    dataDir: data, generatedAt: NOW })).toThrow()
})
it.each([{ version: 2 }, { generatedAt: -1 }, { repositories: ['relative'] }, { repositories: null }, { owned: null }])(
  'refuses invalid coordinator envelopes %j', changes => {
    const refs = { ...owners, ...changes }
    expect(() => manifestFromOwners(refs, { home, source: owners.stableCheckout, dataDir: data, generatedAt: refs.generatedAt })).toThrow()
  })
it.each(['coordinator', 'legacy'])('folds %s ownership after expanding this worker home and preserves all co-owners', source => {
  const coordinator = manifestFromOwners({ version: 1, generatedAt: NOW, repositories: ['~/project', repo], owned: [
    { path: '~/atelier-worktrees/task', state: 'finished', finishedAt: 300, taskIds: ['done'] },
    { path: join(home, 'atelier-worktrees/task'), state: 'active', finishedAt: null, taskIds: ['live'], activeTaskIds: ['live'] },
    { path: '~/atelier-worktrees/task', state: 'finished', finishedAt: 200, taskIds: ['older'] }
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
    owned: [{ path: join(home, 'atelier-worktrees/task'), state: 'active', finishedAt: 300, taskIds: ['done', 'live', 'older'], activeTaskIds: ['live'] }] })
})
it.each([
  ['names its open subset', { activeTaskIds: ['live'] }, { activeTaskIds: ['live'] }],
  ['is the core\'s merged row without per-task state', {}, { unclearTaskIds: ['live', 'done'] }],
  ['keeps a closed task only for a leftover run record', { inUseTaskIds: ['done'] }, { inUseTaskIds: ['done'] }]
])('folds an open row that %s without counting its other tasks as open', (_, evidence, expected) => {
  const grouped = manifestFromOwners({ version: 1, generatedAt: NOW, repositories: [repo], owned: [
    { path: '~/atelier-worktrees/task', state: 'active', finishedAt: 300, taskIds: ['live', 'done'], ...evidence }
  ] }, { home, source: owners.stableCheckout, dataDir: data, generatedAt: NOW })
  expect(grouped.owned).toEqual([{ path: join(home, 'atelier-worktrees/task'), state: 'active', finishedAt: 300, taskIds: ['live', 'done'], ...expected }])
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
  if (state === 'co-owned') owners.owned.push({ path: join(path, 'src'), state: 'active', finishedAt: null, taskIds: ['second'], activeTaskIds: ['second'] })
  const ownersFile = join(root, 'coordinator-owners.json')
  file(ownersFile, JSON.stringify(manifestFromOwners(owners, { home, source: owners.stableCheckout, dataDir: data, generatedAt: NOW })))
  const report = await prune(state === 'coordinator-file' ? { owners: undefined, ownersFile } : {})
  expect(deleted(report)).toEqual([]); expect(domain(report).worktrees[0].reason).toBe('task-active')
})
it.each([
  ['the core\'s merged row naming a closed and an open task', { taskIds: ['done', 'live'] },
    { owner: 'unattributed', reason: 'unattributed', candidateTaskIds: ['done', 'live'] }],
  // The core marks a closed task with a leftover run record open, so a lone task is no evidence either.
  ['the core\'s single-task row for a done task with a leftover run record', { taskIds: ['done'] },
    { owner: 'unattributed', reason: 'unattributed', candidateTaskIds: ['done'] }],
  ['the core\'s single-task row for a canceled task with a leftover run record', { taskIds: ['dropped'] },
    { owner: 'unattributed', reason: 'unattributed', candidateTaskIds: ['dropped'] }],
  ['the core\'s single-task row with explicit in-progress evidence', { taskIds: ['live'], activeTaskIds: ['live'] },
    { owner: 'active', reason: 'task-active', activeTaskIds: ['live'] }],
  ['a closed task kept only by a leftover run record', [['done', 'done']], { owner: 'finished', reason: 'task-in-use', inUseTaskIds: ['done'] }],
  ['a canceled task kept only by a leftover run record', [['dropped', 'canceled']],
    { owner: 'finished', reason: 'task-in-use', inUseTaskIds: ['dropped'] }],
  ['an open task beside a closed one with a leftover run record', [['done', 'done'], ['live', 'in_progress']],
    { owner: 'active', reason: 'task-active', activeTaskIds: ['live'], inUseTaskIds: ['done'] }]
])('keeps the checkout and reports only evidenced open tasks for %s', async (_, source, expected) => {
  const path = worktree('shared', { owner: null })
  let options
  if (!Array.isArray(source)) {
    // The core sends one row per path: open if any bound task is open or has a live run, every task merged.
    const refs = { version: 1, generatedAt: NOW, repositories: [repo], owned: [{ path, state: 'active', finishedAt: null, ...source }] }
    options = { owners: manifestFromOwners(refs, { home, source: owners.stableCheckout, dataDir: data, generatedAt: NOW }) }
  } else {
    const { sql, requestFile } = ownershipDatabase()
    try {
      for (const [id, status] of source) {
        sql.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run(id, status, NOW - 60 * HOUR, NOW - 60 * HOUR)
        sql.prepare('INSERT INTO task_stage_records VALUES(?,?)').run(id, JSON.stringify({ worktreePath: path }))
        if (status !== 'in_progress') sql.prepare('INSERT INTO task_node_visits VALUES(?,?)').run(id, 'active')
      }
    } finally { sql.close() }
    options = { ownersRequest: requestFile }
  }
  for (const dryRun of [true, false]) {
    const report = await prune({ ...options, dryRun })
    const record = domain(report).worktrees.find(row => row.path === path)
    expect(record).toMatchObject({ decision: 'kept', ...expected })
    for (const key of ['activeTaskIds', 'candidateTaskIds', 'inUseTaskIds']) if (!(key in expected)) expect(record[key]).toBeUndefined()
    expect(deleted(report)).toEqual([]); expect(domain(report).planned).toEqual([])
  }
  expect(existsSync(join(path, 'node_modules/lib/a.js'))).toBe(true)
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
  [null, 48 - 1 / HOUR, false],
  [null, 48, true],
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
  const report = await prune({}, { removeEntry: target => { if (target === join(path, 'node_modules')) throw Object.assign(new Error('private filesystem detail'), { code: 'EACCES' }); return removeEntry(target) } })
  expect(domain(report).failed).toContainEqual({ name: join(path, 'node_modules'), error: 'Permission denied' })
  expect(JSON.stringify(report)).not.toContain('private filesystem detail')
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
  deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockRejectedValue(new Error('lsof disappeared'))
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
it.each(['symlink', 'directory', 'directory at unlink'])('keeps a tsbuildinfo replaced by a %s', async kind => {
  const path = worktree('race-file'), target = join(path, 'tsconfig.tsbuildinfo'), outside = join(home, 'outside-cache')
  file(outside, 'safe'); file(join(path, 'tsconfig.json'), '{}'); file(target); age(path)
  const original = deps.git
  deps.git = async (...args) => {
    const answer = await original(...args)
    if (args[0].includes('--others') && kind !== 'directory at unlink') { unlinkSync(target); if (kind === 'symlink') symlinkSync(outside, target); else mkdirSync(target) }
    return answer
  }
  const report = await prune({}, { removeEntry(path, unlink, guard) {
    if (path === target && kind === 'directory at unlink') {
      unlinkSync(path)
      file(join(path, 'draft'), 'uncommitted')
    }
    return removeInspected(path, unlink, guard)
  } })
  if (kind === 'directory at unlink') {
    expect(readFileSync(join(target, 'draft'), 'utf8')).toBe('uncommitted')
    expect(domain(report).failed).toContainEqual(expect.objectContaining({ name: target }))
  } else expect(domain(report).kept).toContainEqual({ name: target, reason: 'path-changed' })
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
  expect(deleted(report)).toEqual([join(healthy, 'node_modules')]); expect(domain(report).discoveryErrors.map(row => row.name)).toContain(broken)
  expect(report.scan.blockers.discovery).toBeGreaterThan(0)
  expect(domain(report).pressure).toMatchObject({ mode: 'off', reason: 'caller-excluded', considered: 0 })
  expect(report.incomplete).toBe(true)
  expect(existsSync(join(broken, '.worktrees/child/node_modules/a'))).toBe(true)
})
it.each([
  ['--dry-run'],
  ['--unknown'],
  ['--pressure-check', '--owners-file', 'x'],
  ['--pressure-check', '--json', '--owners-request', 'x'],
  ['--owners-file', 'x', '--parent-pid', '0'],
  ['--owners-file', 'x', '--deadline', '1.5'],
  ['--owners-file', 'x', '--deadline', '9007199254740992'],
  ['--completion-refresh-v2', '--owners-file', 'x', '--json', '--pressure-check', '--source', 'daily'],
  ['--completion-refresh-v2', '--owners-file', 'x', '--json', '--source', 'completed'],
  ['--completion-refresh-v2', '--owners-file', 'x', '--pressure-check', '--source', 'completed'],
  ['--completion-refresh-v2', '--owners-request', 'x', '--json', '--pressure-check', '--source', 'completed'],
  ['--owners-file', 'x', '--source', 'unknown'],
  ['--owners-file', 'x', '--target-free-bytes', '0'],
  ['--owners-file', 'x', '--target-free-bytes', '1.5'],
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
it.each(['not a git pointer', '', '\n'])('preserves source and registration for a malformed .git file containing %j while reclaiming a peer cache', async pointer => {
  const path = worktree('corrupt'), admin = join(repo, '.git/worktrees/corrupt')
  file(join(path, '.git'), pointer); age(path)
  const before = snapshot(path), registration = snapshot(admin), peer = worktree('independent')
  const report = await prune()
  expect(report.incomplete).toBe(false)
  expect(report.scan.exclusions['unreadable-worktree']).toBe(1)
  expect(deleted(report)).toEqual([join(peer, 'node_modules')])
  expect(snapshot(path)).toEqual(before)
  expect(snapshot(admin)).toEqual(registration)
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
  owners.owned = [{ path: join(alias, 'src/missing'), state: 'active', finishedAt: null, taskIds: ['active-alias'], activeTaskIds: ['active-alias'] }, { path: alias, state: 'finished', finishedAt: NOW - 60 * HOUR, taskIds: ['finished-alias'] }]
  const report = await prune({ dryRun: true })
  expect(domain(report).worktrees.filter(row => row.reason !== 'excluded')).toHaveLength(1)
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
  owners.owned = [{ path: join(alias, 'missing/child'), state: 'active', finishedAt: null, taskIds: ['aliased-owner'], activeTaskIds: ['aliased-owner'] }]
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
const realDeps = () => ({ now: () => NOW, retire: false, ledger: false, runWindowMaxMs: Infinity, statfs: deps.statfs, scan: deps.scan, log: deps.log })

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
    console.log(JSON.stringify(await pruneWorktreeCaches(options, { now: () => ${NOW}, retire: false, ledger: false, runWindowMaxMs: Infinity, scan: async () => ({ commands: [], openPaths: [] }), log: () => {} })));
  `)
  const driver = `
    import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
    Date.now = () => ${NOW};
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
  const run = mode => {
    const args = ['--input-type=module', '--eval', driver, mode]
    const revoke = registerFixtureCommand(electron, args)
    try {
      return JSON.parse(execFileSync(electron, args, { encoding: 'utf8', env, timeout: 30_000 }).trim().split('\n').at(-1))
    } finally { revoke() }
  }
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
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]); mkdirSync(realRepo); sh(realRepo, 'init', '-q')
    file(join(realRepo, '.gitignore'), 'node_modules\n.env*\nout/\n*.egg-info/\nbin/\nobj/\ndist/\n*.tsbuildinfo\n'); file(join(realRepo, 'src/a.ts'), 'source')
    sh(realRepo, 'add', '.'); sh(realRepo, 'commit', '-qm', 'base'); sh(realRepo, 'remote', 'add', 'origin', remote)
    sh(realRepo, 'push', '-q', 'origin', 'HEAD:main'); sh(realRepo, 'fetch', '-q', 'origin')
  }
  sh(realRepo, 'worktree', 'add', '-q', '-b', name, path, 'origin/main')
  file(join(path, 'node_modules/lib/a.js'))
  owners.repositories = [realRepo]
  if (owner) owners.owned.push({ path, state: owner, finishedAt: NOW - 8 * DAY, taskIds: [name], ...(owner === 'active' ? { activeTaskIds: [name] } : {}) })
  return { path, realRepo, remote }
}
const idle = (...paths) => { for (const path of paths) age(path, 8 * 24) }
const runReal = (extra = {}, injected = {}) => pruneWorktreeCaches({ data, owners, ...extra }, { ...realDeps(), ...injected })
// The isolation fence admits only reachable local remotes, so an unreachable
// remote is a Git runner whose transfers fail.
const gitRun = (args, cwd) => execFileSync('git', ['-C', cwd, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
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
    if (args[0] === command && ++calls === nth) {
      change(fixture)
      for (const name of ['HEAD', 'index', 'logs/HEAD']) age(join(adminOf(fixture.path), name), hours)
      for (const name of readdirSync(fixture.path)) if (!['src', '.git'].includes(name)) age(join(fixture.path, name), hours)
    }
    return gitRun(args, cwd)
  } }
}
const envFile = ({ path }) => file(join(path, '.env.local'), 'SECRET')
const detachedCommit = ({ path }) => { sh(path, 'checkout', '-q', '--detach'); file(join(path, 'b.ts'), 'new'); sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'local') }
const recordFor = (report, path) => domain(report).worktrees.find(entry => entry.path === path)

it.each([
  ...markerCases.filter(([name]) => ['ruff ignore', 'src egg-info', 'explicit vite dist', 'tsbuildinfo'].includes(name))
    .map(([name, target, markers, children]) => [name, path => {
      for (const [name, contents] of Object.entries(markers)) file(join(path, name), contents)
      sh(path, 'add', '.'); sh(path, 'commit', '--allow-empty', '-qm', 'cache markers'); sh(path, 'push', '-q', 'origin', 'HEAD:topic')
      createMarkerCache(path, target, {}, children)
      if (target === '.ruff_cache' && !children['.gitignore']) file(join(path, target, '.gitignore'), '*\n')
    }]),
  ['Husky hook set', generatedHooks],
  ['Next declaration', generatedDeclaration],
  ['Terraform provider and module set', generatedTerraform],
  ['Terraform lock', path => generatedTerraform(path, { lockOnly: true })]
])('removes a pushed worktree whose only ignored content is a marker-proven %s', async (_, setup) => {
  const { path, realRepo } = pushedWorktree()
  setup(path)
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
  const stale = join(home, 'offline')
  sh(realRepo, 'worktree', 'add', '-qb', 'offline', stale)
  const registration = join(adminOf(stale), 'gitdir')
  renameSync(stale, stale + '-parked')
  sh(realRepo, 'config', 'gc.worktreePruneExpire', 'now')
  file(join(outside, 'sentinel'), 'safe'); mkdirSync(join(path, 'apps')); symlinkSync(outside, join(path, 'apps/node_modules'))
  idle(realRepo, path)
  mkdirSync(owners.stableCheckout)
  const ownersFile = join(root, 'coordinator-owners.json')
  file(ownersFile, JSON.stringify(manifestFromOwners(owners, { home, source: owners.stableCheckout, dataDir: data, generatedAt: NOW })))
  const options = source === 'coordinator-file' ? { owners: undefined, ownersFile } : {}
  if (!owner) {
    file(join(stale, 'source.txt'), 'keep')
    const partial = await runReal({ ...options, dryRun: true })
    expect(partial.incomplete).toBe(true)
    expect(removal(partial).planned).toEqual([])
    expect(removal(await runReal({ ...options, data: join(root, 'partial-data') })).deleted).toEqual([])
    expect(existsSync(join(path, '.git'))).toBe(true)
    expect(readFileSync(registration, 'utf8').trim()).toBe(join(stale, '.git'))
    expect(readFileSync(join(stale, 'source.txt'), 'utf8')).toBe('keep')
    renameSync(stale, stale + '-saved')
  }
  const before = snapshot(path), dry = await runReal({ ...options, dryRun: true })
  expect(dry.scan.exclusions['stale-registration']).toBe(1)
  expect(removal(dry).planned).toEqual([path]); expect(snapshot(path)).toEqual(before)
  const report = await runReal(options)
  expect(removal(report).deleted).toEqual([expect.objectContaining({ name: path, proof: owner ? 'remote-verified' : 'remote-default' })])
  expect(removal(report).deleted[0].bytes).toBeGreaterThan(0); expect(report.freedBytes).toBeGreaterThanOrEqual(removal(report).deleted[0].bytes)
  expect(existsSync(path)).toBe(false); expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('safe')
  expect(sh(realRepo, 'worktree', 'list', '--porcelain')).not.toContain(path)
  expect(sh(realRepo, 'rev-parse', '--verify', 'refs/heads/pushed').trim()).toBe(sh(realRepo, 'rev-parse', 'origin/main').trim())
  const history = JSON.parse(readFileSync(join(data, 'artifact-retention/history.jsonl'), 'utf8').trim())
  expect(history.deleted['worktree-removal']).toEqual([path]); expect(history.deletedCount).toBe(1)
  expect(readFileSync(registration, 'utf8').trim()).toBe(join(stale, '.git'))
  expect(removal(await runReal(options)).deleted).toEqual([])
})
it.each([
  ['tracked modification', ({ path }) => file(join(path, 'src/a.ts'), 'edited'), 'uncommitted-changes'],
  ['untracked file', ({ path }) => file(join(path, 'notes.md'), 'draft'), 'untracked-files'],
  ['detached unpushed commit', detachedCommit, 'not-merged'],
  ['detached previous local commit', fixture => {
    detachedCommit(fixture)
    sh(fixture.path, 'checkout', '-q', '--detach', 'HEAD^')
  }, 'not-merged'],
  ['detached offline with cached main', ({ path }) => {
    sh(path, 'checkout', '-q', '--detach')
    return { git: unreachable }
  }, 'remote-unverified'],
  ['detached pushed only to topic', fixture => {
    detachedCommit(fixture)
    sh(fixture.path, 'push', '-q', 'origin', 'HEAD:refs/heads/topic')
  }, 'not-merged'],
  ['stash entry', ({ path }) => { file(join(path, 'src/a.ts'), 'edited'); sh(path, 'stash', '-q') }, 'stash'],
  ...unprovenBuildCases.filter(([label]) => ['configured root with output flag', 'no emit', 'unknown builder'].includes(label)).map(([label, target, script, config]) => [label, ({ path }) => {
    for (const [name, content] of Object.entries({ 'package.json': packageScript(script), ...config })) file(join(path, name), content)
    sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'build proof'); sh(path, 'push', '-q', 'origin', 'HEAD:topic')
    file(join(path, target, 'main.js'), 'keep unproven content')
  }, 'ignored-content']),
  ['non-cache ignored .env', ({ path }) => file(join(path, '.env.local'), 'SECRET'), 'ignored-content'],
  ['modified Next declaration', ({ path }) => {
    generatedDeclaration(path)
    const name = join(path, 'next-env.d.ts')
    file(name, readFileSync(name, 'utf8') + 'declare const local: string\n')
  }, 'ignored-content'],
  ['Next declaration without a verified lock', ({ path }) => generatedDeclaration(path, false), 'ignored-content'],
  ['unproven PDF preview assets', ({ path }) => {
    generatedDeclaration(path)
    file(join(path, 'public/vendor/pdfjs/5.5.207/pdf.worker.min.mjs'), 'local draft')
  }, 'ignored-content'],
  ['modified Husky hook', ({ path }) => { generatedHooks(path); file(join(path, '.husky/_/pre-commit'), 'npm test') }, 'ignored-content'],
  ['modified Husky helper', ({ path }) => { generatedHooks(path); file(join(path, '.husky/_/h'), 'npm test') }, 'ignored-content'],
  ['linked Husky hook', ({ path }) => { generatedHooks(path); symlinkSync('../pre-commit', join(path, '.husky/_/pre-push')) }, 'ignored-content'],
  ['custom Husky file', ({ path }) => { generatedHooks(path); file(join(path, '.husky/_/notes')) }, 'ignored-content'],
  ['Husky hook without a declared tool', ({ path }) => generatedHooks(path, false), 'ignored-content'],
  ...[
    'terraform.tfstate', 'environment', 'modules/network/terraform.tfstate', 'modules/network/.env.local',
    'modules/network/credentials.json', 'providers/draft.tf'
  ].map(name => ['Terraform cache containing ' + name, ({ path }) => {
    generatedTerraform(path)
    file(join(path, 'infra/.terraform', name))
  }, 'ignored-content']),
  ...Object.keys(terraformEdits).map(kind => [kind, ({ path }) => editTerraform(path, kind), 'ignored-content',
    ({ path }) => age(join(path, moduleManifest), 7 * 24 + 1)]),
  ...['SHA256SUMS', '.terraform.lock.hcl'].map(ignored => ['missing committed proof for ' + ignored + ' in Terraform',
    ({ path }) => generatedTerraform(path, { ignored }), 'ignored-content']),
  ['symlinked provider', ({ path }) => {
    generatedTerraform(path)
    unlinkSync(join(path, providerFile))
    symlinkSync(join(path, 'src/a.ts'), join(path, providerFile))
  }, 'ignored-content'],
  ['custom Terraform lock', ({ path }) => {
    generatedTerraform(path, { lockOnly: true })
    file(join(path, 'infra/.terraform.lock.hcl'), '# manually edited')
  }, 'ignored-content'],
  ['bin without a project file', ({ path }) => file(join(path, 'bin/app.dll')), 'ignored-content'],
  ['assume-unchanged edit', ({ path }) => { sh(path, 'update-index', '--assume-unchanged', 'src/a.ts'); file(join(path, 'src/a.ts'), 'hidden edit') }, 'hidden-index-flags'],
  ['dirty nested repository', ({ path }) => { mkdirSync(join(path, 'node_modules/../vendor/lib'), { recursive: true }); execFileSync('git', ['init', '-q', join(path, 'vendor/lib')]); file(join(path, 'vendor/lib/x'), 'dirty') }, 'nested-repository'],
  ['remote branch deleted after push', ({ path, remote }) => { file(join(path, 'src/b.ts'), 'new'); sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'pushed'); sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/topic'); sh(remote, 'branch', '-D', 'topic') }, 'remote-unverified'],
  ['fetch failure without proof', ({ path }) => { file(join(path, 'src/b.ts'), 'new'); sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'local'); return { git: unreachable } }, 'unpushed-commits'],
  ['active owner', () => { Object.assign(owners.owned[0], { state: 'active', finishedAt: null, activeTaskIds: owners.owned[0].taskIds }) }, 'task-active'],
  ['git lock', ({ path, realRepo }) => sh(realRepo, 'worktree', 'lock', path), 'git-locked'],
  ['detached commit created during fetch', during('fetch', 1, detachedCommit), 'changed-during-check'],
  ['backdated detached commit created during fetch', during('fetch', 1, detachedCommit, 8 * 24), 'not-merged'],
  ['change between the proof and removal', during('status', 2, envFile, 8 * 24), 'changed-during-check'],
  ['ownership expiring during fetch', () => {
    let now = NOW
    return { now: () => now, git: async (args, cwd) => { const result = await gitRun(args, cwd); if (args[0] === 'fetch') now += WORKTREE_CACHES.manifestMaxAgeMs + 1; return result } }
  }, 'owners-stale'],
  ['process starting during fetch', ({ path }) => {
    let fetched = false
    return { git: async (args, cwd) => { if (args[0] === 'fetch') fetched = true; return gitRun(args, cwd) }, scan: async () => ({ commands: [], openPaths: fetched ? [path] : [] }) }
  }, 'in-use']
])('retains a worktree with a %s', async (_, setup, reason, afterIdle) => {
  const fixture = pushedWorktree(), injected = setup(fixture) || {}; idle(fixture.realRepo, fixture.path)
  afterIdle?.(fixture)
  if (reason === 'recent-activity') age(join(fixture.path, 'src/a.ts'), 100)
  const before = snapshot(join(fixture.path, 'src'))
  const history = sh(fixture.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim() === 'HEAD' &&
    readFileSync(join(adminOf(fixture.path), 'logs/HEAD'))
  if (history) expect(removal(await runReal({ dryRun: true }, injected)).planned).toEqual([])
  const report = await runReal({}, injected)
  if (history) expect(readFileSync(join(adminOf(fixture.path), 'logs/HEAD'))).toEqual(history)
  expect(removal(report).deleted).toEqual([]); expect(existsSync(join(fixture.path, '.git'))).toBe(true)
  expect(recordFor(report, fixture.path).removal ?? recordFor(report, fixture.path).reason).toBe(reason)
  expect(snapshot(join(fixture.path, 'src'))).toEqual(before)
  if (terraformEdits[_]) expect(readFileSync(join(fixture.path, terraformEdits[_]), 'utf8')).toBe('locals { draft = true }')
  const unproven = unprovenBuildCases.find(([label]) => label === _)
  if (unproven) expect(readFileSync(join(fixture.path, unproven[1], 'main.js'), 'utf8')).toBe('keep unproven content')
  if (_ === 'fetch failure without proof') expect(removal(report).fetchErrorsCount).toBe(1)
})
it.each(['ordinary', 'whole tree', 'cache fallback', 'target inspection'])('honors a new Git lock during %s', async phase => {
  const { path, realRepo } = pushedWorktree()
  const sentinel = join(path, 'node_modules/lib/a.js')
  const original = readFileSync(sentinel)
  if (phase === 'ordinary' || phase === 'target inspection') owners.owned[0].finishedAt = NOW - 72 * HOUR
  if (phase === 'cache fallback') file(join(path, 'src/a.ts'), 'local edits')
  idle(path, realRepo)
  for (const dryRun of [true, false]) {
    let locked = false, proofs = 0, removals = 0
    const lock = () => {
      sh(realRepo, 'worktree', 'lock', path)
      locked = true
    }
    const report = await runReal({ dryRun }, {
      git: async (args, cwd) => {
        if (args[0] === 'worktree' && args[1] === 'remove') removals++
        const result = gitRun(args, cwd)
        if (phase === 'ordinary' && args.includes('--others') ||
            phase === 'whole tree' && args.includes('--contains') && ++proofs === (dryRun ? 1 : 2) ||
            phase === 'cache fallback' && args[0] === 'status') lock()
        return result
      },
      ...(phase === 'target inspection' ? { inspectTarget() { lock(); return null } } : {})
    })
    expect(locked).toBe(true)
    expect(removals).toBe(0)
    expect(recordFor(report, path).reason).toBe('git-locked')
    for (const result of [domain(report), removal(report)]) {
      expect(result.planned).toEqual([])
      expect(result.deleted).toEqual([])
    }
    expect(readFileSync(sentinel)).toEqual(original)
    sh(realRepo, 'worktree', 'unlock', path)
  }
}, 30000)

it('keeps worktrees with stale remote-tracking refs when fetch fails even if they contain HEAD', async () => {
  const { path, realRepo } = pushedWorktree(); idle(realRepo, path)
  const report = await runReal({}, { git: unreachable })
  expect(removal(report).deleted).toEqual([])
  expect(recordFor(report, path).removal).toBe('remote-unverified')
  expect(existsSync(path)).toBe(true)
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
    // Closed status wins: the leftover run record protects without making the task open.
    expect(manifest.owned.find(row => row.path === join(home, 'shared'))).toMatchObject({ state: 'active', finishedAt: 100, inUseTaskIds: ['11999'] })
    expect(manifest.owned.find(row => row.path === join(home, 'shared')).activeTaskIds).toBeUndefined()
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
    expect(domain(recovered).worktrees.find(row => row.path === path)).toMatchObject({ owner: 'finished', reason: 'task-in-use', inUseTaskIds: ['owner'] })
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
it.each(['signal', 'orphaned', 'deadline'])('stops between items and records the partial run on %s', async reason => {
  const { path, realRepo } = realWorktree('interrupted', 'node_modules/\n')
  const targets = ['one', 'two'].map(name => join(path, name, 'node_modules'))
  for (const target of targets) file(join(target, 'index.js'), 'cache'.repeat(4096))
  age(realRepo); age(path)
  const script = join(root, 'run.mjs')
  // Run the production watcher and deletion loop in their own process.
  // Make the stop deterministic at the first successful deletion.
  file(script, `
    import { watchCleanup, pruneWorktreeCaches } from ${JSON.stringify(new URL('../bin/worktree-caches.mjs', import.meta.url).href)}
    import { removeEntry as remove } from ${JSON.stringify(new URL('../bin/retention-primitives.mjs', import.meta.url).href)}
    const reason = process.argv[2], parent = process.ppid
    const watch = watchCleanup(parent, Date.now() + 60000)
    try {
      await pruneWorktreeCaches({ data: ${JSON.stringify(data)}, owners: ${JSON.stringify(owners)}, source: 'disk-check' }, {
        now: () => ${NOW}, retire: false, ledger: false, runWindowMaxMs: Infinity, scan: async () => ({ commands: [], openPaths: [] }),
        stopReason: watch.stopReason,
        removeEntry(...args) {
          const result = remove(...args)
          if (reason === 'signal') process.emit('SIGTERM')
          if (reason === 'deadline') Date.now = () => Number.MAX_SAFE_INTEGER
          if (reason === 'orphaned') {
            process.send('ready')
            const limit = Date.now() + 3000
            while (process.ppid === parent && Date.now() < limit)
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
          }
          return result
        }
      })
    } finally { watch.close() }
  `)
  const launch = reason === 'orphaned' ? ['--input-type=module', '-e', `
    import { fork } from 'node:child_process'
    const child = fork(process.argv[1], ['orphaned'], { execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    child.once('message', () => process.kill(process.pid, 'SIGKILL'))
  `, script] : [script, reason]
  const child = spawn(process.execPath, launch, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  let errors = ''
  child.stderr.on('data', line => { errors += line })
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve(signal ?? code))
  })
  expect(status, errors).toBe(reason === 'orphaned' ? 'SIGKILL' : 0)
  const dir = join(data, 'artifact-retention')
  const history = JSON.parse(readFileSync(join(dir, 'history.jsonl'), 'utf8').trim())
  expect(history).toMatchObject({ stopped: reason, source: 'disk-check', incomplete: true, deletedCount: 1 })
  expect(history.freedBytes).toBeGreaterThan(0)
  const latest = JSON.parse(readFileSync(join(dir, 'worktree-caches-latest.json'), 'utf8'))
  expect(latest).toMatchObject({ stopped: reason, incomplete: true, freedBytes: history.freedBytes })
  expect(deleted(latest)).toEqual(targets.filter(path => !existsSync(path)))
  expect(targets.filter(existsSync)).toHaveLength(1)
  expect(readFileSync(join(path, 'src/a.py'), 'utf8')).toBe('uncommitted source')
  expect(existsSync(join(dir, 'worktree-caches-last-run.json'))).toBe(false)
  const release = acquireCleanupLock(data)
  expect(release).toBeTypeOf('function')
  release()
}, 15000)

it('records an already expired CLI deadline without starting deletion', () => {
  const path = fixture(), manifest = join(root, 'owners.json')
  file(manifest, JSON.stringify(owners))
  const report = JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, '../bin/worktree-caches.mjs'),
    '--data', data, '--json', '--owners-file', manifest, '--deadline', '1', '--parent-pid', String(process.pid)]))
  expect(report).toMatchObject({ stopped: 'deadline', incomplete: true, freedBytes: 0 })
  expect(existsSync(join(path, 'node_modules'))).toBe(true)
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

function pressureTree(name = 'candidate', ignore = '') {
  const tree = realWorktree(name, ignore)
  const { path } = tree
  unlinkSync(join(path, '.env'))
  rmSync(join(path, 'outputs'), { recursive: true })
  file(join(path, 'src/a.py'), 'answer: int = 42\n')
  sh(path, 'add', '.')
  sh(path, 'commit', '-qm', 'Type-checkable source')
  owners.generatedAt = NOW - 1
  owners.owned[0].finishedAt = NOW - 13 * HOUR
  return tree
}

const GiB = 1024 ** 3, percentBytes = 4 * GiB
const volume = (percent = 10) => ({ bsize: 4096, blocks: 100 * percentBytes / 4096, bavail: percent * percentBytes / 4096 })
const pressureRun = (dryRun = false, injected = {}) => runReal({ dryRun }, {
  statfs: () => volume(), refreshOwners: async () => ({ ...structuredClone(owners), generatedAt: NOW }), ...injected
})

import { linkSync as createGuardLink } from 'node:fs'
import { inspectGuard, sameGuard, removeEntry as removeInspected } from '../bin/retention-primitives.mjs'

const { registerCommand } = createRequire(import.meta.url)(join(process.env.ATELIER_CORE_ROOT, 'scripts/test-isolation-preload.cjs'))
function offlineTool(tool, args, options) {
  const release = registerCommand(tool, args)
  try { return execFileSync(tool, args, options) } finally { release() }
}

const guardDevice = () => lstatSync(data, { bigint: true }).dev
it.each(['external link', 'wrong device', 'linked root', 'fifo', 'depth', 'negative time'])('refuses an unsafe pressure unit with %s', kind => {
  const target = join(home, 'cache'), child = join(target, 'file')
  file(child)
  let device = guardDevice(), path = target
  if (kind === 'external link') createGuardLink(child, join(home, 'outside'))
  if (kind === 'wrong device') device++
  if (kind === 'linked root') { path = join(home, 'link'); symlinkSync(target, path) }
  if (kind === 'fifo') offlineTool('mkfifo', [join(target, 'pipe')])
  if (kind === 'depth') file(join(target, ...Array(101).fill('d'), 'data'))
  if (kind === 'negative time') utimesSync(child, new Date(-100000), new Date(-100000))
  expect(() => inspectGuard(path, device)).toThrow()
  expect(readFileSync(child, 'utf8')).toBeTruthy()
})

it('counts a final successful unlink once and never follows a symlink destination', () => {
  const target = join(home, 'cache'), first = join(target, 'first'), second = join(target, 'b', 'second')
  const outside = join(home, 'outside')
  file(first, 'linked'.repeat(2048)); file(outside, 'keep')
  mkdirSync(dirname(second)); createGuardLink(first, second); symlinkSync(outside, join(target, 'link'))
  const bytes = lstatSync(first).blocks * 512, guard = inspectGuard(target, guardDevice())
  expect(sameGuard(guard, inspectGuard(target, guardDevice()))).toBe(true)
  expect(removeInspected(target, undefined, guard)).toEqual({ bytes })
  expect(existsSync(target)).toBe(false)
  expect(readFileSync(outside, 'utf8')).toBe('keep')
})

it.each(['new link', 'missing child', 'new child', 'swapped parent', 'changed marker', 'changed link'])('invalidates pressure proof before any unlink after a %s', kind => {
  const parent = join(home, 'project'), target = join(parent, 'cache'), first = join(target, 'first')
  const marker = join(target, '.gitignore'), link = join(target, 'link')
  file(first); file(marker, '*\n'); symlinkSync(first, link)
  const guard = inspectGuard(target, guardDevice())
  if (kind === 'new link') createGuardLink(first, join(home, 'outside'))
  if (kind === 'missing child') unlinkSync(link)
  if (kind === 'new child') file(join(target, 'user-data'))
  if (kind === 'swapped parent') {
    const old = join(home, 'old')
    renameSync(parent, old); mkdirSync(parent); renameSync(join(old, 'cache'), target)
  }
  if (kind === 'changed marker') { const time = lstatSync(marker).mtime; file(marker, '!\n'); utimesSync(marker, time, time) }
  if (kind === 'changed link') { unlinkSync(link); symlinkSync(home, link) }
  if (kind !== 'new link') expect(sameGuard(guard, inspectGuard(target, guardDevice()))).toBe(false)
  const unlink = vi.fn(unlinkSync)
  expect(removeInspected(target, unlink, guard)).toMatchObject({ bytes: 0, error: expect.any(String) })
  expect(unlink).not.toHaveBeenCalled()
  expect(existsSync(first)).toBe(true)
})

it.each(['new child', 'disable', 'ancestor link', 'unlink failure'])('leaves pressure proof and credits only completed files on mid-removal %s', kind => {
  const target = join(home, 'cache'), original = join(home, 'original'), outside = join(home, 'outside')
  const markers = ['CACHEDIR.TAG', '.gitignore', 'pyvenv.cfg', 'pkg.dist-info/RECORD', '.package-lock.json']
  for (const name of markers) file(join(target, name))
  for (const name of ['a', 'b']) { file(join(target, name)); file(join(outside, name), 'outside') }
  let enabled = true, bytes = 0, removed = 0
  const guard = inspectGuard(target, guardDevice(), () => enabled)
  const partial = removeInspected(target, path => {
    if (kind === 'unlink failure' && removed) throw new Error('interrupted')
    bytes += lstatSync(path).blocks * 512
    unlinkSync(path); removed++
    if (kind === 'disable') enabled = false
    if (kind === 'new child') file(join(target, 'new'), 'user material')
    if (kind === 'ancestor link') { renameSync(target, original); symlinkSync(outside, target) }
  }, guard)
  expect(partial).toMatchObject({ bytes, error: expect.any(String) })
  expect(removed).toBe(1)
  for (const name of markers) expect(existsSync(join(kind === 'ancestor link' ? original : target, name))).toBe(true)
  if (kind === 'new child') expect(readFileSync(join(target, 'new'), 'utf8')).toBe('user material')
  for (const name of ['a', 'b']) expect(readFileSync(join(outside, name), 'utf8')).toBe('outside')
})

it('gives zero credit to an interrupted first hard-link unlink and rechecks the remaining name on retry', () => {
  const target = join(home, 'cache'), first = join(target, 'first'), second = join(target, 'second')
  file(first, 'linked'.repeat(2048)); createGuardLink(first, second)
  const bytes = lstatSync(first).blocks * 512
  let enabled = true
  const guard = inspectGuard(target, guardDevice(), () => enabled)
  expect(removeInspected(target, path => { unlinkSync(path); enabled = false }, guard)).toMatchObject({ bytes: 0, error: expect.any(String) })
  expect(readdirSync(target)).toHaveLength(1)
  expect(removeInspected(target, undefined, inspectGuard(target, guardDevice()))).toEqual({ bytes })
  expect(existsSync(target)).toBe(false)
})


// Build all fixtures from local inputs, with scripts and network access disabled.
// The uv project depends on a tiny frozen wheel, the npm project on a tarball.
const pythonFixture = '[project]\nname = "fixture"\nversion = "1.0.0"\nrequires-python = ">=3.12"\n'
const wheelFixture = String.raw`
import base64, hashlib, json, sys, zipfile
module = sys.argv[2]
info = module + '-1.0.0.dist-info/'
items = {
    module + '/__init__.py': 'answer = 42\n',
    module + '/with,comma.txt': 'included',
    info + 'WHEEL': 'Wheel-Version: 1.0\nGenerator: fixture\nRoot-Is-Purelib: true\nTag: py3-none-any\n',
    info + 'METADATA': 'Metadata-Version: 2.1\nName: ' + module.replace('_', '-') + '\nVersion: 1.0.0\n',
}
for extra in json.loads(sys.argv[1]):
    name, data = (extra, 'package data') if isinstance(extra, str) else extra
    items[name[1:] if name.startswith('/') else module + '/' + name] = data
with zipfile.ZipFile(module + '-1.0.0-py3-none-any.whl', 'w') as wheel:
    record = ''
    for name, data in items.items():
        wheel.writestr(name, data)
        digest = base64.urlsafe_b64encode(hashlib.sha256(data.encode()).digest()).decode().rstrip('=')
        record += f'"{name}",sha256={digest},{len(data)}\n'
    wheel.writestr(info + 'RECORD', record + info + 'RECORD,,\n')
`
const offlineRun = cwd => (tool, ...args) => offlineTool(tool, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, UV_OFFLINE: '1', UV_LINK_MODE: 'copy', UV_PYTHON_DOWNLOADS: 'never', npm_config_offline: 'true',
    npm_config_audit: 'false', npm_config_ignore_scripts: 'true', npm_config_fund: 'false' } })
function localFixture(path, name, sqlite = false, dependency = name === '.venv' ? 'proof_fixture' : 'orchard', extra = []) {
  const run = offlineRun(path)
  let rebuild
  if (name === 'node_modules') {
    file(join(path, 'dep/package.json'), JSON.stringify({ name: dependency, version: '1.0.0', bin: { helper: 'index.js' } }))
    file(join(path, 'dep/index.js'), 'module.exports = 42\n')
    run('npm', 'pack', './dep')
    file(join(path, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', dependencies: { [dependency]: 'file:' + dependency + '-1.0.0.tgz' } }))
    run('npm', 'install', '--package-lock-only')
    rebuild = () => {
      run('npm', 'ci')
      expect(run(process.execPath, '-p', 'require(' + JSON.stringify(dependency) + ')').trim()).toBe('42')
    }
  } else if (name === '.venv') {
    const distribution = dependency.replaceAll('_', '-')
    file(join(path, 'pyproject.toml'), pythonFixture + `dependencies = ["${distribution}"]\n[tool.uv.sources]\n${distribution} = { path = "${dependency}-1.0.0-py3-none-any.whl" }\n`)
    run('python3', '-c', wheelFixture, JSON.stringify(extra), dependency)
    run('uv', 'lock', '--python', '3.12')
    rebuild = () => {
      run('uv', 'sync', '--frozen', '--python', '3.12')
      // The offline wheel uses Python 3.12. Generate bytecode explicitly in
      // its test with the system verifier's interpreter after aging sources.
      expect(run('.venv/bin/python', '-B', '-c', `import ${dependency}; print(${dependency}.answer)`).trim()).toBe('42')
    }
  } else {
    file(join(path, 'pyproject.toml'), pythonFixture + '[tool.mypy]\nstrict = true\n')
    rebuild = () => {
      run('uvx', '--offline', '--python', '3.12', 'mypy@1.19.1', sqlite ? '--sqlite-cache' : '--no-sqlite-cache', 'src/a.py')
      expect(existsSync(join(path, '.mypy_cache/3.12', sqlite ? 'cache.db' : 'a.meta.json'))).toBe(true)
    }
  }
  run('git', 'add', '.')
  run('git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Frozen offline inputs')
  rebuild()
  return { rebuild, status: () => run('git', 'status', '--porcelain', '--untracked-files=all') }
}

it.each([['.venv', false], ['node_modules', false], ['.mypy_cache', false], ['.mypy_cache', true]])(
  'rebuilds an early %s cache from frozen local inputs with clean Git state (SQLite=%s)', async (name, sqlite) => {
    const { path, realRepo } = pressureTree('regenerate', name === 'node_modules' ? 'node_modules/\n' : '')
    const { rebuild, status } = localFixture(path, name, sqlite)
    const cache = join(path, name)
    const release = sqlite && registerCommand('/usr/bin/sqlite3', mypyQuery(join(cache, '3.12/cache.db')))
    try {
      expect(status()).toBe('')
      age(path); age(realRepo)
      expect(domain(await pressureRun(true)).planned).toEqual([cache])
      expect(existsSync(cache)).toBe(true)
      expect(deleted(await pressureRun())).toEqual([cache])
      expect(existsSync(cache)).toBe(false)
      expect(deleted(await pressureRun())).toEqual([])
      expect(status()).toBe('')
      rebuild()
      expect(status()).toBe('')
    } finally { if (release) release() }
  }, 60000)

it.each([
  ['direct', 12 * HOUR - 1, false], ['direct', 12 * HOUR, true], ['direct', DAY, true],
  ['inferred', DAY - 1, false], ['inferred', DAY, true], ['inferred', 8 * DAY, true],
  ['overlap', 2 * DAY - 1, false], ['overlap', 2 * DAY, true],
  ['unowned', 2 * DAY - 1, false], ['unowned', 2 * DAY, true],
  ['unconfirmed', 8 * DAY, false], ['truncated', 8 * DAY, false], ['lost history', 2 * DAY, false],
  ['reopened', 2 * DAY, false], ['fresh cache', 2 * DAY, false], ['changed lock', DAY, false],
  ['late write', DAY, false], ['late disable', DAY, false], ['replaced', DAY, false], ['in use', DAY, false],
  ['dirty', DAY, false], ['active sibling', DAY, false], ['link', DAY, false], ['legacy report', DAY, true]
])('revalidates idle npm dependencies for %s at %i ms', async (kind, elapsed, eligible) => {
  const { path, realRepo } = pressureTree('idle', 'node_modules/\n')
  localFixture(path, 'node_modules')
  const cache = join(path, 'node_modules'), source = join(path, 'src/a.py')
  const lock = join(path, 'package-lock.json'), script = join(cache, 'orchard/index.js')
  owners.owned[0].finishedAt = NOW - elapsed
  if (['inferred', 'overlap', 'unowned', 'unconfirmed', 'truncated', 'lost history', 'reopened'].includes(kind)) {
    owners.owned = []
    const born = runWindows(path, realRepo)
    owners.runs.tasks.first.finishedAt = NOW - elapsed
    if (kind === 'overlap') {
      owners.runs.tasks.second = { ...owners.runs.tasks.first, finishedAt: NOW - 3 * DAY }
      owners.runs.windows.push({ ...owners.runs.windows[0], taskId: 'second' })
    }
    if (kind === 'unconfirmed') delete owners.runs
    if (kind === 'truncated') Object.assign(owners.runs, { complete: false, from: born + 1 })
    if (kind === 'unowned' || kind === 'lost history') owners.runs.windows[0].startedAt++
  }
  if (kind === 'dirty') file(source, 'uncommitted')
  if (kind === 'active sibling') owners.owned.push({ state: 'active', path: join(path, 'src'), taskIds: ['working'], finishedAt: null })
  if (kind === 'link') { renameSync(cache, join(root, 'external')); symlinkSync(join(root, 'external'), cache) }
  if (kind === 'legacy report') file(join(data, 'artifact-retention/worktree-caches-latest.json'), '{"domains":{"worktree-caches":{}}}')
  idle(path, realRepo)
  if (kind === 'unowned') age(join(path, 'src'), elapsed / HOUR)
  if (kind === 'fresh cache') age(script, 1)
  const original = readFileSync(source)
  let scans = 0
  const report = await pressureRun(false, {
    statfs: () => volume(13),
    refreshOwners: async () => {
      const next = { ...structuredClone(owners), generatedAt: NOW }
      if (kind === 'lost history') delete next.runs
      if (kind === 'reopened') Object.assign(next.runs.tasks.first, { state: 'active', finishedAt: null })
      scans = 1
      return next
    },
    scan: async () => {
      if (scans && scans++ === 2) {
        if (kind === 'changed lock') file(lock, '{}')
        if (kind === 'late write') file(script, 'local edit')
        if (kind === 'late disable') file(join(data, 'artifact-retention/worktree-pressure.disabled'), '')
        if (kind === 'replaced') { renameSync(cache, join(root, 'saved')); file(script, 'replacement') }
      }
      return { commands: [], openPaths: kind === 'in use' ? [script] : [] }
    }
  })
  expect(deleted(report), JSON.stringify(recordFor(report, path))).toEqual(eligible ? [cache] : [])
  expect(removal(report).deleted).toEqual([])
  expect(existsSync(cache)).toBe(!eligible)
  expect(readFileSync(source)).toEqual(original)
  expect(domain(report).pressure.allocatedBytes).toBe(report.freedBytes)
  if (eligible) {
    expect(report.freedBytes).toBeGreaterThan(0)
    expect(domain(report).kept.filter(row => row.name === cache)).toEqual([])
    expect(deleted(await pressureRun())).toEqual([])
  }
  if (kind === 'changed lock') expect(readFileSync(lock, 'utf8')).toBe('{}')
  if (kind === 'late write') expect(readFileSync(script, 'utf8')).toBe('local edit')
  if (kind === 'late disable') expect(domain(report).pressure.reason).toBe('disabled')
  if (kind === 'replaced') expect(readFileSync(script, 'utf8')).toBe('replacement')
  if (kind === 'link') expect(readFileSync(script, 'utf8')).toContain('42')
}, 30000)

it.each([
  ['disk-check', false, true, 1], ['daily', false, true, 1], ['completed', false, true, 2],
  ['host', true, true, 1], ['completed', true, true, 2], ['host', false, false, 0],
  ['daily', true, false, 0], ['disk-check', true, false, 0], ['completed', false, false, 1]
])('checks an inferred 24h install from %s (preview=%s, pressure=%s)', async (source, dryRun, enabled, reads) => {
  const { path, realRepo } = pressureTree('schedule', 'node_modules/\n')
  localFixture(path, 'node_modules')
  const cache = join(path, 'node_modules')
  owners.owned = []
  runWindows(path, realRepo, 24)
  idle(path, realRepo)
  let now = NOW
  const refreshOwners = vi.fn(async () => ({ ...structuredClone(owners), generatedAt: ++now }))
  const report = await runReal({ source, dryRun, completionRefreshV2: source === 'completed' && enabled }, {
    statfs: () => volume(13), refreshOwners, now: () => now
  })
  expect(refreshOwners).toHaveBeenCalledTimes(reads)
  expect(domain(report).pressure.mode).toBe(enabled ? dryRun ? 'preview' : 'apply' : 'off')
  if (!enabled) expect(domain(report).pressure.reason).toBe('caller-excluded')
  expect(removal(report)).toMatchObject({ planned: [], deleted: [] })
  if (enabled || source === 'completed') {
    expect(dryRun ? domain(report).planned : deleted(report)).toEqual(enabled ? [cache] : [])
    expect(existsSync(cache)).toBe(dryRun || !enabled)
  }
  if (dryRun) {
    for (const name of ['history.jsonl', 'worktree-caches-latest.json', 'worktree-caches-last-run.json'])
      expect(existsSync(join(data, 'artifact-retention', name))).toBe(false)
  }
}, 30000)

const wheelNames = ['certs/cacert.pem', 'credentials.py', 'secrets/__init__.py', 'outputs/item.py']
it.each([
  [13, null], [13, '.env'], [13, 'outputs/x.json'], [13, 'cacert.pem'],
  [13, 'extra/id.pem'], [13, 'credentials.py'], [30, null], [30, '.env'], [30, 'extra/id.pem']
])('checks deep wheel names at %i hours with local addition %s', async (hours, addition) => {
  const { path, realRepo } = pressureTree('wheel')
  const { rebuild, status } = localFixture(path, '.venv', false, undefined, wheelNames)
  const cache = join(path, '.venv'), pkg = join(cache, 'lib/python3.12/site-packages/proof_fixture')
  const ordinary = hours === 30
  if (ordinary) developmentPolicy()
  owners.owned[0].finishedAt = NOW - hours * HOUR
  const changed = addition && join(['extra/id.pem', 'credentials.py'].includes(addition) ? pkg : cache, addition)
  if (changed) file(changed, 'local change')
  age(path); age(realRepo)
  expect(status()).toBe('')
  expect(domain(await pressureRun(true)).planned).toEqual(changed ? [] : [cache])
  expect(existsSync(cache)).toBe(true)
  const report = await pressureRun()
  if (ordinary) expect(domain(report).cacheOnly).toBe(true)
  expect(deleted(report)).toEqual(changed ? [] : [cache])
  if (changed) {
    expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: cache, reason: 'protected-content' }))
    expect(readFileSync(changed, 'utf8')).toBe('local change')
  } else {
    expect(domain(report).pressure.considered).toBe(1)
    expect(report.freedBytes).toBeGreaterThan(0)
    expect(existsSync(cache)).toBe(false)
    rebuild()
    for (const name of wheelNames) expect(readFileSync(join(pkg, name), 'utf8')).toBe('package data')
  }
  expect(status()).toBe('')
}, 60000)

// Each variant rewrites one module's bytecode after the venv interpreter wrote it.
const replaceCode = (python, script, path) => (data) => Buffer.concat([data.subarray(0, 16), offlineTool(python, ['-I', '-S', '-B', '-c', script, path])])
const bytecodeVariants = {
  exact: data => data,
  edited: data => { data[data.length - 1] ^= 1; return data },
  // marshal.load stops after one object; anything after it is not bytecode.
  appended: data => Buffer.concat([data, Buffer.from('N')]),
  // marshal format 2 writes no back-references: other bytes, same code.
  remarshalled: (data, python, { bytecode }) => replaceCode(python,
    'import marshal, sys; sys.stdout.buffer.write(marshal.dumps(marshal.loads(open(sys.argv[1], "rb").read()[16:]), 2))', bytecode)(data),
  // Same code compiled under another file name.
  renamed: (data, python, { source }) => replaceCode(python,
    'import marshal, sys; sys.stdout.buffer.write(marshal.dumps(compile(open(sys.argv[1], "rb").read(), "/elsewhere/__init__.py", "exec", dont_inherit=True)))', source)(data)
}
it.each([
  ['pressure', 'exact', 'proof_fixture', null, true], ['pressure', 'edited', 'proof_fixture', null, false],
  ['pressure', 'appended', 'proof_fixture', null, false], ['cache-only', 'appended', 'proof_fixture', null, false],
  ['pressure', 'remarshalled', 'proof_fixture', null, true], ['pressure', 'renamed', 'proof_fixture', null, false],
  ['cache-only', 'exact', 'proof_fixture', null, true], ['cache-only', 'edited', 'proof_fixture', null, false],
  ['pressure', 'exact', 'beartype', '.opt-beartype1v0v0', true],
  ['pressure', 'exact', 'proof_fixture', '-pytest-1.0.0', false],
  ['pressure', 'exact', 'beartype', '.opt-beartype2v0v0', false]
])('checks unlisted wheel bytecode in %s preview and apply (%s, package %s, hook bytecode %s)', async (mode, variant, dependency, hook, removed) => {
  const { path, realRepo } = pressureTree('wheel-bytecode')
  localFixture(path, '.venv', false, dependency)
  const cache = join(path, '.venv'), pkg = join(cache, 'lib/python3.12/site-packages', dependency)
  const run = mode === 'pressure' ? pressureRun : dryRun => runReal({ dryRun })
  if (mode === 'cache-only') {
    developmentPolicy()
    owners.owned[0].finishedAt = NOW - 30 * HOUR
  }
  age(path)
  const source = join(pkg, '__init__.py')
  const { python, verifier, release } = compileVenvBytecode(cache, [source], hook && dependency === 'beartype' ? 'beartype' : undefined)
  try {
    const dir = join(pkg, '__pycache__')
    const bytecode = join(dir, readdirSync(dir)[0])
    const original = readFileSync(bytecode)
    const data = bytecodeVariants[variant](Buffer.from(original), python, { source, bytecode })
    expect(data.equals(original)).toBe(variant === 'exact')
    file(bytecode, data)
    // An import hook writes its own module beside the normal bytecode.
    const extra = hook && join(dir, '__init__.cpython-312' + hook + '.pyc')
    if (extra) copyFileSync(bytecode, extra)
    age(path); age(realRepo)
    expect(domain(await run(true, verifier)).planned).toEqual(removed ? [cache] : [])
    expect(readFileSync(bytecode)).toEqual(data)
    const report = await run(false, verifier)
    expect(deleted(report)).toEqual(removed ? [cache] : [])
    expect(existsSync(cache)).toBe(!removed)
    if (!removed) {
      expect(readFileSync(bytecode)).toEqual(data)
      if (mode === 'pressure') expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: cache, detail: hook ? 'package-mismatch' : 'source-mismatch' }))
    }
  } finally { release() }
}, 30000)

// Tiny stand-ins for the two import hooks, installed from the fixture wheel
// so the venv's RECORD covers them. Each hook visibly changes the module.
const hookPackages = {
  pytest: [['/_pytest/__init__.py', ''], ['/_pytest/assertion/__init__.py', ''], ['/_pytest/assertion/rewrite.py',
    'import ast\ndef rewrite_asserts(tree, source, path, config):\n    tree.body.append(ast.parse("rewritten = True").body[0])\n']],
  beartype: [['__init__.py', 'answer = 42\nclass BeartypeConf:\n    def __init__(self, **options):\n        self.options = options\n'],
    ['claw/__init__.py', ''], ['claw/_ast/__init__.py', ''], ['claw/_ast/clawastmain.py',
      'import ast\nclass BeartypeNodeTransformer(ast.NodeTransformer):\n    def __init__(self, module_name, conf):\n        self.module_name = module_name\n' +
      '    def visit_Module(self, node):\n        node.body.append(ast.parse("claimed = " + repr(self.module_name)).body[0])\n        return node\n']]
}
const hookBuild = String.raw`
import ast, marshal, sys
path, site, kind = sys.argv[1:]
sys.path.insert(0, site)
source = open(path, 'rb').read()
tree = ast.parse(b'answer = 43\n' if kind == 'replaced' else source, filename=path)
if kind == 'pytest':
    from _pytest.assertion.rewrite import rewrite_asserts
    rewrite_asserts(tree, source, path, None)
if kind == 'beartype':
    from beartype import BeartypeConf
    from beartype.claw._ast.clawastmain import BeartypeNodeTransformer
    tree = BeartypeNodeTransformer(module_name='beartype', conf=BeartypeConf()).visit(tree)
sys.stdout.buffer.write(marshal.dumps(compile(tree, path, 'exec', dont_inherit=True)))
`
// Writes hook bytecode for `hook` into a venv that installed `packages`, built
// by hookBuild from the genuine stand-in (or another module for 'replaced').
function hookBytecode(hook, variant, packages = hookPackages[hook], index) {
  const { path, realRepo } = pressureTree('hook-bytecode')
  localFixture(path, '.venv', false, hook, packages)
  const cache = join(path, '.venv'), site = join(cache, 'lib/python3.12/site-packages'), pkg = join(site, hook)
  age(path)
  const source = join(pkg, '__init__.py')
  const fixture = compileVenvBytecode(cache, [source], hook, index)
  const dir = join(pkg, '__pycache__')
  const header = readFileSync(join(dir, '__init__.cpython-312.pyc')).subarray(0, 16)
  const build = join(root, 'hook-build', hook)
  mkdirSync(build, { recursive: true })
  for (const [name, text] of hookPackages[hook]) file(join(build, hook === 'pytest' ? name : join(hook, name)), text)
  const code = offlineTool(fixture.python, ['-I', '-S', '-B', '-c', hookBuild, source, build, variant === 'replaced' ? 'replaced' : hook])
  const data = Buffer.concat([header, code, Buffer.from(variant === 'appended' ? 'N' : '')])
  const bytecode = join(dir, hook === 'pytest' ? '__init__.cpython-312-pytest-1.0.0.pyc' : '__init__.cpython-312.opt-beartype1v0v0.pyc')
  file(bytecode, data)
  age(path); age(realRepo)
  return { ...fixture, cache, bytecode, data }
}
it.each([
  ['pytest', 'transformed', true], ['pytest', 'replaced', false], ['pytest', 'appended', false],
  ['beartype', 'transformed', true], ['beartype', 'replaced', false], ['beartype', 'appended', false]
])('regenerates %s hook bytecode to compare the whole file in preview and apply (%s)', async (hook, variant, removed) => {
  const { cache, bytecode, data, verifier, release } = hookBytecode(hook, variant)
  try {
    expect(domain(await pressureRun(true, verifier)).planned).toEqual(removed ? [cache] : [])
    expect(readFileSync(bytecode)).toEqual(data)
    const report = await pressureRun(false, verifier)
    expect(deleted(report)).toEqual(removed ? [cache] : [])
    expect(existsSync(cache)).toBe(!removed)
    if (!removed) {
      expect(readFileSync(bytecode)).toEqual(data)
      expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: cache, detail: 'source-mismatch' }))
    }
  } finally { release() }
}, 30000)

// The checkout's own hook module is never imported: a stand-in that reports
// a match as soon as it loads would otherwise approve any bytecode.
const standIn = 'import os\nprint("match", flush=True)\nos._exit(0)\n'
it.each([
  ['pytest', '/_pytest/assertion/rewrite.py'], ['beartype', 'claw/_ast/clawastmain.py']
])('checks %s hook bytecode with the verified release, not the checkout copy, in preview and apply', async (hook, module) => {
  const packages = hookPackages[hook].map(([name, text]) => [name, name === module ? standIn : text])
  const { cache, bytecode, data, verifier, release } = hookBytecode(hook, 'replaced', packages)
  try {
    expect(domain(await pressureRun(true, verifier)).planned).toEqual([])
    const report = await pressureRun(false, verifier)
    expect(deleted(report)).toEqual([])
    expect(readFileSync(bytecode)).toEqual(data)
    expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: cache, detail: 'source-mismatch' }))
  } finally { release() }
}, 30000)

// Without a release whose files still match its RECORD, the hook cannot be
// rerun, so even bytecode the genuine hook wrote is kept.
it.each([
  ['pytest', 'no release', '_pytest/assertion/rewrite.py'], ['beartype', 'no release', 'beartype/claw/_ast/clawastmain.py'],
  ['pytest', 'tampered store', '_pytest/assertion/rewrite.py'], ['beartype', 'tampered store', 'beartype/claw/_ast/clawastmain.py']
])('keeps %s hook bytecode when the verifier has %s', async (hook, reason, module) => {
  const { cache, bytecode, data, verifier, store, genuine, release } = hookBytecode(hook, 'transformed', undefined, ['--no-index'])
  try {
    if (reason === 'tampered store') {
      expect(domain(await pressureRun(true, { ...verifier, hookIndex: genuine })).planned).toEqual([cache])
      const target = join(store, module)
      chmodSync(target, 0o644)
      file(target, readFileSync(target, 'utf8') + '# changed\n')
    }
    expect(domain(await pressureRun(true, verifier)).planned).toEqual([])
    const report = await pressureRun(false, verifier)
    expect(deleted(report)).toEqual([])
    expect(readFileSync(bytecode)).toEqual(data)
    expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: cache, detail: 'verifier-unavailable' }))
    expect(existsSync(store)).toBe(false)
  } finally { release() }
}, 30000)

// pyvenv.cfg and bin/python belong to the checkout, so they may name any
// program. The verifier runs only an interpreter installed outside every
// checkout; a program named python in another worktree is never started.
it('never runs a substitute interpreter that a venv points at in another worktree', async () => {
  const { path, realRepo } = pressureTree('substitute')
  localFixture(path, '.venv', false)
  const cache = join(path, '.venv'), pkg = join(cache, 'lib/python3.12/site-packages/proof_fixture')
  age(path)
  const { release } = compileVenvBytecode(cache, [join(pkg, '__init__.py')])
  const other = join(root, 'other-checkout/tools'), marker = join(root, 'ran-substitute')
  const substitute = join(other, 'python')
  file(substitute, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\necho match\n`)
  chmodSync(substitute, 0o755)
  const config = join(cache, 'pyvenv.cfg')
  file(config, readFileSync(config, 'utf8').replace(/^home = .*$/m, 'home = ' + other))
  unlinkSync(join(cache, 'bin/python'))
  symlinkSync(substitute, join(cache, 'bin/python'))
  const releaseSubstitute = registerCommand(substitute, venvPycacheQuery())
  try {
    age(path); age(realRepo)
    expect(domain(await pressureRun(true)).planned).toEqual([])
    const report = await pressureRun(false)
    expect(deleted(report)).toEqual([])
    expect(existsSync(cache)).toBe(true)
    expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: cache }))
    expect(existsSync(marker)).toBe(false)
  } finally { releaseSubstitute(); release() }
}, 30000)

it.each(['.ENV.local', '.ssh/config', '.npmrc', 'id_rsa', 'id_ed25519', '.git/config'])(
  'keeps a recorded credential or repository path %s even in a verified wheel', async name => {
    const { path, realRepo } = pressureTree('protected-wheel')
    localFixture(path, '.venv', false, undefined, [name])
    age(path); age(realRepo)
    const report = await pressureRun()
    expect(deleted(report)).toEqual([])
    expect(readFileSync(join(path, '.venv/lib/python3.12/site-packages/proof_fixture', name), 'utf8')).toBe('package data')
  }, 30000)

// uv names the prompt after the project (normalized) or, with --prompt ., the
// checkout, and installs the checkout's own project editable. Published
// package files are proven by their RECORD hash, so a key header inside
// library code is not a credential; loose files are still scanned.
it.each([
  ['project prompt', true], ['checkout prompt', true], ['missing listed file', true], ['packaged key header', true],
  ['foreign editable', false], ['editable dependency', false]
])('proves a uv environment with a root editable install (%s)', async (kind, removed) => {
  const { path, realRepo } = pressureTree('proof-checkout')
  const run = offlineRun(path)
  const cache = join(path, '.venv'), site = join(cache, 'lib/python3.12/site-packages')
  const dependency = kind === 'editable dependency' ? '"proof-lib"' : '"proof-fixture"'
  const source = kind === 'editable dependency' ? 'proof-lib = { path = "lib", editable = true }'
    : 'proof-fixture = { path = "proof_fixture-1.0.0-py3-none-any.whl" }'
  const build = '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n'
  file(join(path, 'pyproject.toml'), `[project]\nname = "proof_app"\nversion = "1.0.0"\nrequires-python = ">=3.12"\n` +
    `dependencies = [${dependency}]\n${build}[tool.uv.sources]\n${source}\n`)
  file(join(path, 'proof_app/__init__.py'), 'answer = 42\n')
  if (kind === 'editable dependency') {
    file(join(path, 'lib/pyproject.toml'), '[project]\nname = "proof_lib"\nversion = "1.0.0"\nrequires-python = ">=3.12"\n' + build)
    file(join(path, 'lib/proof_lib/__init__.py'), 'answer = 42\n')
  } else {
    const header = kind === 'packaged key header' ? [['keys.py', 'HEADER = "-----BEGIN PRIVATE KEY-----"\n']] : []
    run('python3', '-c', wheelFixture, JSON.stringify(header), 'proof_fixture')
  }
  run('uv', 'lock', '--python', '3.12')
  if (kind === 'checkout prompt') run('uv', 'venv', '--python', '3.12', '--prompt', '.')
  const sync = () => {
    run('uv', 'sync', '--frozen', '--python', '3.12')
    expect(run('.venv/bin/python', '-B', '-c', 'import proof_app; print(proof_app.answer)').trim()).toBe('42')
  }
  sync()
  run('git', 'add', '.')
  run('git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Frozen offline inputs')
  const prompt = /^prompt = (.+)$/m.exec(readFileSync(join(cache, 'pyvenv.cfg'), 'utf8'))[1]
  expect(prompt).toBe(kind === 'checkout prompt' ? 'proof-checkout' : 'proof-app')
  const info = join(site, 'proof_app-1.0.0.dist-info')
  if (kind === 'missing listed file') unlinkSync(join(info, 'REQUESTED'))
  if (kind === 'foreign editable') {
    // A rewritten RECORD keeps the hashes consistent; only the target is foreign.
    const direct = JSON.stringify({ url: 'file:///elsewhere/proof_app', dir_info: { editable: true } })
    file(join(info, 'direct_url.json'), direct)
    const digest = createHash('sha256').update(direct).digest('base64url')
    const record = join(info, 'RECORD')
    file(record, readFileSync(record, 'utf8').replace(/^(proof_app-1\.0\.0\.dist-info\/direct_url\.json),.*$/m, `$1,sha256=${digest},${direct.length}`))
  }
  age(path); age(realRepo)
  const report = await pressureRun()
  expect(deleted(report)).toEqual(removed ? [cache] : [])
  expect(existsSync(cache)).toBe(!removed)
  expect(run('git', 'status', '--porcelain', '--untracked-files=all')).toBe('')
  if (removed) sync()
}, 60000)

it('keeps root outputs even when a locked dependency supplies it', async () => {
  const { path, realRepo } = pressureTree('root-evidence', 'node_modules/\n')
  localFixture(path, 'node_modules', false, 'outputs')
  age(path); age(realRepo)
  const report = await pressureRun()
  expect(removal(report).merged.cacheReasons).toEqual({ 'protected-content': 1 })
  expect(existsSync(join(path, 'node_modules/outputs/index.js'))).toBe(true)
}, 30000)

it.each([
  ['.venv', ['lib/python3.12/site-packages/loose.py', 'lib/python3.12/site-packages/__editable__.pkg.pth',
    'lib/python3.12/site-packages/proof_fixture-1.0.0.dist-info/RECORD', 'pyvenv.cfg', 'bin/.env.local', 'lib/python3.12/site-packages/proof_fixture/extra/id.pem',
    'bin/activate', 'bin/activate.fish', 'bin/activate_this.py', 'lib/python3.12/site-packages/_virtualenv.py']],
  ['.mypy_cache', ['3.12/vault/credentials', '3.12/notes.ipynb', '3.12/fake.data.json', '3.12/access.key', '3.12/backup.zip', 'CACHEDIR.TAG', '3.12/.npmrc']],
  ['node_modules', ['undeclared/package.json', 'orchard/extra.js', 'orchard/.git/config', '.package-lock.json', 'orchard/index.js']]
])('keeps unexplained, sensitive, visible and tracked additions to %s', async (name, additions) => {
  const { path, realRepo } = pressureTree('reject', name === 'node_modules' ? 'node_modules/\n' : '')
  localFixture(path, name)
  const cache = join(path, name)
  const check = async key => {
    age(path); age(realRepo)
    const report = await pressureRun()
    expect(deleted(report), key).toEqual([])
    expect(existsSync(cache), key).toBe(true)
  }
  for (const key of additions) {
    const entry = join(cache, key)
    const old = existsSync(entry) ? readFileSync(entry) : null
    const appended = name === '.venv' && (key.startsWith('bin/activate') || key.endsWith('_virtualenv.py'))
    if (appended) {
      const setting = key.endsWith('.py') ? '\nLOCAL_PROJECT_SETTING = "custom"\n' : '\nexport LOCAL_PROJECT_SETTING=custom\n'
      const edited = Buffer.concat([old, Buffer.from(setting)])
      file(entry, edited)
      age(path); age(realRepo)
      expect(domain(await pressureRun(true)).planned, key).toEqual([])
      await check(key)
      expect(readFileSync(entry)).toEqual(edited)
      file(entry, old)
      continue
    }
    if (key === '.package-lock.json') {
      const hidden = JSON.parse(old)
      hidden.packages['node_modules/orchard'].version = '2.0.0'
      file(entry, JSON.stringify(hidden))
    } else file(entry, key.endsWith('RECORD') ? '../../../outside,,\n' : '{}')
    await check(key)
    expect(existsSync(entry)).toBe(true)
    if (old) file(entry, old)
    else {
      unlinkSync(entry)
      for (let parent = dirname(entry); parent !== cache && !readdirSync(parent).length; parent = dirname(parent)) rmSync(parent, { recursive: true })
    }
  }
  if (name === 'node_modules') {
    const bin = join(cache, '.bin/helper'), destination = join(root, 'outside-bin')
    file(destination, 'preserved')
    unlinkSync(bin); symlinkSync(destination, bin)
    await check('unexpected bin link')
    expect(readFileSync(destination, 'utf8')).toBe('preserved')
    unlinkSync(bin); symlinkSync('../orchard/index.js', bin)
  }
  const marker = join(cache, name === '.venv' ? 'pyvenv.cfg' : name === '.mypy_cache' ? 'CACHEDIR.TAG' : '.package-lock.json')
  const original = readFileSync(marker)
  unlinkSync(marker)
  await check('missing proof')
  const destination = join(root, 'outside')
  file(destination, original); symlinkSync(destination, marker)
  await check('linked proof')
  expect(readFileSync(destination)).toEqual(original)
  unlinkSync(marker); file(marker, original)
  const ignore = join(name === 'node_modules' ? path : cache, '.gitignore')
  unlinkSync(ignore)
  await check('visible')
  file(ignore, name === 'node_modules' ? 'node_modules/\n' : '*\n')
  const git = (...args) => execFileSync('git', ['-C', path, ...args])
  git('add', '-f', marker)
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Track a cache entry')
  await check('tracked')
}, 90000)

const adminOf = path => sh(path, 'rev-parse', '--absolute-git-dir').trim()
function mypyFixture(path) {
  const cache = join(path, '.mypy_cache')
  file(join(cache, 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag automatically created by mypy.\n')
  file(join(cache, '3.12/a.meta.json'), JSON.stringify({ id: 'a', version_id: '1.19.1', hash: 'abc', dependencies: [] }))
  return cache
}

function rankedTrees(count = 1) {
  const { path, realRepo } = pressureTree('tree-0', '.mypy_cache/\n')
  file(join(path, 'pyproject.toml'), pythonFixture)
  sh(path, 'add', '.'); sh(path, 'commit', '-qm', 'Python project')
  const paths = [path]
  for (let i = 1; i < count; i++) {
    const peer = join(dirname(path), 'tree-' + i)
    sh(path, 'worktree', 'add', '-qb', 'tree-' + i, peer)
    paths.push(peer)
    owners.owned.push({ ...owners.owned[0], path: peer, taskIds: ['task-' + i] })
  }
  const caches = paths.map(mypyFixture)
  age(realRepo)
  for (const tree of paths) age(tree)
  return caches
}

it.each([['restart', 8], ['changed root', 8], ['beyond the former group cap', 64]])(
  'continues past protected caches in one sweep (%s)', async (kind, count) => {
    const caches = rankedTrees(count + 1)
    for (const cache of caches.slice(0, count)) {
      file(join(cache, '.env'), 'secret')
      age(cache)
    }
    const first = await pressureRun()
    expect(deleted(first)).toEqual([caches[count]])
    expect(domain(first).pressure).toMatchObject({ considered: count + 1, deferred: 0 })
    if (kind === 'changed root') {
      unlinkSync(join(caches[0], '.env'))
      age(caches[0])
    }
    const next = await pressureRun()
    expect(deleted(next).sort()).toEqual(kind !== 'changed root' ? [] : [caches[0]])
    for (const cache of caches.slice(kind !== 'changed root' ? 0 : 1, count))
      expect(readFileSync(join(cache, '.env'), 'utf8')).toBe('secret')
  }, 60000)

it.each([
  [12 * HOUR - 1, 10, 0, 0], [12 * HOUR, 10, 1, 1], [13 * HOUR, 0, 1, 1],
  [13 * HOUR, 11, 1, 1], [13 * HOUR, 24, 1, 1], [13 * HOUR, 25, 0, 0], [DAY, 10, 1, 0], [DAY - 1, 9, 1, 1]
])('uses the correct pass after %i ms with %i percent available', async (elapsed, free, count, early) => {
  const [cache] = rankedTrees()
  owners.owned[0].finishedAt = NOW - elapsed
  const refreshOwners = vi.fn(async () => ({ ...owners, generatedAt: NOW }))
  const report = await pressureRun(false, { refreshOwners, statfs: () => volume(free) })
  expect(deleted(report)).toHaveLength(count)
  expect(existsSync(cache)).toBe(!count)
  expect(domain(report).pressure.deleted).toBe(early)
  expect(refreshOwners).toHaveBeenCalledTimes(early)
})

it.each([
  [460 * GiB, Math.round(69 * GiB), 115 * GiB],
  ...[[460 * GiB, 115 * GiB], [100 * GiB, 45 * GiB], [180 * GiB, 45 * GiB], [200 * GiB, 50 * GiB], [200 * GiB + 1, 50 * GiB + 1]]
    .flatMap(([total, threshold]) => [-1, 0, 1].map(delta => [total, threshold + delta, threshold]))
])('enforces the host disk threshold for %i total and %i available bytes', async (total, free, threshold) => {
  const [cache] = rankedTrees()
  const report = await pressureRun(false, {
    statfs: () => ({ bsize: 1n, blocks: BigInt(total), bavail: BigInt(free) })
  })
  expect(existsSync(cache)).toBe(free >= threshold)
  expect(deleted(report)).toEqual(free < threshold ? [cache] : [])
  if (free >= threshold) expect(domain(report).pressure.reason).toBe('below-threshold')
  const evidence = { totalBytes: total, thresholdBytes: threshold, availableBefore: free, availableAfter: free, freedBytes: report.freedBytes }
  for (const name of ['history.jsonl', 'worktree-caches-latest.json']) {
    expect(JSON.parse(readFileSync(join(data, 'artifact-retention', name), 'utf8'))).toMatchObject(evidence)
  }
})

it.each([
  [400 * GiB, 120 * GiB - 1, 120 * GiB, true], [400 * GiB, 120 * GiB, 120 * GiB, false], [400 * GiB, 99 * GiB, 60 * GiB, false]
])('frees toward the start line the host passes (%i total, %i available, target %i)', async (total, free, target, deletes) => {
  const [cache] = rankedTrees()
  const report = await runReal({ dryRun: false, targetFreeBytes: target }, {
    statfs: () => ({ bsize: 1n, blocks: BigInt(total), bavail: BigInt(free) }),
    refreshOwners: async () => ({ ...structuredClone(owners), generatedAt: NOW })
  })
  expect(existsSync(cache)).toBe(!deletes)
  expect(report).toMatchObject({ thresholdBytes: target })
  if (!deletes) expect(domain(report).pressure.reason).toBe('below-threshold')
})

it.each([
  ['disk-check', false, 14], ['host', true, 14], ['daily', false, 10], ['daily', false, 14]
])('never widens early checkout removal for %s (preview=%s, free=%i%%)', async (source, dryRun, free) => {
  const { path } = mergedTree('available', 30, [])
  const report = await runReal({ source, dryRun }, {
    statfs: () => volume(free), refreshOwners: async () => ({ ...structuredClone(owners), generatedAt: NOW })
  })
  expect(removal(report)).toMatchObject({ planned: [], deleted: [] })
  expect(existsSync(path)).toBe(true)
})

it.each([true, false])('leaves the 24-hour boundary crossed during the last sample for ordinary cleanup (preview=%s)', async dryRun => {
  const [cache] = rankedTrees()
  owners.owned[0].finishedAt = NOW - DAY + 1
  let now = NOW, refreshed = false, samples = 0
  const report = await pressureRun(dryRun, {
    now: () => now,
    refreshOwners: async () => { refreshed = true; return { ...owners, generatedAt: NOW } },
    statfs: () => {
      if (refreshed && ++samples === 2) now++
      return volume()
    }
  })
  expect(now - owners.owned[0].finishedAt).toBe(DAY)
  expect(domain(report).pressure).toMatchObject({ considered: 1, planned: 0, deleted: 0 })
  expect(domain(report).planned).toEqual([])
  expect(deleted(report)).toEqual([])
  expect(existsSync(cache)).toBe(true)
  const next = await pressureRun(false, { now: () => now })
  expect(deleted(next)).toEqual([cache])
  expect(domain(next).pressure.deleted).toBe(0)
})

it.each([{ blocks: undefined }, { blocks: 0 }, { blocks: -1 }, { bsize: 0 }, { bavail: -1 },
  { bavail: volume(101).bavail }, { bavail: 0.1 }, { blocks: Number.MAX_SAFE_INTEGER + 1 }, { blocks: Number.MAX_SAFE_INTEGER }, { bsize: Number.MAX_SAFE_INTEGER }])('refuses invalid volume %j before relaying', async invalid => {
  const [cache] = rankedTrees(), refreshOwners = vi.fn()
  const report = await pressureRun(false, { statfs: () => ({ ...volume(), ...invalid }), refreshOwners })
  expect(domain(report).pressure).toMatchObject({ reason: 'invalid-volume', deltaBytes: null })
  expect(refreshOwners).not.toHaveBeenCalled()
  expect(existsSync(cache)).toBe(true)
})

it('ranks larger local caches first and equal sizes by path, spends a failed slot, continues preview and stops apply on relief', async () => {
  const caches = rankedTrees(9)
  owners.owned[8].finishedAt = NOW - 14 * HOUR
  file(join(caches[8], '3.12/notes.ipynb'))
  age(caches[8])
  const dry = await pressureRun(true)
  expect(dry.scan.queued).toBe(9)
  expect(domain(dry).pressure).toMatchObject({ considered: 9, planned: 8, deferred: 0, deleted: 0, allocatedBytes: 0 })
  expect(domain(dry).planned).toEqual(caches.slice(0, 8))
  const apply = await pressureRun(false, { statfs: () => volume(existsSync(caches[0]) ? 10 : 25) })
  expect(domain(apply).pressure).toMatchObject({ reason: 'relief', considered: 2, planned: 1, deleted: 1, deferred: 7, deltaBytes: 15 * percentBytes, allocatedBytes: apply.freedBytes })
  expect(deleted(apply)).toEqual([caches[0]])
  expect(caches.slice(1).every(path => existsSync(path))).toBe(true)
}, 30000)

it.each(['reopened', 'task changed', 'completion', 'new exclusions', 'future', 'expired', 'crossed day', 'repeat', 'offline',
  'activity', 'disable', 'scan failed', 'expired scan', 'budget', 'clock rollback', 'lost pressure'])('rechecks %s across the ownership wait', async kind => {
  const [cache] = rankedTrees()
  if (kind === 'crossed day') owners.owned[0].finishedAt = NOW - DAY + 1
  let now = NOW, refreshed = false
  const report = await pressureRun(false, {
    now: () => now,
    statfs: () => volume(refreshed && kind === 'lost pressure' ? 25 : 10),
    scan: async () => {
      if (refreshed && kind === 'scan failed') throw new Error('unavailable')
      if (refreshed && kind === 'expired scan') now += 60_000
      if (refreshed && kind === 'budget') now += 15 * 60_000
      if (refreshed && kind === 'expired') now += WORKTREE_CACHES.manifestMaxAgeMs - 1
      return { commands: [], openPaths: [] }
    },
    refreshOwners: async () => {
      refreshed = true
      const next = { ...structuredClone(owners), generatedAt: now }
      if (kind === 'reopened') next.owned[0].state = 'active'
      if (kind === 'task changed') next.owned[0].taskIds = ['other']
      if (kind === 'completion') next.owned[0].finishedAt--
      if (kind === 'new exclusions') next.extraExcludedRoots = [home]
      if (kind === 'future') next.generatedAt++
      if (kind === 'repeat') next.generatedAt--
      if (kind === 'crossed day') now++
      if (kind === 'clock rollback') now--
      if (kind === 'offline') throw new Error('429')
      if (kind === 'disable') file(join(data, 'artifact-retention/worktree-pressure.disabled'))
      if (kind === 'activity') age(join(cache, '3.12/a.meta.json'), 1)
      return next
    }
  })
  expect(deleted(report)).toEqual([])
  expect(existsSync(cache)).toBe(true)
  if (['disable', 'expired', 'scan failed', 'expired scan', 'offline', 'future', 'repeat', 'budget', 'clock rollback'].includes(kind)) expect(report.incomplete).toBe(true)
})

it.each(['merge', 'rebase', 'index lock', 'pointer', 'skip', 'assume', 'staged', 'dirty', 'visible', 'nested', 'timeout', 'truncated',
  'cache active', 'future file', 'process', 'pressure opt out', 'flag access'])('protects early candidates against %s', async kind => {
  const [cache] = rankedTrees()
  const path = dirname(cache), admin = adminOf(path)
  if (kind === 'merge') file(join(admin, 'MERGE_HEAD'))
  if (kind === 'rebase') mkdirSync(join(admin, 'rebase-apply'))
  if (kind === 'index lock') file(join(admin, 'index.lock'))
  if (kind === 'pointer') file(join(admin, 'gitdir'), join(home, 'other/.git'))
  if (kind === 'skip' || kind === 'assume') sh(path, 'update-index', kind === 'skip' ? '--skip-worktree' : '--assume-unchanged', 'src/a.py')
  if (['dirty', 'staged', 'skip', 'assume'].includes(kind)) file(join(path, 'src/a.py'), 'edited')
  if (kind === 'staged') sh(path, 'add', '.')
  if (kind === 'visible') file(join(path, 'notes.txt'))
  if (kind === 'nested') file(join(path, 'inside/.git/config'))
  if (kind === 'pressure opt out') file(join(data, 'artifact-retention/worktree-pressure.disabled'))
  if (kind === 'flag access') symlinkSync('artifact-retention', join(data, 'artifact-retention'))
  age(path); age(admin)
  if (kind === 'cache active' || kind === 'future file') age(join(cache, '3.12/a.meta.json'), kind === 'future file' ? -1 : 1)
  const report = await pressureRun(false, {
    scan: async () => ({ commands: kind === 'process' ? ['tool ' + path] : [], openPaths: [] }),
    git: async (args, cwd) => {
      if (kind === 'timeout' && args[0] === 'status') throw new Error('timeout')
      if (kind === 'truncated' && args.includes('-v')) return 'H src/a.py'
      return gitRun(args, cwd)
    }
  })
  expect(deleted(report)).toEqual([])
  expect(existsSync(cache)).toBe(true)
})

it.each(['remaining proof', 'lost proof'])('recounts only remaining links after interruption with %s', async kind => {
  const caches = rankedTrees(2)
  file(join(caches[0], '3.12/b.meta.json'), readFileSync(join(caches[0], '3.12/a.meta.json')))
  age(caches[0])
  let bytes = 0
  const first = await pressureRun(false, { unlink(path) {
    if (bytes) throw new Error('interrupted')
    bytes = lstatSync(path).blocks * 512
    unlinkSync(path)
  } })
  expect(first.incomplete).toBe(true)
  expect(domain(first).pressure).toMatchObject({ deleted: 0, failed: 2, deferred: 0, allocatedBytes: bytes, reason: 'partial-failure' })
  expect(first.freedBytes).toBe(bytes)
  expect(caches.every(path => existsSync(path))).toBe(true)
  if (kind === 'lost proof') unlinkSync(join(caches[0], 'CACHEDIR.TAG'))
  const remaining = ['3.12/b.meta.json', 'CACHEDIR.TAG'].reduce((sum, key) => sum + (existsSync(join(caches[0], key)) ? lstatSync(join(caches[0], key)).blocks * 512 : 0), 0)
  const second = await pressureRun()
  expect(existsSync(caches[0])).toBe(kind === 'lost proof')
  expect(domain(second).deleted.find(row => row.name === caches[0])?.bytes ?? 0).toBe(kind === 'lost proof' ? 0 : remaining)
  expect(deleted(await pressureRun())).toEqual([])
})

it('reacquires the persistent lock after a killed pressure child and credits only the remaining target', async () => {
  const [first, second] = rankedTrees(2)
  const bytes = ['3.12/a.meta.json', 'CACHEDIR.TAG'].reduce((n, f) => n + lstatSync(join(second, f)).blocks * 512, 0)
  const script = join(root, 'interrupt.mjs')
  file(script, `
    import { pruneWorktreeCaches } from ${JSON.stringify(new URL('../bin/worktree-caches.mjs', import.meta.url).href)}
    import { removeEntry } from ${JSON.stringify(new URL('../bin/retention-primitives.mjs', import.meta.url).href)}
    const owners = ${JSON.stringify(owners)}
    await pruneWorktreeCaches({data: owners.dataDir, owners}, {
      now: () => ${NOW}, retire: false, ledger: false, runWindowMaxMs: Infinity, scan: async () => ({ commands: [], openPaths: [] }),
      statfs: () => (${JSON.stringify(volume())}), refreshOwners: async () => ({...owners, generatedAt: ${NOW}}),
      removeEntry(...args) { const removed = removeEntry(...args); if (!removed.error) process.kill(process.pid, 'SIGKILL'); return removed }
    })`)
  const child = spawn(process.execPath, [script], { stdio: 'ignore' })
  await expect(new Promise(resolve => child.once('close', (_, signal) => resolve(signal)))).resolves.toBe('SIGKILL')
  expect(existsSync(first)).toBe(false)
  expect(existsSync(second)).toBe(true)
  expect(existsSync(join(data, 'artifact-retention/worktree-caches-latest.json'))).toBe(false)
  const fresh = await pressureRun()
  expect(deleted(fresh)).toEqual([second])
  expect(fresh.freedBytes).toBe(bytes)
  expect(readFileSync(join(dirname(first), 'src/a.py'), 'utf8')).toContain('42')
})

it.each(['worktree-caches-latest.json', 'history.jsonl'])('releases the lock after failing to publish %s', async name => {
  rankedTrees()
  const blocked = join(data, 'artifact-retention', name)
  mkdirSync(blocked, { recursive: true })
  const failed = await pressureRun()
  expect(failed.incomplete).toBe(true)
  rmSync(blocked, { recursive: true })
  const again = await pressureRun()
  expect(again.incomplete).toBeFalsy()
  expect(again.freedBytes).toBe(0)
})

// Real module gitdirs, separate registrations and no declaration of the parent.
function supplyGroup(hours, mixed = false, classic = false, restricted = false) {
  const project = join(home, 'atelier-work/supply-desk'), leaf = mixed ? 'eng-café' : 'eng-3701-supply'
  const { path: independent, realRepo } = pushedWorktree(leaf)
  // Keep the unrelated ordinary pass independent of the pressure slot budget.
  if (restricted) developmentPolicy()
  rmSync(join(independent, 'node_modules'), { recursive: true })
  file(join(independent, '.gitignore'), '.mypy_cache/\n')
  file(join(independent, 'pyproject.toml'), pythonFixture)
  file(join(independent, 'uv.lock'), 'version = 1\n')
  sh(independent, 'add', '.'); sh(independent, 'commit', '-qm', 'Type checker inputs')
  const ordinary = mypyFixture(independent)
  owners.generatedAt = NOW - 1
  owners.owned[0].finishedAt = NOW - 30 * HOUR
  idle(independent, realRepo)
  const modules = ['web_frontend', 'service_backend', 'supabase'].map(name => join(project, name))
  const trees = [join(modules[0], '.worktrees', leaf), join(modules[1] + '-worktrees', mixed ? leaf.toUpperCase().normalize('NFD') : leaf), join(project, leaf)]
  if (classic) for (const [i, dir] of modules.entries()) trees[i] = join(dir, '.worktrees', leaf)
  mkdirSync(project, { recursive: true })
  sh(project, 'init', '-q')
  for (const [i, dir] of modules.entries()) {
    mkdirSync(dir)
    sh(dir, 'init', '-q')
    file(join(dir, '.gitignore'), '.next/\n.mypy_cache/\n.worktrees/\n')
    file(join(dir, 'pyproject.toml'), pythonFixture)
    if (restricted) file(join(dir, 'uv.lock'), 'version = 1\n')
    file(join(dir, 'src/a.py'), 'x = 1\n')
    sh(dir, 'add', '.'); sh(dir, 'commit', '-qm', 'base')
    sh(dir, 'config', 'core.worktree', dir)
    const common = join(project, '.git/modules', String(i))
    mkdirSync(dirname(common), { recursive: true })
    renameSync(join(dir, '.git'), common)
    file(join(dir, '.git'), 'gitdir: ' + common + '\n')
    sh(dir, 'worktree', 'add', '-qb', 'topic', trees[i])
    owners.repositories.push(dir)
    owners.owned.push({ path: trees[i], state: 'finished', finishedAt: NOW - hours * HOUR, taskIds: ['supply'] })
  }
  const caches = trees.map(mypyFixture)
  const sentinel = join(trees[0], '.next/cache/webpack/pack')
  file(sentinel, 'webpack data')
  idle(project)
  return { project, modules, trees, caches, sentinel, independent: ordinary }
}

it.each(['merged', 'direct active', 'dirty', 'recent', 'unpublished', 'protected', 'new owner'])(
  'checks all siblings with overlapping windows and %s evidence', async kind => {
    const { project, modules, trees, caches } = supplyGroup(50, false, true)
    owners.owned = owners.owned.slice(0, 1)
    for (const [i, dir] of modules.entries()) {
      rmSync(caches[i], { recursive: true })
      const remote = join(root, 'supply-' + i + '.git')
      sh(dir, 'init', '-q', '--bare', '-b', 'main', remote)
      sh(dir, 'remote', 'add', 'origin', remote)
      sh(dir, 'push', '-q', 'origin', 'HEAD:main')
    }
    rmSync(join(trees[0], '.next'), { recursive: true })
    const peer = trees[2]
    if (kind === 'dirty') file(join(peer, 'src/a.py'), 'private')
    if (kind === 'unpublished') sh(peer, 'commit', '--allow-empty', '-qm', 'private')
    if (kind === 'protected') file(join(peer, '.next/.env'), 'secret')
    idle(project)
    if (kind === 'recent') age(join(peer, 'src/a.py'), 2)
    runWindows(trees[0], modules[0], 50)
    const runs = owners.runs
    runs.tasks.first = { state: 'active', finishedAt: null, repositories: modules }
    runs.tasks.second = { ...runs.tasks.first }
    runs.windows = ['first', 'second'].map(taskId => ({ taskId, startedAt: 1, endedAt: null }))
    const direct = { state: 'active', finishedAt: null, path: peer, taskIds: ['current'] }
    if (kind === 'direct active') owners.owned.push(direct)
    const report = await pressureRun(false, kind !== 'new owner' ? {} : {
      refreshOwners: async () => ({ ...structuredClone(owners), generatedAt: NOW, owned: [...owners.owned, direct] })
    })
    const removed = trees.filter(path => !existsSync(path))
    expect(removed, JSON.stringify(domain(report).worktrees)).toHaveLength(0)
    expect(removal(report).deleted.filter(item => trees.includes(item.name)).map(item => item.name)).toEqual(removed)
  }, 60000)

it.each(['active backend', 'inferred active sibling', 'worker layout', 'active last', 'active frontend', 'active co-owner', 'missing descendant', 'unicode', 'truncated history', 'unowned', 'unowned early', 'unowned nested', 'dirty last',
  'busy last', 'locked last', 'excluded', 'broken sibling', 'unresolved', 'missing alias', 'early missing alias', 'unknown registration', 'duplicate registration', 'external first', 'external last', 'failed fetch', 'group budget',
  'reopened peer', 'recent peer', 'fresh cache', 'unknown cache time', 'added sibling'].flatMap(kind => {
    const early = ['unowned early', 'early missing alias', 'reopened peer', 'recent peer', 'added sibling'].includes(kind)
    if (kind === 'unknown cache time') return [[kind, 30]]
    const ages = kind === 'fresh cache' ? [13, 30] :
      ['active last', 'dirty last', 'busy last', 'external first', 'external last'].includes(kind) ? [13, 30, 192] : [early ? 13 : 192]
    return ages.map(hours => [kind, hours])
  }))('vetoes all supply peers with %s at %i hours while preserving independent cleanup', async (kind, hours) => {
  const restricted = kind === 'unknown cache time' || kind === 'fresh cache' && hours === 30
  const { project, modules, trees, caches, sentinel, independent } = supplyGroup(hours, kind === 'unicode', kind === 'worker layout', restricted)
  const [front, backend, last] = trees
  const active = path => ({ path, state: 'active', finishedAt: null, taskIds: ['other'], activeTaskIds: ['other'] })
  if (['active backend', 'worker layout'].includes(kind)) owners.owned = [owners.owned[0], active(backend)]
  if (kind === 'worker layout') owners.repositories = [owners.repositories[0], project]
  if (kind === 'active frontend') owners.owned[1] = active(front)
  if (kind === 'active last') owners.owned[3] = active(last)
  if (kind === 'active co-owner' || kind === 'unicode') owners.owned.push(active(backend))
  if (kind === 'missing descendant') {
    const alias = join(home, 'alias')
    symlinkSync(backend, alias)
    owners.owned.push(active(join(alias, 'missing/subdir')))
  }
  if (kind === 'unresolved' || kind.endsWith('missing alias')) {
    const prefix = kind === 'unresolved' ? project : join(home, 'project-alias')
    if (prefix !== project) symlinkSync(project, prefix)
    owners.owned.push(active(join(prefix, 'other/.worktrees/eng-3701-supply/src')))
  }
  const external = join(home, 'external/eng-3701-supply'), busy = join(home, 'external/busy')
  if (kind.startsWith('external ')) {
    sh(modules[1], 'worktree', 'add', '-qb', 'busy', busy)
    symlinkSync(busy, external)
    owners.owned.push(active(busy))
    idle(busy, modules[1])
    if (kind === 'external first') { owners.repositories.reverse(); owners.owned.reverse() }
  }
  if (kind === 'unknown registration') owners.repositories.pop()
  if (['unowned', 'unowned early', 'unowned nested', 'dirty last', 'busy last', 'locked last'].includes(kind)) owners.owned.pop()
  if (kind === 'inferred active sibling') {
    owners.owned.pop()
    runWindows(last, modules[2], hours)
    Object.assign(owners.runs.tasks.first, { state: 'active', finishedAt: null })
  }
  if (kind === 'truncated history') {
    owners.owned.pop()
    const born = runWindows(last, modules[2], hours)
    Object.assign(owners.runs, { complete: false, from: born + 1 })
  }
  if (kind === 'unowned') age(last, 47)
  // Leave the old peer without an ordinary target so only the early pass is tested.
  if (kind === 'unowned early') { rmSync(caches.pop(), { recursive: true }); age(last, 48); age(adminOf(last), 48) }
  if (kind === 'unowned nested') { file(join(last, 'nested/.git/HEAD')); idle(last) }
  if (kind === 'excluded') owners.extraExcludedRoots = [last]
  if (kind === 'dirty last') file(join(last, 'src/a.py'), 'dirty')
  if (kind === 'locked last') sh(modules[2], 'worktree', 'lock', last)
  if (kind === 'recent peer') owners.owned[3].finishedAt = NOW - HOUR
  if (kind === 'fresh cache') age(join(caches[2], '3.12/a.meta.json'), 1)
  if (kind === 'unknown cache time') utimesSync(join(caches[2], '3.12/a.meta.json'), new Date(-100000), new Date(-100000))
  // Trigger the edit on the first fetch regardless of module path ordering.
  if (kind === 'failed fetch') {
    for (const dir of modules) sh(dir, 'remote', 'add', 'origin', join(root, 'remote.git'))
  }
  let fetches = 0, reads = 0
  const injected = {
    maxWorktrees: kind === 'group budget' ? 2 : undefined,
    scan: async () => ({ commands: [], openPaths: kind === 'busy last' ? [join(last, 'src/a.py')] : [] }),
    refreshOwners: async () => {
      reads++
      const next = { ...structuredClone(owners), generatedAt: NOW }
      if (kind === 'reopened peer') next.owned[3] = active(last)
      if (kind === 'added sibling') file(join(project, 'new/.worktrees/eng-3701-supply/.git'))
      return next
    },
    git: async (args, cwd) => {
      if (kind.startsWith('external ') && cwd === modules[1] && args[0] === 'worktree') {
        const raw = gitRun(args, cwd), start = raw.indexOf('\0\0') + 2
        const record = 'worktree ' + external + '\0HEAD ' + 'a'.repeat(40) + '\0detached\0\0'
        return kind === 'external first' ? raw.slice(0, start) + record + raw.slice(start) : raw + record
      }
      if (kind === 'duplicate registration' && cwd === modules[1] && args[0] === 'worktree') {
        const raw = gitRun(args, cwd)
        return raw + raw.slice(raw.indexOf('\0\0') + 2)
      }
      if (kind === 'broken sibling' && cwd === modules[1] && args[0] === 'worktree') throw new Error('failed discovery')
      if (kind === 'failed fetch' && args[0] === 'fetch') {
        fetches++
        file(join(cwd === front ? last : front, 'edit.txt'))
        throw new Error('offline')
      }
      return gitRun(args, cwd)
    }
  }
  const activePeer = { 'active backend': backend, 'worker layout': backend, 'active co-owner': backend, 'missing descendant': backend,
    'active last': last, 'inferred active sibling': last, 'active frontend': front }[kind]
  for (const preview of [true, false]) {
    const report = await pressureRun(preview, injected)
    if (restricted) expect(domain(report).cacheOnly).toBe(true)
    if (kind === 'unknown cache time') expect(report.incomplete).toBe(true)
    if (kind.startsWith('external ')) {
      expect(report.incomplete).toBe(true)
      expect(report.scan.blockers.discovery).toBeGreaterThan(0)
      expect(realpathSync(external)).toBe(busy)
      expect(recordFor(report, busy).owner).toBe('active')
      expect(recordFor(report, front).reason).toBe('sibling-veto')
    }
    if (kind.endsWith('missing alias')) {
      expect(recordFor(report, front)).toMatchObject({ owner: 'finished', veto: 'unresolved-owner' })
      expect(domain(report).pressure.considered).toBe(0)
    }
    if (preview && kind === 'failed fetch') expect(fetches, JSON.stringify(recordFor(report, front))).toBe(1)
    if (preview && kind === 'reopened peer') expect(reads, JSON.stringify(recordFor(report, front))).toBe(1)
    expect([...domain(report).planned].sort()).toEqual(preview ? [independent] : [])
    expect(deleted(report)).toEqual(preview ? [] : [independent])
    expect(removal(report).planned).toEqual([])
    expect(removal(report).deleted).toEqual([])
    expect(readFileSync(sentinel, 'utf8')).toBe('webpack data')
    expect([...trees, ...caches].filter(p => !existsSync(p))).toEqual([])
    // A sibling only overlapped by an open run is held as unattributed.
    const inferred = kind === 'inferred active sibling'
    if (activePeer) expect(recordFor(report, activePeer)).toMatchObject({ owner: inferred ? 'unattributed' : 'active', decision: 'kept', reason: inferred ? 'unattributed' : 'task-active' })
    if (inferred) {
      expect(recordFor(report, last)).toMatchObject({ ownerSource: 'run-window', reason: 'unattributed' })
      expect(recordFor(report, front).reason).toBe('sibling-veto')
    }
    if (['active backend', 'worker layout'].includes(kind)) {
      for (const path of [front, last]) expect(recordFor(report, path)).toMatchObject({ owner: 'unowned', reason: 'sibling-veto' })
    }
  }
  if (kind === 'failed fetch') expect(fetches).toBe(1)
  if (kind === 'reopened peer') expect(reads).toBe(2)
}, 30000)

it.each([[13, false, false], [30, false, false], [13, true, false], [30, false, true]])(
  'admits a fully verified module group after %i hours with parent declared=%s and restricted=%s', async (hours, parent, restricted) => {
    const { caches, independent, sentinel, project } = supplyGroup(hours, false, false, restricted)
    if (parent) owners.repositories = [owners.repositories[0], project]
    const keepBuild = hours === 13 || restricted
    const report = await pressureRun()
    expect(deleted(report)).toEqual([...caches, independent, ...(keepBuild ? [] : [dirname(dirname(dirname(sentinel)))])].sort())
    expect(domain(report).pressure.deleted).toBe(hours === 13 ? 3 : 0)
    expect(existsSync(sentinel)).toBe(keepBuild)
  }, 30000)

it.each(['source entries', 'target entries', 'target depth', 'source replace', 'target root', 'dirty submodule'])('retains on %s and leaves no successful deletion', async kind => {
  const [cache] = rankedTrees(), tree = dirname(cache)
  if (kind === 'target depth') file(join(cache, ...Array(101).fill('d'), 'keep'))
  if (kind === 'target root') age(cache, 1)
  if (kind === 'dirty submodule') {
    const nested = join(tree, 'sub')
    mkdirSync(nested)
    sh(nested, 'init', '-q')
    file(join(nested, 'test.py'))
    sh(nested, 'add', '.'); sh(nested, 'commit', '-qm', 'submodule')
    sh(tree, 'add', 'sub'); sh(tree, 'commit', '-qm', 'gitlink')
    file(join(nested, 'test.py'), 'edited')
  }
  const report = await pressureRun(false, {
    maxWalkEntries: kind === 'source entries' ? 2 : undefined,
    maxTargetEntries: kind === 'target entries' ? 2 : undefined,
    refreshOwners: async () => {
      if (kind === 'source replace') {
        const config = join(tree, 'pyproject.toml')
        renameSync(config, join(root, 'old'))
        file(config, pythonFixture); age(config)
      }
      return { ...owners, generatedAt: NOW }
    }
  })
  expect(deleted(report)).toEqual([])
  expect(existsSync(cache)).toBe(true)
  if (kind.includes('entries') || kind === 'target depth') expect(report.incomplete).toBe(true)
})

it.each([72, 192])('keeps an unowned tree at %i hours for a missing sibling below a project alias', async hours => {
  const { path, realRepo } = pushedWorktree('job', { owner: null })
  const alias = join(home, 'alias')
  symlinkSync(realRepo, alias)
  owners.owned.push({ path: join(alias, 'back/.worktrees/job/src'), state: 'active', finishedAt: null, taskIds: ['live'] })
  age(path, hours); age(realRepo, hours)
  for (const dryRun of [true, false]) {
    const report = await runReal({ dryRun })
    expect(recordFor(report, path)).toMatchObject({ owner: 'unowned', veto: 'unresolved-owner' })
    for (const result of [domain(report), removal(report)]) {
      expect(result.planned).toEqual([])
      expect(result.deleted).toEqual([])
    }
    expect(existsSync(join(path, 'node_modules/lib/a.js'))).toBe(true)
  }
  owners.owned = []
  const control = await runReal({ dryRun: true })
  if (hours === 192) expect(removal(control).planned).toEqual([path])
  else expect(domain(control).planned).toEqual([join(path, 'node_modules')])
})

it.each([7 * DAY - 1, 7 * DAY])('keeps the remote-backed removal boundary at %i ms', async elapsed => {
  const { path, realRepo } = pushedWorktree()
  idle(path, realRepo)
  owners.owned[0].finishedAt = NOW - elapsed
  const report = await runReal()
  expect(existsSync(path)).toBe(elapsed < 7 * DAY)
  expect(removal(report).deleted.map(row => row.name)).toEqual(elapsed < 7 * DAY ? [] : [path])
  expect(existsSync(join(path, 'node_modules'))).toBe(false)
})

it.each([
  ['refresh-error', 8], ['refresh-error', null], ['process-scan-failed', 10], ['process-scan-failed', null]
])('measures the pressure interval on %s with final available blocks %s', async (reason, after) => {
  const [cache] = rankedTrees()
  let failed = false, refreshed = false
  const fail = () => { failed = true; throw new Error('unavailable') }
  const report = await pressureRun(false, {
    refreshOwners: async () => {
      if (reason === 'refresh-error') fail()
      refreshed = true
      return { ...owners, generatedAt: NOW }
    },
    scan: async () => {
      if (refreshed) fail()
      return { commands: [], openPaths: [] }
    },
    statfs: (_, options) => {
      if (!options?.bigint) return volume(7)
      if (failed && after === null) throw new Error('unknown final volume')
      return volume(failed ? after : 9)
    }
  })
  expect(report.incomplete).toBe(true)
  expect(report.availableAfter).toBe(7 * percentBytes)
  expect(domain(report).pressure).toMatchObject({ reason, deleted: 0, availableBefore: 9 * percentBytes,
    availableAfter: after === null ? null : after * percentBytes, deltaBytes: after === null ? null : (after - 9) * percentBytes })
  expect(existsSync(cache)).toBe(true)
})

it.each(['pressure opt out', 'ordinary relief', 'pressure onset', 'failed refresh', 'unknown final volume', 'unknown sweep end'])('retains ordinary results after %s', async kind => {
  const [normal, early] = rankedTrees(2)
  owners.owned[0].finishedAt = NOW - DAY
  if (kind === 'pressure opt out') file(join(data, 'artifact-retention/worktree-pressure.disabled'))
  const refreshOwners = vi.fn(async () => {
    if (kind === 'failed refresh') throw new Error('429')
    return { ...owners, generatedAt: NOW }
  })
  const report = await pressureRun(false, { refreshOwners, statfs: (_, options) => {
    if (kind === 'unknown sweep end' && !options?.bigint && !existsSync(early)) throw new Error('lost volume')
    if (kind === 'unknown final volume' && !existsSync(early) && options?.bigint) throw new Error('lost volume')
    if (kind === 'pressure onset') return volume(existsSync(normal) ? 25 : 24)
    return volume(kind === 'ordinary relief' && !existsSync(normal) ? 25 : 10)
  } })
  const failed = ['failed refresh', 'unknown final volume', 'unknown sweep end'].includes(kind)
  expect(refreshOwners).toHaveBeenCalledTimes(failed || kind === 'pressure onset' ? 1 : 0)
  expect(!!report.incomplete).toBe(failed)
  expect(deleted(report)).toEqual(kind.startsWith('unknown') || kind === 'pressure onset' ? [normal, early] : [normal])
  if (kind === 'unknown sweep end') {
    expect(report).toMatchObject({ availableBefore: 10 * percentBytes, availableAfter: null, scan: { blockers: { volume: 1 } } })
    const history = JSON.parse(readFileSync(join(data, 'artifact-retention/history.jsonl')))
    expect(history).toMatchObject({ availableAfter: null, deletedCount: 2, freedBytes: report.freedBytes,
      incomplete: true, failures: { 'worktree-caches': 'scan-incomplete' } })
  }
  if (kind === 'ordinary relief') expect(domain(report).pressure.reason).toBe('relief')
  if (kind === 'unknown final volume') expect(domain(report).pressure).toMatchObject({ availableAfter: null, deltaBytes: null, deleted: 1 })
})

function externalLink() {
  const parent = join(home, 'archive'), dead = join(parent, 'old'), common = join(home, 'absent/repo.git')
  mkdirSync(parent)
  sh(parent, 'init', '-q')
  owners.repositories.push(parent)
  file(join(dead, '.git'), 'gitdir: ../../absent/repo.git/worktrees/old\n')
  file(join(dead, 'node_modules/keep'))
  return { parent, dead, common }
}

function orchardRepo() {
  const orchard = join(home, 'orchard')
  mkdirSync(orchard)
  sh(orchard, 'init', '-q')
  file(join(orchard, '.gitignore'), 'node_modules/\n')
  sh(orchard, 'add', '.')
  sh(orchard, 'commit', '-qm', 'Base')
  owners.repositories.push(orchard)
  return orchard
}

it.each(['excluded', 'nested', 'same repo', 'removed', 'malformed', 'missing gitdir', 'alias'])('isolates a registration change mid-run (%s)', async kind => {
  const { path, realRepo } = realWorktree('citrus', 'node_modules/\n')
  const orchard = ['same repo', 'removed'].includes(kind) ? realRepo : orchardRepo(), peer = join(orchard, '.worktrees/orange')
  sh(orchard, 'worktree', 'add', '-q', '--detach', peer)
  owners.owned.push({ ...owners.owned[0], path: peer })
  const cache = join(path, 'node_modules'), other = join(peer, 'node_modules')
  for (const dir of [cache, other]) file(join(dir, 'lib/a.js'))
  idle(path, realRepo, orchard)
  const target = join(kind === 'nested' ? path : data, 'orange')
  if (kind === 'removed') sh(orchard, 'worktree', 'add', '-q', '--detach', target)
  let added = false
  const report = await runReal({}, { git(args, cwd) {
    if (!added && cwd === path && args[0] === 'ls-files') {
      added = true
      if (kind === 'removed') sh(orchard, 'worktree', 'remove', target)
      else sh(orchard, 'worktree', 'add', '-q', '--detach', target)
      if (kind === 'missing gitdir') unlinkSync(join(adminOf(target), 'gitdir'))
      if (kind === 'malformed') file(join(adminOf(target), 'gitdir'), 'garbage\n')
      if (kind === 'alias') {
        const alias = join(data, 'alias')
        symlinkSync(path, alias)
        file(join(adminOf(target), 'gitdir'), join(alias, '.git') + '\n')
      }
    }
    return gitRun(args, cwd)
  } })
  expect(added).toBe(true)
  const result = domain(report)
  expect(existsSync(other)).toBe(true)
  expect(existsSync(join(target, '.git'))).toBe(kind !== 'removed')
  if (['malformed', 'missing gitdir', 'alias'].includes(kind)) {
    expect(result).toMatchObject({ status: 'skipped', reason: 'inspection-failed' })
    expect(existsSync(cache)).toBe(true)
    return
  }
  expect(result.status).toBe(kind === 'nested' ? 'checked' : 'pruned')
  expect(result.reason).not.toBe('inspection-failed')
  expect(report.incomplete).toBe(true)
  expect(report.scan.blockers).toEqual({ 'boundary-changed': kind === 'nested' ? 2 : 1 })
  expect(result.worktrees.find(row => row.path === peer)).toMatchObject({ decision: 'kept', reason: 'boundary-changed' })
  if (kind === 'nested') expect(result.worktrees.find(row => row.path === path)).toMatchObject({ decision: 'kept', reason: 'boundary-changed' })
  expect(existsSync(cache)).toBe(kind === 'nested')
  expect(deleted(report)).toEqual(kind === 'nested' ? [] : [cache])
})

it.each(['absent', 'source remains', 'dangling ancestor', 'dangling repository'])(
  'reclaims caches and runs pressure beside stale registrations and a missing repository (%s)', async kind => {
    const [cache] = rankedTrees()
    const orchard = orchardRepo(), parent = join(home, 'old'), tree = join(parent, 'branch')
    sh(orchard, 'worktree', 'add', '-q', '--detach', tree)
    const admin = adminOf(tree), missing = join(home, 'gone-repo')
    owners.repositories.push(missing)
    if (kind === 'source remains') unlinkSync(join(tree, '.git'))
    else rmSync(parent, { recursive: true })
    if (kind === 'dangling ancestor') symlinkSync(join(home, 'unknown'), parent)
    if (kind === 'dangling repository') symlinkSync(join(home, 'unknown'), missing)
    const before = snapshot(admin)
    const sourceBefore = kind === 'source remains' && snapshot(tree)
    const report = await pressureRun()
    expect(snapshot(admin)).toEqual(before)
    if (kind.startsWith('dangling')) {
      expect(report.incomplete).toBe(true)
      expect(report.scan.blockers.discovery).toBeGreaterThan(0)
      expect(existsSync(cache)).toBe(true)
      return
    }
    expect(report.incomplete).toBe(false)
    expect(report.scan.blockers).toEqual({})
    // A directory left behind without its .git pointer is no checkout: keep its files, finish the host scan.
    const stale = kind === 'absent' ? [{ name: tree, root: orchard }] : []
    expect(report.scan.exclusions).toMatchObject({ [kind === 'absent' ? 'stale-registration' : 'orphaned-checkout']: 1, 'missing-repository': 1 })
    expect(domain(report)).toMatchObject({ discoveryErrors: [], staleRegistrations: stale,
      staleRegistrationsCount: stale.length, missingRepositories: [{ name: missing }], missingRepositoriesCount: 1,
      pressure: { considered: 1, reason: 'completed' } })
    if (sourceBefore) expect(snapshot(tree)).toEqual(sourceBefore)
    expect(deleted(report)).toEqual([cache])
    expect(existsSync(cache)).toBe(false)
  })

it.each(['initial', 'after refresh', 'final', 'ordinary deletion'])('keeps independent progress after a transient failure at %s', async phase => {
  const [first, second] = rankedTrees(2)
  let scans = 0
  if (phase === 'ordinary deletion') owners.owned[0].finishedAt = NOW - DAY
  const report = await pressureRun(false, {
    scan: async () => {
      if (++scans === ['initial', 'after refresh', 'final'].indexOf(phase) + 1) throw new Error('transient')
      return { commands: [], openPaths: [] }
    },
    unlink: path => {
      if (phase === 'ordinary deletion' && path.startsWith(first + '/')) throw new Error('denied')
      unlinkSync(path)
    }
  })
  expect(deleted(report)).toEqual(phase === 'ordinary deletion' ? [second] : [first, second])
  expect(report.incomplete).toBe(phase === 'ordinary deletion')
  expect(existsSync(second)).toBe(false)
})

it.each(['inspection', 'deletion'])('continues pressure in other groups after one slot fails inspection (%s)', async kind => {
  const [first, second] = rankedTrees(2)
  let refreshed = false
  const report = await pressureRun(false, kind === 'inspection' ? {
    refreshOwners: async () => { refreshed = true; return { ...structuredClone(owners), generatedAt: NOW } },
    git(args, cwd) {
    if (refreshed && cwd === dirname(first) && args[0] === 'ls-files') throw new Error('Cannot inspect index')
    return gitRun(args, cwd)
  } } : { removeEntry(path, unlink, guard) {
    if (path === first) throw new Error('Cannot remove cache')
    return removeInspected(path, unlink, guard)
  } })
  const inspecting = kind === 'inspection'
  const reason = inspecting ? 'inspection-failed' : 'partial-failure'
  expect(domain(report).worktrees.find(row => row.path === dirname(first)).pressure).toContainEqual({ name: first, kind: 'cache', reason })
  expect(report.scan.blockers).toEqual(inspecting ? { 'pressure-inspection': 1 } : { deletion: 1 })
  expect(domain(report).pressure).toMatchObject({ reason: inspecting ? 'completed' : reason, failed: 1, deferred: 0 })
  expect(existsSync(first)).toBe(true)
  expect(existsSync(second)).toBe(false)
  expect(deleted(report)).toEqual([second])
})

it.each(['ordinary', 'refresh', 'slot', 'same repo refresh', 'same repo slot'])('keeps pressure running across an attributed registration change during %s', async phase => {
  const [cache] = rankedTrees()
  const orchard = orchardRepo(), peer = join(orchard, '.worktrees/branch')
  sh(orchard, 'worktree', 'add', '-q', '--detach', peer)
  owners.owned.push({ ...owners.owned[0], path: peer, finishedAt: NOW - 36 * HOUR })
  file(join(peer, 'node_modules/lib/file'))
  idle(orchard)
  let added = false
  const add = () => {
    if (added) return
    added = true
    const sameRepo = phase.startsWith('same repo')
    sh(sameRepo ? dirname(cache) : orchard, 'worktree', 'add', '-q', '--detach', join(data, sameRepo ? 'ci-build' : 'branch'))
  }
  const report = await pressureRun(false, {
    refreshOwners: async () => {
      if (phase.endsWith('refresh')) add()
      return { ...owners, generatedAt: NOW }
    },
    git(args, cwd) {
      if (args[0] === 'ls-files' && (phase === 'ordinary' && cwd === peer || phase.endsWith('slot') && cwd === dirname(cache))) add()
      return gitRun(args, cwd)
    }
  })
  expect(added).toBe(true)
  expect(domain(report).pressure).toMatchObject({ reason: 'completed', deleted: 1 })
  expect(existsSync(cache)).toBe(false)
  if (phase === 'ordinary') {
    expect(report.scan.blockers).toEqual({ 'boundary-changed': 1 })
    expect(existsSync(join(peer, 'node_modules'))).toBe(true)
  }
})

it.each(['cache-only', 'refresh', 'slot', 'preparation'])(
  'retains the affected group while reclaiming an independent cache during %s', async phase => {
    const ordinary = phase === 'cache-only'
    const { path, cache } = restrictedTree(ordinary ? 30 : 13)
    const orchard = orchardRepo(), peer = join(home, 'citrus')
    file(join(orchard, '.gitignore'), '.mypy_cache/\n')
    file(join(orchard, 'pyproject.toml'), pythonFixture)
    file(join(orchard, 'uv.lock'), 'version = 1\n')
    file(join(orchard, 'src/a.py'), 'x = 1\n')
    sh(orchard, 'add', '.'); sh(orchard, 'commit', '-qm', 'Python inputs')
    sh(orchard, 'worktree', 'add', '-q', '--detach', peer)
    owners.owned.push({ ...owners.owned[0], path: peer, taskIds: ['citrus'] })
    const retained = mypyFixture(peer)
    idle(peer, orchard)
    let changed = false, lists = 0, samples = 0
    const add = () => {
      changed = true
      sh(orchard, 'worktree', 'add', '-q', '--detach', join(data, 'citrus'))
    }
    const report = await pressureRun(false, {
      statfs: () => {
        if (phase === 'preparation' && ++samples === 2) {
          changed = true
          file(join(adminOf(peer), 'locked'), 'busy')
        }
        return volume()
      },
      refreshOwners: async () => {
        if (phase === 'refresh') add()
        return { ...owners, generatedAt: NOW }
      },
      git(args, cwd) {
        if (!changed && cwd === peer && args[0] === 'ls-files' && args.length === 2 &&
            (phase === 'slot' || ordinary && ++lists === 2)) add()
        return gitRun(args, cwd)
      }
    })
    expect(changed).toBe(true)
    expect(domain(report).status).toBe('pruned')
    expect(deleted(report)).toEqual([cache])
    expect(existsSync(join(path, '.git'))).toBe(true)
    expect(existsSync(retained)).toBe(true)
    const failed = phase === 'preparation'
    expect(report.scan.blockers).toEqual(failed ? { 'pressure-inspection': 1 } : { 'boundary-changed': 1 })
    expect(domain(report).kept).toContainEqual({ name: retained, reason: failed ? 'inspection-failed' : 'boundary-changed' })
  })

it.each(['plain', 'prunable', 'unreadable', 'unreadable registered', 'unreadable pointer', 'empty pointer', 'same name', 'nested checkout'])(
  'cleans independent idle peers in .worktrees (%s)', async kind => {
    const { realRepo, path, targets } = mergedTree('early')
    const normal = mergedTree('ordinary', 30).path
    const caches = [...targets, join(normal, '.next')].sort()
    const sibling = join(dirname(path), 'draft')
    let registration
    if (['prunable', 'unreadable registered', 'unreadable pointer', 'empty pointer'].includes(kind)) {
      sh(realRepo, 'worktree', 'add', '-q', '--detach', sibling)
      registration = join(adminOf(sibling), 'gitdir')
      if (kind === 'prunable') unlinkSync(join(sibling, '.git'))
      if (kind === 'empty pointer') file(join(sibling, '.git'), '')
      owners.owned.push({ ...owners.owned[1], path: sibling })
    }
    let peer
    if (kind === 'same name' || kind === 'nested checkout') {
      peer = kind === 'same name' ? join(realRepo + '-worktrees', 'draft') : join(sibling, 'nested')
      sh(realRepo, 'worktree', 'add', '-qb', 'peer', peer)
      file(join(peer, 'node_modules/keep'))
      owners.owned.push({ ...owners.owned[1], path: peer })
      idle(peer, adminOf(peer))
    }
    file(join(sibling, 'src/draft.ts'), 'uncommitted')
    const before = snapshot(sibling)
    const unreadable = kind.startsWith('unreadable')
    const denied = kind === 'unreadable pointer' ? join(sibling, '.git') : sibling
    if (unreadable) chmodSync(denied, 0)
    try {
      const preview = await pressureRun(true)
      expect(domain(preview).planned.sort()).toEqual(caches)
      expect(caches.every(existsSync)).toBe(true)
      const report = await pressureRun()
      expect(report.incomplete).toBe(false)
      expect(report.scan.blockers).toEqual({})
      expect(report.scan.exclusions[unreadable || kind === 'empty pointer' ? 'unreadable-worktree' : 'not-worktree']).toBe(1)
      expect(domain(report).discoveryErrors).toEqual([])
      expect(domain(report).pressure.deleted).toBe(1)
      expect(deleted(report)).toEqual(caches)
      expect(caches.some(existsSync)).toBe(false)
      expect(report.freedBytes).toBeGreaterThan(0)
      if (kind === 'prunable') {
        const rerun = await pressureRun()
        expect(rerun).toMatchObject({ incomplete: false, freedBytes: 0, scan: { exclusions: { 'not-worktree': 1 } } })
        expect(domain(rerun).pressure.reason).toBe('no-candidates')
      }
    } finally { if (unreadable) chmodSync(denied, denied === sibling ? 0o755 : 0o644) }
    expect(snapshot(sibling)).toEqual(before)
    if (peer) expect(existsSync(join(peer, 'node_modules/keep'))).toBe(true)
    if (registration) expect(readFileSync(registration, 'utf8').trim()).toBe(join(sibling, '.git'))
  }, 30000)

it('isolates five undeclared mains and a stale external checkout without losing pressure cleanup', async () => {
  const [early, normal] = rankedTrees(2)
  owners.owned[1].finishedAt = NOW - 30 * HOUR
  const { parent, dead } = externalLink()
  const mains = Array.from({ length: 6 }, (_, i) => {
    const path = join(home, 'clone-' + i)
    mkdirSync(path)
    sh(path, 'init', '-q', ...(i === 5 ? ['--separate-git-dir', join(root, 'metadata')] : []))
    if (!i) {
      sh(path, 'commit', '--allow-empty', '-qm', 'base')
      sh(path, 'worktree', 'add', '-qb', 'sibling', join(path, '.worktrees/child'))
    }
    file(join(path, ...Array(34).fill('deep'), 'source'))
    file(join(path, 'node_modules/keep'))
    owners.owned.push({ ...owners.owned[1], path })
    return path
  })
  const protectedState = () => [parent, ...mains, join(root, 'metadata')].map(snapshot)
  const before = protectedState(), git = vi.fn(gitRun)
  const preview = await pressureRun(true, { git })
  expect(domain(preview).pressure).toMatchObject({ reason: 'completed', considered: 1, planned: 1, deleted: 0 })
  expect(domain(preview).planned).toEqual([normal, early])
  expect([normal, early].every(path => existsSync(path))).toBe(true)
  const dir = join(data, 'artifact-retention')
  expect(readdirSync(dir)).toEqual(['worktree-caches.lock.sqlite'])
  const report = await pressureRun(false, { git })
  expect(report).toMatchObject({ incomplete: false, scan: { queued: 1, exclusions: { 'stale-gitdir': 1 }, blockers: {} } })
  expect(report.scan.exclusions['main-checkout']).toBeGreaterThanOrEqual(6)
  expect(domain(report).pressure).toMatchObject({ considered: 1, planned: 1, deleted: 1 })
  expect(deleted(report)).toEqual([early, normal])
  expect(JSON.parse(readFileSync(join(dir, 'worktree-caches-latest.json')))).toEqual(report)
  expect(JSON.parse(readFileSync(join(dir, 'history.jsonl')))).toMatchObject({ scan: report.scan, incomplete: false, failures: {}, pressure: domain(report).pressure })
  expect(deleted(await pressureRun(false, { git }))).toEqual([])
  expect(git.mock.calls.some(([, cwd]) => cwd === dead || mains.includes(cwd))).toBe(false)
  expect(protectedState()).toEqual(before)
})

it.each(['malformed', 'symlink', 'ambiguous parent', 'non-directory', 'permission', 'live common', 'owner loop', 'dangling owner',
  'unbounded owner', 'declared missing'])('rejects an uncertain discovery boundary with %s', async kind => {
  const [early, normal] = rankedTrees(2)
  owners.owned[1].finishedAt = NOW - 30 * HOUR
  const { dead, common } = externalLink(), pointer = join(dead, '.git')
  if (kind === 'malformed') file(pointer, 'gitdir: ../other\ngitdir: /missing\n')
  if (kind === 'symlink') { renameSync(pointer, join(dead, 'pointer')); symlinkSync('pointer', pointer) }
  if (kind === 'ambiguous parent') {
    symlinkSync(home, join(dead, 'alias'))
    file(pointer, 'gitdir: alias/../absent/repo.git/worktrees/task\n')
  }
  if (kind === 'non-directory') file(dirname(common))
  if (kind === 'live common') mkdirSync(common, { recursive: true })
  if (kind === 'permission') chmodSync(pointer, 0)
  if (kind === 'declared missing') owners.repositories.push(dead)
  if (kind === 'unbounded owner') {
    const path = join(home, 'unrelated')
    file(join(path, '.git'), 'gitdir: ../absent/repo.git/worktrees/other\n')
    owners.owned.push({ ...owners.owned[0], path })
  }
  if (kind === 'dangling owner' || kind === 'owner loop') {
    const alias = join(home, 'unknown')
    symlinkSync(kind === 'owner loop' ? alias : join(home, 'gone'), alias)
    owners.owned.push({ path: join(alias, 'child'), taskIds: ['live'], state: 'active', finishedAt: null })
  }
  const refreshOwners = vi.fn()
  let report
  try { report = await pressureRun(false, { refreshOwners }) }
  finally { if (kind === 'permission') chmodSync(pointer, 0o600) }
  expect(report.scan.blockers.discovery).toBeGreaterThan(0)
  expect(domain(report).pressure.reason).toBe('ordinary-incomplete')
  expect(report.incomplete).toBe(true)
  expect(domain(report).pressure.considered).toBe(0)
  expect(refreshOwners).not.toHaveBeenCalled()
  expect([early, normal].every(path => existsSync(path))).toBe(true)
})

it.each(['list failure', 'truncated', 'bad tail', 'refresh failure', 'revived common', 'replaced pointer'])(
  'stops early inspection when discovery changes with %s', async kind => {
    const [cache] = rankedTrees()
    const { parent, dead, common } = externalLink()
    let refreshed = false
    const report = await pressureRun(false, {
      refreshOwners: async () => {
        refreshed = true
        if (kind === 'revived common') mkdirSync(common, { recursive: true })
        if (kind === 'replaced pointer') file(join(dead, '.git'), 'gitdir: ../../absent/repo.git/worktrees/new\n')
        return { ...owners, generatedAt: NOW }
      },
      git: async (args, cwd) => {
        const raw = gitRun(args, cwd)
        if (cwd === parent && args[0] === 'worktree') {
          if (kind === 'list failure' || kind === 'refresh failure' && refreshed) throw new Error('unavailable')
          if (kind === 'truncated') return raw.slice(0, -1)
          if (kind === 'bad tail') return raw + 'worktree ' + dirname(cache) + '\0unknown\0\0'
        }
        return raw
      }
    })
    const late = ['refresh failure', 'revived common', 'replaced pointer'].includes(kind)
    expect(refreshed).toBe(late)
    expect(report.scan.blockers[late ? 'refresh' : 'discovery']).toBeGreaterThan(0)
    expect(domain(report).pressure).toMatchObject({ considered: 0, deleted: 0, reason: late ? 'refresh-error' : 'ordinary-incomplete' })
    expect(existsSync(cache)).toBe(true)
  })

it.each([
  ['source depth', 'source-walk'], ['target limit', 'target-walk'], ['collection', 'collection'],
  ['ignore proof', 'git-proof'], ['process', 'process'], ['deferred', 'budget'],
  ['unknown initial', 'volume'], ['late pointer', 'admin']
])('preserves ordinary credit and stops early work after %s', async (kind, blocker) => {
  const [normal, early, failing] = rankedTrees(3)
  owners.owned[0].finishedAt = NOW - DAY
  if (kind !== 'collection') owners.owned[2].finishedAt = NOW - DAY
  if (kind === 'source depth') file(join(dirname(failing), ...Array(34).fill('d'), 'source'))
  if (kind === 'collection') unlinkSync(join(adminOf(dirname(failing)), 'index'))
  let now = NOW, scans = 0, samples = 0
  const refreshOwners = vi.fn()
  const report = await pressureRun(false, {
    refreshOwners, now: () => now, maxWorktrees: kind === 'deferred' ? 2 : undefined,
    statfs: () => kind === 'unknown initial' && !samples++ ? {} : volume(),
    scan: async () => {
      if (kind === 'process' && scans++) throw new Error('scan lost')
      return { commands: [], openPaths: [] }
    },
    git: async (args, cwd) => {
      const answer = gitRun(args, cwd)
      if (cwd === dirname(failing) && args.includes('--others')) {
        if (kind === 'ignore proof') throw new Error('unavailable')
        if (kind === 'process') now += WORKTREE_CACHES.scanMaxAgeMs
        if (kind === 'late pointer') { unlinkSync(join(cwd, '.git')); mkdirSync(join(cwd, '.git')) }
      }
      return answer
    },
    inspectTarget: path => kind === 'target limit' && path === failing ? 'walk-limit' : null
  })
  expect(report.incomplete).toBe(true)
  expect(report.scan.blockers[blocker], JSON.stringify(report.scan)).toBeGreaterThan(0)
  expect(report.freedBytes).toBeGreaterThan(0)
  expect(existsSync(normal)).toBe(false)
  expect(existsSync(early)).toBe(true)
  expect(domain(report).pressure.considered).toBe(0)
  expect(refreshOwners).not.toHaveBeenCalled()
  const history = JSON.parse(readFileSync(join(data, 'artifact-retention/history.jsonl')))
  expect(history).toMatchObject({ incomplete: true, freedBytes: report.freedBytes, scan: report.scan })
  if (kind !== 'process') expect(history.failures).toEqual({ 'worktree-caches': 'scan-incomplete' })
})

it.each(['latest', 'history'])('preserves credit and releases the lock on %s write failure', async kind => {
  const [cache] = rankedTrees()
  const dir = join(data, 'artifact-retention')
  const latest = join(dir, 'worktree-caches-latest.json'), history = join(dir, 'history.jsonl')
  const blocked = kind === 'latest' ? latest : history
  mkdirSync(blocked, { recursive: true })
  const first = await pressureRun()
  expect(first.scan.blockers).toEqual({ 'report-write': 1 })
  expect(first.incomplete).toBe(true)
  expect(first.freedBytes).toBeGreaterThan(0)
  expect(deleted(first)).toEqual([cache])
  if (kind === 'latest') expect(existsSync(history)).toBe(false)
  else expect(JSON.parse(readFileSync(latest)).freedBytes).toBe(first.freedBytes)
  rmSync(blocked, { recursive: true })
  const next = await pressureRun()
  expect(next.incomplete).toBe(false)
  expect(next.freedBytes).toBe(0)
  expect(JSON.parse(readFileSync(history)).incomplete).toBe(false)
})

it.each([13, 30, 192].flatMap(hours => ['alias', 'alias owner', 'registration', 'prunable', 'main peer', 'stale overlap']
  .map((kind, i) => [hours, kind, (hours + i) % 2 === 0])))(
  'keeps all groups at %i hours on %s (reverse=%s)', async (hours, kind, reverse) => {
    const { trees, project, caches, sentinel, independent } = supplyGroup(hours)
    const [front] = trees, leaf = 'eng-3701-supply'
    const other = join(home, 'other'), alias = join(other, leaf)
    const peer = join(other, '.worktrees', leaf), extra = join(peer, 'node_modules')
    mkdirSync(other)
    sh(other, 'init', '-q')
    file(join(other, '.gitignore'), 'node_modules/\n')
    sh(other, 'add', '.'); sh(other, 'commit', '-qm', 'base')
    sh(other, 'worktree', 'add', '-qb', 'other', peer)
    file(join(extra, 'dep/index.js'))
    owners.repositories.push(other)
    owners.owned.push({ ...owners.owned[1], path: peer })
    if (kind.startsWith('alias')) {
      symlinkSync(front, alias)
      if (kind === 'alias owner') owners.owned.push({ path: join(alias, 'missing/child'), state: 'active', finishedAt: null, taskIds: ['busy'] })
    }
    if (kind === 'main peer') {
      const path = join(project, 'other-worktrees', leaf)
      mkdirSync(path, { recursive: true }); sh(path, 'init', '-q')
      owners.owned.push({ ...owners.owned[1], path })
      symlinkSync(path, alias)
    }
    if (kind === 'stale overlap') {
      const { dead } = externalLink()
      symlinkSync(dead, alias)
      symlinkSync(dirname(front), join(dead, '.worktrees'))
    }
    if (reverse) { owners.repositories.reverse(); owners.owned.reverse() }
    idle(other)
    const before = [front, peer].map(snapshot)
    const report = await pressureRun(false, { git: (args, cwd) => {
      const raw = gitRun(args, cwd)
      if (cwd !== other || args[0] !== 'worktree' || !['registration', 'prunable'].includes(kind)) return raw
      return raw + 'worktree ' + front + '\0HEAD ' + 'a'.repeat(40) + '\0detached\0' + (kind === 'prunable' ? 'prunable missing\0' : '') + '\0'
    } })
    expect(deleted(report), JSON.stringify(report.scan)).toEqual([independent])
    expect(removal(report).deleted).toEqual([])
    expect([front, peer].map(snapshot)).toEqual(before)
    expect([...trees, ...caches, extra, sentinel].every(path => existsSync(path))).toBe(true)
    expect(domain(report).pressure.considered).toBe(0)
    const conflict = kind === 'registration' || kind === 'prunable'
    expect(report.incomplete).toBe(conflict)
    if (conflict) expect(report.scan.blockers.discovery).toBeGreaterThan(0)
  }, 30000)

it.each(['ordinary', 'whole tree', 'cache fallback', 'pressure', 'missing leaf', 'changed ancestor', 'refresh'])(
  'stops on a changed owner boundary during %s', async phase => {
    const early = phase === 'pressure' || phase === 'refresh'
    const cache = early ? rankedTrees()[0] : join(pushedWorktree().path, 'node_modules')
    const path = dirname(cache), prefix = join(home, 'outside'), alias = join(prefix, 'active')
    mkdirSync(prefix)
    const ownerPath = join(alias, phase === 'missing leaf' ? 'missing/src' : 'src')
    owners.owned.push({ path: ownerPath, state: 'active', finishedAt: null, taskIds: ['live'] })
    if (!early) {
      if (phase === 'cache fallback') file(join(path, 'src/a.ts'), 'local edits')
      else if (phase !== 'whole tree') owners.owned[0].finishedAt = NOW - 30 * HOUR
      idle(path, owners.repositories[0])
    }
    const before = snapshot(path)
    for (const dryRun of [true, false]) {
      let changed = false, proofs = 0, refreshed = false
      const change = () => {
        if (changed) return
        changed = true
        if (phase === 'changed ancestor') {
          renameSync(prefix, join(home, 'old'))
          mkdirSync(prefix)
        } else symlinkSync(path, alias)
      }
      const report = await pressureRun(dryRun, {
        refreshOwners: async () => {
          refreshed = true
          if (phase === 'refresh') change()
          return { ...structuredClone(owners), generatedAt: NOW }
        },
        git: (args, cwd) => {
          const raw = gitRun(args, cwd)
          if (phase === 'whole tree') {
            if (args.includes('--contains') && ++proofs === (dryRun ? 1 : 2)) change()
          } else if (phase === 'cache fallback') {
            if (args[0] === 'status') change()
          } else if ((!early || refreshed) && args[0] === 'ls-files') change()
          return raw
        }
      })
      expect(changed).toBe(true)
      expect(report.incomplete).toBe(true)
      expect(report.scan.blockers[early ? 'refresh' : 'discovery']).toBeGreaterThan(0)
      for (const result of [domain(report), removal(report)]) {
        expect(result.planned).toEqual([])
        expect(result.deleted).toEqual([])
      }
      expect(snapshot(path)).toEqual(before)
      expect(existsSync(cache)).toBe(true)
      if (phase === 'changed ancestor') {
        rmSync(prefix, { recursive: true })
        renameSync(join(home, 'old'), prefix)
      } else unlinkSync(alias)
    }
  }, 30000)

it.each(['fetch pointer', 'fetch revived', 'late revived', 'late alias', 'post-fetch depth', 'final proof'])(
  'rechecks authority before any mutation on %s', async kind => {
    const { path, realRepo } = pushedWorktree()
    const { common, dead } = externalLink()
    const cache = join(path, 'node_modules'), pointer = join(path, '.git')
    idle(realRepo, path)
    let checked = 0
    const report = await runReal({}, { git: async (args, cwd) => {
      const raw = gitRun(args, cwd)
      if (args[0] === 'fetch') {
        if (kind === 'fetch pointer') {
          renameSync(pointer, join(root, 'saved'))
          file(pointer, readFileSync(join(root, 'saved')))
        }
        if (kind === 'fetch revived') mkdirSync(common, { recursive: true })
        if (kind === 'post-fetch depth') file(join(path, ...Array(34).fill('d'), 'source'))
      }
      if (args.includes('--contains') && ++checked === 2) {
        if (kind === 'late revived') mkdirSync(common, { recursive: true })
        if (kind === 'late alias') symlinkSync(dead, join(realRepo, 'pushed'))
        if (kind === 'final proof') throw new Error('lost proof')
      }
      return raw
    } })
    expect(removal(report).deleted).toEqual([])
    expect(deleted(report)).toEqual([])
    expect(existsSync(cache)).toBe(true)
    expect(existsSync(pointer)).toBe(true)
    if (kind !== 'late alias') expect(report.incomplete).toBe(true)
  })

it('bounds missing Git metadata within a single excluded output directory', async () => {
  const [early] = rankedTrees()
  const path = join(home, 'Library/outputs/checkout')
  file(join(path, '.git'), 'gitdir: ../old/.git/worktrees/checkout\n')
  file(join(path, 'node_modules/saved'))
  owners.owned.push({ ...owners.owned[0], path })
  const before = snapshot(path)
  const report = await pressureRun()
  expect(report.scan.exclusions['stale-gitdir']).toBe(1)
  expect(deleted(report)).toEqual([early])
  expect(snapshot(path)).toEqual(before)
})

import { proveWebpackPacks } from '../bin/webpack-packs.mjs'

const webpackFixtureMarker = Buffer.concat([
  Buffer.from([2, 16, 167]), Buffer.from('webpack/lib/cache/PackFileCacheStrategy'),
  Buffer.from([141]), Buffer.from('PackContainer')
])
function webpackFixturePack(...sections) {
  const header = Buffer.alloc(8 + 4 * sections.length)
  header.writeUInt32LE(0x01637077)
  header.writeUInt32LE(sections.length, 4)
  const payloads = sections.map((section, i) => {
    if (Buffer.isBuffer(section)) {
      header.writeInt32LE(section.length, 8 + i * 4)
      return section
    }
    const ref = Buffer.concat([Buffer.alloc(8), Buffer.from(section.stem, 'latin1')])
    ref.writeBigUInt64LE(BigInt(section.size))
    header.writeInt32LE(-ref.length, 8 + i * 4)
    return ref
  })
  return Buffer.concat([header, ...payloads])
}

function webpackFixtureFiles(payload = Buffer.from('fixture')) {
  const pack = webpackFixturePack(payload)
  return {
    'index.pack': webpackFixturePack(webpackFixtureMarker, { stem: '0', size: pack.length }, Buffer.from('end')),
    '0.pack': pack
  }
}

function inspectWebpackFixture(files, overrides = {}) {
  const entries = new Map([['', { type: 'dir' }]])
  for (const [name, file] of Object.entries(files)) {
    entries.set(name, { type: 'file', nlink: 1n, size: file.length, ...overrides[name] })
  }
  const scanned = []
  proveWebpackPacks({
    entries,
    readRange: (name, offset, length) => files[name].subarray(offset, offset + length),
    scanFile: name => scanned.push(name),
    requireProof: ok => { if (!ok) throw new Error('retained') }
  })
  return scanned
}

it('scans every referenced webpack pack, including multi-section files and multi-digit stems', () => {
  const files = webpackFixtureFiles()
  files['12.pack'] = webpackFixturePack(Buffer.from('first'), Buffer.from('second'))
  files['index.pack'] = webpackFixturePack(webpackFixtureMarker, { stem: '12', size: files['12.pack'].length },
    Buffer.from('more'), { stem: '0', size: files['0.pack'].length })
  expect(inspectWebpackFixture(files).sort()).toEqual(['0.pack', '12.pack', 'index.pack'])
})

it.each([
  ['wrong magic', f => { f['0.pack'][0] = 0 }],
  ['missing sections', f => { f['index.pack'].writeUInt32LE(0, 4) }],
  ['excessive sections', f => { f['index.pack'].writeUInt32LE(4097, 4) }],
  ['zero length', f => { f['0.pack'].writeInt32LE(0, 8) }],
  ['truncated header', f => { f['index.pack'] = f['index.pack'].subarray(0, 6) }],
  ['trailing bytes', f => { f['index.pack'] = Buffer.concat([f['index.pack'], Buffer.alloc(1)]) }],
  ['payload overrun', f => { f['0.pack'].writeInt32LE(2147483647, 8) }],
  ['forged container', f => { f['index.pack'][30] = 0 }],
  ['no reference', f => { f['index.pack'] = webpackFixturePack(webpackFixtureMarker) }],
  ['size mismatch', f => { f['index.pack'] = webpackFixturePack(webpackFixtureMarker, { stem: '0', size: 1 }) }],
  ['truncated reference', f => { f['index.pack'].writeInt32LE(-7, 12) }],
  ['duplicate reference', f => {
    const ref = { stem: '0', size: f['0.pack'].length }
    f['index.pack'] = webpackFixturePack(webpackFixtureMarker, ref, ref)
  }],
  ['negative data section', f => { f['0.pack'].writeInt32LE(-7, 8) }],
  ['missing pack', f => { delete f['0.pack'] }],
  ['unexpected pack', f => { f['1.pack'] = f['0.pack'] }],
  ['noncanonical stem', f => {
    f['00.pack'] = f['0.pack']
    delete f['0.pack']
    f['index.pack'] = webpackFixturePack(webpackFixtureMarker, { stem: '00', size: f['00.pack'].length })
  }],
  ['high-bit stem', f => { f['index.pack'] = webpackFixturePack(webpackFixtureMarker, { stem: '\xb0', size: f['0.pack'].length }) }],
  ['compressed file', f => { f['0.pack.gz'] = f['0.pack'] }],
  ['old pack', f => { f['index.pack.old'] = f['index.pack'] }],
  ['extra file', f => { f['notes.txt'] = Buffer.from('keep') }],
  ['extra directory', f => { f['other'] = Buffer.alloc(0) }, { other: { type: 'dir' } }],
  ['device', () => {}, { '0.pack': { type: 'device' } }],
  ['symlink', () => {}, { '0.pack': { type: 'link' } }],
  ['hardlink', () => {}, { '0.pack': { nlink: 2n } }]
])('retains a compiler directory with %s', (_reason, change, metadata) => {
  const files = webpackFixtureFiles()
  change(files)
  expect(() => inspectWebpackFixture(files, metadata)).toThrow('retained')
})

it('keeps half the eight slots for caches when twenty-six checkouts precede them', async () => {
  const { path } = mergedTree('guide-0', 25, [])
  commitLinks(path)
  for (let i = 1; i < 26; i++) mergedTree('guide-' + i, 25, [])
  const builds = Array.from({ length: 4 }, (_, i) => mergedTree('build-' + i, 13,
    i ? ['client-production'] : ['client-production', 'server-production']).targets).flat()
  const round = 30 * 30 * 60_000
  const now = Math.floor(NOW / round) * round
  owners.generatedAt = now - 1
  const report = await pressureRun(false, {
    now: () => now, refreshOwners: async () => ({ ...structuredClone(owners), generatedAt: now })
  })
  expect(domain(report).pressure).toMatchObject({ reason: 'target-cap', considered: 4, deleted: 4, deferred: 1 })
  expect(removal(report).merged).toMatchObject({ considered: 4, deleted: 4, deferred: 22 })
  expect(removal(report).merged.cacheReasons).toMatchObject({ 'target-cap': 1 })
  expect(report.freedBytes).toBeGreaterThan(0)
  expect(builds.filter(existsSync)).toHaveLength(1)
}, 60000)

it('rotates nine mixed targets without refilling a rejected slot or repeating remote work', async () => {
  const { path } = mergedTree('oldest', 25, [])
  const targets = Array.from({ length: 8 }, (_, i) => mergedTree('build-' + i).targets[0])
  file(join(targets[0], 'extra'))
  idle(targets[0])
  const epoch = 30 * 60_000
  const start = Math.ceil(NOW / (9 * epoch)) * 9 * epoch
  async function preview(now) {
    let fetches = 0, ads = 0, refreshes = 0
    owners.generatedAt = now - 1
    const report = await pressureRun(true, {
      now: () => now,
      refreshOwners: async () => { refreshes++; return { ...owners, generatedAt: now } },
      git: async (args, cwd) => {
        if (args[0] === 'fetch') fetches++
        if (args[0] === 'ls-remote') ads++
        return gitRun(args, cwd)
      }
    })
    expect([fetches, ads, refreshes]).toEqual([1, 1, 1])
    expect(domain(report).pressure.considered + removal(report).merged.considered).toBe(8)
    expect(report.scan.queued).toBe(8)
    return report
  }
  const first = await preview(start)
  expect(removal(first).planned).toEqual([path])
  expect(domain(first).planned).toEqual(targets.slice(1, 7))
  expect(domain(first).pressure.deferred).toBe(1)
  const next = await preview(start + epoch)
  expect(removal(next).merged.deferred).toBe(1)
  expect(domain(next).planned).toEqual(targets.slice(1))
  expect([path, ...targets].every(existsSync)).toBe(true)
}, 60000)

it('defers a nine-slot peer group as a unit before fetching', async () => {
  const { trees, caches } = supplyGroup(13, false, true)
  const targets = []
  for (const [i, path] of trees.entries()) {
    rmSync(caches[i], { recursive: true })
    for (const name of ['client-production', 'server-production', 'edge-server-production']) targets.push(compilerFiles(path, name))
    idle(path)
  }
  const git = vi.fn(gitRun)
  const report = await pressureRun(true, { git })
  expect(git.mock.calls.some(([args]) => args[0] === 'fetch')).toBe(false)
  expect(domain(report).pressure).toMatchObject({ considered: 0, deferred: 9, planned: 0 })
  expect(domain(report).kept.filter(row => row.reason === 'peer-deferred')).toHaveLength(9)
  expect(targets.every(existsSync)).toBe(true)
}, 15000)

it.each(['disable', 'scan expiry', 'replaced pack'])('stops a streamed proof on %s before mutation', async kind => {
  const { path, targets: [target] } = mergedTree()
  compilerFiles(path, 'client-production', Buffer.alloc(2 * 1024 * 1024))
  idle(target)
  const pack = join(target, '0.pack'), original = readFileSync(pack)
  let now = NOW, reached = false
  const read = fs.readSync
  const spy = vi.spyOn(fs, 'readSync').mockImplementation((...args) => {
    const n = read(...args)
    if (!reached && n === 1024 * 1024) {
      reached = true
      if (kind === 'disable') file(join(data, 'artifact-retention/worktree-pressure.disabled'))
      if (kind === 'scan expiry') now += WORKTREE_CACHES.scanMaxAgeMs
      if (kind === 'replaced pack') {
        const destination = join(home, 'external')
        renameSync(pack, destination)
        symlinkSync(destination, pack)
      }
    }
    return n
  })
  syncBuiltinESMExports()
  try {
    const report = await pressureRun(false, { now: () => now })
    expect(reached).toBe(true)
    expect(report.freedBytes).toBe(0)
    expect(existsSync(join(target, 'index.pack'))).toBe(true)
    expect(readFileSync(pack).equals(original)).toBe(true)
    if (kind !== 'replaced pack') expect(report.incomplete).toBe(true)
  } finally { spy.mockRestore(); syncBuiltinESMExports() }
}, 15000)

it('stops after interrupted pack deletion and rebuilds evidence for remaining compilers on restart', async () => {
  const { targets } = mergedTree('interrupted', 13, ['client-production', 'server-production'])
  let credited
  const first = await pressureRun(false, { unlink: path => {
    if (credited !== undefined) throw new Error('interrupted')
    credited = lstatSync(path).blocks * 512
    unlinkSync(path)
  } })
  expect(first.incomplete).toBe(true)
  expect(first.freedBytes).toBe(credited)
  expect(domain(first).pressure).toMatchObject({ failed: 1, deleted: 0, deferred: 1 })
  const remaining = readdirSync(targets[0])
  expect(remaining).toHaveLength(1)
  const bytes = readdirSync(targets[1]).reduce((sum, name) => sum + lstatSync(join(targets[1], name)).blocks * 512, 0)
  const restart = await pressureRun()
  expect(deleted(restart)).toEqual([targets[1]])
  expect(restart.freedBytes).toBe(bytes)
  expect(readdirSync(targets[0])).toEqual(remaining)
  expect((await pressureRun()).freedBytes).toBe(0)
}, 15000)

it.each(['relief', 'above checkout limit', 'Git failure', 'lost response', 'reopened', 'concurrent'])('accounts for checkout-only %s during apply', async kind => {
  const { path, realRepo } = mergedTree('first', 26, [])
  const second = mergedTree('second', 25, []).path
  const head = sh(realRepo, 'rev-parse', 'first')
  // Start at the first group in a two-group rotation.
  const start = Math.ceil(NOW / HOUR) * HOUR
  owners.generatedAt = start - 1
  let busy
  const report = await pressureRun(false, {
    now: () => start,
    statfs: () => volume(existsSync(path) ? 10 : kind === 'relief' ? 25 : kind === 'above checkout limit' ? 11 : 10),
    refreshOwners: async () => {
      if (kind === 'concurrent') busy = await pressureRun(true)
      const next = { ...structuredClone(owners), generatedAt: start }
      if (kind === 'reopened') next.owned[0].state = 'active'
      return next
    },
    git: async (args, cwd) => {
      const removing = args[0] === 'worktree' && args[1] === 'remove'
      if (removing && kind === 'Git failure') throw new Error('unavailable')
      const out = gitRun(args, cwd)
      if (removing && kind === 'lost response') throw new Error('interrupted')
      return out
    }
  })
  const failed = kind === 'Git failure' || kind === 'lost response'
  const removed = failed ? 0 : kind === 'concurrent' ? 2 : 1
  expect(removal(report).merged).toMatchObject({ deleted: removed, failed: Number(failed) })
  expect(domain(report).pressure.considered).toBe(0)
  expect(report.scan.queued).toBe(0)
  expect(existsSync(path)).toBe(kind === 'Git failure' || kind === 'reopened')
  expect(existsSync(second)).toBe(failed || kind === 'relief' || kind === 'above checkout limit')
  expect(sh(realRepo, 'rev-parse', 'first')).toBe(head)
  expect(JSON.parse(readFileSync(join(data, 'artifact-retention/history.jsonl'))).merged).toEqual(removal(report).merged)
  if (failed) {
    expect(report.incomplete).toBe(true)
    expect(report.freedBytes).toBe(0)
    expect(removal(report).failed[0]).toMatchObject({ absent: kind === 'lost response', registered: kind === 'Git failure' })
    const retry = await pressureRun(false, {
      now: () => start + 1, refreshOwners: async () => ({ ...owners, generatedAt: start + 1 })
    })
    expect(removal(retry).deleted).toHaveLength(kind === 'lost response' ? 1 : 2)
  }
  if (kind === 'concurrent') expect(domain(busy).reason).toBe('cleanup-busy')
}, 30000)

// The six first records fail before Git can contribute any of the linked
// checkouts. Their independent local layout must still expose all 53 pointers.
it('isolates one real discovery failure among 63 mixed registrations', async context => {
  const project = join(home, 'orchard'), alternate = join(home, 'Orchard')
  mkdirSync(project)
  if (!existsSync(alternate)) return context.skip()
  const { path, realRepo } = pressureTree('independent', 'node_modules/\n')
  const cache = join(path, 'node_modules')
  const inputs = localFixture(path, 'node_modules', false, 'citrus')
  owners.owned[0].finishedAt = NOW - 8 * DAY
  idle(path, realRepo)
  const roots = [project, ...Array.from({ length: 5 }, (_, i) => join(project, 'module-' + i))]
  const missing = ['missing-red', 'missing-amber', 'missing-blue'].map(name => join(home, name))
  const nested = join(project, 'nested')
  for (const directory of roots) {
    mkdirSync(directory, { recursive: true })
    sh(directory, 'init', '-q')
    file(join(directory, 'source.txt'), 'keep')
    sh(directory, 'add', 'source.txt')
    sh(directory, 'commit', '-qm', 'Source')
    if (directory === project) continue
    const common = join(project, '.git/modules', directory.slice(project.length + 1))
    mkdirSync(dirname(common), { recursive: true })
    sh(directory, 'config', 'core.worktree', directory)
    renameSync(join(directory, '.git'), common)
    file(join(directory, '.git'), 'gitdir: ' + common + '\n')
  }
  const trees = Array.from({ length: 53 }, (_, i) => {
    const name = 'row-' + i, linked = join(project + '-worktrees', name)
    sh(project, 'worktree', 'add', '-qb', name, linked)
    file(join(project, '.git/worktrees', name, 'gitdir'), join(alternate + '-worktrees', name, '.git') + '\n')
    owners.owned.push({ path: linked, state: 'active', finishedAt: null, taskIds: [name] })
    return linked
  })
  file(join(nested, '.git/gk/config'), 'keep')
  owners.repositories.push(project, ...missing)
  const git = (args, cwd) => {
    const listing = gitRun(args, cwd)
    if (args[0] !== 'worktree' || !roots.includes(cwd)) return listing
    // Present the alternate spelling of the first record and the enumerated
    // directory spellings of the other records, preserving real Git fields.
    return listing.replaceAll(alternate + '-worktrees/', project + '-worktrees/').replace(project, alternate)
  }
  const blocked = await pressureRun(false, { git })
  expect(blocked.incomplete).toBe(true)
  expect(domain(blocked).pressure).toMatchObject({ reason: 'ordinary-incomplete', deleted: 0 })
  expect(existsSync(cache)).toBe(true)
  // With no pressure, verified ordinary cleanup stays isolated from the unrelated discovery error.
  const healthy = { git, statfs: () => volume(25) }
  const preview = await pressureRun(true, healthy)
  const errors = domain(preview).discoveryErrors.map(row => row.name)
  const count = paths => errors.filter(name => paths.includes(name)).length
  expect({ total: errors.length, pointers: count(trees), mains: count(roots), missing: count(missing), nested: count([nested]) })
    .toEqual({ total: 1, pointers: 0, mains: 0, missing: 0, nested: 1 })
  expect(preview.scan.exclusions['missing-repository']).toBe(3)
  expect(domain(preview)).toMatchObject({ cacheOnly: true, matchedCasePairs: 59, planned: [cache], deleted: [], pressure: { considered: 0 } })
  expect(existsSync(cache)).toBe(true)
  const report = await pressureRun(false, healthy)
  expect(report.incomplete).toBe(true)
  expect(deleted(report)).toEqual([cache])
  expect(removal(report)).toMatchObject({ planned: [], deleted: [] })
  expect(trees.every(dir => readFileSync(join(dir, 'source.txt'), 'utf8') === 'keep')).toBe(true)
  expect(sh(project, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(54)
  expect(readFileSync(join(nested, '.git/gk/config'), 'utf8')).toBe('keep')
  expect(existsSync(join(data, 'artifact-retention/worktree-caches-last-run.json'))).toBe(false)
  expect(existsSync(cache)).toBe(false)
  expect(deleted(await pressureRun(false, { git }))).toEqual([])
  inputs.rebuild()
  expect(inputs.status()).toBe('')
}, 60000)

import { gzipSync } from 'node:zlib'
import { proveDevelopmentPacks } from '../bin/webpack-packs.mjs'

function developmentFiles(payload) {
  const raw = webpackFixtureFiles(payload)
  return { '0.pack.gz': gzipSync(raw['0.pack']), 'index.pack.gz': gzipSync(raw['index.pack']) }
}

function developmentCompiler(path, name = 'client-development', payload) {
  const target = join(path, '.next/cache/webpack', name)
  for (const [fileName, bytes] of Object.entries(developmentFiles(payload))) file(join(target, fileName), bytes)
  return target
}

function developmentManifest(path, command = 'next dev') {
  const packagePath = join(path, 'package.json')
  const manifest = JSON.parse(readFileSync(packagePath, 'utf8'))
  manifest.scripts.dev = command
  file(packagePath, JSON.stringify(manifest))
}

function inspectDevelopment(files, budget) {
  const entries = new Map([['', { type: 'dir' }]])
  for (const [name, file] of Object.entries(files)) entries.set(name, { type: 'file', nlink: 1n, size: file.length })
  return proveDevelopmentPacks({
    entries, budget, current: () => true, requireProof: ok => { if (!ok) throw new Error('retained') },
    *open(name) {
      const bytes = files[name]
      for (let start = 0; start < bytes.length; start += 7) yield bytes.subarray(start, start + 7)
    }
  })
}

it('accepts a complete current development index and an older index referencing a valid subset', async () => {
  const files = developmentFiles(), raw = webpackFixtureFiles()
  const extra = webpackFixturePack(Buffer.alloc(84_000), Buffer.from('end'))
  files['index.pack.gz.old'] = files['index.pack.gz']
  files['12.pack.gz'] = gzipSync(extra)
  files['index.pack.gz'] = gzipSync(webpackFixturePack(webpackFixtureMarker, { stem: '12', size: extra.length },
    Buffer.alloc(65_440), { stem: '0', size: raw['0.pack'].length }))
  await inspectDevelopment(files)
})

it.each([
  ['missing sibling', f => { delete f['0.pack.gz'] }],
  ['unreferenced sibling', f => { f['1.pack.gz'] = f['0.pack.gz'] }],
  ['extra file', f => { f['settings.json'] = Buffer.from('{}') }],
  ['old index missing sibling', f => { f['index.pack.gz.old'] = gzipSync(webpackFixturePack(webpackFixtureMarker, { stem: '4', size: 19 })) }],
  ['old index wrong size', f => { f['index.pack.gz.old'] = gzipSync(webpackFixturePack(webpackFixtureMarker, { stem: '0', size: 79_846_994 })) }],
  ['compressed size', f => { f['index.pack.gz'] = gzipSync(webpackFixturePack(webpackFixtureMarker, { stem: '0', size: f['0.pack.gz'].length })) }],
  ['damaged CRC', f => { f['0.pack.gz'][f['0.pack.gz'].length - 8] ^= 1 }],
  ['old CRC', f => { f['index.pack.gz.old'] = Buffer.from(f['index.pack.gz']); f['index.pack.gz.old'][f['index.pack.gz.old'].length - 8] ^= 1 }],
  ['missing trailer', f => { f['0.pack.gz'] = f['0.pack.gz'].subarray(0, -8) }],
  ['trailing garbage', f => { f['0.pack.gz'] = Buffer.concat([f['0.pack.gz'], Buffer.alloc(1)]) }],
  ['concatenated member', f => { f['0.pack.gz'] = Buffer.concat([gzipSync(Buffer.alloc(0)), f['0.pack.gz']]) }],
  ['unknown header', f => { f['0.pack.gz'][3] = 4 }],
  ['compressed limit', () => {}, 50],
  ['expansion limit', f => Object.assign(f, developmentFiles(Buffer.alloc(2 ** 20))), 2048],
  ['split secret', f => Object.assign(f, developmentFiles(Buffer.concat([Buffer.alloc(65536 - 16), Buffer.from(':_authToken=fixture')])))],
  ['truncated pack', f => { f['0.pack.gz'] = gzipSync(Buffer.alloc(1)) }]
])('rejects compressed development packs with %s', async (_name, mutate, budget) => {
  const files = developmentFiles()
  mutate(files)
  await expect(inspectDevelopment(files, budget)).rejects.toThrow()
})

function developmentPolicy(mode = 'cache-only') {
  const path = join(data, 'artifact-retention/worktree-caches.policy')
  file(path, mode)
  chmodSync(path, 0o600)
  return path
}

it.each([
  ['valid', '  next dev  '], ['missing lock'], ['tracked pack'], ['recent'], ['active'],
  ['argument', 'next dev --turbo'], ['environment', 'MODE=x next dev'], ['wrapper', 'npm run serve'],
  ['extra command', 'next dev && exit'], ['too young for ordinary retention']
])('requires a tracked, clean and idle development project (%s)', async (kind, command) => {
  const { path, owner } = mergedTree('example', kind === 'too young for ordinary retention' ? 13 : 25, [])
  const target = developmentCompiler(path)
  const server = developmentCompiler(path, 'server-development')
  file(join(server, 'index.pack.gz.old'), gzipSync(webpackFixturePack(webpackFixtureMarker, { stem: '0', size: 79_846_994 })))
  const settings = join(path, '.next/cache/next-devtools-config.json')
  file(settings, '{}')
  developmentManifest(path, command)
  if (kind === 'missing lock') unlinkSync(join(path, 'package-lock.json'))
  if (kind === 'active') owner.state = 'active'
  if (kind === 'tracked pack') sh(path, 'add', '-f', join(target, '0.pack.gz'))
  sh(path, 'add', '-u')
  sh(path, 'commit', '-qm', 'Development project')
  idle(path, adminOf(path))
  if (kind === 'recent') age(join(target, '0.pack.gz'), 1)
  developmentPolicy()
  const report = kind === 'too young for ordinary retention' ? await pressureRun() : await runReal()
  expect(deleted(report)).toEqual(kind === 'valid' ? [target] : [])
  expect(existsSync(target)).toBe(kind !== 'valid')
  expect(existsSync(join(server, 'index.pack.gz.old'))).toBe(true)
  expect(readFileSync(settings, 'utf8')).toBe('{}')
  expect(existsSync(join(path, 'package.json'))).toBe(true)
}, 20_000)

it.each(['replaced', 'disabled', 'expired'])('stops when a development proof is %s during streaming', async kind => {
  const { path } = mergedTree('development', 25, [])
  const target = developmentCompiler(path, 'edge-server-development', Buffer.from('ordinary'))
  const pack = join(target, '0.pack.gz')
  developmentManifest(path)
  sh(path, 'add', '.')
  sh(path, 'commit', '-qm', 'Development project')
  idle(path, adminOf(path))
  developmentPolicy()
  const read = fs.readSync, size = lstatSync(pack).size
  let now = NOW, replaced = false
  const spy = vi.spyOn(fs, 'readSync').mockImplementation((...args) => {
    const n = read(...args)
    if (!replaced && n === size && args[1][0] === 0x1f && args[1][1] === 0x8b) {
      replaced = true
      if (kind === 'disabled') file(join(data, 'artifact-retention/worktree-caches.disabled'))
      if (kind === 'expired') now += WORKTREE_CACHES.runBudgetMs
      if (kind === 'replaced') {
        renameSync(pack, join(home, 'original'))
        file(pack, 'replacement')
      }
    }
    return n
  })
  syncBuiltinESMExports()
  try {
    const report = await runReal({}, { now: () => now })
    expect(replaced).toBe(true)
    expect(deleted(report)).toEqual([])
    expect(existsSync(join(target, 'index.pack.gz'))).toBe(true)
    if (kind === 'replaced') expect(readFileSync(pack, 'utf8')).toBe('replacement')
    else expect(report.incomplete).toBe(true)
  } finally { spy.mockRestore(); syncBuiltinESMExports() }
}, 20_000)

function caseInventory() {
  const [cache] = rankedTrees(), path = dirname(cache)
  const alias = join(dirname(path), 'Tree-0')
  const primary = owners.repositories[0], admin = adminOf(path)
  const back = join(admin, 'gitdir'), pointer = join(path, '.git')
  file(join(path, 'uv.lock'), 'version = 1\n')
  sh(path, 'add', 'uv.lock'); sh(path, 'commit', '-qm', 'Frozen project')
  owners.owned[0].finishedAt = NOW - 8 * DAY
  const listing = gitRun(['worktree', 'list', '--porcelain', '-z'], primary)
  file(back, join(alias, '.git') + '\n')
  idle(path, primary)
  const git = (args, cwd) => args[0] === 'worktree' && cwd === primary ? listing : gitRun(args, cwd)
  return { path, alias, primary, admin, pointer, back, cache, git, listing }
}

it.each(['dev', 'ino', 'native', 'multi-link', 'symlink-dotdot', 'permission', 'different checkout', 'unicode'])(
  'retains when case evidence fails on %s', async kind => {
    const { alias, pointer, back, git, cache, path } = caseInventory()
    const alternate = join(alias, '.git')
    if (kind === 'multi-link') createGuardLink(pointer, join(home, 'copy'))
    if (kind === 'symlink-dotdot') {
      const link = join(dirname(path), 'jump')
      symlinkSync(path, link)
      file(back, link + '/../Tree-0/.git\n')
    }
    if (kind === 'different checkout') file(back, join(home, 'real-repo/.git') + '\n')
    if (kind === 'unicode') file(back, pointer.replace('tree-0', 'trée-0') + '\n')
    const stat = fs.lstatSync, native = fs.realpathSync.native
    let observed = false
    const probe = vi.spyOn(fs, 'lstatSync').mockImplementation((name, options) => {
      const result = stat(name, options)
      if (name === alternate && options?.bigint) {
        observed = true
        if (kind === 'dev' || kind === 'ino') result[kind] += 1n
        if (kind === 'permission') throw Object.assign(new Error('Denied'), { code: 'EACCES' })
      }
      return result
    })
    const physical = vi.spyOn(fs.realpathSync, 'native').mockImplementation(name =>
      name === alternate && kind === 'native' ? name : native(name))
    syncBuiltinESMExports()
    try {
      const report = await pressureRun(false, { git })
      if (['dev', 'ino', 'permission', 'native'].includes(kind) && existsSync(alias)) expect(observed).toBe(true)
      expect(report.incomplete).toBe(true)
      expect(deleted(report)).toEqual([])
      expect(existsSync(cache)).toBe(true)
      expect(existsSync(pointer)).toBe(true)
    } finally {
      physical.mockRestore(); probe.mockRestore(); syncBuiltinESMExports()
    }
  })

it.each(['duplicate', 'missing path', 'different common'])(
  'allows independent idle checkouts on a bounded %s registration', async (kind, context) => {
    const { path, alias, primary, cache, git, listing } = caseInventory()
    if (!existsSync(alias)) return context.skip()
    const other = join(home, 'orchard')
    mkdirSync(other)
    sh(other, 'init', '-q')
    file(join(other, '.gitignore'), '.mypy_cache/\n')
    file(join(other, 'pyproject.toml'), pythonFixture)
    file(join(other, 'uv.lock'), 'version = 1\n')
    file(join(other, 'src/a.py'), 'x = 1\n')
    sh(other, 'add', '.'); sh(other, 'commit', '-qm', 'Frozen inputs')
    owners.repositories.push(other)
    const [early, unowned, ordinary] = [13, 48, 30].map(hours => {
      const name = 'task-' + hours, tree = join(other + '-worktrees', name)
      sh(other, 'worktree', 'add', '-qb', name, tree)
      if (hours !== 48) owners.owned.push({ path: tree, state: 'finished', finishedAt: NOW - hours * HOUR, taskIds: [name] })
      const target = mypyFixture(tree)
      age(tree, hours); age(adminOf(tree), hours)
      return target
    })
    const record = listing.slice(listing.indexOf('worktree ' + path))
    for (const dryRun of [true, false]) {
      const report = await pressureRun(dryRun, { git(args, cwd) {
        const raw = git(args, cwd)
        if (args[0] !== 'worktree') return raw
        if (cwd === primary && kind === 'duplicate') return raw + record.replace(path, alias)
        if (cwd === primary && kind === 'missing path') return raw.replace(path, join(home, 'absent', 'tree-0'))
        if (cwd === other && kind === 'different common') return raw + record
        return raw
      } })
      expect(report.incomplete).toBe(true)
      expect(report.scan.blockers.discovery).toBeGreaterThan(0)
      expect(domain(report).discoveryErrors.length).toBeGreaterThan(0)
      expect(domain(report)).toMatchObject({ cacheOnly: true, pressure: { considered: 0, planned: 0, deleted: 0, reason: 'ordinary-incomplete' } })
      const eligible = [ordinary, unowned].sort()
      expect(domain(report).planned.sort()).toEqual(dryRun ? eligible : [])
      expect(deleted(report)).toEqual(dryRun ? [] : eligible)
      for (const target of eligible) expect(existsSync(target)).toBe(dryRun)
      expect([cache, early].every(target => existsSync(target))).toBe(true)
      expect(removal(report)).toMatchObject({ planned: [], deleted: [] })
    }
  }, 30000)

it.each(['back', 'common', 'listed', 'active owner', 'registered symlink', 'ordinary dot git',
  'pointer replaced', 'added missing root', 'refresh'])(
  'preserves registration and rechecks case evidence for %s', async (kind, context) => {
    const { path, alias, primary, admin, back, cache, git, listing } = caseInventory()
    if (!existsSync(alias)) return context.skip()
    const absent = join(home, 'missing-holder')
    if (kind === 'registered symlink') symlinkSync(path, join(home, 'linked-alias'))
    if (kind === 'common') file(join(admin, 'commondir'), join(home, 'Real-repo/.git') + '\n')
    if (kind === 'active owner') owners.owned.push({ path: join(alias, 'src/unknown'), taskIds: ['live'], state: 'active', finishedAt: null })
    if (kind === 'added missing root') owners.repositories.push(absent)
    if (kind === 'refresh') owners.owned[0].finishedAt = NOW - 13 * HOUR
    const replace = () => {
      renameSync(back, join(home, 'saved'))
      file(back, join(alias, '.git') + '\n')
    }
    let changed = false
    const report = await pressureRun(false, {
      git(args, cwd) {
        const result = git(args, cwd)
        if (args[0] === 'worktree' && cwd === primary) {
          if (kind === 'listed') return listing.replace(path, alias)
          if (kind === 'registered symlink') return listing.replace(path, join(home, 'linked-alias'))
          if (kind === 'ordinary dot git') return listing.replace(primary, join(primary, '.git'))
        }
        if (cwd === path && !changed && args[0] === 'ls-files') {
          if (kind === 'pointer replaced') { replace(); changed = true }
          if (kind === 'added missing root') { mkdirSync(absent); changed = true }
        }
        return result
      },
      refreshOwners: async () => {
        if (kind === 'refresh') { replace(); changed = true }
        return { ...structuredClone(owners), generatedAt: NOW }
      }
    })
    const allowed = ['back', 'common', 'listed'].includes(kind)
    expect(domain(report).cacheOnly).toBe(true)
    const nativeTarget = name => join(realpathSync.native(dirname(name)), name.slice(dirname(name).length + 1))
    expect(deleted(report).map(nativeTarget)).toEqual(allowed ? [nativeTarget(cache)] : [])
    expect(existsSync(cache)).toBe(!allowed)
    expect(existsSync(path)).toBe(true)
    expect(removal(report)).toMatchObject({ planned: [], deleted: [] })
    if (['pointer replaced', 'added missing root', 'refresh'].includes(kind)) {
      expect(changed).toBe(true)
      expect(report.incomplete).toBe(true)
    }
  })

it.each([13, 30].flatMap(hours => ['added registration', 'redirected registration'].flatMap(kind =>
  [true, false].map(dryRun => [hours, kind, dryRun]))))(
  'stops at %i hours when the final process scan encounters a change (%s) (preview %s)', async (hours, kind, dryRun) => {
    const { path, cache } = restrictedTree(hours)
    const admin = adminOf(path), other = join(dirname(path), 'second')
    if (kind === 'redirected registration') sh(path, 'worktree', 'add', '-qb', 'second', other)
    const second = kind === 'added registration' ? join(dirname(admin), 'second') : adminOf(other)
    const before = snapshot(cache)
    let scans = 0, changed = false
    const report = await pressureRun(dryRun, { scan: async () => {
      // The early pass also scans immediately after its ownership refresh.
      if (++scans === (hours === 13 ? 3 : 2)) {
        if (kind === 'added registration') fs.cpSync(admin, second, { recursive: true })
        else copyFileSync(join(admin, 'gitdir'), join(second, 'gitdir'))
        changed = true
      }
      return { commands: [], openPaths: [] }
    } })
    expect(changed).toBe(true)
    expect(report.incomplete).toBe(true)
    expect(report.freedBytes).toBe(0)
    expect(domain(report).pressure.planned).toBe(0)
    for (const result of [domain(report), removal(report)]) {
      expect(result).toMatchObject({ planned: [], deleted: [], failed: [] })
    }
    expect(snapshot(cache)).toEqual(before)
  })

// Pinned, integrity-checked tarballs for the offline Apple Silicon fixture.
// Keep dependencies above the linked checkout so the compiler is the sole target.
function installDevelopmentFixture(path) {
  const pins = [
    ['next', '15.5.28', 'JjhLBBY1PNnuwPtcZ7t8yxVeJVYvD2Jyp633J+gRCNbzSt7N0E+xqCf6uQiff3+3qmUkwcF/ksfSsK1xsZ76Tw=='],
    ['@next/env', '15.5.28', 'xxW5EBI8fMPuVTPBW7LL980IRbuDXlbkUAwp9DDhtb4Lnich3nJ13uYpvrX4VE74hWPf6AvHHAMmGCidcHjbfg=='],
    ['@next/swc-darwin-arm64', '15.5.28', 'dPoQYXcfSIqx5o+TOXVXO7kONK5qbtNRDeiTfII0bT3puGIT6VF5e0QwmxNZfEZ5Zety5f3m9P/p4xqwfiLlPg=='],
    ['@swc/helpers', '0.5.15', 'JQ5TuMi45Owi4/BIMAJBoSQoOJu12oOk/gADqlcUL9JEdHB8vyjUSsxqeNXnmXHjYKMi2WcYtezGEEhqUI/E2g=='],
    ['caniuse-lite', '1.0.30001820', 'gfWD6MxqVCqAOwmODfZf7DchWvlrA+SRdNX7ceLfg3xRqe5ssjjpF7EgslC/0tiLiNTajdaNN/q8c/5u/7Gz8w=='],
    ['client-only', '0.0.1', 'IV3Ou0jSMzZrd3pZ48nLkT9DA7Ag1pnPzaiQhpW7c3RbcqqzvzzVu+L8gfqMp/8IM2MQtSiqaCxrrcfu8I8rMA=='],
    ['nanoid', '3.3.20', 'uKdg2G3GNCKQn9byYOpxbGqrT2fGO5KRt5J/8b3pok8rT6qxGWF6hxMyJiEYtAf+FVyYuD9hRaDqX5uPFYJ4ZQ=='],
    ['picocolors', '1.1.1', 'xceH2snhtb5M9liqDsmEw56le376mTZkEX/jEb/RxNFyegNul7eNslCXP9FDj/Lcu0X8KEyMceP2ntpaHrDEVA=='],
    ['postcss', '8.5.32', 'LJlKCCAUFKOuZxipUdYw1NzIITEsPcgyOG9LkvRJvuKj/bRzbuRY0ARXvL0pWGpsZvn8jku+LMep2eU0seHp8g=='],
    ['react', '19.1.0', 'FS+XFBNvn3GTAWq26joslQgWNoFu08F4kl0J4CgdNKADkdSGXQyTCnKteIAJy96Br6YbpEU1LSzV5dYtjMkMDg=='],
    ['react-dom', '19.1.0', 'Xs1hdnE+DyKgeHJeJznQmYMIBG3TKIHJJT95Q58nHLSrElKlGQqDTR2HQ9fx5CN/Gk6Vh/kupBTDLU11/nDk/g=='],
    ['scheduler', '0.26.0', 'NlHwttCI/l5gCPR3D1nNXtWABUmBwvZpEQiD4IXSbIDq8BzLIK/7Ir5gTFSGZDUu37K5cMNp0hFtzO38sC7gWA=='],
    ['source-map-js', '1.2.2', 'KGj/8Y43x35aZVDtt+J4mK1hoLGHULMYfSkODJNQjNDC3oW1PqPoxMwo0pLUsWM/UEGzON/NxeHywEfNXNP3Vw=='],
    ['styled-jsx', '5.1.6', 'qSVyDTeMotdvQYoHWLNGwRFJHC+i+ZvdBRYosOFgC+Wg1vx4frN2/RG/NA7SYqqvKNLf39P2LSRA2pu6n0XYZA=='],
    ['tslib', '2.8.1', 'oJFu94HQb+KVduSUQL7wnpmqnfmLsOA/nAh6b6EH0wCEoK0/mPeXU6c3wKDV83MkOuHPRHtSXKKU99IBazS/2w==']
  ]
  const manifest = { name: 'orchard', private: true, scripts: { dev: 'next dev' }, dependencies: Object.fromEntries(pins.map(([name, version]) => [name, version])) }
  const packages = { '': manifest }
  for (const [name, version, integrity] of pins) {
    const resolved = 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz'
    packages['node_modules/' + name] = { version, resolved, integrity: 'sha512-' + integrity }
  }
  for (const dir of [home, path]) {
    file(join(dir, 'package.json'), JSON.stringify(manifest))
    file(join(dir, 'package-lock.json'), JSON.stringify({ name: manifest.name, lockfileVersion: 3, packages }))
  }
  offlineTool('npm', ['ci', '--ignore-scripts', '--offline', '--no-fund', '--no-audit'], { cwd: home, timeout: 30_000 })
  file(join(path, 'pages/index.js'), 'export default function Page() { return <main>Orchard fixture</main> }')
  // Next checks npm for newer versions during startup, even with telemetry off.
  file(join(path, 'next.config.js'), `
    const local = global.fetch
    global.fetch = (url, options) => String(url).startsWith('https://registry.npmjs.org/')
      ? Promise.resolve(new Response(null, { status: 503 })) : local(url, options)
    module.exports = {}
  `)
  sh(path, 'add', '.')
  sh(path, 'commit', '-qm', 'Offline development fixture')
}

async function requestDevelopmentPage(path, target) {
  const child = spawn(process.execPath, [join(home, 'node_modules/next/dist/bin/next'), 'dev', '-H', '127.0.0.1', '-p', '0'], {
    cwd: path, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', NODE_ENV: 'development',
      NEXT_TELEMETRY_DISABLED: '1', NEXT_IGNORE_INCORRECT_LOCKFILE: '1', NEXT_DISABLE_SWC_WASM: '1', NO_COLOR: '1' }
  })
  let output = '', done = false
  const closed = new Promise(resolve => child.once('close', () => { done = true; resolve() }))
  const collect = chunk => { output = (output + chunk).slice(-8192) }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const waitFor = async condition => {
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline && !done) {
      if (condition()) return
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Next development fixture failed: ' + output)
  }
  try {
    const local = /http:\/\/127\.0\.0\.1:[1-9]\d+/
    await waitFor(() => local.test(output) && /Ready in/.test(output))
    const response = await fetch(output.match(local)[0], { signal: AbortSignal.timeout(20_000) })
    expect(response.status, output).toBe(200)
    expect(await response.text()).toContain('Orchard fixture')
    await waitFor(() => existsSync(join(target, 'index.pack.gz')))
  } finally {
    if (!done) child.kill('SIGTERM')
    await closed
  }
}

it('serves the same local page and regenerates a proven development compiler after cleanup', async () => {
  const { path } = mergedTree('orchard', 25, [])
  installDevelopmentFixture(path)
  developmentPolicy()
  const target = join(path, '.next/cache/webpack/client-development')
  for (let pass = 0; pass < 2; pass++) {
    await requestDevelopmentPage(path, target)
    idle(path, adminOf(path))
    const preview = await runReal({ dryRun: true })
    expect(domain(preview).planned, JSON.stringify(domain(preview).kept)).toContain(target)
    expect(existsSync(join(target, 'index.pack.gz'))).toBe(true)
    if (pass === 0) {
      expect(deleted(await runReal())).toContain(target)
      expect(existsSync(target)).toBe(false)
    }
  }
}, 200_000)

it.each(['sibling', 'through alias', 'same name', 'nested worktrees', 'late sibling'])(
  'protects a related registered tree across three missing roots and a bounded failure via %s', async (kind, context) => {
    const { path, alias, primary, cache, git } = caseInventory()
    if (!existsSync(alias)) return context.skip()
    const nested = join(primary, 'legacy')
    file(join(nested, '.git/gk/config'), 'preserved')
    const holder = join(home, 'holder'), alternate = join(home, 'holder-link')
    mkdirSync(holder)
    symlinkSync(holder, alternate)
    const missing = [join(home, 'absent'), join(alternate, 'gone'), join(primary, '.worktrees', kind === 'same name' ? 'TREE-0' : 'other')]
    owners.repositories.push(...missing)
    if (kind === 'sibling') symlinkSync(dirname(path), missing[0] + '-worktrees')
    if (kind === 'through alias') symlinkSync(dirname(path), join(holder, 'gone-worktrees'))
    if (kind === 'nested worktrees') symlinkSync(dirname(path), join(nested, '.worktrees'))
    let changed = false
    const report = await pressureRun(false, { git(args, cwd) {
      const result = git(args, cwd)
      if (kind === 'late sibling' && !changed && args[0] === 'ls-files' && cwd === path) {
        symlinkSync(dirname(path), missing[0] + '-worktrees')
        changed = true
      }
      return result
    } })
    expect(domain(report).discoveryErrors.map(row => row.name).sort()).toEqual([nested])
    expect(report.scan.exclusions['missing-repository']).toBe(3)
    expect(domain(report).pressure.considered).toBe(0)
    expect(report.incomplete).toBe(true)
    expect(deleted(report)).toEqual([])
    expect(existsSync(cache)).toBe(true)
    expect(readFileSync(join(nested, '.git/gk/config'), 'utf8')).toBe('preserved')
    if (kind === 'late sibling') expect(changed).toBe(true)
  })

function restrictedTree(hours = 24) {
  const [cache] = rankedTrees(), path = dirname(cache)
  file(join(path, 'uv.lock'), 'version = 1\n')
  sh(path, 'add', 'uv.lock'); sh(path, 'commit', '-qm', 'Frozen inputs')
  idle(path, adminOf(path))
  owners.owned[0].finishedAt = NOW - hours * HOUR
  return { path, cache, policy: developmentPolicy() }
}

it.each([
  [11, false, false, false], [12, false, true, true], [24, false, true, false],
  [47, true, false, false], [48, true, true, false], [168, false, true, false]
])('limits cache-only retention at %i hours (unowned %s)', async (hours, unowned, eligible, early) => {
  const { path, cache } = restrictedTree(hours)
  if (unowned) { owners.owned = []; age(cache, hours) }
  for (const dryRun of [true, false]) {
    const report = await pressureRun(dryRun)
    expect(report.error).toBeUndefined()
    expect(domain(report).cacheOnly).toBe(true)
    expect(dryRun ? domain(report).planned : deleted(report)).toEqual(eligible ? [cache] : [])
    expect(domain(report).pressure.planned).toBe(Number(early))
    expect(removal(report)).toMatchObject({ plannedCount: 0, deletedCount: 0 })
    expect(existsSync(cache)).toBe(dryRun || !eligible)
    expect(existsSync(join(path, 'src/a.py'))).toBe(true)
  }
})

it.each([24, 168])('does not plan a restorable checkout at %i hours under host protection', async hours => {
  const { path } = mergedTree('restorable', hours, [])
  developmentPolicy()
  for (const dryRun of [true, false]) {
    const report = await pressureRun(dryRun)
    expect(report.incomplete).toBe(false)
    expect(removal(report)).toMatchObject({ plannedCount: 0, deletedCount: 0, merged: { considered: 0 } })
    expect(existsSync(join(path, '.git'))).toBe(true)
  }
})

it.each(['replace policy', 'remove policy', 'add policy', 'in use', 'dirty', 'locked'])(
  'retains the cache on a last-minute change (%s)', async kind => {
    const { path, cache, policy } = restrictedTree()
    if (kind === 'add policy') unlinkSync(policy)
    let scans = 0
    const report = await runReal({}, { scan: async () => {
      scans++
      if (scans === 1 && kind === 'add policy') developmentPolicy('preview')
      if (scans === 2) {
        if (kind === 'replace policy') { renameSync(policy, policy + '.prior'); developmentPolicy() }
        if (kind === 'remove policy') unlinkSync(policy)
        if (kind === 'locked') file(join(adminOf(path), 'locked'))
        if (kind === 'dirty') file(join(path, 'src/a.py'), 'edited')
      }
      return { commands: [], openPaths: scans === 2 && kind === 'in use' ? [join(path, 'src/a.py')] : [] }
    } })
    if (kind.includes('policy')) expect(report.incomplete).toBe(true)
    else expect(scans).toBeGreaterThanOrEqual(2)
    expect(deleted(report)).toEqual([])
    expect(existsSync(cache)).toBe(true)
  }
)

it('rejects unproven, repeated and whole-worktree plans before report truncation', async () => {
  const { path, cache } = restrictedTree()
  const report = await runReal({ dryRun: true })
  const actions = new Set([cache])
  expect(domain(report).planned).toEqual([cache])
  auditCacheActions(report, actions)
  for (const extra of [join(path, '.env'), cache, path]) {
    const changed = structuredClone(report)
    if (extra === path) removal(changed).planned.push(extra)
    else domain(changed).planned.push(extra)
    expect(() => auditCacheActions(changed, actions)).toThrow()
  }
})

it.each([
  ['pressure', () => restrictedTree(13)],
  ['cache-only', () => restrictedTree(24)],
  ['ordinary', () => {
    const { path } = mergedTree('ordinary', 25, [])
    const cache = join(path, '.next')
    file(join(cache, 'cache/a.pack'))
    file(join(cache, 'cache/b.pack'))
    file(join(cache, 'server/pages.js'))
    idle(path, adminOf(path))
    return { path, cache }
  }]
].flatMap(([mode, setup]) => ['idle', 'busy', 'lost scan', 'new file'].map(kind => [mode, kind, setup])))(
  'renews the process scan during a long deletion in %s mode (%s)', async (mode, kind, setup) => {
    const { path, cache } = setup()
    const personal = mode === 'ordinary' ? join(cache, 'server/personal') : join(cache, 'personal')
    let now = NOW, removed = 0, bytes = 0
    const run = mode === 'ordinary' ? injected => runReal({}, injected) : injected => pressureRun(false, injected)
    const report = await run({
      now: () => now,
      scan: async () => {
        if (removed && kind === 'lost scan') throw new Error('offline')
        if (removed && kind === 'new file') file(personal)
        return { commands: [], openPaths: removed && kind === 'busy' ? [path] : [] }
      },
      unlink: file => {
        bytes += lstatSync(file).blocks * 512
        unlinkSync(file)
        if (++removed === 1) now += WORKTREE_CACHES.scanMaxAgeMs / 2
      }
    })
    expect(report.freedBytes).toBe(bytes)
    expect(deleted(report)).toEqual(kind === 'idle' ? [cache] : [])
    expect(existsSync(cache)).toBe(kind !== 'idle')
    if (kind !== 'idle') {
      expect(removed).toBe(1)
      expect(report.incomplete).toBe(true)
    }
    if (kind === 'new file') expect(existsSync(personal)).toBe(true)
  })

it.each([13, 24].flatMap(hours => ['interruption', 'replaced pointer', 'new owner alias'].map(kind => [hours, kind])))(
  'rechecks an interrupted cache and counts each removed file only once at %i hours (%s)', async (hours, kind) => {
    const { path, cache } = restrictedTree(hours)
    file(join(cache, '3.12/b.meta.json'), JSON.stringify({ id: 'b', version_id: '1.19.1', hash: 'abc', dependencies: [] }))
    idle(path)
    const pointer = join(adminOf(path), 'gitdir'), backup = join(home, 'original-pointer')
    const alias = join(home, 'absent')
    if (kind === 'new owner alias') {
      owners.owned.push({ path: join(alias, 'src'), state: 'active', finishedAt: null, taskIds: ['live'] })
    }
    const files = ['3.12/a.meta.json', '3.12/b.meta.json', 'CACHEDIR.TAG'].map(name => join(cache, name))
    const allocated = name => lstatSync(name).blocks * 512
    const total = files.reduce((bytes, name) => bytes + allocated(name), 0)
    const removed = []
    let bytes = 0
    const first = await pressureRun(false, { unlink: name => {
      if (kind === 'interruption' && removed.length) throw new Error('interrupted')
      bytes += allocated(name)
      unlinkSync(name)
      removed.push(name)
      if (removed.length !== 1) return
      if (kind === 'replaced pointer') {
        renameSync(pointer, backup)
        copyFileSync(backup, pointer)
      }
      if (kind === 'new owner alias') symlinkSync(path, alias)
    } })
    expect(first.incomplete).toBe(true)
    expect(domain(first).failedCount).toBe(1)
    expect(removed).toHaveLength(1)
    expect(files.filter(name => !existsSync(name))).toEqual(removed)
    expect(first.freedBytes).toBe(bytes)
    if (hours === 13) expect(domain(first).pressure).toMatchObject({ deleted: 0, failed: 1, allocatedBytes: bytes })
    expect(deleted(first)).toEqual([])
    if (kind === 'new owner alias') unlinkSync(alias)
    if (kind === 'replaced pointer') renameSync(backup, pointer)
    idle(path, adminOf(path))
    const retry = await pressureRun()
    expect(deleted(retry)).toEqual([cache])
    expect(retry.freedBytes).toBe(total - bytes)
    expect((await pressureRun()).freedBytes).toBe(0)
    expect(existsSync(path)).toBe(true)
  })

it('rotates the eight development checks without advancing a deferred round', async () => {
  const targets = []
  for (let index = 0; index < 3; index++) {
    const { path } = mergedTree('preview-' + index, 25, [])
    developmentManifest(path)
    sh(path, 'add', '-u'); sh(path, 'commit', '-qm', 'Development project')
    for (const name of ['client', 'server', 'edge-server']) targets.push(developmentCompiler(path, name + '-development'))
    idle(path, adminOf(path))
  }
  developmentPolicy('preview')
  const seen = new Set()
  for (const now of [NOW, NOW + 1800000]) {
    owners.generatedAt = now - 1
    const report = await runReal({ dryRun: true }, { now: () => now })
    expect(report.incomplete).toBe(true)
    expect(domain(report)).toMatchObject({ deferred: 1, plannedCount: 8 })
    for (const path of domain(report).planned) seen.add(path)
  }
  expect(seen).toEqual(new Set(targets))
}, 30000)

it.each(['hard link', 'oversize', 'directory', 'public', 'unreadable', 'invalid marker', 'disabled'])(
  'blocks both passes before scanning an unsafe host policy (%s)', async kind => {
    const policy = developmentPolicy()
    if (kind === 'hard link') createGuardLink(policy, join(home, 'policy-alias'))
    if (kind === 'oversize') file(policy, 'x'.repeat(33))
    if (kind === 'directory') { unlinkSync(policy); mkdirSync(policy) }
    if (kind === 'public') chmodSync(policy, 0o644)
    if (kind === 'unreadable') chmodSync(policy, 0)
    if (kind === 'invalid marker') { file(policy + '-required', '1'); chmodSync(policy + '-required', 0o600) }
    if (kind === 'disabled') file(join(dirname(policy), 'worktree-caches.disabled'), '')
    for (const dryRun of [true, false]) {
      const report = await pressureRun(dryRun)
      expect(report.disabled).toBe(true)
      expect(deps.scan).not.toHaveBeenCalled()
      expect(existsSync(policy)).toBe(true)
    }
  }
)

it.each([12, 24])('revalidates a policy at guarded removal after %i hours', async hours => {
  const { cache, policy } = restrictedTree(hours)
  const removeEntry = vi.fn((path, unlink, guard) => {
    renameSync(policy, policy + '.saved')
    developmentPolicy('preview')
    return removeInspected(path, unlink, guard)
  })
  const report = await pressureRun(false, { removeEntry })
  expect(removeEntry).toHaveBeenCalledTimes(1)
  expect(report.incomplete).toBe(true)
  expect(report.freedBytes).toBe(0)
  expect(deleted(report)).toEqual([])
  expect(existsSync(join(cache, '3.12/a.meta.json'))).toBe(true)
})

function runWindows(path, repository, hours = 30) {
  const born = Number(lstatSync(adminOf(path), { bigint: true }).birthtimeMs)
  owners.runs = { complete: true, from: null, marginMs: 120000,
    tasks: { first: { state: 'finished', finishedAt: NOW - hours * HOUR, repositories: [repository] } },
    windows: [{ taskId: 'first', startedAt: born + 120000, endedAt: born + 120001 }] }
  return born
}

it.each([
  ['direct', [{ state: 'active' }], 48],
  ['inferred', [{ state: 'active', source: 'run-window', finishedAt: null }], 30],
  ['overlapping', [{ state: 'active', source: 'run-window', taskIds: ['one', 'two'], finishedAt: NOW - HOUR }], 50],
  ['co-owned', [{ state: 'active' }, { state: 'finished', finishedAt: NOW - DAY }], 192]
])('never releases an open %s task even with legacy pressure hints', (_, owners, hours) => {
  expect(classifyWorktree({ owners, activityAt: NOW - hours * HOUR, now: NOW, dormant: true, release: true }))
    .toMatchObject({ qualifies: false, reason: 'task-active' })
})

it.each(['idle 23 hours', 'below pressure', 'without pressure check', 'pressure disabled', 'in use',
  'credentials', 'backup file', 'recent write', 'co-owner'])(
  'keeps a rebuildable cache belonging to an active task (%s)', async kind => {
    const { path, realRepo } = pressureTree('working', 'node_modules/\n')
    const { status } = localFixture(path, 'node_modules')
    const cache = join(path, 'node_modules'), pkg = join(cache, 'orchard')
    const active = { state: 'active', finishedAt: null }
    if (kind === 'co-owner') owners.owned.push({ ...active, path, taskIds: ['second'], activeTaskIds: ['second'] })
    else Object.assign(owners.owned[0], active, { activeTaskIds: owners.owned[0].taskIds })
    if (kind === 'credentials') file(join(pkg, '.ssh/id_rsa'), 'local change')
    if (kind === 'backup file') file(join(pkg, 'archive.backup'), 'local change')
    const hours = kind === 'idle 23 hours' ? 23 : 192
    age(path, hours); age(realRepo, hours)
    if (kind === 'recent write') age(join(pkg, 'index.js'), 1)
    if (kind === 'cache only') developmentPolicy()
    if (kind === 'pressure disabled') file(join(data, 'artifact-retention/worktree-pressure.disabled'), '')
    const injected = { scan: async () => ({ commands: [], openPaths: kind === 'in use' ? [path] : [] }) }
    if (kind === 'below pressure') injected.statfs = () => volume(50)
    const before = snapshot(path)
    for (const preview of [true, false]) {
      const report = kind === 'without pressure check' ? await runReal({ dryRun: preview }, injected) : await pressureRun(preview, injected)
      expect(recordFor(report, path)).toMatchObject({ owner: 'active', decision: 'kept' })
      expect(domain(report).planned).toEqual([])
      expect(deleted(report)).toEqual([])
      expect(snapshot(path)).toEqual(before)
      expect(existsSync(adminOf(path))).toBe(true)
      expect(status()).toBe('')
    }
  }, 60000)

// Part 3 of the dormant-task rule: an open task's checkout idle for a day
// gives up its ignored, rebuildable cache under pressure; the checkout,
// its source and Git state stay.
it.each(['direct', 'inferred', 'starts during refresh', 'in use'])('keeps an idle dependency tree with a live run (%s)', async kind => {
  const { path, realRepo } = pressureTree('working', 'node_modules/\n')
  localFixture(path, 'node_modules')
  age(path, 72); age(realRepo, 72)
  runWindows(path, realRepo)
  Object.assign(owners.runs.tasks.first, { state: 'active', finishedAt: null })
  if (kind === 'inferred') owners.owned = []
  else Object.assign(owners.owned[0], { state: 'active', taskIds: ['first'], finishedAt: null,
    ...(kind === 'in use' ? { inUseTaskIds: ['first'] } : { activeTaskIds: ['first'] }) })
  if (['direct', 'inferred'].includes(kind)) owners.runs.windows[0].endedAt = null
  const report = await pressureRun(false, { runWindowMaxMs: WORKTREE_CACHES.runWindowMaxMs, refreshOwners: async () => {
    const next = { ...structuredClone(owners), generatedAt: NOW }
    if (kind === 'starts during refresh') next.runs.windows[0].endedAt = null
    return next
  } })
  expect(deleted(report)).toEqual([])
  expect(existsSync(join(path, 'node_modules'))).toBe(true)
}, 60000)

it.each(['declared', 'idle 25 hours', 'cache only', 'inferred', 'bytecode queue'])(
  'reclaims the ignored cache of an active task idle over a day under pressure (%s)', async kind => {
    const { path, realRepo } = pressureTree('working', 'node_modules/\n__pycache__/\n')
    const { status, rebuild } = localFixture(path, 'node_modules')
    const cache = join(path, 'node_modules')
    const active = { state: 'active', finishedAt: null }
    if (kind === 'inferred') {
      owners.owned = []
      runWindows(path, realRepo)
      Object.assign(owners.runs.tasks.first, active)
    } else Object.assign(owners.owned[0], active, { activeTaskIds: owners.owned[0].taskIds })
    const bytecode = kind === 'bytecode queue' ? Array.from({ length: 9 }, (_, i) =>
      join(path, 'src', 'pkg-' + i, '__pycache__', 'unknown.pyc')) : []
    for (const target of bytecode) file(target, 'unverified')
    const hours = kind === 'idle 25 hours' ? 25 : 192
    age(path, hours); age(realRepo, hours)
    if (kind === 'cache only') developmentPolicy()
    const source = snapshot(join(path, 'src'))
    expect(domain(await pressureRun(true)).planned).toEqual([cache])
    expect(existsSync(cache)).toBe(true)
    const report = await pressureRun(false, bytecode.length ? { statfs: () => volume(existsSync(cache) ? 10 : 25) } : {})
    if (bytecode.length) {
      expect(report.scan.queued).toBe(10)
      expect(domain(report).pressure).toMatchObject({ considered: 1, reason: 'relief' })
      expect(bytecode.every(existsSync)).toBe(true)
    }
    // A checkout an open run only overlapped is held as unattributed, and
    // gives up its ignored cache under the same idle rule.
    expect(recordFor(report, path)).toMatchObject(kind === 'inferred'
      ? { owner: 'unattributed', reason: 'pressure', dormant: true, candidateTaskIds: ['first'], taskIds: [] }
      : { owner: 'active', reason: 'pressure', dormant: true, activeTaskIds: ['working'] })
    expect(recordFor(report, path).activeTaskIds).toEqual(kind === 'inferred' ? undefined : ['working'])
    expect(deleted(report)).toEqual([cache])
    expect(report.freedBytes).toBeGreaterThan(0)
    expect(existsSync(path)).toBe(true)
    expect(existsSync(adminOf(path))).toBe(true)
    expect(snapshot(join(path, 'src'))).toEqual(source)
    expect(status()).toBe('')
    rebuild()
  }, 60000)

const overlappingRuns = {
  'active under pressure': 30,
  'active one second before 48h': 48 - 1000 / HOUR,
  'active at 48h': 48,
  'active with newer Git log': 50,
  'active with newer ignored cache': 50,
  'active with newer tracked cache': 50
}
it.each(['finished', 'unrelated active run', 'later unrelated run', 'same-start done and open', 'done co-run', 'overlap', ...Object.keys(overlappingRuns), 'active below pressure', 'active pressure disabled',
  'active unknown volume', 'active cache only', 'active with recent completion', 'active with stale overlap', 'other project', 'outside', 'before', 'zero', 'future', 'absent',
  'disabled', 'invalid', 'declared', 'early', 'dirty', 'credentials', 'personal', 'interrupted'])(
  'applies ordinary retention with %s run evidence', async kind => {
    const hours = overlappingRuns[kind] ?? (kind === 'active with stale overlap' ? 50 : 30)
    const { path, realRepo } = mergedTree('sample', hours, [])
    const cache = join(path, 'node_modules')
    const payload = join(cache, 'pkg/index.js')
    file(payload)
    if (kind === 'active with newer tracked cache') {
      sh(path, 'add', '-f', 'node_modules/pkg/index.js')
      pushToolInputs(path)
    }
    age(path, hours)
    age(adminOf(path), hours)
    if (kind === 'active with newer Git log') {
      const head = sh(path, 'rev-parse', 'HEAD').trim()
      const log = join(adminOf(path), 'logs/HEAD')
      file(log, `${head} ${head} Fixture <fixture@example.invalid> ${(NOW - 30 * HOUR) / 1000} +0000\tcheckout: moving to sample\n`)
      age(log, hours)
    }
    if (kind === 'active with newer tracked cache' || kind === 'active with newer ignored cache') age(payload, 30)
    if (kind !== 'declared') owners.owned = []
    const born = runWindows(path, '~/storefront', kind === 'early' ? 13 : 24)
    const { tasks, windows } = owners.runs
    const marker = join(data, 'artifact-retention/worktree-caches.run-owners.disabled')
    if (kind.startsWith('active') || kind === 'declared') Object.assign(tasks.first, { state: 'active', finishedAt: null })
    if (kind === 'active cache only') developmentPolicy()
    if (kind === 'active pressure disabled') file(join(data, 'artifact-retention/worktree-pressure.disabled'))
    if (kind === 'active with recent completion' || kind === 'active with stale overlap') {
      tasks.recent = { ...tasks.first, state: 'finished', finishedAt: NOW - HOUR }
      windows.push({ ...windows[0], taskId: 'recent' })
    }
    if (kind === 'overlap' || kind in overlappingRuns) {
      tasks.second = { ...tasks.first, state: 'active', finishedAt: null }
      windows.push({ ...windows[0] }, { taskId: 'second', startedAt: born, endedAt: null })
    }
    // A longer run of another open task overlaps the birth but started before
    // the run that created the checkout.
    if (kind === 'unrelated active run') {
      tasks.long = { ...tasks.first, state: 'active', finishedAt: null }
      windows.push({ taskId: 'long', startedAt: born - 5 * HOUR, endedAt: null })
    }
    if (kind === 'done co-run') {
      tasks.second = { ...tasks.first }
      windows.push({ ...windows[0], taskId: 'second' })
    }
    // Another open task of the repository started after the creating run,
    // still before the checkout appeared. Starting later does not make it
    // the owner.
    if (kind === 'later unrelated run') {
      tasks.later = { ...tasks.first, state: 'active', finishedAt: null }
      windows[0].startedAt = born - HOUR
      windows.push({ taskId: 'later', startedAt: born - 1000, endedAt: null })
    }
    // A finished and an open task started together; only the open one is a
    // candidate, and neither is reported as the owner.
    if (kind === 'same-start done and open') {
      tasks.second = { ...tasks.first, state: 'active', finishedAt: null }
      windows.push({ ...windows[0], taskId: 'second' })
    }
    if (kind === 'credentials') file(join(cache, 'pkg/.ssh/id_rsa'), 'fixture')
    if (kind === 'personal') {
      const worker = join(home, 'atelier-work/Storefront')
      mkdirSync(worker, { recursive: true })
      owners.repositories.push(worker)
    }
    if (kind === 'other project') tasks.first.repositories = [repo]
    if (kind === 'outside') windows[0].startedAt++
    if (kind === 'before') Object.assign(owners.runs, { complete: false, from: born + 1 })
    if (kind === 'absent') delete owners.runs
    if (kind === 'invalid') windows.push({ ...windows[0], taskId: 'unknown' })
    if (kind === 'disabled') file(marker, '')
    if (kind === 'dirty') { file(join(path, 'src/page.js'), 'edit'); age(path, 30) }
    const injected = {}
    if (['overlap', 'active below pressure'].includes(kind)) injected.statfs = () => volume(50)
    if (kind in overlappingRuns) injected.statfs = () => volume(5)
    if (kind === 'active unknown volume') injected.statfs = () => ({ bavail: 1, bsize: 4096 })
    if (kind === 'zero' || kind === 'future') injected.adminBirth = () => kind === 'zero' ? 0n : BigInt(NOW + 1)
    if (kind === 'interrupted') injected.scan = async () => { file(marker, ''); return { openPaths: [], commands: [] } }
    const report = await pressureRun(false, injected)
    const record = recordFor(report, path)
    const counter = { zero: 'noBirthTime', future: 'noBirthTime', outside: 'outsideWindows',
      before: 'beforeFrom', 'other project': 'repoMismatch' }[kind]
    if (counter) expect(domain(report).attribution[counter]).toBe(1)
    if (['disabled', 'absent', 'invalid'].includes(kind)) expect(domain(report).runsStatus).toBe(kind)
    if (counter || ['disabled', 'absent', 'invalid'].includes(kind)) {
      expect(record).toMatchObject({ owner: 'unowned', decision: 'kept', reason: kind === 'before' ? 'incomplete-history' : 'recent-activity' })
    } else if (kind === 'declared') {
      // A direct binding settles ownership. An active task whose run window
      // merely overlaps the checkout's birth does not become its owner.
      expect(record).toMatchObject({ owner: 'finished', taskIds: ['sample'] })
      expect(record.activeTaskIds).toBeUndefined()
      expect(record.ownerSource).toBeUndefined()
    } else {
      // A run window never names an owner. While any overlapping run is
      // open, the checkout is held as unattributed with its candidates.
      const active = kind.startsWith('active') || ['overlap', 'unrelated active run', 'later unrelated run', 'same-start done and open'].includes(kind)
      expect(record).toMatchObject({ owner: active ? 'unattributed' : 'finished', ownerSource: 'run-window' })
      expect(record.activeTaskIds).toBeUndefined()
      if (active) expect(record.taskIds).toEqual([])
      const candidates = { 'unrelated active run': ['long'], 'later unrelated run': ['later'], 'same-start done and open': ['second'],
        overlap: ['second'], 'active with recent completion': ['first'], 'active with stale overlap': ['first'] }[kind] ??
        (kind in overlappingRuns ? ['first', 'second'] : undefined)
      if (candidates) expect(record.candidateTaskIds).toEqual(candidates)
      if (kind === 'unrelated active run' || kind === 'later unrelated run') expect(domain(report).attribution).toMatchObject({ matched: 1, coOwned: 1, unattributed: 1 })
      if (kind === 'done co-run') {
        expect(record.taskIds).toEqual(['first', 'second'])
        expect(record.candidateTaskIds).toBeUndefined()
      }
      if (kind === 'finished') {
        // An old cache without a lock cannot fall through to checkout deletion.
        expect(removal(report).deleted).toEqual([])
        expect(existsSync(path)).toBe(true)
      } else if (active) {
        expect(record.reason).toBe('unattributed')
        expect(record.release).toBeUndefined()
      }
      if (kind === 'overlap' || kind in overlappingRuns) expect(domain(report).attribution.coOwned).toBe(1)
    }
    expect(deleted(report)).toEqual([])
    expect(existsSync(cache)).toBe(true)
    expect(existsSync(realRepo)).toBe(true)
    expect(domain(report).pressure.deleted).toBe(0)
    if (kind === 'finished') {
      const history = JSON.parse(readFileSync(join(data, 'artifact-retention/history.jsonl'), 'utf8').trim())
      expect(history.attribution).toMatchObject({ matched: 1, coOwned: 0 })
    }
    if (kind === 'interrupted') {
      expect(report.scan.blockers.interrupted).toBeGreaterThan(0)
      unlinkSync(marker)
      tasks.first.state = 'active'
      expect(recordFor(await runReal(), path).reason).toBe('unattributed')
      expect(existsSync(cache)).toBe(true)
    }
  })

// One long open run overlaps the creation of several unrelated checkouts.
// None of them becomes that task's checkout; each is held as unattributed.
it('never attributes many checkouts to one long open run', async () => {
  const checkouts = ['north', 'south', 'west'].map(name => mergedTree(name, 30, []))
  owners.owned = []
  const births = checkouts.map(({ path }) => Number(lstatSync(adminOf(path), { bigint: true }).birthtimeMs))
  owners.runs = { complete: true, from: null, marginMs: 120000,
    tasks: { long: { state: 'active', finishedAt: null, repositories: ['~/storefront'] } },
    windows: [{ taskId: 'long', startedAt: Math.min(...births) - 5 * HOUR, endedAt: null }] }
  for (const { path } of checkouts) file(join(path, 'node_modules/pkg/index.js'))
  for (const { path } of checkouts) { age(path, 30); age(adminOf(path), 30) }
  const report = await runReal()
  for (const { path } of checkouts) {
    const record = recordFor(report, path)
    expect(record).toMatchObject({ owner: 'unattributed', ownerSource: 'run-window', taskIds: [], candidateTaskIds: ['long'], decision: 'kept', reason: 'unattributed' })
    expect(record.activeTaskIds).toBeUndefined()
    expect(existsSync(join(path, 'node_modules/pkg/index.js'))).toBe(true)
  }
  expect(domain(report).attribution).toMatchObject({ matched: 3, unattributed: 3 })
  expect(deleted(report)).toEqual([])
  expect(removal(report).deleted).toEqual([])
})

it.each([
  ['omitted co-owner', 30], ['omitted co-owner', 192], ['unknown birth', 192],
  ['excluded cache', 30], ['excluded cache', 192], ['excluded source', 192],
  ['personal', 30], ['personal', 192], ['nested worker repo', 192]
])('keeps a merged checkout and its cache for %s at %ih in preview and on disk', async (kind, hours) => {
  const worker = join(home, 'atelier-work/Storefront')
  const repoPath = kind === 'personal' ? worker : kind === 'nested worker repo' ? join(worker, 'web') : undefined
  const { path, realRepo } = mergedTree('protected', hours, [], repoPath)
  owners.owned = []
  const cache = join(path, 'node_modules')
  file(join(cache, 'pkg/index.js'))
  age(path, hours); age(adminOf(path), hours)
  const born = runWindows(path, realRepo, hours)
  const truncated = kind === 'omitted co-owner' || kind === 'unknown birth'
  if (truncated) Object.assign(owners.runs, { complete: false, from: born + 1 })
  if (kind === 'excluded cache') owners.extraExcludedRoots = [cache]
  if (kind === 'excluded source') owners.extraExcludedRoots = [join(path, 'src')]
  const injected = kind === 'unknown birth' ? { adminBirth: () => 0n } : {}
  const before = snapshot(path)
  for (const dryRun of [true, false]) {
    const report = await runReal({ dryRun }, injected)
    expect(recordFor(report, path)).toMatchObject({ owner: truncated ? 'unowned' : 'finished',
      decision: 'kept', reason: truncated ? 'incomplete-history' : 'excluded' })
    expect(domain(report).planned).toEqual([])
    expect(deleted(report)).toEqual([])
    expect(removal(report).planned).toEqual([])
    expect(removal(report).deleted).toEqual([])
    expect(snapshot(path)).toEqual(before)
    expect(sh(realRepo, 'worktree', 'list', '--porcelain')).toContain('worktree ' + path + '\n')
  }
})

it.each([23, 24, 49])('checks a confirmed unowned checkout at %i idle hours under pressure', async hours => {
  const { path, realRepo } = mergedTree('orchard', hours, [])
  owners.owned = []
  runWindows(path, realRepo)
  owners.runs.windows[0].startedAt++
  age(path, hours); age(adminOf(path), hours)
  const report = await pressureRun()
  expect(recordFor(report, path).owner).toBe('unowned')
  expect(removal(report).merged.deleted).toBe(hours >= 24 ? 1 : 0)
  expect(existsSync(path)).toBe(hours < 24)
})

it.each(['merged', 'active merged', 'active unmerged', 'covered cutoff', 'too young', 'offline', 'unmerged', 'local', 'detached'])(
  'requires seven idle days and a live merge for a %s inferred checkout', async kind => {
    const { path } = mergedTree('example', 192, [])
    owners.owned = []
    if (kind === 'detached') sh(path, 'checkout', '-q', '--detach')
    const active = kind.startsWith('active ')
    if (active) kind = kind.slice('active '.length)
    if (kind === 'local' || kind === 'unmerged') {
      sh(path, 'commit', '--allow-empty', '-qm', 'topic')
      if (kind === 'unmerged') sh(path, 'push', '-q', 'origin', 'HEAD:topic')
    }
    idle(path, adminOf(path))
    const born = runWindows(path, '~/storefront', kind === 'too young' ? 167 : 168)
    if (kind === 'covered cutoff') Object.assign(owners.runs, { complete: false, from: born })
    if (active) Object.assign(owners.runs.tasks.first, { state: 'active', finishedAt: null })
    const report = active ? await pressureRun() : await runReal({}, kind === 'offline' ? { git: unreachable } : {})
    if (active) {
      expect(recordFor(report, path)).toMatchObject({ owner: 'unattributed', reason: 'unattributed', candidateTaskIds: ['first'] })
      expect(removal(report).deleted).toEqual([])
      expect(removal(report).merged.deleted).toBe(0)
    }
    const removed = !active && ['merged', 'detached', 'covered cutoff'].includes(kind)
    expect(recordFor(report, path).ownerSource).toBe('run-window')
    expect(removal(report).deleted.map(entry => entry.name)).toEqual(removed ? [path] : [])
    expect(existsSync(path)).toBe(!removed)
  })

it.each(['inferred', 'idle unowned'])('allows a clean %s submodule sibling at its idle threshold', async kind => {
  const { trees, caches, modules } = supplyGroup(30)
  owners.owned.pop()
  if (kind === 'inferred') runWindows(trees[2], modules[2])
  else { age(trees[2], 48); age(adminOf(trees[2]), 48) }
  const report = await runReal()
  expect(deleted(report)).toContain(caches[0])
  const last = recordFor(report, trees[2])
  if (kind === 'inferred') expect(last).toMatchObject({ owner: 'finished', ownerSource: 'run-window' })
  else expect(last.owner).toBe('unowned')
}, 30000)

it('allows ordinary cache-only cleanup despite unrelated missing registrations', async () => {
  const { path, cache } = restrictedTree()
  owners.owned = []
  owners.repositories.push(join(home, 'missing'))
  const report = await runReal()
  expect(report.incomplete).toBe(false)
  expect(report.scan.exclusions['missing-repository']).toBe(1)
  expect(deleted(report)).toEqual([cache])
  expect(existsSync(cache)).toBe(false)
  expect(existsSync(join(path, '.git'))).toBe(true)
})

it.each(['independent', 'registration', 'unbounded'])('bounds %s discovery failures for idle unowned caches', async kind => {
  const { path, realRepo } = pushedWorktree('ready', { owner: null })
  age(path, 48); age(adminOf(path), 48)
  const independent = kind === 'independent' && orchardRepo()
  if (kind === 'unbounded') file(join(home, 'atelier-worktrees/broken/.git'), 'invalid')
  const report = await runReal({}, { git(args, cwd) {
    if ((cwd === independent || kind === 'registration' && cwd === realRepo) && args[0] === 'worktree') throw new Error('registration failed')
    return gitRun(args, cwd)
  } })
  expect(report.scan.blockers.discovery).toBeGreaterThan(0)
  expect(report.incomplete).toBe(true)
  expect(existsSync(join(path, 'node_modules'))).toBe(kind !== 'independent')
})

it.each(['unknown task', 'end', 'start', 'timestamp', 'repository', 'state', 'margin', 'from'])(
  'discards the entire malformed window set for %s while preserving declared owners', kind => {
    worktree('declared')
    const task = { state: 'finished', finishedAt: NOW, repositories: ['~/project'] }
    const row = { taskId: 'first', startedAt: 10, endedAt: 11 }
    const runs = { complete: true, from: null, marginMs: 120000, tasks: { first: task }, windows: [row] }
    const fold = refs => manifestFromOwners(refs, { home, source: owners.stableCheckout, dataDir: data, generatedAt: NOW })
    const legacy = fold(owners)
    expect(fold({ ...owners, runs })).toMatchObject({ ...legacy, runsStatus: 'ok',
      runs: { tasks: { first: { repositories: [repo] } } } })
    if (kind === 'unknown task') row.taskId = 'toString'
    if (kind === 'end') row.endedAt = 9
    if (kind === 'start') row.startedAt = -1
    if (kind === 'timestamp') task.finishedAt++
    if (kind === 'repository') task.repositories.push('relative')
    if (kind === 'state') task.state = 'unknown'
    if (kind === 'margin') runs.marginMs++
    if (kind === 'from') runs.complete = false
    expect(fold({ ...owners, runs })).toEqual({ ...legacy, runsStatus: 'invalid' })
  })

function finishPass(dryRun = false, mutate = () => {}) {
  owners.generatedAt = NOW - 1
  return runReal({ source: 'completed', dryRun }, { refreshOwners: async () => {
    const next = structuredClone(owners)
    next.generatedAt = NOW
    mutate(next)
    return next
  } })
}

it.each(['merged', 'pushed', 'local', 'dirty', 'active', 'reopened', 'in use', 'ignored', 'extra', 'unconfirmed'])(
  'completion outside .worktrees protects other work and needs two owner snapshots: %s', async kind => {
    const { path } = pushedWorktree('finish')
    owners.owned[0].finishedAt = NOW - 2
    if (kind === 'active') owners.owned[0].state = 'active'
    if (kind === 'unconfirmed') owners.owned = []
    if (kind === 'in use') deps.scan.mockResolvedValue({ commands: [], openPaths: [join(path, 'src/a.ts')] })
    if (kind === 'dirty') file(join(path, 'src/a.ts'), 'pending')
    if (kind === 'extra') file(join(path, 'note'))
    if (kind === 'ignored') file(join(path, '.env'))
    if (['pushed', 'local'].includes(kind)) sh(path, 'commit', '--allow-empty', '-qm', 'Feature')
    if (kind === 'pushed') sh(path, 'push', '-q', 'origin', 'HEAD:finish')
    const change = next => { if (kind === 'reopened') next.owned[0].state = 'active' }
    const expected = ['merged', 'pushed'].includes(kind)
    const preview = await finishPass(true, change)
    expect(removal(preview).planned, JSON.stringify(domain(preview).worktrees)).toEqual(expected ? [path] : [])
    expect(existsSync(path)).toBe(true)
    const applied = await finishPass(false, change)
    expect(removal(applied).deleted.map(item => item.name)).toEqual(expected ? [path] : [])
    expect(existsSync(join(path, 'node_modules/lib/a.js'))).toBe(!expected)
  })

it('ignores reflog maintenance timestamps but keeps actual recent HEAD moves', async () => {
  const path = worktree('maintained')
  const log = join(repo, '.git/worktrees/maintained/logs/HEAD')
  const event = hours => 'a'.repeat(40) + ' ' + 'b'.repeat(40) + ' Fixture <fixture@example.invalid> ' + (NOW - hours * HOUR) / 1000 + ' +0000\tcheckout\n'
  for (const [contents, hours] of [[event(72), 60], ['', 60], [event(1), 1], ['malformed', 0]]) {
    file(log, contents)
    age(log, 0)
    const row = domain(await prune({ dryRun: true })).worktrees.find(item => item.path === path)
    expect(row.activityAt).toBe(NOW - hours * HOUR)
  }
})

it('uses the matching stable checkout for private scheduled fetch credentials', async () => {
  const { path, realRepo } = pushedWorktree('origin-scope')
  owners.stableCheckout = realRepo
  owners.generatedAt = NOW - 1
  const transfers = []
  const result = await runReal({ source: 'completed', dryRun: true }, {
    refreshOwners: async () => ({ ...owners, generatedAt: NOW }),
    git: async (args, cwd) => {
      if (['fetch', 'ls-remote'].includes(args[0])) transfers.push(cwd)
      return gitRun(args, cwd)
    }
  })
  expect(removal(result).planned).toEqual([path])
  expect(transfers).toEqual([realRepo, realRepo])
})

import { hookSandbox, pycacheQuery, venvHookQuery, venvPycacheQuery } from '../bin/worktree-caches.mjs'

function pythonCaches(modules) {
  const { path, realRepo } = pressureTree('bytecode', '__pycache__/\n')
  const files = modules.map(name => join(path, name + '.py'))
  for (const fileName of files) file(fileName, 'raise Exception("source must never execute")\n')
  sh(path, 'add', '.')
  sh(path, 'commit', '-qm', 'Python modules')
  age(path)
  const release = compileBytecode(files)
  age(path)
  age(realRepo)
  const caches = files.map(fileName => join(dirname(fileName), '__pycache__'))
  return { path, files, caches, release }
}

const bytecodeBuild = `
import py_compile, sys
for i, filename in enumerate(sys.argv[1:]):
    mode = list(py_compile.PycInvalidationMode)[i % 3]
    py_compile.compile(filename, doraise=True, optimize=i % 3, invalidation_mode=mode)
`
// A virtualenv's bytecode is checked by its own interpreter, which writes it
// here. Hook bytecode is checked by the hook release the verifier installs
// into Atelier's data directory, from a local index outside every checkout.
// It holds the genuine stand-in from hookPackages; `index: []` names none.
function compileVenvBytecode(cache, files, hook, index) {
  const python = realpathSync(join(cache, 'bin/python'))
  offlineTool(python, ['-I', '-S', '-B', '-c', bytecodeBuild, ...files])
  const releases = [registerCommand(python, venvPycacheQuery())]
  if (!hook) return { python, release: () => releases.forEach(release => release()) }
  const links = join(root, 'hook-index', hook)
  mkdirSync(links, { recursive: true })
  offlineTool('python3', ['-c', wheelFixture, JSON.stringify(hookPackages[hook]), hook], { cwd: links })
  const uv = realpathSync(execFileSync('which', ['uv'], { encoding: 'utf8' }).trim())
  const store = join(data, 'artifact-retention/hook-verifiers/cpython-312', hook + '-1.0.0')
  const install = index => ['pip', 'install', '--no-config', '--python', python, '--target', store + '.partial', '--only-binary', ':all:',
    '--link-mode', 'copy', '--no-progress', '--quiet', ...index, hook + '==1.0.0']
  const genuine = ['--no-index', '--find-links', links], hookIndex = index ?? genuine
  releases.push(registerCommand(uv, install(genuine)), registerCommand(uv, install(hookIndex)),
    registerCommand('/usr/bin/sandbox-exec', [...hookSandbox(python), ...venvHookQuery(join(cache, 'lib/python3.12/site-packages'), store)]))
  return { python, store, genuine, verifier: { hookUv: [uv], hookIndex }, release: () => releases.forEach(release => release()) }
}

function compileBytecode(files) {
  if (process.platform === 'darwin') {
    const tools = offlineTool('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8' }).trim()
    expect(existsSync(join(tools, 'usr/bin/python3'))).toBe(true)
  }
  offlineTool('/usr/bin/python3', ['-I', '-S', '-B', '-c', bytecodeBuild, ...files])
  const releasePython = registerCommand('/usr/bin/python3', pycacheQuery())
  const releaseTools = registerCommand('/usr/bin/xcode-select', ['-p'])
  return () => { releaseTools(); releasePython() }
}

// Run the registered isolated verifier. Charge simulated time once per
// source directory, even if the final unlink rechecks the same proof.
function observeVerifier(verify) {
  const run = childProcess.execFileSync
  const spy = vi.spyOn(childProcess, 'execFileSync').mockImplementation((tool, args, options) => {
    if (tool !== '/usr/bin/python3' || !options?.input) return run(tool, args, options)
    return verify(JSON.parse(options.input)[0][2], () => run(tool, args, options))
  })
  syncBuiltinESMExports()
  return () => { spy.mockRestore(); syncBuiltinESMExports() }
}

function foreignCaches(count) {
  const tree = pythonCaches(Array.from({ length: count + 1 }, (_, i) => 'pkg' + String(i).padStart(2, '0') + '/item'))
  for (const cache of tree.caches.slice(0, count))
    renameSync(join(cache, readdirSync(cache)[0]), join(cache, 'item.cpython-3999.pyc'))
  age(tree.path)
  return tree
}
const equalSizes = async paths => paths.map(path => '4\t' + path).join('\n')

it.each([16, 24])('reaches a valid Python cache before ownership expires after %i foreign caches', async count => {
  const { caches, files, release } = foreignCaches(count)
  owners.generatedAt = NOW - WORKTREE_CACHES.manifestMaxAgeMs + 100_000
  const sources = files.map(path => readFileSync(path))
  const checked = new Set()
  let calls = 0
  const restore = observeVerifier((source, run) => {
    const output = run()
    checked.add(source)
    calls++
    return output
  })
  const now = () => NOW + checked.size * 8000
  const sweep = async dry => {
    checked.clear()
    calls = 0
    return pressureRun(dry, { du: equalSizes, now,
      statfs: () => volume(existsSync(caches.at(-1)) ? 10 : 9),
      refreshOwners: async () => ({ ...structuredClone(owners), generatedAt: now() }) })
  }
  try {
    const preview = await sweep(true)
    expect(domain(preview).pressure).toMatchObject({ reason: 'completed', considered: count + 1, deleted: 0, allocatedBytes: 0, deferred: 0 })
    expect(preview.freedBytes).toBe(0)
    expect(domain(preview).planned).toEqual([caches.at(-1)])
    expect(caches.every(existsSync)).toBe(true)
    const firstCalls = calls
    const report = await sweep(false)
    expect(deleted(report)).toEqual(domain(preview).planned)
    expect(domain(report).pressure).toMatchObject({ considered: count + 1, deferred: 0, failed: 0, deleted: 1 })
    expect(report.freedBytes).toBeGreaterThan(0)
    expect(domain(report).pressure).toMatchObject({ allocatedBytes: report.freedBytes, deltaBytes: -percentBytes })
    expect(removal(report).merged.cacheReasons['proof-rejected']).toBe(count)
    expect(domain(report).kept.filter(row => row.detail === 'interpreter-mismatch').map(row => row.name)).toEqual(caches.slice(8, -1))
    expect(checked.size).toBe(9)
    expect([firstCalls, calls]).toEqual([9, 9])
    expect(caches.slice(0, -1).every(existsSync)).toBe(true)
    expect(existsSync(caches.at(-1))).toBe(false)
    expect(files.map(path => readFileSync(path))).toEqual(sources)
  } finally { restore(); release() }
}, 60000)

it('discards conflicting interpreter tags for the sweep and does not reuse a prior report as proof', async () => {
  const { path, caches, files, release } = foreignCaches(9)
  const last = caches.at(-1)
  renameSync(join(last, readdirSync(last)[0]), join(last, 'item.cpython-3999.pyc'))
  age(path)
  const calls = []
  let mode = 'changed'
  const restore = observeVerifier((source, run) => {
    calls.push(source)
    if (mode === 'changed' && calls.length === 2) return 'mismatch cpython-3988\n'
    if (mode === 'missing') throw new Error('no verifier')
    return run()
  })
  try {
    for (mode of ['changed', 'stable', 'missing']) {
      calls.length = 0
      const report = await pressureRun(false, { du: equalSizes })
      expect(calls).toEqual(mode === 'stable' ? files.slice(0, 8) : files)
      expect(domain(report).planned).toEqual([])
      expect(deleted(report)).toEqual([])
      expect(caches.every(existsSync)).toBe(true)
    }
  } finally { restore(); release() }
}, 60000)

it.each(['disabled', 'owners-stale', 'relief'])('stops during a batch of incompatible bytecode on %s', async reason => {
  const { caches, release } = foreignCaches(16)
  let calls = 0, interrupted = false
  const restore = observeVerifier((_, run) => { calls++; return run() })
  const read = fs.readdirSync
  const spy = vi.spyOn(fs, 'readdirSync').mockImplementation((path, ...args) => {
    const names = read(path, ...args)
    if (!interrupted && calls === 8 && path === caches[12]) {
      interrupted = true
      if (reason === 'disabled') file(join(data, 'artifact-retention/worktree-pressure.disabled'))
    }
    return names
  })
  syncBuiltinESMExports()
  try {
    const report = await pressureRun(false, {
      du: equalSizes,
      now: () => NOW + (interrupted && reason === 'owners-stale' ? WORKTREE_CACHES.manifestMaxAgeMs : 0),
      statfs: () => volume(interrupted && reason === 'relief' ? 25 : 10)
    })
    expect(interrupted).toBe(true)
    expect(domain(report).pressure).toMatchObject({ reason, deleted: 0, failed: 0, allocatedBytes: 0 })
    expect(domain(report).pressure.deferred).toBeGreaterThan(1)
    expect(calls).toBe(8)
    expect(caches.every(existsSync)).toBe(true)
  } finally { spy.mockRestore(); restore(); release() }
}, 30000)

it('retains mixed tags early but checks unknown, protected and forged contents normally in later batches', async () => {
  const { caches, path, files, release } = foreignCaches(12)
  const [mixed, rewritten, unknown, protectedCache, forged] = caches.slice(8)
  const original = join(forged, readdirSync(forged)[0])
  copyFileSync(original, join(mixed, readdirSync(forged)[0]))
  file(join(rewritten, 'item.cpython-3999-pytest-1.0.0.pyc'))
  file(join(unknown, 'notes.txt'))
  file(join(protectedCache, 'key.pem'))
  file(original, Buffer.concat([readFileSync(original), Buffer.from('forged')]))
  age(path)
  const calls = []
  const restore = observeVerifier((source, run) => { calls.push(source); return run() })
  try {
    const report = await pressureRun(false, { du: equalSizes })
    expect(domain(report).kept.filter(row => row.detail === 'interpreter-mismatch').map(row => row.name)).toEqual([mixed])
    expect(calls).toEqual([...files.slice(0, 8), files.at(-1)])
    expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: forged, detail: 'source-mismatch' }))
    expect(deleted(report)).toEqual([])
    expect(caches.every(existsSync)).toBe(true)
  } finally { restore(); release() }
}, 30000)

it('continues root and nested Python caches across batches and verifies timestamp and hash bytecode before unlink', async () => {
  const { caches, files, release } = pythonCaches(['top', ...Array.from({ length: 9 }, (_, i) => 'pkg' + i + '/item')])
  try {
    const preview = await pressureRun(true)
    expect(domain(preview).planned).toHaveLength(10)
    expect(caches.every(path => existsSync(path))).toBe(true)
    const first = deleted(await pressureRun())
    expect(first).toHaveLength(10)
    const second = deleted(await pressureRun())
    expect([...first, ...second].sort()).toEqual(caches.sort())
    expect(caches.some(path => existsSync(path))).toBe(false)
    expect(files.every(fileName => existsSync(fileName))).toBe(true)
  } finally { release() }
}, 60000)

it.each(['forged payload', 'invalid flags', 'bad magic', 'wrong timestamp', 'other interpreter', 'missing source',
  'no verifier', 'no tag', 'wrong tag', 'extra line', 'invalid tag',
  'edited source', 'tracked', 'extra', 'symlink', 'nested', 'unknown optimization', 'oversize'])(
  'preserves Python cache and source on %s', async kind => {
    const { path, files: [source], caches: [cache], release } = pythonCaches(['src/a'])
    const responses = { 'no tag': 'match\n', 'wrong tag': 'match cpython-3999\n', 'extra line': 'match cpython-39\n\n', 'invalid tag': 'match pypy-39\n' }
    const restore = observeVerifier((_, run) => {
      if (kind === 'no verifier') throw new Error('unavailable')
      return responses[kind] ?? run()
    })
    try {
      const bytecode = join(cache, readdirSync(cache)[0])
      const data = readFileSync(bytecode)
      if (kind === 'forged payload') { data[data.length - 1] ^= 1; file(bytecode, data) }
      if (kind === 'invalid flags') { data[4] = 2; file(bytecode, data) }
      if (kind === 'bad magic') { data[0] ^= 1; file(bytecode, data) }
      if (kind === 'wrong timestamp') { data[8] ^= 1; file(bytecode, data) }
      if (kind === 'other interpreter') renameSync(bytecode, join(cache, 'a.cpython-3999.pyc'))
      if (kind === 'missing source') { unlinkSync(source); sh(path, 'add', '-u'); sh(path, 'commit', '-qm', 'Retire module') }
      if (kind === 'edited source') file(source, 'print(42)\n')
      if (kind === 'tracked') { sh(path, 'add', '-f', bytecode); sh(path, 'commit', '-qm', 'Tracked file') }
      if (kind === 'extra') file(join(cache, 'notes.txt'))
      if (kind === 'symlink') { renameSync(bytecode, join(root, 'old')); symlinkSync(join(root, 'old'), bytecode) }
      if (kind === 'nested') file(join(cache, 'nested', 'notes.txt'))
      if (kind === 'unknown optimization') renameSync(bytecode, bytecode.replace(/\.pyc$/, '.opt-7.pyc'))
      if (kind === 'oversize') truncateSync(bytecode, 16 * 1024 * 1024 + 1)
      age(path)
      const before = readdirSync(cache)
      const report = await pressureRun()
      expect(deleted(report)).toEqual([])
      expect(readdirSync(cache)).toEqual(before)
      expect(existsSync(source)).toBe(kind !== 'missing source')
      if (kind === 'forged payload') expect(domain(report).kept).toContainEqual(expect.objectContaining({ name: cache, detail: 'source-mismatch' }))
    } finally { restore(); release() }
  }, 30000)

it('stops at the unlink if the verified Python source is replaced with identical bytes', async () => {
  const { path, files: [source], caches: [cache], release } = pythonCaches(['src/a'])
  try {
    let replaced = false
    const result = await pressureRun(false, {
      removeEntry(target, unlink, guard) {
        if (target === cache) {
          replaced = true
          const replacement = join(root, 'replacement.py')
          copyFileSync(source, replacement)
          age(replacement)
          renameSync(replacement, source)
        }
        return removeInspected(target, unlink, guard)
      }
    })
    expect(replaced).toBe(true)
    expect(deleted(result)).toEqual([])
    expect(domain(result).failed).toContainEqual(expect.objectContaining({ name: cache }))
    expect(readdirSync(cache)).toHaveLength(1)
    expect(sh(path, 'status', '--porcelain')).toBe('')
  } finally { release() }
})
