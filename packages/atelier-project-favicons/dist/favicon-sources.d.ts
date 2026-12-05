import type { ProjectResource } from './host';
/**
 * Hosts whose favicon is the vendor's mark, never the project's. Borrowing one
 * of these is how every repository ends up wearing the same Octocat and no
 * project can be told from another in the rail, so they are refused outright
 * and the resolver moves on to something the project actually owns.
 *
 * Only the vendor's own site is listed: a project's `owner.github.io` page or
 * its `app.vercel.app` deployment is the project speaking for itself.
 */
export declare const VENDOR_ICON_HOSTS: string[];
/** True when a hostname's favicon would be a vendor mark rather than a brand. */
export declare function isVendorIconHost(hostname: string): boolean;
/** True when a stored favicon source points at one of those vendor sites. */
export declare function isVendorIconSource(url: string | null | undefined): boolean;
/**
 * The owner's avatar behind a code-host repository URL. The host's own favicon
 * is refused, but the account picture is a real, project-specific image and is
 * the step between "this project has no logo" and "draw it one".
 */
export declare function vendorAvatarUrl(url: string | null | undefined): string | null;
/** Image types a favicon may legitimately arrive as; anything else is a miss. */
export declare const FAVICON_MIME_TYPES: string[];
/** A stored favicon is inlined into `project.faviconUrl`, so keep it small. */
export declare const FAVICON_MAX_BYTES: number;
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
/**
 * Icon hrefs declared by a page, best first: a declared size closest to a
 * crisp 64px beats an undeclared one, and `.ico` sorts last because it is the
 * legacy catch-all we can always reach at `/favicon.ico` anyway.
 */
export declare function parseIconLinks(html: string, pageUrl: string): string[];
/** True when a fetched body is something an `<img>` can actually paint. */
export declare function isFaviconContentType(contentType: string | null | undefined): boolean;
/**
 * True when an IP literal points somewhere private: loopback, RFC1918, CGNAT,
 * link-local (including the 169.254.169.254 cloud metadata endpoint), unique
 * local IPv6, or a group address. A hostile page can declare any icon URL and any
 * host can redirect anywhere, so every hop is checked against this. An IPv6
 * literal we cannot parse is refused rather than waved through: a spelling the
 * blocklist does not understand is a spelling that walks around it.
 */
export declare function isBlockedIpAddress(address: string): boolean;
/**
 * True when a hostname must never be fetched even before DNS runs: a literal
 * private IP, `localhost`, or a name in a scope that only resolves on this
 * machine or LAN.
 */
export declare function isBlockedHostname(hostname: string): boolean;
/** True when a hostname is an IP literal, which needs no DNS resolution. */
export declare function isIpLiteral(hostname: string): boolean;
/** How many redirect hops a favicon fetch will follow before giving up. */
export declare const FAVICON_MAX_REDIRECTS = 4;
