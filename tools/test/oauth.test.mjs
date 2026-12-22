import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NORMALIZED_FIELDS, OAUTH_API, parseManifest, vendoredSdkVersion } from '../lib/manifest.mjs'
import { compareVersions } from '../lib/rules.mjs'
import { manifest, REPO } from './helpers.mjs'

const EVENTS = 'https://www.googleapis.com/auth/calendar.events'
const sdk = (oauth, engine = '^1.34.0') => manifest('demo', { engines: { atelier: engine }, contributes: { features: ['demo'], oauth } })

test('parseManifest reads contributes.oauth and keeps it through normalization', () => {
  assert.ok(NORMALIZED_FIELDS.includes('contributes'))
  const oauth = [{ provider: 'google', scopes: [EVENTS] }]
  assert.deepEqual(parseManifest(sdk(oauth), 'demo', '1.34.0').contributes.oauth, oauth)
  const four = ['google', 'slack', 'notion', 'linear'].map(provider => ({ provider, scopes: ['read'] }))
  assert.equal(parseManifest(sdk(four), 'demo', '1.34.0').contributes.oauth.length, 4)
  const twenty = Array.from({ length: 20 }, (_, i) => 'scope-' + i)
  assert.equal(parseManifest(sdk([{ provider: 'google', scopes: twenty }]), 'demo', '1.34.0').contributes.oauth[0].scopes.length, 20)
})

test('parseManifest refuses malformed oauth contributions', () => {
  const bad = {
    notList: { provider: 'google', scopes: [EVENTS] },
    empty: [],
    five: ['a', 'b', 'c', 'd', 'e'].map(provider => ({ provider, scopes: ['read'] })),
    sameProvider: [{ provider: 'google', scopes: [EVENTS] }, { provider: 'google', scopes: ['other'] }],
    providerCase: [{ provider: 'Google', scopes: [EVENTS] }],
    noProvider: [{ scopes: [EVENTS] }],
    noScopes: [{ provider: 'google', scopes: [] }],
    scopesNotList: [{ provider: 'google', scopes: EVENTS }],
    blankScope: [{ provider: 'google', scopes: [''] }],
    spacedScope: [{ provider: 'google', scopes: ['openid email'] }],
    longScope: [{ provider: 'google', scopes: ['x'.repeat(257)] }],
    manyScopes: [{ provider: 'google', scopes: Array.from({ length: 21 }, (_, i) => 'scope-' + i) }],
    repeatedScope: [{ provider: 'google', scopes: [EVENTS, EVENTS] }],
    numberScope: [{ provider: 'google', scopes: [7] }],
  }
  for (const [name, oauth] of Object.entries(bad)) assert.throws(() => parseManifest(sdk(oauth), 'demo', '1.34.0'), /invalid manifest: oauth/, name)
})

test('contributes.oauth needs engines.atelier 1.34.0, and the vendored SDK supplies it', () => {
  const oauth = [{ provider: 'google', scopes: [EVENTS] }]
  assert.throws(() => parseManifest(sdk(oauth, '^1.32.0'), 'demo', '1.34.0'), /oauth needs engines.atelier \^1.34.0/)
  assert.throws(() => parseManifest(sdk(oauth), 'demo', '1.32.0'), /unsupported api/)
  assert.ok(compareVersions(vendoredSdkVersion(REPO), OAUTH_API) >= 0)
})
