// Select from the last published source so canceled pushes do not lose coverage.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO_ROOT } from './stage-dist.mjs'
import { runScript } from './workspaces.mjs'

const git = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 << 20 }).trimEnd()
const files = (...args) => git(...args).split('\0').filter(Boolean)
const owner = file => file.match(/^packages\/([^/]+)/)?.[1]

// Compare both lock graphs, including removed dependencies and transitive upgrades.
// A workspace's version bump affects that package, never the entire catalog.
export function lockChanges(before, after) {
  const changed = new Set()
  const pathChanges = new Set([...Object.keys(before), ...Object.keys(after)].filter(key =>
    JSON.stringify(before[key]) !== JSON.stringify(after[key])))
  for (const graph of [before, after]) {
    const affected = new Set(pathChanges)
    const consumers = new Map()
    for (const [path, record] of Object.entries(graph)) {
      for (const dep of Object.keys({ ...record.dependencies, ...record.devDependencies, ...record.optionalDependencies, ...record.peerDependencies })) {
        let dir = path
        while (true) {
          const key = (dir ? dir + '/' : '') + 'node_modules/' + dep
          if (graph[key]) {
            if (!consumers.has(key)) consumers.set(key, [])
            consumers.get(key).push(path)
            break
          }
          if (!dir) break
          dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/')))
        }
      }
    }
    for (const path of affected) for (const parent of consumers.get(path) ?? []) affected.add(parent)
    for (const path of affected) if (owner(path)) changed.add(owner(path))
    if (affected.has('')) changed.add('view-ui')
  }
  return changed
}

export function selection(paths, sources, extra = []) {
  const names = new Set(extra)
  const checks = new Set()
  const check = (...ids) => ids.forEach(id => checks.add('tools/test/' + id + '.test.mjs'))
  for (const path of paths) {
    if (owner(path)) names.add(owner(path))
    if (owner(path) === 'atelier-owner-metrics') check('owner-sql')
    if (['tools/start-check.mjs', 'tools/lib/manifest.mjs', 'tools/sql-record.cjs', 'tools/check-sql.mjs'].includes(path)) check('start-check')
    if (/^tools\/sql-(calls|list|record|gate|exempt)\./.test(path)) check('sql-list', 'sql-gate', 'owner-sql', 'auto-dist')
    if (/^packages\/[^/]+\/(package|extension)\.json$/.test(path)) {
      check('stage-dist', 'verify-dist')
      if (existsSync('packages/' + owner(path) + '/operations.cjs')) check('service-requests')
    }
    if (/^(view-ui|google-service|service|vendor)\//.test(path)) names.add(path.split('/')[0])
    if (/^(tools\/(catalog|view-reads)\/|view-ui\/|packages\/[^/]+\/(view[./]|messages\.))/.test(path)) check('dropdowns', 'view-i18n')
    if (/^(tools\/view-reads\/|view-ui\/)/.test(path)) check('view-reads', 'connections')
    if (/^(service\/|packages\/[^/]+\/operations\.cjs)/.test(path)) check('service-requests')
    if (/^tools\/test\/.*\.test\.mjs$/.test(path)) checks.add(path)
    if (/^(tools\/(lib\/|test\/helpers|stage-dist|verify-dist|content-sha|ci-|public-dist|auto-dist)|vendor\/)/.test(path))
      check('ci-dist', 'public-dist', 'auto-dist', 'content-sha', 'icons', 'oauth', 'stage-dist', 'verify-dist')
    if (/^(\.github\/workflows\/|package\.json$|tools\/(workspaces|affected))/.test(path))
      check('affected', 'workspaces', 'auto-dist', 'ci-dist', 'public-dist')
    if (/^tools\//.test(path)) {
      const scope = path.split('/').slice(0, 2).join('/')
      names.add(scope)
      names.add(scope.replace(/\.[^./]+$/, ''))
    }
    if (path === '.nvmrc') check('workspaces', 'ci-dist')
  }
  if (names.has('view-ui')) check('dropdowns', 'connections', 'view-reads', 'view-i18n')
  // Source references include shell build scripts, Rust include! and sibling imports.
  const workspaces = new Set()
  for (const id of names) {
    for (const [pkg, source] of sources) {
      if (pkg === id || source.includes('/' + id + '/') || source.includes('/' + id + "'") || source.includes('/' + id + '"') ||
          source.includes('/' + id + ' ') || source.includes('/' + id + '\n') ||
          source.includes("'" + id + "'") || source.includes('"' + id + '"')) {
        workspaces.add('packages/' + pkg)
        names.add(pkg)
      }
    }
  }
  return { checks: [...checks].sort(), workspaces: [...workspaces].sort() }
}

export function main(args) {
  const explicit = args.indexOf('--base')
  const ref = explicit >= 0 ? args[explicit + 1] : git('log', '-1', '--format=%(trailers:key=Source-Commit,valueonly)', 'origin/dist')
  if (!ref || ref.startsWith('-')) throw new Error('Missing affected-test base. Fetch origin/dist or pass --base <commit>.')
  const base = git('rev-parse', '--verify', ref + '^{commit}')
  git('merge-base', '--is-ancestor', base, 'HEAD')
  const paths = [...new Set([...files('diff', '--no-renames', '--name-only', '-z', base, '--'),
    ...files('ls-files', '--others', '--exclude-standard', '-z')])]
  const extra = paths.includes('package-lock.json') ? lockChanges(JSON.parse(git('show', base + ':package-lock.json')).packages,
    JSON.parse(readFileSync('package-lock.json', 'utf8')).packages) : []
  const sources = new Map()
  for (const file of files('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'packages/')) {
    const pkg = owner(file)
    if (!pkg || !existsSync(file)) continue
    if (!sources.has(pkg)) sources.set(pkg, '')
    if (/\/dist\/|\/node_modules\/|wasm\.json$/.test(file) || !/\.(?:[cm]?[jt]sx?|rs|sh|json|sha256)$/.test(file)) continue
    sources.set(pkg, sources.get(pkg) + '\n' + readFileSync(file, 'utf8'))
  }
  const { checks, workspaces } = selection(paths, sources, extra)
  const tests = checks.filter(file => existsSync(file))
  console.log('Affected tests', { base, tests, workspaces })
  if (args.includes('--list')) return
  if (tests.length) execFileSync(process.execPath, ['--test', ...tests], { stdio: 'inherit' })
  const ran = runScript('test', { selected: new Set(workspaces) })
  console.log('Workspace test scripts run:', ran)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2))
