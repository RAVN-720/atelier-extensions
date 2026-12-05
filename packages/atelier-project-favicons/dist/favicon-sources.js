"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FAVICON_MAX_REDIRECTS = exports.FAVICON_MAX_BYTES = exports.FAVICON_MIME_TYPES = exports.VENDOR_ICON_HOSTS = void 0;
exports.isVendorIconHost = isVendorIconHost;
exports.isVendorIconSource = isVendorIconSource;
exports.vendorAvatarUrl = vendorAvatarUrl;
exports.faviconOrigin = faviconOrigin;
exports.faviconPageUrl = faviconPageUrl;
exports.pickFaviconSource = pickFaviconSource;
exports.isOwnerAvatarUrl = isOwnerAvatarUrl;
exports.pickVendorAvatarUrls = pickVendorAvatarUrls;
exports.parseIconLinks = parseIconLinks;
exports.isFaviconContentType = isFaviconContentType;
exports.isBlockedIpAddress = isBlockedIpAddress;
exports.isBlockedHostname = isBlockedHostname;
exports.isIpLiteral = isIpLiteral;
/**
 * Which resource speaks for a project's identity. A `website` is the project
 * itself; a `repo` is the last resort because the host it sits on has a much
 * louder mark than the repository does.
 */
const KIND_PRIORITY = ['website', 'deploy', 'docs', 'design', 'tracker', 'other', 'repo'];
/**
 * Hosts whose favicon is the vendor's mark, never the project's. Borrowing one
 * of these is how every repository ends up wearing the same Octocat and no
 * project can be told from another in the rail, so they are refused outright
 * and the resolver moves on to something the project actually owns.
 *
 * Only the vendor's own site is listed: a project's `owner.github.io` page or
 * its `app.vercel.app` deployment is the project speaking for itself.
 */
exports.VENDOR_ICON_HOSTS = [
    'github.com', 'githubassets.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org',
    'sourceforge.net', 'sr.ht', 'dev.azure.com', 'visualstudio.com',
    'atlassian.net', 'atlassian.com', 'jira.com', 'linear.app', 'notion.so',
    'trello.com', 'asana.com', 'figma.com', 'vercel.com', 'netlify.com', 'render.com'
];
/** True when a hostname's favicon would be a vendor mark rather than a brand. */
function isVendorIconHost(hostname) {
    const host = hostname.trim().toLowerCase().replace(/\.$/, '');
    if (!host)
        return false;
    return exports.VENDOR_ICON_HOSTS.some((vendor) => host === vendor || host.endsWith(`.${vendor}`));
}
/** True when a stored favicon source points at one of those vendor sites. */
function isVendorIconSource(url) {
    const origin = faviconOrigin(url);
    if (!origin)
        return false;
    try {
        return isVendorIconHost(new URL(origin).hostname);
    }
    catch {
        return false;
    }
}
/**
 * The owner's avatar behind a code-host repository URL. The host's own favicon
 * is refused, but the account picture is a real, project-specific image and is
 * the step between "this project has no logo" and "draw it one".
 */
function vendorAvatarUrl(url) {
    const origin = faviconOrigin(url);
    if (!origin)
        return null;
    let host;
    let owner;
    try {
        const parsed = new URL(origin);
        host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        // `git@host:owner/repo.git` keeps its path after the colon, where no URL
        // parser will look for it.
        const scpLike = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(.+)$/.exec(url.trim());
        const path = scpLike ? scpLike[1] : new URL(faviconPageUrl(url) ?? origin).pathname;
        owner = path.split('/').filter(Boolean)[0];
    }
    catch {
        return null;
    }
    if (!owner || /\.(git|json|html?)$/i.test(owner))
        return null;
    if (host === 'github.com')
        return `https://github.com/${encodeURIComponent(owner)}.png?size=128`;
    if (host === 'gitlab.com')
        return `https://gitlab.com/${encodeURIComponent(owner)}.png`;
    return null;
}
/** Image types a favicon may legitimately arrive as; anything else is a miss. */
exports.FAVICON_MIME_TYPES = [
    'image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/ico', 'image/icon',
    'image/svg+xml', 'image/jpeg', 'image/webp', 'image/gif'
];
/** A stored favicon is inlined into `project.faviconUrl`, so keep it small. */
exports.FAVICON_MAX_BYTES = 128 * 1024;
/**
 * Normalize any resource URL into the `https://host` origin whose favicon
 * represents it. Understands the git remote spellings a `repo` resource may
 * carry (`git@host:owner/repo`, `ssh://git@host/owner/repo`); returns null for
 * anything without a public web host (`file://`, localhost, bare paths).
 */
function faviconOrigin(url) {
    const raw = url?.trim();
    if (!raw)
        return null;
    const scpLike = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):/.exec(raw);
    const candidate = scpLike ? `https://${scpLike[1]}` : raw.replace(/^ssh:\/\/(?:[^@/]+@)?/i, 'https://');
    let parsed;
    try {
        parsed = new URL(candidate);
    }
    catch {
        return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        return null;
    const host = parsed.hostname;
    if (!host || !host.includes('.'))
        return null;
    // A project whose resource is a bare IP has no brand to borrow a mark from,
    // and every private scope is refused outright.
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || isBlockedHostname(host))
        return null;
    return `${parsed.protocol}//${parsed.host}`;
}
/** The page we ask for `<link rel=icon>`, i.e. the resource's own document. */
function faviconPageUrl(url) {
    const origin = faviconOrigin(url);
    if (!origin)
        return null;
    const raw = url.trim();
    if (!/^https?:\/\//i.test(raw))
        return origin;
    try {
        const parsed = new URL(raw);
        parsed.hash = '';
        return parsed.toString();
    }
    catch {
        return origin;
    }
}
/**
 * Pick the one resource whose site stands for the project, or null when the
 * project has no recognizable web source and must keep its chosen icon.
 */
function pickFaviconSource(resources) {
    const ordered = [...resources].sort((a, b) => {
        const rank = KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind);
        return rank !== 0 ? rank : a.sortOrder - b.sortOrder;
    });
    for (const resource of ordered) {
        if (KIND_PRIORITY.indexOf(resource.kind) < 0)
            continue;
        const origin = faviconOrigin(resource.url);
        if (!origin)
            continue;
        // A vendor site has a mark, but it is not this project's.
        if (isVendorIconSource(resource.url))
            continue;
        return { origin, pageUrl: faviconPageUrl(resource.url) ?? origin };
    }
    return null;
}
/**
 * True for a URL `vendorAvatarUrl` produces. It lives on a vendor host but is
 * not a vendor mark, so it must not be swept away with them.
 */
function isOwnerAvatarUrl(url) {
    return /^https:\/\/(?:github|gitlab)\.com\/[^/]+\.png(?:\?[^/]*)?$/i.test(url?.trim() ?? '');
}
/**
 * Owner avatars for every code-host resource a project carries, best first
 * (`repo` resources lead, since that is where an owner actually lives).
 */
function pickVendorAvatarUrls(resources) {
    const ordered = [...resources].sort((a, b) => {
        const rank = (a.kind === 'repo' ? 0 : 1) - (b.kind === 'repo' ? 0 : 1);
        return rank !== 0 ? rank : a.sortOrder - b.sortOrder;
    });
    const urls = ordered.map((resource) => vendorAvatarUrl(resource.url)).filter((url) => Boolean(url));
    return [...new Set(urls)];
}
const ICON_REL = /^(?:shortcut\s+icon|icon|apple-touch-icon(?:-precomposed)?|mask-icon)$/i;
function largestSize(sizes) {
    if (!sizes)
        return 0;
    if (/^any$/i.test(sizes.trim()))
        return 512;
    let best = 0;
    for (const token of sizes.trim().split(/\s+/)) {
        const match = /^(\d+)[xX](\d+)$/.exec(token);
        if (match)
            best = Math.max(best, Number(match[1]));
    }
    return best;
}
function attribute(tag, name) {
    const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
    if (!match)
        return undefined;
    return (match[2] ?? match[3] ?? match[4])?.trim();
}
/**
 * Icon hrefs declared by a page, best first: a declared size closest to a
 * crisp 64px beats an undeclared one, and `.ico` sorts last because it is the
 * legacy catch-all we can always reach at `/favicon.ico` anyway.
 */
function parseIconLinks(html, pageUrl) {
    const ranked = [];
    const tags = html.match(/<link\b[^>]*>/gi) ?? [];
    tags.forEach((tag, order) => {
        const rel = attribute(tag, 'rel');
        if (!rel || !ICON_REL.test(rel.trim()))
            return;
        const href = attribute(tag, 'href');
        if (!href)
            return;
        let absolute;
        try {
            absolute = new URL(href, pageUrl).toString();
        }
        catch {
            return;
        }
        if (!/^https?:$/.test(new URL(absolute).protocol))
            return;
        const size = largestSize(attribute(tag, 'sizes'));
        // 64px is the sweet spot: big enough for a 18px icon on a retina panel,
        // small enough that we do not inline a 512px app icon into the database.
        let score = size > 0 ? 100 - Math.min(Math.abs(size - 64), 99) : 20;
        if (/\.svg(?:$|[?#])/i.test(absolute))
            score += 40;
        if (/\.ico(?:$|[?#])/i.test(absolute))
            score -= 30;
        if (/mask-icon/i.test(rel))
            score -= 50;
        ranked.push({ href: absolute, score, order });
    });
    ranked.sort((a, b) => (b.score - a.score) || (a.order - b.order));
    return [...new Set(ranked.map((entry) => entry.href))];
}
/** True when a fetched body is something an `<img>` can actually paint. */
function isFaviconContentType(contentType) {
    if (!contentType)
        return false;
    const mime = contentType.split(';')[0].trim().toLowerCase();
    return exports.FAVICON_MIME_TYPES.includes(mime);
}
/**
 * Parse an IPv4 dotted quad into its four octets, or null when the string is
 * not one. Rejects the shorthand forms (`010.1`, `0x7f.1`, `2130706433`) that
 * some resolvers still accept, because a blocklist that does not understand a
 * spelling is a blocklist that can be walked around.
 */
function ipv4Octets(host) {
    const parts = host.split('.');
    if (parts.length !== 4)
        return null;
    const octets = [];
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part))
            return null;
        const value = Number(part);
        if (value > 255)
            return null;
        octets.push(value);
    }
    return octets;
}
/** True for any IPv4 address a favicon fetch has no business reaching. */
function isBlockedIpv4(octets) {
    const [a, b] = octets;
    if (a === 0)
        return true; // "this network"
    if (a === 10)
        return true; // RFC1918
    if (a === 127)
        return true; // loopback
    if (a === 169 && b === 254)
        return true; // link-local (cloud metadata)
    if (a === 172 && b >= 16 && b <= 31)
        return true; // RFC1918
    if (a === 192 && b === 168)
        return true; // RFC1918
    if (a === 192 && octets[1] === 0 && octets[2] === 0)
        return true; // IETF protocol assignments
    if (a === 100 && b >= 64 && b <= 127)
        return true; // CGNAT
    if (a === 198 && (b === 18 || b === 19))
        return true; // benchmarking
    if (a >= 224)
        return true; // class D/E, reserved, broadcast
    return false;
}
/**
 * Expand an IPv6 literal into its 16 bytes, or null when the string is not a
 * well-formed one. Handles `::` compression, a zone id, and the trailing
 * dotted quad of the IPv4-mapped forms. This exists because a blocklist that
 * pattern-matches text is blind to spelling: WHATWG `URL` rewrites
 * `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, so loopback arrives with no dots
 * in it at all.
 */
function ipv6Bytes(host) {
    let text = host.split('%')[0].toLowerCase();
    if (!text.includes(':'))
        return null;
    const dotted = /:((?:\d{1,3}\.){3}\d{1,3})$/.exec(text);
    if (dotted) {
        const octets = ipv4Octets(dotted[1]);
        if (!octets)
            return null;
        const head = ((octets[0] << 8) | octets[1]).toString(16);
        const tail = ((octets[2] << 8) | octets[3]).toString(16);
        text = `${text.slice(0, dotted.index + 1)}${head}:${tail}`;
    }
    const halves = text.split('::');
    if (halves.length > 2)
        return null;
    const groupsOf = (part) => {
        if (part === '')
            return [];
        const out = [];
        for (const group of part.split(':')) {
            if (!/^[0-9a-f]{1,4}$/.test(group))
                return null;
            out.push(parseInt(group, 16));
        }
        return out;
    };
    const head = groupsOf(halves[0]);
    const tail = halves.length === 2 ? groupsOf(halves[1]) : [];
    if (!head || !tail)
        return null;
    const groups = halves.length === 2
        ? [...head, ...new Array(Math.max(8 - head.length - tail.length, 0)).fill(0), ...tail]
        : head;
    if (groups.length !== 8)
        return null;
    return groups.flatMap((group) => [group >>> 8, group & 0xff]);
}
/**
 * True for any IPv6 address a favicon fetch has no business reaching. The
 * embedding prefixes matter as much as the native ranges: `::ffff:7f00:1`,
 * `::127.0.0.1`, `64:ff9b::7f00:1` and `2002:7f00:1::` all carry a private
 * IPv4 address inside an address that looks global.
 */
function isBlockedIpv6(bytes) {
    const zeroesUpTo = (count) => bytes.slice(0, count).every((byte) => byte === 0);
    if (zeroesUpTo(10) && bytes[10] === 0xff && bytes[11] === 0xff)
        return isBlockedIpv4(bytes.slice(12));
    if (zeroesUpTo(12))
        return true; // ::, ::1, IPv4-compatible
    if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
        return isBlockedIpv4(bytes.slice(12)); // 64:ff9b::/96 NAT64
    }
    if (bytes[0] === 0x20 && bytes[1] === 0x02)
        return isBlockedIpv4(bytes.slice(2, 6)); // 2002::/16 6to4
    if ((bytes[0] & 0xfe) === 0xfc)
        return true; // fc00::/7 unique local
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80)
        return true; // fe80::/10 link-local
    if (bytes[0] === 0xff)
        return true; // ff00::/8 group addresses
    return false;
}
/**
 * True when an IP literal points somewhere private: loopback, RFC1918, CGNAT,
 * link-local (including the 169.254.169.254 cloud metadata endpoint), unique
 * local IPv6, or a group address. A hostile page can declare any icon URL and any
 * host can redirect anywhere, so every hop is checked against this. An IPv6
 * literal we cannot parse is refused rather than waved through: a spelling the
 * blocklist does not understand is a spelling that walks around it.
 */
function isBlockedIpAddress(address) {
    const host = address.trim().replace(/^\[|]$/g, '').toLowerCase();
    if (!host)
        return true;
    const v4 = ipv4Octets(host);
    if (v4)
        return isBlockedIpv4(v4);
    if (!host.includes(':'))
        return false; // not an IP literal at all
    const v6 = ipv6Bytes(host);
    return v6 ? isBlockedIpv6(v6) : true;
}
/**
 * True when a hostname must never be fetched even before DNS runs: a literal
 * private IP, `localhost`, or a name in a scope that only resolves on this
 * machine or LAN.
 */
function isBlockedHostname(hostname) {
    const host = hostname.trim().toLowerCase().replace(/\.$/, '');
    if (!host)
        return true;
    if (host === 'localhost' || host.endsWith('.localhost'))
        return true;
    if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa'))
        return true;
    if (host.endsWith('.arpa'))
        return true;
    return isBlockedIpAddress(host);
}
/** True when a hostname is an IP literal, which needs no DNS resolution. */
function isIpLiteral(hostname) {
    const host = hostname.trim().replace(/^\[|]$/g, '');
    return ipv4Octets(host) !== null || host.includes(':');
}
/** How many redirect hops a favicon fetch will follow before giving up. */
exports.FAVICON_MAX_REDIRECTS = 4;
