'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')

test('packed GitHub PR extension activates without an Atelier source checkout', t => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'atelier-github-pr-pack-'))
  t.after(() => rmSync(temporaryDirectory, { recursive: true, force: true }))
  const [packed] = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', temporaryDirectory
  ], { cwd: __dirname, encoding: 'utf8' }))
  assert.equal(packed.name, 'atelier-github-pr')
  assert.deepEqual(packed.files.map(file => file.path).sort(), ['README.md', 'commit-status.cjs', 'index.cjs', 'package.json'])

  execFileSync('tar', ['-xzf', join(temporaryDirectory, packed.filename), '-C', temporaryDirectory])
  const root = join(temporaryDirectory, 'package')
  const manifest = require(join(root, 'package.json'))
  assert.deepEqual(manifest.engines, { atelier: '1.9.0' })
  assert.deepEqual(manifest.contributes.deploymentVerifiers, ['github-commit-status'])

  const verifiers = new Map()
  assert.equal(require(root).activate({
    pullRequests: { registerStatusProvider() {} },
    features: { register() {} },
    deployments: { helpers: {}, registerVerifier: (id, verifier) => verifiers.set(id, verifier) }
  }), undefined)
  assert.deepEqual([...verifiers.keys()], manifest.contributes.deploymentVerifiers)
  const verifier = verifiers.get('github-commit-status')
  assert.equal(typeof verifier.verifyTargets, 'function')
  assert.equal(typeof verifier.bindTarget, 'function')
  assert.equal(typeof verifier.reviewTarget, 'function')
  assert.equal(verifier.bindingUsesCommitStatuses, false)
})
