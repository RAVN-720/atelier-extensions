import { describe,expect,it } from 'vitest'
import {
faviconOrigin,faviconPageUrl,isBlockedHostname,isBlockedIpAddress,isFaviconContentType,
isIpLiteral,parseIconLinks,pickFaviconSource,pickVendorAvatarUrls,vendorAvatarUrl
} from '../src/host'
import type { ProjectResource,ProjectResourceKind } from '../src/host'

function resource(kind: ProjectResourceKind, url: string | null, sortOrder = 0): ProjectResource {
  return { kind, url, path: null, sortOrder }
}

describe('faviconOrigin', () => {

  it('understands the git remote spellings a repo resource carries', () => {
    expect(faviconOrigin('git@github.com:ACMECorp/atelier.git')).toBe('https://github.com')
    expect(faviconOrigin('ssh://git@gitlab.com/team/repo.git')).toBe('https://gitlab.com')
  })

  it('rejects anything without a public web host', () => {
    for (const url of ['', '   ', null, undefined, 'file:///home/you/atelier', 'http://localhost:5173',
      'https://127.0.0.1:8787/health', 'http://192.168.1.5', 'https://daemon-host.local/x', 'https://svc.internal',
      'not a url', '/home/you/atelier']) {
      expect(faviconOrigin(url), String(url)).toBeNull()
    }
  })
})

describe('faviconPageUrl', () => {
  it('scans the resource page itself, minus the fragment', () => {
    expect(faviconPageUrl('https://example.com/docs/design#tokens')).toBe('https://example.com/docs/design')
  })

})

describe('pickFaviconSource', () => {
  it('prefers the project website over a shared code host', () => {
    const picked = pickFaviconSource([
      resource('repo', 'https://github.com/ACMECorp/atelier'),
      resource('website', 'https://atelier.example/app', 1)
    ])
    expect(picked).toEqual({ origin: 'https://atelier.example', pageUrl: 'https://atelier.example/app' })
  })

  it('skips resources with no usable web host and keeps sort order within a kind', () => {
    expect(pickFaviconSource([
      resource('website', 'file:///home/you/site'),
      resource('website', 'https://second.example', 1),
      resource('website', 'https://third.example', 2)
    ])?.origin).toBe('https://second.example')
  })

})

describe('vendor marks', () => {

  it('never hands a repository the host\'s own favicon', () => {
    expect(pickFaviconSource([resource('repo', 'https://github.com/ACMECorp/atelier')])).toBeNull()
    expect(pickFaviconSource([
      resource('repo', 'https://github.com/ACMECorp/atelier'),
      resource('website', 'https://atelier.example', 1)
    ])?.origin).toBe('https://atelier.example')
  })

  it('turns a repository URL into its owner\'s avatar instead', () => {
    expect(vendorAvatarUrl('https://github.com/ACMECorp/atelier')).toBe('https://github.com/ACMECorp.png?size=128')
    expect(vendorAvatarUrl('git@github.com:example-co/shop.git')).toBe('https://github.com/example-co.png?size=128')
    expect(vendorAvatarUrl('https://gitlab.com/team/thing')).toBe('https://gitlab.com/team.png')
    expect(vendorAvatarUrl('https://atelier.example/app')).toBeNull()
  })

})

describe('parseIconLinks', () => {
  const page = 'https://example.com/app/index.html'

  it('ranks a declared mid-size icon above an undeclared one and resolves relative hrefs', () => {
    const html = `
      <link rel="stylesheet" href="/a.css">
      <link rel="icon" href="/fallback.png">
      <link rel="icon" sizes="64x64" href="icons/64.png">
    `
    expect(parseIconLinks(html, page)).toEqual([
      'https://example.com/app/icons/64.png',
      'https://example.com/fallback.png'
    ])
  })

  it('ignores non-icon links, hrefless tags, and non-http schemes', () => {
    const html = `
      <link rel="canonical" href="/home">
      <link rel="icon">
      <link rel="icon" href="data:image/png;base64,AAAA">
      <link rel="icon" href="javascript:alert(1)">
    `
    expect(parseIconLinks(html, page)).toEqual([])
    expect(parseIconLinks('<html><head><title>x</title></head></html>', page)).toEqual([])
  })
})

describe('isFaviconContentType', () => {

  it('rejects an HTML error page served with 200', () => {
    expect(isFaviconContentType('text/html; charset=utf-8')).toBe(false)
    expect(isFaviconContentType(null)).toBe(false)
    expect(isFaviconContentType('application/octet-stream')).toBe(false)
  })
})

/* The blocklist is the last thing standing between a page we do not control
   and the daemon's own network. It has to understand the spellings an attacker
   would reach for, not just the tidy ones. */
describe('isBlockedIpAddress', () => {
  it('blocks loopback, RFC1918, CGNAT and link-local IPv4', () => {
    for (const ip of ['127.0.0.1', '127.1.2.3', '10.0.0.1', '172.16.5.4', '172.31.255.255',
      '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '255.255.255.255', '224.0.0.1']) {
      expect(isBlockedIpAddress(ip), ip).toBe(true)
    }
  })

  it('allows an ordinary public IPv4', () => {
    for (const ip of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '172.32.0.1', '172.15.0.1', '100.63.255.255']) {
      expect(isBlockedIpAddress(ip), ip).toBe(false)
    }
  })

  it('blocks IPv6 loopback, unique-local, link-local and ff00::/8 group addresses', () => {
    for (const ip of ['::1', '[::1]', '::', 'fe80::1', 'FE80::1%en0', 'fc00::1', 'fd12:3456::1', 'ff02::1']) {
      expect(isBlockedIpAddress(ip), ip).toBe(true)
    }
    expect(isBlockedIpAddress('2606:4700:4700::1111')).toBe(false)
  })

  /* The dotted spelling is the one an attacker would NOT use, because `URL`
     rewrites it: `http://[::ffff:127.0.0.1]` has hostname `[::ffff:7f00:1]`
     by the time anything downstream sees it. The blocklist has to read the
     address, not the text. */
  it('sees through the hex form URL canonicalizes a mapped address into', () => {
    for (const ip of ['::ffff:7f00:1', '::ffff:a00:1', '::ffff:a9fe:a9fe', '::ffff:c0a8:1',
      '0:0:0:0:0:ffff:7f00:1', '::FFFF:7F00:1']) {
      expect(isBlockedIpAddress(ip), ip).toBe(true)
    }
    expect(isBlockedIpAddress('::ffff:5db8:d822')).toBe(false) // 93.184.216.34
  })

  it('sees through the other prefixes that carry an IPv4 address', () => {
    expect(isBlockedIpAddress('::127.0.0.1')).toBe(true)       // IPv4-compatible
    expect(isBlockedIpAddress('::93.184.216.34')).toBe(true)   // deprecated range, never public
    expect(isBlockedIpAddress('64:ff9b::7f00:1')).toBe(true)   // NAT64 well-known prefix
    expect(isBlockedIpAddress('64:ff9b::5db8:d822')).toBe(false)
    expect(isBlockedIpAddress('2002:7f00:1::1')).toBe(true)    // 6to4 wrapping 127.0.0.1
    expect(isBlockedIpAddress('2002:5db8:d822::1')).toBe(false)
  })

  it('refuses an IPv6 literal it cannot parse instead of assuming it is public', () => {
    for (const ip of ['fe80:::1', '12345::1', 'gggg::1', '1:2:3:4:5:6:7:8:9', '::ffff:999.1.1.1', ':']) {
      expect(isBlockedIpAddress(ip), ip).toBe(true)
    }
  })
})

describe('isBlockedHostname', () => {
  it('blocks names that only ever resolve on this machine or LAN', () => {
    for (const host of ['localhost', 'app.localhost', 'printer.local', 'db.internal', 'x.home.arpa',
      '1.0.0.127.in-addr.arpa', '127.0.0.1', '[::1]']) {
      expect(isBlockedHostname(host), host).toBe(true)
    }
  })

  it('allows a normal public hostname, trailing dot and case included', () => {
    for (const host of ['example.com', 'EXAMPLE.COM.', 'assets.cdn.example']) {
      expect(isBlockedHostname(host), host).toBe(false)
    }
  })
})

describe('isIpLiteral', () => {
  it('tells an address apart from a name that needs DNS', () => {
    expect(isIpLiteral('93.184.216.34')).toBe(true)
    expect(isIpLiteral('[2606:4700::1]')).toBe(true)
    expect(isIpLiteral('example.com')).toBe(false)
    // A shorthand form is not recognized as a literal, so it still gets
    // resolved and judged on the answer rather than waved through.
    expect(isIpLiteral('0x7f.1')).toBe(false)
  })
})

it('ranks duplicates at their first best declaration and preserves UTF-16 href offsets', () => {
  const html = '🌕 <link href=a rel=icon><link href=b rel=icon sizes=64x64>' +
    '<link rel="shortcut ICON" href=a sizes=64x64><link rel=icon href=c sizes=64x64>' +
    '<link rel=icon href=b sizes=64x64>'
  expect(parseIconLinks(html, 'https://site.example')).toEqual(['b', 'a', 'c'].map(key => 'https://site.example/' + key))
})

it('keeps address checks bounded and independent of earlier scans and large suffixes', () => {
  const extra = 'x'.repeat(100_000)
  expect(isBlockedIpAddress('fe80::1%' + extra)).toBe(true)
  expect(isBlockedIpAddress('2001:db8::1%' + extra)).toBe(false)
  expect(isBlockedIpAddress('2001:db8::1' + extra)).toBe(true)
  expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true)
  expect(isBlockedIpAddress('2001:db8::1')).toBe(false)
  expect(isFaviconContentType(' Image/PNG ' + ';'.repeat(100_000))).toBe(true)
})

it('orders duplicate vendor avatars by the winning resource, keeping stable ties', () => {
  const entry = (kind: ProjectResourceKind, owner: string, sortOrder: number): ProjectResource =>
    ({ kind, url: 'https://github.com/' + owner + '/project', sortOrder, path: null })
  expect(pickVendorAvatarUrls([
    entry('deploy', 'first', 1), entry('repo', 'second', 3),
    entry('repo', 'first', 3), entry('repo', 'third', 1)
  ])).toEqual(['third', 'second', 'first'].map(owner => 'https://github.com/' + owner + '.png?size=128'))
})

it('isolates nested ranking calls and restores ranking state after input errors', () => {
  const page = 'https://fixture.example'
  const icon = '<link rel="icon" href="icon.svg">'
  const nested = { ...resource('repo', null), get url() {
    expect(parseIconLinks(icon, page)).toEqual([page + '/icon.svg'])
    return 'https://github.com/bravo/repo'
  } }
  expect(pickVendorAvatarUrls([resource('repo', 'https://github.com/alpha/repo'), nested]))
    .toEqual(['alpha', 'bravo'].map(owner => 'https://github.com/' + owner + '.png?size=128'))
  expect(() => pickVendorAvatarUrls([nested, { ...nested, get url(): string { throw Error('fixture') } }])).toThrow('fixture')
  expect(parseIconLinks(icon, page)).toEqual([page + '/icon.svg'])
})
