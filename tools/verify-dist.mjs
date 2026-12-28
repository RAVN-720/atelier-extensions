#!/usr/bin/env node
// Checks a staged out/ tree against everything the daemon enforces when it installs from the dist branch,
// plus the dist publishing rules (require audit, version immutability). Prints every failure, exits 1 on any.
//   node tools/verify-dist.mjs [--out out] [--dist <checkout of the current dist branch>]
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { contentSha } from './content-sha.mjs'
import { assertDistPath, assertPackageEntries, EXTENSION_ID, inventory, LIMITS, packagePathKey, readFiles } from './lib/rules.mjs'
import { NORMALIZED_FIELDS, notificationList, parseManifest, vendoredSdkVersion, viewList } from './lib/manifest.mjs'
import { compareManifestVersions, MANIFEST_FILE, parseExtensionManifest } from './lib/extension-manifest.mjs'
import { verifyViewContracts } from './view-contract.mjs'
import { checkIcon } from './lib/icon.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** Host limits for view assets (core src/shared/extension-view-limits.json, used by scripts/check-extension-assets.mjs). */
export const VIEW_LIMITS = Object.freeze({ script: 2 * 1024 * 1024, style: 256 * 1024 })
const CODE = /\.(?:js|cjs|mjs)$/i
const RESOLVE_SUFFIXES = ['', '.js', '.cjs', '.mjs', '.json', '.node', '/index.js', '/index.cjs', '/index.json']

/** Specifiers a shipped file loads: require()/import() everywhere, static import/export ... from in ES modules. */
export function moduleSpecifiers(text, esm) {
  const found = [], dynamic = []
  for (const match of text.matchAll(/(?<![\w$.])(require|import)\s*\(\s*(?:(['"])((?:(?!\2)[^\\\n])*)\2\s*\)|([^)\s]))/g)) {
    if (match[3] !== undefined) found.push(match[3])
    else if (match[1] === 'require' || match[4] !== undefined) dynamic.push(`${match[1]}(${match[4] ?? ''}…)`)
  }
  if (esm) {
    for (const match of text.matchAll(/(?:^|[;\n}])\s*(?:import|export)\b[^'"\n;]*?\bfrom\s*(['"])([^'"\n]+)\1/g)) found.push(match[2])
    for (const match of text.matchAll(/(?:^|[;\n])\s*import\s*(['"])([^'"\n]+)\1/g)) found.push(match[2])
  }
  return { found, dynamic }
}

/** Only `node:` builtins or files shipped inside the same package may be loaded. */
export function auditRequires(files, viewScripts, packageType) {
  const problems = [], paths = new Set(files.map(file => file.path))
  for (const file of files) {
    if (!CODE.test(file.path) || viewScripts.has(file.path)) continue
    const esm = /\.mjs$/i.test(file.path) || (/\.js$/i.test(file.path) && packageType === 'module')
    const { found, dynamic } = moduleSpecifiers(Buffer.from(file.bytes).toString('utf8'), esm)
    for (const call of dynamic) problems.push(`${file.path}: non-literal ${call} cannot be audited`)
    for (const specifier of new Set(found)) {
      if (specifier.startsWith('node:')) { if (!isBuiltin(specifier)) problems.push(`${file.path}: unknown builtin ${specifier}`); continue }
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const target = posix.normalize(posix.join(posix.dirname(file.path), specifier))
        if (target === '..' || target.startsWith('../')) problems.push(`${file.path}: ${specifier} leaves the package`)
        else if (!RESOLVE_SUFFIXES.some(suffix => paths.has(target + suffix))) problems.push(`${file.path}: ${specifier} is not shipped in the package`)
        continue
      }
      problems.push(`${file.path}: requires ${specifier}; only node: builtins and package-relative files are allowed${isBuiltin(specifier) ? ` (use node:${specifier})` : ' (bundle dependencies)'}`)
    }
  }
  return problems
}

/** scripts/check-extension-assets.mjs logic, applied to the staged inventory. */
export function checkViewAssets(manifest, files) {
  const problems = [], sizes = new Map(files.map(file => [file.path, file.size]))
  for (const view of manifest.contributes?.views ?? []) {
    for (const kind of ['script', 'style']) {
      const name = view[kind]
      if (kind === 'style' && name === undefined) continue
      if (typeof name !== 'string' || !name.startsWith('./') || name.includes('\\') || name.split('/').includes('..')) { problems.push(`${view.id}: invalid ${kind} path`); continue }
      const size = sizes.get(name.slice(2))
      if (size === undefined) problems.push(`${view.id}: ${kind} ${name} is not shipped`)
      else if ((kind === 'script' && !size) || size > VIEW_LIMITS[kind]) problems.push(`${view.id}: ${kind} ${size} bytes violates host limit ${VIEW_LIMITS[kind]}`)
    }
  }
  return problems
}

const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes)

/** contributes.profiles files must ship and hold a JSON object; the daemon skips anything else with only a log line. */
export function checkProfiles(manifest, byPath) {
  const problems = []
  for (const [target, path] of Object.entries(manifest.contributes?.profiles ?? {})) {
    const bytes = byPath.get(path.replace(/^\.\//, ''))
    if (!bytes) { problems.push(`profile for ${target}: ${path} is not shipped`); continue }
    let value
    try { value = JSON.parse(decode(bytes)) } catch { problems.push(`profile for ${target}: ${path} is not UTF-8 JSON`); continue }
    if (!value || typeof value !== 'object' || Array.isArray(value)) problems.push(`profile for ${target}: ${path} must hold a JSON object`)
  }
  return problems
}

/** The manifest's `icon` must ship and pass the daemon's image checks (core package-descriptor.ts checkIcon). */
export function checkPackageIcon(manifest, byPath) {
  if (manifest.icon === undefined) return []
  const bytes = byPath.get(manifest.icon)
  if (!bytes) return [`icon ${manifest.icon} is not shipped`]
  try { checkIcon(manifest.icon, bytes) } catch (error) { return [`${manifest.icon}: ${error.message}`] }
  return []
}

/** A managed extension.json package (core parseExtensionManifest plus the loader's package.json rule). */
function verifyManaged(id, files, contents, byPath) {
  const problems = []
  let metadata
  if (byPath.has('package.json')) {
    try { metadata = JSON.parse(decode(byPath.get('package.json'))) } catch { return { problems: ['package.json next to extension.json is not UTF-8 JSON'] } }
    const engines = metadata?.engines
    if (engines && typeof engines === 'object' && Object.hasOwn(engines, 'atelier')) problems.push('a package must declare only one extension manifest format (engines.atelier next to extension.json)')
  }
  let manifest
  try { manifest = parseExtensionManifest(decode(byPath.get(MANIFEST_FILE)), contents.map(file => file.path)) } catch (error) { problems.push(error.message) }
  if (!manifest) return { problems }
  if (manifest.id !== id) problems.push(`extension.json id ${manifest.id} does not match its folder`)
  problems.push(...checkPackageIcon(manifest, byPath))
  try { notificationList(manifest.contributes.notifications, id) } catch (error) { problems.push(error.message) }
  let views = []
  try { views = viewList(manifest.contributes.views, id) ?? [] } catch (error) { problems.push(error.message) }
  problems.push(...checkViewAssets({ contributes: { views } }, files))
  // View scripts run in the browser frame, not in the server's require graph.
  problems.push(...auditRequires(contents, new Set(views.map(view => view.script.replace(/^\.\//, ''))), metadata?.type))
  let sha
  try { sha = contentSha(contents) } catch (error) { problems.push(error.message) }
  return { problems, version: manifest.version, sha, format: 'manifest' }
}

/** All checks for one staged package folder, SDK or managed. Returns { problems, version, sha, format }. */
export function verifyPackage(dir, id, sdkVersion) {
  const problems = []
  if (!EXTENSION_ID.test(id)) problems.push('folder name is not an extension id')
  const { files, problems: walk } = inventory(dir)
  problems.push(...walk)
  try { assertPackageEntries(files) } catch (error) { problems.push(error.message) }
  if (problems.length) return { problems }
  const contents = readFiles(files)
  const byPath = new Map(contents.map(file => [file.path, file.bytes]))
  if (byPath.has(MANIFEST_FILE)) return verifyManaged(id, files, contents, byPath)
  if (!byPath.has('package.json')) return { problems: ['neither package.json nor extension.json is present'] }
  let metadata
  try { metadata = JSON.parse(decode(byPath.get('package.json'))) } catch { return { problems: ['package.json is not UTF-8 JSON'] } }
  const extra = Object.keys(metadata ?? {}).filter(key => !NORMALIZED_FIELDS.includes(key))
  if (extra.length) problems.push(`package.json is not normalized (extra fields: ${extra.join(', ')})`)
  let manifest
  try { manifest = parseManifest(metadata, id, sdkVersion) } catch (error) { problems.push(error.message) }
  if (!manifest) { if (!problems.length) problems.push('package.json declares neither engines.atelier nor contributes'); return { problems } }
  const main = manifest.main?.replace(/^\.\//, '')
  if (main && !byPath.has(main)) problems.push(`main ${manifest.main} is not shipped`)
  problems.push(...checkViewAssets(manifest, files))
  problems.push(...checkProfiles(manifest, byPath))
  problems.push(...checkPackageIcon(manifest, byPath))
  const viewScripts = new Set((manifest.contributes.views ?? []).map(view => view.script.replace(/^\.\//, '')))
  problems.push(...auditRequires(contents, viewScripts, metadata.type))
  let sha
  try { sha = contentSha(contents) } catch (error) { problems.push(error.message) }
  return { problems, version: manifest.version, sha, format: 'sdk' }
}

function readIndex(out) {
  const path = join(out, 'index.json')
  if (!existsSync(path)) throw new Error('index.json is missing')
  const stat = lstatSync(path)
  if (!stat.isFile() || (stat.mode & 0o111)) throw new Error('index.json must be a regular non-executable file')
  if (stat.size > LIMITS.indexBytes) throw new Error(`index.json is ${stat.size} bytes (limit ${LIMITS.indexBytes})`)
  const value = JSON.parse(readFileSync(path, 'utf8'))
  if (!value || typeof value !== 'object' || Object.keys(value).join() !== 'extensions' || !Array.isArray(value.extensions)) throw new Error('index.json must be {"extensions": [...]}')
  if (value.extensions.length > LIMITS.files) throw new Error('index.json lists too many folders')
  const keys = new Set()
  for (const entry of value.extensions) {
    if (typeof entry !== 'string') throw new Error('index.json entries must be strings')
    assertDistPath(entry)
    if (keys.has(packagePathKey(entry))) throw new Error(`index.json lists ${entry} twice`)
    keys.add(packagePathKey(entry))
  }
  const sorted = [...value.extensions].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  if (sorted.join('\n') !== value.extensions.join('\n')) throw new Error('index.json entries are not sorted')
  return value.extensions
}

/** Same version must keep the same bytes; versions never go back. dist is a checkout of the published branch. */
export function checkImmutability(dist, id, version, sha) {
  const previous = join(dist, id)
  const file = [MANIFEST_FILE, 'package.json'].find(name => existsSync(join(previous, name)))
  if (!file) return []
  let published
  try { published = JSON.parse(readFileSync(join(previous, file), 'utf8')).version } catch { return [`dist/${id}/${file} is unreadable`] }
  let order
  try { order = compareManifestVersions(version, published) } catch { return [`dist/${id}/${file} has no readable version`] }
  if (order < 0) return [`version ${version} is lower than published ${published}`]
  if (order > 0) return []
  const { files, problems } = inventory(previous)
  if (problems.length) return [`published dist/${id} is unreadable: ${problems[0]}`]
  const publishedSha = contentSha(readFiles(files))
  return publishedSha === sha ? [] : [`version ${version} is already published with other content (${publishedSha.slice(0, 12)} ≠ ${sha.slice(0, 12)}); bump the version`]
}

export function verify({ root = REPO_ROOT, out = join(root, 'out'), dist } = {}) {
  const failures = []
  const fail = (scope, message) => failures.push(`${scope}: ${message}`)
  let sdkVersion
  try { sdkVersion = vendoredSdkVersion(root) } catch (error) { fail('vendor', error.message); return failures }
  let listed = []
  try { listed = readIndex(out) } catch (error) { fail('index.json', error.message) }
  for (const name of readdirSync(out).sort()) {
    if (name === 'index.json') continue
    if (!listed.includes(name)) fail(name, lstatSync(join(out, name)).isDirectory() ? 'folder is not listed in index.json' : 'unexpected file at the dist root')
  }
  for (const id of listed) {
    const dir = join(out, id)
    if (!existsSync(dir) || !lstatSync(dir).isDirectory()) { fail(id, 'listed in index.json but missing'); continue }
    const { problems, version, sha } = verifyPackage(dir, id, sdkVersion)
    for (const problem of problems) fail(id, problem)
    if (!problems.length && dist) for (const problem of checkImmutability(dist, id, version, sha)) fail(id, problem)
  }
  return failures
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const arg = name => { const at = process.argv.indexOf(name); return at > 0 ? resolve(process.argv[at + 1]) : undefined }
  const failures = verify({ out: arg('--out'), dist: arg('--dist') })
  if (!failures.length) failures.push(...verifyViewContracts(arg('--out') ?? join(REPO_ROOT, 'out')))
  for (const failure of failures) console.error(`verify-dist: ${failure}`)
  if (failures.length) process.exit(1)
  console.log('verify-dist: ok')
}
