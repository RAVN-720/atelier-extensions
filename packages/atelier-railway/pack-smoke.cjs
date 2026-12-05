'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')

test('packed Railway extension activates without an Atelier source checkout', t => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'atelier-railway-pack-'))
  t.after(() => rmSync(temporaryDirectory, { recursive: true, force: true }))
  const [packed] = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', temporaryDirectory
  ], { cwd: __dirname, encoding: 'utf8' }))
  assert.equal(packed.name, 'atelier-railway')
  assert.deepEqual(packed.files.map(file => file.path).sort(), ['README.md', 'index.cjs', 'package.json'])

  execFileSync('tar', ['-xzf', join(temporaryDirectory, packed.filename), '-C', temporaryDirectory])
  const root = join(temporaryDirectory, 'package')
  const manifest = require(join(root, 'package.json'))
  assert.deepEqual(manifest.engines, { atelier: '1.1.0' })
  assert.deepEqual(manifest.contributes, { deploymentVerifiers: ['railway'] })

  const verifiers = new Map()
  assert.equal(require(root).activate({
    deployments: { helpers: {}, registerVerifier: (id, verifier) => verifiers.set(id, verifier) }
  }), undefined)
  assert.deepEqual([...verifiers.keys()], manifest.contributes.deploymentVerifiers)
  assert.equal(typeof verifiers.get('railway').verifyTargets, 'function')
  assert.equal(typeof verifiers.get('railway').bindTarget, 'function')
})
