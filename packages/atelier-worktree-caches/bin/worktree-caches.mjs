#!/usr/bin/env node
import { createHash as proofHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { closeSync as closeProof, constants as proofFlags, fstatSync as proofStat, openSync as openProof, readSync as readProof } from 'node:fs'
import { execFileSync as queryCache } from 'node:child_process'
import { pathToFileURL as cacheURL } from 'node:url'

import { buildWorktreeOwnersManifest } from './worktree-owners.mjs'
import { acquireCleanupLock } from './worktree-lock.mjs'
import { execFile } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, realpathSync, statfsSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { errorText, inside, inUse, inspectGuard, sameGuard, lexicalExists, removeEntry, scanProcesses, summaryLine, writeRetentionReport } from './retention-primitives.mjs'

export const WORKTREE_CACHES = Object.freeze({ pressureIdleMs: 12 * 3600_000, maxPressureTargets: 8, finishedIdleMs: 24 * 3600_000, unownedIdleMs: 48 * 3600_000, manifestMaxAgeMs: 10 * 60_000, runBudgetMs: 15 * 60_000, scanMaxAgeMs: 60_000, maxWorktrees: 1000, maxWalkEntries: 300_000, maxWalkDepth: 32, maxReportedPaths: 10_000, removeIdleMs: 7 * 24 * 3600_000, fetchTimeoutMs: 120_000 })
const IGNORE_PROOF_BATCH = 256
export const CACHE_NAMES = Object.freeze(['node_modules', '.next', '.turbo', '.dart_tool', '.gradle', '__pycache__', '.pytest_cache', '.mypy_cache'])
export const PY_LOCKS = Object.freeze(['uv.lock', 'poetry.lock', 'Pipfile.lock', 'pdm.lock', 'requirements.txt'])
// A link with a cache name (Atelier's node_modules links) is removed without following it.
const CACHE_LINK_NAMES = new Set([...CACHE_NAMES, '.venv', 'venv', 'Pods', 'DerivedData'])
const missing = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
const realDir = stat => stat.isDirectory() && !stat.isSymbolicLink()
const names = path => new Set(readdirSync(path))
const canonical = path => { try { return realpathSync(path) } catch (error) { if (missing(error)) return resolve(path); throw error } }
const absolute = path => typeof path === 'string' && isAbsolute(path) && !path.includes('\0')
// Protection-only comparisons may conservatively retain distinct paths on a
// case-sensitive volume. Never use this key to assign a finished task's shorter
// idle interval: ownership and discovery use actual filesystem identities.
const protectionKey = value => value.normalize('NFD').toLowerCase()
const protectedName = name => ['.git', 'outputs'].includes(protectionKey(name)) || protectionKey(name).startsWith('.env')
const protectedInside = (path, parent) => inside(protectionKey(path), protectionKey(parent))
const identity = path => { const stat = lstatSync(path, { bigint: true }); return `${stat.dev}:${stat.ino}` }
function ownerLocation(path) {
  // Resolve the deepest existing ownership ancestor before ascending. A missing
  // child below a symlinked owner root must still identify the real worktree.
  let current = resolve(path)
  for (;;) {
    try {
      const ancestor = realpathSync(current)
      return { prefix: current, ancestor, resolved: join(ancestor, relative(current, path)) }
    } catch (error) {
      if (error.code !== 'ENOENT' || current === dirname(current)) throw error
      // A dangling link has no trustworthy physical boundary.
      if (lexicalExists(current)) throw error
    }
    current = dirname(current)
  }
}
function ancestorIdentities(current) {
  const identities = new Set()
  for (;; current = dirname(current)) {
    identities.add(identity(current))
    if (current === dirname(current)) return identities
  }
}
function worktreeInUse(entry, scan) {
  return [...entry.aliases].some(path => inUse({ path: protectionKey(entry.path), typedPath: protectionKey(path) }, scan))
}

const READ_LIMIT = 256 * 1024
const regularFile = stat => stat.isFile() && !stat.isSymbolicLink()
const pythonProject = files => ['pyproject.toml', 'setup.py', 'setup.cfg'].some(name => files.has(name))
const isProofName = name => PY_LOCKS.includes(name) || /^requirements[\w.-]*\.txt$/.test(name) || ['Podfile.lock', 'pyproject.toml', 'setup.py', 'setup.cfg', 'package.json'].includes(name) || /\.(cs|fs|vb)proj$/.test(name) || /^tsconfig.*\.json$/.test(name) || /^(electron\.)?vite\.config\.(js|mjs|cjs|ts|mts|cts)$/.test(name)
// Output options are tool-specific. An arbitrary command containing an option
// with the same spelling is not evidence of generated output.
const outputOptions = {
  vite: ['--outDir'], 'electron-vite': ['--outDir'],
  tsc: ['--outDir'], esbuild: ['--outdir', '--outfile']
}
function outputWithin(value, dir, file = false) {
  const path = value.replace(/^\.\//, '').replace(/\/$/, '')
  return !path.split('/').some(part => !part || part === '.' || part === '..') && (path.startsWith(dir + '/') || (!file && path === dir))
}
function scriptCommands(script) {
  // Split shell operators only outside quoted words. A quoted example of a
  // build command is data, not evidence that the package creates output.
  if (/[\n\r`$<>\\()]/.test(script)) return []
  const commands = [[]]
  let end = 0
  for (const match of script.matchAll(/(?:"[^"\n]*"|'[^'\n]*'|[^\s"'&|;])+|&&|\|\||[;|]/g)) {
    if (script.slice(end, match.index).trim()) return []
    end = match.index + match[0].length
    if (match[0].startsWith('#')) { end = script.length; break }
    if (['&&', '||', ';', '|'].includes(match[0])) commands.push([])
    else commands.at(-1).push(match[0].replace(/(["'])(.*?)\1/g, '$2'))
  }
  if (script.slice(end).trim() || commands.some(words => words.some(word => ['cd', 'pushd', 'popd'].includes(word)) || ['eval', 'source', '.'].includes(words[0]))) return []
  return commands
}
function buildCommand(words) {
  let args = words
  // Only these argument-free wrappers preserve the command and working dir.
  if (args[0] === 'npx' || args[0] === 'yarn') args = args.slice(1)
  else if (args[0] === 'pnpm' && args[1] === 'exec') args = args.slice(2)
  const tool = args[0], options = Object.hasOwn(outputOptions, tool) ? outputOptions[tool] : null
  if (!options) return null
  const framework = tool === 'vite' || tool === 'electron-vite'
  if (framework && args[1] !== 'build') return null
  const outputs = [], inputs = []
  for (let i = framework ? 2 : 1; i < args.length; i++) {
    const [option] = args[i].split('=')
    if (options.includes(option)) {
      const value = args[i].includes('=') ? args[i].slice(option.length + 1) : args[++i]
      if (!value || value.startsWith('-')) return null
      outputs.push([option, value])
    } else if (!framework && /^[\w./@-]+\.[cm]?[jt]sx?$/.test(args[i]) && !args[i].startsWith('-')) inputs.push(args[i])
    // Unknown switches include help/version, noEmit/listFilesOnly, alternate
    // configs, roots and wrappers. Do not infer that they produce output.
    else return null
  }
  if (tool === 'esbuild' && !inputs.length) return null
  return { tool, outputs, inputs, framework }
}
function buildsInto(dir, { files, configNames = files, read }) {
  let pkg
  try { pkg = JSON.parse(read('package.json')) } catch { return false }
  if (!pkg || typeof pkg.scripts !== 'object' || !pkg.scripts || Array.isArray(pkg.scripts)) return false
  const configProves = tool => {
    const prefix = tool === 'vite' ? 'vite.config.' : 'electron.vite.config.'
    for (const name of configNames) {
      if (!name.startsWith(prefix)) continue
      const source = read(name)
      if (source === null) return false
      // Both explicit flags and defaults resolve relative to the configured
      // root. Only an unchanged root is proven; never evaluate config code.
      for (const match of source.matchAll(/\b(root|outDir|write)\b/g)) {
        const tail = source.slice(match.index + match[0].length)
        if (match[1] === 'write') {
          if (!/^(?:['"])?\s*:\s*true\s*(?=[,}])/.test(tail)) return false
          continue
        }
        const literal = /^(?:['"])?\s*:\s*(['"])([^'"\\\r\n]*)\1\s*(?=[,}])/.exec(tail)
        if (!literal) return false
        if (match[1] === 'root') {
          if (!['.', './'].includes(literal[2])) return false
        } else if (!outputWithin(literal[2], dir)) return false
      }
    }
    return true
  }
  const typescriptEmits = inputs => {
    // Explicit source files bypass tsconfig. Otherwise inherited/JSONC or
    // unreadable configuration is uncertain, and noEmit disables output.
    if (inputs.length) return true
    if (!files.has('tsconfig.json')) return false
    let config
    try { config = JSON.parse(read('tsconfig.json')) } catch { return false }
    if (!config || typeof config !== 'object' || Array.isArray(config) || Object.hasOwn(config, 'extends')) return false
    const options = config.compilerOptions ?? {}
    return typeof options === 'object' && !Array.isArray(options) &&
      !options.noEmit && !options.outFile && !options.declarationDir
  }
  return Object.values(pkg.scripts).some(script => {
    if (typeof script !== 'string') return false
    return scriptCommands(script).some(words => {
      const command = buildCommand(words)
      if (!command) return false
      const { tool, outputs, inputs, framework } = command
      if (framework && !configProves(tool)) return false
      if (tool === 'tsc' && !typescriptEmits(inputs)) return false
      if (outputs.length) return outputs.every(([option, value]) => outputWithin(value, dir, option === '--outfile'))
      return (tool === 'vite' && dir === 'dist') || (tool === 'electron-vite' && dir === 'out')
    })
  })
}
export function matchCacheEntry(name, stat, proof) {
  if (regularFile(stat)) {
    const match = /^tsconfig(.*)\.tsbuildinfo$/.exec(name)
    return match && proof.files.has(`tsconfig${match[1]}.json`) ? 'remove' : null
  }
  if (!realDir(stat)) return null
  if (CACHE_NAMES.includes(name)) return 'remove'
  if (name === 'DerivedData') return 'derived-data'
  if (!['Pods', '.venv', 'venv', '.ruff_cache', 'bin', 'obj', 'dist', 'out'].includes(name) && !/^[^.].*\.egg-info$/.test(name)) return null
  const { files, childFile, read } = proof
  if (name === 'Pods' && files.has('Podfile.lock')) return 'remove'
  if ((name === '.venv' || name === 'venv') && [...files].some(file => PY_LOCKS.includes(file) || /^requirements[\w.-]*\.txt$/.test(file)) && childFile('pyvenv.cfg')) return 'remove'
  if (name === '.ruff_cache' && (read(`${name}/CACHEDIR.TAG`)?.startsWith('Signature: 8a477f597d28d172789f06886806bc55') || read(`${name}/.gitignore`)?.startsWith('# Automatically created by ruff.'))) return 'remove'
  if (/^[^.].*\.egg-info$/.test(name) && childFile('PKG-INFO') && (pythonProject(files) || pythonProject(proof.outerFiles))) return 'remove'
  if (['bin', 'obj'].includes(name) && [...files].some(file => /\.(cs|fs|vb)proj$/.test(file))) return 'remove'
  if (['dist', 'out'].includes(name) && files.has('package.json') && buildsInto(name, proof)) return 'remove'
  return null
}
export function classifyWorktree({ owners, activityAt, now }) {
  if (owners.some(owner => owner.state === 'active')) return { qualifies: false, reason: 'task-active' }
  const threshold = owners.length ? WORKTREE_CACHES.finishedIdleMs : WORKTREE_CACHES.unownedIdleMs
  const last = Math.max(activityAt, ...owners.map(owner => owner.finishedAt ?? now))
  return { qualifies: now - last >= threshold, reason: now - last >= threshold ? 'idle' : 'recent-activity', idleMs: now - last }
}
function validateManifest(value, now) {
  if (!value || value.version !== 1 || !Number.isFinite(value.generatedAt) || value.generatedAt < 0 || ![value.home, value.dataDir, value.stableCheckout].every(absolute) || !Array.isArray(value.repositories) || !value.repositories.every(absolute) || !Array.isArray(value.owned) || !value.owned.every(owner => owner && absolute(owner.path) && ['active', 'finished'].includes(owner.state) && (owner.finishedAt === null || (Number.isFinite(owner.finishedAt) && owner.finishedAt >= 0 && owner.finishedAt <= value.generatedAt)) && (owner.state !== 'finished' || Number.isFinite(owner.finishedAt)) && Array.isArray(owner.taskIds) && owner.taskIds.length && owner.taskIds.every(id => typeof id === 'string' && id.trim()))
    || (value.extraExcludedRoots !== undefined && (!Array.isArray(value.extraExcludedRoots) || !value.extraExcludedRoots.every(absolute)))) return 'owners-invalid'
  if (now - value.generatedAt >= WORKTREE_CACHES.manifestMaxAgeMs || value.generatedAt > now) return 'owners-stale'
  return null
}
function git(args, cwd, { timeout = 30000 } = {}) {
  return new Promise((accept, reject) => {
    execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }, timeout, maxBuffer: 64 * 1024 ** 2 }, (error, stdout) => {
      if (error) reject(error)
      else accept(stdout)
    })
  })
}
function porcelain(stdout) {
  const invalid = () => { throw new Error('Invalid worktree registration') }
  if (typeof stdout !== 'string' || !stdout.endsWith('\0\0') || stdout.includes('\ufffd')) invalid()
  return stdout.slice(0, -2).split('\0\0').map(block => {
    const [first, ...fields] = block.split('\0')
    const path = first.slice(9)
    if (!first.startsWith('worktree ') || !absolute(path) || resolve(path) !== path) invalid()
    const record = { path }
    for (const field of fields) {
      const name = field.split(' ')[0]
      if (!/^(HEAD (?:[0-9a-f]{40}|[0-9a-f]{64})|branch refs\/.+|detached|bare|(?:locked|prunable)(?: .*)?)$/s.test(field) || record[name]) invalid()
      record[name] = true
    }
    if (record.bare ? record.HEAD || record.branch || record.detached : !record.HEAD || !!record.branch === !!record.detached) invalid()
    return record
  })
}

function metadataLine(path) {
  const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
  const before = lstatSync(path, { bigint: true })
  if (!regularFile(before) || before.size > READ_LIMIT) throw new Error('Invalid metadata')
  const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
  try {
    const token = stamp(before)
    const bytes = Buffer.alloc(Number(before.size) + 1)
    if (stamp(proofStat(fd, { bigint: true })) !== token || readProof(fd, bytes) !== bytes.length - 1 ||
        stamp(proofStat(fd, { bigint: true })) !== token || stamp(lstatSync(path, { bigint: true })) !== token) throw new Error('Unstable metadata')
    const value = bytes.toString('utf8', 0, bytes.length - 1).replace(/\r?\n$/, '')
    if (!value || /[\r\n\0\ufffd]/.test(value)) throw new Error('Invalid metadata line')
    return { value, token }
  } finally { closeProof(fd) }
}

function directoryKey(path) {
  if (!realDir(lstatSync(path)) || realpathSync(path) !== path) throw new Error('Invalid repository directory')
  return identity(path)
}

// Only ENOENT below a real, stable ancestor proves absence. Never follow a
// symlink or fold a non-directory, permission error or loop into this case.
function missingBoundary(path) {
  const { ancestor, resolved } = ownerLocation(path)
  if (resolved !== path || ancestor === path) throw new Error('Uncertain missing repository')
  const key = directoryKey(ancestor)
  try { lstatSync(path) } catch (error) {
    if (error.code === 'ENOENT' && directoryKey(ancestor) === key) return [ancestor, key, relative(ancestor, path)]
    throw error
  }
  throw new Error('Repository appeared')
}

// Git resolves each path component before applying '..'. A lexical
// normalization alone could skip a symlink or a non-directory.
function metadataPath(base, value) {
  let current = isAbsolute(value) ? sep : base
  for (const part of value.split(sep)) {
    if (part === '..') directoryKey(current)
    current = resolve(current, part)
  }
  return current
}

function checkout(path) {
  const key = directoryKey(path), pointer = join(path, '.git')
  const observe = (kind, admin, common, evidence) => {
    if (directoryKey(path) !== key) throw new Error('Checkout changed')
    return { key, kind, admin, common, token: JSON.stringify([key, kind, admin, common, ...evidence]) }
  }
  if (realDir(lstatSync(pointer))) return observe('main-checkout', pointer, pointer, [directoryKey(pointer)])
  const line = metadataLine(pointer)
  const match = /^gitdir: (.+)$/.exec(line.value)
  if (!match) throw new Error('Invalid repository pointer')
  const admin = metadataPath(path, match[1])
  const common = dirname(dirname(admin)), linkedShape = basename(dirname(admin)) === 'worktrees'
  let adminKey
  try { adminKey = directoryKey(admin) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const absent = linkedShape ? common : admin
    return observe(linkedShape ? 'stale-gitdir' : 'missing-admin', admin, absent, [line.token, missingBoundary(absent)])
  }
  const shared = join(admin, 'commondir'), back = join(admin, 'gitdir')
  if (!lexicalExists(shared)) {
    if (linkedShape || lexicalExists(back) || !regularFile(lstatSync(join(admin, 'HEAD'))) ||
        !realDir(lstatSync(join(admin, 'objects'))) || !realDir(lstatSync(join(admin, 'refs')))) throw new Error('Missing common directory')
    return observe('main-checkout', admin, admin, [line.token, adminKey])
  }
  const commonLine = metadataLine(shared), backLine = metadataLine(back)
  if (!linkedShape || metadataPath(admin, commonLine.value) !== common || metadataPath(admin, backLine.value) !== pointer) throw new Error('Conflicting repository pointer')
  return observe('linked', admin, common, [line.token, adminKey, directoryKey(common), commonLine.token, backLine.token])
}

async function discover(manifest, deps) {
  const candidates = new Map(), main = new Set(), repos = new Set(), discoveryErrors = [], failedRoots = []
  const unresolved = [], repositoryRoots = new Map(), mains = new Map(), boundaries = new Map()
  const declared = new Set(), aliases = new Map()
  // A path that is absent today can become an alias of any checkout.
  // Index the deepest existing prefix once and probe the first missing
  // component. Even a link with a still-missing descendant changes ownership.
  const anchors = new Map()
  const locate = (path, active = false) => {
    const location = ownerLocation(path)
    const { prefix, ancestor, resolved } = location
    if (active || resolved !== ancestor) {
      const key = identity(ancestor)
      if (!anchors.has(prefix)) anchors.set(prefix, { ancestor, key, missing: new Set() })
      const anchor = anchors.get(prefix)
      if (anchor.ancestor !== ancestor || anchor.key !== key) throw new Error('Changed ownership boundary')
      if (resolved !== ancestor) anchor.missing.add(join(ancestor, relative(ancestor, resolved).split(sep)[0]))
    }
    return location
  }
  let unbounded = false
  const fail = (path, error, fatal = false) => {
    unbounded ||= fatal
    if (failedRoots.includes(path)) return
    failedRoots.push(path)
    discoveryErrors.push({ name: path, error: errorText(error) })
  }
  const add = (typedPath, source, locked = false, repo) => {
    const path = realpathSync(typedPath), key = directoryKey(path)
    let entry = candidates.get(key)
    if (!entry) {
      entry = { path, key, aliases: new Set([path]), registrations: new Map(), sources: new Set(), locked }
      candidates.set(key, entry)
      try {
        entry.meta = checkout(path)
        const { kind } = entry.meta
        if (kind === 'main-checkout') main.add(key)
        if (kind === 'stale-gitdir' || kind === 'missing-admin') boundaries.set(path, entry)
      } catch (error) {
        fail(path, error, true)
      }
    }
    entry.aliases.add(typedPath)
    if (repo) {
      if (!entry.registrations.has(repo)) entry.registrations.set(repo, new Set())
      entry.registrations.get(repo).add(typedPath)
      if (typedPath !== path) aliases.set(typedPath, path)
    }
    entry.sources.add(source)
    entry.locked ||= locked
    return entry
  }
  const repository = typed => {
    const entry = add(typed, 'repository')
    repos.add(entry.path)
    if (entry.meta?.kind === 'main-checkout') {
      const prior = mains.get(entry.meta.common)
      if (prior && prior !== entry.path) fail(entry.path, new Error('Conflicting main checkouts'), true)
      mains.set(entry.meta.common, entry.path)
    }
  }
  for (const root of manifest.repositories) {
    const { ancestor, resolved } = locate(root)
    if (ancestor !== resolved) { fail(root, new Error('Missing repository')); continue }
    directoryKey(resolved)
    if (resolved !== root) aliases.set(root, resolved)
    declared.add(resolved)
    main.add(identity(resolved))
    if (lexicalExists(join(root, '.git'))) repository(root)
    for (const child of readdirSync(root)) {
      const path = join(root, child)
      if (realDir(lstatSync(path)) && lexicalExists(join(path, '.git'))) repository(path)
    }
  }
  for (const repo of repos) {
    const entry = candidates.get(identity(repo)), meta = entry.meta
    if (!meta || meta.kind === 'stale-gitdir' || meta.kind === 'missing-admin') {
      repositoryRoots.set(entry.key, repo)
      continue
    }
    try {
      const records = porcelain(await deps.git(['worktree', 'list', '--porcelain', '-z'], repo))
      const root = mains.get(meta.common) ?? realpathSync(records[0].path)
      const first = realpathSync(records[0].path)
      if ((first !== root && first !== meta.common) || records[0].prunable) throw new Error('Conflicting main registration')
      if (first !== meta.common) {
        const primary = checkout(root)
        if (primary.kind !== 'main-checkout' || primary.common !== meta.common) throw new Error('Unknown main registration')
      }
      if (meta.kind === 'linked' && !records.slice(1).some(r => !r.prunable && canonical(r.path) === repo)) {
        throw new Error('Missing checkout registration')
      }
      if (checkout(repo).token !== meta.token) throw new Error('Changed repository')
      if (root !== meta.common) add(root, 'primary')
      main.add(identity(root))
      repositoryRoots.set(identity(root), root)
      const listed = new Set()
      for (const record of records.slice(1)) {
        const { path } = record
        if (record.prunable || record.bare || !lexicalExists(path)) unresolved.push({ path, root })
        else {
          const linked = add(path, 'registered', !!record.locked, root)
          if (listed.has(linked.key) || linked.meta?.common !== meta.common || linked.meta.kind !== 'linked') linked.conflict = true
          listed.add(linked.key)
        }
      }
    } catch (error) {
      repositoryRoots.set(entry.key, repo)
      main.add(entry.key)
      fail(repo, error)
      // Retain aliases even when Git did not return a usable list. If any
      // administrative record cannot be bounded, no independent work is safe.
      const folder = join(meta.common, 'worktrees')
      if (lexicalExists(folder)) {
        directoryKey(folder)
        for (const name of readdirSync(folder)) {
          const admin = join(folder, name)
          directoryKey(admin)
          const back = metadataPath(admin, metadataLine(join(admin, 'gitdir')).value)
          if (basename(back) !== '.git') throw new Error('Unknown registration boundary')
          unresolved.push({ path: dirname(back), root: repo })
        }
      }
    }
  }
  const fixed = ['atelier-work', 'worktrees', 'atelier-worktrees'].map(name => join(manifest.home, name))
  const roots = new Set(fixed)
  for (const repo of repos) { roots.add(join(repo, '.worktrees')); roots.add(repo + '-worktrees') }
  for (const root of roots) {
    if (!lexicalExists(root)) continue
    const resolved = realpathSync(root)
    directoryKey(resolved)
    for (const child of readdirSync(resolved)) {
      const path = join(root, child), stat = lstatSync(path)
      if (stat.isSymbolicLink()) { aliases.set(path, realpathSync(path)); continue }
      if (!realDir(stat)) continue
      if (lexicalExists(join(path, '.git'))) add(path, 'root')
      if (root === fixed[0] && main.has(identity(path))) roots.add(path)
    }
  }
  for (const owner of manifest.owned) if (lexicalExists(join(owner.path, '.git'))) add(owner.path, 'owned')
  const stale = new Set()
  const excluded = excludedPaths(manifest)
  for (const entry of boundaries.values()) {
    const { path, meta } = entry
    // An owner-only link and its missing common repository may both be
    // contained in the same protected output tree. Index its aliases too.
    const enclosed = excluded.some(root => inside(path, root) && inside(meta.common, root) &&
      lexicalExists(root) && directoryKey(root))
    const bounded = !declared.has(path) && (enclosed || declared.has(dirname(path)) || entry.registrations.size ||
      [...repos].some(root => protectedInside(path, root) || protectedInside(path, root + '-worktrees')))
    if (!bounded || meta.kind !== 'stale-gitdir') fail(path, new Error('Missing Git directory'), !bounded)
    else { stale.add(entry); failedRoots.push(path) }
  }
  // Validate every observation again after asynchronous enumeration. Later
  // checks touch only missing boundaries and the current group's dependencies.
  const intact = () => {
    for (const [prefix, { ancestor, key, missing }] of anchors) {
      if (realpathSync(prefix) !== ancestor || identity(ancestor) !== key) return false
      for (const path of missing) if (lstatSync(path, { throwIfNoEntry: false })) return false
    }
    for (const [alias, resolved] of aliases) if (realpathSync(alias) !== resolved) return false
    for (const entry of boundaries.values()) {
      if (checkout(entry.path).token !== entry.meta.token || [...entry.aliases].some(alias => realpathSync(alias) !== entry.path)) return false
    }
    return true
  }
  for (const entry of candidates.values()) {
    if (entry.meta && checkout(entry.path).token !== entry.meta.token) fail(entry.path, new Error('Changed checkout'), true)
  }
  bindPeers(manifest, candidates, repositoryRoots, main, failedRoots, unresolved, fixed, aliases, locate)
  const list = [...candidates.values()].sort((a, b) => Number(a.excluded) - Number(b.excluded) || a.path.localeCompare(b.path))
  const exclusions = {}
  for (const entry of list) {
    entry.exclusion = stale.has(entry) ? 'stale-gitdir' : entry.meta?.kind === 'main-checkout' ? 'main-checkout' :
      entry.excluded || entry.failed || entry.locked || entry.group.unsafe ? 'protected-group' : null
    if (entry.exclusion) increment(exclusions, entry.exclusion)
  }
  return { byIdentity: candidates, candidates: list, discoveryErrors, exclusions, unbounded, intact,
    boundary: JSON.stringify([...boundaries.values()].map(e => [e.path, e.meta.token, [...e.aliases].sort()]).sort()) }
}
// The inventory is a veto index. Only an actual ancestor identity can confer
// ownership. Missing descendants and uncertain registrations may only retain.
function bindPeers(manifest, candidates, repos, main, failedRoots, unresolved, roots, links, locate) {
  const broad = new Set([manifest.home, ...roots].map(canonical))
  const projects = new Map(), groups = new Map()
  const aliases = manifest.repositories.map(path => [path, ownerLocation(path).resolved])
  const declarations = new Set(aliases.map(([, path]) => path))
  const projectFor = repo => {
    const parent = dirname(repo)
    if (broad.has(parent) || parent === '/') return repo
    if (declarations.has(parent) || [...repos.values()].some(other => other !== repo && dirname(other) === parent)) return parent
    // A sibling need not be declared. It may only veto, never supply targets.
    for (const name of readdirSync(parent)) {
      const peer = join(parent, name)
      if (peer !== repo && (lexicalExists(join(peer, '.git')) || lexicalExists(join(peer, '.worktrees')) || name.endsWith('-worktrees'))) return parent
    }
    return repo
  }
  function project(root) {
    const key = identity(root)
    if (!projects.has(key)) projects.set(key, { key, root, layouts: new Set([root]), repositories: new Set() })
    return projects.get(key)
  }
  const repoProjects = new Map()
  for (const repo of repos.values()) {
    const p = project(projectFor(repo))
    repoProjects.set(repo, p)
    p.repositories.add(repo)
    p.layouts.add(join(repo, '.worktrees'))
    p.layouts.add(repo + '-worktrees')
  }
  for (const p of projects.values()) {
    for (const child of readdirSync(p.root)) {
      const path = join(p.root, child)
      if (child.endsWith('-worktrees')) p.layouts.add(path)
      if (lexicalExists(join(path, '.worktrees')) || lexicalExists(join(path, '.git'))) p.layouts.add(join(path, '.worktrees'))
    }
  }
  const group = (p, leaf) => {
    const id = p.key + '/' + protectionKey(leaf)
    if (!groups.has(id)) groups.set(id, { id, project: p, members: [], leaf: protectionKey(leaf) })
    return groups.get(id)
  }
  const owners = new Map(), exclusions = excludedPaths(manifest)
  const homeIdentity = identity(canonical(manifest.home))
  const locations = new Map(manifest.owned.map(owner => [owner, locate(owner.path, owner.state === 'active')]))
  for (const [owner, { prefix, ancestor, resolved }] of locations) {
    if (owner.path !== resolved) links.set(prefix, ancestor)
    for (const id of ancestorIdentities(ancestor)) {
      const entry = candidates.get(id)
      if (!entry) continue
      if (!owners.has(id)) owners.set(id, [])
      owners.get(id).push(owner)
      for (let path = owner.path; path !== dirname(path); path = dirname(path)) {
        if (lexicalExists(path) && identity(canonical(path)) === id) { entry.aliases.add(path); break }
      }
    }
  }
  // Resolve layouts in both directions. An alias discovered outside the
  // registration list can veto a peer but never grant it an owner.
  const layoutIndex = new Map()
  const index = (path, p) => {
    const key = protectionKey(path)
    if (!layoutIndex.has(key)) layoutIndex.set(key, new Set())
    layoutIndex.get(key).add(p)
  }
  for (const p of projects.values()) for (const layout of p.layouts) {
    index(layout, p)
    const { resolved, ancestor } = ownerLocation(layout)
    index(resolved, p)
    if (ancestor !== resolved) continue
    for (const name of readdirSync(resolved)) {
      const path = join(layout, name)
      if (lstatSync(path).isSymbolicLink()) links.set(path, realpathSync(path))
    }
  }
  for (const [typed, resolved] of links) {
    for (const id of ancestorIdentities(resolved)) {
      const entry = candidates.get(id)
      if (!entry) continue
      if (entry.path === resolved) entry.aliases.add(typed)
      else if (!owners.get(id)?.some(owner => inside(owner.path, typed))) entry.conflict = true
    }
  }
  function matching(path, visit) {
    const parent = dirname(path), keys = [parent]
    if (protectionKey(basename(parent)) === '.worktrees') keys.push(dirname(dirname(parent)))
    if (protectionKey(parent).endsWith('-worktrees')) keys.push(dirname(parent))
    for (const key of keys) for (const p of layoutIndex.get(protectionKey(key)) || []) visit(p, basename(path))
  }
  const pathsOf = path => new Set([path, locate(path).resolved])
  const failed = new Set()
  for (const root of failedRoots) {
    for (const alias of pathsOf(root)) failed.add(alias)
    for (const entry of candidates.values()) if (entry.path === root) {
      for (const alias of entry.aliases) failed.add(alias)
    }
  }
  const sharedLayouts = new Set(roots.map(canonical))
  // A missing declared checkout can share a layout name with a global
  // worktree root. Only independent Git registrations disambiguate that case.
  const sharedMissing = new Set([...failed].filter(root => sharedLayouts.has(root + '-worktrees') && !lexicalExists(root)))
  const affected = (entry, root) => [...entry.aliases].some(path => protectedInside(path, root) ||
    ((!sharedMissing.has(root) || !entry.registrations.size) && protectedInside(path, root + '-worktrees')))
  for (const entry of candidates.values()) {
    entry.owners = owners.get(entry.key) || []
    for (const [typed, resolved] of aliases) {
      if (typed !== resolved && inside(entry.path, resolved)) entry.aliases.add(join(typed, relative(resolved, entry.path)))
    }
    const matches = new Set()
    const include = (p, leaf) => matches.add(group(p, leaf))
    // A registration outside any known layout still names a peer in the
    // declaring project. Keep each spelling paired with its own repository.
    for (const [repo, paths] of entry.registrations) {
      const p = repoProjects.get(repo)
      include(p, basename(entry.path))
      for (const path of paths) include(p, basename(path))
    }
    for (const path of entry.aliases) matching(path, include)
    if (!matches.size) include(project(entry.path), basename(entry.path))
    entry.registration = [...entry.registrations].map(([root, paths]) => {
      const source = candidates.get(identity(root))
      return [root, source?.meta?.token ?? checkout(root).token, [...paths].sort()]
    }).sort()
    entry.groups = matches
    entry.group = [...matches].sort((a, b) => a.id.localeCompare(b.id))[0]
    entry.failed = [...failed].some(root => affected(entry, root))
    entry.excluded = entry.path === '/' || entry.key === homeIdentity || main.has(entry.key) ||
      exclusions.some(root => [...entry.aliases].some(path => protectedInside(path, root)))
    for (const g of matches) {
      if (matches.size > 1 || entry.conflict || entry.registrations.size > 1) g.unsafe = 'conflicting-registration'
      g.members.push(entry)
    }
  }

  function related(path, visit) {
    for (const alias of pathsOf(path)) {
      for (let current = alias; current !== dirname(current); current = dirname(current)) {
        matching(current, (p, leaf) => {
          const g = groups.get(p.key + '/' + protectionKey(leaf))
          if (g) visit(g)
        })
      }
      for (const key of ancestorIdentities(ownerLocation(alias).ancestor)) {
        for (const g of candidates.get(key)?.groups || []) visit(g)
      }
    }
  }
  for (const owner of locations.keys()) related(owner.path, g => {
    if (!g.members.some(m => m.owners.includes(owner))) g.unsafe = 'unresolved-owner'
  })
  for (const { root, path } of unresolved) {
    related(path, g => { g.unsafe = 'unresolved-registration' })
    for (const alias of pathsOf(path)) {
      const g = groups.get(repoProjects.get(root)?.key + '/' + protectionKey(basename(alias)))
      if (g) g.unsafe = 'unresolved-registration'
    }
  }
  for (const root of failed) {
    related(root, g => { g.unsafe = 'discovery-failed' })
    for (const path of [root, join(root, '.worktrees'), root + '-worktrees']) {
      if (!lexicalExists(path)) continue
      for (const p of layoutIndex.get(protectionKey(realpathSync(path))) || []) {
        if (p.root === root || p.repositories.has(root)) continue
        for (const g of groups.values()) if (g.project === p) g.unsafe = 'discovery-failed'
      }
    }
  }
  for (const g of groups.values()) {
    const p = g.project
    if (g.members.length > 1 && g.members.some(m => m.registrations.size !== 1)) g.unsafe ||= 'unregistered-sibling'
    if ([...failed].some(root => root === p.root || p.repositories.has(root) &&
        g.members.some(m => [...m.aliases].some(path => protectedInside(path, p.root) || protectedInside(path, root + '-worktrees')) ||
          [...m.registrations.keys()].some(repo => repo !== p.root)))) g.unsafe ||= 'discovery-failed'
    if (g.members.some(m => m.failed || m.excluded || m.locked)) g.unsafe ||= 'protected'
    if (g.members.some(m => m.owners.some(o => o.state === 'active'))) g.unsafe ||= 'ownership'
  }
  // Propagate vetoes over every shared identity, independent of list order.
  const pending = [...groups.values()].filter(g => g.unsafe)
  for (const g of pending) for (const m of g.members) for (const other of m.groups) {
    if (!other.unsafe) { other.unsafe = g.unsafe; pending.push(other) }
  }
  for (const g of groups.values()) {
    g.fingerprint = JSON.stringify([g.id, g.unsafe, [...g.project.layouts].sort(), g.members.map(m => [
      m.key, m.path, m.locked, m.excluded, m.failed, m.meta?.token, [...m.aliases].sort(),
      [...m.groups].map(group => group.id).sort(), [...m.registration],
      m.owners.map(o => [o.path, o.state, o.finishedAt, [...o.taskIds].sort()]).sort()
    ]).sort()])
  }
}

function excludedPaths(manifest) {
  return [join(manifest.home, 'atelier'), manifest.stableCheckout, manifest.dataDir, join(manifest.home, 'Documents/Codex'),
    join(manifest.home, 'Library'), ...(manifest.extraExcludedRoots ?? [])].map(canonical)
}

function membershipIntact(group) {
  const { project, members, leaf } = group
  if (identity(project.root) !== project.key) return false
  const layouts = new Set(project.layouts)
  for (const name of readdirSync(project.root)) {
    if (name.endsWith('-worktrees')) layouts.add(join(project.root, name))
    if (project.repositories.size && !project.repositories.has(join(project.root, name))) layouts.add(join(project.root, name, '.worktrees'))
  }
  for (const folder of layouts) {
    if (!lexicalExists(folder)) continue
    if (!realDir(lstatSync(folder))) return false
    for (const name of readdirSync(folder)) {
      if (protectionKey(name) !== leaf) continue
      const path = join(folder, name)
      if (!members.some(m => m.key === identity(path))) return false
    }
  }
  return members.every(m => identity(m.path) === m.key && realpathSync(m.path) === m.path &&
    [...m.aliases].every(alias => realpathSync(alias) === m.path))
}

function nulFields(out) {
  if (typeof out !== 'string' || out.includes('\ufffd') || (out && !out.endsWith('\0'))) throw new Error('Invalid Git output')
  return out.split('\0').filter(Boolean)
}

function adminState(entry) {
  const pointer = join(entry.path, '.git')
  const { admin, common, token } = checkout(entry.path)
  if (entry.registrations.size !== 1 || token !== entry.meta.token) return null
  if (['locked', 'index.lock', 'MERGE_HEAD', 'REBASE_HEAD', 'rebase-apply', 'rebase-merge', 'CHERRY_PICK_HEAD', 'sequencer'].some(name => lexicalExists(join(admin, name)))) return null
  const [repo] = entry.registrations.keys(), dotGit = join(repo, '.git')
  if (checkout(repo).common !== common || !['HEAD', 'index'].every(name => regularFile(lstatSync(join(admin, name))))) return null
  const metadata = [pointer, common, admin, dotGit, ...['index', 'HEAD', 'commondir', 'gitdir'].map(name => join(admin, name))]
  const log = join(admin, 'logs/HEAD')
  if (lexicalExists(log)) metadata.push(log)
  return metadata.map(path => {
    const s = lstatSync(path, { bigint: true })
    return [s.dev, s.ino, s.mtimeNs, s.ctimeNs].join(':')
  }).join('/')
}

async function cleanGit(entry, deps) {
  const before = adminState(entry)
  if (!before) return false
  const status = await deps.git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'], entry.path)
  if (status !== '') return false
  const files = nulFields(await deps.git(['ls-files', '-v', '-z'], entry.path))
  return files.length > 0 && files.every(line => /^H .+/.test(line)) && adminState(entry) === before
}

async function checkPeers(entry, deps, scan, early = false) {
  const group = entry.group
  if (group.unsafe) return group.unsafe
  if (group.members.length > WORKTREE_CACHES.maxWorktrees) return 'walk-limit'
  try {
    if (!membershipIntact(group)) return 'membership-changed'
    const evidence = new Map()
    for (const peer of group.members) {
      if (peer.excluded || peer.failed || peer.locked) return 'protected'
      if (worktreeInUse(peer, scan)) return 'in-use'
      if (!early && group.members.length === 1) continue
      if (!peer.owners.length || peer.owners.some(o => o.state !== 'finished')) return 'ownership'
      const walk = walkWorktree(peer, deps)
      evidence.set(peer, [adminState(peer), walk.activityAt])
      if (walk.nested || !await cleanGit(peer, deps)) return 'unsafe-git'
      if (early && classifyWorktree({ owners: peer.owners, activityAt: walk.activityAt, now: deps.now() }).idleMs < WORKTREE_CACHES.pressureIdleMs) return 'recent-peer'
    }
    for (const [peer, [admin, activity]] of evidence) {
      const latest = walkWorktree(peer, deps)
      if (!admin || adminState(peer) !== admin || latest.activityAt !== activity || latest.nested) return 'peer-changed'
    }
    if (!membershipIntact(group)) return 'membership-changed'
  } catch (error) { return error.reason || 'inspection-failed' }
  return null
}

function walkWorktree(entry, limits = {}) {
  const { path } = entry
  const admin = unlockedAdmin(entry)
  let count = 0, activityAt = 0, nested = false
  const targets = [], fileTargets = new Set()
  const observe = stat => {
    if (!stat.isFile() && !stat.isSymbolicLink()) return
    if (!Number.isFinite(stat.mtimeMs) || stat.mtimeMs < 0) throw new Error('Invalid activity')
    activityAt = Math.max(activityAt, stat.mtimeMs)
  }
  const limit = () => { if (++count > Math.min(limits.maxWalkEntries ?? Infinity, WORKTREE_CACHES.maxWalkEntries)) throw Object.assign(new Error('Walk limit'), { reason: 'walk-limit' }) }
  function walk(parent, depth) {
    if (depth > WORKTREE_CACHES.maxWalkDepth) throw Object.assign(new Error('Walk depth limit'), { reason: 'walk-limit' })
    const entries = names(parent)
    let files, outerFiles, configNames
    const proofFiles = (directory, entries) => new Set([...entries].filter(name => isProofName(name) && regularFile(lstatSync(join(directory, name)))))
    const reads = new Map()
    const read = name => {
      if (!reads.has(name)) {
        let value = null
        try {
          const candidate = join(parent, name), stat = lstatSync(candidate)
          if (regularFile(stat) && stat.size <= READ_LIMIT) value = readFileSync(candidate, 'utf8')
        } catch { /* Missing or unreadable proof cannot authorize deletion. */ }
        reads.set(name, value)
      }
      return reads.get(name)
    }
    const proof = name => ({
      get files() { return files ??= proofFiles(parent, entries) },
      get outerFiles() { return outerFiles ??= basename(parent) === 'src' && depth > 0 ? proofFiles(dirname(parent), names(dirname(parent))) : new Set() },
      get configNames() { return configNames ??= [...entries].filter(entry => /^(electron\.)?vite\.config\.(js|mjs|cjs|ts|mts|cts)$/.test(entry)) },
      childFile: child => { try { return regularFile(lstatSync(join(parent, name, child))) } catch { return false } },
      read
    })
    for (const name of entries) {
      limit()
      const current = join(parent, name), stat = lstatSync(current)
      if (protectionKey(name) === '.git') { observe(stat); continue }
      if (protectionKey(name) === 'outputs') continue
      if (protectedName(name)) { observe(stat); continue }
      if (!realDir(stat)) {
        if (regularFile(stat) && matchCacheEntry(name, stat, proof(name)) === 'remove') { targets.push(current); fileTargets.add(current) }
        else observe(stat)
        continue
      }
      if (lexicalExists(join(current, '.git'))) { nested = true; continue }
      const match = matchCacheEntry(name, stat, proof(name))
      if (match === 'remove') targets.push(current)
      else if (match === 'derived-data') {
        for (const child of readdirSync(current)) {
          limit()
          const candidate = join(current, child), childStat = lstatSync(candidate)
          if (protectionKey(child) === 'logs') continue
          if (realDir(childStat)) targets.push(candidate)
          else observe(childStat)
        }
      } else walk(current, depth + 1)
    }
  }
  walk(path, 0)
  unlockedAdmin(entry)
  // These metadata paths are expressly resolved for activity, never deletion.
  for (const name of ['HEAD', 'index', 'logs/HEAD']) if (lexicalExists(join(admin, name))) observe(lstatSync(join(admin, name)))
  return { targets, fileTargets, activityAt, nested, admin }
}

// Ordinary singleton caches may coexist with edits. Recheck the live lock
// separately from the stricter clean-worktree proof after the last inspection.
function unlockedAdmin(entry) {
  try {
    const { admin, token, kind } = checkout(entry.path)
    if (kind !== 'linked' || entry.meta.token !== token ||
        entry.registration.some(([root, expected]) => checkout(root).token !== expected)) throw new Error('Changed Git directory')
    if (lexicalExists(join(admin, 'locked'))) throw Object.assign(new Error('Locked worktree'), { reason: 'git-locked' })
    return admin
  } catch (error) { throw Object.assign(error, { phase: 'admin' }) }
}
function safeTarget(path, root, file = false) {
  if (path === root || !inside(path, root)) return false
  // Recheck the full ancestor chain after awaited git/process calls; a replaced
  // parent must not turn a lexical child into a traversal outside the worktree.
  const parts = path.split(sep).filter(Boolean)
  for (const segment of parts.map((_, i) => sep + parts.slice(0, i + 1).join(sep))) {
    if (!lexicalExists(segment)) return false
    const stat = lstatSync(segment)
    if (!(file && segment === path ? regularFile(stat) : realDir(stat))) return false
  }
  return true
}

function inspectTarget(path) {
  if (protectedName(basename(path))) return 'protected-content'
  if (regularFile(lstatSync(path))) return null
  let count = 0
  // A separate bound permits dependency trees larger than the source walk,
  // while refusing unexpectedly huge or pathological trees conservatively.
  const maxEntries = WORKTREE_CACHES.maxWalkEntries * 10
  function walk(parent, depth) {
    if (depth > 100) return 'walk-limit'
    for (const name of readdirSync(parent)) {
      if (++count > maxEntries) return 'walk-limit'
      // Root evidence stays protected; deeper package contents may share its names.
      if (protectionKey(name) === '.git' || (depth === 0 && protectedName(name))) return 'protected-content'
      const child = join(parent, name), stat = lstatSync(child)
      if (realDir(stat)) { const reason = walk(child, depth + 1); if (reason) return reason }
    }
    return null
  }
  return walk(path, 0)
}

async function ignoredTargets(entry, paths, deps, result) {
  const files = nulFields(await deps.git(['ls-files', '-z'], entry.path))
  const tracked = files.map(protectionKey)
  let targets = paths.filter(path => {
    const prefix = protectionKey(relative(entry.path, path))
    if (tracked.some(file => file === prefix || file.startsWith(prefix + '/'))) { result.kept.push({ name: path, reason: 'tracked-files' }); return false }
    return true
  })
  // Internal .gitignore files (uv, mypy, pytest) ignore content, not
  // the cache root. Ask Git for any untracked, non-ignored content.
  if (targets.length) {
    const prefixes = targets.map(path => protectionKey(relative(entry.path, path)))
    const visible = []
    for (let i = 0; i < targets.length; i += IGNORE_PROOF_BATCH) {
      const specs = targets.slice(i, i + IGNORE_PROOF_BATCH).map(path => `:(literal)${relative(entry.path, path)}`)
      const out = await deps.git(['ls-files', '-z', '--others', '--exclude-standard', '--directory', '--no-empty-directory', '--', ...specs], entry.path)
      for (const name of nulFields(out)) visible.push(protectionKey(name.replace(/\/$/, '')))
    }
    targets = targets.filter((path, index) => {
      const prefix = prefixes[index]
      if (visible.some(name => name === prefix || name.startsWith(prefix + '/') || prefix.startsWith(name + '/'))) { result.kept.push({ name: path, reason: 'not-ignored' }); return false }
      return true
    })
  }
  return { targets, tracked: new Set(files) }
}

function measureTree(path) {
  let bytes = 0
  const walk = current => {
    const stat = lstatSync(current)
    bytes += stat.blocks * 512
    if (realDir(stat)) for (const name of readdirSync(current)) walk(join(current, name))
  }
  walk(path)
  return bytes
}
function statusEntries(stdout) {
  const fields = stdout.split('\0'), entries = []
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue
    entries.push({ code: fields[i].slice(0, 2), name: fields[i].slice(3) })
    // Porcelain v1 -z writes a rename or copy source as the next field.
    if (/[RC]/.test(fields[i][0])) i++
  }
  return entries
}
// Fetch and list remote heads once per repository. A failure leaves only the
// existing remote-tracking refs as proof.
function repositoryState(common, cwd, deps, cache, removal) {
  if (!cache.has(common)) cache.set(common, (async () => {
    const heads = new Map()
    try {
      const remotes = (await deps.git(['remote'], cwd)).split('\n').filter(Boolean)
      if (!remotes.length) throw new Error('No remote')
      for (const remote of remotes) await deps.git(['fetch', '--quiet', '--no-tags', remote], cwd, { timeout: WORKTREE_CACHES.fetchTimeoutMs })
      for (const remote of remotes) for (const line of (await deps.git(['ls-remote', '--heads', remote], cwd, { timeout: WORKTREE_CACHES.fetchTimeoutMs })).split('\n').filter(Boolean)) {
        const [sha, ref] = line.split('\t')
        if (ref?.startsWith('refs/heads/')) heads.set(`refs/remotes/${remote}/${ref.slice(11)}`, sha)
      }
      return { verified: true, heads }
    } catch (error) { removal.fetchErrors.push({ name: common, error: errorText(error) }); return { verified: false, heads } }
  })())
  return cache.get(common)
}
async function linkedRepository(entry, deps) {
  const [common, gitDir] = (await deps.git(['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'], entry.path)).trim().split('\n')
  if (![common, gitDir].every(absolute) || canonical(common) !== entry.meta.common || canonical(gitDir) !== unlockedAdmin(entry)) {
    throw new Error('Conflicting repository identity')
  }
  return { common: entry.meta.common }
}
/** Local Git reads only; the caller fetches `remote` first. Resolves to a
 * removal plan only when Git proves the whole worktree can be recreated from
 * its remote; otherwise to the first retain reason. */
async function proveReconstructible(entry, walked, allowed, deps, common, remote) {
  if (walked.nested) return { reason: 'nested-repository' }
  const record = porcelain(await deps.git(['worktree', 'list', '--porcelain', '-z'], common)).slice(1)
    .find(item => absolute(item.path) && lexicalExists(item.path) && identity(canonical(item.path)) === entry.key)
  if (!record || record.prunable || record.bare) return { reason: 'not-linked' }
  if (record.locked) return { reason: 'git-locked' }
  const blocking = []
  for (const { code, name } of statusEntries(await deps.git(['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal'], entry.path))) {
    if (code === '??') return { reason: 'untracked-files' }
    if (code !== '!!') return { reason: 'uncommitted-changes' }
    if (!allowed(join(entry.path, name.replace(/\/$/, '')))) blocking.push(name)
  }
  if (blocking.length) return { reason: 'ignored-content', blocking }
  // Assume-unchanged and skip-worktree entries hide edits from git status.
  if ((await deps.git(['ls-files', '-v', '-z'], entry.path)).split('\0').some(line => /^[a-zS]/.test(line))) return { reason: 'hidden-index-flags' }
  if ((await deps.git(['for-each-ref', '--format=%(refname)', 'refs/worktree', 'refs/bisect', 'refs/rewritten'], entry.path)).trim()) return { reason: 'worktree-refs' }
  const head = (await deps.git(['rev-parse', '--verify', 'HEAD'], entry.path)).trim(), branch = (await deps.git(['rev-parse', '--abbrev-ref', 'HEAD'], entry.path)).trim()
  const label = branch === 'HEAD' ? '(no branch)' : branch
  // refs/stash is shared by all worktrees; a stash on this branch or HEAD belongs here.
  const stashes = (await deps.git(['stash', 'list', '--format=%P%x09%gs'], entry.path)).split('\n').filter(Boolean)
  if (stashes.some(line => { const [parents, subject = ''] = line.split('\t'); return parents.split(' ')[0] === head || subject.startsWith(`WIP on ${label}:`) || subject.startsWith(`On ${label}:`) })) return { reason: 'stash' }
  const containing = (await deps.git(['for-each-ref', '--contains', head, '--format=%(refname)%09%(objectname)', 'refs/remotes'], entry.path)).split('\n').filter(Boolean).map(line => line.split('\t'))
  if (!containing.length) return { reason: 'unpushed-commits' }
  const plan = { common, path: record.path, head, branch }
  if (!remote.verified) return { ...plan, proof: 'tracking-refs' }
  // After a successful fetch, the remote itself must still have a containing head.
  if (containing.some(([ref, sha]) => remote.heads.get(ref) === sha)) return { ...plan, proof: 'remote-verified' }
  return { reason: 'remote-unverified' }
}

const pressureNames = new Set(['.venv', '.mypy_cache', 'node_modules'])
const pressureTargets = (entry, walk) => walk.targets.filter(path => dirname(path) === entry.path && pressureNames.has(basename(path)))

function enabled(data, pressure = false) {
  for (const name of ['disabled', 'worktree-caches.disabled', ...(pressure ? ['worktree-pressure.disabled'] : [])]) {
    try { lstatSync(join(data, 'artifact-retention', name)); return false }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return true
}

function freeBytes(data, deps) {
  try {
    const { bavail, bsize } = deps.statfs(data)
    const bytes = Number(bavail) * Number(bsize)
    if (Number.isSafeInteger(bytes) && bytes >= 0 && bsize > 0) return bytes
  } catch { /* Free space is unknown. */ }
  return null
}

function sampleVolume(data, deps) {
  try {
    const { blocks, bavail, bsize } = deps.statfs(data, { bigint: true })
    const integer = v => typeof v === 'bigint' || Number.isSafeInteger(v)
    if (![blocks, bavail, bsize].every(integer) || blocks <= 0 || bsize <= 0 || bavail < 0 || BigInt(bavail) > BigInt(blocks)) return null
    const available = Number(BigInt(bavail) * BigInt(bsize))
    if (Number.isSafeInteger(available)) return { available, high: 10n * BigInt(bavail) <= BigInt(blocks) }
  } catch { /* A failed sample never grants permission. */ }
  return null
}

function rootsOf(m) {
  return JSON.stringify([m.home, m.dataDir, m.stableCheckout, [...m.repositories].sort(), [...(m.extraExcludedRoots ?? [])].sort()])
}

function projectEvidence(path) {
  return ['pyproject.toml', 'uv.lock', 'setup.cfg', 'setup.py', 'package.json', 'package-lock.json'].map(file => {
    const target = join(path, file)
    if (!lexicalExists(target)) return '-'
    const s = lstatSync(target, { bigint: true })
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
  }).join('/')
}

function collectPressure(entry, walked, record, idleMs, queue, now) {
  if (record.owner !== 'finished' || idleMs < WORKTREE_CACHES.pressureIdleMs || walked.nested || entry.registrations.size !== 1) return
  const targets = pressureTargets(entry, walked)
  if (!targets.length) return
  const admin = adminState(entry)
  if (!admin) return
  for (const path of targets) {
    const stat = lstatSync(path)
    const last = Math.max(now - idleMs, stat.mtimeMs)
    if (now - last < WORKTREE_CACHES.pressureIdleMs) continue
    queue.push({ entry, path, record, last, key: identity(path), admin, project: projectEvidence(entry.path) })
  }
}

function protectedPayload(entries) {
  for (const path of entries.keys()) {
    const name = protectionKey(basename(path))
    if (name === '.git' || name.startsWith('.env') || /^(?:\.aws|\.ssh|\.gnupg|\.docker|\.kube|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|secrets?|backups?|evidence|coresimulator|simulator)$/.test(name) ||
        /\.(?:key|pem|p12|pfx|kdbx|bak|backup|zip|7z|rar|tar|tgz|tar\.(?:gz|xz|bz2))$/.test(name)) return true
    if (name === 'outputs' && !/(?:^|\/)(?:site-packages|node_modules)\/outputs$/i.test(path) && path !== 'outputs') return true
  }
  return false
}

function increment(counts, code) {
  counts[code] = (counts[code] || 0) + 1
}

const pressureBlocker = {
  'invalid-volume': 'volume', 'owners-stale': 'ownership', budget: 'budget', disabled: 'interrupted',
  'process-expired': 'process', 'process-scan-failed': 'process', 'refresh-error': 'refresh', 'partial-failure': 'deletion'
}

function pressureSummary(mode) {
  return { mode, reason: mode === 'off' ? 'caller-excluded' : 'no-candidates', considered: 0, planned: 0, deleted: 0,
    deferred: 0, failed: 0, allocatedBytes: 0, availableBefore: null, availableAfter: null, deltaBytes: null }
}

async function pressurePass({ data, deps, manifest, report, result, started, queue, refreshScan, scanState, initial, markIncomplete }) {
  const p = result.pressure
  if (p.mode === 'off') return
  queue.sort((a, b) => a.last - b.last || a.path.localeCompare(b.path))
  p.deferred = queue.length
  const stop = (reason, failed = false) => {
    p.reason = reason
    if (failed) markIncomplete(pressureBlocker[reason] || 'pressure-inspection')
    return false
  }
  const sample = initial => {
    const value = sampleVolume(data, deps)
    if (initial) p.availableBefore = value?.available ?? null
    if (!value) return stop('invalid-volume', true)
    return value.high || stop(initial ? 'below-threshold' : 'relief')
  }
  let refreshed, previous = started
  const current = () => {
    const now = deps.now()
    if (now < previous || now - manifest.generatedAt >= WORKTREE_CACHES.manifestMaxAgeMs ||
        (refreshed && (refreshed.generatedAt > now || now - refreshed.generatedAt >= WORKTREE_CACHES.manifestMaxAgeMs))) return stop('owners-stale', true)
    previous = now
    if (now - started >= WORKTREE_CACHES.runBudgetMs) return stop('budget', true)
    if (!enabled(data, true)) return stop('disabled', true)
    return true
  }
  const canMutate = () => current() && (deps.now() - scanState().at < WORKTREE_CACHES.scanMaxAgeMs || stop('process-expired', true))
  const decide = (item, reason) => {
    const { record, path } = item
    ;(record.pressure ??= []).push({ name: path, reason })
    if (reason === 'planned' || reason === 'deleted') {
      record.decision = reason === 'planned' ? 'planned' : 'pruned'
      record.reason = 'pressure'
    } else result.kept.push({ name: path, reason })
  }
  let active
  try {
    if (!enabled(data, true)) return stop('disabled', true)
    if (report.availableBefore === null) return stop('invalid-volume')
    if (report.incomplete || result.status !== 'pruned' || result.deferred || result.failed.length || report.domains['worktree-removal'].failed.length) return stop('ordinary-incomplete')
    if (!sample(true) || !current() || !queue.length) return
    const requestAt = deps.now()
    let inventory
    try {
      refreshed = await deps.refreshOwners(Math.min(90_000, started + WORKTREE_CACHES.runBudgetMs - requestAt))
      const now = deps.now()
      if (now - requestAt >= 90_000 || validateManifest(refreshed, now) || refreshed.generatedAt < requestAt ||
          refreshed.generatedAt <= manifest.generatedAt || rootsOf(refreshed) !== rootsOf(manifest)) return stop('refresh-error', true)
      if (!current()) return
      inventory = await discover(refreshed, deps)
      if (inventory.unbounded || inventory.discoveryErrors.length || inventory.boundary !== initial.boundary ||
          !initial.intact() || !inventory.intact()) return stop('refresh-error', true)
    } catch { return stop('refresh-error', true) }
    try { await refreshScan() } catch { return stop('process-scan-failed', true) }
    const device = lstatSync(data, { bigint: true }).dev
    const slots = queue.slice(0, WORKTREE_CACHES.maxPressureTargets)
    const lastInGroup = new Map(slots.map(item => [item.entry.group.id, item]))
    const inspected = new Map()
    const inspect = path => inspectGuard(path, device, canMutate, deps.maxTargetEntries)
    // A peer's activity proof consumes its own slot. Never walk an extra
    // subtree for a group spanning the cap, or replace a rejected slot.
    const inspectGroup = entry => {
      const paths = entry.group.members.flatMap(peer => pressureTargets(peer, walkWorktree(peer, deps)))
      if (paths.some(path => !slots.some(item => item.path === path))) return 'peer-deferred'
      for (const path of paths) {
        if (!inspected.has(path)) {
          if (!canMutate()) return 'interrupted'
          p.considered++
          inspected.set(path, null)
          inspected.set(path, inspect(path))
        }
        const proof = inspected.get(path)
        if (!proof || deps.now() - proof.activityAt < WORKTREE_CACHES.pressureIdleMs) return 'recent-cache'
      }
      return null
    }
    for (const item of slots) {
      if (!current() || !sample(false)) return
      active = item
      const { path, record } = item, entry = inventory.byIdentity.get(item.entry.key)
      let reason
      try {
        if (!initial.intact() || !inventory.intact()) return stop('refresh-error', true)
        if (!entry || entry.group.unsafe || entry.group.fingerprint !== item.entry.group.fingerprint || !item.admin || item.admin !== adminState(entry) || item.project !== projectEvidence(entry.path) ||
            !safeTarget(path, entry.path) || item.key !== identity(path)) reason = 'ownership-changed'
        if (!reason) reason = inspectGroup(entry)
        if (report.incomplete) return
        const guard = inspected.get(path)
        if (!reason && (!guard || protectedPayload(guard.entries))) reason = 'protected-content'
        if (!reason) {
          const { targets, tracked } = await ignoredTargets(entry, [path], deps, { kept: [] })
          if (!targets.length || !proveCache(entry.path, basename(path), guard.entries, tracked)) reason = 'proof-rejected'
        }
        if (!reason) {
          try { await refreshScan() } catch { return stop('process-scan-failed', true) }
          reason = await checkPeers(entry, deps, scanState().scan, true)
          if (reason === 'inspection-failed' || reason === 'walk-limit') throw new Error('Peer inspection failed')
        }
        if (!reason) {
          const walk = walkWorktree(entry, deps)
          if (walk.activityAt !== record.activityAt ||
              walk.nested || !pressureTargets(entry, walk).includes(path) || item.admin !== adminState(entry)) reason = 'activity-changed'
          for (const peer of entry.group.members) {
            for (const target of pressureTargets(peer, walkWorktree(peer, deps))) {
              if (!inspected.get(target) || !safeTarget(target, peer.path) || !sameGuard(inspected.get(target), inspect(target))) reason = 'path-changed'
            }
          }
        }
        if (!reason) {
          if (!canMutate() || !sample(false) || !canMutate()) return
          for (const peer of entry.group.members) unlockedAdmin(peer)
          if (!membershipIntact(entry.group) || item.admin !== adminState(entry) || item.project !== projectEvidence(entry.path) || !safeTarget(path, entry.path) || item.key !== identity(path)) reason = 'path-changed'
        }
        if (!reason) {
          // The final inspection and volume sample can cross the ordinary deadline.
          const eligibility = classifyWorktree({ owners: entry.owners, activityAt: record.activityAt, now: deps.now() })
          if (eligibility.qualifies || eligibility.idleMs < WORKTREE_CACHES.pressureIdleMs) reason = 'activity-changed'
        }
        if (!reason) {
          if (!initial.intact() || !inventory.intact()) return stop('refresh-error', true)
          p.planned++
          if (report.dryRun) {
            result.planned.push(path)
            decide(item, 'planned')
          } else {
            const removed = deps.removeEntry(path, deps.unlink, guard)
            report.freedBytes += removed.bytes
            p.allocatedBytes += removed.bytes
            if (removed.error) {
              result.failed.push({ name: path, error: removed.error })
              p.failed++
              p.deferred--
              decide(item, 'partial-failure')
              return stop('partial-failure', true)
            }
            result.deleted.push({ name: path, bytes: removed.bytes })
            p.deleted++
            decide(item, 'deleted')
          }
        }
      } catch (error) {
        reason = error.reason || 'inspection-failed'
        if (!['external-link', 'cross-device', 'special-file', 'invalid-activity'].includes(reason)) {
          if (inspected.has(path)) { p.failed++; p.deferred-- }
          decide(item, reason)
          return stop(reason, true)
        }
      }
      if (reason) decide(item, reason)
      // Release potentially large inventory maps after the last related slot.
      if (lastInGroup.get(item.entry.group.id) === item) {
        for (const other of slots) if (other.entry.group === item.entry.group) inspected.delete(other.path)
      }
      active = null
      p.deferred--
      if (!sample(false) || !current()) return
    }
    p.reason = p.deferred ? 'target-cap' : p.planned ? 'completed' : 'proof-rejected'
  } catch {
    if (active) decide(active, 'inspection-failed')
    stop('inspection-failed', true)
  } finally {
    // A failed relay or scan can take time too. Measure the interval on every
    // exit without letting the reporting sample overwrite the stop reason.
    if (p.availableBefore !== null) {
      p.availableAfter = sampleVolume(data, deps)?.available ?? null
      if (p.availableAfter === null) markIncomplete('volume')
      else p.deltaBytes = p.availableAfter - p.availableBefore
    }
    for (const item of queue) if (!item.record.pressure?.some(row => row.name === item.path)) decide(item, p.reason)
  }
}

/** Never throws. A failed inspection keeps the worktree; a failed delete keeps
 * the remaining entry and lets subsequent directories continue. */
export async function pruneWorktreeCaches(options, injected = {}) {
  const result = { status: 'skipped', worktrees: [], planned: [], deleted: [], failed: [], kept: [], deferred: 0 }
  // Whole worktrees that Git proves reconstructible from their remote.
  const removal = { status: 'skipped', planned: [], deleted: [], failed: [], reasons: {}, ignoredBlocking: {}, fetchErrors: [] }
  const scanCounts = { exclusions: {}, blockers: {}, queued: 0 }
  const markIncomplete = code => {
    report.incomplete = true
    increment(scanCounts.blockers, code)
  }
  const report = { scan: scanCounts, incomplete: false, at: new Date().toISOString(), dryRun: !!options?.dryRun, availableBefore: 0, availableAfter: 0, freedBytes: 0, domains: { 'worktree-caches': result, 'worktree-removal': removal } }
  const deps = { now: Date.now, scan: scanProcesses, git, statfs: statfsSync, removeEntry, inspectTarget, ...injected }
  result.pressure = pressureSummary(deps.refreshOwners && !options.ownersRequest ? options.dryRun ? 'preview' : 'apply' : 'off')
  const queue = []
  const log = line => { try { (injected.log || (line => console.error(`[artifact-retention] worktree-caches: ${line}`)))(line) } catch {} }
  let data, releaseLock, inventory
  const skip = (reason, phase) => {
    if (phase) markIncomplete(phase)
    if (report.incomplete && result.pressure.mode !== 'off') result.pressure.reason = 'ordinary-incomplete'
    result.reason = reason
    return report
  }
  try {
    data = realpathSync(options.data)
    const started = deps.now(); report.at = new Date(started).toISOString()
    if (!enabled(data)) { report.disabled = true; result.pressure.reason = 'disabled'; return report }
    const pressureEnabled = result.pressure.mode !== 'off' && enabled(data, true)
    if (!pressureEnabled && result.pressure.mode !== 'off') result.pressure = { ...pressureSummary('off'), reason: 'disabled' }
    releaseLock = acquireCleanupLock(data)
    if (!releaseLock) { result.reason = 'cleanup-busy'; return report }
    let manifest = options.owners
    try {
      if (options.ownersRequest) {
        if (!lstatSync(options.ownersRequest).isFile() || lstatSync(options.ownersRequest).isSymbolicLink()) throw new Error('Owners request must be regular')
        manifest = buildWorktreeOwnersManifest(JSON.parse(readFileSync(options.ownersRequest, 'utf8')), data, started)
      }
      if (!manifest) {
        if (!lstatSync(options.ownersFile).isFile() || lstatSync(options.ownersFile).isSymbolicLink()) throw new Error('Owners file must be regular')
        manifest = JSON.parse(readFileSync(options.ownersFile, 'utf8'))
      }
    } catch { return skip('owners-invalid', 'ownership') }
    const invalid = validateManifest(manifest, started)
    if (invalid) { return skip(invalid, 'ownership') }
    if (identity(canonical(manifest.dataDir)) !== identity(data)) { return skip('owners-invalid', 'ownership') }
    report.availableBefore = freeBytes(data, deps)
    report.availableAfter = report.availableBefore
    if (report.availableBefore === null) markIncomplete('volume')
    try { inventory = await discover(manifest, deps) }
    catch { return skip('inspection-failed', 'discovery') }
    const { candidates, discoveryErrors } = inventory
    scanCounts.exclusions = inventory.exclusions
    result.discoveryErrors = discoveryErrors.slice(0, WORKTREE_CACHES.maxReportedPaths)
    for (let i = 0; i < discoveryErrors.length; i++) markIncomplete('discovery')
    if (inventory.unbounded) {
      for (const { path, meta } of candidates) if (!meta) result.worktrees.push({ path, decision: 'kept', reason: 'walk-failed' })
      return skip('inspection-failed')
    }
    const checkBoundary = () => {
      try { if (inventory.intact()) return true } catch { /* Lost boundary. */ }
      result.status = 'skipped'
      skip('inspection-failed', 'discovery')
      return false
    }
    const ownersExpired = () => {
      const now = deps.now()
      if (now - manifest.generatedAt < WORKTREE_CACHES.manifestMaxAgeMs && now >= started) return false
      result.status = 'skipped'; skip('owners-stale', 'ownership')
      return true
    }
    let scan, scannedAt
    const refreshScan = async () => {
      const at = deps.now()
      const value = await deps.scan()
      if (deps.now() - at >= WORKTREE_CACHES.scanMaxAgeMs || deps.now() < at) throw new Error('Expired process scan')
      if (!value || ![value.commands, value.openPaths].every(list => Array.isArray(list) && list.every(path => typeof path === 'string'))) throw new Error('Invalid process scan')
      scan = { openPaths: value.openPaths.map(protectionKey), commands: value.commands.map(protectionKey) }; scannedAt = at
    }
    try { await refreshScan() } catch { return skip('process-scan-failed', 'process') }
    result.status = 'pruned'
    const actionable = candidates.filter(entry => !entry.excluded).length
    const remaining = index => Math.max(0, actionable - index)
    const processed = new Set()
    const repositories = new Map()
    worktrees: for (let index = 0; index < candidates.length; index++) {
      if (result.status !== 'pruned' || ownersExpired()) { result.deferred += remaining(index); break }
      const entry = candidates[index]
      const owning = entry.owners
      const record = { path: entry.path, owner: owning.some(owner => owner.state === 'active') ? 'active' : owning.length ? 'finished' : 'unowned', taskIds: [...new Set(owning.flatMap(owner => owner.taskIds))], activityAt: 0, decision: 'kept', reason: '' }
      result.worktrees.push(record)
      if (entry.excluded) { record.reason = 'excluded'; continue }
      if (record.owner === 'active') { record.reason = 'task-active'; continue }
      if (entry.locked) { record.reason = 'git-locked'; continue }
      if (entry.failed) { record.reason = 'git-check-failed'; continue }
      const unseen = entry.group.members.filter(peer => !processed.has(peer.key))
      if (processed.size + unseen.length > Math.min(deps.maxWorktrees ?? Infinity, WORKTREE_CACHES.maxWorktrees) || deps.now() - started >= WORKTREE_CACHES.runBudgetMs) { record.reason = 'deferred'; markIncomplete('budget'); result.deferred++; continue }
      for (const peer of unseen) processed.add(peer.key)
      const admit = async (renewed = false) => {
        if (result.status !== 'pruned' || !enabled(data)) { markIncomplete('interrupted'); record.reason = 'interrupted'; return false }
        if (!checkBoundary()) return false
        const prior = entry.group.unsafe
        const cause = await checkPeers(entry, deps, scan)
        if (!checkBoundary()) return false
        if (cause) {
          entry.group.unsafe = cause
          record.decision = 'kept'
          record.reason = cause === 'in-use' && entry.group.members.length === 1 ? 'in-use' : 'sibling-veto'
          record.veto = cause
          if (cause === 'inspection-failed' || cause === 'walk-limit') {
            if (!prior) markIncomplete('peer')
          } else if (!entry.exclusion) { entry.exclusion = 'protected-group'; increment(scanCounts.exclusions, entry.exclusion) }
          return false
        }
        if (!enabled(data) || ownersExpired() || deps.now() - started >= WORKTREE_CACHES.runBudgetMs) {
          if (!result.reason) markIncomplete(enabled(data) ? 'budget' : 'interrupted')
          record.reason = result.reason || 'interrupted'
          return false
        }
        if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) {
          try { await refreshScan() } catch { result.status = 'skipped'; skip('process-scan-failed', 'process'); return false }
          if (renewed) { markIncomplete('process'); record.reason = 'process-scan-failed'; return false }
          return admit(true)
        }
        return true
      }
      if (!await admit()) continue
      let walked
      try { walked = walkWorktree(entry, deps); record.activityAt = walked.activityAt }
      catch (error) { record.reason = error.reason || 'walk-failed'; if (error.reason !== 'git-locked') markIncomplete(error.phase || 'source-walk'); continue }
      const stillUnlocked = () => {
        try {
          if (!checkBoundary()) return false
          if (unlockedAdmin(entry) !== walked.admin) throw new Error('Git directory changed')
          for (const peer of entry.group.members) if (peer !== entry) unlockedAdmin(peer)
          return true
        } catch (error) {
          entry.group.unsafe = error.reason || 'inspection-failed'
          if (!error.reason) markIncomplete('admin')
          record.reason = entry.group.members.length === 1 ? entry.group.unsafe : 'sibling-veto'
          record.decision = 'kept'
          return false
        }
      }
      const eligibility = classifyWorktree({ owners: owning, activityAt: walked.activityAt, now: deps.now() })
      if (!eligibility.qualifies) {
        record.reason = eligibility.reason
        if (pressureEnabled && eligibility.reason === 'recent-activity') {
          try { collectPressure(entry, walked, record, eligibility.idleMs, queue, deps.now()) }
          catch { markIncomplete('collection') }
        }
        continue
      }
      let targets
      try {
        ;({ targets } = await ignoredTargets(entry, walked.targets, deps, result))
      } catch { record.reason = 'git-check-failed'; markIncomplete('git-proof'); continue }
      try { if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
      catch { result.status = 'skipped'; skip('process-scan-failed', 'process'); record.reason = 'process-scan-failed'; result.deferred += remaining(index + 1); break }
      if (worktreeInUse(entry, scan)) { record.reason = 'in-use'; continue }
      const inspect = target => {
        try {
          const reason = deps.inspectTarget(target)
          if (reason === 'walk-limit' || reason === 'walk-failed') markIncomplete('target-walk')
          return reason
        } catch { markIncomplete('target-walk'); return 'walk-failed' }
      }
      if (eligibility.idleMs < WORKTREE_CACHES.removeIdleMs) record.removal = 'recent-activity'
      else {
        // Ignored content may only be a proven cache or a cache-named link.
        const allowedBy = check => path => {
          const target = targets.find(cache => inside(path, cache))
          if (target) return safeTarget(target, entry.path, walked.fileTargets.has(target)) && !check(target)
          try { return lstatSync(path).isSymbolicLink() && CACHE_LINK_NAMES.has(basename(path)) } catch { return false }
        }
        let plan
        try { plan = await linkedRepository(entry, deps) } catch { markIncomplete('git-proof'); plan = { reason: 'git-check-failed' } }
        if (ownersExpired()) { record.reason = record.removal = 'owners-stale'; result.deferred += remaining(index); break }
        if (!plan.reason) {
          // Remote I/O comes first. The process scan, source walk and Git proof
          // below all follow its wait, so a change made meanwhile retains.
          const { common } = plan, fetched = !repositories.has(common)
          const remote = await repositoryState(common, entry.path, deps, repositories, removal)
          try { if (fetched || deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
          catch { result.status = 'skipped'; skip('process-scan-failed', 'process'); record.reason = record.removal = 'process-scan-failed'; result.deferred += remaining(index + 1); break }
          if (!await admit()) continue
          let current
          try { current = walkWorktree(entry, deps) } catch (error) { if (error.reason !== 'git-locked') markIncomplete(error.phase || 'source-walk'); current = { reason: error.reason || 'walk-failed' } }
          const changed = worktreeInUse(entry, scan) ? 'in-use' : current.reason || (current.activityAt !== walked.activityAt ? 'changed-during-check' : '')
          if (changed) { record.reason = record.removal = changed; continue }
          const prove = check => proveReconstructible(entry, current, allowedBy(check), deps, common, remote).catch(() => { markIncomplete('git-proof'); return { reason: 'git-check-failed' } })
          plan = await prove(inspect)
          if (!plan.reason && !options.dryRun) {
            try { if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
            catch { result.status = 'skipped'; skip('process-scan-failed', 'process'); record.reason = record.removal = 'process-scan-failed'; result.deferred += remaining(index + 1); break }
            if (worktreeInUse(entry, scan)) { record.reason = record.removal = 'in-use'; continue }
            try { if (identity(entry.path) !== entry.key) throw new Error('Worktree replaced'); plan.bytes = measureTree(entry.path) } catch { markIncomplete('target-walk'); record.removal = 'path-changed'; continue }
            // Measuring takes time, so the proof is repeated with fresh cache
            // inspection directly before removal; any difference retains.
            const final = await prove(inspect)
            if (final.reason || final.head !== plan.head || final.branch !== plan.branch) { record.reason = record.removal = 'changed-during-check'; continue }
          }
        }
        record.removal = plan.reason || (options.dryRun ? 'planned' : 'removed')
        if (plan.blocking) { record.blocking = plan.blocking.slice(0, 20); for (const name of plan.blocking) removal.ignoredBlocking[name] = (removal.ignoredBlocking[name] || 0) + 1 }
        if (ownersExpired()) { record.reason = record.removal = 'owners-stale'; result.deferred += remaining(index); break }
        if (!plan.reason) {
          if (!await admit() || !stillUnlocked()) { record.removal = record.reason; continue }
          if (options.dryRun) { removal.planned.push(entry.path); record.decision = 'planned'; record.reason = 'idle'; continue }
          const { bytes } = plan
          try {
            // Git rechecks cleanliness and keeps the branch; prune tidies metadata.
            await deps.git(['worktree', 'remove', plan.path], plan.common)
            if (lexicalExists(entry.path)) throw new Error('Worktree directory remains')
          } catch (error) { markIncomplete('deletion'); record.removal = 'remove-failed'; removal.failed.push({ name: entry.path, error: errorText(error) }); log(`failed to remove worktree ${entry.path}: ${errorText(error)}`); continue }
          try { await deps.git(['worktree', 'prune'], plan.common) } catch (error) { log(`worktree prune failed for ${plan.common}: ${errorText(error)}`) }
          report.freedBytes += bytes; removal.deleted.push({ name: entry.path, bytes, proof: plan.proof })
          record.decision = 'removed'; record.reason = 'idle'
          log(`removed worktree ${entry.path} ${(bytes / 1024 ** 3).toFixed(2)} GB`)
          continue
        }
      }
      record.decision = options.dryRun ? 'planned' : 'pruned'; record.reason = 'idle'
      for (const target of targets) {
        if (!safeTarget(target, entry.path, walked.fileTargets.has(target))) { result.kept.push({ name: target, reason: 'path-changed' }); continue }
        if (result.status !== 'pruned' || ownersExpired()) { result.deferred += remaining(index); break worktrees }
        if (!await admit()) break
        if (!safeTarget(target, entry.path, walked.fileTargets.has(target))) { result.kept.push({ name: target, reason: 'path-changed' }); continue }
        // A peer Git check or renewed process scan can outlive a previous inspection.
        const changed = inspect(target)
        if (changed) { result.kept.push({ name: target, reason: changed }); continue }
        if (!enabled(data) || ownersExpired() || deps.now() - started >= WORKTREE_CACHES.runBudgetMs) { if (!result.reason) markIncomplete(!enabled(data) ? 'interrupted' : deps.now() - started >= WORKTREE_CACHES.runBudgetMs ? 'budget' : 'process'); break }
        if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) {
          try { await refreshScan() }
          catch { result.status = 'skipped'; skip('process-scan-failed', 'process'); break worktrees }
          if (!await admit() || !safeTarget(target, entry.path, walked.fileTargets.has(target)) || inspect(target)) break
          if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs || !enabled(data) || ownersExpired()) { if (!result.reason) markIncomplete(!enabled(data) ? 'interrupted' : deps.now() - started >= WORKTREE_CACHES.runBudgetMs ? 'budget' : 'process'); break }
        }
        if (!stillUnlocked()) break
        if (options.dryRun) { result.planned.push(target); continue }
        let removed
        try { removed = deps.removeEntry(target, deps.unlink) } catch (error) { removed = { bytes: 0, error: errorText(error) } }
        report.freedBytes += removed.bytes || 0
        if (removed.error) { markIncomplete('deletion'); result.failed.push({ name: target, error: removed.error }); log(`failed ${target}: ${removed.error}`) }
        else { result.deleted.push({ name: target, bytes: removed.bytes }); log(`deleted ${target} ${(removed.bytes / 1024 ** 3).toFixed(2)} GB`) }
      }
    }
    if (!scanCounts.blockers.interrupted && (!enabled(data) || (pressureEnabled && !enabled(data, true)))) markIncomplete('interrupted')
    if (result.status === 'pruned' && checkBoundary()) ownersExpired()
    await pressurePass({ data, deps, manifest, report, result, started, queue, refreshScan, scanState: () => ({ scan, at: scannedAt }), initial: inventory, markIncomplete })
  } catch (error) { markIncomplete('internal'); report.error = errorText(error); result.reason ||= 'inspection-failed'; log(report.error) }
  finally {
    if (data && releaseLock && !report.disabled) report.availableAfter = freeBytes(data, deps)
    scanCounts.queued = queue.length
    if (report.availableAfter === null) markIncomplete('volume')
    removal.status = result.status
    for (const record of result.worktrees) { const reason = record.removal || record.reason; removal.reasons[reason] = (removal.reasons[reason] || 0) + 1 }
    removal.ignoredBlocking = Object.fromEntries(Object.entries(removal.ignoredBlocking).sort((a, b) => b[1] - a[1]).slice(0, 50))
    // Keep the process/report size bounded while preserving totals separately.
    for (const [domain, keys] of [[result, ['worktrees', 'planned', 'deleted', 'failed', 'kept']], [removal, ['planned', 'deleted', 'failed', 'fetchErrors']]]) for (const key of keys) {
      domain[`${key}Count`] = domain[key].length
      domain[key] = domain[key].slice(0, WORKTREE_CACHES.maxReportedPaths)
    }
    if (report.availableBefore === null || report.availableAfter === null || report.error || result.status !== 'pruned' || result.failedCount || removal.failedCount || result.deferred) report.incomplete = true
    try {
      if (!options?.dryRun && data && releaseLock && !report.disabled) writeRetentionReport(data, report, {
        latestName: 'worktree-caches-latest.json', domainTag: 'worktree-caches', extra: {
          pressure: result.pressure, scan: scanCounts, incomplete: report.incomplete,
          ...(report.incomplete && result.status === 'pruned' && { failures: { 'worktree-caches': 'scan-incomplete' } })
        }
      })
    } catch { markIncomplete('report-write'); log('Report write failed') }
    finally { releaseLock?.() }
    log(summaryLine(report))
  }
  return report
}
function ownerExchange(timeout) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    const timer = setTimeout(fail, timeout)
    function finish(value) {
      clearTimeout(timer)
      process.stdin.off('data', receive).off('end', end).off('error', fail).pause()
      if (value) resolve(value)
      else reject(new Error('Ownership refresh failed'))
    }
    function fail() { finish(null) }
    function receive(chunk) {
      bytes += chunk.length
      if (bytes > 16 * 1024 ** 2) fail()
      else chunks.push(chunk)
    }
    function end() {
      try {
        const line = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
        if (line.indexOf('\n') !== line.length - 1 || !line.endsWith('\n')) return fail()
        finish(JSON.parse(line))
      } catch { fail() }
    }
    process.stdin.on('data', receive).once('end', end).once('error', fail)
    process.stdout.write('ATELIER_REFRESH_OWNERS_V1\n')
  })
}

async function cli() {
  const args = process.argv.slice(2), seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const option = args[i]
    if (!['--owners-file', '--owners-request', '--data', '--dry-run', '--json', '--pressure-check'].includes(option) || seen.has(option)) { console.error('Invalid arguments'); process.exitCode = 1; return }
    seen.add(option)
    if (option === '--owners-file' || option === '--owners-request' || option === '--data') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { console.error('Option value required'); process.exitCode = 1; return }
      i++
    }
  }
  const request = args.indexOf('--owners-request'), file = args.indexOf('--owners-file'), data = args.indexOf('--data')
  if ((file < 0) === (request < 0) || (seen.has('--pressure-check') && (file < 0 || !seen.has('--json')))) { console.error('Owners manifest required'); process.exitCode = 1; return }
  const report = await pruneWorktreeCaches({ data: data < 0 ? process.env.ATELIER_DATA || join(homedir(), 'Library/Application Support/atelier') : args[data + 1], ownersFile: file < 0 ? undefined : args[file + 1], ownersRequest: request < 0 ? undefined : args[request + 1], dryRun: args.includes('--dry-run') }, seen.has('--pressure-check') ? { refreshOwners: ownerExchange } : {})
  console.log(args.includes('--json') ? JSON.stringify(report) : summaryLine(report))
}
function calledDirectly() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
}
// Every name in the tree needs a positive explanation, including empty directories.
// A marker identifies the generator but cannot vouch for files added alongside it.
const cacheSignature = 'Signature: 8a477f597d28d172789f06886806bc55'
const MiB = 1024 * 1024

function proveCache(root, name, entries, tracked) {
  const target = join(root, name)
  let remaining = 4096 * MiB
  const invalid = new Error('Unproven cache')
  function requireProof(ok) { if (!ok) throw invalid }
  function read(path, limit = 16 * MiB) {
    requireProof(realpathSync(dirname(path)) === dirname(path))
    const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
    try {
      const stat = proofStat(fd)
      requireProof(stat.isFile() && stat.size <= limit && (remaining -= stat.size) >= 0)
      const value = Buffer.alloc(stat.size)
      for (let offset = 0; offset < value.length;) {
        const bytes = readProof(fd, value, offset, value.length - offset, null)
        requireProof(bytes > 0)
        offset += bytes
      }
      // Never log proof contents, even if parsing fails.
      requireProof(!value.includes('-----BEGIN PRIVATE KEY-----') && !value.includes('-----BEGIN RSA PRIVATE KEY-----') &&
        !value.includes('-----BEGIN OPENSSH PRIVATE KEY-----') && !value.includes('-----BEGIN EC PRIVATE KEY-----') &&
        !value.includes('-----BEGIN ENCRYPTED PRIVATE KEY-----') && !value.includes(':_authToken='))
      return value
    } finally { closeProof(fd) }
  }
  function project(file) {
    requireProof(tracked.has(file))
    return read(join(root, file)).toString()
  }
  const known = new Set([''])
  function accept(path, type = 'file') {
    requireProof(entries.get(path)?.type === type)
    for (let part = path; part !== '.' && !known.has(part); part = dirname(part)) known.add(part)
    return entries.get(path)
  }
  function content(path, limit) {
    accept(path)
    return read(join(target, path), limit)
  }
  function text(path) { return content(path).toString() }
  try {
    for (const key of entries.keys()) requireProof(!key.includes('\uFFFD'))
    const proof = { target, root, tracked, entries, known, accept, content, text, read, project, requireProof }
    if (name === 'node_modules') proveNpm(proof)
    else if (name === '.venv') proveUv(proof)
    else if (name === '.mypy_cache') proveMypy(proof)
    else return false
    return known.size === entries.size
  } catch (error) {
    if (error === invalid || error instanceof SyntaxError || error instanceof TypeError || error?.code === 'ENOENT' || error?.code === 'ELOOP' || error?.code?.startsWith('Z_')) return false
    throw error
  }
}

export function mypyQuery(path) {
  // Immutable mode prevents journal writes. Reject any extra table, view or trigger.
  const query = [
    'PRAGMA trusted_schema=OFF',
    'PRAGMA query_only=ON',
    "SELECT count(*) FROM sqlite_schema WHERE name NOT IN ('files2','sqlite_autoindex_files2_1','path_idx')",
    "SELECT group_concat(name || ':' || type, ',') FROM pragma_table_info('files2')",
    "SELECT count(*) FROM files2 WHERE path NOT GLOB '*.meta.json' AND path NOT GLOB '*.data.json' AND path <> '@plugins_snapshot.json'",
    "SELECT EXISTS(SELECT 1 FROM files2 WHERE path GLOB '*.meta.json')"
  ].join(';')
  return ['-batch', '-readonly', '-init', '/dev/null', cacheURL(path).href + '?immutable=1', query]
}
function mypyDatabase(path) {
  if (!regularFile(lstatSync(path)) || realpathSync(path) !== path) return false
  return queryCache('/usr/bin/sqlite3', mypyQuery(path),
    { encoding: 'utf8', timeout: 5000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'] }).trim() === '0\npath:TEXT,mtime:REAL,data:BLOB\n0\n1'
}

const mypyMetadata = new Set(['data_mtime', 'dep_hashes', 'dep_lines', 'dep_prios', 'dependencies', 'error_lines', 'hash', 'id', 'ignore_all',
  'interface_hash', 'mtime', 'options', 'path', 'plugin_data', 'size', 'suppressed', 'version_id'])
const mypyData = new Set(['.class', '_fullname', 'future_import_flags', 'is_partial_stub_package', 'is_stub', 'names', 'path'])

function proveMypy({ accept, entries, target, project, tracked, text, requireProof }) {
  const file = ['pyproject.toml', 'setup.cfg', 'setup.py'].find(key => tracked.has(key))
  requireProof(file && project(file).trim())
  const tag = text('CACHEDIR.TAG').trim().split(/\r?\n/)
  requireProof(tag[0] === cacheSignature && tag[1] === '# This file is a cache directory tag automatically created by mypy.' &&
    tag.slice(2).every(line => line === '# For information about cache directory tags see https://bford.info/cachedir/'))
  if (entries.has('.gitignore')) requireProof(/^(?:# Automatically created by mypy\r?\n)?\*$/.test(text('.gitignore').trim()))
  let generated = 0
  for (const [key, entry] of entries) {
    if (entry.type !== 'file' || !/^\d+\.\d+\//.test(key)) continue
    if (/^\d+\.\d+\/cache\.db$/.test(key)) {
      requireProof(entry.size <= 1024 * MiB && mypyDatabase(join(target, key)))
      accept(key)
      // Database contents were read by the immutable connection.
      generated++
      continue
    }
    requireProof(/\/(?:[\w-]+\.(?:meta|data)|@plugins_snapshot)\.json$/.test(key))
    const value = JSON.parse(text(key))
    requireProof(value && typeof value === 'object' && !Array.isArray(value))
    if (key.endsWith('.meta.json')) {
      requireProof(Object.keys(value).every(field => mypyMetadata.has(field)))
      requireProof(typeof value.id === 'string' && value.id && typeof value.version_id === 'string' && /^\d+\./.test(value.version_id) &&
        typeof value.hash === 'string' && /^[\da-f]+$/i.test(value.hash) && Array.isArray(value.dependencies))
    } else if (key.endsWith('.data.json')) {
      requireProof(Object.keys(value).every(field => mypyData.has(field)))
      requireProof(value['.class'] === 'MypyFile' && typeof value._fullname === 'string' && value.names?.['.class'] === 'SymbolTable')
    } else {
      requireProof(Object.values(value).every(hash => typeof hash === 'string' && /^[\da-f]+$/i.test(hash)))
      continue
    }
    generated++
  }
  requireProof(generated)
}

// RECORD has three CSV fields. A quoted file name can include commas and escaped
// quotes. Reject ambiguous rows, including multiline names.
function wheelRow(line) {
  const fields = []
  let offset = 0
  for (let i = 0; i < 3; i++) {
    const quoted = line[offset] === '"'
    let field = ''
    if (quoted) {
      offset++
      for (;;) {
        const end = line.indexOf('"', offset)
        if (end < 0) return []
        field += line.slice(offset, end)
        offset = end + 1
        if (line[offset] !== '"') break
        field += '"'
        offset++
      }
    } else {
      const end = line.indexOf(',', offset)
      field = line.slice(offset, end === -1 ? line.length : end)
      if (field.includes('"')) return []
      offset += field.length
    }
    if (i < 2 ? line[offset++] !== ',' : offset !== line.length) return []
    fields.push(field)
  }
  return fields
}

// Generated from a clean offline uv 0.11.29 sync. Each pair is a byte offset
// in the template and the exact field inserted there. Replace only those
// fields with one NUL each, then verify every other byte, including newlines.
// Unknown templates must be reviewed against a fresh sync before adding them.
const uvBootstrap = [
  ['bin/activate', '7d56983cb95798a97be0d6287efaaf14b4fa5dc0d9dc837ecea6f0744a764dcb', [2779, 'target'], [3323, 'prompt'], [3364, 'prompt']],
  ['bin/activate.bat', '44d5992f229f8604fb689bd1f8b6186b0b95c33807f05049a342f67df420fba2', [1489, 'target'], [1549, 'prompt']],
  ['bin/activate.csh', '1e52efc2c2d0088faf7ce967d4472df8ff722ef2e2e646fe398173c388203210', [1704, 'target'], [1789, 'prompt'], [1835, 'prompt']],
  ['bin/activate.fish', '6c7da88ad39fce6b9febaf62ea9c888f9248282824e27939cd877be51c581000', [3063, 'target'], [3552, 'prompt'], [3587, 'prompt']],
  ['bin/activate.nu', 'd10bc4635aaf0ee95ca5c059a7ef75c746b7e379635f87f238bbb305391b16da', [2488, 'target'], [2730, 'prompt'], [2808, 'prompt']],
  ['bin/activate.ps1', 'fa747a7dc43c6be8f65ce44ea2922a598fb67086d62d27828daa55e5edea86e8', [2139, 'prompt'], [2183, 'prompt']],
  ['bin/activate_this.py', '6a92ae08b9d39a35339886c5aa6fd37ba62e65a013ae718d8a8e2fc058e27353', [1976, 'prompt'], [2142, 'site']],
  ['bin/deactivate.bat', '13ea86073a9ee43a66e3549312599dd47ff315758b4ca5a0406faf041fb82300'],
  ['bin/pydoc.bat', '09f9608d478fa48a9e49af8f413cfeaab47773effd185433088b7688ce75890e'],
  ['_virtualenv.pth', '69ac3d8f27e679c81b94ab30b3b56e9cd138219b1ba94a1fa3606d5a76a1433d'],
  ['_virtualenv.py', 'cfb3db86aaa53bb62b5ff764970bec2d71c9228590a0ebec57f6ec926cc0bf1a']
]

function proveUv({ target, entries, known, project, accept, content, text, requireProof }) {
  const pyproject = project('pyproject.toml')
  const lock = project('uv.lock')
  requireProof(/^version = \d+$/m.test(lock))
  const config = text('pyvenv.cfg')
  requireProof(config.trim().split(/\r?\n/).every(line => /^(home|implementation|uv|version_info|include-system-site-packages|prompt) = .+$/.test(line)))
  const version = /^version_info = (3\.\d+)(?:\.\d+)?$/m.exec(config)?.[1]
  const home = /^home = (\/.+)$/m.exec(config)?.[1]
  requireProof(version && home && /^uv = \d+\.\d+\.\d+$/m.test(config) && /^include-system-site-packages = false$/m.test(config))
  const site = 'lib/python' + version + '/site-packages'
  requireProof(entries.get(site)?.type === 'dir')
  requireProof(text('CACHEDIR.TAG').trim() === cacheSignature && text('.gitignore').trim() === '*')
  if (entries.has('.lock')) requireProof(!content('.lock').length)
  const interpreter = accept('bin/python', 'link').link
  requireProof(dirname(interpreter) === home && /^python(?:3(?:\.\d+)?)?$/.test(basename(interpreter)))
  for (const key of ['bin/python3', 'bin/python' + version]) {
    if (entries.has(key)) requireProof(accept(key, 'link').link === 'python')
  }
  const section = pyproject.split(/^\[project\]\s*$/m)[1]?.split(/^\s*\[/m, 1)[0]
  const prompt = /^\s*name\s*=\s*["']([-\w.]+)["']\s*$/m.exec(section || '')?.[1]
  requireProof(prompt && config.split(/\r?\n/).includes('prompt = ' + prompt))
  const fields = { target, prompt, site }
  for (const [name, digest, ...slots] of uvBootstrap) {
    const key = name.startsWith('bin/') ? name : site + '/' + name
    if (name.startsWith('bin/') && !entries.has(key)) continue
    let bytes = content(key, 128 * 1024)
    for (const [offset, field] of slots) {
      const expected = Buffer.from(fields[field])
      const end = offset + expected.length
      requireProof(bytes.subarray(offset, end).equals(expected))
      bytes = Buffer.concat([bytes.subarray(0, offset), Buffer.alloc(1), bytes.subarray(end)])
    }
    requireProof(proofHash('sha256').update(bytes).digest('hex') === digest)
  }
  const normalize = value => value.toLowerCase().replace(/[-_.]+/g, '-')
  const packages = new Set()
  for (const block of lock.split(/^\[\[package\]\]$/m).slice(1)) {
    const match = /^\s*name = "([-\w.]+)"\nversion = "([-\w.+!]+)"\nsource = \{ (?:registry|path|url|git) = /u.exec(block)
    if (match) packages.add(normalize(match[1]) + '@' + match[2])
  }
  let distributions = 0
  for (const key of entries.keys()) {
    if (!key.endsWith('.dist-info/RECORD') || dirname(dirname(key)) !== site) continue
    const info = dirname(key)
    const metadata = text(info + '/METADATA')
    const name = /^Name: ([-\w.]+)\r?$/m.exec(metadata)?.[1]
    const packageVersion = /^Version: ([-\w.+!]+)\r?$/m.exec(metadata)?.[1]
    requireProof(name && packageVersion && packages.has(normalize(name) + '@' + packageVersion))
    requireProof(normalize(basename(info)) === normalize(name + '-' + packageVersion + '.dist-info'))
    requireProof(text(info + '/INSTALLER').trim() === 'uv')
    const listed = new Set()
    for (const row of text(key).trimEnd().split(/\r?\n/)) {
      const [path, digest, size] = wheelRow(row)
      requireProof(path && !isAbsolute(path) && !path.includes('\\') && !path.includes('\0'))
      const file = relative(target, resolve(target, site, path))
      requireProof((file.startsWith(site + '/') || file.startsWith('bin/') || file.startsWith('share/')) && !listed.has(file))
      listed.add(file)
      if (file === key) {
        requireProof(!digest && !size)
        continue
      }
      // A modified RECORD cannot grant permission to delete arbitrary loose files.
      const hash = /^(sha256|sha384|sha512)=([-\w]+)$/.exec(digest)
      requireProof(hash && /^\d+$/.test(size) && Number(size) === entries.get(file)?.size)
      const bytes = content(file, 256 * MiB)
      requireProof(proofHash(hash[1]).update(bytes).digest('base64url') === hash[2])
      if (file.endsWith('/direct_url.json')) requireProof(!JSON.parse(bytes).dir_info?.editable)
      requireProof(!basename(file).startsWith('__editable__'))
    }
    for (const required of [key, info + '/METADATA', info + '/INSTALLER', info + '/WHEEL']) requireProof(listed.has(required))
    distributions++
  }
  requireProof(distributions)
  for (const key of entries.keys()) {
    if (!key.endsWith('.pyc') || known.has(key)) continue
    const source = key.replace(/\/__pycache__\/(.+)\.cpython-\d+(?:\.opt-\d+)?\.pyc$/, '/$1.py')
    requireProof(source !== key && known.has(source))
    const bytes = content(key)
    requireProof(bytes.length > 16 && bytes[2] === 13 && bytes[3] === 10)
  }
}

// Read npm package archives in memory. A verified archive supplies the exact file
// inventory that package-lock.json alone cannot establish. Nothing is extracted.
function proveArchive(bytes, packageRoot, { content, requireProof }) {
  const tar = gunzipSync(bytes, { maxOutputLength: 128 * MiB })
  const files = new Set()
  let offset = 0
  while (offset + 512 <= tar.length && tar[offset]) {
    const header = tar.subarray(offset, offset + 512)
    const field = (start, length) => header.toString('utf8', start, start + length).split('\0')[0]
    const size = field(124, 12).trim()
    const path = field(0, 100)
    // Unsupported tar extensions and link entries are not proof.
    requireProof(/^[0-7]+$/.test(size) && !field(345, 155) && [0, 48].includes(header[156]))
    requireProof(path.startsWith('package/') && !path.includes('\\') && !path.includes('\uFFFD') &&
      path.split('/').every(part => part && part !== '..' && part !== '.' && part !== 'node_modules') && !files.has(path))
    files.add(path)
    const length = parseInt(size, 8)
    offset += 512
    requireProof(offset + length <= tar.length && length <= 128 * MiB)
    const file = join(packageRoot, path.slice(8))
    requireProof(content(file, 128 * MiB).equals(tar.subarray(offset, offset + length)))
    offset += Math.ceil(length / 512) * 512
  }
  requireProof(files.has('package/package.json') && tar.length >= offset + 1024 && tar.subarray(offset).every(byte => byte === 0))
}

function proveNpm(proof) {
  const { root, tracked, project, accept, text, read, requireProof, known } = proof
  const manifest = JSON.parse(project('package.json'))
  const frozen = JSON.parse(project('package-lock.json'))
  const installed = JSON.parse(text('.package-lock.json'))
  const declared = frozen.packages?.['']
  requireProof([2, 3].includes(frozen.lockfileVersion) && installed.lockfileVersion === 3 &&
    declared && declared.name === manifest.name && installed.name === manifest.name &&
    installed.version === manifest.version && declared.version === manifest.version && installed.packages &&
    !Array.isArray(installed.packages) && Object.keys(installed.packages).length)
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const specs = deps => Object.entries(deps[field] || {}).sort()
    requireProof(JSON.stringify(specs(manifest)) === JSON.stringify(specs(declared)))
  }
  for (const [path, pkg] of Object.entries(installed.packages)) {
    requireProof(/^(?:node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*\/)*node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(path))
    const locked = frozen.packages[path]
    requireProof(pkg && locked && !pkg.link && !locked.link && typeof pkg.version === 'string' && pkg.version === locked.version &&
      typeof pkg.resolved === 'string' && pkg.resolved === locked.resolved && pkg.integrity === locked.integrity &&
      /^sha512-[a-zA-Z0-9+/]{86}==$/.test(pkg.integrity))
    const relativePath = path.slice('node_modules/'.length)
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    const info = JSON.parse(text(join(relativePath, 'package.json')))
    requireProof(info.name === name && info.version === pkg.version)
    let archive
    if (pkg.resolved.startsWith('file:')) {
      const file = pkg.resolved.slice(5)
      requireProof(tracked.has(file) && /^[\w./-]+\.tgz$/.test(file) && !isAbsolute(file) && !file.split('/').includes('..'))
      archive = join(root, file)
    } else {
      requireProof(pkg.resolved.startsWith('https://'))
      const hash = Buffer.from(pkg.integrity.slice(7), 'base64').toString('hex')
      archive = join(homedir(), '.npm/_cacache/content-v2/sha512', hash.slice(0, 2), hash.slice(2, 4), hash.slice(4))
    }
    const bytes = read(archive, 64 * MiB)
    requireProof('sha512-' + proofHash('sha512').update(bytes).digest('base64') === locked.integrity)
    proveArchive(bytes, relativePath, proof)
    const bins = typeof info.bin === 'string' ? { [basename(name)]: info.bin } : info.bin || {}
    const binDir = join(relativePath.slice(0, -name.length), '.bin')
    for (const [command, script] of Object.entries(bins)) {
      requireProof(/^[\w-][\w.-]*$/.test(command) && typeof script === 'string' && !isAbsolute(script) && !script.split('/').includes('..'))
      const source = join(relativePath, script)
      requireProof(known.has(source) && accept(join(binDir, command), 'link').link === relative(binDir, source))
    }
  }
}

if (calledDirectly()) await cli()
