#!/usr/bin/env node
import { createHash as proofHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { closeSync as closeProof, constants as proofFlags, fstatSync as proofStat, openSync as openProof, readSync as readProof } from 'node:fs'
import { execFileSync as queryCache } from 'node:child_process'
import { pathToFileURL as cacheURL } from 'node:url'

import { buildWorktreeOwnersManifest, normalizeRuns, ownerEvidence, validEvidence } from './worktree-owners.mjs'
import { proveDevelopmentPacks, proveWebpackPacks, sentinels, overlap } from './webpack-packs.mjs'
import { acquireCleanupLock } from './worktree-lock.mjs'
import { execFile } from 'node:child_process'
import { appendFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { inside, inUse, inspectGuard, sameGuard, lexicalExists, removeEntry, scanProcesses, summaryLine, wheelRow, writeRetentionReport } from './retention-primitives.mjs'
import { hookVerifier, trustedProgram } from './hook-verifiers.mjs'

// Paths have their own report fields. Exceptions from Git, tools or the
// filesystem can also contain user data, so only publish fixed categories.
function errorText(error) {
  return ['EACCES', 'EPERM'].includes(error?.code) || error === 'Permission denied'
    ? 'Permission denied' : 'Operation failed'
}


export const WORKTREE_CACHES = Object.freeze({ pressureIdleMs: 12 * 3600_000, maxPressureTargets: 8, finishedIdleMs: 24 * 3600_000, unownedIdleMs: 48 * 3600_000, manifestMaxAgeMs: 10 * 60_000, runBudgetMs: 15 * 60_000, scanMaxAgeMs: 60_000, maxWorktrees: 1000, maxWalkEntries: 300_000, maxWalkDepth: 32, maxReportedPaths: 10_000, removeIdleMs: 7 * 24 * 3600_000, fetchTimeoutMs: 120_000, dormantIdleMs: 24 * 3600_000,
  runWindowMaxMs: 2 * 24 * 3600_000, retireGraceMs: 5 * 60_000, maxIdleWorktrees: 20 })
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
function overlappingRuns(owners) {
  return owners.some(owner => owner.source === 'run-window' && owner.taskIds?.length > 1)
}

function ownerIdleMs(owners, fullGrace = !owners.length) {
  return fullGrace || overlappingRuns(owners) ? WORKTREE_CACHES.unownedIdleMs : WORKTREE_CACHES.finishedIdleMs
}

function checkoutIdleMs(entry, isDetached = detached(entry.meta)) {
  // Under pressure a confirmed unowned branch can qualify at 24 hours.
  return ownerIdleMs(entry.owners, isDetached)
}

// In dormant mode an open task does not count as activity by itself, so the
// result measures how long its checkout has gone untouched.
export function classifyWorktree({ owners, activityAt, now, dormant = false }) {
  const active = owner => owner.state === 'active'
  const last = Math.max(activityAt, ...owners.map(owner => owner.finishedAt ?? (active(owner) && !dormant ? now : activityAt)))
  const idleMs = now - last
  if (owners.some(active)) return { qualifies: false, reason: 'task-active', idleMs }
  const threshold = ownerIdleMs(owners)
  return { qualifies: idleMs >= threshold, reason: idleMs >= threshold ? 'idle' : 'recent-activity', idleMs }
}
function validateManifest(value, now) {
  if (!value || value.version !== 1 || !Number.isFinite(value.generatedAt) || value.generatedAt < 0 || ![value.home, value.dataDir].every(absolute) || (value.stableCheckout !== null && !absolute(value.stableCheckout)) || !Array.isArray(value.repositories) || !value.repositories.every(absolute) || !Array.isArray(value.owned) || !value.owned.every(owner => owner && absolute(owner.path) && ['active', 'finished'].includes(owner.state) && (owner.finishedAt === null || (Number.isFinite(owner.finishedAt) && owner.finishedAt >= 0 && owner.finishedAt <= value.generatedAt)) && (owner.state !== 'finished' || Number.isFinite(owner.finishedAt)) && Array.isArray(owner.taskIds) && owner.taskIds.length && owner.taskIds.every(id => typeof id === 'string' && id.trim()) && validEvidence(owner))
    || (value.extraExcludedRoots !== undefined && (!Array.isArray(value.extraExcludedRoots) || !value.extraExcludedRoots.every(absolute)))
    || (value.maxIdleWorktrees !== undefined && !(Number.isSafeInteger(value.maxIdleWorktrees) && value.maxIdleWorktrees >= 0 && value.maxIdleWorktrees <= 1000))) return 'owners-invalid'
  if (now - value.generatedAt >= WORKTREE_CACHES.manifestMaxAgeMs || value.generatedAt > now) return 'owners-stale'
  return null
}
function git(args, cwd, { timeout = 30000, signal, env } = {}) {
  return new Promise((accept, reject) => {
    execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.untrackedCache=false', '-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', ...env }, timeout, signal, maxBuffer: 64 * 1024 ** 2 }, (error, stdout) => {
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
      record[name] = field.slice(name.length + 1) || true
    }
    if (record.bare ? record.HEAD || record.branch || record.detached : !record.HEAD || !!record.branch === !!record.detached) invalid()
    return record
  })
}

const metadataVersion = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')

function metadataLine(path, { allowEmpty = false } = {}) {
  const before = lstatSync(path, { bigint: true })
  if (!regularFile(before) || before.nlink !== 1n || before.size > READ_LIMIT) throw new Error('Invalid metadata')
  const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
  try {
    const token = metadataVersion(before)
    const bytes = Buffer.alloc(Number(before.size) + 1)
    if (metadataVersion(proofStat(fd, { bigint: true })) !== token || readProof(fd, bytes) !== bytes.length - 1 ||
        metadataVersion(proofStat(fd, { bigint: true })) !== token || metadataVersion(lstatSync(path, { bigint: true })) !== token) throw new Error('Unstable metadata')
    const value = bytes.toString('utf8', 0, bytes.length - 1).replace(/\r?\n$/, '')
    if ((!value && !allowEmpty) || /[\r\n\0\ufffd]/.test(value)) throw new Error('Invalid metadata line')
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

// Restrict positive matches to ASCII case changes. The folded spelling is
// never the proof: each original prefix must be the very same real object.
function sameGitObject(a, b, kind = 'directory', observations = new Map()) {
  if (a === b) return true
  const fold = path => path.replace(/[A-Z]/g, c => c.toLowerCase())
  if (![a, b].every(path => absolute(path) && resolve(path) === path) || fold(a) !== fold(b)) return false
  const [left, right] = [a, b].sort()
  const components = right.split(sep)
  let first = sep, second = sep
  const chain = []
  const observe = (path, file) => {
    if (!observations.has(path)) {
      const stat = lstatSync(path, { bigint: true })
      if (!(file ? regularFile(stat) && stat.nlink === 1n : realDir(stat))) throw new Error('Invalid Git alias')
      const native = realpathSync.native(path)
      const key = [stat.dev, stat.ino, native]
      if (file) key.push(stat.size, stat.mtimeNs, stat.ctimeNs)
      observations.set(path, { file, stamp: key.join(':') })
    }
    const result = observations.get(path)
    if (result.file !== file) throw new Error('Changed Git alias')
    return result.stamp
  }
  const parts = left.split(sep)
  for (let i = 1; i < parts.length; i++) {
    first = join(first, parts[i]); second = join(second, components[i])
    const file = kind === 'file' && i === parts.length - 1
    const one = observe(first, file), two = observe(second, file)
    if (one !== two) return false
    chain.push(one)
  }
  return { left, right, kind, token: JSON.stringify(chain) }
}

function checkout(path, observations) {
  const key = directoryKey(path), pointer = join(path, '.git')
  const observe = (kind, admin, common, evidence) => {
    if (directoryKey(path) !== key) throw new Error('Checkout changed')
    return { key, kind, admin, common, token: JSON.stringify([key, kind, admin, common, ...evidence]) }
  }
  if (realDir(lstatSync(pointer))) return observe('main-checkout', pointer, pointer, [directoryKey(pointer)])
  // A stable empty .git file has no target. Classify it with other invalid local pointers.
  const line = metadataLine(pointer, { allowEmpty: true })
  const match = /^gitdir: (.+)$/.exec(line.value)
  if (!match) throw Object.assign(new Error('Invalid repository pointer'), { invalidPointer: true })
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
  const sharedMatch = sameGitObject(metadataPath(admin, commonLine.value), common, 'directory', observations)
  const backMatch = sameGitObject(metadataPath(admin, backLine.value), pointer, 'file', observations)
  if (!linkedShape || !sharedMatch || !backMatch) throw new Error('Conflicting repository pointer')
  const cases = [sharedMatch, backMatch].filter(match => match !== true)
  return { ...observe('linked', admin, common, [line, adminKey, directoryKey(common), commonLine, backLine, cases]), cases }
}

// Freeze the complete registration set before Git enumerates it. Rechecking
// just the selected checkout misses another admin redirecting its gitdir.
function registrationSet(common) {
  const folder = join(common, 'worktrees')
  const key = directoryKey(common)
  let directory = lexicalExists(folder) ? directoryKey(folder) : null
  const members = new Map()
  const targetOf = (admin, value) => {
    const pointer = metadataPath(admin, value)
    if (basename(pointer) !== '.git') throw new Error('Unknown registration boundary')
    return dirname(pointer)
  }
  if (directory) for (const name of readdirSync(folder)) {
    const admin = join(folder, name)
    const id = directoryKey(admin)
    const back = join(admin, 'gitdir')
    const { token, value } = metadataLine(back)
    let target = null
    try { target = targetOf(admin, value) } catch { /* A later change cannot be attributed. */ }
    members.set(name, { admin, id, back, token, target })
  }
  return {
    intact() {
      if (identity(common) !== key) return false
      if (!lexicalExists(folder)) return !members.size && !directory
      if (identity(folder) !== directory) return false
      const names = readdirSync(folder)
      if (names.length !== members.size || names.some(name => !members.has(name))) return false
      for (const { admin, id, back, token } of members.values()) {
        if (identity(admin) !== id || metadataVersion(lstatSync(back, { bigint: true })) !== token) return false
      }
      return true
    },
    changes() {
      if (this.intact()) return null
      if (identity(common) !== key || !lexicalExists(folder)) return { whole: true }
      // Even the first registration in a newly created folder can point
      // inside a different repository's checkout.
      const replaced = directoryKey(folder) !== directory
      let whole = replaced
      const names = new Set(readdirSync(folder)), targets = []
      for (const [name, previous] of members) {
        if (!replaced && names.has(name) && identity(previous.admin) === previous.id &&
            metadataVersion(lstatSync(previous.back, { bigint: true })) === previous.token) {
          names.delete(name)
          continue
        }
        if (!previous.target) return { host: true }
        // Only a vanished registration with a vanished checkout is a
        // bounded removal. A rewrite, redirect or orphan vetoes its repo.
        if (names.has(name) || lexicalExists(previous.target)) whole = true
        targets.push(previous.target)
      }
      for (const name of names) {
        const admin = join(folder, name)
        directoryKey(admin)
        const target = targetOf(admin, metadataLine(join(admin, 'gitdir')).value)
        targets.push(target)
        // A newly linked checkout must point straight back to this exact
        // admin and common directory before we can isolate the change.
        if (!whole) {
          const meta = checkout(target)
          if (meta.kind !== 'linked' || meta.common !== common || meta.admin !== admin || meta.cases.length) whole = true
        }
      }
      return { whole, targets }
    },
    // Legacy hosts can deregister a checkout themselves. Advance only that
    // exact member, never accept a new snapshot after the asynchronous call.
    removed(admin) {
      const name = basename(admin)
      if (members.get(name)?.admin !== admin || lexicalExists(admin)) throw new Error('Unexpected deregistration')
      members.delete(name)
      if (!members.size && !lexicalExists(folder)) directory = null
    }
  }
}

// Resolve repository identities once per inventory. A submodule's common
// directory may be outside the task repository. Its registration root is not.
// Task state by id from both coordinator sections. A folded owner row names
// each task's own state only through its evidence subsets; open wins.
function taskStates(manifest, runs) {
  const states = new Map()
  const add = (id, state, finishedAt) => {
    const previous = states.get(id)
    if (!previous) return states.set(id, { state, finishedAt: Number.isFinite(finishedAt) ? finishedAt : null })
    if (state === 'active') previous.state = 'active'
    if (Number.isFinite(finishedAt)) previous.finishedAt = Math.max(previous.finishedAt ?? finishedAt, finishedAt)
  }
  for (const [id, task] of Object.entries(runs?.tasks ?? {})) add(id, task.state, task.finishedAt)
  for (const owner of manifest.owned) {
    const evidence = ownerEvidence(owner)
    for (const id of owner.taskIds) {
      const open = owner.state === 'active' && [evidence.activeTaskIds, evidence.unclearTaskIds, evidence.inUseTaskIds].some(ids => ids.includes(id))
      add(id, open ? 'active' : 'finished', owner.finishedAt)
    }
  }
  return states
}

export const TASK_MARKER = 'atelier-task'
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
// The owner task id a bootstrap script (or an earlier sighting) recorded in
// the linked checkout's private Git directory. Anything else is no marker.
export function readTaskMarker(admin) {
  try {
    const { value } = metadataLine(join(admin, TASK_MARKER))
    return TASK_ID.test(value.trim()) ? value.trim() : { invalid: true }
  } catch (error) { return missing(error) ? null : { invalid: true } }
}

// Live processes whose working directory is inside a checkout and whose
// environment names a task. Only cwd and that one variable are kept.
export async function taskSightings(roots, execute) {
  const options = { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 ** 2 }
  let listing
  try { listing = await execute('/usr/sbin/lsof', ['-nP', '-a', '-d', 'cwd', '-Fpn'], options) }
  catch (error) { if (error.code === 1 && /^p\d+$/m.test(error.stdout || '')) listing = { stdout: error.stdout }; else throw error }
  const cwds = new Map()
  let pid
  for (const line of listing.stdout.split('\n')) {
    if (/^p\d+$/.test(line)) pid = line.slice(1)
    else if (pid && line[0] === 'n' && isAbsolute(line.slice(1)) && roots.some(root => inside(line.slice(1), root))) cwds.set(pid, line.slice(1))
  }
  if (!cwds.size) return []
  const sightings = []
  const pids = [...cwds.keys()]
  for (let i = 0; i < pids.length; i += 200) {
    let out
    try { out = await execute('/bin/ps', ['-E', '-ww', '-o', 'pid=,command=', '-p', pids.slice(i, i + 200).join(',')], options) }
    catch (error) { if (error.code === 1 && typeof error.stdout === 'string') out = { stdout: error.stdout }; else throw error }
    for (const line of out.stdout.split('\n')) {
      const match = /^\s*(\d+)\s/.exec(line)
      if (!match || !cwds.has(match[1])) continue
      // The environment follows the arguments, so the last assignment wins.
      const ids = [...line.matchAll(/(?:^|\s)ATELIER_TASK_ID=(\S+)/g)].map(m => m[1]).filter(id => TASK_ID.test(id))
      if (ids.length) sightings.push({ cwd: cwds.get(match[1]), taskId: ids.at(-1) })
    }
  }
  return sightings
}

function runAttribution(manifest, deps, locate) {
  const { runs, runsStatus } = normalizeRuns(manifest, manifest.home, deps.runsDisabled)
  const counters = { matched: 0, coOwned: 0, unattributed: 0, noBirthTime: 0, outsideWindows: 0, repoMismatch: 0, beforeFrom: 0,
    marker: 0, sighted: 0, expired: 0 }
  const states = taskStates(manifest, runs)
  const running = new Set(runs?.windows.filter(window => window.endedAt === null).map(window => window.taskId))
  const ownerFor = (entry, id, source) => {
    const known = states.get(id)
    // A live process names a task the snapshot may not cover yet: open.
    const state = known?.state ?? 'active'
    return { path: entry.path, source, taskIds: [id], state, finishedAt: state === 'active' ? null : known.finishedAt,
      ...(state === 'active' ? { activeTaskIds: [id] } : {}) }
  }
  // Exact ownership: the checkout's marker, else live processes inside it.
  function exact(entry) {
    const marker = readTaskMarker(entry.meta.admin)
    if (marker?.invalid) entry.invalidMarker = true
    let ids = []
    if (typeof marker === 'string') {
      if (!states.has(marker)) { entry.unknownMarker = marker; return }
      entry.markerTask = marker
      ids = [marker]
      counters.marker++
    } else {
      const seen = new Set()
      for (const { cwd, taskId } of deps.sightingsList ?? []) {
        if ([...entry.aliases].some(path => inside(protectionKey(cwd), protectionKey(path)))) seen.add(taskId)
      }
      if (!seen.size) return
      ids = [...seen].sort()
      // Record ownership only when every process inside names the same task.
      if (ids.length === 1 && !marker?.invalid) entry.sightedTask = ids[0]
      counters.sighted++
    }
    for (const id of ids) {
      if (entry.owners.some(owner => owner.taskIds.includes(id))) continue
      entry.owners = [...entry.owners, ownerFor(entry, id, entry.markerTask ? 'marker' : 'process')]
    }
  }
  // Inference from run windows is a last resort. It protects a checkout for
  // at most two days after its last modification, not until every run ends.
  function expire(entry) {
    if (!entry.owners.length || !entry.owners.every(owner => owner.source === 'run-window') ||
        !entry.owners.some(owner => owner.state === 'active')) return
    let activityAt
    try { activityAt = walkWorktree({ ...entry, owners: [] }, deps).activityAt } catch { return }
    if (!(deps.now() - activityAt >= (deps.runWindowMaxMs ?? WORKTREE_CACHES.runWindowMaxMs))) return
    entry.expiredTaskIds = [...new Set(entry.owners.flatMap(owner => owner.taskIds))]
    entry.owners = []
    entry.confirmedUnowned = true
    counters.unattributed--
    counters.expired++
  }
  const ancestors = new Map(), repositories = new Map()
  function matches(entry, path) {
    if (!repositories.has(path)) {
      const { resolved, ancestor } = locate(path, true)
      repositories.set(path, resolved === ancestor ? identity(ancestor) : null)
    }
    for (const repo of entry.registrations.keys()) {
      if (!ancestors.has(repo)) ancestors.set(repo, ancestorIdentities(repo))
      if (ancestors.get(repo).has(repositories.get(path))) return true
    }
    return false
  }
  function assign(entry) {
    if (entry.meta?.kind === 'linked') {
      exact(entry)
      windows(entry)
    }
    // Expiring an inference changes attribution, never the live-run veto.
    entry.running = entry.owners.some(owner => owner.inUseTaskIds?.length ||
      owner.taskIds.some(id => running.has(id)))
    expire(entry)
  }
  function windows(entry) {
    if (!runs) return
    const direct = entry.owners.length > 0
    let born
    try { born = Number(deps.adminBirth(entry.meta.admin)) } catch { /* unavailable */ }
    const now = deps.now()
    const unknown = !Number.isFinite(born) || born <= 0 || born > now
    // An omitted co-owner can still be active. Do not fall back to the
    // 48-hour unowned policy or let this member release a sibling.
    entry.incompleteHistory = !direct && !runs.complete && (unknown || born < runs.from)
    if (unknown) { counters.noBirthTime++; return }
    if (entry.incompleteHistory) { counters.beforeFrom++; return }
    // A direct binding records the task whose run used this path. Concurrent
    // runs of other tasks in the same repository are not owners.
    if (direct) return
    // A run window shows only that a task of this repository was running
    // when the checkout appeared, not that the task created or used it. One
    // long run overlaps many unrelated checkouts, so no window names an owner.
    // Every overlapping run is a candidate. While any candidate is open the
    // checkout stays protected as unattributed; it is not that task's checkout.
    let inWindow = false
    const ids = new Set()
    for (const { taskId, startedAt, endedAt } of runs.windows) {
      if (born < startedAt - runs.marginMs || born > (endedAt ?? now) + runs.marginMs) continue
      inWindow = true
      if (runs.tasks[taskId].repositories.some(path => matches(entry, path))) ids.add(taskId)
    }
    if (!ids.size) {
      entry.confirmedUnowned = true
      counters[inWindow ? 'repoMismatch' : 'outsideWindows']++
      return
    }
    counters.matched++
    if (ids.size > 1) counters.coOwned++
    const taskIds = [...ids].sort(), tasks = taskIds.map(id => runs.tasks[id])
    const open = taskIds.filter(id => runs.tasks[id].state === 'active')
    if (open.length) counters.unattributed++
    const finished = tasks.map(task => task.finishedAt).filter(Number.isFinite)
    entry.owners = [{ path: entry.path, source: 'run-window', taskIds,
      state: open.length ? 'active' : 'finished', ...(open.length ? { activeTaskIds: open } : {}),
      finishedAt: finished.length ? Math.max(...finished) : null }]
  }
  return { assign, counters, runsStatus }
}

async function discover(manifest, deps, cacheOnly) {
  const candidates = new Map(), main = new Set(), repos = new Set(), discoveryErrors = [], failedRoots = []
  const staleRegistrations = [], missingRepositories = []
  const unresolved = [], repositoryRoots = new Map(), mains = new Map(), boundaries = new Map()
  const fixed = ['atelier-work', 'worktrees', 'atelier-worktrees'].map(name => join(manifest.home, name))
  // atelier-work holds projects. Only the dedicated layouts contain direct worktree children.
  const worktreeRoots = new Set(fixed.slice(1))
  const excludedChildren = new Map()
  const excludeChild = (path, reason, root) => {
    if (!worktreeRoots.has(dirname(path)) || !realDir(lstatSync(path)) || realpathSync(path) !== path) return false
    // An existing directory may still contain source. Veto overlapping paths
    // and same-name peers without marking the repository inventory incomplete.
    unresolved.push({ path, root, resolved: path, child: true })
    excludedChildren.set(path, reason)
    return true
  }
  const denied = error => ['EACCES', 'EPERM'].includes(error.code)
  const probePointer = (path, root) => {
    // Git, the layout and the owner manifest can all name the same child.
    if (excludedChildren.has(path)) {
      if (root) unresolved.push({ path, root, resolved: path })
      return 'excluded'
    }
    try {
      if (lexicalExists(join(path, '.git'))) return 'present'
    } catch (error) {
      if (!denied(error) || !excludeChild(path, 'unreadable-worktree', root)) throw error
      return 'excluded'
    }
    if (worktreeRoots.has(dirname(path)) && lexicalExists(path) && excludeChild(path, 'not-worktree', root)) return 'excluded'
    return 'missing'
  }
  const declared = new Set(), aliases = new Map()
  const pairs = new Map(), caseCheckouts = new Set()
  const registrations = new Map()
  const deregistered = entry => registrations.get(identity(entry.meta.common)).removed(entry.meta.admin)
  const remember = (proof, entry) => {
    if (!proof || proof === true) return proof
    const key = JSON.stringify([proof.left, proof.right, proof.kind])
    const previous = pairs.get(key)
    if (previous && proof.token !== previous.token) throw new Error('Changed Git identity')
    pairs.set(key, proof)
    caseCheckouts.add(entry)
    return true
  }
  const matches = (entry, a, b) => remember(sameGitObject(a, b), entry)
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
        for (const proof of entry.meta.cases ?? []) remember(proof, entry)
        if (kind === 'main-checkout') main.add(key)
        if (kind === 'stale-gitdir' || kind === 'missing-admin') boundaries.set(path, entry)
      } catch (error) {
        // Only failures reading this child's own pointer are local. A
        // conflicting back-pointer or alias can affect other registrations.
        const local = (repo && error.invalidPointer) || (denied(error) && error.path === join(path, '.git'))
        if (local && path === typedPath && excludeChild(path, 'unreadable-worktree', repo)) {
          candidates.delete(key)
          return null
        }
        fail(path, error, true)
      }
    }
    if (path !== entry.path && !matches(entry, path, entry.path)) entry.conflict = true
    entry.aliases.add(typedPath)
    if (repo) {
      if (!entry.registrations.has(repo)) entry.registrations.set(repo, new Set())
      entry.registrations.get(repo).add(typedPath)
      if (typedPath !== path) {
        aliases.set(typedPath, path)
        // A registered symlink still vetoes its peers through both names,
        // but following it cannot establish an independent registration.
        if (!matches(entry, typedPath, path)) entry.conflict = true
      }
    }
    entry.sources.add(source)
    entry.locked ||= locked
    return entry
  }
  const repository = typed => {
    const entry = add(typed, 'repository')
    repos.add(entry.path)
    if (entry.meta?.kind === 'main-checkout') {
      const key = directoryKey(entry.meta.common), prior = mains.get(key)
      if (prior && (!matches(entry, prior.path, entry.path) || !matches(entry, prior.meta.common, entry.meta.common))) {
        fail(entry.path, new Error('Conflicting main checkouts'), true)
      } else mains.set(key, entry)
    }
  }
  for (const root of manifest.repositories) {
    const { ancestor, resolved } = locate(root)
    if (ancestor !== resolved) {
      if (lexicalExists(root)) fail(root, new Error('Missing repository'))
      else {
        missingRepositories.push({ name: root })
        failedRoots.push(root) // Preserve layout and alias vetoes for related groups.
      }
      continue
    }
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
    worktreeRoots.add(join(repo, '.worktrees'))
    worktreeRoots.add(repo + '-worktrees')
  }
  for (const repo of repos) {
    const entry = candidates.get(identity(repo)), meta = entry.meta
    if (!meta || meta.kind === 'stale-gitdir' || meta.kind === 'missing-admin') {
      repositoryRoots.set(entry.key, repo)
      continue
    }
    const commonKey = directoryKey(meta.common)
    if (!registrations.has(commonKey)) registrations.set(commonKey, registrationSet(meta.common))
    try {
      const records = porcelain(await deps.git(['worktree', 'list', '--porcelain', '-z'], repo))
      const known = mains.get(directoryKey(meta.common))
      const first = records[0].path
      const root = known?.path ?? realpathSync(first)
      const directMain = matches(entry, first, root)
      if (records[0].prunable || (!directMain &&
          (!regularFile(lstatSync(join(root, '.git'))) || !matches(entry, first, meta.common)))) {
        throw new Error('Conflicting main registration')
      }
      const primary = checkout(root)
      if (primary.kind !== 'main-checkout' || !matches(entry, primary.common, meta.common) ||
          (known && primary.token !== known.meta.token)) throw new Error('Unknown main registration')
      if (meta.kind === 'linked' && !records.slice(1).some(r => !r.prunable && !r.bare && matches(entry, r.path, repo))) {
        throw new Error('Missing checkout registration')
      }
      if (checkout(repo).token !== meta.token) throw new Error('Changed repository')
      const principal = add(root, 'primary')
      if (first !== root && directMain) principal.aliases.add(first)
      mains.set(directoryKey(meta.common), principal)
      main.add(principal.key)
      repositoryRoots.set(principal.key, principal.path)
      const listed = new Set()
      for (const record of records.slice(1)) {
        const { path } = record
        // A prunable registration can still point at an existing source directory.
        const present = !record.bare && lexicalExists(path)
        if (present && worktreeRoots.has(dirname(path)) && probePointer(path, principal.path) === 'excluded') continue
        if (present && !record.prunable) {
          const linked = add(path, 'registered', !!record.locked, principal.path)
          if (!linked) continue
          if (!listed.has(linked.key) && !linked.conflict && linked.meta?.kind === 'linked' &&
              matches(linked, linked.meta.common, meta.common)) {
            listed.add(linked.key)
            continue
          }
          linked.conflict = true
        }
        // A prunable token alone may mean just the .git file disappeared.
        if (record.prunable && !record.bare) {
          try {
            if (!lstatSync(path, { throwIfNoEntry: false })) {
              const { ancestor, resolved } = ownerLocation(path)
              if (ancestor !== resolved) {
                staleRegistrations.push({ name: path, root: principal.path })
                unresolved.push({ path, root: principal.path, resolved })
                continue
              }
            }
          } catch { /* Unknown absence remains a discovery failure. */ }
        }
        unresolved.push({ path, root: principal.path })
        fail(path, new Error('Invalid linked registration'))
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
  const roots = new Set([fixed[0], ...worktreeRoots])
  for (const root of roots) {
    if (!lexicalExists(root)) continue
    const resolved = realpathSync(root)
    directoryKey(resolved)
    for (const child of readdirSync(resolved)) {
      const path = join(root, child), stat = lstatSync(path)
      if (stat.isSymbolicLink()) { aliases.set(path, realpathSync(path)); continue }
      if (!realDir(stat)) continue
      if (probePointer(path) === 'present') add(path, 'root')
      if (root === fixed[0] && main.has(identity(path))) roots.add(path)
    }
  }
  for (const owner of manifest.owned) if (probePointer(owner.path) === 'present') add(owner.path, 'owned')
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
  // Finish alias discovery before freezing the inventory. An owner alias
  // resolved through a missing descendant may not occur in Git's list.
  for (const entry of candidates.values()) {
    if (entry.meta && checkout(entry.path).token !== entry.meta.token) fail(entry.path, new Error('Changed checkout'), true)
  }
  const attribution = runAttribution(manifest, deps, locate)
  bindPeers(manifest, candidates, repositoryRoots, main, failedRoots, unresolved, fixed, aliases, locate, matches, attribution.assign)
  for (const entry of candidates.values()) {
    const group = entry.group
    group.discoveryRelated ||= unbounded
    // Newly eligible checkouts need live proof of a merge even when ordinary
    // legacy cleanup would accept a cached remote-tracking branch.
    if (entry.owners.some(owner => owner.source === 'run-window') ||
        !entry.owners.length && (group.members.length > 1 || discoveryErrors.length)) group.requireMerge = true
  }
  const caseEvidence = [...pairs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, proof]) => proof)
  cacheOnly ||= caseEvidence.length > 0
  const groupsByCommon = new Map(), allGroups = new Set()
  for (const entry of candidates.values()) {
    for (const group of entry.groups) allGroups.add(group)
    const common = entry.meta?.common
    if (!common || boundaries.has(entry.path)) continue
    const key = directoryKey(common)
    if (!groupsByCommon.has(key)) groupsByCommon.set(key, new Set())
    for (const group of entry.groups) groupsByCommon.get(key).add(group)
  }
  const vetoed = new Set(), seenTargets = new Set()
  const veto = group => {
    if (vetoed.has(group)) return
    vetoed.add(group)
    for (const member of group.members) for (const peer of member.groups) veto(peer)
  }
  // A checkout added or removed during the run affects only the group with
  // its leaf name in that layout, and any checkout overlapping its path.
  const vetoTarget = target => {
    if (seenTargets.has(target)) return
    seenTargets.add(target)
    // Registered peers can live outside every known layout. Protect
    // matching leaves (including ancestors of nested targets) across
    // repositories, plus either direction of overlap through any alias.
    const leaves = new Set(protectionKey(target).split(sep))
    for (const group of allGroups) {
      if (leaves.has(group.leaf) || group.members.some(member => [...member.aliases].some(path =>
            protectedInside(path, target) || protectedInside(target, path)))) veto(group)
    }
  }
  // A linked checkout that disappeared vetoes only its own group: its
  // registration is gone with it, so nothing else can inherit its path
  // without changing the registrations the run checks before each action.
  let byPath
  const removedCheckout = path => {
    if (lstatSync(path, { throwIfNoEntry: false })) return null
    if (!byPath) {
      byPath = new Map()
      for (const entry of candidates.values()) if (entry.meta?.kind === 'linked') for (const alias of entry.aliases) byPath.set(alias, entry)
    }
    return byPath.get(path) ?? null
  }
  const hostEvidenceIntact = gone => {
    const observations = new Map()
    for (const { left, right, kind, token } of caseEvidence) {
      if (sameGitObject(left, right, kind, observations)?.token !== token) return false
    }
    for (const entry of caseCheckouts) {
      const removed = removedCheckout(entry.path)
      if (removed) { gone.add(removed); continue }
      if (checkout(entry.path, observations).token !== entry.meta.token) return false
    }
    for (const [prefix, { ancestor, key, missing }] of anchors) {
      const removed = removedCheckout(prefix)
      if (removed) { gone.add(removed); continue }
      if (realpathSync(prefix) !== ancestor || identity(ancestor) !== key) return false
      for (const path of missing) if (lstatSync(path, { throwIfNoEntry: false })) return false
    }
    for (const [alias, resolved] of aliases) {
      const removed = removedCheckout(alias) ?? removedCheckout(resolved)
      if (removed && !lstatSync(alias, { throwIfNoEntry: false })) { gone.add(removed); continue }
      if (realpathSync(alias) !== resolved) return false
    }
    for (const entry of boundaries.values()) {
      if (checkout(entry.path).token !== entry.meta.token || [...entry.aliases].some(alias => realpathSync(alias) !== entry.path)) return false
    }
    return true
  }
  let change = null
  const hostBreach = () => {
    change = { host: true }
    return change
  }
  const breach = () => {
    try {
      const gone = new Set()
      if (change?.host || !hostEvidenceIntact(gone)) return hostBreach()
      if (gone.size) {
        change ??= { groups: vetoed }
        for (const entry of gone) veto(entry.group)
      }
      for (const [key, registration] of registrations) {
        const delta = registration.changes()
        if (!delta) continue
        if (delta.host) return hostBreach()
        change ??= { groups: vetoed }
        if (delta.whole) for (const group of groupsByCommon.get(key) || []) veto(group)
        for (const target of delta.targets || []) {
          vetoTarget(target)
          vetoTarget(ownerLocation(target).resolved)
        }
      }
      return change
    } catch { return hostBreach() }
  }
  const intactFor = group => {
    const result = breach()
    return !result || (!result.host && !result.groups.has(group))
  }
  const list = [...candidates.values()].sort((a, b) => Number(a.excluded) - Number(b.excluded) || a.path.localeCompare(b.path))
  const exclusions = {}
  for (const reason of excludedChildren.values()) increment(exclusions, reason)
  if (staleRegistrations.length) exclusions['stale-registration'] = staleRegistrations.length
  if (missingRepositories.length) exclusions['missing-repository'] = missingRepositories.length
  for (const entry of list) {
    entry.exclusion = stale.has(entry) ? 'stale-gitdir' : entry.meta?.kind === 'main-checkout' ? 'main-checkout' :
      entry.excluded || entry.failed || entry.locked || entry.group.unsafe ? 'protected-group' : null
    if (entry.exclusion) increment(exclusions, entry.exclusion)
  }
  return { attribution: attribution.counters, runsStatus: attribution.runsStatus, byIdentity: candidates, candidates: list, discoveryErrors, exclusions, unbounded, deregistered, cacheOnly, caseEvidence,
    staleRegistrations, missingRepositories, breach, intactFor, intact: () => !breach(), hostIntact: () => !breach()?.host,
    boundary: JSON.stringify([cacheOnly, caseEvidence, [...caseCheckouts].map(e => [e.path, e.meta?.token]).sort(),
      [...boundaries.values()].map(e => [e.path, e.meta.token, [...e.aliases].sort()]).sort()]) }
}
// The inventory is a veto index. Only an actual ancestor identity can confer
// ownership. Missing descendants and uncertain registrations may only retain.
function bindPeers(manifest, candidates, repos, main, failedRoots, unresolved, roots, links, locate, sameDirectory, attribute) {
  const presentKey = path => lexicalExists(path) ? identity(canonical(path)) : null
  const broad = new Set([manifest.home, ...roots].map(presentKey))
  const projects = new Map(), groups = new Map()
  const aliases = manifest.repositories.map(path => [path, ownerLocation(path).resolved])
  const declarations = new Set(aliases.map(([, path]) => presentKey(path)))
  const parents = new Map()
  for (const repo of repos.values()) {
    const key = identity(dirname(repo))
    parents.set(key, (parents.get(key) ?? 0) + 1)
  }
  const projectFor = repo => {
    const parent = dirname(repo), key = identity(parent)
    if (broad.has(key) || parent === '/') return repo
    if (declarations.has(key) || parents.get(key) > 1) return parent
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
  for (const item of unresolved) if (item.child) exclusions.push(item.path)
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
      if (identity(resolved) === entry.key) entry.aliases.add(typed)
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
  // A failed repository may have its own sibling layout even if the
  // repository itself is absent. Bound its aliases and their first missing
  // component just like ownership aliases. They can veto, never grant access.
  const failedLayouts = new Map()
  for (const root of failed) {
    const layouts = new Set([root])
    for (const path of [join(root, '.worktrees'), root + '-worktrees']) {
      const { resolved } = locate(path, true)
      layouts.add(path)
      layouts.add(resolved)
    }
    failedLayouts.set(root, [...layouts])
  }
  const affected = (entry, root) => [...entry.aliases].some(path =>
    failedLayouts.get(root).some(layout => (!sharedMissing.has(root) || !entry.registrations.size ||
      protectedInside(layout, root)) && protectedInside(path, layout)))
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
    for (const path of entry.aliases) {
      matching(path, include)
      if (entry.meta && path !== entry.path && !sameDirectory(entry, realpathSync(path), entry.path)) entry.conflict = true
    }
    if (!matches.size) include(project(entry.path), basename(entry.path))
    entry.registration = [...entry.registrations].map(([root, paths]) => {
      const source = candidates.get(identity(root))
      return [root, source?.meta?.token ?? checkout(root).token, [...paths].sort()]
    }).sort()
    // Expiring an inferred owner walks the checkout, so it needs the
    // registration above. Groups and vetoes below read the result.
    attribute(entry)
    entry.groups = matches
    entry.group = [...matches].sort((a, b) => a.id.localeCompare(b.id))[0]
    entry.failed = [...failed].some(root => affected(entry, root))
    // Both cache pruning and checkout removal can erase an excluded child.
    entry.excluded = entry.path === '/' || entry.key === homeIdentity || main.has(entry.key) ||
      [...entry.aliases].some(path => exclusions.some(root => protectedInside(path, root) || protectedInside(root, path)))
    for (const g of matches) {
      if (matches.size > 1 || entry.conflict || entry.registrations.size > 1) g.unsafe = 'conflicting-registration'
      g.members.push(entry)
    }
  }

  function related(path, visit, paths = pathsOf(path)) {
    for (const alias of paths) {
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
  const incompleteRepos = new Set()
  for (const { root, path, resolved } of unresolved) {
    // Only unresolved locations leave the repository inventory incomplete.
    if (!resolved) incompleteRepos.add(root)
    // Stale registrations can veto peers without anchoring their missing paths.
    const paths = resolved ? new Set([path, resolved]) : pathsOf(path)
    related(path, g => { g.unsafe = 'unresolved-registration' }, paths)
    for (const alias of paths) {
      const g = groups.get(repoProjects.get(root)?.key + '/' + protectionKey(basename(alias)))
      if (g) g.unsafe = 'unresolved-registration'
    }
  }
  const blockDiscovery = g => {
    g.discoveryRelated = true
    g.unsafe = 'discovery-failed'
  }
  for (const root of failed) {
    related(root, blockDiscovery)
    for (const path of [root, join(root, '.worktrees'), root + '-worktrees']) {
      if (!lexicalExists(path)) continue
      for (const p of layoutIndex.get(protectionKey(realpathSync(path))) || []) {
        if (p.root === root || p.repositories.has(root)) continue
        for (const g of groups.values()) if (g.project === p) blockDiscovery(g)
      }
    }
  }
  for (const g of groups.values()) {
    const p = g.project
    g.incompleteRegistration = g.members.some(m => [...m.registrations.keys()].some(repo => incompleteRepos.has(repo)))
    g.discoveryRelated ||= [...failed].some(root => protectedInside(p.root, root) ||
      g.members.some(m => m.failed || [...m.registrations.keys()].some(repo => protectedInside(repo, root))))
    if (g.members.length > 1 && g.members.some(m => m.registrations.size !== 1)) g.unsafe ||= 'unregistered-sibling'
    if ([...failed].some(root => root === p.root || p.repositories.has(root) &&
        g.members.some(m => [...m.aliases].some(path => protectedInside(path, p.root) || protectedInside(path, root + '-worktrees')) ||
          [...m.registrations.keys()].some(repo => repo !== p.root)))) g.unsafe ||= 'discovery-failed'
    if (g.members.some(m => m.failed || m.excluded || m.locked)) g.unsafe ||= 'protected'
    // A lone checkout of an open task is not a peer of anything. Its caches go
    // through the dormant lane; any group of two or more stays protected.
    if (g.members.some(m => m.running || m.incompleteHistory || g.members.length > 1 && m.owners.some(o => o.state === 'active'))) g.unsafe ||= 'ownership'
  }
  // Propagate vetoes over every shared identity, independent of list order.
  const pending = [...groups.values()].filter(g => g.unsafe)
  for (const g of pending) for (const m of g.members) for (const other of m.groups) {
    if (!other.unsafe) { other.unsafe = g.unsafe; pending.push(other) }
  }
  for (const g of groups.values()) {
    g.fingerprint = JSON.stringify([g.id, g.unsafe, g.discoveryRelated, [...g.project.layouts].sort(), g.members.map(m => [
      m.key, m.path, m.confirmedUnowned, m.incompleteHistory, m.locked, m.excluded, m.failed, m.meta?.token, [...m.aliases].sort(),
      [...m.groups].map(group => group.id).sort(), [...m.registration],
      m.owners.map(o => [o.path, o.source, o.state, o.finishedAt, [...o.taskIds].sort()]).sort()
    ]).sort()])
  }
}

function excludedPaths(manifest) {
  // A project migrated to the worker workspace can retain an independent
  // personal checkout in the home directory. Protect its entire local layout.
  const workspace = join(manifest.home, 'atelier-work')
  const personal = new Set()
  for (const repo of manifest.repositories) {
    // A nested repo can list a linked checkout under the personal project
    // even when the coordinator has registered only the worker copy.
    for (const path of [resolve(repo), canonical(repo)]) {
      if (!protectedInside(path, workspace)) continue
      const name = path.split(sep)[workspace.split(sep).length]
      if (name) personal.add(join(manifest.home, name))
    }
  }
  // A host agent has no stable checkout of its own to protect.
  return [...personal, join(manifest.home, 'atelier'), ...(manifest.stableCheckout ? [manifest.stableCheckout] : []), manifest.dataDir, join(manifest.home, 'Documents/Codex'),
    join(manifest.home, 'Library'), ...(manifest.extraExcludedRoots ?? [])].flatMap(path => [resolve(path), canonical(path)])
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
    [...m.aliases].every(alias => sameGitObject(realpathSync(alias), m.path)))
}

function nulFields(out) {
  if (typeof out !== 'string' || out.includes('\ufffd') || (out && !out.endsWith('\0'))) throw new Error('Invalid Git output')
  return out.split('\0').filter(Boolean)
}

function adminState(entry, sharedIdentityOnly = false) {
  const pointer = join(entry.path, '.git')
  const { admin, common, token } = checkout(entry.path)
  if (entry.registrations.size !== 1 || token !== entry.meta.token) return null
  if (['locked', 'index.lock', 'MERGE_HEAD', 'REBASE_HEAD', 'rebase-apply', 'rebase-merge', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'sequencer'].some(name => lexicalExists(join(admin, name)))) return null
  const [repo] = entry.registrations.keys(), dotGit = join(repo, '.git')
  const primary = checkout(repo)
  if (primary.token !== entry.registration[0][1] || !sameGitObject(primary.common, common) || !['HEAD', 'index'].every(name => regularFile(lstatSync(join(admin, name))))) return null
  const metadata = [pointer, common, admin, dotGit, ...['index', 'HEAD', 'commondir', 'gitdir'].map(name => join(admin, name))]
  const log = join(admin, 'logs/HEAD')
  if (lexicalExists(log)) metadata.push(log)
  return metadata.map(path => {
    const s = lstatSync(path, { bigint: true })
    // Fetch and worktree adds touch the common directory. Its identity and all
    // per-checkout stamps must survive that wait.
    if (sharedIdentityOnly && path === common) return identity(path)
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

async function checkPeers(entry, deps, scan, early = false, released = false, idleCache = false) {
  const group = entry.group
  if (group.unsafe) return group.unsafe
  if (group.members.length > WORKTREE_CACHES.maxWorktrees) return 'walk-limit'
  try {
    if (!membershipIntact(group)) return 'membership-changed'
    const evidence = new Map()
    for (const peer of group.members) {
      if (peer.excluded || peer.failed || peer.locked) return 'protected'
      if (worktreeInUse(peer, scan)) return 'in-use'
      if (!early && group.members.length === 1 && !group.requireMerge) continue
      if (!idleCache && peer.owners.some(owner => owner.state === 'active')) return 'ownership'
      const minimum = idleCache ? cacheMinimum(peer) : null
      if (idleCache && !minimum) return 'ownership'
      const exempt = minimum || released && peer === entry
      if (!exempt && peer.owners.some(o => o.state !== 'finished' || early && o.source === 'run-window')) return 'ownership'
      if (!exempt && !peer.owners.length && (early || group.discoveryRelated && group.members.length > 1)) return 'ownership'
      const walk = walkWorktree(peer, deps)
      if (group.members.length > 1 && !peer.owners.length && !classifyWorktree({ owners: [], activityAt: walk.activityAt, now: deps.now() }).qualifies) return 'ownership'
      if (minimum && cacheIdle(peer, walk, deps.now()) < minimum) return 'recent-peer'
      evidence.set(peer, [adminState(peer), walk.activityAt])
      if (walk.nested || !await cleanGit(peer, deps)) return 'unsafe-git'
      if (early && cacheIdle(peer, walk, deps.now()) < WORKTREE_CACHES.pressureIdleMs) return 'recent-peer'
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
  const targets = [], links = [], fileTargets = new Set()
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
        if (stat.isSymbolicLink() && CACHE_LINK_NAMES.has(name)) links.push(current)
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
  // Cache roots normally end the source walk. With overlapping tasks a
  // recent file inside any one of them also protects all the other caches.
  if (overlappingRuns(entry.owners) && activityAt <= limits.now() - WORKTREE_CACHES.unownedIdleMs) {
    const observeTarget = (target, depth) => {
      limit()
      const stat = lstatSync(target)
      if (!realDir(stat)) return observe(stat)
      if (depth > WORKTREE_CACHES.maxWalkDepth) throw Object.assign(new Error('Walk depth limit'), { reason: 'walk-limit' })
      for (const name of readdirSync(target)) observeTarget(join(target, name), depth + 1)
    }
    for (const target of targets) observeTarget(target, 0)
  }
  unlockedAdmin(entry)
  // These metadata paths are expressly resolved for activity, never deletion.
  for (const name of ['HEAD', 'index']) if (lexicalExists(join(admin, name))) observe(lstatSync(join(admin, name)))
  // Git maintenance can rewrite every reflog at once without moving HEAD.
  const log = join(admin, 'logs/HEAD')
  if (lexicalExists(log)) {
    const stat = lstatSync(log)
    if (!regularFile(stat) || stat.size > 1024 * 1024) observe(stat)
    else if (stat.size) {
      const lines = readFileSync(log, 'utf8').trimEnd().split('\n')
      for (const line of lines) {
        const event = /^[0-9a-f]{40,64} [0-9a-f]{40,64} .*? <[^>]*> (\d+) [+-]\d{4}(?:\t|$)/.exec(line)
        if (!event || !Number.isSafeInteger(Number(event[1]) * 1000)) { observe(stat); break }
        activityAt = Math.max(activityAt, Number(event[1]) * 1000)
      }
    }
  }
  return { targets, links, fileTargets, activityAt, nested, admin }
}

// Ordinary singleton caches may coexist with edits. Recheck the live lock
// separately from the stricter clean-worktree proof after the last inspection.
function unlockedAdmin(entry) {
  try {
    const { admin, token, kind } = checkout(entry.path)
    if (kind !== 'linked' || entry.meta.token !== token ||
        entry.registration.some(([root, expected]) => {
          const primary = checkout(root)
          return primary.token !== expected || !sameGitObject(primary.common, entry.meta.common)
        })) throw new Error('Changed Git directory')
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

function inspectTarget(path, strict = false) {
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
      const child = join(parent, name)
      if (strict && protectedPayloadPath(child)) return 'protected-content'
      const stat = lstatSync(child)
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

function measureTree(path, current = () => true, device, links = null) {
  let bytes = 0
  let count = 0
  const walk = (file, depth = 0) => {
    const stat = lstatSync(file)
    if (device !== undefined && (BigInt(stat.dev) !== device || ++count > WORKTREE_CACHES.maxWalkEntries + 1 ||
        depth > WORKTREE_CACHES.maxWalkDepth + 1 || (count % 256 === 1 && !current()) ||
        !(realDir(stat) || (regularFile(stat) && stat.nlink === 1) ||
          (stat.isSymbolicLink() && links?.has(file))))) throw new Error('Checkout inventory changed')
    bytes += stat.blocks * 512
    if (realDir(stat)) for (const name of readdirSync(file)) walk(join(file, name), depth + 1)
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
// Keep the ordinary heads map even when the default cannot be proved.
function advertisement(output, remote, heads) {
  let ref, tip, invalid = !output.endsWith('\n')
  const oid = '(?:[0-9a-f]{40}|[0-9a-f]{64})'
  const branch = new RegExp('^(' + oid + ')\\trefs/heads/(\\S+)$')
  const head = new RegExp('^(' + oid + ')\\tHEAD$')
  for (const line of output.split('\n').slice(0, -1)) {
    const match = line.match(branch)
    if (match) {
      const key = 'refs/remotes/' + remote + '/' + match[2]
      if (heads.has(key)) invalid = true
      heads.set(key, match[1])
    } else if (!ref && /^ref: refs\/heads\/\S+\tHEAD$/.test(line)) {
      ref = line.split('\t')[0].slice(5)
    } else if (!tip && head.test(line)) tip = line.match(head)[1]
    else invalid = true
  }
  if (invalid || !ref || !tip || remote !== 'origin') return
  const tracking = 'refs/remotes/origin/' + ref.slice(11)
  if (heads.get(tracking) === tip) return { ref, tracking, tip }
}

function repositoryState(common, cwd, deps, cache, removal, early = false, current = () => true) {
  if (!cache.has(common)) cache.set(common, (async () => {
    // gitdir-scoped credentials may only be available in the stable
    // checkout. Its common Git directory must match the linked checkout.
    if (deps.stableCheckout && join(deps.stableCheckout, '.git') === common) cwd = deps.stableCheckout
    const heads = new Map(), timeout = WORKTREE_CACHES.fetchTimeoutMs
    let live
    try {
      const remotes = (await deps.git(['remote'], cwd)).split('\n').filter(Boolean)
      if (early && (remotes.length !== 1 || remotes[0] !== 'origin')) return { verified: false, heads, deferred: remotes.length > 0 }
      if (!remotes.length) throw new Error('No remote')
      for (const remote of remotes) {
        if (!current()) return { verified: false, heads }
        await deps.git(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', remote], cwd, { timeout })
      }
      for (const remote of remotes) {
        if (!current()) return { verified: false, heads }
        const output = await deps.git(['ls-remote', '--symref', remote, 'HEAD', 'refs/heads/*'], cwd, { timeout })
        const proof = advertisement(output, remote, heads)
        if (remote === 'origin') live = proof
      }
      return { verified: true, heads, live, cwd }
    } catch {
      removal.fetchErrors.push({ name: common, error: 'Remote verification failed' })
      return { verified: false, heads }
    }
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

async function hasWorktreeRefs(path, deps) {
  return (await deps.git(['for-each-ref', '--format=%(refname)', 'refs/worktree', 'refs/bisect', 'refs/rewritten'], path)) !== ''
}

/** Local Git reads only; the caller fetches `remote` first. Resolves to a
 * removal plan only when Git proves the whole worktree can be recreated from
 * its remote; otherwise to the first retain reason. */
async function localPlan(entry, walked, allowed, deps, common, strict) {
  if (walked.nested) return { reason: 'nested-repository' }
  const matches = porcelain(await deps.git(['worktree', 'list', '--porcelain', '-z'], common)).slice(1)
    .filter(item => lexicalExists(item.path) && identity(canonical(item.path)) === entry.key)
  const [record] = matches
  if (strict && (matches.length !== 1 || record.path !== entry.path || (!record.branch && !record.detached))) return { reason: 'not-linked' }
  if (!record || record.prunable || record.bare) return { reason: 'not-linked' }
  if (record.locked) return { reason: 'git-locked' }
  const blocking = [], regenerable = [], envCopies = []
  const status = statusEntries(await deps.git(['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal'], entry.path))
  const evidence = await toolEvidence(status, entry, deps)
  for (const { code, name } of status) {
    if (code === '??') return { reason: 'untracked-files' }
    if (code !== '!!') return { reason: 'uncommitted-changes' }
    const rel = name.replace(/\/$/, ''), path = join(entry.path, rel)
    if (allowed(path)) continue
    if (regenerableIgnored(entry.path, path, evidence)) regenerable.push(rel)
    else if (envCopy(entry.path, rel, envSources(entry))) envCopies.push(rel)
    else blocking.push(name)
  }
  if (blocking.length) return { reason: 'ignored-content', blocking }
  // Assume-unchanged and skip-worktree entries hide edits from git status.
  if ((await deps.git(['ls-files', '-v', '-z'], entry.path)).split('\0').some(line => /^[a-zS]/.test(line))) return { reason: 'hidden-index-flags' }
  if (await hasWorktreeRefs(entry.path, deps)) return { reason: 'worktree-refs' }
  const head = (await deps.git(['rev-parse', '--verify', 'HEAD'], entry.path)).trim(), branch = (await deps.git(['rev-parse', '--abbrev-ref', 'HEAD'], entry.path)).trim()
  const label = branch === 'HEAD' ? '(no branch)' : branch
  // refs/stash is shared by all worktrees; a stash on this branch or HEAD belongs here.
  const stashes = (await deps.git(['stash', 'list', '--format=%P%x09%gs'], entry.path)).split('\n').filter(Boolean)
  if (stashes.some(line => { const [parents, subject = ''] = line.split('\t'); return parents.split(' ')[0] === head || subject.startsWith(`WIP on ${label}:`) || subject.startsWith(`On ${label}:`) })) return { reason: 'stash' }
  // A detached checkout has no local branch to retain its previous commits.
  // Never let the ordinary seven-day path fall back to a tracking ref.
  if (record.detached || branch === 'HEAD') {
    if (!record.detached || matches.length !== 1 || record.path !== entry.path || branch !== 'HEAD' ||
        head !== record.HEAD || metadataLine(join(entry.meta.admin, 'HEAD')).value !== head)
      return { reason: 'changed-during-check' }
  } else if (strict) {
    const ref = (await deps.git(['symbolic-ref', '-q', 'HEAD'], entry.path)).trim()
    if (ref !== record.branch || ref !== 'refs/heads/' + branch || head !== record.HEAD ||
        (await deps.git(['rev-parse', '--verify', ref], entry.path)).trim() !== head) return { reason: 'changed-during-check' }
  }
  return { common, path: record.path, head, branch: record.detached ? null : branch, evidence, regenerable: regenerable.sort(), envCopies: envCopies.sort() }
}

function envSources(entry) {
  const [repo] = entry.registrations?.keys() ?? []
  return { admin: entry.meta?.admin, main: repo }
}

export async function proveReconstructible(entry, walked, allowed, deps, common, remote, strict = false, allowPushed = false) {
  strict ||= allowPushed
  const plan = await localPlan(entry, walked, allowed, deps, common, strict)
  if (plan.reason) return plan
  const { head } = plan
  if (strict || plan.branch === null || entry.group.requireMerge) {
    if (!remote?.verified || !remote.live || lexicalExists(join(common, 'info/grafts'))) return { reason: 'remote-unverified' }
    const { ref, tracking, tip } = remote.live
    try {
      await deps.git(['check-ref-format', ref], entry.path)
      if ((await deps.git(['rev-parse', '--is-shallow-repository'], entry.path)).trim() !== 'false' ||
          (await deps.git(['rev-parse', '--verify', tracking], entry.path)).trim() !== tip) return { reason: 'remote-unverified' }
      try {
        await deps.git(['merge-base', '--is-ancestor', head, tip], entry.path)
      } catch (error) {
        // Only an explicit completion permits restoring from a feature branch.
        // Inferred owners and detached checkouts still need the default branch.
        if (!allowPushed || (error.code !== 1 && error.status !== 1) || !plan.branch ||
            !entry.owners.length || !entry.owners.every(owner => owner.state === 'finished' &&
              owner.source !== 'run-window' && owner.path === entry.path)) throw error
        const branchRef = 'refs/heads/' + plan.branch
        const branchTracking = 'refs/remotes/origin/' + plan.branch
        const branchTip = remote.heads.get(branchTracking)
        if (!branchTip) return { reason: 'unpushed-commits' }
        // A cached tracking ref can survive a branch deletion. Check the live
        // head again because this repository's fetch may precede many proofs.
        if ((await deps.git(['rev-parse', '--verify', branchTracking], entry.path)).trim() !== branchTip ||
            await deps.git(['ls-remote', '--heads', 'origin', branchRef], remote.cwd ?? entry.path,
              { timeout: WORKTREE_CACHES.fetchTimeoutMs }) !== branchTip + '\t' + branchRef + '\n')
          return { reason: 'remote-unverified' }
        try { await deps.git(['merge-base', '--is-ancestor', head, branchTip], entry.path) }
        catch (cause) { return { reason: cause.code === 1 || cause.status === 1 ? 'unpushed-commits' : 'remote-unverified' } }
        return { ...plan, proof: 'remote-verified', ref: branchRef, tracking: branchTracking, tip: branchTip }
      }
      // Removing a detached checkout also removes its private HEAD log.
      // Refuse if that would orphan an earlier local commit.
      if (plan.branch === null) {
        const log = (await deps.git(['log', '-g', '-513', '--format=%H', 'HEAD'], entry.path)).trim().split('\n')
        if (log.length > 512 || log.some(id => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) ||
            await deps.git(['rev-list', '--max-count=1', ...new Set(log), '--not', tip], entry.path)) return { reason: 'not-merged' }
      }
      return { ...plan, proof: 'remote-default', ref, tracking, tip }
    } catch (error) { return { reason: error.code === 1 || error.status === 1 ? 'not-merged' : 'remote-unverified' } }
  }
  const containing = (await deps.git(['for-each-ref', '--contains', head, '--format=%(refname)%09%(objectname)', 'refs/remotes'], entry.path)).split('\n').filter(Boolean).map(line => line.split('\t'))
  if (!containing.length) return { reason: 'unpushed-commits' }
  if (!remote.verified) return { reason: 'remote-unverified' }
  // After a successful fetch, the remote itself must still have a containing head.
  if (containing.some(([ref, sha]) => remote.heads.get(ref) === sha)) return { ...plan, proof: 'remote-verified' }
  return { reason: 'remote-unverified' }
}

const pressureNames = new Set(['.venv', '.mypy_cache', 'node_modules'])
const compilers = ['client-production', 'server-production', 'edge-server-production']

export function inferredOnly(entry) {
  return entry.owners.length > 0 && !entry.excluded && !entry.incompleteHistory &&
    entry.owners.every(owner => owner.source === 'run-window' && owner.path === entry.path) &&
    entry.group.members.length === 1 && entry.registrations.size === 1
}

// A missing, disabled or truncated run history cannot establish non-ownership.
function pressureException(entry) {
  return inferredOnly(entry) && entry.owners.every(o => o.state === 'finished') || (entry.confirmedUnowned === true && !entry.owners.length &&
    !entry.incompleteHistory && !entry.excluded && entry.group.members.length === 1 && entry.registrations.size === 1)
}

function detached({ admin }) {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(metadataLine(join(admin, 'HEAD')).value)
}

function directLink(entry, release = false) {
  // Pressure may release a cache, never an active owner's checkout.
  if (entry.owners.some(owner => owner.state === 'active')) return false
  const [[repo, , paths] = []] = entry.registration
  return !entry.excluded && entry.meta?.kind === 'linked' && entry.registration.length === 1 && paths.length === 1 && paths[0] === entry.path &&
    entry.aliases.size === 1 && dirname(entry.path) === join(repo, '.worktrees') && directoryKey(dirname(entry.path)) &&
    ((release && pressureException(entry)) || (entry.owners.length > 0 && entry.owners.every(owner =>
      owner.source !== 'run-window' && owner.state === 'finished' && owner.path === entry.path))) &&
    (metadataLine(join(entry.meta.admin, 'HEAD')).value.startsWith('ref: refs/heads/') || release && detached(entry.meta))
}

function pressureTargets(entry, walk) {
  const targets = walk.targets.filter(path => dirname(path) === entry.path && pressureNames.has(basename(path)))
  if (!walk.targets.includes(join(entry.path, '.next')) || !directLink(entry)) return targets
  return targets.concat(compilerTargets(entry.path, compilers))
}

function targetIdentity(path) {
  const keys = []
  for (let dir = path; ; dir = dirname(dir)) {
    keys.push(directoryKey(dir))
    if (dir === dirname(dir)) return keys.join('/')
  }
}

function gitBlobId(bytes, length) {
  return proofHash(length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
}

// Git status cannot see empty directories, hard links or all nested repositories.
// Match the complete tree against stage zero and its necessary parent directories.
function trackedTree(entry, index, device, current, extra = [], latest = Infinity) {
  const snapshot = proofHash('sha256').update(index)
  const stamp = (name, stat) => snapshot.update(JSON.stringify([name, String(stat.ino), String(stat.ctimeNs), String(stat.mtimeNs), String(stat.size)]))
  const files = new Set(['.git']), dirs = new Set(['.'])
  const linkOids = new Map(), links = new Set()
  for (const line of nulFields(index)) {
    const match = /^(100644|100755|120000) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/s.exec(line)
    if (!match) return false
    const [, mode, oid, path] = match
    if (isAbsolute(path) || path.split('/').some(part => !part || part === '..' || part === '.') || files.has(path)) return false
    files.add(path)
    if (mode === '120000') linkOids.set(path, oid)
    for (let dir = dirname(path); !dirs.has(dir); dir = dirname(dir)) dirs.add(dir)
    if (files.size + dirs.size > WORKTREE_CACHES.maxWalkEntries + 2) return false
  }
  if (files.size === 1) return false
  const generated = new Set(extra)
  for (const path of extra) {
    for (let dir = dirname(path); !dirs.has(dir); dir = dirname(dir)) dirs.add(dir)
  }
  let count = 0
  const visit = (name, depth, tool = false) => {
    if (depth > WORKTREE_CACHES.maxWalkDepth || (!dirs.delete(name) && !tool) || !current()) return false
    const path = join(entry.path, name)
    const stat = lstatSync(path, { bigint: true })
    if (!stat.isDirectory() || stat.dev !== device) return false
    stamp(name, stat)
    for (const child of readdirSync(path).sort()) {
      const rel = join(name, child)
      if (rel.includes('\ufffd') || (protectionKey(child) === '.git' && rel !== '.git')) return false
      if (++count > WORKTREE_CACHES.maxWalkEntries) return false
      const extraPath = generated.delete(rel) || tool
      const absolute = join(entry.path, rel)
      const file = lstatSync(absolute, { bigint: true })
      if (dirs.has(rel) || extraPath && file.isDirectory()) {
        if (!visit(rel, depth + 1, extraPath)) return false
      } else {
        if (!files.delete(rel) && !extraPath) return false
        // A cache name can hide tracked files from the initial activity walk.
        if (!extraPath && rel !== '.git' && Number(file.mtimeMs) > latest) return false
        if (file.dev !== device || file.nlink !== 1n) return false
        stamp(rel, file)
        const oid = linkOids.get(rel)
        if (oid) {
          if (!file.isSymbolicLink()) return false
          // Git stores the link text itself. Never resolve or walk its destination.
          const bytes = readlinkSync(absolute, { encoding: 'buffer' })
          if (gitBlobId(bytes, oid.length) !== oid) return false
          snapshot.update(bytes)
          links.add(absolute)
        } else if (!file.isFile() && !(extraPath && !tool && file.isSymbolicLink())) return false
      }
    }
    return true
  }
  if (!visit('.', 0) || files.size || dirs.size || generated.size) return false
  return { digest: snapshot.digest('hex'), links }
}

async function ignoredPacks(entry, path, guard, deps) {
  const prefix = relative(entry.path, path)
  const listed = nulFields(await deps.git(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ':(literal)' + prefix], entry.path))
  const ignored = new Set(listed)
  return ignored.size === guard.entries.size - 1 && [...guard.entries.keys()].every(name => !name || ignored.has(join(prefix, name)))
}

function enabled(data, pressure = false) {
  for (const name of ['disabled', 'worktree-caches.disabled', ...(pressure ? ['worktree-pressure.disabled'] : [])]) {
    try { lstatSync(join(data, 'artifact-retention', name)); return false }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return true
}

// A required marker survives a lost policy across restarts. The runner never
// creates either file, including on hosts which have not opted in.
function readCachePolicy(data) {
  const dir = join(data, 'artifact-retention')
  const stamp = s => [s.dev, s.ino, s.mode, s.uid, s.nlink, s.size, s.ctimeNs, s.mtimeNs].join(':')
  const read = name => {
    const path = join(dir, 'worktree-caches.' + name)
    let stat
    try { stat = lstatSync(path, { bigint: true }) }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 32n || stat.uid !== BigInt(process.getuid()) ||
        ![0o400n, 0o600n].includes(stat.mode & 0o7777n)) throw new Error('Unsafe retention policy')
    const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
    try {
      const token = stamp(stat)
      if (token !== stamp(proofStat(fd, { bigint: true }))) throw new Error('Policy replaced')
      const buffer = Buffer.alloc(Number(stat.size))
      if (readProof(fd, buffer, 0, buffer.length, 0) !== buffer.length ||
          token !== stamp(proofStat(fd, { bigint: true })) || token !== stamp(lstatSync(path, { bigint: true }))) throw new Error('Policy changed')
      return { token, value: buffer.toString('utf8') }
    } finally { closeProof(fd) }
  }
  try {
    const parent = directoryKey(dir)
    const required = read('policy-required'), policy = read('policy')
    if (required && (!policy || required.value !== '')) return null
    if (policy && !['preview', 'preview\n', 'cache-only', 'cache-only\n'].includes(policy.value)) return null
    if (directoryKey(dir) !== parent) return null
    const marker = lstatSync(join(dir, 'worktree-caches.run-owners.disabled'), { bigint: true, throwIfNoEntry: false })
    return { mode: policy?.value.trim() ?? 'default', runsDisabled: !!marker,
      token: JSON.stringify([parent, required, policy, marker && stamp(marker)]) }
  } catch { return null }
}

// The sweep reports free bytes even on hosts that cannot report capacity.
// Only a valid capacity from that same sample can authorize pressure cleanup.
function sampleVolume(data, deps, sweep = false) {
  try {
    const { blocks, bavail, bsize } = sweep ? deps.statfs(data) : deps.statfs(data, { bigint: true })
    const integer = v => typeof v === 'bigint' || Number.isSafeInteger(v)
    if (!integer(bavail) || !integer(bsize) || bsize <= 0 || bavail < 0) return null
    const available = Number(BigInt(bavail) * BigInt(bsize))
    if (!Number.isSafeInteger(available)) return null
    if (!integer(blocks) || blocks <= 0 || BigInt(bavail) > BigInt(blocks)) return sweep ? { available, high: false } : null
    const free = BigInt(bavail) * BigInt(bsize), total = BigInt(blocks) * BigInt(bsize)
    if (!Number.isSafeInteger(Number(total))) return sweep ? { available } : null
    // Free toward the host's cleanup start line: the target it passes, else max(45 GiB, 25% of capacity).
    const floor = 45n * 1024n ** 3n, fraction = (total + 3n) / 4n
    const threshold = Number.isSafeInteger(deps.targetFreeBytes) && deps.targetFreeBytes > 0
      ? BigInt(deps.targetFreeBytes) : fraction > floor ? fraction : floor
    return { available, totalBytes: Number(total), thresholdBytes: Number(threshold),
      high: free < threshold, checkout: 10n * free <= total }
  } catch { return null }
}

function rootsOf(m) {
  return JSON.stringify([m.home, m.dataDir, m.stableCheckout, [...m.repositories].sort(), [...(m.extraExcludedRoots ?? [])].sort()])
}

function projectEvidence(path, cachePath) {
  const inputs = ['pyproject.toml', ...PY_LOCKS, 'setup.cfg', 'setup.py', 'package.json', 'package-lock.json']
  if (cachePath && basename(cachePath) === '__pycache__') {
    const parent = dirname(cachePath)
    if (realpathSync(parent) !== parent) throw new Error('Changed Python source directory')
    for (const name of readdirSync(parent).sort()) {
      if (name.endsWith('.py')) inputs.push(relative(path, join(parent, name)))
    }
  }
  return inputs.map(file => {
    const target = join(path, file)
    if (!lexicalExists(target)) return '-'
    const s = lstatSync(target, { bigint: true })
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
  }).join('/')
}

const developmentCompilers = ['client-development', 'server-development', 'edge-server-development']

function compilerTargets(root, names) {
  let parent = root
  for (const name of ['.next', 'cache', 'webpack']) {
    parent = join(parent, name)
    if (!lexicalExists(parent) || !realDir(lstatSync(parent)) || lexicalExists(join(parent, '.git'))) return []
  }
  return names.map(name => join(parent, name)).filter(path => lexicalExists(path) && realDir(lstatSync(path)))
}

function verifiedCacheTargets(entry, targets, record, result, queue) {
  record.removal = 'cache-only'
  record.reason = 'no-verified-cache'
  const stamp = adminState(entry, true)
  if (!stamp || entry.excluded) { record.reason = 'unsafe-git'; return }
  const project = projectEvidence(entry.path)
  for (const target of targets) {
    const development = target === join(entry.path, '.next')
    const paths = development ? compilerTargets(entry.path, developmentCompilers)
      : dirname(target) === entry.path && pressureNames.has(basename(target)) ? [target] : []
    if (!paths.length) result.kept.push({ name: target, reason: 'unsupported-cache' })
    for (const path of paths) {
      const last = Math.max(record.activityAt, lstatSync(path).mtimeMs, ...entry.owners.map(owner => owner.finishedAt))
      queue.push({ entry, record, path, last, development, key: targetIdentity(path), stamp, project })
    }
  }
}

// The ledger lives for one scan. Both ordinary and pressure passes use the
// same execution point. Audit the full report before applying its path cap.
export function auditCacheActions(report, actions) {
  const caches = report.domains['worktree-caches'], trees = report.domains['worktree-removal']
  const paths = report.dryRun ? caches.planned : [...caches.deleted, ...caches.failed].map(row => row.name)
  if (trees.planned.length || trees.deleted.length || trees.failed.length || trees.merged.planned || trees.merged.deleted ||
      (report.dryRun ? caches.deleted.length + caches.failed.length : caches.planned.length) ||
      paths.length !== actions.size || new Set(paths).size !== paths.length || paths.some(path => !actions.has(path))) {
    throw new Error('Unverified cache action')
  }
}

async function proveRestrictedCache(actions, entry, path, guard, tracked, current, guardIntact, proofState = {}) {
  const name = relative(entry.path, path)
  if (proofState.restricted !== false && name === '.mypy_cache' && !PY_LOCKS.some(file => {
    if (!tracked.has(file)) return false
    const stat = lstatSync(join(entry.path, file))
    return stat.isFile() && stat.size > 0
  })) return false
  proofState.pycache = actions.pycache
  if (!await proveCache(entry.path, name, guard.entries, tracked, current, guardIntact, proofState)) return false
  actions.proofs.set(guard, { entry, path, sourceIntact: proofState.sourceIntact })
  return true
}

async function executeCache({ entry, path, guard, current, early, minIdleMs, renew }, deps, report, actions) {
  const name = relative(entry.path, path)
  const compiler = name.split('/').at(-1)
  const supported = (minIdleMs && basename(name) === '__pycache__') || pressureNames.has(name) || (name === '.next/cache/webpack/' + compiler &&
    (early ? compilers : developmentCompilers).includes(compiler))
  const { idleMs } = classifyWorktree({ owners: entry.owners, activityAt: minIdleMs ? changedAt(guard) : guard.activityAt, now: deps.now(), dormant: Boolean(minIdleMs) })
  const idle = minIdleMs ?? (early ? WORKTREE_CACHES.pressureIdleMs : ownerIdleMs(entry.owners))
  const proof = actions.proofs.get(guard)
  // An open task's checkout only loses a top-level dependency or bytecode cache.
  const open = entry.owners.some(owner => owner.state === 'active') &&
    !(minIdleMs && minIdleMs === cacheMinimum(entry) && independentCache(entry, path))
  if (proof?.entry !== entry || proof.path !== path || proof.sourceIntact?.() === false || open || !supported || !(idleMs >= idle) ||
      entry.group.unsafe || actions.paths.has(path) || guard.path !== path ||
      guard.consumed || !guard.entries.has('') || !safeTarget(path, entry.path) || !current()) throw new Error('Invalid cache proof')
  actions.proofs.delete(guard)
  actions.paths.add(path)
  if (report.dryRun) { report.domains['worktree-caches'].planned.push(path); return }
  const enabled = guard.enabled
  // removeGuarded calls this before every unlink and rmdir. Authority can
  // expire between any two files, even when the target guard is unchanged.
  guard.enabled = () => !deps.stopReason?.() && current() && enabled()
  guard.renew = renew
  const unlink = proof.sourceIntact ? file => {
    if (!proof.sourceIntact(file)) throw new Error('Source changed')
    ;(deps.unlink ?? unlinkSync)(file)
  } : deps.unlink
  try { return await deps.removeEntry(path, unlink, guard) }
  catch (error) { return { bytes: 0, error: errorText(error) } }
}

// Renew before the one-minute limit. A process starting during a long
// deletion must veto further unlinks even if the remaining files still match.
function renewDuringRemoval(entry, deps, scanState, refreshScan, failed) {
  return () => {
    if (deps.now() - scanState().at < WORKTREE_CACHES.scanMaxAgeMs / 2) return
    return refreshScan().then(() => !entry.group.members.some(peer => worktreeInUse(peer, scanState().scan)), failed)
  }
}

async function ordinaryCachePass({ queue, deps, data, report, result, actions, refreshScan, scanState, checkBoundary, current, markIncomplete }) {
  const device = lstatSync(data, { bigint: true }).dev
  const development = queue.filter(item => item.development).sort((a, b) => a.last - b.last || a.path.localeCompare(b.path))
  const start = Math.floor(Date.parse(report.at) / 1800000) % (development.length || 1)
  const selected = new Set([...development.slice(start), ...development.slice(0, start)].slice(0, WORKTREE_CACHES.maxPressureTargets))
  for (const item of queue) {
    if (deps.stopReason?.()) return
    const { entry, record, path, stamp, project } = item
    const retain = reason => {
      if (record.decision === 'kept') record.reason = reason
      result.kept.push({ name: path, reason })
    }
    if (!current()) return
    if (!checkBoundary(entry, record)) {
      if (result.status !== 'pruned') return
      retain('boundary-changed'); continue
    }
    if (item.development && !selected.has(item)) {
      result.deferred++; markIncomplete('budget'); retain('target-cap'); continue
    }
    const unchanged = () => safeTarget(path, entry.path) && targetIdentity(path) === item.key &&
      adminState(entry, true) === stamp && projectEvidence(entry.path) === project &&
      (!item.development || compilerTargets(entry.path, developmentCompilers).includes(path))
    try {
      if (entry.group.unsafe || !unchanged()) { retain('changed-during-check'); continue }
      const inspect = () => inspectGuard(path, device, current, deps.maxTargetEntries)
      const guard = inspect()
      const guardIntact = () => unchanged() && sameGuard(guard, inspect())
      if (!classifyWorktree({ owners: entry.owners, activityAt: guard.activityAt, now: deps.now() }).qualifies) {
        retain('recent-cache'); continue
      }
      const hits = payloadHits(guard.entries)
      if (hits.hard.length) { retain('protected-content'); continue }
      const { targets, tracked } = await ignoredTargets(entry, [path], deps, { kept: [] })
      const proven = targets.length && (!item.development || await ignoredPacks(entry, path, guard, deps)) &&
        unchanged() && await proveRestrictedCache(actions, entry, path, guard, tracked, current, guardIntact)
      if (!current()) return
      if (!checkBoundary(entry, record)) {
        if (result.status !== 'pruned') return
        retain('boundary-changed'); continue
      }
      if (!proven) { retain(hits.deep.length ? 'protected-content' : 'proof-rejected'); continue }
      // Even a singleton needs a clean index and a fresh process scan. Keep
      // peer stamps across all waits, including the process enumeration.
      const peers = entry.group.members.map(peer => [peer, adminState(peer, true), projectEvidence(peer.path)])
      if (peers.some(([, admin]) => !admin) || !await cleanGit(entry, deps)) { retain('unsafe-git'); continue }
      try { await refreshScan() } catch { retain('process-scan-failed'); markIncomplete('process'); return }
      const cause = await checkPeers(entry, deps, scanState().scan)
      if (cause) {
        if (cause === 'inspection-failed' || cause === 'walk-limit') markIncomplete('peer')
        retain(cause); continue
      }
      if (item.development && !await ignoredPacks(entry, path, guard, deps)) { retain('changed-during-check'); continue }
      if (!await cleanGit(entry, deps)) { retain('unsafe-git'); continue }
      const intact = () => current() && checkBoundary(entry, record) && membershipIntact(entry.group) &&
        peers.every(([peer, admin, inputs]) => admin === adminState(peer, true) && inputs === projectEvidence(peer.path))
      const fresh = () => current() && deps.now() >= scanState().at && deps.now() - scanState().at < WORKTREE_CACHES.scanMaxAgeMs
      if (!intact() || !guardIntact()) {
        if (result.status !== 'pruned') return
        if (record.reason === 'boundary-changed') retain(record.reason)
        else { retain('changed-during-check'); markIncomplete('peer') }
        continue
      }
      if (peers.some(([peer]) => {
        const walk = walkWorktree(peer, deps)
        if (walk.nested) throw new Error('Nested project appeared')
        // The source walk skips caches. Inspect every member's skipped
        // targets after the last await, including unsupported cache kinds.
        let activityAt = walk.activityAt
        if (peers.length > 1) for (const target of walk.targets) {
          if (target === path) activityAt = Math.max(activityAt, guard.activityAt)
          else if (walk.fileTargets.has(target)) {
            const stat = lstatSync(target)
            if (!regularFile(stat) || !Number.isFinite(stat.mtimeMs) || stat.mtimeMs < 0) throw new Error('Unknown cache activity')
            activityAt = Math.max(activityAt, stat.mtimeMs)
          } else activityAt = Math.max(activityAt, inspectGuard(target, device, current, deps.maxTargetEntries).activityAt)
        }
        return !classifyWorktree({ owners: peer.owners, activityAt, now: deps.now() }).qualifies
      })) { retain('recent-peer'); continue }
      if (!fresh()) { retain('process-expired'); markIncomplete('process'); return }
      if (deps.stopReason?.()) return
      guard.enabled = fresh
      let scanFailed = false
      const renew = renewDuringRemoval(entry, deps, scanState, refreshScan, () => {
        scanFailed = true
        markIncomplete('process')
        return false
      })
      const removed = await executeCache({ entry, path, guard, current: () => intact() && fresh(), early: false, renew }, deps, report, actions)
      if (!report.dryRun) {
        report.freedBytes += removed.bytes || 0
        if (removed.error || lexicalExists(path)) {
          markIncomplete('deletion')
          result.failed.push({ name: path, error: removed.error ? errorText(removed.error) : 'Cache remains' })
          retain('partial-failure')
          entry.group.unsafe ||= 'partial-failure'
          if (scanFailed) return
          continue
        }
        result.deleted.push({ name: path, bytes: removed.bytes })
        if (deps.stopReason) await nextTurn()
      }
      record.decision = report.dryRun ? 'planned' : 'pruned'
      record.reason = 'idle'
    } catch (error) {
      if (result.status !== 'pruned') return
      if (record.reason === 'boundary-changed') { retain(record.reason); continue }
      const reason = error.reason || 'inspection-failed'
      retain(reason)
      if (entry.group.members.length > 1 || !['external-link', 'cross-device', 'special-file', 'invalid-activity'].includes(reason)) markIncomplete('target-walk')
    }
  }
}

function cacheMinimum(entry) {
  if (entry.excluded || entry.incompleteHistory || entry.meta?.kind !== 'linked' || entry.aliases.size !== 1 ||
      entry.registrations.size !== 1 || entry.group.incompleteRegistration || entry.group.discoveryRelated ||
      entry.group.unsafe || entry.owners.some(owner => !['finished', 'active'].includes(owner.state) || owner.path !== entry.path)) return null
  // An open task keeps its checkout. After a day without file activity its
  // ignored dependency and bytecode caches can be rebuilt on demand.
  if (entry.owners.some(owner => owner.state === 'active'))
    return entry.group.members.length === 1 ? WORKTREE_CACHES.dormantIdleMs : null
  if (!entry.owners.length && !entry.confirmedUnowned) return null
  return entry.owners.length && entry.owners.every(owner => owner.source !== 'run-window')
    ? WORKTREE_CACHES.pressureIdleMs : ownerIdleMs(entry.owners)
}

function cacheIdle(entry, walk, now) {
  return classifyWorktree({ owners: entry.owners, activityAt: walk.activityAt, now, dormant: true }).idleMs
}

function independentCache(entry, path) {
  return basename(path) === '__pycache__' ||
    dirname(path) === entry.path && ['node_modules', '.venv'].includes(basename(path))
}

// A pressure candidate never grants a checkout exemption. Recompute this
// predicate against the refreshed ownership graph and the final source walk.
function idleTargets(entry, walk, now) {
  const minimum = cacheMinimum(entry)
  if (!minimum || walk.nested || cacheIdle(entry, walk, now) < minimum) return []
  return walk.targets.filter(path => independentCache(entry, path))
}

function collectPressure(entry, walked, record, queue, now, { checkout, targets, early = true }) {
  const idleMs = cacheIdle(entry, walked, now)
  if (idleMs < WORKTREE_CACHES.pressureIdleMs || walked.nested || entry.registrations.size !== 1) return
  const ignored = new Set(targets)
  const selected = new Set(idleTargets(entry, walked, now).filter(path => ignored.has(path)))
  if (early && idleMs < WORKTREE_CACHES.finishedIdleMs && record.owner === 'finished' &&
      entry.owners.every(owner => owner.source !== 'run-window')) {
    for (const path of pressureTargets(entry, walked)) if (!independentCache(entry, path)) selected.add(path)
  }
  if (!selected.size && checkout && idleMs >= WORKTREE_CACHES.finishedIdleMs &&
      idleMs < WORKTREE_CACHES.removeIdleMs && entry.group.members.length === 1 &&
      directLink(entry, true) && idleMs >= checkoutIdleMs(entry)) selected.add(entry.path)
  if (!selected.size) return
  const admin = adminState(entry, true)
  if (!admin) return
  const project = projectEvidence(entry.path)
  for (const path of selected) {
    const whole = path === entry.path, idleCache = !whole && independentCache(entry, path)
    const kind = whole ? 'checkout' : idleCache || dirname(path) === entry.path ? 'cache' : 'webpack'
    const last = whole ? now - idleMs : Math.max(now - idleMs, lstatSync(path).mtimeMs)
    queue.push({ kind, entry, path, record, last, key: targetIdentity(path), admin, project,
      idleCache, minIdleMs: idleCache ? cacheMinimum(entry) : undefined,
      source: basename(path) === '__pycache__' ? projectEvidence(entry.path, path) : undefined })
  }
}

// Only negative decisions survive a restart. These stamps are hints for
// scheduling, never proof of unchanged descendants or permission to delete.
// Retry within two hours even if only a nested file changed.
function previousKeeps(data, started) {
  const keeps = new Map()
  try {
    const path = join(data, 'artifact-retention/worktree-caches-latest.json')
    if (!safeTarget(path, data, true)) return keeps
    const report = JSON.parse(toolText(path, lstatSync(data).dev, 16 * 1024 ** 2))
    for (const keep of report.domains['worktree-caches'].pressureKeeps ?? []) {
      if (['protected-content', 'proof-rejected', 'not-merged', 'ignored-content'].includes(keep.reason) &&
          Number.isSafeInteger(keep.at) && keep.at <= started && started - keep.at < 2 * 3600_000)
        keeps.set(keep.stamp, keep)
    }
  } catch { /* Legacy or interrupted report. Inspect as usual. */ }
  return keeps
}

// Latest content or metadata change in a guarded walk. Extraction can restore
// old modification times, so an idle cache also needs old change times.
function changedAt(proof) {
  let at = proof.activityAt
  for (const entry of proof.entries.values()) at = Math.max(at, Number(entry.ctimeNs / 1000000n))
  return at
}

// Single checkouts can have hundreds of bytecode directories. Split those
// slots, but preserve peer groups and recheck their full source evidence.
const slotGroup = item => item.idleCache && item.entry.group.members.length === 1 ? item.path : item.entry.group
function slotTargets(peer, walk, state, now) {
  if (state.whole) return [peer.path]
  const permitted = new Set(idleTargets(peer, walk, now))
  if (!peer.owners.some(owner => owner.state === 'active'))
    for (const path of pressureTargets(peer, walk)) if (!independentCache(peer, path)) permitted.add(path)
  if (state.group.members.length > 1 && [...permitted].some(path => !state.items.some(item => item.path === path)))
    return [...permitted]
  return state.items.filter(item => item.entry.key === peer.key && permitted.has(item.path) &&
    (!item.idleCache || item.minIdleMs === cacheMinimum(peer)) &&
    (!item.source || projectEvidence(peer.path, item.path) === item.source)).map(item => item.path)
}

function selectPressure(queue, started, previous, sizes) {
  const groups = new Map(), cap = WORKTREE_CACHES.maxPressureTargets
  for (const item of queue) {
    const group = item.entry.group
    // A disappeared cache has no scheduling hint. Its group must still
    // pass the normal identity and membership checks in prepareGroups.
    const stat = lstatSync(item.path, { bigint: true, throwIfNoEntry: false })
    if (stat) item.stamp = proofHash('sha256').update(JSON.stringify([item.path, item.kind, item.key, metadataVersion(stat),
      item.admin, item.project, item.record.activityAt, group.fingerprint, item.minIdleMs, item.source])).digest('hex')
    item.keep = previous.get(item.stamp)
    item.bytes = sizes.get(item.path) ?? 0
    const unit = slotGroup(item)
    if (!groups.has(unit)) groups.set(unit, [])
    groups.get(unit).push(item)
  }
  // Never split peers. Try uninspected groups before repeating a rejection.
  // A spare slot may retry an earlier rejection with the entire proof.
  // Rotate remote proofs, which are eligible only in the first batch.
  // Rank local caches by allocated size within each priority class.
  const ranked = [...groups.values()].map((items, index, all) => {
    const local = items.every(item => item.kind === 'cache')
    const order = local ? index : (index + all.length - Math.floor(started / 1800000) % all.length) % all.length
    const rank = items.some(item => ['node_modules', '.venv'].includes(basename(item.path))) ? 0 :
      items.every(item => basename(item.path) === '__pycache__') ? 2 : 1
    return { items, rank, order, retry: items.every(item => item.keep),
      bytes: local ? items.reduce((sum, item) => sum + item.bytes, 0) : 0 }
  }).sort((a, b) => a.rank - b.rank || a.retry - b.retry || b.bytes - a.bytes || a.order - b.order)
  // A checkout proof often ends on ignored or unmerged content. Checkout
  // groups first share half the slots, so they cannot take every slot from
  // caches; they get any slots the caches leave afterwards.
  const selected = [], waiting = [], continuation = []
  let left = cap, checkoutLeft = Math.ceil(cap / 2)
  const take = (items, cost, checkout) => {
    if (cost > left) {
      // Continue only local cache proofs. Never expand remote fetches,
      // compiler proofs or permissions for whole checkout removal.
      if (cost <= cap && items.every(item => item.kind === 'cache')) {
        continuation.push([items, cost])
        return
      }
      for (const item of items) item.defer = cost > cap || items.length > 1 ? 'peer-deferred' : 'target-cap'
      return
    }
    left -= cost
    if (checkout) checkoutLeft -= cost
    selected.push(...items)
  }
  for (const { items } of ranked) {
    const group = items[0].entry.group
    const cost = items.length + group.members.filter(peer => !items.some(item => item.entry === peer)).length
    const checkout = items.some(item => item.kind === 'checkout')
    if (checkout && cost <= left && cost > checkoutLeft) waiting.push([items, cost])
    else take(items, cost, checkout)
  }
  for (const [items, cost] of waiting) take(items, cost, false)
  const batches = [selected]
  let remaining = 0
  for (const [items, cost] of continuation) {
    if (cost > remaining) { batches.push([]); remaining = cap }
    batches.at(-1).push(...items)
    remaining -= cost
  }
  return batches
}

// Allocated bytes of each queued path, for ranking only. A missing reading
// ranks the path last; it never authorizes anything.
async function queueSizes(queue, deps) {
  const sizes = new Map(), paths = [...new Set(queue.map(item => item.path))]
  for (let i = 0; i < paths.length; i += 200) {
    const batch = paths.slice(i, i + 200)
    if (!deps.du) {
      for (const path of batch) try { sizes.set(path, measureTree(path)) } catch { /* Ranked last. */ }
      continue
    }
    let out = ''
    try { out = await deps.du(batch) } catch (error) { out = typeof error?.stdout === 'string' ? error.stdout : '' }
    for (const line of String(out).split('\n')) {
      const match = /^(\d+)\t(.+)$/.exec(line)
      if (match && batch.includes(match[2])) sizes.set(match[2], Number(match[1]) * 1024)
    }
  }
  return sizes
}

const HUSKY_HOOKS = new Set(['applypatch-msg', 'commit-msg', 'post-applypatch', 'post-checkout', 'post-commit', 'post-merge',
  'post-rewrite', 'pre-applypatch', 'pre-auto-gc', 'pre-commit', 'pre-merge-commit', 'pre-push', 'pre-rebase', 'prepare-commit-msg'])
const HUSKY_STUB = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"'
// Known generated helpers. A size ceiling alone would admit hand-written scripts.
const HUSKY_HELPERS = new Map([
  ['h', '70200b200ca709b0622784f93839a5b2872333a917a09afddefd7dc2d8cdc680'],
  ['husky.sh', '21122903fca7209a13c991e5be68780636e28f1b8f0ae7ea07ed0065dfe37268']
])
const TERRAFORM_LOCK_HEADER = '# This file is maintained automatically by "terraform init".'

function toolText(path, device, limit = 1024 * 1024) {
  const stat = lstatSync(path)
  if (!regularFile(stat) || stat.nlink !== 1 || stat.dev !== device || stat.size > limit) throw new Error('Invalid tool file')
  const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
  try {
    const file = proofStat(fd)
    if (file.dev !== device || file.ino !== stat.ino || file.size !== stat.size) throw new Error('Changed tool file')
    return readFileSync(fd, 'utf8')
  } finally { closeProof(fd) }
}

function generatedHusky(dir, device) {
  const pkg = JSON.parse(toolText(join(dir, 'package.json'), device))
  if (!pkg.dependencies?.husky && !pkg.devDependencies?.husky &&
      !(typeof pkg.scripts?.prepare === 'string' && /\bhusky\b/.test(pkg.scripts.prepare))) return false
  const hooks = join(dir, '.husky/_')
  return readdirSync(hooks).every(name => {
    const text = toolText(join(hooks, name), device, 4096)
    if (name === '.gitignore') return text.trim() === '*'
    if (HUSKY_HOOKS.has(name)) return text === HUSKY_STUB || text === HUSKY_STUB + '\n'
    return HUSKY_HELPERS.get(name) === proofHash('sha256').update(text).digest('hex')
  })
}

// Bind the checksum sources to committed blobs. An ignored manifest written
// after a local edit cannot supply its own proof of what was downloaded.
async function toolEvidence(status, entry, deps) {
  const paths = new Set()
  for (const { code, name } of status) {
    if (code !== '!!') continue
    if (name === 'next-env.d.ts' || name === 'public/vendor/pdfjs/') {
      paths.add('package.json')
      paths.add('package-lock.json')
      paths.add(name === 'next-env.d.ts' ? 'tsconfig.json' : 'scripts/copy-pdf-preview-assets.cjs')
    }
    const parts = name.split('/')
    const pos = parts.indexOf('.terraform')
    if (pos < 0) continue
    for (const file of ['.terraform.lock.hcl', 'SHA256SUMS']) paths.add(join(...parts.slice(0, pos), file))
  }
  const evidence = Object.create(null)
  if (!paths.size) return evidence
  const tree = await deps.git(['ls-tree', '-z', 'HEAD', '--', ...Array.from(paths, name => ':(literal)' + name)], entry.path)
  for (const line of nulFields(tree)) {
    const match = /^100644 blob ([a-f0-9]{40}|[a-f0-9]{64})\t(.+)$/s.exec(line)
    if (match && paths.has(match[2])) evidence[match[2]] = match[1]
  }
  return evidence
}

function terraformLock(text) {
  const [header, ...lines] = text.split('\n')
  if (header !== TERRAFORM_LOCK_HEADER) return null
  if (lines[0] === '# Manual edits may be lost in future updates.') lines.shift()
  const packages = new Map()
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]
    if (!line) continue
    const provider = /^provider "([\w.-]+\/[\w-]+\/[\w-]+)" \{$/.exec(line)?.[1]
    const version = /^  version += "(\d+\.\d+\.\d+)"$/.exec(lines[i++])?.[1]
    if (!provider || !version || packages.has(provider)) return null
    if (/^  constraints += "[\d., <>=~!-]+"$/.test(lines[i])) i++
    if (lines[i++] !== '  hashes = [') return null
    const hashes = new Set()
    while (i < lines.length && lines[i] !== '  ]') {
      const hash = /^    "(zh:[a-f0-9]{64}|h1:[a-zA-Z0-9+/]{43}=)",$/.exec(lines[i++])?.[1]
      if (!hash) return null
      hashes.add(hash)
    }
    if (!hashes.size || lines[i++] !== '  ]' || lines[i++] !== '}') return null
    packages.set(provider, { version, hashes })
  }
  return packages
}

function downloadChecksum(device, remaining) {
  const buffer = Buffer.allocUnsafe(256 * 1024)
  return function checksum(path) {
    const stat = lstatSync(path, { bigint: true })
    if (!regularFile(stat) || stat.dev !== BigInt(device) || stat.nlink !== 1n ||
        (remaining -= Number(stat.size)) < 0) throw new Error('Invalid download')
    const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
    try {
      const hash = proofHash('sha256'), token = metadataVersion(stat)
      if (metadataVersion(proofStat(fd, { bigint: true })) !== token) throw new Error('Replaced download')
      for (let left = Number(stat.size); left > 0;) {
        const size = readProof(fd, buffer, 0, Math.min(left, buffer.length), null)
        if (!size) throw new Error('Incomplete download')
        hash.update(buffer.subarray(0, size))
        left -= size
      }
      if (metadataVersion(proofStat(fd, { bigint: true })) !== token ||
          metadataVersion(lstatSync(path, { bigint: true })) !== token) throw new Error('Changed download')
      return hash.digest('hex')
    } finally { closeProof(fd) }
  }
}

// Match the exact generator output. An ignore rule alone says nothing about
// local edits to a declaration, a bundled worker or its auxiliary assets.
function generatedFrontend(root, rel, evidence) {
  const device = lstatSync(root).dev
  const project = name => {
    const path = join(root, name), oid = evidence[name]
    if (!oid || !safeTarget(path, root, true)) throw new Error('Missing build input')
    const text = toolText(path, device)
    if (gitBlobId(Buffer.from(text), oid.length) !== oid) throw new Error('Changed build input')
    return text
  }
  const manifest = JSON.parse(project('package.json'))
  const lock = JSON.parse(project('package-lock.json'))
  const pinned = (name, version, integrity) => {
    const pkg = lock.packages?.['node_modules/' + name]
    return [2, 3].includes(lock.lockfileVersion) && manifest.dependencies?.[name] === version &&
      lock.packages?.['']?.dependencies?.[name] === version && pkg?.version === version && !pkg.link &&
      pkg.integrity === integrity && pkg.resolved === 'https://registry.npmjs.org/' + name + '/-/' + name + '-' + version + '.tgz'
  }
  const target = join(root, rel)
  if (rel === 'next-env.d.ts') {
    // Next writeAppTypeDeclarations, app router with image imports and routes.
    return safeTarget(target, root, true) && pinned('next', '15.5.28',
      'sha512-JjhLBBY1PNnuwPtcZ7t8yxVeJVYvD2Jyp633J+gRCNbzSt7N0E+xqCf6uQiff3+3qmUkwcF/ksfSsK1xsZ76Tw==') &&
      JSON.parse(project('tsconfig.json')).include?.includes(rel) && (nextProject(project) || nextProject(project, true)) &&
      downloadChecksum(device, 4096)(target) === '85ae5aee75f011967cf2d25cbc342f62d69314e9d925f7f4aa3456fc2cffcca6'
  }
  if (!pinned('pdfjs-dist', '5.5.207', 'sha512-WMqqw06w1vUt9ZfT0gOFhMf3wHsWhaCrxGrckGs5Cci6ybDW87IvPaOd2pnBwT6BJuP/CzXDZxjFgmSULLdsdw==') ||
      manifest.scripts?.predev !== 'node scripts/copy-pdf-preview-assets.cjs' ||
      proofHash('sha256').update(project('scripts/copy-pdf-preview-assets.cjs')).digest('hex') !==
        'd9f02a25b80385bf41f355073d2045b466b68a282c5a105c644b0dcde0a4392f') return false

  // Reference digest from the integrity-verified archive. The copy script
  // flattens two legacy/build files and preserves three directory trees.
  const dir = join(target, '5.5.207')
  if (!safeTarget(dir, root) || readdirSync(target).length !== 1 || readdirSync(dir).length !== 5) return false
  const names = ['pdf.min.mjs', 'pdf.worker.min.mjs']
  for (const area of ['cmaps', 'standard_fonts', 'wasm']) {
    const path = join(dir, area), stat = lstatSync(path)
    if (!realDir(stat) || stat.dev !== device) return false
    for (const file of readdirSync(path)) {
      if (names.length >= 197 || protectedPayloadPath(file) || !/^[a-zA-Z0-9_.-]+$/.test(file)) return false
      names.push(join(area, file))
    }
  }
  if (names.length !== 197) return false
  const checksum = downloadChecksum(device, 4647797), digest = proofHash('sha256')
  for (const name of names.sort()) digest.update(name + '\0').update(Buffer.from(checksum(join(dir, name)), 'hex'))
  return digest.digest('hex') === '8cc464ee6711619db662b3f01a5e3c89450a74c4e0409535107b2ec227990eb8'
}

function terraformDownloads(root, cache, device, evidence) {
  const committed = name => {
    const path = join(dirname(cache), name), oid = evidence[relative(root, path)]
    if (!oid) throw new Error('Missing committed checksum')
    const text = toolText(path, device)
    if (gitBlobId(Buffer.from(text), oid.length) !== oid) throw new Error('Changed checksum')
    return text
  }
  const checksum = downloadChecksum(device, 1024 ** 3)
  let count = 0

  // Terraform h1 covers every relative filename and its SHA-256 (Go dirhash.Hash1).
  let providers
  const modules = new Set(), sums = new Map()
  function visit(rel, depth) {
    if (++count > WORKTREE_CACHES.maxWalkEntries || depth > WORKTREE_CACHES.maxWalkDepth ||
        protectedPayloadPath(rel) || /(?:\.tfstate(?:\.|$)|\.tfvars(?:\.|$)|^environment$)/i.test(basename(rel))) return false
    const path = join(cache, rel), stat = lstatSync(path)
    if (stat.dev !== device || stat.isSymbolicLink()) return false
    const parts = rel.split('/'), [area, name] = parts
    if (area !== 'providers' && area !== 'modules') return false
    if (rel === area && !realDir(stat)) return false
    if (area === 'providers') {
      if (!realDir(stat) || !/^[\w.-]+$/.test(basename(rel))) return false
      providers ??= terraformLock(committed('.terraform.lock.hcl'))
      if (!providers) return false
      if (depth === 6) {
        const [, host, namespace, type, version, platform] = parts
        const pkg = providers.get([host, namespace, type].join('/'))
        if (pkg?.version !== version || !/^[a-z0-9]+_[a-z0-9]+$/.test(platform)) return false
        const files = readdirSync(path).sort()
        const binaries = files.filter(file => file !== 'LICENSE.txt')
        const binary = binaries[0]?.replace(/_x\d+$/, '')
        if (binaries.length !== 1 || binary !== 'terraform-provider-' + type + '_v' + version) return false
        const digest = proofHash('sha256')
        for (const file of files) digest.update(checksum(join(path, file)) + '  ' + file + '\n')
        return pkg.hashes.has('h1:' + digest.digest('base64'))
      }
    } else if (rel === 'modules') {
      const manifest = JSON.parse(toolText(join(path, 'modules.json'), device))
      if (!Array.isArray(manifest.Modules) || Object.keys(manifest).length !== 1) return false
      for (const item of manifest.Modules) {
        if (Object.keys(item).some(key => !['Key', 'Source', 'Version', 'Dir'].includes(key))) return false
        if (item.Key === '' && item.Source === '' && item.Dir === '.') continue
        if (!/^[\w-]+$/.test(item.Key) || item.Dir !== '.terraform/modules/' + item.Key ||
            !/^\d+\.\d+\.\d+$/.test(item.Version) || !/^[\w.-]+\/[\w-]+\/[\w-]+\/[\w-]+$/.test(item.Source)) return false
        modules.add(item.Key)
      }
    } else {
      if (name !== 'modules.json' && !modules.has(name)) return false
      if (!realDir(stat)) {
        if (rel !== 'modules/modules.json' && (depth < 3 || !/^(?:[\w-]+\.tf(?:\.json)?|README\.md|LICENSE(?:\.txt)?)$/i.test(basename(rel)))) return false
        sums.set('.terraform/' + rel, checksum(path))
        return true
      }
      if (!/^[\w-]+$/.test(basename(rel))) return false
    }
    const children = readdirSync(path)
    return children.length > 0 && children.every(child => visit(join(rel, child), depth + 1))
  }
  if (!readdirSync(cache).every(child => visit(child, 1))) return false
  // modules.json describes sources, but contains no hashes of installed files.
  if (!sums.size) return true
  const expected = committed('SHA256SUMS').trimEnd().split('\n')
  return expected.every(line => {
    const match = /^([a-f0-9]{64})  (\.terraform\/modules\/.+)$/.exec(line)
    return match && sums.get(match[2]) === match[1] && sums.delete(match[2])
  }) && sums.size === 0
}

// A local .env that is a link, or a byte-for-byte copy of the file named in
// the checkout's atelier-env-source or of the main checkout's same file, is
// configuration the next bootstrap writes again, not work in progress.
export function envCopy(root, rel, { admin, main } = {}) {
  try {
    const parts = rel.split('/')
    if (!protectionKey(parts.at(-1)).startsWith('.env') || parts.some(part => !part || part === '.' || part === '..')) return false
    const path = join(root, rel)
    if (!safeTarget(dirname(path), dirname(root)) || (dirname(path) !== root && !inside(dirname(path), root))) return false
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return true
    if (!regularFile(stat) || stat.size > READ_LIMIT) return false
    const bytes = readFileSync(path)
    const sources = []
    if (admin) {
      try {
        const named = metadataLine(join(admin, 'atelier-env-source')).value
        sources.push(isAbsolute(named) ? named : resolve(root, named))
      } catch { /* No recorded source. */ }
    }
    if (main) sources.push(join(main, rel))
    // A source inside the checkout would compare the file with itself.
    return sources.some(source => {
      if (source === root || inside(source, root)) return false
      try {
        const original = readFileSync(source)
        return original.length === bytes.length && original.equals(bytes)
      } catch { return false }
    })
  } catch { return false }
}

// Git can emit an ignored directory or the individual paths inside it.
// Verify the entire tool output even when only one child was reported.
export function regenerableIgnored(root, path, evidence = {}) {
  try {
    const rel = relative(root, path)
    if (!inside(path, root) || rel.split('/').some(part => protectedPayloadPath(part) || protectedName(part))) return false
    if (rel === 'next-env.d.ts' || rel === 'public/vendor/pdfjs') return generatedFrontend(root, rel, evidence)
    const match = /^(?:(.+)\/)?(\.husky\/_|\.terraform(?:\.lock\.hcl)?)(?:\/(.*))?$/.exec(rel)
    if (!match) return false
    const [, parent = '', name, child] = match
    const dir = join(root, parent), tool = join(dir, name), device = lstatSync(root).dev
    const lock = name === '.terraform.lock.hcl'
    if (!safeTarget(tool, root, lock) || lstatSync(tool).dev !== device) return false
    if (name === '.husky/_') return !child?.includes('/') && generatedHusky(dir, device)
    if (!readdirSync(dir).some(file => file.endsWith('.tf') && regularFile(lstatSync(join(dir, file))))) return false
    if (!lock) return terraformDownloads(root, tool, device, evidence)
    return !child && terraformLock(toolText(tool, device)) !== null
  } catch { return false }
}

function protectedPayloadPath(path) {
  const name = protectionKey(basename(path))
  if (name === '.git' || name.startsWith('.env') || /^(?:\.aws|\.ssh|\.gnupg|\.docker|\.kube|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|secrets?|backups?|evidence|coresimulator|simulator)$/.test(name) ||
      /\.(?:key|pem|p12|pfx|kdbx|bak|backup|zip|7z|rar|tar|tgz|tar\.(?:gz|xz|bz2))$/.test(name)) return true
  if (name === 'outputs' && !/(?:^|\/)(?:site-packages|node_modules)\/outputs$/i.test(path) && path !== 'outputs') return true
  return false
}

// A guard key is relative to the cache. Even a package named outputs cannot
// override root protection. Deeper package names require a complete proof.
function hardProtectedPath(path) {
  const name = protectionKey(basename(path))
  return !path.includes('/') || name.startsWith('.') || name.startsWith('id_')
}

function payloadHits(entries) {
  const hard = [], deep = []
  for (const path of entries.keys()) {
    if (!protectedPayloadPath(path) && path !== 'outputs') continue
    if (hardProtectedPath(path)) hard.push(path)
    else deep.push(path)
  }
  return { hard, deep }
}

function protectedPayload(entries) {
  for (const path of entries.keys()) if (protectedPayloadPath(path)) return true
  return false
}

function increment(counts, code) {
  counts[code] = (counts[code] || 0) + 1
}

// Groups whose structure is uncertain always stay. A same-name peer's open
// task does not protect a checkout whose own exact owner has finished.
const RETIRE_VETOES = new Set(['conflicting-registration', 'unresolved-registration', 'unresolved-owner', 'discovery-failed', 'protected', 'boundary-changed'])
const GIT_IN_PROGRESS = ['index.lock', 'MERGE_HEAD', 'REBASE_HEAD', 'rebase-apply', 'rebase-merge', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'sequencer']
const RETIRE_STATUS = ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none']
const ARCHIVE_IDENTITY = { GIT_AUTHOR_NAME: 'Atelier', GIT_AUTHOR_EMAIL: 'atelier@localhost', GIT_COMMITTER_NAME: 'Atelier', GIT_COMMITTER_EMAIL: 'atelier@localhost' }
const BUDGET_MIN_IDLE_MS = 3600_000

function retireCandidate(entry) {
  return !entry.running && entry.meta?.kind === 'linked' && !entry.excluded && !entry.failed && !entry.locked && !entry.incompleteHistory &&
    entry.registrations.size === 1 && entry.registration?.length === 1 && entry.registration[0][2].length === 1
}

// The exact owner tasks of a checkout, once every one of them has ended.
export function endedTasks(entry, now) {
  const exact = entry.owners.filter(owner => owner.source !== 'run-window')
  if (!exact.length || entry.owners.some(owner => owner.state !== 'finished')) return null
  const finishedAt = Math.max(...entry.owners.map(owner => owner.finishedAt ?? Infinity))
  if (!(now - finishedAt >= WORKTREE_CACHES.retireGraceMs)) return null
  return [...new Set(exact.flatMap(owner => owner.taskIds))].sort()
}

// What removing the whole checkout would lose. Tracked changes and
// untracked, non-ignored files go into an archive commit; ignored content
// goes unless it is evidence, a secret or an unexplained .env.
async function retirementPlan(entry, deps, vetoes) {
  if (vetoes(entry.group.unsafe)) return { reason: 'sibling-veto', veto: entry.group.unsafe }
  const admin = unlockedAdmin(entry)
  if (GIT_IN_PROGRESS.some(name => lexicalExists(join(admin, name)))) return { reason: 'git-in-progress' }
  const walk = walkWorktree({ ...entry, owners: [] }, deps)
  if (walk.nested) return { reason: 'nested-repository' }
  if (await hasWorktreeRefs(entry.path, deps)) return { reason: 'worktree-refs' }
  const [repo] = entry.registrations.keys()
  const sources = { admin, main: repo }
  const status = await deps.git(RETIRE_STATUS, entry.path)
  const discarded = [], blocking = [], envUntracked = []
  let dirty = false
  for (const { code, name } of statusEntries(nulText(status))) {
    const rel = name.replace(/\/$/, ''), parts = rel.split('/')
    if (code !== '!!') dirty = true
    if (code !== '!!' && code !== '??') continue
    if (parts.some(part => protectionKey(part) === 'outputs')) return { reason: 'outputs-evidence', blocking: [name] }
    if (protectionKey(parts.at(-1)).startsWith('.env') && envCopy(entry.path, rel, sources)) {
      if (code === '??') envUntracked.push(rel)
      continue
    }
    if (parts.some(part => protectedPayloadPath(part) || protectedName(part))) { blocking.push(name); continue }
    if (code !== '!!') continue
    const path = join(entry.path, rel)
    // Known caches and links named like caches go without another walk.
    // Any other ignored tree must hold no secret, key, archive or evidence.
    if (!walk.targets.includes(path) && !walk.links.includes(path) && realDir(lstatSync(path)) && inspectTarget(path, true)) {
      blocking.push(name)
      continue
    }
    discarded.push(rel)
  }
  if (blocking.length) return { reason: 'protected-content', blocking }
  const head = (await deps.git(['rev-parse', '--verify', 'HEAD'], entry.path)).trim()
  let branch = null
  try { branch = (await deps.git(['symbolic-ref', '-q', 'HEAD'], entry.path)).trim() || null }
  catch (error) { if (error.code !== 1 && error.status !== 1) throw error }
  return { admin, common: entry.meta.common, path: entry.registration[0][2][0], head, branch, dirty, status,
    discarded: discarded.sort(), envUntracked, token: entry.meta.token, activityAt: walk.activityAt }
}

function nulText(out) {
  if (typeof out !== 'string' || out.includes('\ufffd') || (out && !out.endsWith('\0'))) throw new Error('Invalid Git output')
  return out
}

// Allocated bytes without following links. du counts a hard-linked file
// once; the JavaScript walk is the fallback.
async function diskUsage(path, deps) {
  if (deps.du) {
    try {
      const out = await deps.du([path])
      const match = /^(\d+)\t(.*)\n?$/.exec(out)
      if (match && match[2] === path) return Number(match[1]) * 1024
    } catch { /* Fall back to the walk. */ }
  }
  return measureTree(path)
}

// Save what removal would lose on refs/atelier/archive/<task>/<name> with a
// private index. The user's index, stash and branches stay untouched. The
// archive commit holds the whole checkout (tracked and untracked, not
// ignored); its message names the HEAD it was based on. A detached HEAD also
// keeps <ref>-head so that commit stays reachable.
async function archiveCheckout(entry, plan, owner, deps) {
  if (!plan.dirty && plan.branch) return null
  const name = basename(entry.path).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '').replace(/\.lock$/, '-lock') || 'worktree'
  let ref = `refs/atelier/archive/${owner.replace(/[^A-Za-z0-9._+-]/g, '-')}/${name}`
  const exists = async candidate => {
    try { await deps.git(['rev-parse', '--verify', '--quiet', candidate], entry.path); return true }
    catch (error) { if (error.code === 1 || error.status === 1) return false; throw error }
  }
  if (await exists(ref) || await exists(ref + '-head')) ref += '-' + deps.now()
  await deps.git(['check-ref-format', ref], entry.path)
  let commit = plan.head
  if (plan.dirty) {
    const index = join(plan.admin, `atelier-archive-index-${process.pid}-${deps.now()}`)
    const env = { ...ARCHIVE_IDENTITY, GIT_INDEX_FILE: index }
    try {
      await deps.git(['read-tree', plan.head], entry.path, { env })
      await deps.git(['add', '-A', '--', '.'], entry.path, { env, timeout: 600_000 })
      // Copies of a known .env stay out of Git objects.
      for (const rel of plan.envUntracked) await deps.git(['update-index', '--force-remove', '--', rel], entry.path, { env })
      const tree = (await deps.git(['write-tree'], entry.path, { env })).trim()
      commit = (await deps.git(['commit-tree', tree, '-m',
        `Atelier archive of ${basename(entry.path)} (task ${owner})\n\nbase ${plan.head}${plan.branch ? '\nbranch ' + plan.branch : ''}\n`], entry.path, { env })).trim()
    } finally { try { unlinkSync(index) } catch { /* Never created. */ } }
  }
  const refs = [[ref, commit], ...(!plan.branch && commit !== plan.head ? [[ref + '-head', plan.head]] : [])]
  for (const [name, value] of refs) {
    await deps.git(['update-ref', '-m', 'atelier archive', name, value, ''], entry.path)
    if ((await deps.git(['rev-parse', '--verify', name], entry.path)).trim() !== value) throw new Error('Archive ref mismatch')
  }
  return { ref, commit }
}

// Task end and the per-repository budget remove whole linked checkouts.
async function retirePass(ctx) {
  const { inventory, deps, dryRun, result, removal, markIncomplete, admit, scanState, refreshScan, prior, maxIdle, log } = ctx
  const summary = removal.retire = { considered: 0, planned: 0, removed: 0, plannedBytes: 0, kept: {}, budget: {} }
  const keep = (entry, record, reason, extra = {}) => {
    record.retire = reason
    Object.assign(record, extra)
    increment(summary.kept, reason)
    entry.retireKept = record
  }
  const retire = async (entry, why, tasks, vetoes) => {
    const [repo] = entry.registrations.keys()
    const record = { path: entry.path, owner: tasks ? 'finished' : 'unowned', taskIds: tasks ?? [], activityAt: 0, decision: 'kept', reason: '' }
    summary.considered++
    if (!await admit(entry, record)) return keep(entry, record, record.reason || 'interrupted')
    let plan
    try { plan = await retirementPlan(entry, deps, vetoes) }
    catch (error) { return keep(entry, record, error.reason || 'git-check-failed') }
    record.activityAt = plan.activityAt ?? 0
    if (plan.reason) return keep(entry, record, plan.reason, { ...(plan.blocking && { blocking: plan.blocking.slice(0, 20) }), ...(plan.veto && { veto: plan.veto }) })
    if (worktreeInUse(entry, scanState().scan)) return keep(entry, record, 'in-use')
    let bytes
    try { bytes = await diskUsage(entry.path, deps) } catch { return keep(entry, record, 'path-changed') }
    const owner = tasks?.length === 1 ? tasks[0] : tasks?.length ? tasks.join('+').slice(0, 120) : 'unowned'
    record.discarded = plan.discarded.slice(0, 20)
    if (dryRun) {
      removal.planned.push(entry.path)
      summary.planned++
      summary.plannedBytes += bytes
      record.decision = 'planned'
      record.reason = why
      record.removal = 'planned'
      record.bytes = bytes
      entry.retired = record
      result.worktrees.push(record)
      return
    }
    let archive
    try { archive = await archiveCheckout(entry, plan, owner, deps) }
    catch { markIncomplete('git-proof'); return keep(entry, record, 'archive-failed') }
    if (archive) record.archive = archive.ref
    // The archive took time. Check processes, HEAD, status and identity again.
    if (!await admit(entry, record, true)) return keep(entry, record, record.reason || 'interrupted')
    try {
      if (worktreeInUse(entry, scanState().scan)) return keep(entry, record, 'in-use')
      if (checkout(entry.path).token !== plan.token ||
          (await deps.git(['rev-parse', '--verify', 'HEAD'], entry.path)).trim() !== plan.head ||
          await deps.git(RETIRE_STATUS, entry.path) !== plan.status) return keep(entry, record, 'changed-during-check')
    } catch { return keep(entry, record, 'changed-during-check') }
    let failed = false
    try { await deps.git(['worktree', 'remove', '--force', plan.path], plan.common, { timeout: 600_000 }) }
    catch { failed = true }
    let registered = true
    try { registered = porcelain(await deps.git(['worktree', 'list', '--porcelain', '-z'], plan.common)).some(item => item.path === plan.path) }
    catch { failed = true }
    if (failed || registered || lexicalExists(entry.path)) {
      markIncomplete('deletion')
      removal.failed.push({ name: entry.path, error: 'Checkout removal failed', ...(archive && { archive: archive.ref }) })
      log(`failed to remove worktree ${entry.path}`)
      return keep(entry, record, 'remove-failed')
    }
    try { inventory.deregistered(entry) } catch { /* The registration check vetoes this leaf. */ }
    removal.deleted.push({ name: entry.path, bytes, proof: archive ? 'archived' : 'branch', reason: why,
      head: plan.head, branch: plan.branch, ...(archive && { archive: archive.ref }), ...(tasks && { taskIds: tasks }) })
    ctx.report.freedBytes += bytes
    summary.removed++
    record.decision = 'removed'
    record.reason = why
    record.removal = 'removed'
    record.bytes = bytes
    entry.retired = record
    result.worktrees.push(record)
    log(`removed worktree ${entry.path} (${why}) ${(bytes / 1024 ** 3).toFixed(2)} GB${archive ? ' archive ' + archive.ref : ''}`)
  }
  const now = deps.now()
  for (const entry of inventory.candidates) {
    if (ctx.halted()) return
    if (!retireCandidate(entry)) continue
    const tasks = endedTasks(entry, now)
    if (!tasks) continue
    // Completion compares two snapshots: both must agree on this group.
    if (prior && prior.byIdentity.get(entry.key)?.group.fingerprint !== entry.group.fingerprint) continue
    await retire(entry, 'task-ended', tasks, unsafe => RETIRE_VETOES.has(unsafe))
  }
  // Keep the most recently used idle checkouts of each repository.
  const pools = new Map()
  for (const entry of inventory.candidates) {
    if (entry.retired || !retireCandidate(entry) || entry.owners.some(owner => owner.state === 'active')) continue
    const [repo] = entry.registrations.keys()
    if (!pools.has(repo)) pools.set(repo, [])
    pools.get(repo).push(entry)
  }
  for (const [repo, pool] of [...pools].sort(([a], [b]) => a.localeCompare(b))) {
    summary.budget[repo] = { idle: pool.length, limit: maxIdle, evicted: 0 }
    if (pool.length <= maxIdle) continue
    const aged = []
    for (const entry of pool) {
      try { aged.push([entry, walkWorktree({ ...entry, owners: [] }, deps).activityAt]) }
      catch { aged.push([entry, Infinity]) }
    }
    aged.sort((a, b) => b[1] - a[1] || a[0].path.localeCompare(b[0].path))
    for (const [entry, activityAt] of aged.slice(maxIdle).reverse()) {
      if (ctx.halted()) return
      if (entry.retired || !(deps.now() - activityAt >= BUDGET_MIN_IDLE_MS)) continue
      const finished = entry.owners.length ? [...new Set(entry.owners.flatMap(owner => owner.taskIds))].sort() : null
      if (finished && entry.owners.some(owner => !(deps.now() - (owner.finishedAt ?? Infinity) >= WORKTREE_CACHES.retireGraceMs))) continue
      await retire(entry, 'budget', finished, unsafe => !!unsafe)
      if (entry.retired) summary.budget[repo].evicted++
    }
  }
}

// Once a day the history gets what the worktrees hold, so growth shows
// between deletions: caches and whole checkouts per repository, and the
// discovery roots in total.
const LEDGER_MARKER = 'worktree-ledger.json'
function ledgerDue(data, now) {
  try {
    const { at } = JSON.parse(readFileSync(join(data, 'artifact-retention', LEDGER_MARKER), 'utf8'))
    return !(Number.isFinite(at) && at <= now && now - at < 20 * 3600_000)
  } catch { return true }
}

async function buildLedger(manifest, inventory, deps) {
  const worktrees = {}, caches = {}, roots = {}
  const checkouts = [], targets = []
  for (const entry of inventory.candidates) {
    if (entry.meta?.kind !== 'linked' || entry.registrations.size !== 1 || entry.retired?.decision === 'removed' || !lexicalExists(entry.path)) continue
    const [repo] = entry.registrations.keys()
    worktrees[repo] ??= { count: 0, bytes: 0 }
    caches[repo] ??= 0
    worktrees[repo].count++
    checkouts.push([repo, entry.path])
    try { for (const target of walkWorktree({ ...entry, owners: [] }, deps).targets) targets.push([repo, target]) }
    catch { /* A checkout that cannot be walked counts only in total. */ }
  }
  // Separate du runs: one run counts a hard-linked file only once.
  const total = await queueSizes(checkouts.map(([, path]) => ({ path })), deps)
  for (const [repo, path] of checkouts) worktrees[repo].bytes += total.get(path) ?? 0
  const cached = await queueSizes(targets.map(([, path]) => ({ path })), deps)
  for (const [repo, path] of targets) caches[repo] += cached.get(path) ?? 0
  const fixed = ['atelier-work', 'worktrees', 'atelier-worktrees'].map(name => join(manifest.home, name)).filter(lexicalExists)
  for (const root of fixed) roots[root] = (await queueSizes([{ path: root }], deps)).get(root) ?? null
  return { domain: 'worktree-ledger', at: new Date(deps.now()).toISOString(), caches, worktrees, roots }
}

function appendLedger(data, row) {
  const root = join(data, 'artifact-retention'), history = join(root, 'history.jsonl')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (lexicalExists(history)) {
    const info = lstatSync(history)
    if (!info.isFile()) throw new Error('History is not a regular file')
    if (info.size > 2 * 1024 ** 2) renameSync(history, join(root, 'history.1.jsonl'))
  }
  appendFileSync(history, JSON.stringify(row) + '\n', { mode: 0o600 })
  writeFileSync(join(root, LEDGER_MARKER), JSON.stringify({ at: Date.parse(row.at) }), { mode: 0o600 })
}

const pressureBlocker = {
  'invalid-volume': 'volume', 'owners-stale': 'ownership', budget: 'budget', disabled: 'interrupted',
  'process-expired': 'process', 'process-scan-failed': 'process', 'refresh-error': 'refresh', 'partial-failure': 'deletion'
}

function pressureSummary(mode) {
  return { mode, reason: mode === 'off' ? 'caller-excluded' : 'no-candidates', considered: 0, planned: 0, deleted: 0,
    deferred: 0, failed: 0, allocatedBytes: 0, availableBefore: null, availableAfter: null, deltaBytes: null }
}

// Capture the entire selected group before waiting on any remote. Older
// ordinary fetches can supply evidence, but an early failure never retries.
async function prepareGroups(slots, deps, repositories, removal, current, markIncomplete, release) {
  const groups = new Map(), requested = new Set()
  for (const item of slots) {
    const unit = slotGroup(item)
    if (!groups.has(unit)) groups.set(unit, { group: item.entry.group, items: [], peers: new Map() })
    groups.get(unit).items.push(item)
  }
  const failed = state => {
    state.reason = 'inspection-failed'
    markIncomplete('pressure-inspection')
  }
  for (const state of groups.values()) {
    try {
      const { group, items, peers } = state
      state.strict = items.some(item => item.kind !== 'cache')
      state.whole = items[0].kind === 'checkout'
      state.release = release && state.whole
      for (const peer of group.members) {
        if (state.strict && !directLink(peer, state.release)) { state.reason = 'ownership-changed'; break }
        const walk = walkWorktree(peer, deps)
        const paths = slotTargets(peer, walk, state, deps.now())
        if (paths.some(path => !items.some(item => item.path === path))) { state.reason = 'peer-deferred'; break }
        const admin = adminState(peer, true), project = projectEvidence(peer.path)
        if (!admin || items.some(item => item.entry === peer && (admin !== item.admin || project !== item.project || item.record.activityAt !== walk.activityAt ||
            !paths.includes(item.path) || targetIdentity(item.path) !== item.key))) { state.reason = 'changed-during-check'; break }
        peers.set(peer.key, { admin, activityAt: walk.activityAt, project })
      }
    } catch { failed(state) }
  }
  for (const state of groups.values()) {
    if (state.reason || !state.strict) continue
    try {
      for (const peer of state.group.members) {
        if (!current()) return
        const { common } = await linkedRepository(peer, deps)
        if (!repositories.has(common)) {
          if (requested.size >= WORKTREE_CACHES.maxPressureTargets) { state.reason = 'peer-deferred'; break }
          requested.add(common)
        }
        const remote = await repositoryState(common, peer.path, deps, repositories, removal, true, current)
        if (remote.deferred) { state.reason = 'peer-deferred'; break }
        state.peers.get(peer.key).remote = remote
      }
    } catch { failed(state) }
  }
  for (const state of groups.values()) {
    if (state.reason) continue
    try {
      for (const peer of state.group.members) {
        const before = state.peers.get(peer.key)
        // An independent worktree add touches the common directory. Local
        // proofs pin its identity and every per-checkout stamp, while the
        // registration veto checks the actual change in both inventories.
        before.stamp = adminState(peer, !state.strict)
        if (!before.stamp || before.admin !== adminState(peer, true)) {
          state.reason = 'changed-during-check'
          break
        }
      }
    } catch { failed(state) }
  }
  return groups
}

function groupEvidenceIntact(group, state) {
  const members = group.members
  return membershipIntact(group) && members.length > 0 && members.every(peer => {
    const before = state.peers.get(peer.key)
    return before && before.stamp === adminState(peer, !state.strict) && before.project === projectEvidence(peer.path) &&
      (!state.strict || directLink(peer, state.release))
  })
}

function unchangedGroup(group, state, deps) {
  if (!groupEvidenceIntact(group, state)) return false
  for (const peer of group.members) {
    const before = state.peers.get(peer.key), walk = walkWorktree(peer, deps)
    if (walk.nested || before.activityAt !== walk.activityAt) return false
    const expected = state.items.filter(item => item.entry.key === peer.key && !item.removed)
    const paths = slotTargets(peer, walk, state, deps.now())
    if (paths.length !== expected.length ||
        expected.some(item => !paths.includes(item.path) || item.key !== targetIdentity(item.path))) return false
  }
  return true
}

async function proveGroup(group, state, deps, device, current) {
  const plans = []
  for (const peer of group.members) {
    const { remote } = state.peers.get(peer.key)
    if (!remote?.live) return { reason: 'remote-unverified' }
    const { common } = await linkedRepository(peer, deps)
    const walk = walkWorktree(peer, deps)
    const plan = await proveReconstructible(peer, walk, () => !state.whole, deps, common, remote, true)
    if (plan.reason) return plan
    if (state.whole) {
      const index = await deps.git(['ls-files', '--stage', '-z'], peer.path)
      const idle = checkoutIdleMs(peer, plan.branch === null)
      const tree = trackedTree(peer, index, device, current, [...plan.regenerable, ...plan.envCopies], deps.now() - idle)
      // A cache-shaped directory can consist entirely of tracked files.
      // trackedTree accounts for every entry including unexpected extras.
      if (!tree) return { reason: 'protected-content' }
      plan.snapshot = tree.digest
      plan.links = tree.links
    }
    plans.push(plan)
  }
  return { plans, token: JSON.stringify(plans) }
}

// A shared branch can move without touching the linked HEAD file. Creating a
// private ref under an existing directory can also leave the admin stamp intact.
async function refsUnchanged(plans, deps, current) {
  for (const { path, branch, head, tracking, tip } of plans) {
    if (!current() || await hasWorktreeRefs(path, deps)) return false
    if (branch === null) {
      const ids = await deps.git(['rev-parse', '--revs-only', '--end-of-options', 'HEAD', tracking], path)
      if (ids !== [head, tip, ''].join('\n') || !detached(checkout(path))) return false
      continue
    }
    const ref = 'refs/heads/' + branch
    if ((await deps.git(['symbolic-ref', '-q', 'HEAD'], path)).trim() !== ref) return false
    const ids = await deps.git(['rev-parse', '--revs-only', '--end-of-options', 'HEAD', ref, tracking], path)
    if (ids !== [head, head, tip, ''].join('\n')) return false
  }
  return true
}

async function removeCheckout(plan, deps) {
  let failed = false
  try { await deps.git(['worktree', 'remove', plan.path], plan.common) }
  catch { failed = true }
  const absent = !lexicalExists(plan.path)
  let registered = null
  try {
    const list = porcelain(await deps.git(['worktree', 'list', '--porcelain', '-z'], plan.common))
    registered = list.some(record => record.path === plan.path)
  } catch { failed = true }
  return { absent, registered, failed: failed || !absent || registered !== false }
}

const bytecodeName = name => /^([^/]+)\.(cpython-3\d+)(?:\.opt-([12]))?\.pyc$/.exec(name)

// A tag can rule out a proof, never establish one. Discard this inspection
// even on a match: only the normal proof may provide a guard for deletion.
function incompatibleBytecode(item, entry, tag, inspect, now) {
  const { path, minIdleMs } = item
  if (!entry || entry.group.members.length !== 1 || entry.group.fingerprint !== item.entry.group.fingerprint ||
      !minIdleMs || cacheMinimum(entry) !== minIdleMs || item.entry.group.unsafe) return false
  try {
    if (!safeTarget(path, entry.path) || targetIdentity(path) !== item.key ||
        projectEvidence(entry.path, path) !== item.source) return false
    const guard = inspect(path)
    if (now() - changedAt(guard) < minIdleMs) return false
    const hits = payloadHits(guard.entries)
    if (hits.hard.length || hits.deep.length) return false
    let mismatch = false
    for (const [name, stat] of guard.entries) {
      if (!name) continue
      const match = bytecodeName(name)
      if (!match || stat.type !== 'file' || stat.nlink !== 1n) return false
      if (match[2] !== tag) mismatch = true
    }
    return mismatch
  } catch { return false }
}

async function pressurePass({ data, deps, release, repositories, manifest, report, result, started, queue, refreshScan, scanState, initial, markIncomplete, hostIncomplete, policyIntact, hostRestricted, actions }) {
  const p = result.pressure, removal = report.domains['worktree-removal'], merged = removal.merged
  if (p.mode === 'off') return
  queue.sort((a, b) => a.last - b.last || a.path.localeCompare(b.path))
  merged.deferred = queue.filter(item => item.kind === 'checkout').length
  const cacheCount = queue.length - merged.deferred
  p.deferred = cacheCount
  const priorFetchErrors = removal.fetchErrors.length
  let halted = false, checkoutPressure = false
  const stop = (reason, failed = false) => {
    halted = true
    p.reason = reason
    if (failed) markIncomplete(pressureBlocker[reason] || 'pressure-inspection')
    return false
  }
  const sample = initial => {
    const value = sampleVolume(data, deps)
    if (initial) p.availableBefore = value?.available ?? null
    if (!value || value.totalBytes !== report.totalBytes) return stop('invalid-volume', true)
    checkoutPressure = value.checkout
    return value.high || stop(initial && report.availableBefore >= report.thresholdBytes ? 'below-threshold' : 'relief')
  }
  let refreshed, previous = started
  const current = () => {
    const now = deps.now()
    if (halted) return false
    if (deps.stopReason?.()) return stop('ordinary-incomplete')
    if (now < previous || now - manifest.generatedAt >= WORKTREE_CACHES.manifestMaxAgeMs ||
        (refreshed && (refreshed.generatedAt > now || now - refreshed.generatedAt >= WORKTREE_CACHES.manifestMaxAgeMs))) return stop('owners-stale', true)
    previous = now
    if (now - started >= WORKTREE_CACHES.runBudgetMs) return stop('budget', true)
    if (!policyIntact() || !enabled(data, true)) return stop('disabled', true)
    return true
  }
  const canMutate = () => current() && (deps.now() - scanState().at < WORKTREE_CACHES.scanMaxAgeMs || stop('process-expired', true))
  const decide = (item, reason) => {
    const { record, path, kind } = item
    const detail = item.detail || (reason === 'in-use' ? 'in-use' : ['peer-deferred', 'target-cap'].includes(reason) ? 'deferred' : null)
    const evidence = detail ? { detail } : {}
    item.decided = true
    if (item.stamp && ['protected-content', 'proof-rejected', 'not-merged', 'ignored-content'].includes(reason))
      item.keep = { stamp: item.stamp, at: started, reason }
    if (item.keep && (item.keep.reason === reason || reason === 'target-cap' || reason === 'peer-deferred'))
      (result.pressureKeeps ??= []).push(item.keep)
    increment(kind === 'checkout' ? merged.reasons : merged.cacheReasons, reason)
    ;(record.pressure ??= []).push({ name: path, kind, reason, ...evidence })
    if (kind === 'checkout') {
      if (reason === 'deleted' || reason === 'planned') {
        record.decision = record.removal = reason === 'deleted' ? 'removed' : 'planned'
        record.reason = 'pressure'
      }
    } else if (reason === 'planned' || reason === 'deleted') {
      record.decision = reason === 'planned' ? 'planned' : 'pruned'
      record.reason = 'pressure'
    } else result.kept.push({ name: path, reason, ...evidence })
  }
  let active
  const failedGroups = new Set()
  const failedCache = item => {
    failedGroups.add(item.entry.group)
    markIncomplete('deletion')
    decide(item, 'partial-failure')
    active = null
  }
  try {
    if (!policyIntact() || !enabled(data, true)) return stop('disabled', true)
    if (!report.totalBytes) return stop('invalid-volume', true)
    if (hostIncomplete() || result.status !== 'pruned' || result.deferred || report.domains['worktree-removal'].failed.length) return stop('ordinary-incomplete')
    if (!sample(true) || !current() || !queue.length) return
    if (initial.cacheOnly && merged.deferred) return stop('inspection-failed', true)
    const [slots, ...continuation] = selectPressure(queue, started, previousKeeps(data, started),
      await queueSizes(queue.filter(item => item.kind === 'cache'), deps))
    if (!slots.length) return stop('target-cap')
    let groups = await prepareGroups(slots, deps, repositories, removal, current, markIncomplete, release)
    if (!groups || halted || !current() || !sample(false)) return
    const requestAt = deps.now()
    let inventory
    try {
      refreshed = await deps.refreshOwners(Math.min(90_000, started + WORKTREE_CACHES.runBudgetMs - requestAt))
      const now = deps.now()
      if (now - requestAt >= 90_000 || validateManifest(refreshed, now) || refreshed.generatedAt < requestAt ||
          refreshed.generatedAt <= manifest.generatedAt || rootsOf(refreshed) !== rootsOf(manifest)) return stop('refresh-error', true)
      if (!current()) return
      inventory = await discover(refreshed, deps, hostRestricted)
      if (initial.cacheOnly !== inventory.cacheOnly || !policyIntact() || inventory.unbounded || inventory.discoveryErrors.length || inventory.boundary !== initial.boundary ||
          !initial.hostIntact() || !inventory.hostIntact()) return stop('refresh-error', true)
    } catch { return stop('refresh-error', true) }
    try { await refreshScan() } catch { return stop('process-scan-failed', true) }
    const device = lstatSync(data, { bigint: true }).dev
    const boundary = (item, entry) => {
      if (initial.intactFor(item.entry.group) && inventory.intactFor(entry?.group)) return null
      if (!initial.hostIntact() || !inventory.hostIntact()) return 'host'
      return 'group'
    }
    const ready = async () => {
      if (!current() || !sample(false)) return false
      if (deps.now() - scanState().at >= WORKTREE_CACHES.scanMaxAgeMs / 2) {
        try { await refreshScan() } catch { return stop('process-scan-failed', true) }
      }
      return canMutate()
    }
    const inspect = path => inspectGuard(path, device, canMutate, deps.maxTargetEntries)
    // Prepare only the next local batch after the preceding one finishes.
    // Each proof still compares the original candidate to both inventories.
    async function* candidates() {
      yield* slots
      for (const batch of continuation) {
        if (!await ready()) return
        actions.pycache.count = 0
        const pending = []
        for (const item of batch) {
          const tag = actions.pycache.systemTag
          if (tag && item.kind === 'cache' && basename(item.path) === '__pycache__' &&
              slotGroup(item) === item.path && !failedGroups.has(item.entry.group)) {
            if (!canMutate() || !sample(false)) return
            const entry = inventory.byIdentity.get(item.entry.key)
            const change = boundary(item, entry)
            if (change === 'host') return stop('refresh-error', true)
            if (!change && incompatibleBytecode(item, entry, tag, inspect, deps.now)) {
              if (!canMutate()) return
              p.considered++
              p.deferred--
              item.detail = 'interpreter-mismatch'
              decide(item, 'proof-rejected')
              continue
            }
          }
          pending.push(item)
        }
        if (!canMutate()) return
        if (!pending.length) continue
        groups = await prepareGroups(pending, deps, repositories, removal, current, markIncomplete, release)
        if (!groups || !current()) return
        yield* pending
      }
    }
    const inspected = new Map()
    // A peer's activity proof consumes its own slot. Never walk an extra
    // subtree for a group spanning the cap, or replace a rejected slot.
    const inspectGroup = state => {
      for (const { path, removed, minIdleMs } of state.items) {
        const idle = minIdleMs ?? WORKTREE_CACHES.pressureIdleMs
        if (removed) continue
        if (!inspected.has(path)) {
          if (!canMutate()) return 'interrupted'
          p.considered++
          inspected.set(path, null)
          inspected.set(path, inspect(path))
        }
        const proof = inspected.get(path)
        if (!proof || deps.now() - (minIdleMs ? changedAt(proof) : proof.activityAt) < idle) return 'recent-cache'
      }
      return null
    }
    for await (const item of candidates()) {
      if (deps.stopReason?.()) return stop('ordinary-incomplete')
      if (!await ready()) return
      active = item
      const { path, record, kind } = item, entry = inventory.byIdentity.get(item.entry.key)
      const state = groups.get(slotGroup(item)), whole = kind === 'checkout'
      const released = !!entry && whole && release && pressureException(entry)
      const counts = whole ? merged : p
      let reason = state.reason, first, selectedPlan, bytes
      if (failedGroups.has(item.entry.group) || item.entry.group.unsafe === 'partial-failure' ||
          whole && (failedGroups.size || result.failed.length)) {
        item.defer = 'peer-deferred'
        active = null
        continue
      }
      if (reason === 'peer-deferred') { item.defer = reason; active = null; continue }
      // Bytecode proofs share the batch budget with virtual environments.
      if (basename(path) === '__pycache__' && actions.pycache.count >= WORKTREE_CACHES.maxPressureTargets) { item.defer = 'target-cap'; active = null; continue }
      if (whole) merged.considered++
      const withinBoundary = () => {
        const change = boundary(item, entry)
        if (change === 'host') return stop('refresh-error', true)
        if (change === 'group') reason = 'boundary-changed'
        return !change
      }
      let deleting = false
      try {
        withinBoundary()
        if (halted) return
        const unsafe = entry?.group.unsafe
        if (whole && !checkoutPressure) reason = 'below-threshold'
        if (!reason && (!entry || unsafe || entry.group.fingerprint !== item.entry.group.fingerprint)) reason = 'ownership-changed'
        if (!reason && !unchangedGroup(entry.group, state, deps)) reason = 'changed-during-check'
        if (!reason && !whole) reason = inspectGroup(state)
        if (halted) return
        const guard = inspected.get(path)
        if (!reason && !whole) {
          const hits = guard && payloadHits(guard.entries)
          if (!hits || hits.hard.length) { reason = 'protected-content'; item.detail = 'hard-protected' }
          else {
            const selection = { kept: [] }
            const { targets, tracked } = await ignoredTargets(entry, [path], deps, selection)
            const proofState = { git: deps.git, restricted: initial.cacheOnly, verifiers: { root: join(data, 'artifact-retention/hook-verifiers'),
              ...deps.hookUv && { uv: deps.hookUv }, ...deps.hookIndex && { index: deps.hookIndex } } }
            const intact = () => groupEvidenceIntact(entry.group, state) && sameGuard(guard, inspect(path))
            const proven = targets.length && (kind !== 'webpack' || await ignoredPacks(entry, path, guard, deps)) &&
              await proveRestrictedCache(actions, entry, path, guard, tracked, canMutate, intact, proofState)
            if (!proven) {
              reason = selection.kept[0]?.reason ?? (hits.deep.length ? 'protected-content' : 'proof-rejected')
              item.detail = proofState.detail
            }
          }
        }
        if (halted) return
        if (!reason && kind !== 'cache') {
          first = await proveGroup(entry.group, state, deps, device, canMutate)
          reason = first.reason
          if (!reason && whole) {
            selectedPlan = first.plans.find(plan => plan.path === path)
            bytes = measureTree(path, canMutate, device, selectedPlan.links)
          }
        }
        if (halted) return
        if (!reason) {
          try { await refreshScan() } catch { return stop('process-scan-failed', true) }
          if (withinBoundary()) reason = await checkPeers(entry, deps, scanState().scan, true, released, item.idleCache)
          if (halted) return
          if (reason === 'inspection-failed' || reason === 'walk-limit') throw new Error('Peer inspection failed')
        }
        if (!reason && kind !== 'cache') {
          const final = await proveGroup(entry.group, state, deps, device, canMutate)
          if (final.token !== first.token) reason = 'changed-during-check'
          if (!reason && kind === 'webpack' && !await ignoredPacks(entry, path, guard, deps)) reason = 'changed-during-check'
        }
        if (!reason && !whole) {
          for (const other of state.items) {
            if (other.removed) continue
            if (!safeTarget(other.path, other.entry.path) || !sameGuard(inspected.get(other.path), inspect(other.path))) reason = 'changed-during-check'
          }
        }
        if (!reason && withinBoundary()) {
          if (!canMutate() || !sample(false) || !canMutate()) return
          const indexes = new Map()
          if (whole) for (const plan of first.plans)
            indexes.set(plan.path, await deps.git(['ls-files', '--stage', '-z'], plan.path))
          if ((kind !== 'cache' && !await refsUnchanged(first.plans, deps, canMutate)) ||
              !unchangedGroup(entry.group, state, deps) ||
              (whole && first.plans.some(plan => trackedTree(plan, indexes.get(plan.path), device,
                canMutate, [...plan.regenerable, ...plan.envCopies])?.digest !== plan.snapshot))) reason = 'changed-during-check'
          if (!canMutate()) return
          const idleMs = cacheIdle(entry, record, deps.now())
          const { pressureIdleMs, finishedIdleMs, removeIdleMs } = WORKTREE_CACHES
          const minimum = whole ? checkoutIdleMs(entry) : item.minIdleMs ?? pressureIdleMs
          if (idleMs < minimum || (whole ? idleMs >= removeIdleMs : !item.idleCache && idleMs >= finishedIdleMs))
            reason = 'activity-changed'
          if (whole && !checkoutPressure) reason = 'below-threshold'
        }
        if (halted) return
        if (!reason && withinBoundary()) {
          if (!canMutate() || (whole && initial.cacheOnly)) return stop('refresh-error', true)
          if (deps.stopReason?.()) return stop('ordinary-incomplete')
          if (!sample(false)) return
          if (whole && !checkoutPressure) { decide(item, 'below-threshold'); counts.deferred--; continue }
          // The full source walk just ran. Revalidate the Git and project
          // evidence for each file without traversing all sources again.
          const outcome = !whole && await executeCache({
            entry, path, guard, early: true, minIdleMs: item.minIdleMs,
            renew: renewDuringRemoval(entry, deps, scanState, refreshScan, () => stop('process-scan-failed', true)),
            current: () => canMutate() && withinBoundary() && groupEvidenceIntact(entry.group, state)
          }, deps, report, actions)
          counts.planned++
          if (report.dryRun) {
            if (whole) removal.planned.push(path)
            decide(item, 'planned')
          } else if (whole) {
            const plan = selectedPlan
            deleting = true
            const outcome = await removeCheckout(plan, deps)
            if (outcome.failed) {
              merged.failed++
              merged.deferred--
              removal.failed.push({ name: path, error: 'Checkout removal failed', ...outcome })
              decide(item, 'partial-failure')
              return stop('partial-failure', true)
            }
            initial.deregistered(entry)
            inventory.deregistered(entry)
            removal.deleted.push({ name: path, bytes, proof: plan.proof, head: plan.head, branch: plan.branch })
            report.freedBytes += bytes
            merged.deleted++
            decide(item, 'deleted')
          } else {
            deleting = true
            const removed = outcome
            report.freedBytes += removed.bytes
            p.allocatedBytes += removed.bytes
            if (removed.error || lexicalExists(path)) {
              result.failed.push({ name: path, error: removed.error ? errorText(removed.error) : 'Cache remains' })
              p.failed++
              p.deferred--
              failedCache(item)
              inspected.delete(path)
              if (deps.stopReason) await nextTurn()
              continue
            }
            item.removed = true
            result.deleted.push({ name: path, bytes: removed.bytes })
            p.deleted++
            decide(item, 'deleted')
            if (deps.stopReason) await nextTurn()
          }
        }
      } catch (error) {
        if (halted) return
        if (deleting || error.reason === 'partial-failure') {
          counts.failed++
          counts.deferred--
          const failures = whole ? removal.failed : result.failed
          failures.push({ name: path, error: errorText(error) })
          if (!whole) {
            failedCache(item)
            inspected.delete(path)
            continue
          }
          decide(item, 'partial-failure')
          return stop('partial-failure', true)
        }
        if (reason !== 'boundary-changed') {
          reason = error.reason || 'inspection-failed'
          if (['EACCES', 'EPERM'].includes(error.code)) item.detail = 'access-denied'
          if (!['external-link', 'cross-device', 'special-file', 'invalid-activity'].includes(reason)) {
            if (whole || inspected.has(path)) counts.failed++
            state.reason = 'inspection-failed'
            markIncomplete('pressure-inspection')
          }
        }
      }
      if (halted) return
      if (reason) {
        if (reason === 'boundary-changed' && !record.pressure?.some(slot => slot.reason === reason)) markIncomplete(reason)
        if (['changed-during-check', 'ownership-changed', 'activity-changed', 'boundary-changed'].includes(reason)) state.reason = reason
        decide(item, reason)
      }
      // Release potentially large inventory maps after the last related slot.
      if (state.items.at(-1) === item) for (const other of state.items) inspected.delete(other.path)
      active = null
      counts.deferred--
      if (!sample(false) || !current()) return
    }
    if (halted) return
    p.reason = failedGroups.size ? 'partial-failure' : !cacheCount ? 'no-candidates' : p.deferred ? 'target-cap' : p.planned ? 'completed' : 'proof-rejected'
  } catch {
    if (active && !active.decided) decide(active, 'inspection-failed')
    stop('inspection-failed', true)
  } finally {
    // A failed relay or scan can take time too. Measure the interval on every
    // exit without letting the reporting sample overwrite the stop reason.
    if (p.availableBefore !== null) {
      p.availableAfter = sampleVolume(data, deps)?.available ?? null
      if (p.availableAfter === null) markIncomplete('volume')
      else p.deltaBytes = p.availableAfter - p.availableBefore
    }
    if (removal.fetchErrors.length > priorFetchErrors) markIncomplete('pressure-inspection')
    for (const item of queue) if (!item.decided) decide(item, item.defer || p.reason)
  }
}

/** Never throws. A failed inspection keeps the worktree; a failed delete keeps
 * the remaining entry and lets subsequent directories continue. */
export async function pruneWorktreeCaches(options, injected = {}) {
  const result = { status: 'skipped', worktrees: [], planned: [], deleted: [], failed: [], kept: [], deferred: 0 }
  // Whole worktrees that Git proves reconstructible from their remote.
  const removal = { status: 'skipped', planned: [], deleted: [], failed: [], reasons: {}, ignoredBlocking: {}, fetchErrors: [] }
  removal.merged = { considered: 0, planned: 0, deleted: 0, failed: 0, deferred: 0, reasons: {}, cacheReasons: {} }
  const scanCounts = { exclusions: {}, blockers: {}, queued: 0 }
  const groupScoped = new Set(['boundary-changed', 'deletion'])
  const hostIncomplete = () => Object.keys(scanCounts.blockers).some(code => !groupScoped.has(code))
  const markIncomplete = code => {
    report.incomplete = true
    increment(scanCounts.blockers, code)
  }
  const report = { scan: scanCounts, incomplete: false, at: new Date().toISOString(), dryRun: !!options?.dryRun, availableBefore: 0, availableAfter: 0, freedBytes: 0, domains: { 'worktree-caches': result, 'worktree-removal': removal } }
  const deps = { platform: process.platform, adminBirth: path => lstatSync(path, { bigint: true }).birthtimeMs, now: Date.now, scan: scanProcesses, git, statfs: statfsSync, removeEntry, inspectTarget,
    // An injected process scan means a simulated host: no real sightings.
    sightings: injected.scan ? async () => [] : roots => taskSightings(roots, promisify(execFile)),
    // A simulated host measures with the JavaScript walk instead of du.
    du: injected.scan ? null : paths => promisify(execFile)('/usr/bin/du', ['-skx', ...paths], { encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 ** 2 }).then(result => result.stdout), ...injected }
  const stopped = () => {
    const reason = deps.stopReason?.()
    if (reason && !report.stopped) {
      report.stopped = reason
      if (reason === 'refresh') {
        if (!scanCounts.blockers.refresh) markIncomplete('refresh')
        result.reason = 'inspection-failed'
        if (result.pressure.mode !== 'off') result.pressure.reason = 'refresh-error'
      } else markIncomplete('interrupted')
    }
    return !!report.stopped
  }
  const completion = options?.source === 'completed'
  const caller = options?.source
  const authorized = completion ? options.completionRefreshV2 : !caller || (caller === 'host' ? options.dryRun :
    !options.dryRun && ['daily', 'disk-check'].includes(caller))
  result.pressure = pressureSummary(authorized && deps.refreshOwners && !options.ownersRequest ? options.dryRun ? 'preview' : 'apply' : 'off')
  if (caller) report.source = caller
  const queue = [], ordinary = [], actions = { paths: new Set(), proofs: new WeakMap() }
  const log = line => { try { (injected.log || (line => console.error(`[artifact-retention] worktree-caches: ${line}`)))(line) } catch {} }
  let data, releaseLock, inventory, policyIntact, ledger
  const skip = (reason, phase) => {
    if (phase) markIncomplete(phase)
    if (report.incomplete && result.pressure.mode !== 'off') result.pressure.reason = 'ordinary-incomplete'
    result.reason = reason
    return report
  }
  try {
    data = realpathSync(options.data)
    const started = deps.now(); report.at = new Date(started).toISOString()
    actions.pycache = { count: 0, now: deps.now, deadline: started + WORKTREE_CACHES.runBudgetMs }
    if (!enabled(data)) { report.disabled = true; result.pressure.reason = 'disabled'; return report }
    const pressureEnabled = result.pressure.mode !== 'off' && enabled(data, true)
    if (!pressureEnabled && result.pressure.mode !== 'off') result.pressure = { ...pressureSummary('off'), reason: 'disabled' }
    releaseLock = acquireCleanupLock(data)
    if (!releaseLock) { result.reason = 'cleanup-busy'; return report }
    if (stopped()) return report
    const policy = readCachePolicy(data)
    if (!policy || !enabled(data) || (policy.mode === 'preview' && !report.dryRun)) {
      report.disabled = true; result.pressure.reason = 'disabled'; return report
    }
    deps.runsDisabled = policy.runsDisabled
    const hostRestricted = policy.mode !== 'default'
    policyIntact = () => readCachePolicy(data)?.token === policy.token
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
    deps.stableCheckout = manifest.stableCheckout
    deps.targetFreeBytes = options.targetFreeBytes
    const startSample = sampleVolume(data, deps, true)
    report.availableBefore = startSample?.available ?? null
    if (startSample?.totalBytes) {
      report.totalBytes = startSample.totalBytes
      report.thresholdBytes = startSample.thresholdBytes
    }
    const checkoutCaller = !caller || caller === 'disk-check' || caller === 'host' && options.dryRun
    const high = pressureEnabled && checkoutCaller && startSample?.checkout === true
    const verifyIdle = pressureEnabled && (!report.totalBytes || startSample.high)
    report.availableAfter = report.availableBefore
    if (report.availableBefore === null) markIncomplete('volume')
    // Processes inside a checkout without a marker name its owner task. Windows has no lsof or ps.
    if (deps.platform === 'win32') deps.sightingsList = []
    else try {
      const roots = [...['atelier-work', 'worktrees', 'atelier-worktrees'].map(name => join(manifest.home, name)),
        ...manifest.repositories.flatMap(repo => [repo, repo + '-worktrees'])]
      deps.sightingsList = await deps.sightings(roots)
    } catch { deps.sightingsList = [] }
    try { inventory = await discover(manifest, deps, hostRestricted) }
    catch { return skip('inspection-failed', 'discovery') }
    if (deps.platform === 'win32') {
      // Proving a checkout idle needs the lsof and ps scans, which are not
      // ported to Windows. Report what discovery found and change nothing.
      const found = inventory.candidates.filter(entry => entry.exclusion !== 'main-checkout')
      scanCounts.exclusions = inventory.exclusions
      result.discoveryErrors = inventory.discoveryErrors.slice(0, WORKTREE_CACHES.maxReportedPaths)
      for (let i = 0; i < inventory.discoveryErrors.length; i++) markIncomplete('discovery')
      for (const entry of found) result.worktrees.push({ path: entry.path, owner: 'unowned', decision: 'kept', reason: 'unsupported-platform',
        taskIds: [...new Set((entry.owners ?? []).flatMap(owner => owner.taskIds))] })
      return skip(found.length || inventory.discoveryErrors.length ? 'unsupported-platform' : 'absent')
    }
    // Before planning any completion actions compare two
    // coordinator snapshots, including inferred owners and sibling membership.
    let prior
    if (completion) {
      // A failed repository listing protects its own groups. Only an
      // unbounded inventory stops verification of every other checkout.
      if (!deps.refreshOwners || inventory.cacheOnly || inventory.unbounded)
        return skip('inspection-failed', 'ownership')
      const at = deps.now()
      try {
        const next = await deps.refreshOwners(90_000)
        if (validateManifest(next, deps.now()) || next.generatedAt <= manifest.generatedAt ||
            next.generatedAt < at || deps.now() - at >= 90_000 || rootsOf(next) !== rootsOf(manifest))
          return skip('owners-stale', 'refresh')
        prior = inventory
        inventory = await discover(next, deps, hostRestricted)
        if (inventory.cacheOnly || inventory.unbounded ||
            prior.boundary !== inventory.boundary || !prior.hostIntact() || !inventory.hostIntact())
          return skip('inspection-failed', 'refresh')
        manifest = next
      } catch { return skip('inspection-failed', 'refresh') }
    }
    const { candidates, discoveryErrors } = inventory
    // Record a first sighting where the next run, and Git tools, can read it.
    if (!report.dryRun) for (const entry of candidates) {
      if (!entry.sightedTask || entry.meta?.kind !== 'linked') continue
      try { writeFileSync(join(entry.meta.admin, TASK_MARKER), entry.sightedTask + '\n', { flag: 'wx', mode: 0o644 }); entry.markerRecorded = true }
      catch { /* Another writer got there first; read it next run. */ }
    }
    result.attribution = inventory.attribution
    result.runsStatus = inventory.runsStatus
    result.cacheOnly = inventory.cacheOnly
    const release = high && !inventory.cacheOnly
    result.matchedCasePairs = inventory.caseEvidence.length
    scanCounts.exclusions = inventory.exclusions
    result.discoveryErrors = discoveryErrors.slice(0, WORKTREE_CACHES.maxReportedPaths)
    for (const field of ['staleRegistrations', 'missingRepositories']) {
      result[field] = inventory[field].slice(0, WORKTREE_CACHES.maxReportedPaths)
      result[field + 'Count'] = inventory[field].length
    }
    for (let i = 0; i < discoveryErrors.length; i++) markIncomplete('discovery')
    if (inventory.unbounded) {
      for (const { path, meta } of candidates) if (!meta) result.worktrees.push({ path, decision: 'kept', reason: 'walk-failed' })
      return skip('inspection-failed')
    }
    const affected = new Set()
    const checkBoundary = (entry, record) => {
      if (!policyIntact() || !enabled(data, release && entry && inferredOnly(entry))) {
        result.status = 'skipped'
        skip('inspection-failed', 'interrupted')
        return false
      }
      const change = inventory.breach()
      if (change?.host) {
        result.status = 'skipped'
        skip('inspection-failed', 'discovery')
        return false
      }
      if (!entry || !change?.groups.has(entry.group)) return true
      entry.group.unsafe ||= 'boundary-changed'
      record.decision = 'kept'
      record.reason = 'boundary-changed'
      if (!affected.has(record)) markIncomplete('boundary-changed')
      affected.add(record)
      return false
    }
    let lastCheck = started
    const ownersExpired = () => {
      const now = deps.now()
      if (now - manifest.generatedAt < WORKTREE_CACHES.manifestMaxAgeMs && now >= lastCheck && now >= manifest.generatedAt) {
        lastCheck = now
        return false
      }
      result.status = 'skipped'; skip('owners-stale', 'ownership')
      return true
    }
    let scan, scannedAt
    const refreshScan = async () => {
      const at = deps.now()
      let value
      try { value = await deps.scan() }
      catch (error) {
        // A transient lsof/ps error has no usable result. Start over once,
        // without extending the age limit or accepting malformed evidence.
        if (stopped() || ownersExpired() || !policyIntact() || !enabled(data) ||
            deps.now() < at || deps.now() - at >= WORKTREE_CACHES.scanMaxAgeMs) throw error
        value = await deps.scan()
      }
      if (deps.now() - at >= WORKTREE_CACHES.scanMaxAgeMs || deps.now() < at) throw new Error('Expired process scan')
      if (!value || ![value.commands, value.openPaths].every(list => Array.isArray(list) && list.every(path => typeof path === 'string'))) throw new Error('Invalid process scan')
      scan = { openPaths: value.openPaths.map(protectionKey), commands: value.commands.map(protectionKey) }; scannedAt = at
    }
    if (stopped()) return report
    try { await refreshScan() } catch { return skip('process-scan-failed', 'process') }
    result.status = 'pruned'
    const scanState = () => ({ scan, at: scannedAt })
    const current = () => {
      if (result.status !== 'pruned' || ownersExpired()) return false
      if (deps.now() - started >= WORKTREE_CACHES.runBudgetMs || !policyIntact() || !enabled(data)) {
        result.status = 'skipped'; skip('inspection-failed', 'interrupted'); return false
      }
      return true
    }
    const device = lstatSync(data, { bigint: true }).dev
    // Whole checkouts first: an ended task's or an over-budget checkout
    // goes entirely, so its caches need no separate pass.
    if (!inventory.cacheOnly && deps.retire !== false && enabled(data) && !lexicalExists(join(data, 'artifact-retention', 'worktree-retire.disabled'))) {
      let budgetHit = false
      const halted = () => {
        if (stopped() || result.status !== 'pruned') return true
        if (deps.now() - started >= WORKTREE_CACHES.runBudgetMs) { if (!budgetHit) markIncomplete('budget'); budgetHit = true; return true }
        return false
      }
      const admitRetire = async (entry, record, fresh = false) => {
        if (halted() || ownersExpired() || !policyIntact() || !enabled(data)) { record.reason = 'deferred'; return false }
        if (!checkBoundary(entry, record)) return false
        if (fresh || deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) {
          try { await refreshScan() } catch { result.status = 'skipped'; skip('process-scan-failed', 'process'); record.reason = 'process-scan-failed'; return false }
        }
        return true
      }
      await retirePass({ inventory, deps, dryRun: report.dryRun, report, result, removal, markIncomplete, admit: admitRetire, halted,
        scanState, refreshScan, prior, maxIdle: manifest.maxIdleWorktrees ?? WORKTREE_CACHES.maxIdleWorktrees, log })
      if (result.status !== 'pruned') return report
    }
    const actionable = candidates.filter(entry => !entry.excluded && !entry.retired).length
    const remaining = index => Math.max(0, actionable - index)
    const processed = new Set()
    const repositories = new Map()
    worktrees: for (let index = 0; index < candidates.length; index++) {
      if (stopped() || result.status !== 'pruned' || ownersExpired()) { result.deferred += remaining(index); break }
      const entry = candidates[index]
      if (entry.retired) continue
      const owning = entry.owners
      // Only per-task evidence on a direct binding names an open owner. An
      // open run that merely overlapped the checkout's creation, or a folded
      // row that cannot say which of its tasks is open, leaves it unattributed:
      // protected like an open task's checkout, but not reported as that task's.
      // A closed task kept only by a leftover run record is finished and in use.
      const open = owning.filter(owner => owner.state === 'active')
      const bound = open.filter(owner => owner.source !== 'run-window')
      const evidence = key => [...new Set(bound.flatMap(owner => ownerEvidence(owner)[key]))]
      const activeIds = evidence('activeTaskIds')
      const unclearIds = [...new Set([...evidence('unclearTaskIds'),
        ...open.filter(owner => owner.source === 'run-window').flatMap(owner => owner.activeTaskIds ?? owner.taskIds)])]
        .filter(id => !activeIds.includes(id))
      const inUseIds = evidence('inUseTaskIds').filter(id => !activeIds.includes(id) && !unclearIds.includes(id))
      const record = { path: entry.path, owner: activeIds.length ? 'active' : unclearIds.length ? 'unattributed' : owning.length ? 'finished' : 'unowned',
        taskIds: open.length && !bound.length ? [] : [...new Set(owning.flatMap(owner => owner.taskIds))], activityAt: 0, decision: 'kept', reason: '' }
      if (activeIds.length) record.activeTaskIds = activeIds
      if (unclearIds.length) record.candidateTaskIds = unclearIds
      if (inUseIds.length) record.inUseTaskIds = inUseIds
      // A direct binding is the default and stays unlabelled.
      const sources = [...new Set(owning.map(owner => owner.source).filter(Boolean))].sort()
      if (sources.length) record.ownerSource = sources.join('+')
      if (entry.markerTask) record.marker = 'present'
      else if (entry.sightedTask) record.marker = entry.markerRecorded ? 'recorded' : 'sighted'
      else if (entry.unknownMarker) record.marker = 'unknown-task'
      else if (entry.invalidMarker) record.marker = 'invalid'
      if (entry.expiredTaskIds) { record.expired = 'run-window'; record.candidateTaskIds = entry.expiredTaskIds }
      if (entry.retireKept) for (const key of ['retire', 'blocking', 'veto', 'archive']) if (entry.retireKept[key] !== undefined) record[key] = entry.retireKept[key]
      const hold = { active: 'task-active', unattributed: 'unattributed' }[record.owner] ?? 'task-in-use'
      const released = release && pressureException(entry)
      if (released && owning.length) record.release = 'pressure'
      result.worktrees.push(record)
      if (entry.excluded) { record.reason = 'excluded'; continue }
      if (entry.incompleteHistory) { record.reason = 'incomplete-history'; continue }
      if (open.length) {
        record.reason = hold
        // Under pressure, a quiet checkout of an open task can still give up
        // its ignored caches. The checkout and every other file stay.
        if (completion || !verifyIdle || !cacheMinimum(entry)) continue
        record.dormant = true
      }
      if (completion) {
        const previous = prior.byIdentity.get(entry.key)
        if (!previous || previous.group.fingerprint !== entry.group.fingerprint ||
            entry.meta?.kind !== 'linked' || entry.registrations.size !== 1 || entry.aliases.size !== 1 ||
            (!owning.length && !entry.confirmedUnowned)) { record.reason = 'ownership'; continue }
      }
      if (entry.locked) { record.reason = 'git-locked'; continue }
      if (entry.failed) { record.reason = 'git-check-failed'; continue }
      const unseen = entry.group.members.filter(peer => !processed.has(peer.key))
      if (processed.size + unseen.length > Math.min(deps.maxWorktrees ?? Infinity, WORKTREE_CACHES.maxWorktrees) || deps.now() - started >= WORKTREE_CACHES.runBudgetMs) { record.reason = 'deferred'; markIncomplete('budget'); result.deferred++; continue }
      for (const peer of unseen) processed.add(peer.key)
      const admit = async (renewed = false) => {
        if (result.status !== 'pruned' || !enabled(data)) { markIncomplete('interrupted'); record.reason = 'interrupted'; return false }
        if (!checkBoundary(entry, record)) return false
        const prior = entry.group.unsafe
        const cause = await checkPeers(entry, deps, scan, false, released, Boolean(record.dormant))
        if (!checkBoundary(entry, record)) return false
        if (cause) {
          record.decision = 'kept'
          // An open task's checkout that is not quiet enough stays task-active.
          record.reason = record.dormant ? hold : cause === 'in-use' && entry.group.members.length === 1 ? 'in-use' : 'sibling-veto'
          record.veto = cause
          entry.group.unsafe = cause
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
          if (!checkBoundary(entry, record)) return false
          if (unlockedAdmin(entry) !== walked.admin) throw new Error('Git directory changed')
          if (overlappingRuns(owning) && !classifyWorktree({ owners: owning, activityAt: walkWorktree(entry, deps).activityAt,
            now: deps.now() }).qualifies) {
            record.reason = record.dormant ? hold : 'recent-activity'
            record.decision = 'kept'
            return false
          }
          for (const peer of entry.group.members) if (peer !== entry) unlockedAdmin(peer)
          return true
        } catch (error) {
          entry.group.unsafe = error.reason || 'inspection-failed'
          if (!error.reason) markIncomplete('admin')
          record.reason = record.dormant ? hold : entry.group.members.length === 1 ? entry.group.unsafe : 'sibling-veto'
          record.decision = 'kept'
          return false
        }
      }
      const eligibility = classifyWorktree({ owners: owning, activityAt: walked.activityAt, now: deps.now(), dormant: Boolean(record.dormant) })
      // Only an explicit task-to-path binding waives the quiet period.
      // A time-window match alone is insufficient for immediate removal.
      const explicit = record.owner === 'finished' && owning.every(o => o.source !== 'run-window' && o.path === entry.path)
      const collect = (targets, options = {}) => {
        if (!pressureEnabled) return
        try { collectPressure(entry, walked, record, queue, deps.now(), { targets, ...options }) }
        catch { markIncomplete('collection') }
      }
      const held = completion && !explicit && eligibility.idleMs < WORKTREE_CACHES.unownedIdleMs
      const recent = held || !eligibility.qualifies && !(completion && explicit)
      if (recent && (!pressureEnabled || eligibility.idleMs < WORKTREE_CACHES.pressureIdleMs)) {
        record.reason = record.dormant ? hold : 'recent-activity'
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
          const reason = deps.inspectTarget(target, completion || entry.group.requireMerge)
          if (reason === 'walk-limit' || reason === 'walk-failed') markIncomplete('target-walk')
          return reason
        } catch { markIncomplete('target-walk'); return 'walk-failed' }
      }
      if (!owning.length && (entry.group.discoveryRelated || (inventory.cacheOnly && entry.group.members.length !== 1))) {
        record.reason = 'ownership'; continue
      }
      if (pressureEnabled) for (const name of walked.links) result.kept.push({ name, reason: 'symlink' })
      if (record.dormant) {
        record.reason = hold
        const before = queue.length
        collect(targets, { early: false })
        const queued = new Set(queue.slice(before).map(item => item.path))
        for (const name of targets) if (!queued.has(name))
          result.kept.push({ name, reason: independentCache(entry, name) ? 'recent-activity' : hold })
        continue
      }
      if (recent) {
        record.reason = 'recent-activity'
        collect(targets, { checkout: released })
        continue
      }
      // Route pressure candidates exactly once. A rejected or deferred path
      // must never fall through to the ordinary name-based removal loop.
      const separate = completion || verifyIdle
      const ordinaryTargets = separate ? targets.filter(path => !independentCache(entry, path)) : targets
      const queueIdle = () => {
        if (!separate) return
        const before = queue.length
        collect(targets, { early: completion })
        const queued = new Set(queue.slice(before).map(item => item.path))
        for (const name of targets) if (independentCache(entry, name) && !queued.has(name))
          result.kept.push({ name, reason: cacheMinimum(entry) ? 'recent-activity' : 'ownership' })
      }
      if (inventory.cacheOnly) {
        if (walked.nested) { record.reason = 'unsafe-git'; continue }
        queueIdle()
        try { verifiedCacheTargets(entry, ordinaryTargets, record, result, ordinary) }
        catch { record.reason = 'inspection-failed'; markIncomplete('collection') }
        continue
      }
      if (!completion && eligibility.idleMs < WORKTREE_CACHES.removeIdleMs) record.removal = 'recent-activity'
      else if (!owning.length && entry.group.incompleteRegistration) record.removal = 'ownership'
      else {
        // localPlan checks generated tool files separately from cache targets.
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
          const prove = check => proveReconstructible(entry, current, allowedBy(check), deps, common, remote, completion || !owning.length, completion && explicit).catch(() => { markIncomplete('git-proof'); return { reason: 'git-check-failed' } })
          plan = await prove(inspect)
          if (!plan.reason && !options.dryRun) {
            try { if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
            catch { result.status = 'skipped'; skip('process-scan-failed', 'process'); record.reason = record.removal = 'process-scan-failed'; result.deferred += remaining(index + 1); break }
            if (worktreeInUse(entry, scan)) { record.reason = record.removal = 'in-use'; continue }
            try { if (identity(entry.path) !== entry.key) throw new Error('Worktree replaced'); plan.bytes = measureTree(entry.path) } catch { markIncomplete('target-walk'); record.removal = 'path-changed'; continue }
            // Measuring takes time, so the proof is repeated with fresh cache
            // inspection directly before removal; any difference retains.
            const final = await prove(inspect)
            if (final.reason || final.head !== plan.head || final.branch !== plan.branch || JSON.stringify(final.evidence) !== JSON.stringify(plan.evidence) ||
                JSON.stringify(final.regenerable) !== JSON.stringify(plan.regenerable) || JSON.stringify(final.envCopies) !== JSON.stringify(plan.envCopies)) { record.reason = record.removal = 'changed-during-check'; continue }
          }
        }
        record.removal = plan.reason || (options.dryRun ? 'planned' : 'removed')
        if (plan.blocking) { record.blocking = plan.blocking.slice(0, 20); for (const name of plan.blocking) removal.ignoredBlocking[name] = (removal.ignoredBlocking[name] || 0) + 1 }
        if (ownersExpired()) { record.reason = record.removal = 'owners-stale'; result.deferred += remaining(index); break }
        if (!plan.reason) {
          if (!await admit() || stopped() || !stillUnlocked()) {
            if (report.stopped) record.reason = report.stopped === 'refresh' ? 'owners-stale' : 'interrupted'
            record.removal = record.reason
            continue
          }
          if (plan.regenerable.some(name => !regenerableIgnored(entry.path, join(entry.path, name), plan.evidence)) ||
              plan.envCopies.some(name => !envCopy(entry.path, name, envSources(entry)))) {
            record.reason = record.removal = 'changed-during-check'
            continue
          }
          if (options.dryRun) { removal.planned.push(entry.path); record.decision = 'planned'; record.reason = 'idle'; continue }
          const { bytes } = plan
          try {
            // Only deregister this path. A global prune could discard unrelated registrations.
            await deps.git(['worktree', 'remove', plan.path], plan.common)
            if (lexicalExists(entry.path)) throw new Error('Worktree directory remains')
            inventory.deregistered(entry)
          } catch (error) { markIncomplete('deletion'); record.removal = 'remove-failed'; removal.failed.push({ name: entry.path, error: errorText(error) }); log(`failed to remove worktree ${entry.path}: ${errorText(error)}`); continue }
          report.freedBytes += bytes
          removal.deleted.push({ name: entry.path, bytes, proof: plan.proof, ...(plan.branch === null ? { head: plan.head, branch: null } : {}) })
          record.decision = 'removed'; record.reason = 'idle'
          log(`removed worktree ${entry.path} ${(bytes / 1024 ** 3).toFixed(2)} GB`)
          continue
        }
      }
      const before = queue.length
      queueIdle()
      if (completion) { record.reason = record.removal; continue }
      record.reason = 'idle'
      const failedBefore = result.failed.length
      ordinaryTargets.sort((a, b) => Number(basename(b) === '.next') - Number(basename(a) === '.next'))
      for (const target of ordinaryTargets) {
        if (!safeTarget(target, entry.path, walked.fileTargets.has(target))) { result.kept.push({ name: target, reason: 'path-changed' }); continue }
        if (result.status !== 'pruned' || ownersExpired()) { result.deferred += remaining(index); break worktrees }
        if (!await admit()) break
        if (!safeTarget(target, entry.path, walked.fileTargets.has(target))) { result.kept.push({ name: target, reason: 'path-changed' }); continue }
        // Bind ordinary removal to the exact files inspected here. Even a
        // single-file target must not turn into a recursive directory walk.
        let guard
        try { guard = inspectGuard(target, device, current, deps.maxTargetEntries, walked.fileTargets.has(target)) }
        catch (error) {
          if (result.status !== 'pruned') break worktrees
          result.kept.push({ name: target, reason: error.reason || 'walk-failed' })
          if (!error.reason || error.reason === 'walk-limit') markIncomplete('target-walk')
          continue
        }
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
        if (stopped()) break worktrees
        if (!stillUnlocked()) break
        if (options.dryRun) { result.planned.push(target); record.decision = 'planned'; continue }
        guard.enabled = () => !stopped() && current() && deps.now() - scannedAt < WORKTREE_CACHES.scanMaxAgeMs
        const renew = renewDuringRemoval(entry, deps, scanState, refreshScan, () => {
          result.status = 'skipped'
          skip('process-scan-failed', 'process')
          return false
        })
        guard.renew = () => renew()?.then(safe => safe && stillUnlocked())
        let removed
        try { removed = await deps.removeEntry(target, deps.unlink, guard) } catch (error) { removed = { bytes: 0, error: errorText(error) } }
        report.freedBytes += removed.bytes || 0
        if (removed.error) { markIncomplete('deletion'); result.failed.push({ name: target, error: errorText(removed.error) }); log(`failed ${target}: ${errorText(removed.error)}`) }
        else { record.decision = 'pruned'; result.deleted.push({ name: target, bytes: removed.bytes }); log(`deleted ${target} ${(removed.bytes / 1024 ** 3).toFixed(2)} GB`) }
        // Give pending signals a turn before the next item.
        if (deps.stopReason) await nextTurn()
      }
      if (record.decision === 'kept' && record.reason === 'idle') record.reason = ordinaryTargets.length ? 'caches-kept' : 'no-caches'
      // Ordinary targets have independent checks. After those finish, keep
      // this group out of pressure cleanup if any target was left partial.
      if (result.failed.length > failedBefore) entry.group.unsafe ||= 'partial-failure'
      if (release && queue.length === before && !scanCounts.blockers.deletion && !hostIncomplete() && eligibility.idleMs < WORKTREE_CACHES.removeIdleMs &&
          (record.owner === 'finished' || released) && entry.group.members.length === 1 && !entry.group.unsafe &&
          !(options.dryRun && targets.length)) {
        try {
          if (!directLink(entry, true)) continue
          const after = targets.length ? walkWorktree(entry, deps) : walked
          if (after.nested || after.activityAt !== record.activityAt) continue
          const status = statusEntries(await deps.git(['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all'], entry.path))
          const evidence = await toolEvidence(status, entry, deps)
          const blocked = status.find(({ code, name }) => code !== '!!' || !regenerableIgnored(entry.path, join(entry.path, name.replace(/\/$/, '')), evidence))
          if (blocked) {
            record.pressureKeep = blocked.code === '!!' ? 'ignored-content' : blocked.code === '??' ? 'untracked-files' : 'uncommitted-changes'
            continue
          }
          collectPressure(entry, after, record, queue, deps.now(), { targets: [], checkout: true, early: false })
        } catch { markIncomplete('collection') }
      }
    }
    if (stopped()) return report
    if (inventory.cacheOnly) await ordinaryCachePass({ queue: ordinary, deps, data, report, result, actions, refreshScan, scanState, checkBoundary, current, markIncomplete })
    if (!scanCounts.blockers.interrupted && (!enabled(data) || (pressureEnabled && !enabled(data, true)))) markIncomplete('interrupted')
    if (result.status === 'pruned' && checkBoundary()) ownersExpired()
    if (stopped()) return report
    await pressurePass({ data, deps, release, repositories, manifest, report, result, started, queue, refreshScan, scanState, initial: inventory, markIncomplete, hostIncomplete, policyIntact, hostRestricted, actions })
    if (inventory.cacheOnly && result.pressure.reason === 'target-cap') markIncomplete('budget')
    if (!report.dryRun && deps.ledger !== false && !stopped() && ledgerDue(data, deps.now())) {
      try { ledger = await buildLedger(manifest, inventory, deps) } catch { log('Ledger measurement failed') }
    }
  } catch (error) { markIncomplete('internal'); report.error = errorText(error); result.reason ||= 'inspection-failed'; log(report.error) }
  finally {
    stopped()
    if (data && releaseLock && !report.disabled) report.availableAfter = sampleVolume(data, deps, true)?.available ?? null
    if (policyIntact && !scanCounts.blockers.interrupted && (!policyIntact() || !enabled(data))) markIncomplete('interrupted')
    scanCounts.queued = queue.filter(item => item.kind !== 'checkout').length
    if (report.availableAfter === null) markIncomplete('volume')
    removal.status = result.status
    for (const record of result.worktrees) { const reason = record.removal || record.reason; removal.reasons[reason] = (removal.reasons[reason] || 0) + 1 }
    removal.ignoredBlocking = Object.fromEntries(Object.entries(removal.ignoredBlocking).sort((a, b) => b[1] - a[1]).slice(0, 50))
    if (result.cacheOnly) {
      try { auditCacheActions(report, actions.paths) }
      catch (error) { report.error = errorText(error); markIncomplete('internal') }
    }
    const acted = new Set([...result.planned, ...result.deleted.map(row => row.name), ...result.failed.map(row => row.name)])
    result.kept = [...new Map(result.kept.filter(row => !acted.has(row.name)).map(row => [row.name, row])).values()]
    // Keep the process/report size bounded while preserving totals separately.
    for (const [domain, keys] of [[result, ['worktrees', 'planned', 'deleted', 'failed', 'kept']], [removal, ['planned', 'deleted', 'failed', 'fetchErrors']]]) for (const key of keys) {
      domain[`${key}Count`] = domain[key].length
      domain[key] = domain[key].slice(0, WORKTREE_CACHES.maxReportedPaths)
    }
    if (report.availableBefore === null || report.availableAfter === null || report.error || result.status !== 'pruned' || result.failedCount || removal.failedCount || result.deferred) report.incomplete = true
    // A completed pass that deleted and planned nothing is "checked", not "pruned".
    for (const part of [result, removal]) if (part.status === 'pruned' && !part.deletedCount && !part.plannedCount && !part.failedCount) part.status = 'checked'
    try {
      if (!options?.dryRun && data && releaseLock && !report.disabled) writeRetentionReport(data, report, {
        pending: { ...report, incomplete: true, scan: { ...scanCounts, blockers: { ...scanCounts.blockers, 'report-write': 1 } } },
        latestName: 'worktree-caches-latest.json', domainTag: 'worktree-caches', extra: {
          totalBytes: report.totalBytes, thresholdBytes: report.thresholdBytes,
          attribution: result.attribution, runsStatus: result.runsStatus,
          pressure: result.pressure, merged: removal.merged, scan: scanCounts, incomplete: report.incomplete,
          ...(options.source && { source: options.source }), ...(report.stopped && { stopped: report.stopped }),
          ...(report.incomplete && (result.status !== 'skipped' || report.stopped === 'refresh') && { failures: { 'worktree-caches': 'scan-incomplete' } })
        }
      })
      if (ledger) appendLedger(data, ledger)
    } catch { markIncomplete('report-write'); log('Report write failed') }
    finally { releaseLock?.() }
    log(summaryLine(report))
  }
  return report
}
// V1 has a single EOF-delimited response. Completion V2 consumes a line
// immediately, then watches for unsolicited input between the two requests.
function ownerExchange(signal, v2) {
  let seq = 0, failed = false, active, firstAccepted = false
  const stdin = process.stdin
  function settle(value) {
    if (!value) failed = true
    const request = active
    if (!request) return
    active = undefined
    clearTimeout(request.timer)
    if (value) request.resolve(value)
    else request.reject(new Error('Ownership refresh failed'))
  }
  const fail = () => settle(null)
  function decode() {
    try {
      const { at, deadline, chunks } = active
      const line = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
      if (!line.endsWith('\n') || line.indexOf('\n') !== line.length - 1) return fail()
      const response = JSON.parse(line)
      if (v2 && (response?.seq !== seq || Object.keys(response).length !== 2)) return fail()
      const manifest = v2 ? response.manifest : response
      const now = Date.now()
      if (!Number.isSafeInteger(manifest?.generatedAt) || manifest.generatedAt < at ||
          manifest.generatedAt > now || now >= deadline || signal.aborted) return fail()
      // The caller also validates the manifest against its prior roots and timestamp.
      if (v2 && seq === 1) firstAccepted = true
      settle(manifest)
    } catch { fail() }
  }
  function receive(chunk) {
    if (!active || active.bytes + chunk.length > 16 * 1024 ** 2) return fail()
    active.bytes += chunk.length
    active.chunks.push(chunk)
    // Only the first V2 response keeps the stream open. Wait for EOF
    // on the final reply so a second frame in a later chunk cannot pass.
    if (v2 && seq === 1 && chunk.includes(10)) decode()
  }
  function end() {
    if (active && (!v2 || seq === 2)) decode()
    else fail()
  }
  signal.addEventListener('abort', fail)
  stdin.on('data', receive).once('end', end).once('error', fail)
  return {
    // A completed promise cannot reject a second time. Keep revocation
    // visible to every mutation boundary even if there is no next request.
    stopReason: () => firstAccepted && seq === 1 && failed ? 'refresh' : undefined,
    refreshOwners: timeout => new Promise((resolve, reject) => {
      const at = Date.now(), ms = Math.min(timeout, 90_000)
      if (failed || active || signal.aborted || ms <= 0 || seq >= (v2 ? 2 : 1)) {
        fail()
        return reject(new Error('Ownership refresh unavailable'))
      }
      active = { resolve, reject, at, deadline: at + ms, timer: setTimeout(fail, ms), bytes: 0, chunks: [] }
      seq++
      process.stdout.write(v2 ? `ATELIER_REFRESH_OWNERS_V2 ${seq}\n` : 'ATELIER_REFRESH_OWNERS_V1\n')
    }),
    close() {
      fail()
      signal.removeEventListener('abort', fail)
      stdin.off('data', receive).off('end', end).off('error', fail).destroy()
    }
  }
}

// Stop inspections promptly on parent loss. Mutating operations finish as
// one item and account for their bytes before the next boundary.
export function watchCleanup(parentPid, deadline) {
  const controller = new AbortController()
  const { signal } = controller
  const stopReason = () => {
    if (parentPid && process.ppid !== parentPid) controller.abort('orphaned')
    if (deadline && Date.now() >= deadline) controller.abort('deadline')
    return signal.reason
  }
  let receivedSignal = false
  const onSignal = () => {
    if (receivedSignal) process.exit(1)
    receivedSignal = true
    controller.abort('signal')
  }
  process.on('SIGTERM', onSignal).on('SIGINT', onSignal)
  // Reserve one second of the five-second shutdown window for history and lock release.
  const timer = setInterval(stopReason, 4000).unref()
  return { signal, stopReason, close() {
    clearInterval(timer)
    process.off('SIGTERM', onSignal).off('SIGINT', onSignal)
  } }
}

async function cli() {
  const args = process.argv.slice(2), seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const option = args[i]
    if (!['--owners-file', '--owners-request', '--data', '--dry-run', '--json', '--pressure-check', '--completion-refresh-v2', '--parent-pid', '--deadline', '--source', '--target-free-bytes'].includes(option) || seen.has(option)) { console.error('Invalid arguments'); process.exitCode = 1; return }
    seen.add(option)
    if (!['--json', '--pressure-check', '--completion-refresh-v2', '--dry-run'].includes(option)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { console.error('Option value required'); process.exitCode = 1; return }
      i++
    }
  }
  const request = args.indexOf('--owners-request'), file = args.indexOf('--owners-file'), data = args.indexOf('--data')
  if ((file < 0) === (request < 0) || (seen.has('--pressure-check') && (file < 0 || !seen.has('--json')))) { console.error('Owners manifest required'); process.exitCode = 1; return }
  const value = option => seen.has(option) ? args[args.indexOf(option) + 1] : undefined
  const parent = value('--parent-pid'), deadline = value('--deadline'), source = value('--source'), target = value('--target-free-bytes')
  if ([parent, deadline, target].some(v => v !== undefined && (!/^[1-9][0-9]*$/.test(v) || !Number.isSafeInteger(Number(v)))) ||
      (source !== undefined && !['daily', 'host', 'disk-check', 'completed'].includes(source))) {
    console.error('Invalid run metadata'); process.exitCode = 1; return
  }
  const completionRefreshV2 = seen.has('--completion-refresh-v2'), dryRun = seen.has('--dry-run')
  if (completionRefreshV2 && (source !== 'completed' || !seen.has('--pressure-check'))) {
    console.error('Invalid completion refresh'); process.exitCode = 1; return
  }
  const refresh = seen.has('--pressure-check') && (source === 'completed' ||
    (source === 'disk-check' || source === 'daily') && !dryRun || source === 'host' && dryRun)
  const watch = watchCleanup(Number(parent), Number(deadline))
  const exchange = refresh ? ownerExchange(watch.signal, completionRefreshV2) : null
  // The host's output pipe closes when it dies. The history file remains authoritative.
  process.stdout.on('error', error => { if (error.code !== 'EPIPE') throw error })
  try {
    const execute = promisify(execFile)
    const report = await pruneWorktreeCaches({
      data: data < 0 ? process.env.ATELIER_DATA || join(homedir(), 'Library/Application Support/atelier') : args[data + 1],
      ownersFile: value('--owners-file'), ownersRequest: value('--owners-request'), dryRun, source, completionRefreshV2,
      ...(target !== undefined && { targetFreeBytes: Number(target) })
    }, {
      stopReason: () => watch.stopReason() ?? exchange?.stopReason(),
      scan: () => scanProcesses((cmd, args, options) => execute(cmd, args, { ...options, signal: watch.signal })),
      git: (args, cwd, options) => git(args, cwd, args[0] === 'worktree' && args[1] === 'remove' ? options : { ...options, signal: watch.signal }),
      refreshOwners: exchange?.refreshOwners
    })
    console.log(seen.has('--json') ? JSON.stringify(report) : summaryLine(report))
  } finally { exchange?.close(); watch.close() }
}
function calledDirectly() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
}
// Every name in the tree needs a positive explanation, including empty directories.
// A marker identifies the generator but cannot vouch for files added alongside it.
const cacheSignature = 'Signature: 8a477f597d28d172789f06886806bc55'

const MiB = 1024 * 1024

function nextProject(project, development = false) {
  const manifest = JSON.parse(project('package.json'))
  const lock = JSON.parse(project('package-lock.json'))
  const spec = manifest.dependencies?.next
  const installed = lock.packages?.['node_modules/next']
  if (![2, 3].includes(lock.lockfileVersion) || typeof spec !== 'string' ||
      lock.packages?.['']?.dependencies?.next !== spec || installed?.link || typeof installed?.version !== 'string') return false
  // Accept stable Next releases with a matching pin, caret or tilde range.
  const version = /^([1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
  const floor = version.exec(spec.replace(/^[~^]/, '')), actual = version.exec(installed.version)
  if (!floor || !actual || floor[1] !== actual[1]) return false
  if (actual[0] !== floor[0]) {
    if (!/^[~^]/.test(spec) || (spec[0] === '~' && floor[2] !== actual[2])) return false
    if (Number(actual[2]) < Number(floor[2]) || (actual[2] === floor[2] && Number(actual[3]) < Number(floor[3]))) return false
  }
  if (development) return typeof manifest.scripts?.dev === 'string' && manifest.scripts.dev.trim() === 'next dev'
  // Build scripts can set environment variables before invoking Next.
  const build = manifest.scripts?.build
  return typeof build === 'string' && scriptCommands(build.replace(/\$[A-Z_][A-Z_0-9]*/g, 'ENV'))
    .some(([tool, command, ...args]) => tool === 'next' && command === 'build' && args.every(arg => arg === '--webpack'))
}

function proveCache(root, name, entries, tracked, current, guardIntact, proofState = {}) {
  const target = join(root, name)
  const development = /^\.next\/cache\/webpack\/(client|server|edge-server)-development$/.test(name)
  const webpack = development || /^\.next\/cache\/webpack\/(client|server|edge-server)-production$/.test(name)
  let remaining = 4096 * MiB
  const invalid = new Error('Unproven cache')
  function requireProof(ok) { if (!ok) throw invalid }
  function checkSecrets(buffer) {
    if (sentinels.some(value => buffer.includes(value))) {
      proofState.detail = 'hard-protected'
      throw invalid
    }
  }
  function verifyFile(fd, expected) {
    const stat = proofStat(fd, { bigint: true })
    requireProof(stat.isFile())
    if (expected) requireProof(stat.dev === expected.dev && stat.ino === expected.ino && stat.mode === expected.mode &&
      stat.nlink === expected.nlink && stat.size === BigInt(expected.size) &&
      stat.mtimeNs === expected.mtimeNs && stat.ctimeNs === expected.ctimeNs)
    return Number(stat.size)
  }
  function withFile(path, expected, consume) {
    requireProof(realpathSync(dirname(path)) === dirname(path))
    const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
    try {
      const value = consume(fd, verifyFile(fd, expected))
      if (expected) verifyFile(fd, expected)
      return value
    } finally { closeProof(fd) }
  }
  function fill(fd, buffer, position) {
    requireProof((remaining -= buffer.length) >= 0)
    for (let offset = 0; offset < buffer.length;) {
      if (webpack) requireProof(current())
      const bytes = readProof(fd, buffer, offset, Math.min(MiB, buffer.length - offset), position + offset)
      requireProof(bytes > 0)
      offset += bytes
    }
    if (webpack) requireProof(current())
    return buffer
  }
  // A packaged file is compared with its wheel's RECORD hash right after the
  // read, so it holds the published bytes. Published code may contain key
  // header strings (for example a parser for them) without holding a secret.
  function read(path, limit = 16 * MiB, packaged = false) {
    const expected = name === '.venv' ? entries.get(relative(target, path))
      : webpack || basename(name) === '__pycache__' ? lstatSync(path, { bigint: true }) : null
    return withFile(path, expected, (fd, size) => {
      requireProof(size <= limit && size <= remaining)
      const value = fill(fd, Buffer.alloc(size), 0)
      if (!packaged) checkSecrets(value)
      return value
    })
  }
  function readRange(file, position, length) {
    return withFile(join(target, file), accept(file), (fd, size) => {
      requireProof(length <= MiB && position + length <= size)
      return fill(fd, Buffer.alloc(length), position)
    })
  }
  function scanFile(file) {
    withFile(join(target, file), accept(file), (fd, size) => {
      requireProof(size <= remaining)
      const buffer = Buffer.alloc(Math.min(size, MiB) + overlap)
      let carry = 0
      for (let position = 0; position < size;) {
        const length = Math.min(MiB, size - position)
        fill(fd, buffer.subarray(carry, carry + length), position)
        const chunk = buffer.subarray(0, carry + length)
        checkSecrets(chunk)
        carry = Math.min(overlap, chunk.length)
        chunk.copy(buffer, 0, chunk.length - carry)
        position += length
      }
    })
  }
  function stillCurrent() {
    if (!current()) throw Object.assign(new Error('Cache proof expired'), { reason: 'changed-during-check' })
    return true
  }
  function* open(file) {
    const path = join(target, file), expected = accept(file)
    requireProof(stillCurrent() && guardIntact() && expected.nlink === 1n && realpathSync(dirname(path)) === dirname(path))
    const fd = openProof(path, proofFlags.O_RDONLY | proofFlags.O_NOFOLLOW | proofFlags.O_NONBLOCK)
    try {
      const size = verifyFile(fd, expected)
      for (let position = 0; position < size;) {
        stillCurrent()
        const chunk = fill(fd, Buffer.alloc(Math.min(MiB, size - position)), position)
        position += chunk.length
        yield chunk
      }
      verifyFile(fd, expected)
      requireProof(stillCurrent() && guardIntact())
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
  function content(path, limit, packaged) {
    accept(path)
    return read(join(target, path), limit, packaged)
  }
  function text(path) { return content(path).toString() }
  try {
    for (const key of entries.keys()) requireProof(!key.includes('\uFFFD'))
    const proof = { target, root, tracked, entries, known, accept, content, text, read, project, requireProof }
    if (basename(name) === '__pycache__') {
      proofState.detail = 'source-mismatch'
      return provePycache(proof, proofState, current).catch(rejectPack)
    }
    if (name === 'node_modules' || name === '.venv') {
      const locked = name === 'node_modules'
        ? tracked.has('package-lock.json') && entries.has('.package-lock.json')
        : tracked.has('uv.lock')
      proofState.detail = locked ? 'package-mismatch' : 'missing-lock'
      requireProof(locked)
    }
    if (name === 'node_modules') proveNpm(proof)
    else if (name === '.venv') {
      proof.venv = proveUv(proof)
      if (known.size !== entries.size) return provePycache(proof, proofState, current, true).catch(rejectPack)
    } else if (name === '.mypy_cache') proveMypy(proof)
    else if (webpack) {
      requireProof(nextProject(project, development))
      if (development) return proveDevelopmentPacks({ entries, open, current: stillCurrent, requireProof, budget: remaining })
        .then(() => known.size === entries.size, rejectPack)
      proveWebpackPacks({ entries, readRange, scanFile, requireProof })
    } else return false
    return known.size === entries.size
  } catch (error) {
    return rejectPack(error)
  }
  function rejectPack(error) {
    if (development && error === invalid) stillCurrent()
    if (error?.code === 'EPERM' || error?.code === 'EACCES') {
      proofState.detail = 'access-denied'
      return false
    }
    if (error === invalid || error instanceof SyntaxError || error instanceof TypeError || error?.code === 'ENOENT' || error?.code === 'ELOOP' || error?.code?.startsWith('Z_')) return false
    throw error
  }
}


// Compare entire files regenerated from clean Git sources or verified wheel files.
// Never unmarshal a cache, import a project module, or execute its source.
export function pycacheQuery() {
  return ['-I', '-S', '-B', '-c', `
import base64, importlib.util, json, sys
from importlib._bootstrap_external import _code_to_timestamp_pyc, _code_to_hash_pyc
def matches(row):
    tag, optimize, absolute, relative, mtime, source, data = row
    if tag != sys.implementation.cache_tag:
        return False
    source, data = base64.b64decode(source), base64.b64decode(data)
    flags = int.from_bytes(data[4:8], 'little')
    if flags not in (0, 1, 3) or data[:4] != importlib.util.MAGIC_NUMBER:
        return False
    for filename in (absolute, relative):
        code = compile(source, filename, 'exec', dont_inherit=True, optimize=optimize)
        if flags == 0:
            expected = _code_to_timestamp_pyc(code, mtime, len(source))
        else:
            expected = _code_to_hash_pyc(code, importlib.util.source_hash(source), flags == 3)
        if data == expected:
            return True
    return False
try:
    matched = all(map(matches, json.load(sys.stdin.buffer)))
except (SyntaxError, ValueError, TypeError, OverflowError):
    matched = False
print('match' if matched else 'mismatch', sys.implementation.cache_tag)
`]
}

// Python installations a virtualenv may point at: uv's managed Pythons,
// Homebrew, the python.org framework and Apple's developer tools. A venv's
// pyvenv.cfg and bin/python are written inside the checkout, so they can name
// any file, including an executable in another checkout. Only these places
// are installations; anything else is never run.
export function interpreterRoots(env = process.env) {
  // uv resolves its directories from $HOME, like this does.
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir()
  const data = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(home, '.local/share')
  const uv = env.UV_PYTHON_INSTALL_DIR && isAbsolute(env.UV_PYTHON_INSTALL_DIR) ? env.UV_PYTHON_INSTALL_DIR : join(data, 'uv/python')
  const roots = [uv, '/opt/homebrew/Cellar', '/usr/local/Cellar', '/Library/Frameworks/Python.framework/Versions',
    '/Library/Developer/CommandLineTools', '/Applications/Xcode.app/Contents/Developer', '/usr/bin']
  return roots.flatMap(root => { try { return [realpathSync(root)] } catch { return [] } })
}

// Run an interpreter only if it resolves into a known Python installation
// outside the checkout and only its owner or root can change it. Returns its
// resolved path, or null when that cannot be confirmed.
function trustedInterpreter(path, root) {
  return trustedProgram(path, interpreterRoots(), real => !protectedInside(real, root))
}

// Exact recompilation inside a virtualenv's own interpreter. Files are opened
// without following links and must match the stamps the guard recorded. The
// whole file must equal the recompiled module: header, code and length.
const venvPycachePrelude = `
import ast, copy, importlib.util, io, json, marshal, os, stat, sys, types
from importlib._bootstrap_external import _code_to_timestamp_pyc, _code_to_hash_pyc
def load(path, expected):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or [str(info.st_dev), str(info.st_ino), str(info.st_size), str(info.st_mtime_ns)] != expected:
            raise ValueError
        chunks, size = [], 0
        while size < info.st_size:
            chunk = os.read(fd, info.st_size - size)
            if not chunk:
                raise ValueError
            chunks.append(chunk)
            size += len(chunk)
        return b''.join(chunks), info
    finally:
        os.close(fd)
def same(a, b):
    return type(a) is type(b) and a == b and (not isinstance(a, types.CodeType) or (
        a.co_filename == b.co_filename and a.co_qualname == b.co_qualname and
        all(map(same, a.co_consts, b.co_consts))))
# A frozenset constant is written in hash-seed order and reference flags
# depend on refcounts, so equal code can differ in bytes. Code equality
# compares instructions, constants and names; the filename and qualified name
# are checked on every level. Nothing may follow the code object.
def equal(data, header, code):
    if data[:16] != header:
        return False
    stream = io.BytesIO(data)
    stream.seek(16)
    loaded = marshal.load(stream)
    return stream.tell() == len(data) and same(loaded, code)
def timestamp(info, source):
    return importlib.util.MAGIC_NUMBER + bytes(4) + (int(info.st_mtime) & 0xFFFFFFFF).to_bytes(4, 'little') + (len(source) & 0xFFFFFFFF).to_bytes(4, 'little')
def read(row):
    tag, source_path, cache_path, source_stamp, cache_stamp = row
    if tag != sys.implementation.cache_tag:
        raise ValueError
    source, info = load(source_path, source_stamp)
    return source, info, load(cache_path, cache_stamp)[0]
`

export function venvPycacheQuery() {
  return ['-I', '-S', '-B', '-c', venvPycachePrelude + `
def matches(row):
    optimize, source_path = row[1], row[2]
    source, info, data = read([row[0], *row[2:]])
    flags = int.from_bytes(data[4:8], 'little')
    if data[:4] != importlib.util.MAGIC_NUMBER or flags not in (0, 1, 3):
        return False
    code = compile(source, source_path, 'exec', dont_inherit=True, optimize=optimize)
    if flags == 0:
        expected = _code_to_timestamp_pyc(code, int(info.st_mtime), len(source))
    else:
        expected = _code_to_hash_pyc(code, importlib.util.source_hash(source), flags == 3)
    return data == expected or equal(data, expected[:16], code)
try:
    print('match' if all(map(matches, json.load(sys.stdin.buffer))) else 'mismatch')
except (SyntaxError, ValueError, TypeError, OverflowError, OSError, EOFError, RecursionError):
    print('mismatch')
`]
}

// Import-hook bytecode is the hook's transform of the source, so only the
// hook can regenerate it. This imports that hook only from VERIFIER, the
// separate store hookVerifier installed; the venv's site-packages is never on
// the path. SITE only names modules and bounds the sources. Call it only under
// hookSandbox. Every candidate transform is compared with the whole file.
export function venvHookQuery(site, verifier) {
  return ['-I', '-S', '-B', '-c', venvPycachePrelude + `
SITE = ${JSON.stringify(site)}
VERIFIER = ${JSON.stringify(verifier)}
sys.path.insert(0, VERIFIER)
def loaded(module):
    if not os.path.realpath(module.__file__).startswith(os.path.realpath(VERIFIER) + os.sep):
        raise ValueError
def pytest(source, path):
    import _pytest.assertion.rewrite
    loaded(_pytest.assertion.rewrite)
    from _pytest.assertion.rewrite import rewrite_asserts
    tree = ast.parse(source, filename=path)
    rewrite_asserts(tree, source, path, None)
    yield compile(tree, path, 'exec', dont_inherit=True)
# beartype's loader compiles modules without a registered configuration
# unchanged, and others through its transformer, which names the module.
def beartype(source, path):
    yield compile(source, path, 'exec', dont_inherit=True, optimize=-1)
    import beartype.claw._ast.clawastmain
    loaded(beartype.claw._ast.clawastmain)
    from beartype import BeartypeConf
    from beartype.claw._ast.clawastmain import BeartypeNodeTransformer
    module = os.path.relpath(path, SITE)[:-3].replace(os.sep, '.')
    if module.endswith('.__init__'):
        module = module[:-9]
    tree = compile(importlib.util.decode_source(source), path, 'exec', ast.PyCF_ONLY_AST, dont_inherit=True, optimize=-1)
    for conf in (BeartypeConf(), BeartypeConf(violation_type=UserWarning)):
        transformed = BeartypeNodeTransformer(module_name=module, conf=conf).visit(copy.deepcopy(tree))
        yield compile(transformed, path, 'exec', dont_inherit=True, optimize=-1)
def matches(row):
    hook, source_path = row[1], row[2]
    if not source_path.startswith(SITE + os.sep):
        return False
    source, info, data = read([row[0], *row[2:]])
    header = timestamp(info, source)
    return any(equal(data, header, code) for code in {'pytest': pytest, 'beartype': beartype}[hook](source, source_path))
try:
    print('match' if all(map(matches, json.load(sys.stdin.buffer))) else 'mismatch')
except BaseException:
    print('mismatch')
`]
}

// A sandbox for running a hook package against a venv's sources: no network,
// no file writes, no new processes. It can only answer match or mismatch.
export function hookSandbox(interpreter) {
  if (/["\\]/.test(interpreter)) return null
  return ['-p', '(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)(deny process-exec)' +
    '(allow process-exec (literal "' + interpreter + '"))', interpreter]
}

// Import hooks write transformed bytecode beside normal bytecode under their
// own name: pytest's assertion rewrite (name.cpython-312-pytest-9.0.2.pyc)
// and beartype's claw (name.cpython-312.opt-beartype0v22v9.pyc). The name
// carries the writer's version, so it maps to one installed distribution.
function importHookCache(name) {
  let match = /^([^/]+)\.(cpython-3\d+)-pytest-([-\w.+!]+)\.pyc$/.exec(name)
  if (match) return { match, hook: 'pytest', name: 'pytest', version: match[3], distribution: 'pytest@' + match[3] }
  match = /^([^/]+)\.(cpython-3\d+)\.opt-beartype(\d+(?:v\d+)+)\.pyc$/.exec(name)
  const version = match?.[3].replaceAll('v', '.')
  if (match) return { match, hook: 'beartype', name: 'beartype', version, distribution: 'beartype@' + version }
  return null
}

async function provePycache(proof, state, current, virtualenv = false) {
  const { root, target, entries, tracked, known, accept, read, content, requireProof } = proof
  const budget = state.pycache
  requireProof(entries.size > 1 && budget && budget.count < WORKTREE_CACHES.maxPressureTargets && current())
  const index = new Map()
  if (!virtualenv) {
    for (const line of nulFields(await state.git(['ls-files', '--stage', '-z'], root))) {
      const match = /^100(?:644|755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/s.exec(line)
      if (match) index.set(match[2], match[1])
    }
  }
  const rows = [], hooks = new Map(), sources = new Map(), tags = new Set()
  let hookRows = 0
  let available = 16 * MiB - 2
  const stamp = stat => [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
  const fileStamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs].map(String)
  for (const key of entries.keys()) {
    if (known.has(key) || (virtualenv && !key.endsWith('.pyc'))) continue
    const cache = dirname(join(target, key))
    const rewrite = virtualenv ? importHookCache(basename(key)) : null
    const match = rewrite?.match || bytecodeName(basename(key))
    requireProof((virtualenv ? basename(cache) === '__pycache__' : cache === target) &&
      match && current() && accept(key).nlink === 1n)
    const source = join(dirname(cache), match[1] + '.py')
    const file = relative(root, source)
    let stat, bytes
    if (virtualenv) {
      // The guard covers both files here. Only use sources authenticated by
      // proveUv, never other loose files found alongside the bytecode. The
      // venv's interpreter reads both files itself and checks these stamps.
      const name = relative(target, source)
      stat = entries.get(name)
      requireProof(known.has(name) && stat?.type === 'file' && stat.nlink === 1n)
      // Only the installed hook package writes these modules, and only that
      // package can regenerate them. They also get a secret scan.
      if (rewrite) requireProof(proof.venv.installed.has(rewrite.distribution) && content(key, available))
      const row = JSON.stringify([match[2], rewrite ? rewrite.hook : Number(match[3] || 0), source, join(target, key), fileStamp(stat), fileStamp(entries.get(key))])
      available -= Buffer.byteLength(row) + (rows.length + hookRows ? 1 : 0)
      requireProof(available >= 0)
      if (rewrite) {
        const release = rewrite.distribution + '@' + match[2]
        if (!hooks.has(release)) hooks.set(release, { ...rewrite, tag: match[2], rows: [] })
        hooks.get(release).rows.push(row)
        hookRows++
      } else rows.push(row)
      continue
    } else {
      const oid = index.get(file)
      requireProof(oid && tracked.has(file) && realpathSync(source) === source)
      stat = lstatSync(source, { bigint: true })
      requireProof(stat.isFile() && stat.nlink === 1n && stat.dev === entries.get('').dev && stat.mtimeNs >= 0n)
      bytes = read(source, available)
      requireProof(gitBlobId(bytes, oid.length) === oid)
      sources.set(join(target, key), { source, expected: stamp(stat) })
    }
    tags.add(match[2])
    const row = JSON.stringify([match[2], Number(match[3] || 0), source, file, Number(stat.mtimeNs / 1000000000n),
      bytes.toString('base64'), content(key, available).toString('base64')])
    available -= Buffer.byteLength(row) + (rows.length ? 1 : 0)
    requireProof(available >= 0)
    rows.push(row)
  }
  requireProof(rows.length + hookRows && known.size === entries.size)
  if (!virtualenv) {
    const same = ({ source, expected }) => stamp(lstatSync(source, { bigint: true })) === expected
    state.sourceIntact = path => {
      try {
        if (path) return same(sources.get(path))
        for (const item of sources.values()) if (!same(item)) return false
        return true
      } catch { return false }
    }
  }
  requireProof(current() && state.sourceIntact?.() !== false)
  state.detail = 'verifier-unavailable'
  // A virtualenv has thousands of modules; each is compiled once.
  const deadline = performance.now() + (virtualenv ? 60_000 : 5000)
  const run = (tool, args, input, raw = false) => {
    const timeout = Math.floor(Math.min(deadline - performance.now(), budget.deadline - budget.now()))
    requireProof(current() && timeout > 0)
    const output = queryCache(tool, args, { input, timeout, cwd: '/', env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8',
      killSignal: 'SIGKILL', maxBuffer: 4096, stdio: ['pipe', 'pipe', 'pipe'] })
    return raw ? output : output.trim()
  }
  try {
    let result
    if (virtualenv) {
      // Bytecode carries its interpreter's magic number, so only the venv's
      // own Python can regenerate it. proveUv tied bin/python to that file.
      const interpreter = trustedInterpreter(proof.venv.interpreter, root)
      requireProof(interpreter)
      budget.count++
      result = rows.length ? run(interpreter, venvPycacheQuery(), '[' + rows.join(',') + ']') : 'match'
      // Hook bytecode needs the exact hook release. The venv's copy is code
      // from the checkout, so the release comes from the separate verifier
      // store; it runs sandboxed and decides only its own rows.
      if (result === 'match' && hooks.size) {
        const sandbox = process.platform === 'darwin' && hookSandbox(interpreter)
        requireProof(sandbox && lexicalExists('/usr/bin/sandbox-exec'))
        const install = (tool, args) => {
          const timeout = Math.floor(Math.min(deadline - performance.now(), budget.deadline - budget.now()))
          requireProof(current() && timeout > 0)
          queryCache(tool, args, { timeout, cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: homedir(), UV_PYTHON_DOWNLOADS: 'never' },
            killSignal: 'SIGKILL', stdio: 'ignore' })
        }
        for (const { name, version, tag, rows: group } of hooks.values()) {
          const verifier = hookVerifier({ ...state.verifiers, tag, distribution: name, version, interpreter, install })
          requireProof(verifier)
          result = run('/usr/bin/sandbox-exec', [...sandbox, ...venvHookQuery(join(target, proof.venv.site), verifier)], '[' + group.join(',') + ']')
          if (result !== 'match') break
        }
      }
    } else {
      // Darwin's /usr/bin/python3 stub may open an installer with no selected tools.
      if (process.platform === 'darwin') {
        const developer = run('/usr/bin/xcode-select', ['-p'])
        requireProof(isAbsolute(developer) && lexicalExists(join(developer, 'usr/bin/python3')))
      }
      budget.count++
      const output = run('/usr/bin/python3', pycacheQuery(), '[' + rows.join(',') + ']', true)
      const response = /^(match|mismatch) (cpython-3\d+)\n?$/.exec(output)
      if (!response) return false
      const [, verdict, tag] = response
      if (budget.systemTag && budget.systemTag !== tag) {
        delete budget.systemTag
        budget.systemTagDisabled = true
      } else if (!budget.systemTagDisabled) budget.systemTag = tag
      if (verdict === 'match' && (tags.size !== 1 || !tags.has(tag))) return false
      result = verdict
    }
    if (result === 'mismatch') state.detail = 'source-mismatch'
    return result === 'match' && current() && state.sourceIntact?.() !== false
  } catch (error) {
    if (error?.code === 'EPERM' || error?.code === 'EACCES') state.detail = 'access-denied'
    return false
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

function proveUv({ target, entries, project, accept, content, text, requireProof }) {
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
  const normalize = value => value.toLowerCase().replace(/[-_.]+/g, '-')
  // uv writes the project name as given, or the checkout's directory name
  // when it has none of its own. Names compare as normalized package names.
  const promptLine = /^prompt = (.+)$/m.exec(config)?.[1]
  requireProof(prompt && promptLine && [prompt, basename(dirname(target))].some(name => normalize(name) === normalize(promptLine)))
  const fields = { target, prompt: promptLine, site }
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
  const packages = new Set()
  let rootEditable = false
  for (const block of lock.split(/^\[\[package\]\]$/m).slice(1)) {
    const match = /^\s*name = "([-\w.]+)"\nversion = "([-\w.+!]+)"\nsource = \{ (registry|path|url|git|editable) = ("[^"]*")?/u.exec(block)
    // An editable source is only accepted for the checkout's own project.
    if (match?.[3] === 'editable' && (match[4] !== '"."' || normalize(match[1]) !== normalize(prompt))) continue
    if (match?.[3] === 'editable') rootEditable = true
    if (match) packages.add(normalize(match[1]) + '@' + match[2])
  }
  const installed = new Set()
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
      requireProof(hash && /^\d+$/.test(size))
      // A listed file that is gone (a removed console script) leaves nothing to delete.
      if (!entries.has(file)) continue
      requireProof(Number(size) === entries.get(file)?.size)
      const bytes = content(file, 256 * MiB, true)
      requireProof(proofHash(hash[1]).update(bytes).digest('base64url') === hash[2])
      // Only the checkout's own project may be installed editable. uv sync
      // rebuilds that link from the checkout; it never points elsewhere.
      const editable = rootEditable && normalize(name) === normalize(prompt)
      const checkout = dirname(target)
      if (file.endsWith('/direct_url.json')) {
        const direct = JSON.parse(bytes)
        requireProof(!direct.dir_info?.editable || editable && direct.url === cacheURL(checkout).href)
      }
      if (basename(file).startsWith('__editable__')) {
        requireProof(editable && dirname(file) === site && file.endsWith('.pth'))
        requireProof(bytes.toString('utf8').trim().split(/\r?\n/).every(line => line === checkout || line.startsWith(checkout + '/')))
      }
    }
    for (const required of [key, info + '/METADATA', info + '/INSTALLER', info + '/WHEEL']) requireProof(listed.has(required))
    installed.add(normalize(name) + '@' + packageVersion)
    distributions++
  }
  requireProof(distributions)
  return { interpreter, installed, site }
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
