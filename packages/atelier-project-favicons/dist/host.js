"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FAVICON_MAX_REDIRECTS = exports.FAVICON_MAX_BYTES = exports.FAVICON_MIME_TYPES = exports.transfers = void 0;
exports.isVendorIconHost = isVendorIconHost;
exports.faviconOrigin = faviconOrigin;
exports.faviconPageUrl = faviconPageUrl;
exports.vendorAvatarUrl = vendorAvatarUrl;
exports.pickFaviconSource = pickFaviconSource;
exports.isOwnerAvatarUrl = isOwnerAvatarUrl;
exports.pickVendorAvatarUrls = pickVendorAvatarUrls;
exports.parseIconLinks = parseIconLinks;
exports.isFaviconContentType = isFaviconContentType;
exports.isBlockedIpAddress = isBlockedIpAddress;
exports.isBlockedHostname = isBlockedHostname;
exports.isIpLiteral = isIpLiteral;
// Host adapters for the Rust source policy. WHATWG URLs, canonicalization
// and callers' resource objects stay on this side of the boundary.
const policy = require('../dist/rules.js');
exports.transfers = Object.freeze({ refresh: policy.refresh, bodyEnd: policy.bodyEnd, grow: policy.grow, transferLimit: policy.transferLimit });
const KIND_PRIORITY = policy.catalog(2);
exports.FAVICON_MIME_TYPES = policy.catalog(1);
exports.FAVICON_MAX_BYTES = policy.imageLimit;
exports.FAVICON_MAX_REDIRECTS = policy.redirectLimit;
function isVendorIconHost(hostname) {
    return !!(policy.hostFlags(hostname.trim().toLowerCase().replace(/\.$/, '')) & 1);
}
// Parse each candidate once. Git remotes identify an origin, never a document.
// Only explicit HTTP(S) links keep their path and query for page lookup.
function resourceUrl(url) {
    const raw = url?.trim();
    if (!raw)
        return null;
    const scp = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):(?:(.+)$)?/.exec(raw);
    const candidate = scp ? `https://${scp[1]}` : raw.replace(/^ssh:\/\/(?:[^@/]+@)?/i, 'https://');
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
    if (!host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || isBlockedHostname(host))
        return null;
    return { parsed, remotePath: scp?.[2], web: /^https?:\/\//i.test(raw) };
}
function faviconOrigin(url) {
    return resourceUrl(url)?.parsed.origin ?? null;
}
function page(source) {
    if (!source.web)
        return source.parsed.origin;
    source.parsed.hash = '';
    return source.parsed.href;
}
function faviconPageUrl(url) {
    const source = resourceUrl(url);
    return source && page(source);
}
/** A code host's owner avatar is project-specific, unlike the vendor favicon. */
function vendorAvatarUrl(url) {
    const source = resourceUrl(url);
    if (!source)
        return null;
    const { parsed, remotePath, web } = source;
    const host = parsed.hostname.replace(/^www\./, '');
    if (host !== 'github.com' && host !== 'gitlab.com')
        return null;
    const path = web ? parsed.pathname : remotePath;
    const owner = path && /[^/]+/.exec(path)?.[0];
    if (!owner || /\.(git|json|html?)$/i.test(owner))
        return null;
    return `https://${host}/${encodeURIComponent(owner)}.png${host === 'github.com' ? '?size=128' : ''}`;
}
/**
 * Pick the one resource whose site stands for the project, or null when the
 * project has no recognizable web source and must keep its chosen icon.
 */
function pickFaviconSource(resources) {
    // Legacy malformed order values retain native stable-sort behavior.
    const source = resources.some(item => !Number.isFinite(item.sortOrder))
        ? [...resources].sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || a.sortOrder - b.sortOrder)
        : resources;
    let selected = null;
    let best = -1, order = 0;
    for (const item of source) {
        const rank = KIND_PRIORITY.indexOf(item.kind);
        if (!policy.precedes(rank, item.sortOrder, best, order))
            continue;
        const candidate = resourceUrl(item.url);
        if (!candidate || isVendorIconHost(candidate.parsed.hostname))
            continue;
        selected = candidate;
        best = rank;
        order = item.sortOrder;
        if (source !== resources)
            break;
    }
    return selected && { origin: selected.parsed.origin, pageUrl: page(selected) };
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
    const rank = (item) => item.kind === 'repo' ? 0 : 1;
    const source = resources.some(item => !Number.isFinite(item.sortOrder))
        ? [...resources].sort((a, b) => rank(a) - rank(b) || a.sortOrder - b.sortOrder)
        : resources;
    return policy.rank(add => {
        for (let index = 0; index < source.length; index++) {
            const item = source[index], href = vendorAvatarUrl(item.url);
            if (href)
                add(href, rank(item), source === resources ? item.sortOrder : index);
        }
    });
}
function parseIconLinks(html, pageUrl) {
    return policy.rank(add => policy(html, (start, end, score) => {
        let link;
        try {
            link = new URL(html.slice(start, end), pageUrl);
        }
        catch {
            return;
        }
        if (link.protocol !== 'https:' && link.protocol !== 'http:')
            return;
        const href = link.href;
        add(href, -score, 0, /\.svg(?:$|[?#])/i.test(href), /\.ico(?:$|[?#])/i.test(href));
    }));
}
/** True when a fetched body is something an `<img>` can actually paint. */
function isFaviconContentType(contentType) {
    if (!contentType)
        return false;
    const end = contentType.indexOf(';');
    const mime = (end < 0 ? contentType : contentType.slice(0, end)).trim().toLowerCase();
    return exports.FAVICON_MIME_TYPES.includes(mime);
}
// Address policy bits returned by rust/addresses.rs. Both socket checks and
// pre-resolution URL checks consult the same bounded literal classifier.
const { literal } = policy;
const LITERAL = 1, BLOCKED = 2;
const bare = (value) => value.trim().replace(/^\[|]$/g, '');
function isBlockedIpAddress(address) {
    return !!(literal(bare(address)) & BLOCKED);
}
/**
 * True when a hostname must never be fetched even before DNS runs: a literal
 * private IP, `localhost`, or a name in a scope that only resolves on this
 * machine or LAN.
 */
function isBlockedHostname(hostname) {
    const host = hostname.trim().toLowerCase().replace(/\.$/, '');
    return !!(policy.hostFlags(host) & 2) || isBlockedIpAddress(host);
}
/** True when a hostname is an IP literal, which needs no DNS resolution. */
function isIpLiteral(hostname) {
    return !!(literal(bare(hostname)) & LITERAL);
}
