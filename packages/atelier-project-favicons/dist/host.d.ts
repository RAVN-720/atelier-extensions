export type ProjectResourceKind = 'repo' | 'website' | 'deploy' | 'docs' | 'design' | 'tracker' | 'other';
export interface ProjectResource {
    kind: ProjectResourceKind;
    url: string | null;
    path: string | null;
    sortOrder: number;
}
export interface ProjectFaviconCache {
    faviconUrl: string | null;
    faviconSourceUrl: string | null;
    faviconFetchedAt: number | null;
}
export interface FaviconProject extends ProjectFaviconCache {
    id: string;
    name: string;
    color: string | null;
    directory: string | null;
    iconPath: string | null;
}
type LocalIconTier = 'logo' | 'icon' | 'avatar';
export interface LocalIconCandidate {
    path: string;
    tier: LocalIconTier;
    score: number;
}
export interface FaviconHost {
    readProject(projectId: string): FaviconProject | null | undefined;
    listProjects(): FaviconProject[];
    readResources(projectId: string): ProjectResource[];
    writeCache(projectId: string, cache: ProjectFaviconCache): void;
    invalidateCache(projectId: string): void;
    changed(projectId: string): void;
    generateProjectMonogramIcon(name: string, color: string | null | undefined): string;
    iconSourceKind(source: string | null | undefined): 'none' | 'monogram' | 'file' | 'avatar' | 'vendor' | 'web';
    isPixelProject(project: Pick<FaviconProject, 'name' | 'directory'>): boolean;
    isVendorBrandPath(path: string): boolean;
    monogramSourceKey(name: string, color: string | null | undefined): string;
    projectIconRoots(directory: string | null, resources: readonly ProjectResource[]): string[];
    findLocalIconCandidates(roots: readonly string[]): LocalIconCandidate[];
    candidatesOfTier(candidates: readonly LocalIconCandidate[], tier: LocalIconTier): LocalIconCandidate[];
    readLocalIconFile(path: string): Promise<string | null>;
    readPinnedProjectIcon(path: string, roots: readonly string[]): Promise<{
        url: string;
        path: string;
    } | null>;
    decodePaintableIcon(bytes: Uint8Array, declaredMime?: string | null): Promise<unknown>;
}
export declare const transfers: Readonly<{
    refresh: (pixel: boolean, pinned: boolean, hit: boolean, hasSource: boolean, fetched: boolean, vendor: boolean, changed: boolean, age: number) => number;
    bodyEnd: (page: boolean, total: number, chunk: number) => number;
    grow: (total: number, previous: number, cap: number) => number;
    transferLimit: (which: number) => number;
}>;
export declare const VENDOR_ICON_HOSTS: string[];
export declare const FAVICON_MIME_TYPES: string[];
export declare const FAVICON_MAX_BYTES: number;
export declare const FAVICON_MAX_REDIRECTS: number;
export declare function isVendorIconHost(hostname: string): boolean;
export declare function isVendorIconSource(url: string | null | undefined): boolean;
/**
 * The owner's avatar behind a code-host repository URL. The host's own favicon
 * is refused, but the account picture is a real, project-specific image and is
 * the step between "this project has no logo" and "draw it one".
 */
export declare function vendorAvatarUrl(url: string | null | undefined): string | null;
/** Image types a favicon may legitimately arrive as; anything else is a miss. */
/**
 * Normalize any resource URL into the `https://host` origin whose favicon
 * represents it. Understands the git remote spellings a `repo` resource may
 * carry (`git@host:owner/repo`, `ssh://git@host/owner/repo`); returns null for
 * anything without a public web host (`file://`, localhost, bare paths).
 */
export declare function faviconOrigin(url: string | null | undefined): string | null;
/** The page we ask for `<link rel=icon>`, i.e. the resource's own document. */
export declare function faviconPageUrl(url: string | null | undefined): string | null;
export interface FaviconSource {
    /** The document to scan for icon links. */
    pageUrl: string;
    /** Origin the `/favicon.ico` fallback hangs off. */
    origin: string;
}
/**
 * Pick the one resource whose site stands for the project, or null when the
 * project has no recognizable web source and must keep its chosen icon.
 */
export declare function pickFaviconSource(resources: readonly ProjectResource[]): FaviconSource | null;
/**
 * True for a URL `vendorAvatarUrl` produces. It lives on a vendor host but is
 * not a vendor mark, so it must not be swept away with them.
 */
export declare function isOwnerAvatarUrl(url: string | null | undefined): boolean;
/**
 * Owner avatars for every code-host resource a project carries, best first
 * (`repo` resources lead, since that is where an owner actually lives).
 */
export declare function pickVendorAvatarUrls(resources: readonly ProjectResource[]): string[];
export declare function parseIconLinks(html: string, pageUrl: string): string[];
/** True when a fetched body is something an `<img>` can actually paint. */
export declare function isFaviconContentType(contentType: string | null | undefined): boolean;
export declare function isBlockedIpAddress(address: string): boolean;
/**
 * True when a hostname must never be fetched even before DNS runs: a literal
 * private IP, `localhost`, or a name in a scope that only resolves on this
 * machine or LAN.
 */
export declare function isBlockedHostname(hostname: string): boolean;
/** True when a hostname is an IP literal, which needs no DNS resolution. */
export declare function isIpLiteral(hostname: string): boolean;
export {};
