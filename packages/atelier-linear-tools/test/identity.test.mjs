import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { linearSettings, readLinearIdentity } from '../lib/identity.mjs'

const linear = { email: 'sam@example.com', workspace: 'acme', team: 'Core', product: 'Acme' }
const fields = Object.keys(linear)

function identityFile(t) {
  const directory = mkdtempSync(join(tmpdir(), 'atelier-linear-identity-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const env = { ATELIER_DATA: directory }
  const path = join(directory, 'identity.json')
  const write = value => writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  return { env, path, write }
}

test('reads an existing Linear block and ignores independent desktop fields', t => {
  const { env, write } = identityFile(t)
  write({ linear, chromeProfiles: 'obsolete' })
  assert.deepEqual(readLinearIdentity(env), linear)
  write({ linear: { ...linear, workspace: 'acme/../x' } })
  assert.equal(readLinearIdentity(env), null)
})

test('keeps the account scope when the optional product name is unusable', t => {
  const { env, write } = identityFile(t)
  const { product: _product, ...scope } = linear
  for (const product of [7, '', ' ', 'x'.repeat(41), 'Acme\nx', 'Acme\u2028x']) {
    write({ linear: { ...scope, product } })
    assert.deepEqual(readLinearIdentity(env), scope)
  }
})

test('treats missing or unreadable legacy configuration as absent', t => {
  const { env, path, write } = identityFile(t)
  assert.equal(readLinearIdentity(env), null)
  for (const invalid of [{ displayName: 'Sam' }, { linear, extra: 'x'.repeat(70_000) }, '{"linear":']) {
    write(invalid)
    assert.equal(readLinearIdentity(env), null)
  }
  rmSync(path)
  mkdirSync(path)
  assert.equal(readLinearIdentity(env), null)
})

test('takes per-field flags over stored values without accepting invalid flags', t => {
  const { env, write } = identityFile(t)
  write({ linear })
  assert.deepEqual(linearSettings({}, fields, env), linear)
  assert.deepEqual(linearSettings({ email: 'flag@example.com', team: 'Other' }, fields, env), {
    ...linear, email: 'flag@example.com', team: 'Other'
  })
  assert.throws(() => linearSettings({ product: 'a\nb' }, fields, env), /Linear product is invalid/)
  assert.throws(() => linearSettings({ email: '' }, fields, env), /Linear email is invalid/)
})

test('names the relevant flag and file if configuration is missing', t => {
  const { env, path } = identityFile(t)
  assert.throws(() => linearSettings({}, ['email'], env), error =>
    error.message.includes('--assignee-email') && error.message.includes(path))
})
