'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const previewStatusKey = require('./preview-status.cjs')

test('maps the main Vercel status and both separators to existing Preview keys', () => {
  assert.equal(previewStatusKey('Vercel'), '')
  assert.equal(previewStatusKey('Vercel – customer-web'), 'customer-web')
  assert.equal(previewStatusKey('Vercel - customer-api'), 'customer-api')
})

test('ignores unrelated and incomplete status names', () => {
  for (const context of ['CI', 'Vercel Deployment', 'Other – Vercel', 'Vercel -', 'Vercel–website']) {
    assert.equal(previewStatusKey(context), undefined, context)
  }
})
