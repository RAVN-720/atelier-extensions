import {
  FAVICON_MAX_BYTES, transfers,
  FAVICON_MAX_REDIRECTS,
  isBlockedHostname,
  isBlockedIpAddress,
  isFaviconContentType,
  isIpLiteral,
  isOwnerAvatarUrl,
  isVendorIconHost,
  parseIconLinks,
  pickFaviconSource,
  pickVendorAvatarUrls
} from './host'
import type { FaviconHost, LocalIconCandidate, ProjectResource } from './host'

const REQUEST_TIMEOUT_MS = transfers.transferLimit(0), MAX_HTML_BYTES = transfers.transferLimit(1)

/** A response body, however the fetch implementation chooses to hand it over. */
type BodyLike =
  | AsyncIterable<Uint8Array>
  | { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(): unknown; releaseLock?(): void } }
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
  return `data:${mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`
}

interface Remote {
  fetchImpl: FetchLike
  lookupImpl: LookupLike
  decode: FaviconHost['decodePaintableIcon']
  lifetime: AbortSignal
}

// DNS and custom transports may not observe socket cancellation. Settle the
// caller independently, then fence any late completion before its next effect.
async function withTimeout(lifetime: AbortSignal, run: (controller: AbortController) => Promise<string | null>) {
  if (lifetime.aborted) return null
  const controller = new AbortController()
  let stop!: () => void
  const stopped = new Promise<null>(resolve => { stop = () => { resolve(null); controller.abort() } })
  const timer = setTimeout(stop, REQUEST_TIMEOUT_MS)
  lifetime.addEventListener('abort', stop, { once: true })
  try { return await Promise.race([run(controller), stopped]) }
  catch { return null }
  finally { clearTimeout(timer); lifetime.removeEventListener('abort', stop) }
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

async function* streamChunks(response: FaviconResponse, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const body = response.body
  if (!body) { yield new Uint8Array(await response.arrayBuffer()); return }
  if (!('getReader' in body)) { yield* body; return }
  const reader = body.getReader()
  const cancel = () => {
    try { void Promise.resolve(reader.cancel?.()).catch(() => {}) } catch { /* closed */ }
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) return
      if (value) yield value
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) cancel()
    reader.releaseLock?.()
  }
}

// Copy each chunk before the next read. A stream can reuse its transport
// buffer or expose a tiny view backed by a much larger allocation.
async function readCapped(response: FaviconResponse, controller: AbortController, page: boolean) {
  const cap = page ? MAX_HTML_BYTES : FAVICON_MAX_BYTES
  const declared = !page && response.headers.get('content-length')?.trim()
  if (declared && /^\d+$/.test(declared) && transfers.bodyEnd(false, 0, Number(declared)) < 0) {
    controller.abort()
    discard(response)
    return null
  }
  let bytes = new Uint8Array(0), total = 0, end = 0
  for await (const chunk of streamChunks(response, controller.signal)) {
    if (controller.signal.aborted) return null
    end = transfers.bodyEnd(page, total, chunk.byteLength)
    if (end === -1) break
    const next = Math.abs(end)
    if (next > bytes.length) {
      const grown = new Uint8Array(transfers.grow(next, bytes.length, cap))
      grown.set(bytes)
      bytes = grown
    }
    bytes.set(end < 0 ? chunk.subarray(0, next - total) : chunk, total)
    total = next
    if (end < 0) break
  }
  if (controller.signal.aborted) return null
  // Exit iteration before aborting so an oversized HTML head remains usable.
  if (end < 0) { controller.abort(); discard(response) }
  return end === -1 ? null : total === bytes.length ? bytes : bytes.slice(0, total)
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
    if (signal.aborted || !allow(current)) return null
    const addresses = await resolvePublicAddresses(current, lookupImpl)
    if (!addresses || signal.aborted) return null
    const response = await fetchImpl(current.toString(), { signal, redirect: 'manual', addresses })
    if (signal.aborted) { discard(response); return null }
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

// A single guarded path for pages, declared icons and code-host avatars.
// Even a transport that followed redirects must pass the final URL check.
function fetchSource(url: string, remote: Remote, kind: 'page' | 'icon' | 'avatar') {
  const page = kind === 'page'
  const allow = (candidate: URL) => isFetchableIconUrl(candidate, kind === 'avatar')
  return withTimeout(remote.lifetime, async controller => {
    const response = await guardedFetch(url, remote.fetchImpl, remote.lookupImpl, controller.signal, allow)
    if (!response) return null
    if (!response.ok || controller.signal.aborted) { discard(response); return null }
    const type = response.headers.get('content-type') ?? ''
    if (!isAllowedFinalUrl(response.url, allow)
      || !(page ? /text\/html|application\/xhtml/i.test(type) : isFaviconContentType(type))) {
      discard(response)
      return null
    }
    const bytes = await readCapped(response, controller, page)
    if (!bytes?.length || remote.lifetime.aborted) return null
    if (page) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
    if (!await remote.decode(bytes, type) || controller.signal.aborted) return null
    return dataUrl(type, bytes)
  })
}

function isAllowedFinalUrl(url: string | undefined, allow: (url: URL) => boolean): boolean {
  if (!url) return true
  try { return allow(new URL(url)) } catch { return false }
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
  const lifetime = new AbortController()
  let disposed = false
  let stopLoop: (() => void) | undefined

  // Keep only derived sources across awaits. Hosts can reuse and mutate their rows.
  function sources(id: string, directory: string | null) {
    const rows = host.readResources(id)
    return { roots: projectIconRoots(directory, rows), webSource: pickFaviconSource(rows), avatars: pickVendorAvatarUrls(rows) }
  }

  const same = (a: string[], b: string[]) => a.length === b.length && a.every((value, i) => value === b[i])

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
    { roots, webSource, avatars }: ReturnType<typeof sources>,
    remote: Remote
  ): Promise<IconResolution | null> {
    if (project.iconPath) {
      const pinned = await readPinnedProjectIcon(project.iconPath, roots)
      if (pinned) return { url: pinned.url, sourceKey: `file://${pinned.path}` }
    }
    if (isPixelProject(project)) return null
    const local = roots.length > 0 ? findLocalIconCandidates(roots) : []

    const logo = await firstLocalIcon(candidatesOfTier(local, 'logo'))
    if (logo) return logo

    if (webSource) {
      const html = await fetchSource(webSource.pageUrl, remote, 'page')
      if (disposed) return null
      const candidates = html ? parseIconLinks(html, webSource.pageUrl) : []
      candidates.push(`${webSource.origin}/favicon.ico`)
      for (const candidate of candidates) {
        if (disposed) return null
        const url = await fetchSource(candidate, remote, 'icon')
        if (url) return { url, sourceKey: webSource.pageUrl }
      }
    }

    if (disposed) return null
    const lesser = await firstLocalIcon([...candidatesOfTier(local, 'icon'), ...candidatesOfTier(local, 'avatar')])
    if (lesser) return lesser

    for (const avatar of avatars) {
      if (disposed) return null
      const url = await fetchSource(avatar, remote, 'avatar')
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
    const project = requestProject(projectId)
    if (!project) return null

    // A fresh token prevents an old completion from matching a later lookup
    // after the previous token was removed.
    const generation = Symbol()
    resolveGeneration.set(projectId, generation)

    try {
      const initial = sources(projectId, project.directory)
      const found = await resolveIconSources(project, initial, { fetchImpl, lookupImpl, decode: decodePaintableIcon, lifetime: lifetime.signal })
      if (disposed) return null
      const resolution: IconResolution | null = found ?? (isPixelProject(project) ? null : {
        url: generateProjectMonogramIcon(project.name, project.color),
        sourceKey: monogramSourceKey(project.name, project.color)
      })
      const url = resolution?.url ?? null
      const sourceKey = resolution?.sourceKey ?? null

      // Latest intent wins: a newer resolve for this project, or a resource edit
      // that moved the project to another site while we were waiting, both make
      // this answer stale. Drop it instead of overwriting fresher truth.
      if (resolveGeneration.get(projectId) !== generation) return url

      const stored = host.readProject(projectId)
      if (!stored || stored.name !== project.name || stored.color !== project.color ||
          stored.directory !== project.directory || stored.iconPath !== project.iconPath) return url
      const current = sources(projectId, stored.directory)
      if (initial.webSource?.pageUrl !== current.webSource?.pageUrl || initial.webSource?.origin !== current.webSource?.origin ||
          !same(initial.roots, current.roots) || !same(initial.avatars, current.avatars)) return url
      const changed = url !== stored.faviconUrl || sourceKey !== stored.faviconSourceUrl
      host.writeCache(projectId, { faviconUrl: url, faviconSourceUrl: sourceKey, faviconFetchedAt: now })
      if (changed) host.changed(projectId)
      return url
    } finally {
      if (resolveGeneration.get(projectId) === generation) resolveGeneration.delete(projectId)
    }
  }

  // Keep the complete cache row out of the suspended request. The write
  // still re-reads the current row and checks all inputs on completion.
  function requestProject(id: string) {
    const row = host.readProject(id)
    return row && { name: row.name, directory: row.directory, color: row.color, iconPath: row.iconPath }
  }

  // A sweep can span many asynchronous reads. Preserve its order and initial
  // cache facts without pinning every cached data URL and full project row.
  const sweep = () => host.listProjects().map(({ id, name, directory, iconPath, faviconUrl, faviconFetchedAt, faviconSourceUrl }) =>
    ({ id, name, directory, iconPath, hit: !!faviconUrl, fetched: faviconFetchedAt, source: faviconSourceUrl }))

  function needsResolve(project: ReturnType<typeof sweep>[number], resources: readonly ProjectResource[], now: number): boolean {
    const { source, fetched, hit } = project
    const pixel = isPixelProject(project), pinned = !!project.iconPath
    const kind = (pixel && !pinned) || fetched == null ? 'none' : iconSourceKind(source)
    const changed = kind === 'web' ? pickFaviconSource(resources)?.pageUrl !== source
      : !pinned && kind === 'file' && isVendorBrandPath(source?.split('/').pop() ?? '')
    return !!transfers.refresh(pixel, pinned, hit, !!source, fetched != null, kind === 'vendor', changed, now - (fetched ?? now))
  }

  /**
   * Bring every project's cached favicon up to date, skipping the ones that were
   * resolved recently. Runs one project at a time: this is background polish, it
   * must never look like a burst of outbound traffic.
   */
  async function refreshProjectFavicons(options: ResolveOptions = {}): Promise<number> {
    const now = options.now ?? Date.now()
    if (disposed) return 0
    const rows = sweep()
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
  const SWEEP_INTERVAL_MS = transfers.transferLimit(2)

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
    const first = setTimeout(tick, transfers.transferLimit(3))
    const timer = setInterval(tick, SWEEP_INTERVAL_MS)
    first.unref?.()
    timer.unref?.()
    const stop = () => {
      if (stopLoop !== stop) return
      stopLoop = undefined
      autoRefreshEnabled = false
      clearTimeout(first)
      clearInterval(timer)
    }
    stopLoop = stop
    return stop
  }

  return {
    resolveProjectFavicon, refreshProjectFavicons, scheduleProjectFaviconRefresh, startProjectFaviconLoop,
    dispose() {
      disposed = true
      lifetime.abort()
      stopLoop?.()
      resolveGeneration.clear()
    }
  }
}
