export type ProjectResourceKind = 'repo' | 'website' | 'deploy' | 'docs' | 'design' | 'tracker' | 'other'

export interface ProjectResource {
  kind: ProjectResourceKind
  url: string | null
  path: string | null
  sortOrder: number
}

export interface ProjectFaviconCache {
  faviconUrl: string | null
  faviconSourceUrl: string | null
  faviconFetchedAt: number | null
}

export interface FaviconProject extends ProjectFaviconCache {
  id: string
  name: string
  color: string | null
  directory: string | null
  iconPath: string | null
}

type LocalIconTier = 'logo' | 'icon' | 'avatar'

export interface LocalIconCandidate {
  path: string
  tier: LocalIconTier
  score: number
}

export interface FaviconHost {
  readProject(projectId: string): FaviconProject | null | undefined
  listProjects(): FaviconProject[]
  readResources(projectId: string): ProjectResource[]
  writeCache(projectId: string, cache: ProjectFaviconCache): void
  invalidateCache(projectId: string): void
  changed(projectId: string): void
  generateProjectMonogramIcon(name: string, color: string | null | undefined): string
  iconSourceKind(source: string | null | undefined): 'none' | 'monogram' | 'file' | 'avatar' | 'vendor' | 'web'
  isPixelProject(project: Pick<FaviconProject, 'name' | 'directory'>): boolean
  isVendorBrandPath(path: string): boolean
  monogramSourceKey(name: string, color: string | null | undefined): string
  projectIconRoots(directory: string | null, resources: readonly ProjectResource[]): string[]
  findLocalIconCandidates(roots: readonly string[]): LocalIconCandidate[]
  candidatesOfTier(candidates: readonly LocalIconCandidate[], tier: LocalIconTier): LocalIconCandidate[]
  readLocalIconFile(path: string): Promise<string | null>
  readPinnedProjectIcon(path: string, roots: readonly string[]): Promise<{ url: string; path: string } | null>
  decodePaintableIcon(bytes: Uint8Array, declaredMime?: string | null): Promise<unknown>
}

// Host adapters for the Rust source policy. WHATWG URLs, canonicalization
// and callers' resource objects stay on this side of the boundary.
const policy = require('../dist/rules.js') as {
  (html: string, emit: (start: number, end: number, score: number) => void): void
  rank(visit: (add: (url: string, priority: number, order: number, svg?: boolean, ico?: boolean) => void) => void): string[]
  catalog(index: number): string[]
  refresh(pixel: boolean, pinned: boolean, hit: boolean, hasSource: boolean, fetched: boolean, vendor: boolean, changed: boolean, age: number): number
  transferLimit(which: number): number
  bodyEnd(page: boolean, total: number, chunk: number): number
  grow(total: number, previous: number, cap: number): number
  imageLimit: number
  redirectLimit: number
  literal(host: string): number
  hostFlags(host: string): number
  precedes(rank: number, order: number, previous: number, previousOrder: number): number
}
export const transfers = Object.freeze({ refresh: policy.refresh, bodyEnd: policy.bodyEnd, grow: policy.grow, transferLimit: policy.transferLimit })
const KIND_PRIORITY = policy.catalog(2)
export const FAVICON_MIME_TYPES = policy.catalog(1)
export const FAVICON_MAX_BYTES = policy.imageLimit
export const FAVICON_MAX_REDIRECTS = policy.redirectLimit

export function isVendorIconHost(hostname: string): boolean {
  return !!(policy.hostFlags(hostname.trim().toLowerCase().replace(/\.$/, '')) & 1)
}

// Parse each candidate once. Git remotes identify an origin, never a document.
// Only explicit HTTP(S) links keep their path and query for page lookup.
function resourceUrl(url: string | null | undefined) {
  const raw = url?.trim()
  if (!raw) return null
  const scp = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):(?:(.+)$)?/.exec(raw)
  const candidate = scp ? `https://${scp[1]}` : raw.replace(/^ssh:\/\/(?:[^@/]+@)?/i, 'https://')
  let parsed: URL
  try { parsed = new URL(candidate) } catch { return null }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const host = parsed.hostname
  if (!host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || isBlockedHostname(host)) return null
  return { parsed, remotePath: scp?.[2], web: /^https?:\/\//i.test(raw) }
}

export function faviconOrigin(url: string | null | undefined): string | null {
  return resourceUrl(url)?.parsed.origin ?? null
}

function page(source: NonNullable<ReturnType<typeof resourceUrl>>): string {
  if (!source.web) return source.parsed.origin
  source.parsed.hash = ''
  return source.parsed.href
}

export function faviconPageUrl(url: string | null | undefined): string | null {
  const source = resourceUrl(url)
  return source && page(source)
}

/** A code host's owner avatar is project-specific, unlike the vendor favicon. */
export function vendorAvatarUrl(url: string | null | undefined): string | null {
  const source = resourceUrl(url)
  if (!source) return null
  const { parsed, remotePath, web } = source
  const host = parsed.hostname.replace(/^www\./, '')
  if (host !== 'github.com' && host !== 'gitlab.com') return null
  const path = web ? parsed.pathname : remotePath
  const owner = path && /[^/]+/.exec(path)?.[0]
  if (!owner || /\.(git|json|html?)$/i.test(owner)) return null
  return `https://${host}/${encodeURIComponent(owner)}.png${host === 'github.com' ? '?size=128' : ''}`
}

export interface FaviconSource {
  /** The document to scan for icon links. */
  pageUrl: string
  /** Origin the `/favicon.ico` fallback hangs off. */
  origin: string
}

/**
 * Pick the one resource whose site stands for the project, or null when the
 * project has no recognizable web source and must keep its chosen icon.
 */
export function pickFaviconSource(resources: readonly ProjectResource[]): FaviconSource | null {
  // Legacy malformed order values retain native stable-sort behavior.
  const source = resources.some(item => !Number.isFinite(item.sortOrder))
    ? [...resources].sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || a.sortOrder - b.sortOrder)
    : resources
  let selected: ReturnType<typeof resourceUrl> = null
  let best = -1, order = 0
  for (const item of source) {
    const rank = KIND_PRIORITY.indexOf(item.kind)
    if (!policy.precedes(rank, item.sortOrder, best, order)) continue
    const candidate = resourceUrl(item.url)
    if (!candidate || isVendorIconHost(candidate.parsed.hostname)) continue
    selected = candidate
    best = rank
    order = item.sortOrder
    if (source !== resources) break
  }
  return selected && { origin: selected.parsed.origin, pageUrl: page(selected) }
}

/**
 * True for a URL `vendorAvatarUrl` produces. It lives on a vendor host but is
 * not a vendor mark, so it must not be swept away with them.
 */
export function isOwnerAvatarUrl(url: string | null | undefined): boolean {
  return /^https:\/\/(?:github|gitlab)\.com\/[^/]+\.png(?:\?[^/]*)?$/i.test(url?.trim() ?? '')
}

/**
 * Owner avatars for every code-host resource a project carries, best first
 * (`repo` resources lead, since that is where an owner actually lives).
 */
export function pickVendorAvatarUrls(resources: readonly ProjectResource[]): string[] {
  const rank = (item: ProjectResource) => item.kind === 'repo' ? 0 : 1
  const source = resources.some(item => !Number.isFinite(item.sortOrder))
    ? [...resources].sort((a, b) => rank(a) - rank(b) || a.sortOrder - b.sortOrder)
    : resources
  return policy.rank(add => {
    for (let index = 0; index < source.length; index++) {
      const item = source[index], href = vendorAvatarUrl(item.url)
      if (href) add(href, rank(item), source === resources ? item.sortOrder : index)
    }
  })
}

export function parseIconLinks(html: string, pageUrl: string): string[] {
  return policy.rank(add => policy(html, (start, end, score) => {
    let link: URL
    try { link = new URL(html.slice(start, end), pageUrl) } catch { return }
    if (link.protocol !== 'https:' && link.protocol !== 'http:') return
    const href = link.href
    add(href, -score, 0, /\.svg(?:$|[?#])/i.test(href), /\.ico(?:$|[?#])/i.test(href))
  }))
}

/** True when a fetched body is something an `<img>` can actually paint. */
export function isFaviconContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false
  const end = contentType.indexOf(';')
  const mime = (end < 0 ? contentType : contentType.slice(0, end)).trim().toLowerCase()
  return FAVICON_MIME_TYPES.includes(mime)
}

// Address policy bits returned by rust/addresses.rs. Both socket checks and
// pre-resolution URL checks consult the same bounded literal classifier.
const { literal } = policy
const LITERAL = 1, BLOCKED = 2
const bare = (value: string) => value.trim().replace(/^\[|]$/g, '')
export function isBlockedIpAddress(address: string): boolean {
  return !!(literal(bare(address)) & BLOCKED)
}

/**
 * True when a hostname must never be fetched even before DNS runs: a literal
 * private IP, `localhost`, or a name in a scope that only resolves on this
 * machine or LAN.
 */
export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  return !!(policy.hostFlags(host) & 2) || isBlockedIpAddress(host)
}

/** True when a hostname is an IP literal, which needs no DNS resolution. */
export function isIpLiteral(hostname: string): boolean {
  return !!(literal(bare(hostname)) & LITERAL)
}
