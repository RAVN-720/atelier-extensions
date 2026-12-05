'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')

test('packs and activates the independent Linear release provider', async t => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'atelier-linear-release-pack-'))
  t.after(() => rmSync(temporaryDirectory, { recursive: true, force: true }))
  const [packed] = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', temporaryDirectory
  ], { cwd: __dirname, encoding: 'utf8' }))
  assert.equal(packed.name, 'atelier-linear-release')
  assert.deepEqual(packed.files.map(file => file.path).sort(), ['README.md', 'index.cjs', 'package.json'])
  execFileSync('tar', ['-xzf', join(temporaryDirectory, packed.filename), '-C', temporaryDirectory])

  const root = join(temporaryDirectory, 'package')
  const manifest = require(join(root, 'package.json'))
  assert.deepEqual(manifest.engines, { atelier: '1.5.0' })
  assert.deepEqual(manifest.contributes, { releaseTrackerProviders: ['linear'] })
  class ReleaseRemoteError extends Error {}
  const providers = new Map()
  assert.equal(require(root).activate({
    releaseTrackers: {
      helpers: { ReleaseRemoteError },
      registerProvider: (id, provider) => providers.set(id, provider)
    }
  }), undefined)
  assert.deepEqual([...providers.keys()], manifest.contributes.releaseTrackerProviders)

  const provider = providers.get('linear')
  assert.equal(provider.assetUrl('https://uploads.linear.app/screenshot.png').hostname, 'uploads.linear.app')
  const client = provider.createClient({
    key: '', current: () => {},
    reserve() { assert.fail('Missing key') },
    fetch() { assert.fail('Missing key') }
  })
  await assert.rejects(client.issue('issue'), ReleaseRemoteError)
})
