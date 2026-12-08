#!/usr/bin/env node
import { buildWorktreeOwnersManifest } from './worktree-owners.mjs'
import { acquireCleanupLock } from './worktree-lock.mjs'
import { execFile } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, realpathSync, statfsSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { errorText, inside, inUse, lexicalExists, removeEntry, scanProcesses, summaryLine, writeRetentionReport } from './retention-primitives.mjs'

export const WORKTREE_CACHES = Object.freeze({ finishedIdleMs: 24 * 3600_000, unownedIdleMs: 48 * 3600_000, manifestMaxAgeMs: 10 * 60_000, runBudgetMs: 15 * 60_000, scanMaxAgeMs: 60_000, maxWorktrees: 1000, maxWalkEntries: 300_000, maxWalkDepth: 32, maxReportedPaths: 10_000, removeIdleMs: 7 * 24 * 3600_000, fetchTimeoutMs: 120_000 })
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
function ancestorIdentities(path) {
  const identities = new Set()
  // Resolve the deepest existing ownership ancestor before ascending. A missing
  // child below a symlinked owner root must still identify the real worktree.
  let current = resolve(path)
  for (;;) {
    try { current = realpathSync(current); break } catch (error) { if (!missing(error)) throw error }
    current = dirname(current)
  }
  for (;; current = dirname(current)) {
    identities.add(identity(current))
    if (current === dirname(current)) return identities
  }
}
function worktreeInUse(entry, scan) {
  return inUse({ path: protectionKey(entry.path), typedPath: protectionKey(entry.typedPath) }, scan)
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
  if (!value || value.version !== 1 || !Number.isFinite(value.generatedAt) || ![value.home, value.dataDir, value.stableCheckout].every(absolute) || !Array.isArray(value.repositories) || !value.repositories.every(absolute) || !Array.isArray(value.owned) || !value.owned.every(owner => owner && absolute(owner.path) && ['active', 'finished'].includes(owner.state) && (owner.finishedAt === null || Number.isFinite(owner.finishedAt)) && (owner.state !== 'finished' || Number.isFinite(owner.finishedAt)) && Array.isArray(owner.taskIds) && owner.taskIds.every(id => typeof id === 'string'))
    || (value.extraExcludedRoots !== undefined && (!Array.isArray(value.extraExcludedRoots) || !value.extraExcludedRoots.every(absolute)))) return 'owners-invalid'
  if (now - value.generatedAt > WORKTREE_CACHES.manifestMaxAgeMs || value.generatedAt > now) return 'owners-stale'
  return null
}
function git(args, cwd, { timeout = 30000 } = {}) {
  return new Promise((accept, reject) => {
    execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }, timeout, maxBuffer: 64 * 1024 ** 2 }, (error, stdout) => {
      if (error) reject(error)
      else accept(stdout)
    })
  })
}
function porcelain(stdout) {
  const records = []; let current
  for (const field of stdout.split('\0')) {
    if (!field) { current = undefined; continue }
    if (field.startsWith('worktree ')) { current = { path: field.slice(9) }; records.push(current) }
    else if (current) current[field.split(' ')[0]] = true
  }
  return records
}
async function discover(manifest, deps) {
  const candidates = new Map(), main = new Set(), repos = new Map(), discoveryErrors = [], failedRoots = []
  const add = (typedPath, source, locked = false) => {
    if (!lexicalExists(typedPath)) return
    const path = canonical(typedPath), key = identity(path)
    const prior = candidates.get(key)
    if (prior) { prior.sources.add(source); prior.locked ||= locked }
    else candidates.set(key, { path, typedPath, key, sources: new Set([source]), locked })
  }
  for (const root of manifest.repositories) {
    if (!lexicalExists(root) || !realDir(lstatSync(canonical(root)))) continue
    main.add(identity(canonical(root)))
    if (lexicalExists(join(root, '.git'))) repos.set(identity(canonical(root)), canonical(root))
    for (const child of readdirSync(root)) {
      const path = join(root, child)
      if (realDir(lstatSync(path)) && lexicalExists(join(path, '.git'))) repos.set(identity(canonical(path)), canonical(path))
    }
  }
  for (const repo of repos.values()) {
    main.add(identity(repo))
    try {
      const records = porcelain(await deps.git(['worktree', 'list', '--porcelain', '-z'], repo))
      if (!records.length || !absolute(records[0].path)) throw new Error('Unknown git worktree registration')
      main.add(identity(canonical(records[0].path)))
      for (const record of records.slice(1)) if (!record.bare && !record.prunable && absolute(record.path)) add(record.path, 'registered', !!record.locked)
    } catch (error) {
      // One stale project checkout must not disable cleanup of every other
      // project. Its subtree stays protected; independently discovered linked
      // worktrees must still pass their own metadata and git guards.
      failedRoots.push(repo); discoveryErrors.push({ name: repo, error: errorText(error) })
    }
  }
  const roots = new Set([join(manifest.home, 'atelier-worktrees'), join(manifest.home, 'worktrees'), join(manifest.home, 'atelier-work')])
  for (const repo of repos.values()) { roots.add(join(repo, '.worktrees')); roots.add(join(dirname(repo), `${basename(repo)}-worktrees`)) }
  const atelierWork = join(manifest.home, 'atelier-work')
  if (lexicalExists(atelierWork) && realDir(lstatSync(atelierWork))) for (const child of readdirSync(atelierWork)) {
    const path = join(atelierWork, child)
    if (realDir(lstatSync(path)) && main.has(identity(canonical(path)))) roots.add(path)
  }
  for (const root of roots) {
    if (!lexicalExists(root)) continue
    const resolved = canonical(root)
    if (!realDir(lstatSync(resolved))) continue
    for (const child of readdirSync(resolved)) {
      const path = join(resolved, child), dotgit = join(path, '.git')
      if (realDir(lstatSync(path)) && lexicalExists(dotgit) && lstatSync(dotgit).isFile()) add(path, 'root')
    }
  }
  for (const owner of manifest.owned) if (lexicalExists(join(owner.path, '.git'))) add(owner.path, 'owned')
  return { candidates: [...candidates.values()].sort((a, b) => a.path.localeCompare(b.path)), main, discoveryErrors, failedRoots }
}
function walkWorktree(path) {
  let count = 0, activityAt = 0, nested = false
  const targets = [], fileTargets = new Set(), observe = stat => { if (stat.isFile() || stat.isSymbolicLink()) activityAt = Math.max(activityAt, stat.mtimeMs) }
  const limit = () => { if (++count > WORKTREE_CACHES.maxWalkEntries) throw Object.assign(new Error('Walk limit'), { reason: 'walk-limit' }) }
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
  const dotgit = join(path, '.git')
  if (lexicalExists(dotgit)) {
    const stat = lstatSync(dotgit)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Not a linked worktree')
    const match = /^gitdir: (.+)$/.exec(readFileSync(dotgit, 'utf8').trim())
    if (!match) throw new Error('Invalid git pointer')
    const admin = resolve(path, match[1])
    // These metadata paths are expressly resolved for activity, never deletion.
    for (const name of ['HEAD', 'index', 'logs/HEAD']) if (lexicalExists(join(admin, name))) observe(lstatSync(join(admin, name)))
    if (lexicalExists(join(admin, 'locked'))) throw Object.assign(new Error('Locked worktree'), { reason: 'git-locked' })
  }
  return { targets, fileTargets, activityAt, nested }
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
async function linkedRepository(path, deps) {
  const [common, gitDir] = (await deps.git(['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'], path)).trim().split('\n')
  return [common, gitDir].every(absolute) && canonical(common) !== canonical(gitDir) ? { common: canonical(common) } : { reason: 'not-linked' }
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

/** Never throws. A failed inspection keeps the worktree; a failed delete keeps
 * the remaining entry and lets subsequent directories continue. */
export async function pruneWorktreeCaches(options, injected = {}) {
  const result = { status: 'skipped', worktrees: [], planned: [], deleted: [], failed: [], kept: [], deferred: 0 }
  // Whole worktrees that Git proves reconstructible from their remote.
  const removal = { status: 'skipped', planned: [], deleted: [], failed: [], reasons: {}, ignoredBlocking: {}, fetchErrors: [] }
  const report = { at: new Date().toISOString(), dryRun: !!options?.dryRun, availableBefore: 0, availableAfter: 0, freedBytes: 0, domains: { 'worktree-caches': result, 'worktree-removal': removal } }
  const deps = { now: Date.now, scan: scanProcesses, git, statfs: statfsSync, removeEntry, inspectTarget, ...injected }
  const log = line => { try { (injected.log || (line => console.error(`[artifact-retention] worktree-caches: ${line}`)))(line) } catch {} }
  let data, releaseLock
  try {
    data = realpathSync(options.data)
    const started = deps.now(); report.at = new Date(started).toISOString()
    if (['disabled', 'worktree-caches.disabled'].some(name => lexicalExists(join(data, 'artifact-retention', name)))) { report.disabled = true; return report }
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
    } catch { result.reason = 'owners-invalid'; return report }
    const invalid = validateManifest(manifest, started)
    if (invalid) { result.reason = invalid; return report }
    if (identity(canonical(manifest.dataDir)) !== identity(data)) { result.reason = 'owners-invalid'; return report }
    const available = () => { const stat = deps.statfs(data); return Number(stat.bavail) * Number(stat.bsize) }
    report.availableBefore = available()
    report.availableAfter = report.availableBefore
    const excludedRoots = [join(manifest.home, 'atelier'), manifest.stableCheckout, manifest.dataDir, join(manifest.home, 'Documents/Codex'), join(manifest.home, 'Library'), ...(manifest.extraExcludedRoots ?? [])].map(canonical)
    const { candidates, main, discoveryErrors, failedRoots } = await discover(manifest, deps)
    result.discoveryErrors = discoveryErrors
    for (const failure of discoveryErrors) log(`discovery skipped ${failure.name}: ${failure.error}`)
    const excluded = entry => entry.path === '/' || entry.key === identity(canonical(manifest.home)) || main.has(entry.key) || excludedRoots.some(root => protectedInside(entry.path, root))
    const ownersExpired = () => {
      const now = deps.now()
      if (now - manifest.generatedAt <= WORKTREE_CACHES.manifestMaxAgeMs && now >= manifest.generatedAt) return false
      result.status = 'skipped'; result.reason = 'owners-stale'
      return true
    }
    const owners = manifest.owned.map(owner => ({ ...owner, ancestors: ancestorIdentities(canonical(owner.path)) }))
    let scan, scannedAt
    const refreshScan = async () => {
      const value = await deps.scan()
      if (!value || ![value.commands, value.openPaths].every(list => Array.isArray(list) && list.every(path => typeof path === 'string'))) throw new Error('Invalid process scan')
      scan = { openPaths: value.openPaths.map(protectionKey), commands: value.commands.map(protectionKey) }; scannedAt = deps.now()
    }
    try { await refreshScan() } catch { result.reason = 'process-scan-failed'; return report }
    result.status = 'pruned'
    let processed = 0
    const repositories = new Map()
    worktrees: for (let index = 0; index < candidates.length; index++) {
      if (ownersExpired()) { result.deferred += candidates.length - index; break }
      const entry = candidates[index]
      const owning = owners.filter(owner => owner.ancestors.has(entry.key))
      const record = { path: entry.path, owner: owning.some(owner => owner.state === 'active') ? 'active' : owning.length ? 'finished' : 'unowned', taskIds: [...new Set(owning.flatMap(owner => owner.taskIds))], activityAt: 0, decision: 'kept', reason: '' }
      result.worktrees.push(record)
      if (excluded(entry)) { record.reason = 'excluded'; continue }
      if (entry.locked) { record.reason = 'git-locked'; continue }
      if (failedRoots.some(root => protectedInside(entry.path, root))) { record.reason = 'git-check-failed'; continue }
      if (processed >= WORKTREE_CACHES.maxWorktrees || deps.now() - started >= WORKTREE_CACHES.runBudgetMs) { record.reason = 'deferred'; result.deferred++; continue }
      processed++
      if (owning.some(owner => owner.state === 'active')) { record.reason = 'task-active'; continue }
      let walked
      try { walked = walkWorktree(entry.path); record.activityAt = walked.activityAt } catch (error) { record.reason = error.reason || 'walk-failed'; continue }
      const eligibility = classifyWorktree({ owners: owning, activityAt: walked.activityAt, now: deps.now() })
      if (!eligibility.qualifies) { record.reason = eligibility.reason; continue }
      let targets
      try {
        const tracked = (await deps.git(['ls-files', '-z'], entry.path)).split('\0').filter(Boolean).map(protectionKey)
        targets = walked.targets.filter(path => {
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
            for (const name of out.split('\0').filter(Boolean)) visible.push(protectionKey(name.replace(/\/$/, '')))
          }
          targets = targets.filter((path, index) => {
            const prefix = prefixes[index]
            if (visible.some(name => name === prefix || name.startsWith(prefix + '/') || prefix.startsWith(name + '/'))) { result.kept.push({ name: path, reason: 'not-ignored' }); return false }
            return true
          })
        }
      } catch { record.reason = 'git-check-failed'; continue }
      try { if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
      catch { result.status = 'skipped'; result.reason = 'process-scan-failed'; record.reason = 'process-scan-failed'; result.deferred += candidates.length - index - 1; break }
      if (worktreeInUse(entry, scan)) { record.reason = 'in-use'; continue }
      const inspector = () => {
        const inspected = new Map()
        return target => {
          if (!inspected.has(target)) { let reason; try { reason = deps.inspectTarget(target) } catch { reason = 'walk-failed' } inspected.set(target, reason) }
          return inspected.get(target)
        }
      }
      const inspect = inspector()
      if (eligibility.idleMs < WORKTREE_CACHES.removeIdleMs) record.removal = 'recent-activity'
      else {
        // Ignored content may only be a proven cache or a cache-named link.
        const allowedBy = check => path => {
          const target = targets.find(cache => inside(path, cache))
          if (target) return safeTarget(target, entry.path, walked.fileTargets.has(target)) && !check(target)
          try { return lstatSync(path).isSymbolicLink() && CACHE_LINK_NAMES.has(basename(path)) } catch { return false }
        }
        let plan
        try { plan = await linkedRepository(entry.path, deps) } catch { plan = { reason: 'git-check-failed' } }
        if (ownersExpired()) { record.reason = record.removal = 'owners-stale'; result.deferred += candidates.length - index; break }
        if (!plan.reason) {
          // Remote I/O comes first. The process scan, source walk and Git proof
          // below all follow its wait, so a change made meanwhile retains.
          const { common } = plan, fetched = !repositories.has(common)
          const remote = await repositoryState(common, entry.path, deps, repositories, removal)
          try { if (fetched || deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
          catch { result.status = 'skipped'; result.reason = 'process-scan-failed'; record.reason = record.removal = 'process-scan-failed'; result.deferred += candidates.length - index - 1; break }
          let current
          try { current = walkWorktree(entry.path) } catch (error) { current = { reason: error.reason || 'walk-failed' } }
          const changed = worktreeInUse(entry, scan) ? 'in-use' : current.reason || (current.activityAt !== walked.activityAt ? 'changed-during-check' : '')
          if (changed) { record.reason = record.removal = changed; continue }
          const prove = check => proveReconstructible(entry, current, allowedBy(check), deps, common, remote).catch(() => ({ reason: 'git-check-failed' }))
          plan = await prove(inspect)
          if (!plan.reason && !options.dryRun) {
            try { if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
            catch { result.status = 'skipped'; result.reason = 'process-scan-failed'; record.reason = record.removal = 'process-scan-failed'; result.deferred += candidates.length - index - 1; break }
            if (worktreeInUse(entry, scan)) { record.reason = record.removal = 'in-use'; continue }
            try { if (identity(entry.path) !== entry.key) throw new Error('Worktree replaced'); plan.bytes = measureTree(entry.path) } catch { record.removal = 'path-changed'; continue }
            // Measuring takes time, so the proof is repeated with fresh cache
            // inspection directly before removal; any difference retains.
            const final = await prove(inspector())
            if (final.reason || final.head !== plan.head || final.branch !== plan.branch) { record.reason = record.removal = 'changed-during-check'; continue }
          }
        }
        record.removal = plan.reason || (options.dryRun ? 'planned' : 'removed')
        if (plan.blocking) { record.blocking = plan.blocking.slice(0, 20); for (const name of plan.blocking) removal.ignoredBlocking[name] = (removal.ignoredBlocking[name] || 0) + 1 }
        if (ownersExpired()) { record.reason = record.removal = 'owners-stale'; result.deferred += candidates.length - index; break }
        if (!plan.reason) {
          if (options.dryRun) { removal.planned.push(entry.path); record.decision = 'planned'; record.reason = 'idle'; continue }
          const { bytes } = plan
          try {
            // Git rechecks cleanliness and keeps the branch; prune tidies metadata.
            await deps.git(['worktree', 'remove', plan.path], plan.common)
            if (lexicalExists(entry.path)) throw new Error('Worktree directory remains')
          } catch (error) { record.removal = 'remove-failed'; removal.failed.push({ name: entry.path, error: errorText(error) }); log(`failed to remove worktree ${entry.path}: ${errorText(error)}`); continue }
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
        const protectedReason = inspect(target)
        if (protectedReason) { result.kept.push({ name: target, reason: protectedReason }); continue }
        if (ownersExpired()) { result.deferred += candidates.length - index; break worktrees }
        if (options.dryRun) { result.planned.push(target); continue }
        try { if (deps.now() - scannedAt >= WORKTREE_CACHES.scanMaxAgeMs) await refreshScan() }
        catch { result.status = 'skipped'; result.reason = 'process-scan-failed'; record.reason = 'process-scan-failed'; result.deferred += candidates.length - index - 1; break worktrees }
        if (ownersExpired()) { result.deferred += candidates.length - index; break worktrees }
        if (worktreeInUse(entry, scan)) { record.decision = 'kept'; record.reason = 'in-use'; break }
        if (!safeTarget(target, entry.path, walked.fileTargets.has(target))) { result.kept.push({ name: target, reason: 'path-changed' }); continue }
        let removed
        try { removed = deps.removeEntry(target, deps.unlink) } catch (error) { removed = { bytes: 0, error: errorText(error) } }
        report.freedBytes += removed.bytes || 0
        if (removed.error) { result.failed.push({ name: target, error: removed.error }); log(`failed ${target}: ${removed.error}`) }
        else { result.deleted.push({ name: target, bytes: removed.bytes }); log(`deleted ${target} ${(removed.bytes / 1024 ** 3).toFixed(2)} GB`) }
      }
    }
    report.availableAfter = available()
  } catch (error) { report.error = errorText(error); result.reason ||= 'inspection-failed'; log(report.error) }
  finally {
    if (data && report.availableBefore) try { const stat = deps.statfs(data); report.availableAfter = Number(stat.bavail) * Number(stat.bsize) } catch {}
    removal.status = result.status
    for (const record of result.worktrees) { const reason = record.removal || record.reason; removal.reasons[reason] = (removal.reasons[reason] || 0) + 1 }
    removal.ignoredBlocking = Object.fromEntries(Object.entries(removal.ignoredBlocking).sort((a, b) => b[1] - a[1]).slice(0, 50))
    // Keep the process/report size bounded while preserving totals separately.
    for (const [domain, keys] of [[result, ['worktrees', 'planned', 'deleted', 'failed', 'kept']], [removal, ['planned', 'deleted', 'failed', 'fetchErrors']]]) for (const key of keys) {
      domain[`${key}Count`] = domain[key].length
      domain[key] = domain[key].slice(0, WORKTREE_CACHES.maxReportedPaths)
    }
    if (!options?.dryRun && data && releaseLock && !report.disabled) try { writeRetentionReport(data, report, { latestName: 'worktree-caches-latest.json', domainTag: 'worktree-caches' }) } catch (error) { log(`Report write failed: ${errorText(error)}`) }
    releaseLock?.()
    log(summaryLine(report))
  }
  return report
}
async function cli() {
  const args = process.argv.slice(2), seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const option = args[i]
    if (!['--owners-file', '--owners-request', '--data', '--dry-run', '--json'].includes(option) || seen.has(option)) { console.error('Invalid arguments'); process.exitCode = 1; return }
    seen.add(option)
    if (option === '--owners-file' || option === '--owners-request' || option === '--data') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) { console.error('Option value required'); process.exitCode = 1; return }
      i++
    }
  }
  const request = args.indexOf('--owners-request'), file = args.indexOf('--owners-file'), data = args.indexOf('--data')
  if ((file < 0) === (request < 0)) { console.error('Owners manifest required'); process.exitCode = 1; return }
  const report = await pruneWorktreeCaches({ data: data < 0 ? process.env.ATELIER_DATA || join(homedir(), 'Library/Application Support/atelier') : args[data + 1], ownersFile: file < 0 ? undefined : args[file + 1], ownersRequest: request < 0 ? undefined : args[request + 1], dryRun: args.includes('--dry-run') })
  console.log(args.includes('--json') ? JSON.stringify(report) : summaryLine(report))
}
function calledDirectly() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
}
if (calledDirectly()) await cli()
