// Hosted builds only: this executes candidate packages. Never run it on the Mac mini scanner.
// Activates each staged SDK package once, in its own process, as the daemon does at start
// (background packages) or on first use. A throw, an asynchronous activate() or a declared
// contribution left unregistered fails the build, so the release never reaches dispatch.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const short = text => String(text).replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 300)

/** SDK packages with a server entry, in staged order. Managed packages start through their own host. */
export function startTargets(out) {
  return json(join(out, 'index.json')).extensions.flatMap(id => {
    const file = join(out, id, 'package.json')
    if (!existsSync(file)) return []
    const manifest = json(file)
    return manifest.main ? [{ id, version: manifest.version, background: manifest.contributes?.background === true }] : []
  })
}

// Same registration groups as the daemon's standard host.
const GROUPS = {
  deployments: ['registerVerifier', 'deploymentVerifiers'],
  previews: ['registerStatusProvider', 'previewStatusProviders'],
  quickLinks: ['registerStatusProvider', 'quickLinkStatusProviders'],
  pullRequests: ['registerStatusProvider', 'pullRequestStatusProviders'],
  publication: ['registerProvider', 'repositoryPublicationProviders'],
  releaseTrackers: ['registerProvider', 'releaseTrackerProviders'],
  calendars: ['registerProvider', 'calendarProviders'],
  accountLogins: ['registerDriver', 'accountLoginDrivers'],
  features: ['register', 'features'],
  commands: ['register', 'commands']
}

// Host services the check cannot provide answer every call with undefined.
function stub() {
  const target = function () {}
  return new Proxy(target, {
    get: (_, key) => key === 'then' || typeof key === 'symbol' ? undefined : stub(),
    apply: () => undefined
  })
}

function context(id, manifest, data, live) {
  const contributes = manifest.contributes ?? {}
  const pending = new Map()
  const callbacks = []
  const groups = {}
  for (const [group, [method, field]] of Object.entries(GROUPS)) {
    const ids = (contributes[field] ?? []).map(entry => typeof entry === 'string' ? entry : entry.command)
    for (const name of ids) pending.set(group + ':' + name, name)
    groups[group] = {
      [method](name, value) {
        if (!live()) throw new Error('Register contributions during activate()')
        if (!pending.has(group + ':' + name)) throw new Error(`Undeclared or duplicate contribution ${name}`)
        if (value == null || (group === 'commands' ? typeof value !== 'function' : typeof value !== 'object' && typeof value !== 'function')) {
          throw new Error(`Invalid contribution ${name}`)
        }
        pending.delete(group + ':' + name)
      }
    }
  }
  const store = join(data, 'workspace.sqlite')
  const workspace = new Proxy({
    openStore: () => new (createRequire(import.meta.url)('node:sqlite').DatabaseSync)(store),
    dataDirectory: () => data,
    fromOwnView: () => false
  }, { get: (base, key) => key in base ? base[key] : key === 'then' || typeof key === 'symbol' ? undefined : stub() })
  const host = {
    id, version: manifest.version, workspace,
    ...groups,
    deployments: { ...groups.deployments, helpers: stub() },
    releaseTrackers: { ...groups.releaseTrackers, helpers: { ReleaseRemoteError: class ReleaseRemoteError extends Error {} } },
    calendars: { ...groups.calendars, storage: () => stub(), time: stub() },
    commands: { ...groups.commands, ValidationError: class ValidationError extends Error {} },
    onDispose(callback) {
      if (typeof callback !== 'function') throw new Error('Expected a disposal callback during the extension lifetime')
      callbacks.push(callback)
    },
    profile: () => ({}),
    timeZone: () => 'UTC'
  }
  return { host, pending, callbacks }
}

/** Child process: activate one copied package directory and report the first problem. */
export function activatePackage(dir) {
  const manifest = json(join(dir, 'package.json'))
  const data = mkdtempSync(join(tmpdir(), 'start-check-data-'))
  let active = true
  const { host, pending, callbacks } = context(manifest.name, manifest, data, () => active)
  let module
  try {
    module = createRequire(join(dir, 'package.json'))(resolve(dir, manifest.main))
    if (!module || typeof module.activate !== 'function') throw new Error('Expected activate(context) and optional deactivate()')
    const result = module.activate(Object.freeze(host))
    if (result && typeof result.then === 'function') {
      Promise.resolve(result).catch(() => {})
      throw new Error('activate() must be synchronous')
    }
    if (pending.size) throw new Error('Extension did not register every declared contribution: ' + [...pending.values()].join(', '))
    return { ok: true }
  } catch (error) {
    const frame = String(error?.stack ?? '').split('\n').find(line => /^\s+at /.test(line) && line.includes(dir))
    return { ok: false, message: short(String(error instanceof Error ? error.message : error).split('\n')[0]), at: frame ? short(frame.trim().replace(dir + '/', '')) : null }
  } finally {
    active = false
    for (const callback of [...callbacks.reverse(), ...(module?.deactivate ? [() => module.deactivate()] : [])]) {
      try { callback() } catch { /* The daemon only warns about cleanup failures. */ }
    }
    rmSync(data, { recursive: true, force: true })
  }
}

/**
 * Activate each target in a fresh process. Packages are copied below a `packages/<id>`
 * folder so the SQL recorder (when NODE_OPTIONS loads it) attributes start-time statements,
 * and nothing resolves from the checkout. Returns failures as `id@version: message`.
 */
export function startCheck({ out, targets = startTargets(out), timeout = 60_000, env = process.env, log = console.log }) {
  const work = mkdtempSync(join(tmpdir(), 'start-check-'))
  const failures = []
  try {
    for (const { id, version, background } of targets) {
      const dir = join(work, 'packages', id)
      mkdirSync(dir, { recursive: true })
      cpSync(join(out, id), dir, { recursive: true })
      let report
      try {
        const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--package', dir],
          { encoding: 'utf8', timeout, env, stdio: ['ignore', 'pipe', 'inherit'] })
        report = JSON.parse(output.trim().split('\n').at(-1))
      } catch (error) {
        report = { ok: false, message: error.signal ? 'did not finish activation within ' + timeout / 1000 + ' s' : 'activation process failed' }
      }
      const kind = background ? 'start' : 'activate'
      if (report.ok) log(`${kind} ok ${id}@${version}`)
      else failures.push(`${id}@${version} ${kind} failed: ${report.message}${report.at ? ' (' + report.at + ')' : ''}`)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return failures
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === '--package') {
    const report = activatePackage(resolve(process.argv[3]))
    // Pending timers or sockets must not keep the child alive past its report.
    process.stdout.write('\n' + JSON.stringify(report) + '\n', () => process.exit(0))
  } else {
    const out = resolve(process.argv[2] ?? 'out')
    const failures = startCheck({ out })
    for (const failure of failures) console.error('blocked ' + failure)
    if (failures.length) process.exitCode = 1
    else console.log('Package start check passed')
  }
}
