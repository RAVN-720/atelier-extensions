'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')

test('npm pack is sufficient to install and activate both Vercel contributions', t => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'atelier-vercel-pack-'))
  t.after(() => rmSync(temporaryDirectory, { recursive: true, force: true }))
  const [packed] = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', temporaryDirectory
  ], { cwd: __dirname, encoding: 'utf8' }))
  assert.equal(packed.name, 'atelier-vercel')
  assert.deepEqual(packed.files.map(file => file.path).sort(), ['README.md', 'index.cjs', 'package.json', 'preview-status.cjs'])

  execFileSync('tar', ['-xzf', join(temporaryDirectory, packed.filename), '-C', temporaryDirectory])
  const root = join(temporaryDirectory, 'package')
  const manifest = require(join(root, 'package.json'))
  assert.deepEqual(manifest.engines, { atelier: '1.0.0' })
  assert.deepEqual(manifest.contributes, { deploymentVerifiers: ['vercel'], previewStatusProviders: ['vercel'] })
  const previewPath = require.resolve(join(root, 'preview-status.cjs'))
  const extension = require(root)
  assert.equal(extension.version, manifest.version)
  assert.equal(require.cache[previewPath], undefined)

  const verifiers = new Map()
  const providers = new Map()
  assert.equal(extension.activate({
    deployments: { helpers: {}, registerVerifier: (id, verifier) => verifiers.set(id, verifier) },
    previews: { registerStatusProvider: (id, provider) => providers.set(id, provider) }
  }), undefined)
  assert.deepEqual([...verifiers.keys()], manifest.contributes.deploymentVerifiers)
  assert.deepEqual([...providers.keys()], manifest.contributes.previewStatusProviders)
  assert.equal(typeof verifiers.get('vercel').verifyTargets, 'function')
  assert.equal(typeof verifiers.get('vercel').bindTarget, 'function')
  assert.equal(typeof verifiers.get('vercel').validateSkippedEvidence, 'function')
  assert.equal(providers.get('vercel'), require(previewPath))
})
