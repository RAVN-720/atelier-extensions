'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { createOwnerAvatarService } = require('../index.cjs')

test('the approved, unchanged emblem is packaged separately from the entry', () => {
  const input = require('../src/emblem-reference.json').pngBase64
  assert.equal(readFileSync(join(__dirname, '..', 'emblem.png')).toString('base64'), input)
  assert.ok(!readFileSync(join(__dirname, '..', 'index.cjs'), 'utf8').includes(input))
})

test('bounded decoding keeps exact bytes and rejects malformed blocks before host validation', async () => {
  let checked = 0, expected
  const host = {
    owner: () => ({ status: 'active', handle: 'fixture', avatarId: null }),
    decodeImage(bytes, options) {
      assert.deepEqual(bytes, expected)
      assert.deepEqual(options, { extension: '.png' })
      ++checked
      return null
    }
  }
  const { installPrepared } = createOwnerAvatarService(host)
  const install = pngBase64 => installPrepared({ ownerId: 'sample', handle: 'fixture', expectedAvatarId: null, pngBase64 })
  for (const length of [1, 2, 3, 6142, 6143, 6144, 6145, 12288, 12289]) {
    expected = Buffer.from(Array.from({ length }, (_, i) => (73 * i) & 255))
    await assert.rejects(install(expected.toString('base64')), /not a valid PNG/)
  }
  for (const text of ['AB==', 'AAB=', 'A=AA', 'AA\n=', 'AA==AAAA', 'A'.repeat(8192) + 'ŁAAA', 'A'.repeat(8188) + 'AA==AAAA']) {
    await assert.rejects(install(text), /invalid image encoding/)
  }
  assert.equal(checked, 9)
})
