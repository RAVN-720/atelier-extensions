import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditRequires, moduleSpecifiers, verify, VIEW_LIMITS } from '../verify-dist.mjs'
import { assertPackageEntries } from '../lib/rules.mjs'
import { vendoredSdkVersion } from '../lib/manifest.mjs'
import { manifest, REPO, rootWithVendor, tempDir, writeTree } from './helpers.mjs'

const MiB = 1024 * 1024
const view = { id: 'demo.panel', script: './dist/panel.js', style: './dist/panel.css', procedures: ['demo.read'] }

/** A valid staged out/ with one package; `files` overrides or adds package files. */
function staged(t, files = {}, { id = 'demo', index } = {}) {
  const root = rootWithVendor(t), out = join(root, 'out')
  writeTree(out, {
    [`${id}/package.json`]: manifest(id, { contributes: { features: ['demo'], views: [{ ...view, id: `${id}.panel` }] } }),
    [`${id}/index.cjs`]: 'const fs = require("node:fs"); const helper = require("./lib/helper.cjs"); module.exports = {}\n',
    [`${id}/lib/helper.cjs`]: 'module.exports = 1\n',
    [`${id}/dist/panel.js`]: '(()=>{require("not-checked-in-views")})()\n',
    [`${id}/dist/panel.css`]: 'body{}\n',
    [`${id}/README.md`]: '# Demo\n',
    ...files
  })
  writeTree(out, { 'index.json': index ?? { extensions: [id] } })
  return { root, out }
}
const failures = (t, files, options) => verify(staged(t, files, options))

test('a valid package passes', t => {
  assert.deepEqual(failures(t), [])
})

for (const directory of [null, 'Application Support', 'encoded # % 中文']) {
  test(`vendored SDK version is read from the tarball (${directory ?? 'current checkout'})`, t => {
    if (directory === null) {
      assert.match(vendoredSdkVersion(REPO), /^\d+\.\d+\.\d+$/)
      return
    }
    // Load the real test module from a relocated checkout, so import.meta.url
    // includes escaped characters even when the developer's checkout does not.
    const root = join(tempDir(t), directory)
    for (const entry of ['tools', 'vendor']) {
      cpSync(join(REPO, entry), join(root, entry), { recursive: true })
    }
    const result = spawnSync(process.execPath, [
      '--test', '--test-name-pattern', '^vendored SDK version is read from the tarball \\(current checkout\\)$',
      join(root, 'tools/test/verify-dist.test.mjs')
    ], {
      cwd: root, encoding: 'utf8', timeout: 30_000,
      // The nested runner needs its own test context to report failures by exit code.
      env: { ...process.env, NODE_TEST_CONTEXT: undefined }
    })
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`)
  })
}

test('limits: 500 files, 5 MiB per file, 20 MiB per package, 64 KiB index', t => {
  const many = Object.fromEntries(Array.from({ length: 495 }, (_, i) => [`demo/many/f${i}.txt`, 'x']))
  assert.ok(failures(t, many).some(f => /too many files/.test(f)))
  assert.ok(failures(t, { 'demo/big.bin': Buffer.alloc(5 * MiB + 1) }).some(f => /file too large/.test(f)))
  const total = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`demo/part${i}.bin`, Buffer.alloc(4.5 * MiB)]))
  assert.ok(failures(t, total).some(f => /package too large/.test(f)))
  const { root, out } = staged(t)
  writeFileSync(join(out, 'index.json'), JSON.stringify({ extensions: ['demo'] }) + ' '.repeat(64 * 1024))
  assert.ok(verify({ root, out }).some(f => /index.json is \d+ bytes/.test(f)))
})

test('path rules: hidden segments, colons, NFD names', t => {
  assert.ok(failures(t, { 'demo/.DS_Store': '' }).some(f => /invalid package path/.test(f)))
  assert.ok(failures(t, { 'demo/dist/.cache/x': '' }).some(f => /invalid package path/.test(f)))
  assert.ok(failures(t, { 'demo/a:b.txt': '' }).some(f => /invalid package path/.test(f)))
  assert.ok(failures(t, { ['demo/café.md']: '' }).some(f => /not NFC/.test(f)))
})

test('case and normalization collisions are refused (inventory check)', () => {
  assert.throws(() => assertPackageEntries([{ path: 'README.md', size: 1 }, { path: 'readme.md', size: 1 }]), /duplicate/)
  assert.throws(() => assertPackageEntries([{ path: 'café', size: 1 }, { path: 'café', size: 1 }]), /duplicate/)
  assert.throws(() => assertPackageEntries([{ path: 'a', size: 1 }, { path: 'A/b', size: 1 }]), /duplicate/)
})

test('symlinks and exec bits are refused', t => {
  const { root, out } = staged(t)
  symlinkSync('README.md', join(out, 'demo/LINK.md'))
  chmodSync(join(out, 'demo/lib/helper.cjs'), 0o755)
  const result = verify({ root, out })
  assert.ok(result.some(f => /LINK.md: symlink/.test(f)))
  assert.ok(result.some(f => /helper.cjs: executable bit/.test(f)))
})

test('view assets: missing, empty or over the host limits', t => {
  assert.ok(failures(t, { 'demo/dist/panel.js': '' }).some(f => /script 0 bytes violates/.test(f)))
  assert.ok(failures(t, { 'demo/dist/panel.js': Buffer.alloc(VIEW_LIMITS.script + 1, 32) }).some(f => /script \d+ bytes violates/.test(f)))
  assert.ok(failures(t, { 'demo/dist/panel.css': Buffer.alloc(VIEW_LIMITS.style + 1, 32) }).some(f => /style \d+ bytes violates/.test(f)))
  const { root, out } = staged(t)
  rmSync(join(out, 'demo/dist/panel.css'))
  assert.ok(verify({ root, out }).some(f => /panel.css is not shipped/.test(f)))
})

test('require audit: node: builtins and shipped relative files only', () => {
  const file = (path, text) => ({ path, bytes: Buffer.from(text) })
  const problems = auditRequires([
    file('index.cjs', 'require("node:fs");require("./a.cjs");require("./lib");require("fs");require("lodash");require("../outside.cjs");require("./missing.cjs");require(name)'),
    file('a.cjs', ''), file('lib/index.js', ''), file('view.js', 'require("react")'),
    file('m.mjs', 'import x from "node:path"\nimport y from "chalk"\nexport { z } from "./a.cjs"\nawait import("./nope.mjs")')
  ], new Set(['view.js']), 'commonjs')
  assert.deepEqual(problems.sort(), [
    'index.cjs: ../outside.cjs leaves the package',
    'index.cjs: ./missing.cjs is not shipped in the package',
    'index.cjs: non-literal require(n…) cannot be audited',
    'index.cjs: requires fs; only node: builtins and package-relative files are allowed (use node:fs)',
    'index.cjs: requires lodash; only node: builtins and package-relative files are allowed (bundle dependencies)',
    'm.mjs: ./nope.mjs is not shipped in the package',
    'm.mjs: requires chalk; only node: builtins and package-relative files are allowed (bundle dependencies)'
  ])
})

test('moduleSpecifiers ignores member calls such as module.require and __require', () => {
  assert.deepEqual(moduleSpecifiers('module.require("x"); __require("y"); typeof require; require.resolve("z")', false), { found: [], dynamic: [] })
})

test('manifest parity: engines newer than the vendored SDK, unknown contributions, missing main', t => {
  assert.ok(failures(t, { 'demo/package.json': manifest('demo', { engines: { atelier: '99.0.0' } }) }).some(f => /unsupported api/.test(f)))
  assert.ok(failures(t, { 'demo/package.json': manifest('demo', { contributes: { bogus: [] } }) }).some(f => /unknown extension contribution/.test(f)))
  assert.ok(failures(t, { 'demo/package.json': manifest('demo', { main: './missing.cjs' }) }).some(f => /main .* is not shipped/.test(f)))
  assert.ok(failures(t, { 'demo/package.json': manifest('demo', { name: 'other' }) }).some(f => /folder name/.test(f)))
  assert.ok(failures(t, { 'demo/package.json': { name: 'demo', version: '1.0.0' } }).some(f => /neither engines.atelier nor contributes/.test(f)))
  for (const [shareCredentialsWith, ok] of [[['other'], true], [['demo'], false], [['other', 'other'], false], ['other', false]]) {
    const found = failures(t, { 'demo/package.json': manifest('demo', { engines: { atelier: '^1.30.0' }, contributes: { shareCredentialsWith } }) })
    assert.equal(!found.some(f => /shareCredentialsWith/.test(f)), ok, `shareCredentialsWith ${shareCredentialsWith}`)
  }
  for (const [capabilities, ok] of [[['fullscreen', 'dictation', 'drawio'], true], [['camera'], false], [['drawio', 'drawio'], false]]) {
    const found = failures(t, { 'demo/package.json': manifest('demo', { contributes: { features: ['demo'], views: [{ ...view, capabilities }] } }) })
    assert.equal(!found.some(f => /invalid view capabilities/.test(f)), ok, `view capabilities ${capabilities}`)
  }
})

test('member views require a settings page and API 1.43', t => {
  const page = { ...view, slot: 'settings.page', title: 'Notes' }
  const check = (entry, atelier = '^1.43.0') => failures(t, {
    'demo/package.json': manifest('demo', { engines: { atelier }, contributes: { views: [entry] } })
  })
  const member = { ...page, audience: 'members' }
  assert.deepEqual(check(page, '^1.42.0'), [])
  assert.deepEqual(check(member), [])
  assert.match(check(member, '^1.42.0').join(), /member views need engines.atelier/)
  for (const entry of [{ ...member, slot: 'workspace.page' }, { ...member, slot: undefined },
    ...[null, false, 'member', 'admins', ['members']].map(audience => ({ ...page, audience }))]) {
    assert.match(check(entry).join(), /view audience/)
  }
})

test('package.json must be normalized and alone as a manifest format', t => {
  assert.ok(failures(t, { 'demo/package.json': manifest('demo', { scripts: {} }) }).some(f => /not normalized \(extra fields: scripts\)/.test(f)))
  assert.ok(failures(t, { 'demo/extension.json': '{}' }).some(f => /only one extension manifest format/.test(f)))
})

test('index.json must be sorted and match the folders exactly', t => {
  const { root, out } = staged(t, {}, { index: { extensions: ['demo', 'absent'] } })
  writeTree(out, { 'stray/package.json': manifest('stray') })
  const result = verify({ root, out })
  assert.ok(result.some(f => /not sorted/.test(f)))
  const fixed = staged(t, {}, { index: { extensions: ['absent', 'demo'] } })
  writeTree(fixed.out, { 'stray/package.json': manifest('stray') })
  const again = verify(fixed)
  assert.ok(again.includes('absent: listed in index.json but missing'))
  assert.ok(again.includes('stray: folder is not listed in index.json'))
})

test('version immutability against the published dist', t => {
  const { root, out } = staged(t), dist = join(root, 'dist')
  mkdirSync(dist)
  cpSync(join(out, 'demo'), join(dist, 'demo'), { recursive: true })
  assert.deepEqual(verify({ root, out, dist }), [], 'same version, same bytes')
  writeFileSync(join(out, 'demo/README.md'), '# Changed\n')
  assert.ok(verify({ root, out, dist }).some(f => /already published with other content/.test(f)))
  writeTree(out, { 'demo/package.json': manifest('demo', { version: '1.0.1', contributes: { features: ['demo'], views: [view] } }) })
  assert.deepEqual(verify({ root, out, dist }), [], 'a bumped version may change bytes')
  writeTree(dist, { 'demo/package.json': manifest('demo', { version: '2.0.0' }) })
  assert.ok(verify({ root, out, dist }).some(f => /lower than published 2.0.0/.test(f)))
})

test('profiles: SDK data packages map extension IDs to shipped JSON objects', t => {
  const profile = (profiles, files = {}) => failures(t, { 'demo/package.json': manifest('demo', { main: undefined, contributes: { views: [view], profiles } }), ...files })
  assert.deepEqual(profile({ 'other-ext': 'profiles/other.json' }, { 'demo/profiles/other.json': { owner: 'x' } }), [])
  assert.ok(profile({ 'Other': 'profiles/other.json' }).some(f => /profiles must map extension IDs/.test(f)))
  assert.ok(profile({ 'other-ext': '../other.json' }).some(f => /profiles must map extension IDs/.test(f)))
  assert.ok(profile({ 'other-ext': 'profiles/other.yaml' }).some(f => /profiles must map extension IDs/.test(f)))
  assert.ok(profile({ 'other-ext': 'profiles/missing.json' }).some(f => /missing.json is not shipped/.test(f)))
  assert.ok(profile({ 'other-ext': 'profiles/list.json' }, { 'demo/profiles/list.json': '[1]' }).some(f => /must hold a JSON object/.test(f)))
})

/** A staged managed package: extension.json plus files; `extension` overrides manifest fields. */
function managed(t, extension = {}, files = {}, id = 'kit') {
  const root = rootWithVendor(t), out = join(root, 'out')
  writeTree(out, {
    [`${id}/extension.json`]: { id, version: '1.0.0', engine: { api: 2 }, name: 'Kit', description: 'Managed test package', readme: 'README.md',
      skills: [{ key: 'guide', slug: 'guide', file: 'skills/guide/SKILL.md' }], ...extension },
    [`${id}/README.md`]: '# Kit\n',
    [`${id}/skills/guide/SKILL.md`]: '# Guide\n',
    [`${id}/skills/guide/data.csv`]: 'a,b\n',
    ...files,
    'index.json': { extensions: [id] }
  })
  return { root, out }
}
const server = { server: { api: 1, main: 'index.cjs' }, permissions: ['hooks:handlers'] }

test('managed: a data-only extension.json package passes', t => {
  assert.deepEqual(verify(managed(t)), [])
})

test('managed: a server package passes with index.cjs and permissions; its code is audited', t => {
  assert.deepEqual(verify(managed(t, server, { 'kit/index.cjs': 'require("node:fs"); require("./lib/a.cjs")\n', 'kit/lib/a.cjs': '' })), [])
  assert.ok(verify(managed(t, server, { 'kit/index.cjs': 'require("lodash")\n' })).some(f => /requires lodash/.test(f)))
})

test('managed: contributes.views are checked like SDK views; their scripts are not audited as server code', t => {
  const panel = { contributes: { views: [{ ...view, id: 'kit.panel' }] }, ...server }
  const files = { 'kit/index.cjs': '', 'kit/dist/panel.js': '(()=>{require("browser-only")})()\n', 'kit/dist/panel.css': 'body{}\n' }
  assert.deepEqual(verify(managed(t, panel, files)), [])
  const { root, out } = managed(t, panel, files)
  rmSync(join(out, 'kit/dist/panel.css'))
  assert.ok(verify({ root, out }).some(f => /panel.css is not shipped/.test(f)))
  assert.ok(verify(managed(t, panel, { ...files, 'kit/dist/panel.js': '' })).some(f => /script 0 bytes violates/.test(f)))
  assert.ok(verify(managed(t, { ...panel, contributes: { views: [{ ...view }] } }, files)).some(f => /package-prefixed view ID/.test(f)))
})

test('managed: core parseExtensionManifest rules', t => {
  const fails = (extension, files) => verify(managed(t, extension, files))
  assert.ok(fails({}, { 'kit/index.cjs': '' }).some(f => /undeclared executable code/.test(f)))
  assert.ok(fails({}, { 'kit/view.js': '' }).some(f => /undeclared executable code/.test(f)))
  assert.ok(fails({ server: { api: 1, main: 'index.cjs' } }, { 'kit/index.cjs': '' }).some(f => /server\/permissions/.test(f)))
  assert.ok(fails({ server: { api: 1, main: 'main.cjs' }, permissions: ['network'] }, { 'kit/main.cjs': '' }).some(f => /server\/permissions/.test(f)))
  assert.ok(fails({ ...server }).some(f => /server.main missing file/.test(f)))
  assert.ok(fails({ permissions: ['root'] }).some(f => /permissions/.test(f)))
  assert.ok(fails({ engine: { api: 1 } }).some(f => /engine.api/.test(f)))
  assert.ok(fails({ skills: [{ key: 'guide', slug: 'guide', file: 'skills/guide/GUIDE.md' }] }, { 'kit/skills/guide/GUIDE.md': '' }).some(f => /skill.file/.test(f)))
  assert.ok(fails({ readme: 'MISSING.md' }).some(f => /readme missing file/.test(f)))
  assert.ok(fails({ id: 'other' }).some(f => /does not match its folder/.test(f)))
  assert.ok(fails({ version: '1.0' }).some(f => /id\/version/.test(f)))
  assert.deepEqual(fails({ version: '1.0.0-rc.1' }), [], 'managed versions may be prereleases')
})

test('managed: package.json beside extension.json may not declare engines.atelier', t => {
  assert.deepEqual(verify(managed(t, {}, { 'kit/package.json': { name: 'kit', private: true } })), [])
  assert.ok(verify(managed(t, {}, { 'kit/package.json': manifest('kit', { main: undefined, contributes: {} }) })).some(f => /only one extension manifest format/.test(f)))
})

test('managed: extension.json is limited to 64 KiB and checked for immutability like SDK packages', t => {
  assert.ok(verify(managed(t, { tags: ['x'], description: 'x'.repeat(65 * 1024) })).some(f => /file too large: extension.json/.test(f)))
  const { root, out } = managed(t), dist = join(root, 'dist')
  mkdirSync(dist)
  cpSync(join(out, 'kit'), join(dist, 'kit'), { recursive: true })
  assert.deepEqual(verify({ root, out, dist }), [])
  writeFileSync(join(out, 'kit/README.md'), '# Changed\n')
  assert.ok(verify({ root, out, dist }).some(f => /already published with other content/.test(f)))
})

test('index.json lists SDK and managed packages together', t => {
  const { root, out } = staged(t)
  const kit = managed(t)
  cpSync(join(kit.out, 'kit'), join(out, 'kit'), { recursive: true })
  writeTree(out, { 'index.json': { extensions: ['demo', 'kit'] } })
  assert.deepEqual(verify({ root, out }), [])
})

test('every active network screen ships cache, quiet refresh, keyed motion and narrow layout support', async () => {
  const { viewContract } = await import('../view-contract.mjs')
  const view = { id:'sample.tasks', procedures:['sample.read'] }
  assert.equal(viewContract(view, '', '').length, 5)
  const js = 'bridge.readConfirmed(); bridge.saveConfirmed(); bridge.trackRead(); row.dataset.appendKey = id'
  assert.deepEqual(viewContract(view, js, '@media (max-width: 480px) {}'), [])
  assert.deepEqual(viewContract({ id:'sample.local' }, '', 'main {max-width:100%}'), [])
})
