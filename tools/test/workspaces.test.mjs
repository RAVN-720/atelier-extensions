import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runScript } from '../workspaces.mjs'
import { manifest, tempDir, writeTree } from './helpers.mjs'

test('runs a script only in packages that define it, and succeeds with no packages', t => {
  const root = tempDir(t)
  writeTree(root, { 'package.json': { workspaces: ['packages/*'] } })
  assert.deepEqual(runScript('build', { root, run: () => assert.fail('nothing to run') }), [])
  writeTree(root, {
    'packages/a-ext/package.json': manifest('a-ext', { scripts: { build: 'x' } }),
    'packages/b-ext/package.json': manifest('b-ext')
  })
  const ran = []
  assert.deepEqual(runScript('build', { root, run: dir => ran.push(dir) }), ['packages/a-ext'])
  assert.equal(ran.length, 1)
})
