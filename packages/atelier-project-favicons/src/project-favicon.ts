import {
  FAVICON_MAX_BYTES,
  FAVICON_MAX_REDIRECTS,
  isBlockedHostname,
  isBlockedIpAddress,
  isFaviconContentType,
  isIpLiteral,
  isOwnerAvatarUrl,
  isVendorIconHost,
  parseIconLinks,
  pickFaviconSource,
  pickVendorAvatarUrls,
  type FaviconSource
} from './favicon-sources'
import type { FaviconHost, LocalIconCandidate, ProjectResource } from './host'

/** A resolved favicon is re-checked once a week; a miss is retried after a day. */
const HIT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MISS_TTL_MS = 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 6_000
const MAX_HTML_BYTES = 512 * 1024

/** A response body, however the fetch implementation chooses to hand it over. */
type BodyLike =
  | AsyncIterable<Uint8Array>
  | { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(): unknown } }
  | null
  | undefined

export interface FaviconResponse {
  ok: boolean
  status: number
  url?: string
  headers: { get(name: string): string | null }
  body?: BodyLike
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface FaviconRequestInit {
  signal?: AbortSignal
  redirect?: 'manual' | 'follow'
  /**
   * The only addresses this request may connect to: the ones the caller has
   * already vetted for this hop. The transport resolves nothing itself.
   */
  addresses?: string[]
}

export type FetchLike = (url: string, init?: FaviconRequestInit) => Promise<FaviconResponse>

/** DNS stand-in, so the SSRF guard can be exercised without a real resolver. */
export type LookupLike = (hostname: string) => Promise<{ address: string }[]>

const systemLookup: LookupLike = async (hostname) => {
  const { lookup } = await import('node:dns/promises')
  return lookup(hostname, { all: true, verbatim: true })
}

/** The shape `net.connect` expects of a custom resolver. */
type PinnedLookup = (
  hostname: string,
  options: { all?: boolean; family?: number },
  callback: (
    err: NodeJS.ErrnoException | null,
    address?: string | { address: string; family: number }[],
    family?: number
  ) => void
) => void

/**
 * A resolver that answers with a fixed set of already-vetted addresses and
 * never asks DNS anything. Handing this to the socket is what makes the check
 * binding: the connection can only land on an address this hop cleared, so a
 * record that flips to loopback a millisecond later has nothing to flip.
 */
function pinnedLookup(addresses: string[]): PinnedLookup {
  return (_hostname, options, callback) => {
    const entries = addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
    const usable = options?.family ? entries.filter((entry) => entry.family === options.family) : entries
    if (usable.length === 0) {
      callback(Object.assign(new Error('favicon: no vetted address for this host'), { code: 'ENOTFOUND' }))
      return
    }
    if (options?.all) callback(null, usable)
    else callback(null, usable[0].address, usable[0].family)
  }
}

function headerValue(value: string | string[] | undefined): string | null {
  if (value == null) return null
  return Array.isArray(value) ? (value[0] ?? null) : String(value)
}

/**
 * The transport a favicon fetch actually uses. Deliberately not `globalThis.fetch`:
 * that one resolves the hostname itself inside the socket, which would undo the
 * pinning, and it follows redirects without asking. This connects only to
 * `init.addresses`, follows nothing, and still presents the real hostname so the
 * `Host` header and TLS SNI stay correct.
 */
export const nodeFetch: FetchLike = async (url, init) => {
  const target = new URL(url)
  const transport = target.protocol === 'https:' ? await import('node:https') : await import('node:http')
  return await new Promise<FaviconResponse>((resolve, reject) => {
    const request = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: { accept: 'image/*,text/html;q=0.9,*/*;q=0.1', 'user-agent': 'Atelier favicon fetcher' },
        lookup: pinnedLookup(init?.addresses ?? []) as never,
        signal: init?.signal,
        timeout: REQUEST_TIMEOUT_MS
      },
      (response) => {
        const status = response.statusCode ?? 0
        resolve({
          ok: status >= 200 && status < 300,
          status,
          url: target.toString(),
          headers: { get: (name: string) => headerValue(response.headers[name.toLowerCase()]) },
          body: response,
          arrayBuffer: async () => {
            const chunks: Buffer[] = []
            for await (const chunk of response) chunks.push(chunk as Buffer)
            const joined = Buffer.concat(chunks)
            return joined.buffer.slice(joined.byteOffset, joined.byteOffset + joined.byteLength) as ArrayBuffer
          }
        })
      }
    )
    request.on('timeout', () => request.destroy(new Error('favicon: request timed out')))
    request.on('error', reject)
    request.end()
  })
}

export interface ResolveOptions {
  fetchImpl?: FetchLike
  lookupImpl?: LookupLike
  now?: number
}

function dataUrl(contentType: string, bytes: Uint8Array): string {
  const mime = contentType.split(';')[0].trim().toLowerCase()
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}

async function withTimeout<T>(run: (signal: AbortSignal, controller: AbortController) => Promise<T>): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await run(controller.signal, controller)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The addresses this URL may be reached at, or null when it must not be
 * fetched at all: not http(s), a hostname in a private scope, or a name that
 * resolves inside the network (no loopback, no RFC1918, no link-local — the
 * cloud metadata endpoint lives there).
 *
 * The answer is a list of addresses rather than a yes/no because the socket is
 * then pinned to exactly these. Checking a name and letting the socket resolve
 * it again leaves a window in which a hostile resolver can flip the record to
 * loopback between the two — the DNS-rebinding move. Here there is only ever
 * one resolution, and the connection uses its result.
 */
async function resolvePublicAddresses(url: URL, lookupImpl: LookupLike): Promise<string[] | null> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (isBlockedHostname(url.hostname)) return null
  // An IP literal is its own answer: the blocklist above already cleared it.
  if (isIpLiteral(url.hostname)) return [url.hostname.replace(/^\[|]$/g, '')]
  let records: { address: string }[]
  try {
    records = await lookupImpl(url.hostname)
  } catch {
    return null
  }
  if (records.length === 0) return null
  // Every answer must be public: one private address among them is enough for
  // a hostile resolver to steer us inside the network.
  if (records.some((record) => isBlockedIpAddress(record.address))) return null
  return records.map((record) => record.address)
}

/** Let go of a body we are not going to read, so the socket is not held open. */
function discard(response: FaviconResponse): void {
  const body = response.body as { cancel?: () => unknown; destroy?: () => unknown } | null | undefined
  try {
    if (typeof body?.destroy === 'function') body.destroy()
    else void Promise.resolve(body?.cancel?.()).catch(() => {})
  } catch {
    /* nothing to release */
  }
}

async function* streamChunks(response: FaviconResponse): AsyncGenerator<Uint8Array> {
  const body = response.body
  if (!body) {
    yield new Uint8Array(await response.arrayBuffer())
    return
  }
  if (typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
    yield* body as AsyncIterable<Uint8Array>
    return
  }
  const reader = (body as { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(): unknown } }).getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) yield value
    }
  } finally {
    try {
      void Promise.resolve(reader.cancel?.()).catch(() => {})
    } catch {
      /* already closed */
    }
  }
}

/**
 * Read at most `cap` bytes and abort the transfer the moment the body crosses
 * it, so a hostile endpoint can never make this long-lived daemon allocate an
 * arbitrarily large buffer. `reject` refuses an oversized body outright (an
 * image that big is not a favicon); `truncate` keeps the head of it (we only
 * need a page's `<head>` to find its icon links).
 */
async function readCapped(
  response: FaviconResponse,
  cap: number,
  controller: AbortController,
  mode: 'reject' | 'truncate'
): Promise<Uint8Array | null> {
  if (mode === 'reject') {
    const declared = response.headers.get('content-length')?.trim()
    if (declared && /^\d+$/.test(declared) && Number(declared) > cap) {
      controller.abort()
      discard(response)
      return null
    }
  }
  // A byte limit alone does not bound the number of retained stream chunks.
  // Copy each chunk immediately, including streams which reuse a read buffer.
  let bytes = new Uint8Array(0)
  let total = 0
  let overflowed = false
  for await (const chunk of streamChunks(response)) {
    if (chunk.byteLength === 0) continue
    const length = Math.min(chunk.byteLength, cap - total)
    overflowed = length < chunk.byteLength
    if (overflowed && mode === 'reject') break
    if (total + length > bytes.length) {
      const next = new Uint8Array(Math.min(cap, Math.max(4096, total + length, bytes.length * 2)))
      next.set(bytes)
      bytes = next
    }
    bytes.set(length === chunk.byteLength ? chunk : chunk.subarray(0, length), total)
    total += length
    if (overflowed) break
  }
  // Tear the transfer down only after leaving the loop: aborting mid-iteration
  // makes the stream we are reading throw instead of ending.
  if (overflowed) {
    controller.abort()
    discard(response)
    if (mode === 'reject') return null
  }
  return total === bytes.length ? bytes : bytes.slice(0, total)
}

/**
 * A URL a mark may be fetched from at all.
 *
 * `pickFaviconSource` refuses vendor *sources*, but that is only the front
 * door. A project's own page is free to declare
 * `<link rel="icon" href="https://github.githubassets.com/favicons/favicon.svg">`,
 * and any host in a redirect chain may hand us off to one — two routes by
 * which the Octocat walks back in wearing the project's name. So the rule is
 * applied to every URL actually requested, at every hop.
 *
 * The owner's avatar is the single deliberate exception: it is served from the
 * code host, but it is the account's own picture rather than the vendor's
 * mark, so a caller fetching one says so explicitly.
 */
function isFetchableIconUrl(url: URL, allowOwnerAvatar: boolean): boolean {
  if (!isVendorIconHost(url.hostname)) return true
  return allowOwnerAvatar && isOwnerAvatarUrl(url.toString())
}

/**
 * Fetch one URL, walking redirects by hand so each hop is re-validated before
 * it is requested. Returns null rather than throwing for anything unsafe,
 * unreachable, looping, or pointing at a vendor's own mark.
 */
async function guardedFetch(
  startUrl: string,
  fetchImpl: FetchLike,
  lookupImpl: LookupLike,
  signal: AbortSignal,
  allow: (url: URL) => boolean
): Promise<FaviconResponse | null> {
  let current: URL
  try {
    current = new URL(startUrl)
  } catch {
    return null
  }
  for (let hop = 0; hop <= FAVICON_MAX_REDIRECTS; hop += 1) {
    if (!allow(current)) return null
    const addresses = await resolvePublicAddresses(current, lookupImpl)
    if (!addresses) return null
    const response = await fetchImpl(current.toString(), { signal, redirect: 'manual', addresses })
    if (response.status < 300 || response.status >= 400) return response
    const location = response.headers.get('location')
    discard(response)
    if (!location) return null
    try {
      current = new URL(location, current)
    } catch {
      return null
    }
  }
  return null
}

/**
 * Fetch one candidate mark. `allowOwnerAvatar` is the caller saying this URL is
 * an account picture on a code host rather than the code host's own logo.
 */
async function fetchIcon(
  url: string,
  fetchImpl: FetchLike,
  lookupImpl: LookupLike,
  decodePaintableIcon: FaviconHost['decodePaintableIcon'],
  allowOwnerAvatar = false
): Promise<string | null> {
  const allow = (candidate: URL): boolean => isFetchableIconUrl(candidate, allowOwnerAvatar)
  return withTimeout(async (signal, controller) => {
    const response = await guardedFetch(url, fetchImpl, lookupImpl, signal, allow)
    if (!response) return null
    if (!response.ok) {
      discard(response)
      return null
    }
    // Belt and braces: a fetch implementation that resolved the redirect chain
    // itself would arrive here at a URL `guardedFetch` never got to vet.
    if (!isAllowedFinalUrl(response.url, allow)) {
      discard(response)
      return null
    }
    const contentType = response.headers.get('content-type')
    if (!isFaviconContentType(contentType)) {
      discard(response)
      return null
    }
    const bytes = await readCapped(response, FAVICON_MAX_BYTES, controller, 'reject')
    // An empty body is what many hosts answer with instead of a 404, and an
    // oversized one has no business living inside every project row.
    if (!bytes || bytes.byteLength === 0) return null
    // The header is a claim; the bytes are the fact. Refusing something no
    // <img> can paint is what sends the resolver on to the next source instead
    // of caching a mark that renders as a broken image.
    if (!(await decodePaintableIcon(bytes, contentType))) return null
    return dataUrl(contentType!, bytes)
  })
}

/** True when a response's own URL, if it reports one, is still allowed. */
function isAllowedFinalUrl(url: string | undefined, allow: (url: URL) => boolean): boolean {
  if (!url) return true
  try {
    return allow(new URL(url))
  } catch {
    return false
  }
}

async function fetchIconCandidates(
  source: FaviconSource,
  fetchImpl: FetchLike,
  lookupImpl: LookupLike
): Promise<string[]> {
  const html = await withTimeout(async (signal, controller) => {
    // A project site that redirects onto its own GitHub repo must not have
    // GitHub's <head> mined for icon links.
    const response = await guardedFetch(source.pageUrl, fetchImpl, lookupImpl, signal, (url) => isFetchableIconUrl(url, false))
    if (!response) return null
    if (!response.ok) {
      discard(response)
      return null
    }
    const type = response.headers.get('content-type') ?? ''
    if (!/text\/html|application\/xhtml/i.test(type)) {
      discard(response)
      return null
    }
    const bytes = await readCapped(response, MAX_HTML_BYTES, controller, 'truncate')
    return bytes ? Buffer.from(bytes).toString('utf8') : null
  })
  const declared = html ? parseIconLinks(html, source.pageUrl) : []
  return [...declared, `${source.origin}/favicon.ico`]
}

export function createProjectFaviconService(host: FaviconHost) {
  const {
    generateProjectMonogramIcon, iconSourceKind, isPixelProject, isVendorBrandPath, monogramSourceKey,
    candidatesOfTier, findLocalIconCandidates, projectIconRoots, readLocalIconFile, readPinnedProjectIcon, decodePaintableIcon
  } = host

  /**
   * Which resolve is allowed to write. A resource edit can start a second lookup
   * while the first is still in flight; without this a slow answer for the old
   * site could land after the fast answer for the new one and leave the project
   * wearing the wrong mark until the next sweep.
   */
  const resolveGeneration = new Map<string, symbol>()
  let disposed = false
  let stopLoop: (() => void) | undefined

  /** Inputs that decide identity; checked again after asynchronous reads. */
  function resolutionInputs(project: { name: string; color: string | null; directory: string | null; iconPath: string | null }, resources: readonly ProjectResource[]): string {
    return JSON.stringify([project.name, project.color, project.directory, project.iconPath,
      projectIconRoots(project.directory, resources), pickFaviconSource(resources), pickVendorAvatarUrls(resources)])
  }

  /** One resolved mark: what to draw, and the key its cache entry hangs off. */
  interface IconResolution {
    url: string
    sourceKey: string
  }

  async function firstLocalIcon(candidates: readonly LocalIconCandidate[]): Promise<IconResolution | null> {
    for (const candidate of candidates) {
      const url = await readLocalIconFile(candidate.path)
      if (url) return { url, sourceKey: `file://${candidate.path}` }
    }
    return null
  }

  /**
   * Walk the sources a project's mark may come from, best first, and stop at the
   * first one that yields an image:
   *
   *   0. an explicitly selected, valid file within the project roots;
   *   1. a logo committed in the project's own checkout — the project itself
   *      saying what it looks like, and no network at all;
   *   2. the favicon of the site it stands for (vendor sites are refused
   *      upstream, in `pickFaviconSource`);
   *   3. a lesser local mark: an app icon, then an avatar file;
   *   4. the owner's avatar on the code host the repository lives on.
   *
   * Null means every source came up empty and the caller must draw one.
   */
  async function resolveIconSources(
    project: { name: string; directory: string | null; iconPath: string | null },
    resources: readonly ProjectResource[],
    webSource: FaviconSource | null,
    fetchImpl: FetchLike,
    lookupImpl: LookupLike
  ): Promise<IconResolution | null> {
    const roots = projectIconRoots(project.directory, resources)
    if (project.iconPath) {
      const pinned = await readPinnedProjectIcon(project.iconPath, roots)
      if (pinned) return { url: pinned.url, sourceKey: `file://${pinned.path}` }
    }
    if (isPixelProject(project)) return null
    const local = roots.length > 0 ? findLocalIconCandidates(roots) : []

    const logo = await firstLocalIcon(candidatesOfTier(local, 'logo'))
    if (logo) return logo

    if (webSource) {
      for (const candidate of await fetchIconCandidates(webSource, fetchImpl, lookupImpl)) {
        const url = await fetchIcon(candidate, fetchImpl, lookupImpl, decodePaintableIcon)
        if (url) return { url, sourceKey: webSource.pageUrl }
      }
    }

    const lesser = await firstLocalIcon([...candidatesOfTier(local, 'icon'), ...candidatesOfTier(local, 'avatar')])
    if (lesser) return lesser

    for (const avatar of pickVendorAvatarUrls(resources)) {
      const url = await fetchIcon(avatar, fetchImpl, lookupImpl, decodePaintableIcon, true)
      if (url) return { url, sourceKey: avatar }
    }
    return null
  }

  /**
   * Resolve and cache the mark for one project, and return the data URL that is
   * now stored. Every project ends up with one: when nothing can be found or
   * fetched, a monogram is generated for it and cached like any other mark, so
   * no project falls back to a mark that stands for its host instead of itself.
   *
   * Atelier is the exception — it wears Pixel, drawn by the renderer, so any
   * cached image is cleared and null is returned unless an explicit pin resolves.
   */
  async function resolveProjectFavicon(
    projectId: string,
    options: ResolveOptions = {}
  ): Promise<string | null> {
    const fetchImpl = options.fetchImpl ?? nodeFetch
    const lookupImpl = options.lookupImpl ?? systemLookup
    const now = options.now ?? Date.now()
    if (disposed) return null
    const project = host.readProject(projectId)
    if (!project) return null

    // A fresh token prevents an old completion from matching a later lookup
    // after the previous token was removed.
    const generation = Symbol()
    resolveGeneration.set(projectId, generation)

    try {
      const resources = host.readResources(projectId)
      const webSource = pickFaviconSource(resources)

      const found = await resolveIconSources(project, resources, webSource, fetchImpl, lookupImpl)
      const resolution: IconResolution | null = found ?? (isPixelProject(project) ? null : {
        url: generateProjectMonogramIcon(project.name, project.color),
        sourceKey: monogramSourceKey(project.name, project.color)
      })
      const url = resolution?.url ?? null
      const sourceKey = resolution?.sourceKey ?? null

      // Latest intent wins: a newer resolve for this project, or a resource edit
      // that moved the project to another site while we were waiting, both make
      // this answer stale. Drop it instead of overwriting fresher truth.
      if (disposed || resolveGeneration.get(projectId) !== generation) return url

      const stored = host.readProject(projectId)
      if (!stored) return url
      const currentResources = host.readResources(projectId)
      if (resolutionInputs(stored, currentResources) !== resolutionInputs(project, resources)) return url
      const changed = url !== stored.faviconUrl || sourceKey !== stored.faviconSourceUrl
      host.writeCache(projectId, { faviconUrl: url, faviconSourceUrl: sourceKey, faviconFetchedAt: now })
      if (changed) host.changed(projectId)
      return url
    } finally {
      if (resolveGeneration.get(projectId) === generation) resolveGeneration.delete(projectId)
    }
  }

  /** True when this project's cache is missing, stale, or stands for the wrong thing. */
  function needsResolve(
    project: { name: string; directory: string | null; iconPath: string | null; faviconUrl: string | null; faviconSourceUrl: string | null; faviconFetchedAt: number | null },
    resources: readonly ProjectResource[],
    now: number
  ): boolean {
    // Pixel is drawn from the sprite, so the only work left is clearing a mark
    // this project should never have had.
    if (isPixelProject(project) && !project.iconPath) return Boolean(project.faviconUrl || project.faviconSourceUrl)
    if (project.faviconFetchedAt == null) return true
    const kind = iconSourceKind(project.faviconSourceUrl)
    // A mark cached before vendor sites were refused is exactly the Octocat this
    // rule exists to get rid of: re-resolve it now rather than in a week.
    if (kind === 'vendor') return true
    // Likewise a local file cached before vendor brand assets were excluded: the
    // borrowed `github-logo.svg` goes now, not in a week's time. Only the file's
    // own name is tested — the folders above it are the user's, not the repo's.
    if (!project.iconPath && kind === 'file' && isVendorBrandPath(project.faviconSourceUrl?.split('/').pop() ?? '')) return true
    // A site mark stops standing for the project the moment the site changes or
    // is removed. Marks from a file, an avatar or a drawing only age out.
    if (kind === 'web' && pickFaviconSource(resources)?.pageUrl !== project.faviconSourceUrl) return true
    return now - project.faviconFetchedAt > (project.faviconUrl ? HIT_TTL_MS : MISS_TTL_MS)
  }

  /**
   * Bring every project's cached favicon up to date, skipping the ones that were
   * resolved recently. Runs one project at a time: this is background polish, it
   * must never look like a burst of outbound traffic.
   */
  async function refreshProjectFavicons(options: ResolveOptions = {}): Promise<number> {
    const now = options.now ?? Date.now()
    if (disposed) return 0
    const rows = host.listProjects()
    let resolvedCount = 0
    for (const project of rows) {
      if (disposed) break
      const resources = host.readResources(project.id)
      if (!needsResolve(project, resources, now)) continue
      await resolveProjectFavicon(project.id, { ...options, now })
      resolvedCount += 1
    }
    return resolvedCount
  }

  /**
   * Outbound favicon traffic only ever starts from the process that owns the
   * durable database (the daemon), and never from a test or a one-off script:
   * everything implicit stays inert until that process opts in.
   */
  let autoRefreshEnabled = false

  /**
   * Fire-and-forget refresh for one project after its resources changed. Favicon
   * lookup must never make a resource edit fail or wait on the network.
   */
  function scheduleProjectFaviconRefresh(projectId: string, options: ResolveOptions = {}): void {
    if (disposed) return
    resolveGeneration.delete(projectId)
    // Persist invalidation even when shutdown interrupts the asynchronous lookup.
    host.invalidateCache(projectId)
    if (!autoRefreshEnabled) return
    void resolveProjectFavicon(projectId, options).catch(() => {})
  }

  /** Sweep every half hour so a site that changed its mark eventually catches up. */
  const SWEEP_INTERVAL_MS = 30 * 60 * 1000

  /**
   * Start the background sweep that backfills favicons for projects that already
   * existed before this feature. Returns a stop function.
   */
  function startProjectFaviconLoop(options: ResolveOptions = {}): () => void {
    if (disposed) return () => {}
    if (stopLoop) return stopLoop
    autoRefreshEnabled = true
    let running = false
    const tick = (): void => {
      if (running) return
      running = true
      void refreshProjectFavicons(options)
        .catch((err) => console.warn('[atelier] favicon refresh failed:', err instanceof Error ? err.message : err))
        .finally(() => { running = false })
    }
    // Let startup settle before touching the network.
    const first = setTimeout(tick, 5_000)
    const timer = setInterval(tick, SWEEP_INTERVAL_MS)
    first.unref?.()
    timer.unref?.()
    stopLoop = () => {
      stopLoop = undefined
      autoRefreshEnabled = false
      clearTimeout(first)
      clearInterval(timer)
    }
    return stopLoop
  }

  return {
    resolveProjectFavicon, refreshProjectFavicons, scheduleProjectFaviconRefresh, startProjectFaviconLoop,
    dispose() {
      disposed = true
      stopLoop?.()
      resolveGeneration.clear()
    }
  }
}
