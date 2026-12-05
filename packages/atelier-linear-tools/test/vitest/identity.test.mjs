// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readIdentity } from '@atelier-main/identity'
import { linearSettings, readLinearIdentity } from '../../lib/identity.mjs'

const linear = { email: 'sam@example.com', workspace: 'acme', team: 'Core', product: 'Acme' }
let data = ''
const write = value => writeFileSync(join(data, 'identity.json'), typeof value === 'string' ? value : JSON.stringify(value))
beforeEach(() => { data = mkdtempSync(join(tmpdir(), 'atelier-script-identity-')); vi.stubEnv('ATELIER_DATA', data) })
afterEach(() => { vi.unstubAllEnvs(); rmSync(data, { recursive: true, force: true }) })

describe('readLinearIdentity', () => {
  it.each([
    ['everything', { linear }], ['no product', { linear: { ...linear, product: undefined } }], ['a padded product', { linear: { ...linear, product: ' Acme 產品 ' } }],
    ...[7, '', ' ', 'x'.repeat(41), 'Acme\nx', 'Acme x'].map(product => [`product ${JSON.stringify(product)}`, { linear: { ...linear, product } }]),
    ...['sam', 'a b@example.com', '', 7, `${'x'.repeat(250)}@example.com`].map(email => [`email ${email}`, { linear: { ...linear, email } }]),
    ...['', 'acme/../x', 'x'.repeat(61), null].map(workspace => [`workspace ${workspace}`, { linear: { ...linear, workspace } }]),
    ...['', 'Core Team', 'x'.repeat(21), undefined].map(team => [`team ${team}`, { linear: { ...linear, team } }]),
    ['no block', { displayName: 'Sam' }], ['an array', []], ['null', null], ['broken JSON', '{"linear":'], ['an empty file', ''],
    ['an oversized file', { linear, pad: 'x'.repeat(70_000) }]
  ])('agrees with the daemon on %s', (_name, value) => {
    write(value)
    expect(readLinearIdentity()).toStrictEqual(readIdentity().linear)
  })

  it('accepts a full block and is null without a readable file', () => {
    expect(readLinearIdentity()).toBeNull()
    write({ linear })
    expect(readLinearIdentity()).toEqual(linear)
    rmSync(join(data, 'identity.json')); mkdirSync(join(data, 'identity.json'))
    expect(readLinearIdentity()).toBeNull()
  })
})

describe('linearSettings', () => {
  const all = ['email', 'workspace', 'team', 'product']
  it('takes a flag before identity.json, one value at a time', () => {
    write({ linear })
    expect(linearSettings({}, all)).toEqual(linear)
    expect(linearSettings({ email: 'flag@example.com', team: 'Other' }, all)).toEqual({ ...linear, email: 'flag@example.com', team: 'Other' })
  })
  it('needs no file when every value has a flag', () => { expect(linearSettings(linear, all)).toEqual(linear) })
  it.each([['email', '--assignee-email'], ['workspace', '--workspace'], ['team', '--team'], ['product', '--product']])('names the flag and the file for a missing %s', (name, flag) => {
    expect(() => linearSettings({ ...linear, [name]: undefined }, all)).toThrow(flag)
    expect(() => linearSettings({ ...linear, [name]: undefined }, all)).toThrow(join(data, 'identity.json'))
  })
  it('never replaces an invalid flag with the configured value', () => {
    write({ linear })
    expect(() => linearSettings({ product: 'a\nb' }, all)).toThrow('invalid')
    expect(() => linearSettings({ email: '' }, all)).toThrow('invalid')
  })
})
