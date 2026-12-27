import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { selection, lockChanges } from '../affected.mjs'
import { runScript } from '../workspaces.mjs'
import { tempDir, manifest, writeTree } from './helpers.mjs'

const sources = new Map([
  ['reader', "import '../../view-ui/Field'"],
  ['consumer', "import '../../reader/src/parser'"],
  ['other', '']
])

test('Rust input, sibling and shared edits include downstream consumers, excluding unrelated packages', () => {
  for (const path of ['packages/reader/rust/parser.rs', 'view-ui/Field.tsx']) {
    assert.deepEqual(selection([path], sources).workspaces, ['packages/consumer', 'packages/reader'])
  }
  assert.deepEqual(selection(['docs/guide.md'], sources), { checks: [], workspaces: [] })
  assert.deepEqual(selection(['packages/old/src/x.ts'], new Map([['client', "import '../../old/src/x'"]])).workspaces, ['packages/client'])
  assert.ok(selection(['packages/reader/view/settings.tsx'], sources).checks.includes('tools/test/dropdowns.test.mjs'))
})

test('a lock-only upgrade reaches transitive users and a version bump stays scoped', () => {
  const graph = {
    'packages/reader': { version: '1.0.0', devDependencies: { tool: '1' } },
    'packages/other': { version: '1.0.0' },
    'node_modules/tool': { dependencies: { util: '2' } },
    'node_modules/util': { version: '2.0.0' }
  }
  const bumped = { ...graph, 'packages/other': { version: '1.0.1' } }
  assert.deepEqual([...lockChanges(graph, bumped)], ['other'])
  const upgraded = { ...graph, 'node_modules/util': { version: '2.1.0' } }
  assert.deepEqual([...lockChanges(graph, upgraded)], ['reader'])
  assert.deepEqual([...lockChanges(graph, { ...graph, 'node_modules/tool': {} })], ['reader'])
})

test('an empty selection never expands to all package tests', t => {
  const root = tempDir(t)
  writeTree(root, {
    'package.json': { workspaces: ['packages/*'] },
    'packages/reader/package.json': manifest('reader', { scripts: { test: 'a' } }),
    'packages/other/package.json': manifest('other', { scripts: { test: 'b' } })
  })
  for (const expected of [[], ['packages/reader']]) {
    assert.deepEqual(runScript('test', { root, selected: new Set(expected), run: () => {} }), expected)
  }
})

test('dist jobs fetch the baseline and reserve full runs for a read-only night schedule', () => {
  const workflow = id => readFileSync(new URL('../../.github/workflows/' + id + '.yml', import.meta.url), 'utf8')
  for (const name of ['dist', 'prepare-dist']) {
    assert.match(workflow(name), /fetch-depth: 0/)
    assert.match(workflow(name), /npm run test:affected/)
    assert.doesNotMatch(workflow(name), /npm test\b/)
  }
  const night = workflow('nightly-tests')
  assert.match(night, /17 17 \* \* \*/)
  assert.match(night, /TZ=Asia\/Taipei/)
  assert.match(night, /npm run build\s+check_window\s+npm test/)
  assert.doesNotMatch(night, /push:|pull_request|contents: write|self-hosted/)
})
