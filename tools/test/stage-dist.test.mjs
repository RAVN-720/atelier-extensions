import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { listFiles, normalizedManifest, stage, workspaceDirs } from '../stage-dist.mjs'
import { manifest, tempDir, writeTree } from './helpers.mjs'

function workspace(t) {
  const root = tempDir(t)
  writeTree(root, {
    'package.json': { name: 'ws', private: true, workspaces: ['packages/*'] },
    'packages/zeta-ext/package.json': manifest('zeta-ext', { private: true, displayName: 'Zeta', displayNames: { en: 'Zeta', 'zh-TW': '範例' }, category: 'feature', tags: ['review', 'tasks'], files: ['index.cjs', 'bin', 'README.md'], scripts: { build: 'true' }, devDependencies: { esbuild: '*' } }),
    'packages/zeta-ext/index.cjs': 'module.exports = {}\n',
    'packages/zeta-ext/bin/run.mjs': 'export {}\n',
    'packages/zeta-ext/README.md': '# Zeta\n',
    'packages/zeta-ext/src/index.ts': 'export {}\n',
    'packages/alpha-ext/package.json': manifest('alpha-ext', { type: 'commonjs', files: ['index.cjs'] }),
    'packages/alpha-ext/index.cjs': 'module.exports = {}\n'
  })
  chmodSync(join(root, 'packages/zeta-ext/bin/run.mjs'), 0o755)
  return root
}

test('workspaceDirs lists packages/* folders with a package.json', t => {
  const root = workspace(t)
  assert.deepEqual(workspaceDirs(root).map(dir => dir.split('/').pop()), ['alpha-ext', 'zeta-ext'])
})

test('stage copies the npm pack file list at 0644 with a normalized package.json and sorted index', t => {
  const root = workspace(t), lines = []
  const { ids, notices } = stage({ root, log: line => lines.push(line) })
  const out = join(root, 'out')
  assert.deepEqual(ids, ['alpha-ext', 'zeta-ext'])
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')), { extensions: ['alpha-ext', 'zeta-ext'] })
  assert.ok(existsSync(join(out, 'zeta-ext/bin/run.mjs')))
  assert.ok(!existsSync(join(out, 'zeta-ext/src')), 'files outside the pack list are not shipped')
  for (const path of ['zeta-ext/bin/run.mjs', 'zeta-ext/index.cjs', 'zeta-ext/package.json', 'index.json']) assert.equal(statSync(join(out, path)).mode & 0o777, 0o644, path)
  const zeta = JSON.parse(readFileSync(join(out, 'zeta-ext/package.json'), 'utf8'))
  assert.deepEqual(Object.keys(zeta), ['name', 'displayName', 'displayNames', 'version', 'description', 'main', 'engines', 'category', 'tags', 'contributes'])
  assert.deepEqual(zeta.displayNames, { en: 'Zeta', 'zh-TW': '範例' })
  assert.deepEqual(zeta.tags, ['review', 'tasks'])
  assert.equal(JSON.parse(readFileSync(join(out, 'alpha-ext/package.json'), 'utf8')).type, 'commonjs')
  assert.ok(notices.some(n => n.includes('bin/run.mjs: executable bit dropped')))
  assert.ok(notices.some(n => n.includes('alpha-ext: no README.md')))
})

test('stage removes a previous out/ first', t => {
  const root = workspace(t)
  writeTree(root, { 'out/stale/file.txt': 'old' })
  stage({ root, log: () => {} })
  assert.ok(!existsSync(join(root, 'out/stale')))
})

test('stage refuses a folder that differs from the package name', t => {
  const root = tempDir(t)
  writeTree(root, { 'package.json': { workspaces: ['packages/*'] }, 'packages/other/package.json': manifest('real-name'), 'packages/other/index.cjs': '' })
  assert.throws(() => stage({ root, log: () => {} }), /folder name must equal/)
})

test('normalizedManifest keeps only the fields the daemon reads, in a fixed order', () => {
  assert.deepEqual(Object.keys(normalizedManifest({ scripts: {}, contributes: {}, name: 'x', private: true, version: '1.0.0', files: [] })), ['name', 'version', 'contributes'])
})

test('stage ships a managed extension.json package: pack files plus manifest references, no package.json', t => {
  const root = tempDir(t)
  writeTree(root, {
    'package.json': { name: 'ws', private: true, workspaces: ['packages/*'] },
    'packages/kit/package.json': { name: 'kit', version: '1.0.0', private: true, files: ['docs', 'README.md'], scripts: { build: 'true' } },
    'packages/kit/extension.json': { id: 'kit', version: '1.0.0', engine: { api: 2 }, name: { en: 'Kit', 'zh-TW': '套件' }, tags: ['tasks'], description: 'Kit', readme: 'README.md',
      server: { api: 1, main: 'index.cjs' }, permissions: ['hooks:handlers'], skills: [{ key: 'guide', slug: 'guide', file: 'skills/guide/SKILL.md' }],
      contributes: { views: [{ id: 'kit.panel', script: './dist/panel.js', style: './dist/panel.css' }] } },
    'packages/kit/index.cjs': 'module.exports = {}\n',
    'packages/kit/dist/panel.js': '(()=>{})()\n',
    'packages/kit/dist/panel.css': 'body{}\n',
    'packages/kit/README.md': '# Kit\n',
    'packages/kit/docs/usage.md': '# Usage\n',
    'packages/kit/skills/guide/SKILL.md': '# Guide\n',
    'packages/kit/skills/guide/refs/table.csv': 'a\n',
    'packages/kit/skills/guide/.DS_Store': '',
    'packages/kit/src/index.ts': 'export {}\n',
    'packages/data-only/extension.json': { id: 'data-only', version: '2.0.0-beta.1', engine: { api: 2 }, name: 'Data', description: 'Data', readme: 'README.md' },
    'packages/data-only/README.md': '# Data\n',
    'packages/data-only/notes.txt': 'not referenced\n',
    'packages/sdk-ext/package.json': manifest('sdk-ext', { files: ['index.cjs', 'README.md'] }),
    'packages/sdk-ext/index.cjs': '',
    'packages/sdk-ext/README.md': '# SDK\n'
  })
  const { ids } = stage({ root, log: () => {} })
  const out = join(root, 'out')
  assert.deepEqual(ids, ['data-only', 'kit', 'sdk-ext'])
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')), { extensions: ['data-only', 'kit', 'sdk-ext'] })
  const listing = id => listFiles(join(out, id))
  assert.deepEqual(listing('kit'), ['README.md', 'dist/panel.css', 'dist/panel.js', 'docs/usage.md', 'extension.json', 'index.cjs', 'skills/guide/SKILL.md', 'skills/guide/refs/table.csv'])
  assert.deepEqual(listing('data-only'), ['README.md', 'extension.json'])
  assert.equal(readFileSync(join(out, 'kit/extension.json'), 'utf8'), readFileSync(join(root, 'packages/kit/extension.json'), 'utf8'), 'extension.json is copied byte for byte')
  assert.equal(statSync(join(out, 'kit/extension.json')).mode & 0o777, 0o644)
  assert.ok(existsSync(join(out, 'sdk-ext/package.json')))
})

test('stage refuses a managed package whose package.json also declares engines.atelier, or whose id differs from its folder', t => {
  const both = tempDir(t)
  writeTree(both, { 'package.json': { workspaces: ['packages/*'] }, 'packages/kit/package.json': manifest('kit'), 'packages/kit/index.cjs': '',
    'packages/kit/extension.json': { id: 'kit', version: '1.0.0', engine: { api: 2 } } })
  assert.throws(() => stage({ root: both, log: () => {} }), /only one extension manifest format/)
  const renamed = tempDir(t)
  writeTree(renamed, { 'package.json': { workspaces: ['packages/*'] }, 'packages/kit/extension.json': { id: 'other', version: '1.0.0', engine: { api: 2 } } })
  assert.throws(() => stage({ root: renamed, log: () => {} }), /folder name must equal the extension.json id/)
})
