import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { activate, createProjectFaviconService, nodeFetch, type FetchLike, type LookupLike } from '../src'
import { FAVICON_MAX_BYTES, isOwnerAvatarUrl, isVendorIconHost } from '../src/host'
import type { FaviconProject, LocalIconCandidate, ProjectResource, ProjectResourceKind } from '../src/host'
import { JPEG_1X1, MALFORMED_SVG, SVG_DOCUMENT, TRUNCATED_PNG, WRONG_NAMESPACE_SVG, forgedIco, pngBytes } from './images'

const PNG = pngBytes(1), PNG_TWO = pngBytes(2), JPEG = JPEG_1X1, SVG = SVG_DOCUMENT
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'atelier-favicon-')))
afterAll(() => rmSync(dataDir, { recursive: true, force: true }))

// The daemon supplies these capabilities. Native decoder and file-root safety
// have their own host tests; this fixture records acquisitions and decisions.
const projects = new Map<string, FaviconProject>()
const resources = new Map<string, ProjectResource & { id: string; projectId: string }>()
const checkouts = new Map<string, string[]>()
const events: { channel: string; payload: unknown }[] = []
let seq = 0

function row(id: string): FaviconProject {
  return { ...projects.get(id)! }
}
function patchProject(id: string, patch: Partial<FaviconProject>): void {
  projects.set(id, { ...row(id), ...patch })
}
function makeProject(overrides: Partial<FaviconProject> = {}): string {
  const id = `fav-${++seq}`
  projects.set(id, { id, name: id, color: 'sage', directory: null, iconPath: null,
    faviconUrl: null, faviconSourceUrl: null, faviconFetchedAt: null, ...overrides })
  return id
}
function saveResource(resource: ProjectResource & { id: string; projectId: string; label?: string; createdAt?: number; updatedAt?: number }): void {
  resources.set(resource.id, resource)
}
function addResource(projectId: string, kind: ProjectResourceKind, url: string | null): void {
  saveResource({ id: `${projectId}-resource-${++seq}`, projectId, kind, url, path: null, sortOrder: 0 })
}
function removeResources(projectId: string): void {
  for (const resource of resources.values()) if (resource.projectId === projectId) resources.delete(resource.id)
}
function makeCheckout(files: Record<string, string | Uint8Array>): string {
  const root = mkdtempSync(join(dataDir, 'checkout-'))
  checkouts.set(root, Object.keys(files))
  for (const [path, body] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body)
  }
  return root
}
const dataUrl = (mime: string, data: Uint8Array | string) => `data:${mime};base64,${Buffer.from(typeof data === 'string' ? new TextEncoder().encode(data) : data).toString('base64')}`
const monogramSourceKey = (name: string, color: string | null | undefined) => `atelier:monogram/${name}/${color ?? ''}`
const generateProjectMonogramIcon = (name: string, color: string | null | undefined) => dataUrl('image/svg+xml', monogramSourceKey(name, color))
const drawnFor = (id: string) => generateProjectMonogramIcon(row(id).name, row(id).color)
const isVendorBrandPath = (path: string) => /github|octocat/.test(path)

const iconImage = {
  async decodePaintableIcon(bytes: Uint8Array): Promise<boolean> {
    const data = Buffer.from(bytes), text = data.toString('utf8')
    return [PNG, PNG_TWO, JPEG].some(image => data.equals(image)) ||
      (text.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && !text.includes('<g></svg>') && /(?:<\/svg>|\/>)$/.test(text))
  }
}
async function readLocalIconFile(path: string): Promise<string | null> {
  try {
    const bytes = readFileSync(path)
    if (!await iconImage.decodePaintableIcon(bytes)) return null
    return dataUrl(path.endsWith('.svg') ? 'image/svg+xml' : 'image/png', bytes)
  } catch { return null }
}
function inside(root: string, path: string): boolean {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child)
}
async function readPinnedProjectIcon(path: string, roots: readonly string[]) {
  for (const root of roots) {
    try {
      const real = realpathSync(resolve(root, path))
      if (!inside(root, real)) continue
      const data = await readLocalIconFile(real)
      if (data) return { url: data, path: real }
    } catch { /* Fixture candidate does not exist. */ }
  }
  return null
}
function findLocalIconCandidates(roots: readonly string[]): LocalIconCandidate[] {
  return roots.flatMap(root => (checkouts.get(root) ?? []).flatMap(path => {
    if (isVendorBrandPath(path)) return []
    const tier = path.includes('logo') ? 'logo' : path.includes('avatar') ? 'avatar' : path.includes('icon') ? 'icon' : null
    return tier ? [{ path: join(root, path), tier, score: 1 }] : []
  }))
}
const host = {
  readProject: (id: string) => projects.has(id) ? row(id) : undefined,
  listProjects: () => [...projects.keys()].map(row),
  readResources: (id: string) => [...resources.values()].filter(resource => resource.projectId === id),
  writeCache: patchProject,
  invalidateCache: (id: string) => patchProject(id, { faviconFetchedAt: null }),
  changed: (projectId: string) => events.push({ channel: 'project:changed', payload: { projectId } }),
  generateProjectMonogramIcon, monogramSourceKey, isVendorBrandPath,
  isPixelProject: (project: Pick<FaviconProject, 'name'>) => project.name.toLowerCase() === 'atelier',
  iconSourceKind(source: string | null | undefined) {
    if (!source) return 'none' as const
    if (source.startsWith('atelier:monogram/')) return 'monogram' as const
    if (source.startsWith('file://')) return 'file' as const
    if (isOwnerAvatarUrl(source)) return 'avatar' as const
    return isVendorIconHost(new URL(source).hostname) ? 'vendor' as const : 'web' as const
  },
  projectIconRoots: (directory: string | null, rows: readonly ProjectResource[]) =>
    [directory, ...rows.map(resource => resource.path)].filter((root): root is string => root !== null),
  findLocalIconCandidates,
  candidatesOfTier: (candidates: readonly LocalIconCandidate[], tier: LocalIconCandidate['tier']) => candidates.filter(candidate => candidate.tier === tier),
  readLocalIconFile, readPinnedProjectIcon,
  decodePaintableIcon: (bytes: Uint8Array) => iconImage.decodePaintableIcon(bytes)
}
let service: ReturnType<typeof createProjectFaviconService>
beforeEach(() => {
  projects.clear()
  resources.clear()
  checkouts.clear()
  events.length = 0
  service = createProjectFaviconService(host)
})
afterEach(() => service.dispose())
const resolveProjectFavicon: typeof service.resolveProjectFavicon = (...args) => service.resolveProjectFavicon(...args)
const refreshProjectFavicons: typeof service.refreshProjectFavicons = (...args) => service.refreshProjectFavicons(...args)
const scheduleProjectFaviconRefresh: typeof service.scheduleProjectFaviconRefresh = (...args) => service.scheduleProjectFaviconRefresh(...args)

/** Every hostname answers with a public address unless a test says otherwise. */
const PUBLIC_IP = '93.184.216.34'
const publicLookup: LookupLike = async () => [{ address: PUBLIC_IP }]
/** A resolver a hostile site controls: the name is public, the answer is not. */
function lookupWith(map: Record<string, string>): LookupLike {
  return vi.fn(async (hostname: string) => [{ address: map[hostname] ?? PUBLIC_IP }])
}

interface Route {
  type?: string
  body?: Uint8Array | string
  status?: number
  location?: string
  contentLength?: string
  /** Serve the body in slices, so a test can watch how much is actually pulled. */
  chunkBytes?: number
}

type StubFetch = FetchLike & { mock: { calls: unknown[][] }; pulled: Map<string, number> }

/**
 * A fetch stand-in: routed URL -> response, everything else is a 404. Bodies
 * are streamed, and `pulled` records how many bytes each URL actually handed
 * over, so a test can prove the reader stopped at the cap instead of buffering
 * the whole thing first.
 */
function stubFetch(routes: Record<string, Route>): StubFetch {
  // Keys are normalized so a route written as `https://x.example` still
  // answers the `https://x.example/` the resolver actually requests.
  const table = new Map(Object.entries(routes).map(([key, value]) => [new URL(key).toString(), value]))
  const pulled = new Map<string, number>()
  const impl = vi.fn(async (url: string) => {
    const key = new URL(url).toString()
    const hit = table.get(key)
    if (!hit) {
      return { ok: false, status: 404, headers: { get: () => null }, body: null, arrayBuffer: async () => new ArrayBuffer(0) }
    }
    const status = hit.status ?? 200
    const bytes = typeof hit.body === 'string' ? new TextEncoder().encode(hit.body) : (hit.body ?? new Uint8Array(0))
    const headers = {
      get: (name: string) => {
        const lower = name.toLowerCase()
        if (lower === 'content-type') return hit.type ?? null
        if (lower === 'location') return hit.location ?? null
        if (lower === 'content-length') return hit.contentLength ?? null
        return null
      }
    }
    const chunk = hit.chunkBytes ?? bytes.byteLength ?? 0
    async function* body(): AsyncGenerator<Uint8Array> {
      for (let offset = 0; offset < bytes.byteLength; offset += Math.max(chunk, 1)) {
        const slice = bytes.subarray(offset, offset + Math.max(chunk, 1))
        pulled.set(key, (pulled.get(key) ?? 0) + slice.byteLength)
        yield slice
      }
    }
    return {
      ok: status < 400,
      status,
      headers,
      body: bytes.byteLength > 0 ? body() : null,
      arrayBuffer: async () => {
        pulled.set(key, (pulled.get(key) ?? 0) + bytes.byteLength)
        return bytes.slice().buffer
      }
    }
  })
  return Object.assign(impl as unknown as StubFetch, { pulled })
}


describe('resolveProjectFavicon', () => {
  it('stores the icon a site declares as a data URL and announces the change', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://site.example/app')
    const fetchImpl = stubFetch({
      'https://site.example/app': { type: 'text/html', body: '<link rel="icon" sizes="64x64" href="/mark.png">' },
      'https://site.example/mark.png': { type: 'image/png', body: PNG }
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup, now: 1_000 })

    expect(resolved).toBe(`data:image/png;base64,${Buffer.from(PNG).toString('base64')}`)
    expect(row(id)).toMatchObject({ faviconUrl: resolved, faviconSourceUrl: 'https://site.example/app', faviconFetchedAt: 1_000 })
    expect(events).toContainEqual({ channel: 'project:changed', payload: { projectId: id } })
  })

  it('falls back to /favicon.ico when the page declares nothing', async () => {
    const id = makeProject()
    addResource(id, 'deploy', 'https://plain.example')
    const fetchImpl = stubFetch({
      'https://plain.example': { type: 'text/html', body: '<html><head></head></html>' },
      'https://plain.example/favicon.ico': { type: 'image/x-icon', body: PNG }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toMatch(/^data:image\/x-icon;base64,/)
  })

  it('keeps the chosen icon when the site answers with something no <img> can paint', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://broken.example')
    const fetchImpl = stubFetch({
      'https://broken.example': { type: 'text/html', body: '<link rel="icon" href="/mark.png">' },
      'https://broken.example/mark.png': { type: 'text/html', body: '<h1>404</h1>' },
      'https://broken.example/favicon.ico': { type: 'text/html', body: '<h1>404</h1>' }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup, now: 5_000 })).resolves.toBe(drawnFor(id))
    // The attempt is still recorded, so a dead site is not re-fetched every launch.
    expect(row(id)).toMatchObject({ faviconUrl: drawnFor(id), faviconFetchedAt: 5_000 })
  })

  it('draws a mark for a project with no web resource, and never calls out', async () => {
    const id = makeProject()
    addResource(id, 'repo', null)
    const fetchImpl = stubFetch({})

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(row(id).faviconSourceUrl).toMatch(/^atelier:monogram\//)
  })

  it('drops a cached favicon once the site it stood for is gone', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://gone.example')
    const fetchImpl = stubFetch({
      'https://gone.example': { type: 'text/html', body: '<link rel="icon" href="/i.png">' },
      'https://gone.example/i.png': { type: 'image/png', body: PNG }
    })
    await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })
    expect(row(id).faviconUrl).not.toBeNull()

    removeResources(id)
    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
    expect(row(id).faviconSourceUrl).toMatch(/^atelier:monogram\//)
  })

  it('survives a site that never answers', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://timeout.example')
    const fetchImpl = vi.fn(async () => { throw new Error('ECONNREFUSED') }) as unknown as FetchLike

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
  })
})

/* A repository host has exactly one mark and lends it to every project on it.
   That is how a rail of six projects ended up as six identical Octocats, so
   the resolver refuses a vendor mark outright and keeps looking for something
   the project actually owns. */
describe('resolveProjectFavicon identity rules', () => {
  it('gives Atelier itself no cached image at all — it wears Pixel', async () => {
    const id = makeProject({ name: 'Atelier' })
    addResource(id, 'website', 'https://atelier.example')
    const fetchImpl = stubFetch({
      'https://atelier.example': { type: 'text/html', body: '<link rel="icon" href="/i.png">' },
      'https://atelier.example/i.png': { type: 'image/png', body: PNG }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(row(id)).toMatchObject({ faviconUrl: null, faviconSourceUrl: null })
  })

  it('clears a GitHub mark Atelier was already wearing', async () => {
    const id = makeProject({ name: 'Atelier' })
    patchProject(id, { faviconUrl: 'data:image/x-icon;base64,AAAB', faviconSourceUrl: 'https://github.com/ACMECorp/atelier', faviconFetchedAt: 1 })

    await resolveProjectFavicon(id, { fetchImpl: stubFetch({}), lookupImpl: publicLookup, now: 2 })

    expect(row(id)).toMatchObject({ faviconUrl: null, faviconSourceUrl: null })
    expect(events).toContainEqual({ channel: 'project:changed', payload: { projectId: id } })
  })

  it('never borrows the code host\'s own favicon for a repository', async () => {
    const id = makeProject()
    addResource(id, 'repo', 'https://github.com/ACMECorp/pal-foms')
    const fetchImpl = stubFetch({
      'https://github.com/ACMECorp/pal-foms': { type: 'text/html', body: '<link rel="icon" href="/favicon.svg">' },
      'https://github.com/favicon.svg': { type: 'image/svg+xml', body: '<svg/>' },
      'https://github.com/favicon.ico': { type: 'image/x-icon', body: PNG }
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(resolved).not.toMatch(/x-icon/)
    expect(fetchImpl.mock.calls.map((call) => call[0])).not.toContain('https://github.com/favicon.ico')
  })

  it('prefers a logo committed in the checkout over the site favicon', async () => {
    const root = makeCheckout({
      'public/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'src/favicon.ico': 'x'
    })
    const id = makeProject({ directory: root })
    addResource(id, 'website', 'https://site.example')
    const fetchImpl = stubFetch({
      'https://site.example': { type: 'text/html', body: '<link rel="icon" href="/i.png">' },
      'https://site.example/i.png': { type: 'image/png', body: PNG }
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(resolved).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(row(id).faviconSourceUrl).toBe(`file://${root}/public/logo.svg`)
    // Nothing was fetched: the project already had its own answer on disk.
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('finds a logo through a resource path when the project has no directory', async () => {
    const root = makeCheckout({ 'assets/logo.png': PNG })
    const id = makeProject()
    const now = Date.now()
    saveResource({
      id: `${id}-checkout`, projectId: id, kind: 'repo', label: '',
      url: 'https://github.com/ACMECorp/thing', path: root, sortOrder: 0, createdAt: now, updatedAt: now
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl: stubFetch({}), lookupImpl: publicLookup })

    expect(resolved).toBe(`data:image/png;base64,${Buffer.from(PNG).toString('base64')}`)
  })

  it('falls to the owner avatar when the checkout and the site give nothing', async () => {
    const id = makeProject()
    addResource(id, 'repo', 'https://github.com/ACMECorp/thing')
    const fetchImpl = stubFetch({
      'https://github.com/ACMECorp.png?size=128': { type: 'image/jpeg', body: PNG }
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(resolved).toMatch(/^data:image\/jpeg;base64,/)
    expect(row(id).faviconSourceUrl).toBe('https://github.com/ACMECorp.png?size=128')
  })

  it('prefers a local icon file to the owner avatar', async () => {
    const root = makeCheckout({ 'app/icon.png': PNG })
    const id = makeProject({ directory: root })
    addResource(id, 'repo', 'https://github.com/ACMECorp/thing')
    const fetchImpl = stubFetch({
      'https://github.com/ACMECorp.png?size=128': { type: 'image/jpeg', body: PNG }
    })

    await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(row(id).faviconSourceUrl).toBe(`file://${root}/app/icon.png`)
  })

  it('draws a monogram once nothing can be borrowed, and keeps drawing the same one', async () => {
    const id = makeProject({ name: 'Music Center', color: 'sky' })
    const fetchImpl = stubFetch({})

    const first = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup, now: 1_000 })
    const second = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup, now: 2_000 })

    expect(first).toBe(generateProjectMonogramIcon('Music Center', 'sky'))
    expect(second).toBe(first)
    // Stored, not recomputed at draw time: the renderer just paints the row.
    expect(row(id).faviconUrl).toBe(first)
  })

  it('leaves an owner avatar alone on the next sweep, though it lives on GitHub', async () => {
    const id = makeProject()
    addResource(id, 'repo', 'https://github.com/ACMECorp/thing')
    const fetchImpl = stubFetch({
      'https://github.com/ACMECorp.png?size=128': { type: 'image/jpeg', body: PNG }
    })
    await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup, now: 1_000 })
    const calls = fetchImpl.mock.calls.length

    await refreshProjectFavicons({ fetchImpl, lookupImpl: publicLookup, now: 1_000 })

    expect(fetchImpl.mock.calls.length).toBe(calls)
    expect(row(id).faviconSourceUrl).toBe('https://github.com/ACMECorp.png?size=128')
  })

  it('replaces a GitHub mark cached before the rule existed, on the next sweep', async () => {
    const id = makeProject()
    addResource(id, 'repo', 'https://github.com/ACMECorp/thing')
    const weekOld = 10_000
    patchProject(id, { faviconUrl: 'data:image/x-icon;base64,AAAB', faviconSourceUrl: 'https://github.com/ACMECorp/thing', faviconFetchedAt: weekOld })
    const fetchImpl = stubFetch({
      'https://github.com/ACMECorp.png?size=128': { type: 'image/jpeg', body: PNG }
    })

    // Same clock as the cache entry: only the vendor source makes it stale.
    expect(await refreshProjectFavicons({ fetchImpl, lookupImpl: publicLookup, now: weekOld })).toBeGreaterThanOrEqual(1)

    expect(row(id).faviconUrl).toMatch(/^data:image\/jpeg;base64,/)
    expect(row(id).faviconSourceUrl).not.toContain('/ACMECorp/thing')
  })
})

describe('sources that must never become a mark', () => {
  it('refuses an icon the project\'s own page points at a vendor for', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://site.example')
    // The site is the project's, but the mark it declares is GitHub's. The
    // source check never sees this one: only the candidate URL is a vendor.
    const fetchImpl = stubFetch({
      'https://site.example': { type: 'text/html', body: '<link rel="icon" href="https://github.githubassets.com/favicons/favicon.svg">' },
      'https://github.githubassets.com/favicons/favicon.svg': { type: 'image/svg+xml', body: SVG },
      'https://site.example/favicon.ico': { type: 'image/x-icon', body: PNG }
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(fetchImpl.mock.calls.map((call) => call[0])).not.toContain('https://github.githubassets.com/favicons/favicon.svg')
    // It fell through to the site's own /favicon.ico instead.
    expect(resolved).toMatch(/^data:image\/x-icon;base64,/)
  })

  it('refuses a mark a redirect hands off to a vendor', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://redirects.example')
    const fetchImpl = stubFetch({
      'https://redirects.example': { type: 'text/html', body: '<link rel="icon" href="/mark.svg">' },
      'https://redirects.example/mark.svg': { status: 302, location: 'https://github.com/favicon.svg' },
      'https://github.com/favicon.svg': { type: 'image/svg+xml', body: SVG },
      'https://redirects.example/favicon.ico': { status: 404 }
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(fetchImpl.mock.calls.map((call) => call[0])).not.toContain('https://github.com/favicon.svg')
    expect(resolved).toBe(drawnFor(id))
  })

  it('refuses to mine a vendor\'s page when the project site redirects onto it', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://moved.example')
    const fetchImpl = stubFetch({
      'https://moved.example': { status: 301, location: 'https://github.com/ACMECorp/moved' },
      'https://github.com/ACMECorp/moved': { type: 'text/html', body: '<link rel="icon" href="/favicon.svg">' },
      'https://github.com/favicon.svg': { type: 'image/svg+xml', body: SVG }
    })

    await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(fetchImpl.mock.calls.map((call) => call[0])).not.toContain('https://github.com/ACMECorp/moved')
    expect(row(id).faviconUrl).toBe(drawnFor(id))
  })

  // What an `<img>` can paint is `icon-image`'s question, answered there rule
  // by rule. What matters here is that a refused candidate is walked past to
  // the next source - from the checkout and from the site alike - rather than
  // cached in front of everything below it.
  it.each([
    ['a checkout logo', { 'public/logo.svg': MALFORMED_SVG }, {}],
    ['a site icon and its /favicon.ico', {}, {
      'https://forged.example': { type: 'text/html', body: '<link rel="icon" href="/mark.svg">' },
      'https://forged.example/mark.svg': { type: 'image/svg+xml', body: WRONG_NAMESPACE_SVG },
      'https://forged.example/favicon.ico': { type: 'image/x-icon', body: forgedIco() }
    }]
  ] as const)('walks past %s that no <img> can paint, on to the owner avatar', async (_name, files, site) => {
    const root = makeCheckout(files)
    const id = makeProject({ directory: root })
    if (Object.keys(site).length > 0) addResource(id, 'website', 'https://forged.example')
    addResource(id, 'repo', 'https://github.com/ACMECorp/thing')
    const fetchImpl = stubFetch({
      ...site,
      'https://github.com/ACMECorp.png?size=128': { type: 'image/jpeg', body: JPEG }
    })

    await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })

    expect(row(id).faviconSourceUrl).toBe('https://github.com/ACMECorp.png?size=128')
  })

  it('draws a mark when every candidate turns out to be undecodable', async () => {
    const root = makeCheckout({ 'public/logo.png': TRUNCATED_PNG, 'app/icon.svg': '<svg><path d="M0' })
    const id = makeProject({ directory: root })
    addResource(id, 'website', 'https://lies.example')
    const fetchImpl = stubFetch({
      'https://lies.example': { type: 'text/html', body: '<link rel="icon" href="/mark.png">' },
      // Declares itself an image and is a 404 page underneath.
      'https://lies.example/mark.png': { type: 'image/png', body: '<h1>Not Found</h1>' },
      'https://lies.example/favicon.ico': { type: 'image/x-icon', body: '' }
    })

    expect(await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).toBe(drawnFor(id))
  })

  it('never lets a local GitHub brand asset become the mark', async () => {
    // Scored top tier by name — and refused, because it is the Octocat.
    const root = makeCheckout({ 'docs/github-logo.png': PNG, 'assets/octocat.svg': SVG })
    const id = makeProject({ directory: root })

    expect(await resolveProjectFavicon(id, { fetchImpl: stubFetch({}), lookupImpl: publicLookup })).toBe(drawnFor(id))
  })

  it('replaces a local GitHub brand asset cached before the rule existed', async () => {
    const root = makeCheckout({ 'docs/github-logo.png': PNG })
    const id = makeProject({ directory: root })
    const weekOld = 10_000
    patchProject(id, { faviconUrl: 'data:image/png;base64,AAAA', faviconSourceUrl: `file://${root}/docs/github-logo.png`, faviconFetchedAt: weekOld })

    // Same clock as the cache entry: only the borrowed mark makes it stale.
    await refreshProjectFavicons({ fetchImpl: stubFetch({}), lookupImpl: publicLookup, now: weekOld })

    expect(row(id).faviconUrl).toBe(drawnFor(id))
  })
})

describe('refreshProjectFavicons', () => {
  it('backfills projects that predate the feature and skips fresh ones', async () => {
    const stale = makeProject()
    addResource(stale, 'website', 'https://sweep.example')
    const untouched = makeProject()
    const fetchImpl = stubFetch({
      'https://sweep.example': { type: 'text/html', body: '<link rel="icon" href="/i.png">' },
      'https://sweep.example/i.png': { type: 'image/png', body: PNG }
    })

    expect(await refreshProjectFavicons({ fetchImpl, lookupImpl: publicLookup, now: 10_000 })).toBeGreaterThanOrEqual(1)
    expect(row(stale).faviconUrl).toMatch(/^data:image\/png;base64,/)
    // The one with nothing to borrow is not skipped either: it gets a drawn mark.
    expect(row(untouched).faviconUrl).toBe(drawnFor(untouched))

    // Second sweep at the same clock: nothing is stale, so nothing is re-fetched.
    expect(await refreshProjectFavicons({ fetchImpl, lookupImpl: publicLookup, now: 10_000 })).toBe(0)
  })

  it('re-resolves once the cached hit ages out', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://aging.example')
    const fetchImpl = stubFetch({
      'https://aging.example': { type: 'text/html', body: '<link rel="icon" href="/i.png">' },
      'https://aging.example/i.png': { type: 'image/png', body: PNG }
    })
    await resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup, now: 0 })

    const weekLater = 8 * 24 * 60 * 60 * 1000
    expect(await refreshProjectFavicons({ fetchImpl, lookupImpl: publicLookup, now: weekLater })).toBeGreaterThanOrEqual(1)
    expect(row(id).faviconFetchedAt).toBe(weekLater)
  })
})

/* A favicon lookup is the one place Atelier follows a URL a stranger wrote:
   the page picks the icon href and the host picks where a redirect lands. Both
   are treated as hostile input — nothing is requested until its destination is
   known to resolve to a public address. */
describe('resolveProjectFavicon SSRF guard', () => {
  it('refuses a declared icon whose hostname resolves to loopback', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://evil.example')
    const fetchImpl = stubFetch({
      'https://evil.example': { type: 'text/html', body: '<link rel="icon" href="https://inside.evil.example/admin">' },
      'https://inside.evil.example/admin': { type: 'image/png', body: PNG },
      'https://evil.example/favicon.ico': { type: 'image/png', body: PNG }
    })

    const resolved = await resolveProjectFavicon(id, {
      fetchImpl,
      lookupImpl: lookupWith({ 'inside.evil.example': '127.0.0.1' })
    })

    // It fell through to the origin's own /favicon.ico and never touched the
    // address behind the hostile name.
    expect(resolved).toMatch(/^data:image\/png;base64,/)
    const requested = fetchImpl.mock.calls.map((call) => call[0])
    expect(requested).not.toContain('https://inside.evil.example/admin')
  })

  it('refuses an icon on a host that resolves to the cloud metadata address', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://meta.example')
    const fetchImpl = stubFetch({
      'https://meta.example': { type: 'text/html', body: '<link rel="icon" href="https://meta.example/latest/meta-data">' }
    })

    await expect(resolveProjectFavicon(id, {
      fetchImpl,
      lookupImpl: lookupWith({ 'meta.example': '169.254.169.254' })
    })).resolves.toBe(drawnFor(id))
    // Even the page itself is never fetched once its name resolves inside.
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a host that resolves to a private address among public ones', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://mixed.example')
    const fetchImpl = stubFetch({ 'https://mixed.example': { type: 'text/html', body: '<html></html>' } })
    const lookupImpl: LookupLike = async () => [{ address: PUBLIC_IP }, { address: '10.0.0.5' }]

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl })).resolves.toBe(drawnFor(id))
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('re-checks every redirect hop and stops one that lands on a private network', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://hop.example')
    const fetchImpl = stubFetch({
      'https://hop.example': { type: 'text/html', body: '<link rel="icon" href="/mark.png">' },
      'https://hop.example/mark.png': { status: 302, location: 'https://internal.hop.example/mark.png' },
      'https://internal.hop.example/mark.png': { type: 'image/png', body: PNG },
      'https://hop.example/favicon.ico': { status: 404 }
    })

    await expect(resolveProjectFavicon(id, {
      fetchImpl,
      lookupImpl: lookupWith({ 'internal.hop.example': '192.168.1.10' })
    })).resolves.toBe(drawnFor(id))
    const requested = fetchImpl.mock.calls.map((call) => call[0])
    expect(requested).toContain('https://hop.example/mark.png')
    expect(requested).not.toContain('https://internal.hop.example/mark.png')
  })

  it('refuses a redirect that leaves http(s) entirely', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://scheme.example')
    const fetchImpl = stubFetch({
      'https://scheme.example': { type: 'text/html', body: '<link rel="icon" href="/mark.png">' },
      'https://scheme.example/mark.png': { status: 301, location: 'file:///favicon-fixture-only.txt' },
      'https://scheme.example/favicon.ico': { status: 404 }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
    expect(fetchImpl.mock.calls.map((call) => call[0])).not.toContain('file:///favicon-fixture-only.txt')
  })

  it('accepts a cross-origin icon served from a public CDN', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://brand.example')
    const fetchImpl = stubFetch({
      'https://brand.example': { type: 'text/html', body: '<link rel="icon" href="https://assets.cdn.example/brand/mark.png">' },
      'https://assets.cdn.example/brand/mark.png': { type: 'image/png', body: PNG }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup }))
      .resolves.toMatch(/^data:image\/png;base64,/)
  })

  it('gives up rather than chasing a redirect loop forever', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://loop.example')
    const fetchImpl = stubFetch({
      'https://loop.example': { type: 'text/html', body: '<link rel="icon" href="/a.png">' },
      'https://loop.example/a.png': { status: 302, location: '/b.png' },
      'https://loop.example/b.png': { status: 302, location: '/a.png' },
      'https://loop.example/favicon.ico': { status: 404 }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
    // The icon href and /favicon.ico each get their own bounded walk.
    expect(fetchImpl.mock.calls.length).toBeLessThan(20)
  })
})

/* The daemon runs for weeks. A body it never asked for must not be allowed to
   size its heap, so the cap is enforced while reading rather than after. */
describe('resolveProjectFavicon body limits', () => {
  it('stops pulling an oversized image instead of buffering all of it', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://big.example')
    const fetchImpl = stubFetch({
      'https://big.example': { type: 'text/html', body: '<link rel="icon" href="/huge.png">' },
      'https://big.example/huge.png': { type: 'image/png', body: new Uint8Array(4 * 1024 * 1024), chunkBytes: 16 * 1024 },
      'https://big.example/favicon.ico': { status: 404 }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
    const read = fetchImpl.pulled.get('https://big.example/huge.png') ?? 0
    expect(read).toBeGreaterThan(0)
    // At most the cap plus the chunk that crossed it — not the whole 4 MB.
    expect(read).toBeLessThanOrEqual(FAVICON_MAX_BYTES + 16 * 1024)
  })

  it('refuses an image before reading a byte when content-length declares it too big', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://declared.example')
    const fetchImpl = stubFetch({
      'https://declared.example': { type: 'text/html', body: '<link rel="icon" href="/huge.png">' },
      'https://declared.example/huge.png': {
        type: 'image/png',
        body: new Uint8Array(2 * 1024 * 1024),
        chunkBytes: 16 * 1024,
        contentLength: String(2 * 1024 * 1024)
      },
      'https://declared.example/favicon.ico': { status: 404 }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
    expect(fetchImpl.pulled.get('https://declared.example/huge.png') ?? 0).toBe(0)
  })

  it('reads only the head of an endless HTML page and still finds the icon in it', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://verbose.example')
    const html = '<link rel="icon" href="/mark.png">' + 'x'.repeat(4 * 1024 * 1024)
    const fetchImpl = stubFetch({
      'https://verbose.example': { type: 'text/html', body: html, chunkBytes: 16 * 1024 },
      'https://verbose.example/mark.png': { type: 'image/png', body: PNG }
    })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup }))
      .resolves.toMatch(/^data:image\/png;base64,/)
    const read = fetchImpl.pulled.get('https://verbose.example/') ?? 0
    expect(read).toBeLessThanOrEqual(512 * 1024 + 16 * 1024)
  })
})

/* Two lookups for the same project can be in flight at once — a resource edit
   schedules one while the sweep is still waiting on the old site. */
describe('resolveProjectFavicon ordering', () => {
  it('drops the old site when the host edits a resource row in place during resolution', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://old.example')
    const fetchImpl = stubFetch({ 'https://old.example/favicon.ico': { type: 'image/png', body: PNG } })
    const pending = resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })
    host.readResources(id)[0].url = 'https://new.example'
    expect(await pending).toMatch(/^data:image\/png/)
    expect(row(id)).toMatchObject({ faviconUrl: null, faviconSourceUrl: null, faviconFetchedAt: null })
    expect(events).toEqual([])
  })

  it('does not let a slow answer for the old site overwrite the new one', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://old.example')

    let releaseOld = (): void => {}
    const held = new Promise<void>((resolve) => { releaseOld = resolve })
    const oldPng = PNG_TWO
    const slowFetch = stubFetch({
      'https://old.example': { type: 'text/html', body: '<link rel="icon" href="/old.png">' },
      'https://old.example/old.png': { type: 'image/png', body: oldPng }
    })
    const gatedFetch = (async (url: string, init?: never) => {
      await held
      return slowFetch(url, init)
    }) as unknown as FetchLike

    const slow = resolveProjectFavicon(id, { fetchImpl: gatedFetch, lookupImpl: publicLookup, now: 1_000 })
    await Promise.resolve()

    // The project moves to another site while the first lookup is still parked.
    removeResources(id)
    addResource(id, 'website', 'https://new.example')
    const fastFetch = stubFetch({
      'https://new.example': { type: 'text/html', body: '<link rel="icon" href="/new.png">' },
      'https://new.example/new.png': { type: 'image/png', body: PNG }
    })
    await resolveProjectFavicon(id, { fetchImpl: fastFetch, lookupImpl: publicLookup, now: 2_000 })
    const afterNew = row(id)
    expect(afterNew.faviconSourceUrl).toBe('https://new.example/')

    releaseOld()
    await slow

    // The stale answer landed last and was dropped on the floor.
    expect(row(id)).toMatchObject({
      faviconUrl: afterNew.faviconUrl,
      faviconSourceUrl: 'https://new.example/',
      faviconFetchedAt: 2_000
    })
  })
})


/* Checking a hostname and then letting the socket resolve it a second time is
   the DNS-rebinding hole: the answer can flip to loopback in between. So the
   check hands the connection its addresses, and the connection uses nothing
   else. */
describe('pinned connections', () => {
  it('resolves a hop exactly once and connects to the address that check cleared', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://rebind.example')
    let calls = 0
    // Public the first time it is asked, loopback ever after — the flip a
    // rebinding attacker performs right after the guard has looked.
    const lookupImpl: LookupLike = vi.fn(async () => {
      calls += 1
      return [{ address: calls === 1 ? PUBLIC_IP : '127.0.0.1' }]
    })
    const fetchImpl = stubFetch({
      'https://rebind.example': { type: 'text/html', body: '<link rel="icon" href="/mark.png">' },
      'https://rebind.example/mark.png': { type: 'image/png', body: PNG },
      'https://rebind.example/favicon.ico': { type: 'image/png', body: PNG }
    })

    const resolved = await resolveProjectFavicon(id, { fetchImpl, lookupImpl })

    // Three hops were considered (the page, its declared icon, /favicon.ico)
    // and each was resolved exactly once: there is no second lookup to poison.
    expect(lookupImpl).toHaveBeenCalledTimes(3)
    // Only the first got through, carrying the vetted address with it...
    expect(fetchImpl.mock.calls).toHaveLength(1)
    expect((fetchImpl.mock.calls[0][1] as { addresses?: string[] }).addresses).toEqual([PUBLIC_IP])
    // ...and every later hop saw the flipped answer and was refused outright.
    expect(resolved).toBe(drawnFor(id))
  })

  it('pins each redirect hop to its own vetted addresses', async () => {
    const id = makeProject()
    addResource(id, 'website', 'https://start.example')
    const fetchImpl = stubFetch({
      'https://start.example': { type: 'text/html', body: '<link rel="icon" href="/mark.png">' },
      'https://start.example/mark.png': { status: 302, location: 'https://cdn.example/mark.png' },
      'https://cdn.example/mark.png': { type: 'image/png', body: PNG }
    })
    const lookupImpl = lookupWith({ 'start.example': '93.184.216.34', 'cdn.example': '151.101.1.140' })

    await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl })).resolves.toMatch(/^data:image\/png/)

    const pinned = fetchImpl.mock.calls.map((call) => [call[0], (call[1] as { addresses?: string[] }).addresses])
    expect(pinned).toEqual([
      ['https://start.example/', ['93.184.216.34']],
      ['https://start.example/mark.png', ['93.184.216.34']],
      ['https://cdn.example/mark.png', ['151.101.1.140']]
    ])
  })
})

/* The pinning above is only real if the transport honours it. These two run
   against a live loopback server, so they exercise an actual socket. */
describe('nodeFetch transport', () => {
  let server: ReturnType<typeof createServer>
  let port = 0
  let seen: { host?: string; url?: string }[] = []

  beforeEach(async () => {
    seen = []
    server = createServer((req: IncomingMessage, res) => {
      seen.push({ host: req.headers.host, url: req.url })
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(Buffer.from(PNG))
    })
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    port = (server.address() as AddressInfo).port
  })
  afterEach(async () => { await new Promise<void>((done) => server.close(() => done())) })

  it('connects to the pinned address while still presenting the real hostname', async () => {
    // `pin.invalid` has no DNS record anywhere: the only way this request can
    // arrive is over a socket that used the address it was handed.
    const response = await nodeFetch(`http://pin.invalid:${port}/mark.png`, { addresses: ['127.0.0.1'] })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(new Uint8Array(await response.arrayBuffer())).equals(Buffer.from(PNG))).toBe(true)
    // Host (and, over TLS, SNI) still name the site, not the address.
    expect(seen).toEqual([{ host: `pin.invalid:${port}`, url: '/mark.png' }])
  })

  it('refuses to open a socket at all when the name resolves inside', async () => {
    const id = makeProject()
    addResource(id, 'website', `http://blocked.invalid:${port}`)

    // No fetchImpl: this goes through the real transport, as the daemon does.
    await expect(resolveProjectFavicon(id, {
      lookupImpl: async () => [{ address: '127.0.0.1' }]
    })).resolves.toBe(drawnFor(id))
    expect(seen).toEqual([])
  })
})

/* The `Host` header above proves pinning over plain HTTP. Over TLS the name
   travels in the ClientHello instead, and getting that wrong would break every
   site behind a shared certificate — so check the handshake itself. */
describe('nodeFetch over TLS', () => {
  it('sends the hostname as SNI on a socket pinned to the vetted address', async () => {
    const servernames: (string | undefined)[] = []
    // No certificate: the handshake is meant to fail. What is being measured is
    // what reached the server before it did.
    const tls = await import('node:tls')
    const server = tls.createServer({
      SNICallback: (servername, callback) => {
        servernames.push(servername)
        callback(new Error('no certificate for this test'))
      }
    })
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    const tlsPort = (server.address() as AddressInfo).port
    try {
      // Again `pin.invalid` resolves nowhere, so arriving at all is the proof.
      await expect(
        nodeFetch(`https://pin.invalid:${tlsPort}/mark.png`, { addresses: ['127.0.0.1'] })
      ).rejects.toThrow()
      expect(servernames).toEqual(['pin.invalid'])
    } finally {
      await new Promise<void>((done) => server.close(() => done()))
    }
  })
})


describe('pinned project images', () => {
  const badge = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32" fill="brown"/></svg>'
  const automatic = '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="16" cy="16" r="16"/></svg>'
  const badgeUrl = `data:image/svg+xml;base64,${Buffer.from(badge).toString('base64')}`
  const automaticUrl = `data:image/svg+xml;base64,${Buffer.from(automatic).toString('base64')}`
  const week = 8 * 24 * 60 * 60 * 1_000
  const options = { lookupImpl: publicLookup, now: 1_000 }

  it('uses a pin before both a local logo and a web favicon and records its real file source', async () => {
    const root = makeCheckout({ 'public/badge.svg': badge, 'public/logo.svg': automatic })
    const id = makeProject({ directory: root, iconPath: 'public/badge.svg' })
    addResource(id, 'website', 'https://pinned.example')
    const fetchImpl = stubFetch({
      'https://pinned.example': { type: 'text/html', body: '<link rel="icon" href="/icon.png">' },
      'https://pinned.example/icon.png': { type: 'image/png', body: PNG }
    })

    expect(await resolveProjectFavicon(id, { ...options, fetchImpl })).toBe(badgeUrl)
    expect(row(id)).toMatchObject({
      iconPath: 'public/badge.svg', faviconUrl: badgeUrl,
      faviconSourceUrl: `file://${realpathSync(join(root, 'public/badge.svg'))}`
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('lets an explicit pin override Pixel and returns to Pixel when that file disappears', async () => {
    const root = makeCheckout({ 'public/badge.svg': badge, 'public/logo.svg': automatic })
    const id = makeProject({ name: 'Atelier', directory: root, iconPath: 'public/badge.svg' })
    const fetchImpl = stubFetch({})

    await resolveProjectFavicon(id, { ...options, fetchImpl })
    expect(row(id).faviconUrl).toBe(badgeUrl)
    rmSync(join(root, 'public/badge.svg'))
    await resolveProjectFavicon(id, { ...options, fetchImpl })
    expect(row(id)).toMatchObject({ faviconUrl: null, faviconSourceUrl: null, iconPath: 'public/badge.svg' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('retains the pin when a background sweep refreshes an expired cache', async () => {
    const root = makeCheckout({ 'public/badge.svg': badge, 'public/logo.svg': automatic })
    const id = makeProject({ directory: root, iconPath: 'public/badge.svg' })
    const fetchImpl = stubFetch({})
    await resolveProjectFavicon(id, { ...options, fetchImpl })

    await refreshProjectFavicons({ ...options, fetchImpl, now: week })

    expect(row(id)).toMatchObject({ faviconUrl: badgeUrl, faviconFetchedAt: week, iconPath: 'public/badge.svg' })
  })

  it('restores automatic selection when the pin is cleared', async () => {
    const root = makeCheckout({ 'public/badge.svg': badge, 'public/logo.svg': automatic })
    const id = makeProject({ directory: root, iconPath: 'public/badge.svg' })
    const fetchImpl = stubFetch({})
    await resolveProjectFavicon(id, { ...options, fetchImpl })
    patchProject(id, { iconPath: null, faviconFetchedAt: null })

    await refreshProjectFavicons({ ...options, fetchImpl })

    expect(row(id)).toMatchObject({ iconPath: null, faviconUrl: automaticUrl, faviconSourceUrl: `file://${root}/public/logo.svg` })
  })

  it.each(['missing', 'corrupt'] as const)('falls back for a %s pin and recovers after the file is restored', async (state) => {
    const root = makeCheckout({ 'public/badge.svg': badge, 'public/logo.svg': automatic })
    const pin = join(root, 'public/badge.svg')
    const id = makeProject({ directory: root, iconPath: 'public/badge.svg' })
    const fetchImpl = stubFetch({})
    await resolveProjectFavicon(id, { ...options, fetchImpl })
    if (state === 'missing') rmSync(pin)
    else writeFileSync(pin, 'not an image')

    await resolveProjectFavicon(id, { ...options, fetchImpl })
    expect(row(id)).toMatchObject({ iconPath: 'public/badge.svg', faviconUrl: automaticUrl })
    writeFileSync(pin, badge)
    await refreshProjectFavicons({ ...options, fetchImpl, now: week * 2 })
    expect(row(id).faviconUrl).toBe(badgeUrl)
  })

  it('finds a pin through a resource root and stops reading it after that resource is removed', async () => {
    const root = makeCheckout({ 'public/badge.svg': badge })
    const id = makeProject({ iconPath: 'public/badge.svg' })
    saveResource({
      id: `${id}-pin-root`, projectId: id, kind: 'repo', label: '', url: null,
      path: root, sortOrder: 0, createdAt: 1, updatedAt: 1
    })
    const fetchImpl = stubFetch({})
    await resolveProjectFavicon(id, { ...options, fetchImpl })
    expect(row(id).faviconUrl).toBe(badgeUrl)
    resources.delete(`${id}-pin-root`)
    scheduleProjectFaviconRefresh(id)
    // Resource edits keep confirmed content while persisting work for the next process.
    expect(row(id)).toMatchObject({ faviconUrl: badgeUrl, faviconFetchedAt: null })

    await refreshProjectFavicons({ ...options, fetchImpl })

    expect(row(id)).toMatchObject({ iconPath: 'public/badge.svg', faviconUrl: drawnFor(id) })
  })

  it('does not expose an outside file even if an invalid pin is already stored', async () => {
    const outside = makeCheckout({ 'badge.svg': badge })
    const root = makeCheckout({ 'public/logo.svg': automatic })
    const id = makeProject({ directory: root, iconPath: join(outside, 'badge.svg') })

    await resolveProjectFavicon(id, { ...options, fetchImpl: stubFetch({}) })

    expect(row(id).faviconUrl).toBe(automaticUrl)
  })

  it('recovers a persisted pin after interruption between saving it and refreshing its cache', async () => {
    const root = makeCheckout({ 'public/badge.svg': badge, 'public/logo.svg': automatic })
    const id = makeProject({ directory: root })
    const fetchImpl = stubFetch({})
    await resolveProjectFavicon(id, { ...options, fetchImpl })
    // This is the durable state left when the daemon stops before its queued resolve.
    patchProject(id, { iconPath: 'public/badge.svg', faviconFetchedAt: null })
    expect(row(id).faviconUrl).toBe(automaticUrl)

    await refreshProjectFavicons({ ...options, fetchImpl })

    expect(row(id)).toMatchObject({ iconPath: 'public/badge.svg', faviconUrl: badgeUrl, faviconFetchedAt: options.now })
  })

  it.each(['clear', 'replace', 'directory', 'resource'] as const)('drops an in-flight pin after a %s edit even before another resolve starts', async (edit) => {
    const root = makeCheckout({ 'public/badge.svg': badge, 'public/logo.svg': automatic })
    const id = makeProject({ directory: edit === 'resource' ? null : root, iconPath: 'public/badge.svg' })
    if (edit === 'resource') {
      saveResource({
        id: `${id}-pin-root`, projectId: id, kind: 'repo', label: '', url: null,
        path: root, sortOrder: 0, createdAt: 1, updatedAt: 1
      })
    }
    let release = (): void => {}
    let started = (): void => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    const entered = new Promise<void>((resolve) => { started = resolve })
    const originalDecode = iconImage.decodePaintableIcon
    const decoder = vi.spyOn(iconImage, 'decodePaintableIcon').mockImplementationOnce(async (...args) => {
      started()
      await held
      return originalDecode(...args)
    })
    const pending = resolveProjectFavicon(id, { ...options, fetchImpl: stubFetch({}) })
    await entered
    try {
      if (edit === 'resource') removeResources(id)
      else patchProject(id, 
        edit === 'clear' ? { iconPath: null } : edit === 'replace' ? { iconPath: 'public/logo.svg' } : { directory: null }
      )
    } finally {
      release()
      await pending
      decoder.mockRestore()
    }

    expect(row(id)).toMatchObject({ faviconUrl: null, faviconSourceUrl: null, faviconFetchedAt: null })
  })

  it('invalidates a paused resolve when scheduled while automatic refresh is disabled', async () => {
    const root = makeCheckout({ 'public/badge.svg': badge })
    const id = makeProject({ directory: root, iconPath: 'public/badge.svg' })
    await resolveProjectFavicon(id, { ...options, fetchImpl: stubFetch({}), now: 500 })
    expect(row(id).faviconFetchedAt).toBe(500)
    let release = (): void => {}
    let started = (): void => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    const entered = new Promise<void>((resolve) => { started = resolve })
    const originalDecode = iconImage.decodePaintableIcon
    const decoder = vi.spyOn(iconImage, 'decodePaintableIcon').mockImplementationOnce(async (...args) => {
      started()
      await held
      return originalDecode(...args)
    })
    const pending = resolveProjectFavicon(id, { ...options, fetchImpl: stubFetch({}) })
    await entered
    try {
      scheduleProjectFaviconRefresh(id)
    } finally {
      release()
      await pending
      decoder.mockRestore()
    }

    expect(row(id).faviconFetchedAt).toBeNull()
  })
})

it('stops an installed feature from writing a response that arrives after disposal', async () => {
  let dispose = () => {}
  let installed: { createProjectFaviconService: typeof createProjectFaviconService } | undefined
  activate({
    features: {
      register(id, implementation) {
        expect(id).toBe('project-favicons')
        installed = implementation as typeof installed
      }
    },
    onDispose(callback) { dispose = callback }
  })
  const id = makeProject()
  addResource(id, 'website', 'https://late.example')
  const service = installed!.createProjectFaviconService(host)
  let release = () => {}, enter = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { enter = resolve })
  const fetch = stubFetch({
    'https://late.example': { type: 'text/html', body: '<link rel="icon" href="/mark.png">' },
    'https://late.example/mark.png': { type: 'image/png', body: PNG }
  })
  const pending = service.resolveProjectFavicon(id, { lookupImpl: publicLookup, fetchImpl: async (url, args) => {
    enter()
    await held
    return fetch(url, args)
  } })
  await started
  dispose()
  release()
  await pending
  expect(row(id)).toMatchObject({ faviconUrl: null, faviconFetchedAt: null })
  expect(events).toEqual([])
})

it('copies a response before the upstream stream reuses its byte buffer', async () => {
  const id = makeProject()
  addResource(id, 'website', 'https://buffer.example')
  const fetchImpl = stubFetch({ 'https://buffer.example/mark.png': { type: 'image/png', body: PNG } })
  async function* chunks() {
    const byte = new Uint8Array(1)
    for (const value of new TextEncoder().encode('<link rel=icon href=/mark.png>')) {
      byte[0] = value
      yield byte
    }
  }
  const result = await resolveProjectFavicon(id, {
    lookupImpl: publicLookup,
    fetchImpl: async (url, init) => new URL(url).pathname !== '/' ? fetchImpl(url, init) : {
      ok: true, status: 200, headers: { get: () => 'text/html' }, body: chunks(), arrayBuffer: async () => new ArrayBuffer(0)
    }
  })
  expect(result).toMatch(/^data:image\/png;base64,/)
})

it('releases disposed services before extension shutdown', () => {
  let stop = () => {}
  let installed: { createProjectFaviconService: typeof createProjectFaviconService } | undefined
  activate({
    features: { register(_id, value) { installed = value as typeof installed } },
    onDispose(callback) { stop = callback }
  })
  const removed = installed!.createProjectFaviconService(host)
  const released = vi.spyOn(removed, 'dispose')
  const live = vi.spyOn(installed!.createProjectFaviconService(host), 'dispose')
  removed.dispose()
  stop()
  expect(released).toHaveBeenCalledOnce()
  expect(live).toHaveBeenCalledOnce()
})

it('rejects an old completion after a newer request finished and a third started', async () => {
  const id = makeProject()
  addResource(id, 'website', 'https://overlap.example')
  const fetch = stubFetch({ 'https://overlap.example/favicon.ico': { type: 'image/png', body: PNG } })
  const run = (now: number, wait: Promise<void>) => resolveProjectFavicon(id, {
    now, lookupImpl: publicLookup, fetchImpl: async (url, init) => { await wait; return fetch(url, init) }
  })
  let finishFirst = () => {}, finishLast = () => {}
  const first = run(100, new Promise<void>(resolve => { finishFirst = resolve }))
  await run(200, Promise.resolve())
  const last = run(300, new Promise<void>(resolve => { finishLast = resolve }))
  finishFirst()
  await first
  expect(row(id).faviconFetchedAt).toBe(200)
  finishLast()
  await last
  expect(row(id).faviconFetchedAt).toBe(300)
})

it('keeps the restarted loop owned by the installed service until disposal', () => {
  let dispose = () => {}
  let installed: { createProjectFaviconService: typeof createProjectFaviconService } | undefined
  activate({
    features: { register(_id, value) { installed = value as typeof installed } },
    onDispose(callback) { dispose = callback }
  })
  vi.useFakeTimers()
  try {
    const live = installed!.createProjectFaviconService(host)
    const first = live.startProjectFaviconLoop()
    first()
    const second = live.startProjectFaviconLoop()
    first()
    expect(live.startProjectFaviconLoop()).toBe(second)
    expect(vi.getTimerCount()).toBe(2)
    dispose()
    expect(vi.getTimerCount()).toBe(0)
    installed!.createProjectFaviconService(host).startProjectFaviconLoop()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('resolves after hung DNS deadlines and ignores late answers', async () => {
  vi.useFakeTimers()
  try {
    const id = makeProject()
    addResource(id, 'website', 'https://slow.example')
    let release!: (rows: { address: string }[]) => void
    const pending = new Promise<{ address: string }[]>(resolve => { release = resolve })
    const fetchImpl = stubFetch({})
    const result = resolveProjectFavicon(id, { lookupImpl: () => pending, fetchImpl })
    // The page and fallback /favicon.ico each have their own deadline.
    await vi.advanceTimersByTimeAsync(12001)
    expect(row(id).faviconUrl).toBe(drawnFor(id))
    release([{ address: PUBLIC_IP }])
    await result
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchImpl).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('cancels a locked response body and stops all network fallback on disposal', async () => {
  const id = makeProject()
  addResource(id, 'website', 'https://cancel.example')
  const cancel = vi.fn()
  let enter!: () => void
  const started = new Promise<void>(resolve => { enter = resolve })
  const body = new ReadableStream<Uint8Array>({ pull() { enter() }, cancel }, { highWaterMark: 0 })
  const fetchImpl = vi.fn(async () => ({
    ok: true, status: 200, headers: { get: () => 'text/html' }, body,
    arrayBuffer: async () => new ArrayBuffer(0)
  }))
  const pending = resolveProjectFavicon(id, { lookupImpl: publicLookup, fetchImpl })
  await started
  service.dispose()
  await new Promise(resolve => setImmediate(resolve))
  expect(cancel).toHaveBeenCalledOnce()
  expect(body.locked).toBe(false)
  await pending
  expect(fetchImpl).toHaveBeenCalledOnce()
  expect(row(id).faviconFetchedAt).toBeNull()
})

it('discards a transport response that arrives after shutdown without following its redirect', async () => {
  const id = makeProject()
  addResource(id, 'website', 'https://delay.example')
  let respond!: () => void
  const cancel = vi.fn()
  let enter!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const fetchImpl = vi.fn<FetchLike>(() => new Promise(resolve => {
    enter()
    respond = () => resolve({
      status: 302, ok: false, headers: { get: () => '/next' },
      body: new ReadableStream({ cancel }), arrayBuffer: async () => new ArrayBuffer(0)
    })
  }))
  const pending = resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })
  await entered
  service.dispose()
  await expect(pending).resolves.toBeNull()
  respond()
  await new Promise(resolve => setImmediate(resolve))
  expect(cancel).toHaveBeenCalledOnce()
  expect(fetchImpl).toHaveBeenCalledOnce()
  expect(row(id).faviconFetchedAt).toBeNull()
})

it('skips icon links from a vendor page when the transport followed a redirect', async () => {
  const id = makeProject()
  addResource(id, 'website', 'https://redirect.example')
  const routes = stubFetch({
    'https://redirect.example': { type: 'text/html', body: '<link rel="icon" href="/wrong.png">' },
    'https://redirect.example/wrong.png': { type: 'image/png', body: PNG }
  })
  const fetchImpl: FetchLike = async (url, init) => {
    const response = await routes(url, init)
    return new URL(url).pathname === '/' ? { ...response, url: 'https://github.com/example' } : response
  }
  await expect(resolveProjectFavicon(id, { fetchImpl, lookupImpl: publicLookup })).resolves.toBe(drawnFor(id))
  expect(routes.mock.calls.map(([url]) => url)).toEqual(['https://redirect.example/', 'https://redirect.example/favicon.ico'])
})
