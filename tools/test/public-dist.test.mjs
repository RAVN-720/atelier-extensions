import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fingerprint, validate } from '../public-dist.mjs'

test('public distribution requires the scanned main commit and exact hosted output', t => {
  const root = mkdtempSync(join(tmpdir(), 'dist-check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'a'), 'original')
  const digest = fingerprint(root), head = 'a'.repeat(40)
  const env = { GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REPOSITORY_ID:'1484715650',
    GITHUB_REPOSITORY_OWNER_ID:'96278763', GITHUB_REF:'refs/heads/main', GITHUB_SHA:head,
    RUNNER_ENVIRONMENT:'github-hosted', SCANNED_SOURCE:head, SCANNED_OUTPUT:digest }
  validate(env, head, digest)
  for (const key of Object.keys(env)) assert.throws(() => validate({ ...env, [key]: 'other' }, head, digest))
  writeFileSync(join(root, 'a'), 'changed')
  assert.throws(() => validate(env, head, fingerprint(root)))
  writeFileSync(join(root, 'a'), 'original')
  renameSync(join(root, 'a'), join(root, 'b'))
  assert.throws(() => validate(env, head, fingerprint(root)))
  symlinkSync('b', join(root, 'a'))
  assert.throws(() => fingerprint(root))
})
