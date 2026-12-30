// Port of the daemon's SDK package.json admission (src/main/extensions/manifest.ts parseManifest and
// package-descriptor.ts describeSdk). Keep in step with core when the SDK contract changes.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { compareVersions, EXTENSION_ID } from './rules.mjs'
import { ICON_API, iconMime } from './icon.mjs'

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const PROVIDER_ID = /^[a-z][a-z0-9-]{0,63}$/
export const CATEGORIES = ['skillset', 'feature', 'workflow', 'integration']
/** Host features a view may opt into (core packages/extension-sdk extensionViewCapabilities). */
export const VIEW_CAPABILITIES = ['fullscreen', 'dictation', 'drawio']
export const EXECUTABLE_KEYS = ['deploymentVerifiers', 'previewStatusProviders', 'calendarProviders', 'quickLinkStatusProviders',
  'pullRequestStatusProviders', 'repositoryPublicationProviders', 'releaseTrackerProviders', 'accountLoginDrivers', 'features']
const CONTRIBUTION_KEYS = new Set([...EXECUTABLE_KEYS, 'background', 'commands', 'chatInstructions', 'skills', 'views', 'profiles', 'shareCredentialsWith', 'notifications', 'oauth'])
/** First Atelier API that reads `contributes.oauth`; older hosts refuse the key. */
export const OAUTH_API = '1.34.0'
const SLOTS = new Set(['chat.footer', 'settings.page', 'workspace.page', 'overlay.utility-trigger', 'overlay.utility-panel', 'task.detail', 'review.host-list'])
const PACKAGE_PATH = /^(?:\.\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/
/** Fields the daemon reads from an SDK package.json; stage-dist keeps exactly these. */
export const NORMALIZED_FIELDS = ['name', 'displayName', 'displayNames', 'descriptions', 'version', 'description', 'type', 'main', 'engines', 'category', 'tags', 'icon', 'contributes']

const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const versionParts = value => (typeof value === 'string' ? VERSION.exec(value)?.slice(1).map(Number) : undefined)
const packageFile = (value, suffix) => typeof value === 'string' && value.endsWith(suffix) && PACKAGE_PATH.test(value)
  && !value.replace(/^\.\//, '').split('/').some(part => part === '.' || part === '..')
const unique = list => new Set(list).size === list.length
function invalid(message) { throw new Error(`invalid manifest: ${message}`) }

function ids(value) {
  if (value === undefined) return
  if (!Array.isArray(value) || !value.every(id => typeof id === 'string' && PROVIDER_ID.test(id)) || !unique(value)) invalid('executable contributions must list unique IDs')
  return value
}

/** Target extension ID to a relative .json file in this package (core profileMap); the daemon reads the file at load. */
function profiles(value) {
  if (value === undefined) return
  if (!record(value) || !Object.entries(value).every(([target, path]) => EXTENSION_ID.test(target) && packageFile(path, '.json'))) invalid('profiles must map extension IDs to relative .json files in the package')
  return value
}

/** Other packages that also receive the vault items this one's views pick (core credentialShares, API 1.30). */
function credentialShares(value, id) {
  if (value === undefined) return
  if (!Array.isArray(value) || value.length > 8 || !value.every(target => typeof target === 'string' && EXTENSION_ID.test(target) && target !== id) || !unique(value)) {
    invalid('shareCredentialsWith must list up to 8 other extension IDs')
  }
  return value
}

/**
 * Accounts connected through Atelier's OAuth broker (core manifest.ts oauthList, API 1.34): up to 4 unique providers,
 * each with 1–20 unique scopes (non-empty, no whitespace, at most 256 characters). Identity scopes are core's to add.
 */
export function oauthList(value) {
  if (value === undefined) return
  if (!Array.isArray(value) || !value.length || value.length > 4) invalid('oauth must list 1 to 4 providers')
  for (const entry of value) {
    if (!record(entry) || typeof entry.provider !== 'string' || !PROVIDER_ID.test(entry.provider)) invalid('oauth entries need a provider ID')
    const scopes = entry.scopes
    if (!Array.isArray(scopes) || !scopes.length || scopes.length > 20 || !unique(scopes)
      || !scopes.every(s => typeof s === 'string' && s.length > 0 && s.length <= 256 && !/\s/.test(s))) invalid('oauth scopes must be 1 to 20 unique scopes without whitespace')
  }
  if (!unique(value.map(entry => entry.provider))) invalid('oauth providers must be unique')
  return value
}

/** Mirrors core notificationList for both manifest formats. */
export const NOTIFICATION_API = '1.40.0'
const LOCALIZED_NOTIFICATIONS_API = '1.41.0'
function notificationTitles(value) {
  if (value === undefined) return true
  if (!record(value) || !Object.keys(value).length || Object.keys(value).length > 20) return false
  const seen = new Set()
  for (const [tag, text] of Object.entries(value)) {
    let locale
    try { [locale] = Intl.getCanonicalLocales(tag) } catch { return false }
    if (!locale || locale === 'und' || seen.has(locale) || typeof text !== 'string' || !text.trim()
      || text.length > 80 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return false
    seen.add(locale)
  }
  return true
}
export function notificationList(value, id) {
  if (value === undefined) return
  if (id === 'atelier' || !Array.isArray(value) || value.length > 32) invalid('expected up to 32 notification kinds')
  if (!value.every(row => record(row) && typeof row.id === 'string' && PROVIDER_ID.test(row.id)
    && typeof row.title === 'string' && row.title.trim() && row.title.length <= 80 && notificationTitles(row.titles)
    && Object.keys(row).every(key => ['id', 'title', 'titles'].includes(key)))
    || !unique(value.map(row => row.id))) invalid('expected a unique notification id and title')
  return value
}

const MEMBER_VIEWS_API = '1.43.0'
/** contributes.views of either manifest format (core manifest.ts viewList). */
export function viewList(value, id) {
  if (value === undefined) return
  if (!Array.isArray(value)) invalid('views must be a list')
  const seen = new Set(), prefix = `${id}.`
  for (const view of value) {
    if (!record(view) || typeof view.id !== 'string' || !view.id.startsWith(prefix) || !PROVIDER_ID.test(view.id.slice(prefix.length)) || seen.has(view.id)
      || !packageFile(view.script, '.js') || (view.style !== undefined && !packageFile(view.style, '.css'))) invalid('expected a unique package-prefixed view ID and relative .js and .css assets')
    seen.add(view.id)
    const procedures = view.procedures ?? []
    if (!Array.isArray(procedures) || !procedures.every(p => typeof p === 'string' && /^[a-z][A-Za-z0-9-]*(?:\.[a-z][A-Za-z0-9-]*)+$/.test(p)) || !unique(procedures)) invalid('view procedures must be unique procedure names')
    const hostRequests = view.hostRequests ?? []
    if (!Array.isArray(hostRequests) || hostRequests.length > 32 || !hostRequests.every(n => typeof n === 'string' && /^[a-z][a-zA-Z-]{0,63}$/.test(n)) || !unique(hostRequests)) invalid('invalid host requests')
    const capabilities = view.capabilities ?? []
    if (!Array.isArray(capabilities) || !capabilities.every(c => VIEW_CAPABILITIES.includes(c)) || !unique(capabilities)) invalid('invalid view capabilities')
    const urls = view.externalUrls
    if (urls !== undefined && (!Array.isArray(urls) || urls.length > 16 || !unique(urls) || !urls.every(u => {
      if (typeof u !== 'string' || u.length > 512) return false
      try { const url = new URL(u); return url.protocol === 'https:' && u === url.origin + url.pathname } catch { return false }
    }))) invalid('view external URLs must be unique HTTPS URLs without query strings or fragments')
    if (view.slot !== undefined && !SLOTS.has(view.slot)) invalid('unknown view slot')
    if (view.audience !== undefined && (view.audience !== 'members' || view.slot !== 'settings.page')) invalid('view audience must be members on a settings.page')
    if (view.title !== undefined && (typeof view.title !== 'string' || !view.title.trim() || view.title.length > 100)) invalid('expected a readable view title')
    if (view.slot && typeof view.title !== 'string') invalid('a slotted view requires a title')
  }
  return value
}

/** Returns undefined for plain npm metadata (no engines.atelier, no contributes); throws on an invalid or too-new package. */
export function parseManifest(value, id, hostVersion) {
  if (!record(value)) invalid('expected a package object')
  if (!(record(value.engines) && Object.hasOwn(value.engines, 'atelier')) && !Object.hasOwn(value, 'contributes')) return
  if (value.name !== id || typeof value.version !== 'string' || !versionParts(value.version)) invalid('expected the package folder name as name and a release version (x.y.z)')
  const minimum = record(value.engines) && typeof value.engines.atelier === 'string' ? value.engines.atelier : ''
  const requested = versionParts(minimum.replace(/^\^/, ''))
  if (!requested) invalid('engines.atelier must specify a minimum API version (major.minor.patch)')
  const [major, minor, patch] = versionParts(hostVersion)
  if (requested[0] !== major || requested[1] > minor || (requested[1] === minor && requested[2] > patch)) {
    throw new Error(`unsupported api: needs Atelier API ${minimum}; the vendored SDK is ${hostVersion}`)
  }
  const raw = value.contributes ?? {}
  if (!record(raw) || Object.keys(raw).some(key => !CONTRIBUTION_KEYS.has(key))) invalid('unknown extension contribution')
  const prefix = `${id}.`
  if (raw.commands !== undefined && (!Array.isArray(raw.commands) || !raw.commands.every(c => typeof c === 'string' && c.startsWith(prefix)
    && c.slice(prefix.length).split('.').every(part => /^[a-z][A-Za-z0-9-]*$/.test(part))) || !unique(raw.commands))) invalid('commands must have unique IDs prefixed with the package name')
  if (raw.chatInstructions !== undefined && (!Array.isArray(raw.chatInstructions) || !raw.chatInstructions.every(t => typeof t === 'string' && t.trim()))) invalid('chat instructions must be nonempty text')
  if (raw.skills !== undefined && (!Array.isArray(raw.skills) || !raw.skills.every(s => record(s) && typeof s.key === 'string' && PROVIDER_ID.test(s.key)
    && typeof s.slug === 'string' && typeof s.text === 'string' && (s.icon === undefined || typeof s.icon === 'string')) || !unique(raw.skills.map(s => s.key)))) invalid('skill contributions must have unique keys, slugs and source text')
  const views = viewList(raw.views, id)
  if (views?.some(view => view.audience === 'members') && compareVersions(requested.join('.'), MEMBER_VIEWS_API) < 0) {
    invalid(`member views need engines.atelier ^${MEMBER_VIEWS_API} or later`)
  }
  const notifications = notificationList(raw.notifications, id)
  const notificationApi = notifications?.some(row => row.titles) ? LOCALIZED_NOTIFICATIONS_API : NOTIFICATION_API
  if (notifications && compareVersions(requested.join('.'), notificationApi) < 0) {
    invalid(`notifications need engines.atelier ^${notificationApi} or later`)
  }
  profiles(raw.profiles)
  credentialShares(raw.shareCredentialsWith, id)
  if (oauthList(raw.oauth) && compareVersions(requested.join('.'), OAUTH_API) < 0) invalid(`oauth needs engines.atelier ^${OAUTH_API} or later`)
  for (const key of EXECUTABLE_KEYS) ids(raw[key])
  if (raw.background !== undefined && (typeof raw.background !== 'boolean' || !value.main)) invalid('background requires a boolean and main')
  const main = value.main
  if (main !== undefined && !packageFile(main, '.cjs')) invalid('main must be a relative .cjs path in the package')
  if (main === undefined && (raw.commands?.length || EXECUTABLE_KEYS.some(key => raw[key]?.length))) invalid('executable contributions require main')
  if (value.displayName !== undefined && (typeof value.displayName !== 'string' || !value.displayName.trim())) invalid('displayName must be a nonempty string')
  if (value.category !== undefined && !CATEGORIES.includes(value.category)) invalid(`category must be one of ${CATEGORIES.join(', ')}`)
  // API 1.32 package icon; verify-dist checks the bytes. Older hosts ignore the field, so require the API that shows it.
  const icon = value.icon
  if (icon !== undefined && (!packageFile(icon, '') || !iconMime(icon))) invalid('icon must be a relative .svg, .png or .webp path in the package')
  if (icon !== undefined && compareVersions(requested.join('.'), ICON_API) < 0) invalid(`icon needs engines.atelier ^${ICON_API} or later`)
  return { name: id, version: value.version, engines: { atelier: minimum }, main, contributes: raw, displayName: value.displayName, category: value.category,
    ...(icon === undefined ? {} : { icon: icon.replace(/^\.\//, '') }) }
}

/** Version of the vendored SDK tarball (vendor/atelier-extension-sdk-<v>.tgz), read from its package.json. Exactly one tarball is expected. */
export function vendoredSdkVersion(root) {
  const dir = join(root, 'vendor')
  const tarballs = readdirSync(dir).filter(name => /^atelier-extension-sdk-\d+\.\d+\.\d+\.tgz$/.test(name))
  if (tarballs.length !== 1) throw new Error(`expected exactly one vendor/atelier-extension-sdk-<version>.tgz, found ${tarballs.length}`)
  const tar = gunzipSync(readFileSync(join(dir, tarballs[0])))
  for (let offset = 0; offset + 512 <= tar.length;) {
    const name = tar.subarray(offset, offset + 100).toString('utf8').replace(/\0.*$/s, '')
    if (!name) break
    const size = parseInt(tar.subarray(offset + 124, offset + 136).toString('ascii').replace(/\0.*$/s, '').trim() || '0', 8)
    if (name === 'package/package.json') {
      const version = JSON.parse(tar.subarray(offset + 512, offset + 512 + size).toString('utf8')).version
      if (!versionParts(version)) throw new Error('vendored SDK has no release version')
      return version
    }
    offset += 512 + Math.ceil(size / 512) * 512
  }
  throw new Error('vendored SDK tarball has no package/package.json')
}

export { compareVersions }
