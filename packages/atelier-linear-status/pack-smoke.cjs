'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')

test('packed Linear status extension activates without an Atelier source checkout', async t => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'atelier-linear-status-pack-'))
  t.after(() => rmSync(temporaryDirectory, { recursive: true, force: true }))
  const [packed] = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', temporaryDirectory
  ], { cwd: __dirname, encoding: 'utf8' }))
  assert.equal(packed.name, 'atelier-linear-status')
  assert.deepEqual(packed.files.map(file => file.path).sort(), ['README.md', 'index.cjs', 'package.json'])
  execFileSync('tar', ['-xzf', join(temporaryDirectory, packed.filename), '-C', temporaryDirectory])

  const root = join(temporaryDirectory, 'package')
  const manifest = require(join(root, 'package.json'))
  assert.deepEqual(manifest.engines, { atelier: '1.21.0' })
  assert.deepEqual(manifest.contributes, { quickLinkStatusProviders: ['linear'], features: ['watch-linear'] })

  const providers = new Map()
  const features = new Map()
  assert.equal(require(root).activate({
    features: { register: (id, provider) => features.set(id, provider) },
    quickLinks: { registerStatusProvider: (id, provider) => providers.set(id, provider) }
  }), undefined)
  assert.deepEqual([...providers.keys()], manifest.contributes.quickLinkStatusProviders)
  assert.equal(features.get('watch-linear').contractVersion, 1)
  const provider = providers.get('linear')
  assert.deepEqual(await provider({
    targets: [],
    fetch() { assert.fail('No targets') },
    apiKeyFor() { assert.fail('No targets') }
  }), new Map())
})
