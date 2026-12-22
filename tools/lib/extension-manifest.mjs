// Port of the daemon's managed `extension.json` admission (core src/shared/extension-manifest.ts parseExtensionManifest).
// Keep in step with core when the managed manifest contract changes.
import { assertPackageEntries, assertPackagePath, EXTENSION_ID, LIMITS } from './rules.mjs'
import { CATEGORIES } from './manifest.mjs'
import { iconMime } from './icon.mjs'

export const MANIFEST_FILE = 'extension.json'
export const MANIFEST_API_VERSION = 2
export const EXTENSION_PERMISSIONS = ['network', 'files:extension-data', 'db:read', 'db:write', 'procedures',
  'hooks:mergeGate', 'hooks:humanMergeWatchHashes', 'hooks:ticketHold', 'hooks:importHold', 'hooks:keepConnectors',
  'hooks:previewOrigin', 'hooks:handlers', 'hooks:start', 'hooks:migration', 'hooks:releasePolicy', 'hooks:skills']
/** Shared by workflow skills and extension manifests (core src/shared/skill-slug.ts). */
export const SKILL_SLUG = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,58}[\p{L}\p{N}])?$/u
/** Files the daemon treats as code: without a declared server, a managed package may ship none. */
export const MANAGED_CODE = /\.(?:js|cjs|mjs|node)$/i

const invalid = field => { throw new Error(`invalid extension manifest: ${field}`) }
function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid(field)
  return value
}
function text(value, field, max = 1024) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) return invalid(field)
  return value
}
function localized(value, field, max) {
  if (typeof value === 'string') return text(value, field, max)
  const entries = Object.entries(object(value, field))
  if (!entries.length || entries.length > 20) return invalid(field)
  return Object.fromEntries(entries.map(([locale, child]) => {
    if (!/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(locale)) return invalid(field)
    return [locale, text(child, field, max)]
  }))
}
function list(value, field, max = 100) {
  if (!Array.isArray(value) || value.length > max) return invalid(field)
  return value
}
function version(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value)
  if (!match || value.length > 128) return null
  const core = match.slice(1, 4).map(Number), pre = match[4]?.split('.') ?? []
  if (core.some(n => !Number.isSafeInteger(n)) || pre.some(p => /^\d+$/.test(p) && p.length > 1 && p.startsWith('0'))) return null
  return { core, pre }
}
function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1
  if (!a.pre.length || !b.pre.length) return a.pre.length ? -1 : b.pre.length ? 1 : 0
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i]
    if (x === y) continue
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y)
    if (xn && yn) return x.length !== y.length ? Math.sign(x.length - y.length) : x < y ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}
/** Ordering of manifest versions, including prereleases; plain x.y.z versions order as in rules.mjs. */
export function compareManifestVersions(left, right) {
  const a = version(left), b = version(right)
  if (!a || !b) throw new Error('invalid extension version')
  return compare(a, b)
}
const range = value => {
  const match = /^(\^|~|>=)?(.+)$/.exec(value), parsed = match && version(match[2])
  return match && parsed ? { op: match[1] ?? '', version: parsed } : null
}
function jsonObject(value) {
  const seen = new Set()
  const walk = (v, depth) => {
    if (depth > 20 || seen.has(v)) return invalid('contributes')
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return
    if (typeof v !== 'object') return invalid('contributes')
    seen.add(v)
    for (const child of Array.isArray(v) ? v : Object.values(object(v, 'contributes'))) walk(child, depth + 1)
    seen.delete(v)
  }
  object(value, 'contributes'); walk(value, 0)
  const serialized = JSON.stringify(value)
  if (Buffer.byteLength(serialized) > 16 * 1024) return invalid('contributes')
  return JSON.parse(serialized)
}

/** Validates extension.json (text or parsed) against the complete package inventory `packagePaths`. */
export function parseExtensionManifest(input, packagePaths) {
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > LIMITS.manifestBytes) return invalid('size')
    input = JSON.parse(input)
  }
  const m = object(input, 'object')
  const serialized = JSON.stringify(m)
  if (!serialized || Buffer.byteLength(serialized) > LIMITS.manifestBytes) return invalid('size')
  assertPackageEntries(packagePaths.map(path => ({ path, size: 0 })))
  const files = new Set(packagePaths)
  const file = (value, field) => {
    const path = text(value, field)
    assertPackagePath(path)
    if (!files.has(path)) return invalid(`${field} missing file`)
    return path
  }
  const id = text(m.id, 'id'), ver = text(m.version, 'version')
  if (!EXTENSION_ID.test(id) || !version(ver)) return invalid('id/version')
  if (object(m.engine, 'engine').api !== MANIFEST_API_VERSION) return invalid('engine.api')
  const category = m.category ?? 'feature'
  if (!CATEGORIES.includes(category)) return invalid('category')
  const skills = list(m.skills ?? [], 'skills').map(value => {
    const s = object(value, 'skills'), key = text(s.key, 'skill.key', 128), slug = text(s.slug, 'skill.slug', 60)
    if (!SKILL_SLUG.test(slug)) return invalid('skill.slug')
    const path = file(s.file, 'skill.file')
    if (path.split('/').at(-1) !== 'SKILL.md') return invalid('skill.file')
    const names = s.names === undefined ? undefined : localized(s.names, 'skill.names', 128)
    if (typeof names === 'string') return invalid('skill.names')
    return { key, slug, file: path, ...(s.icon === undefined ? {} : { icon: text(s.icon, 'skill.icon', 64) }), ...(names ? { names } : {}) }
  })
  if (new Set(skills.map(s => s.key)).size !== skills.length || new Set(skills.map(s => s.slug.normalize('NFC').toLowerCase())).size !== skills.length) return invalid('duplicate skills')
  const workflows = list(m.workflows ?? [], 'workflows').map(value => file(value, 'workflows'))
  const permissions = list(m.permissions ?? [], 'permissions', EXTENSION_PERMISSIONS.length).map(value => {
    if (!EXTENSION_PERMISSIONS.includes(value)) return invalid('permissions')
    return value
  })
  let server = null
  if (m.server !== undefined && m.server !== null) {
    const s = object(m.server, 'server')
    if (s.api !== 1 || s.main !== 'index.cjs' || !permissions.length) return invalid('server/permissions')
    file(s.main, 'server.main'); server = { api: 1, main: 'index.cjs' }
  }
  if (!server && packagePaths.some(path => MANAGED_CODE.test(path))) return invalid('undeclared executable code')
  const contributes = jsonObject(m.contributes ?? {})
  const dependencies = list(m.dependencies ?? [], 'dependencies').map(value => {
    const d = object(value, 'dependency'), depId = text(d.id, 'dependency.id'), constraint = text(d.version, 'dependency.version')
    if (!EXTENSION_ID.test(depId) || (constraint !== '*' && !range(constraint))) return invalid('dependency')
    return { id: depId, version: constraint }
  })
  if (new Set(dependencies.map(d => d.id)).size !== dependencies.length) return invalid('duplicate dependencies')
  const emblem = m.emblem === undefined ? undefined : file(m.emblem, 'emblem')
  if (emblem !== undefined && emblem.split('/').at(-1) !== 'emblem.webp') return invalid('emblem')
  const icon = m.icon === undefined ? undefined : file(m.icon, 'icon')
  if (icon !== undefined && !iconMime(icon)) return invalid('icon')
  return { id, version: ver, engine: { api: 2 }, category,
    name: localized(m.name, 'name', 128), description: localized(m.description, 'description', 4096),
    tags: list(m.tags ?? [], 'tags', 20).map(value => text(value, 'tag', 64)),
    ...(emblem ? { emblem } : {}), ...(icon ? { icon } : {}), ...(m.readme === undefined ? {} : { readme: file(m.readme, 'readme') }),
    ...(m.changelog === undefined ? {} : { changelog: file(m.changelog, 'changelog') }),
    contributes, skills, workflows, server, dependencies, permissions: [...new Set(permissions)] }
}

/**
 * Package files a raw manifest names, for staging: server entry, readme, changelog, emblem, icon, workflows, view assets and
 * each skill's whole folder (the daemon hands a skill its folder). Reads the raw object without validating it; parse validates later.
 * `exists(path)` and `listDir(path)` read the source package.
 */
export function manifestReferences(raw, { exists, listDir }) {
  const paths = new Set(), clean = value => (typeof value === 'string' ? value.replace(/^\.\//, '') : undefined)
  const add = value => { const path = clean(value); if (path && exists(path)) paths.add(path) }
  if (raw && typeof raw === 'object') {
    add(raw.server?.main); add(raw.readme); add(raw.changelog); add(raw.emblem); add(raw.icon)
    for (const workflow of Array.isArray(raw.workflows) ? raw.workflows : []) add(workflow)
    for (const view of Array.isArray(raw.contributes?.views) ? raw.contributes.views : []) { add(view?.script); add(view?.style) }
    for (const skill of Array.isArray(raw.skills) ? raw.skills : []) {
      const path = clean(skill?.file)
      if (!path) continue
      add(path)
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      if (dir) for (const child of listDir(dir)) paths.add(`${dir}/${child}`)
    }
  }
  return [...paths].sort()
}
