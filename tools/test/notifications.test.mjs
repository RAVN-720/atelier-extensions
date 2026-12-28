import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseManifest, vendoredSdkVersion } from '../lib/manifest.mjs'
import { manifest, REPO } from './helpers.mjs'

const host = vendoredSdkVersion(REPO)
const parse = (notifications, atelier = '^1.40.0') =>
  parseManifest(manifest('demo', { engines: { atelier }, contributes: { notifications } }), 'demo', host)

test('notification kinds require API 1.40 and match the host declaration limits', () => {
  const kinds = Array.from({ length: 32 }, (_, i) => ({ id: 'notice-' + i, title: '待核准' }))
  assert.deepEqual(parse(kinds).contributes.notifications, kinds)
  assert.throws(() => parse(kinds, '^1.39.0'), /notifications need/)
  const first = kinds[0]
  for (const bad of [first, [...kinds, { ...first, id: 'extra' }], [first, first], [null],
    [{ ...first, title: ' ' }], [{ ...first, title: 'a'.repeat(81) }], [{ ...first, id: 'a.b' }], [{ ...first, en: 'Example' }]]) {
    assert.throws(() => parse(bad), /notification/)
  }
})

test('translated kind titles require API 1.41 and valid distinct language tags', () => {
  const row = { id: 'review', title: '待核准', titles: { 'zh-TW': '待核准', en: 'Awaiting approval' } }
  assert.deepEqual(parse([row], '^1.41.0').contributes.notifications, [row])
  assert.throws(() => parse([row]), /notifications need engines.atelier \^1\.41/)
  for (const titles of [null, [], {}, { en: ' ' }, { und: 'Example' }, { en: 'x'.repeat(81) }, { 'en_US': 'Review' },
    { en: 'One', EN: 'Two' }, { en: 'a\0b' }, { en: 1 }]) {
    assert.throws(() => parse([{ ...row, titles }], '^1.41.0'), /notification/)
  }
})
