import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkIcon, ICON_MAX_BYTES } from '../lib/icon.mjs'
import { NORMALIZED_FIELDS, parseManifest } from '../lib/manifest.mjs'
import { parseExtensionManifest } from '../lib/extension-manifest.mjs'
import { stage } from '../stage-dist.mjs'
import { verify } from '../verify-dist.mjs'
import { manifest, rootWithVendor, tempDir, writeTree } from './helpers.mjs'

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`
const MARK = svg('<path fill="#5E6AD2" d="M0 0h24v24H0z"/>')
const png = (width, height) => {
  const bytes = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes)
  bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12, 'ascii'); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20)
  return bytes
}
const sdk = (extra = {}) => manifest('demo', { engines: { atelier: '^1.32.0' }, icon: 'icon.svg', ...extra })

test('checkIcon takes square SVG, PNG and WebP marks and refuses hostile or oversized ones', () => {
  assert.equal(checkIcon('icon.svg', Buffer.from(MARK)), 'image/svg+xml')
  assert.equal(checkIcon('icon.png', png(64, 64)), 'image/png')
  const hostile = {
    script: svg('<script>alert(1)</script>'),
    handler: svg('<path onload="alert(1)" d="M0 0"/>'),
    unquoted: '<svg viewBox="0 0 24 24" onload=alert(1)></svg>',
    foreignObject: svg('<foreignObject><div/></foreignObject>'),
    style: svg('<style>path{fill:red}</style>'),
    externalHref: svg('<use href="https://example.test/a.svg#x"/>'),
    externalUrl: svg('<path style="fill:url(https://example.test/a)" d="M0 0"/>'),
    doctype: '<!DOCTYPE svg [<!ENTITY x "y">]>' + MARK,
    javascriptLink: svg('<a href="javascript:alert(1)"><path d="M0 0"/></a>')
  }
  for (const [name, text] of Object.entries(hostile)) assert.throws(() => checkIcon('icon.svg', Buffer.from(text)), /invalid extension icon/, name)
  assert.throws(() => checkIcon('icon.svg', Buffer.from('<svg viewBox="0 0 24 12"></svg>')), /not square/)
  assert.throws(() => checkIcon('icon.png', png(64, 32)), /not square/)
  assert.throws(() => checkIcon('icon.png', png(8, 8)), /size must be/)
  assert.throws(() => checkIcon('icon.svg', Buffer.alloc(ICON_MAX_BYTES + 1, 0x20)), /file must be/)
  assert.throws(() => checkIcon('icon.gif', Buffer.from('GIF89a')), /use a .svg/)
})

test('parseManifest reads icon, keeps it through normalization and needs engines.atelier 1.32.0', () => {
  assert.ok(NORMALIZED_FIELDS.includes('icon'), 'stage-dist would strip the icon')
  assert.equal(parseManifest(sdk({ icon: './icon.svg' }), 'demo', '1.32.0').icon, 'icon.svg')
  assert.throws(() => parseManifest(sdk({ engines: { atelier: '^1.31.0' } }), 'demo', '1.32.0'), /icon needs engines.atelier \^1.32.0/)
  for (const icon of ['../icon.svg', '/icon.svg', 'icon.gif', 'icon.SVG', 7]) {
    assert.throws(() => parseManifest(sdk({ icon }), 'demo', '1.32.0'), /icon must be a relative/, String(icon))
  }
  assert.equal(parseManifest(manifest('demo'), 'demo', '1.32.0').icon, undefined)
})

test('parseExtensionManifest reads a managed icon that ships in the package', () => {
  const base = { id: 'kit', version: '1.0.0', engine: { api: 2 }, name: 'Kit', description: 'Managed test package' }
  assert.equal(parseExtensionManifest({ ...base, icon: 'icon.svg' }, ['extension.json', 'icon.svg']).icon, 'icon.svg')
  assert.throws(() => parseExtensionManifest({ ...base, icon: 'icon.svg' }, ['extension.json']), /icon missing file/)
  assert.throws(() => parseExtensionManifest({ ...base, icon: 'icon.txt' }, ['extension.json', 'icon.txt']), /invalid extension manifest: icon/)
})

test('stage ships the icon even when files leaves it out, and verify checks its bytes', t => {
  const root = tempDir(t)
  writeTree(root, {
    'package.json': { name: 'ws', private: true, workspaces: ['packages/*'] },
    'packages/demo/package.json': sdk({ files: ['index.cjs', 'README.md'] }),
    'packages/demo/index.cjs': 'module.exports = {}\n',
    'packages/demo/README.md': '# Demo\n',
    'packages/demo/icon.svg': MARK
  })
  stage({ root, log: () => {} })
  assert.ok(existsSync(join(root, 'out/demo/icon.svg')))
  assert.equal(JSON.parse(readFileSync(join(root, 'out/demo/package.json'), 'utf8')).icon, 'icon.svg')
})

function stagedSdk(t, files) {
  const root = rootWithVendor(t), out = join(root, 'out')
  writeTree(out, { 'demo/package.json': sdk(), 'demo/index.cjs': 'module.exports = {}\n', 'demo/README.md': '# Demo\n', ...files, 'index.json': { extensions: ['demo'] } })
  return verify({ root, out })
}
function stagedManaged(t, files) {
  const root = rootWithVendor(t), out = join(root, 'out')
  writeTree(out, {
    'kit/extension.json': { id: 'kit', version: '1.0.0', engine: { api: 2 }, name: 'Kit', description: 'Managed test package', readme: 'README.md', icon: 'icon.svg' },
    'kit/README.md': '# Kit\n', ...files, 'index.json': { extensions: ['kit'] }
  })
  return verify({ root, out })
}

test('verify refuses a missing or hostile icon in either manifest format', t => {
  assert.deepEqual(stagedSdk(t, { 'demo/icon.svg': MARK }), [])
  assert.ok(stagedSdk(t, {}).some(f => /icon icon.svg is not shipped/.test(f)))
  assert.ok(stagedSdk(t, { 'demo/icon.svg': svg('<script>alert(1)</script>') }).some(f => /icon.svg: invalid extension icon/.test(f)))
  assert.deepEqual(stagedManaged(t, { 'kit/icon.svg': MARK }), [])
  assert.ok(stagedManaged(t, { 'kit/icon.svg': svg('<image href="https://example.test/x.png"/>') }).some(f => /links outside the file/.test(f)))
})
