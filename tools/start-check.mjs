// Run after verify-dist in a trusted build. The installed publisher must never execute a candidate.
// node tools/start-check.mjs [--out out]
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EXECUTABLE_KEYS, parseManifest, vendoredSdkVersion } from './lib/manifest.mjs'
import { EXTENSION_ID } from './lib/rules.mjs'
import { REPO_ROOT } from './stage-dist.mjs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const require = createRequire(import.meta.url)

function sdkManifest(dir) {
  const data = json(join(dir, 'package.json'))
  // Core accepts both a command ID and a command palette entry. Only the ID
  // participates in registration. verify-dist checks the full staged metadata.
  if (Array.isArray(data.contributes?.commands)) {
    data.contributes.commands = data.contributes.commands.map(item => typeof item === 'string' ? item : item?.command)
  }
  const parsed = parseManifest(data, basename(dir), vendoredSdkVersion(REPO_ROOT))
  if (!parsed) throw new Error('Missing SDK manifest')
  return parsed
}

// Mirror standard.ts registration groups. No commands, timers or provider callbacks
// are dispatched by the host. The child exits immediately after synchronous activation.
function activate(dir, { name: id, version, main, contributes = {} }) {
  const pending = new Map([...EXECUTABLE_KEYS, 'commands'].map(key => [key, new Set(contributes[key])]))
  const register = (key, valid) => (name, handler) => {
    if (!valid(handler)) throw new Error(`Invalid ${key} contribution ${name}`)
    if (!pending.get(key).delete(name)) throw new Error(`Undeclared or duplicate ${key} contribution ${name}`)
  }
  const callable = value => typeof value === 'function'
  const methods = (...names) => value => names.every(name => callable(value?.[name]))
  const { DatabaseSync } = require('node:sqlite')
  const data = process.cwd()
  const context = {
    id, version, profile: () => ({}), timeZone: () => 'UTC',
    onDispose(callback) { if (!callable(callback)) throw new Error('Expected a disposal callback') },
    workspace: {
      openStore: () => new DatabaseSync(join(data, 'workspace.sqlite')), dataDirectory: () => data,
      secrets: { read: async () => null, write: async () => {}, remove() {} },
      credentials: { list: () => [], describe: () => null }, oauth: { connection: () => null },
      notifications: { post() {} }, intake: { projects: () => [] }, fromOwnView: () => false
    },
    commands: { register: register('commands', callable), ValidationError: Error },
    features: { register: register('features', value => value && typeof value === 'object' && !Array.isArray(value) && !callable(value.then)) },
    deployments: { helpers: {}, registerVerifier: register('deploymentVerifiers', methods('verifyTargets', 'bindTarget')) },
    previews: { registerStatusProvider: register('previewStatusProviders', callable) },
    quickLinks: { registerStatusProvider: register('quickLinkStatusProviders', callable) },
    pullRequests: { registerStatusProvider: register('pullRequestStatusProviders', callable) },
    publication: { registerProvider: register('repositoryPublicationProviders', methods('readPullRequest', 'compareCommits')) },
    releaseTrackers: { helpers: { ReleaseRemoteError: Error }, registerProvider: register('releaseTrackerProviders', methods('createClient', 'assetUrl')) },
    accountLogins: { registerDriver: register('accountLoginDrivers', methods('start')) },
    calendars: {
      storage: () => ({ exists: () => false }), time: {},
      registerProvider: register('calendarProviders', methods('status', 'source', 'listSources', 'selectCalendars', 'startAuth', 'connect', 'disconnect'))
    }
  }
  // Preserve the loaded source, including SQL probes. Function.toString() can
  // differ from the staged file when the recorder rewrites the activation body.
  const sources = new Map()
  const prefix = pathToFileURL(dir + sep).href
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context)
      if (url.startsWith(prefix) && /\.[cm]?js$/.test(url) && loaded.source != null) {
        sources.set(fileURLToPath(url), loaded.source.toString())
      }
      return loaded
    }
  })
  const extension = require(join(dir, main))
  if (!callable(extension?.activate) || (extension.deactivate !== undefined && !callable(extension.deactivate))) {
    throw new Error('Expected activate(context) and optional deactivate()')
  }
  const result = extension.activate(context)
  const missing = [...pending].flatMap(([key, names]) => [...names].map(name => key + '.' + name))
  if (callable(result?.then) || missing.length) {
    const reason = callable(result?.then) ? 'activate() must be synchronous' : 'Unregistered contributions: ' + missing.join(', ')
    // After activate returns the stack no longer contains its frame. Locate the
    // function in the loaded package, including a re-export from a nested file.
    const source = Function.prototype.toString.call(extension.activate)
    for (const [path, text] of sources) {
      const offset = text.indexOf(source)
      if (offset >= 0) throw new Error(`${reason}\n    at activate (${path}:${text.slice(0, offset).split('\n').length})`)
    }
    throw new Error(reason)
  }
}

const completed = 'start-check: activated\n'
const failed = '\nstart-check: error\n'

function runPackage(dir, main, timeoutMs) {
  return new Promise(resolveRun => {
    // A JS timer inside the package cannot interrupt a synchronous loop. Request
    // a Node stack first, then force termination if the package traps SIGINT.
    let timedOut = false, kill
    const child = execFile(process.execPath, ['--trace-sigint', fileURLToPath(import.meta.url), '--activate', dir], {
      cwd: resolve(dir, '../..'), encoding: 'utf8',
      env: { NODE_OPTIONS: process.env.NODE_OPTIONS, ATELIER_SQL_RECORDINGS: process.env.ATELIER_SQL_RECORDINGS }
    }, (error, stdout, stderr) => {
      clearTimeout(deadline)
      clearTimeout(kill)
      if (!timedOut && !error && stdout.endsWith(completed)) return resolveRun()
      const report = stderr.split(failed).at(-1).split('\n')
      const reason = timedOut ? `activation timed out after ${timeoutMs} ms`
        : report[0] || `activation exited early (${error?.signal ?? error?.code ?? 0})`
      const frames = report.filter(line => line.includes(dir + sep))
        .map(line => line.replaceAll(dir + sep, '')).slice(0, 12)
      resolveRun([`${main}: ${reason}`, ...frames].join('\n'))
    })
    const deadline = setTimeout(() => {
      timedOut = true
      child.kill('SIGINT')
      kill = setTimeout(() => child.kill('SIGKILL'), 1000)
    }, timeoutMs)
  })
}

export async function checkStart({ out = join(REPO_ROOT, 'out'), timeoutMs = 60_000 } = {}) {
  const failures = []
  for (const id of json(join(out, 'index.json')).extensions) {
    if (typeof id !== 'string' || !EXTENSION_ID.test(id)) throw new Error('Invalid package id')
    const source = join(out, id)
    if (existsSync(join(source, 'extension.json'))) continue
    const manifest = json(join(source, 'package.json'))
    if (!manifest.main) continue
    // Use only shipped bytes, outside the checkout's dependency tree. sql-record.cjs
    // associates calls with packages/<id>/<file>, byte digest and source offset.
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'extension-start-')))
    try {
      const dir = join(work, 'packages', id)
      cpSync(source, dir, { recursive: true })
      const failure = await runPackage(dir, manifest.main, timeoutMs)
      if (failure) failures.push(`${id}@${manifest.version} ${failure}`)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }
  return failures
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--activate') {
    Error.stackTraceLimit = 50
    const dir = process.argv[3]
    try {
      activate(dir, sdkManifest(dir))
      writeSync(1, completed)
      process.exit(0)
    } catch (error) {
      writeSync(2, failed + (error?.stack ?? String(error)) + '\n')
      process.exit(1)
    }
  }
  const at = process.argv.indexOf('--out')
  const failures = await checkStart({ out: at > 0 ? resolve(process.argv[at + 1]) : undefined })
  for (const failure of failures) console.error('start-check:', failure)
  if (failures.length) process.exitCode = 1
  else console.log('start-check: ok')
}
