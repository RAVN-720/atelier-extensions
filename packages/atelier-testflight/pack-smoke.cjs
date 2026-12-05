'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')

test('packs, unpacks, and activates the independent TestFlight extension', t => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'atelier-testflight-pack-'))
  t.after(() => rmSync(temporaryDirectory, { recursive: true, force: true }))
  const [packed] = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', temporaryDirectory
  ], { cwd: __dirname, encoding: 'utf8' }))
  assert.equal(packed.name, 'atelier-testflight')
  assert.deepEqual(packed.files.map(file => file.path).sort(), ['README.md', 'apple-reader.cjs', 'index.cjs', 'package.json'])
  execFileSync('tar', ['-xzf', join(temporaryDirectory, packed.filename), '-C', temporaryDirectory])

  const root = join(temporaryDirectory, 'package')
  const manifest = require(join(root, 'package.json'))
  assert.deepEqual(manifest.engines, { atelier: '1.2.0' })
  assert.deepEqual(manifest.contributes, { deploymentVerifiers: ['testflight'] })
  const verifiers = new Map()
  assert.equal(require(root).activate({
    deployments: { helpers: {}, registerVerifier: (id, verifier) => verifiers.set(id, verifier) }
  }), undefined)
  assert.deepEqual([...verifiers.keys()], manifest.contributes.deploymentVerifiers)
  const verifier = verifiers.get('testflight')
  assert.equal(typeof verifier.verifyTargets, 'function')
  assert.equal(verifier.supportsCompanionTargets, false)
  assert.equal(verifier.bindingUsesCommitStatuses, false)
})
