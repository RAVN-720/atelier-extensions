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
  catalog(index: number): string[]
  imageLimit: number
  redirectLimit: number
  literal(host: string): number
  hostFlags(host: string): number
  precedes(rank: number, order: number, previous: number, previousOrder: number): number
}
const KIND_PRIORITY = policy.catalog(2)
export const VENDOR_ICON_HOSTS = policy.catalog(0)
export const FAVICON_MIME_TYPES = policy.catalog(1)
export const FAVICON_MAX_BYTES = policy.imageLimit
export const FAVICON_MAX_REDIRECTS = policy.redirectLimit

export function isVendorIconHost(hostname: string): boolean {
  return !!(policy.hostFlags(hostname.trim().toLowerCase().replace(/\.$/, '')) & 1)
}

export function isVendorIconSource(url: string | null | undefined): boolean {
  const origin = faviconOrigin(url)
  if (!origin) return false
  try {
    return isVendorIconHost(new URL(origin).hostname)
  } catch {
    return false
  }
}

/**
 * The owner's avatar behind a code-host repository URL. The host's own favicon
 * is refused, but the account picture is a real, project-specific image and is
 * the step between "this project has no logo" and "draw it one".
 */
export function vendorAvatarUrl(url: string | null | undefined): string | null {
  const origin = faviconOrigin(url)
  if (!origin) return null
  let host: string
  let owner: string | undefined
  try {
    const parsed = new URL(origin)
    host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    // `git@host:owner/repo.git` keeps its path after the colon, where no URL
    // parser will look for it.
    const scpLike = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(.+)$/.exec(url!.trim())
    const path = scpLike ? scpLike[1] : new URL(faviconPageUrl(url) ?? origin).pathname
    owner = /[^/]+/.exec(path)?.[0]
  } catch {
    return null
  }
  if (!owner || /\.(git|json|html?)$/i.test(owner)) return null
  if (host === 'github.com') return `https://github.com/${encodeURIComponent(owner)}.png?size=128`
  if (host === 'gitlab.com') return `https://gitlab.com/${encodeURIComponent(owner)}.png`
  return null
}

/** Image types a favicon may legitimately arrive as; anything else is a miss. */
/**
 * Normalize any resource URL into the `https://host` origin whose favicon
 * represents it. Understands the git remote spellings a `repo` resource may
 * carry (`git@host:owner/repo`, `ssh://git@host/owner/repo`); returns null for
 * anything without a public web host (`file://`, localhost, bare paths).
 */
export function faviconOrigin(url: string | null | undefined): string | null {
  const raw = url?.trim()
  if (!raw) return null
  const scpLike = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):/.exec(raw)
  const candidate = scpLike ? `https://${scpLike[1]}` : raw.replace(/^ssh:\/\/(?:[^@/]+@)?/i, 'https://')
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const host = parsed.hostname
  if (!host || !host.includes('.')) return null
  // A project whose resource is a bare IP has no brand to borrow a mark from,
  // and every private scope is refused outright.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || isBlockedHostname(host)) return null
  return `${parsed.protocol}//${parsed.host}`
}

/** The page we ask for `<link rel=icon>`, i.e. the resource's own document. */
export function faviconPageUrl(url: string | null | undefined): string | null {
  const origin = faviconOrigin(url)
  if (!origin) return null
  const raw = url!.trim()
  if (!/^https?:\/\//i.test(raw)) return origin
  try {
    const parsed = new URL(raw)
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return origin
  }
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
  let selected: ProjectResource | undefined
  let best = -1, origin = ''
  for (const item of source) {
    const rank = KIND_PRIORITY.indexOf(item.kind)
    if (!policy.precedes(rank, item.sortOrder, best, selected?.sortOrder ?? 0)) continue
    const candidate = faviconOrigin(item.url)
    if (!candidate || isVendorIconHost(new URL(candidate).hostname)) continue
    selected = item
    best = rank
    origin = candidate
    if (source !== resources) break
  }
  return selected ? { origin, pageUrl: faviconPageUrl(selected.url) ?? origin } : null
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
  const candidates = new Map<string, { rank: number; order: number; index: number }>()
  for (let index = 0; index < source.length; index++) {
    const item = source[index]
    const href = vendorAvatarUrl(item.url)
    if (!href) continue
    const previous = candidates.get(href)
    const order = source === resources ? item.sortOrder : index
    if (!previous || policy.precedes(rank(item), order, previous.rank, previous.order))
      candidates.set(href, { rank: rank(item), order, index })
  }
  return [...candidates].sort(([, a], [, b]) => a.rank - b.rank || a.order - b.order || a.index - b.index)
    .map(([href]) => href)
}

export function parseIconLinks(html: string, pageUrl: string): string[] {
  // Keep one candidate per absolute URL. A later higher score gets the
  // later position, just as sorting the full list before deduplication did.
  const ranked = new Map<string, { href: string; score: number; order: number }>()
  let order = 0
  policy(html, (start, end, score) => {
    let link: URL
    try { link = new URL(html.slice(start, end), pageUrl) } catch { return }
    if (link.protocol !== 'https:' && link.protocol !== 'http:') return
    const href = link.href
    if (/\.svg(?:$|[?#])/i.test(href)) score += 40
    if (/\.ico(?:$|[?#])/i.test(href)) score -= 30
    const previous = ranked.get(href)
    if (!previous || previous.score < score) ranked.set(href, { href, score, order })
    order++
  })
  return [...ranked.values()].sort((a, b) => b.score - a.score || a.order - b.order).map(entry => entry.href)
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
