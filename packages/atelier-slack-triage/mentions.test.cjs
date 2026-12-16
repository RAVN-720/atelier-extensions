'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createMentions } = require('./mentions.cjs')
const response = (matches, page = 1, pages = 1) => ({
  ok: true,
  json: async () => ({ ok: true, messages: { matches, paging: { page, pages } } }),
})
const msg = (ts = '100.000000', patch = {}) => ({
  channel: { id: 'CDEMO' },
  text: '<@UDEMO> please check',
  ts,
  user: 'UOTHER',
  ...patch,
})
function fixture(fetch) {
  const db = new DatabaseSync(':memory:')
  let time = 200000
  const received = []
  const open = (opts = {}) =>
    createMentions({
      db,
      teamId: 'TDEMO',
      userId: 'UDEMO',
      userToken: 'example',
      since: 100000,
      fetch,
      now: () => time,
      onMessage: (m) => received.push(m),
      ...opts,
    })
  return { open, received, advance: (ms) => (time += ms) }
}
test('search accepts only direct mentions since activation, including replies, private channels and DMs', async () => {
  const f = fixture(async (url, init) => {
    const u = new URL(url)
    assert.equal(u.origin, 'https://slack.com')
    assert.equal(u.pathname, '/api/search.messages')
    assert.equal(u.searchParams.get('query'), '<@UDEMO>')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer example')
    return u.searchParams.get('page') === '1'
      ? response(
          [
            msg('120.000000', { channel: { id: 'DDEMO' }, thread_ts: '69.000000' }),
            msg('110.000000', {
              channel: { id: 'GDEMO' },
              text: '<@UDEMO|name>',
              permalink: 'https://example.slack.com/archives/GDEMO/p110000000?thread_ts=70.000000',
            }),
            msg('104.000000', { user: 'UDEMO' }),
            msg('103.000000', { text: '<@UDEMOA>' }),
            msg('102.000000', { text: '@name' }),
          ],
          1,
          2,
        )
      : response([msg(), msg('90.000000')], 2, 2)
  })
  const reader = f.open()
  await Promise.all([reader.poll(), reader.poll()])
  assert.equal(reader.status().connected, true)
  reader.stop()
  await f.open().poll()
  assert.deepEqual(
    f.received.map((m) => [m.channel, m.threadTs, m.private, m.mention]),
    [
      ['GDEMO', '70.000000', true, true],
      ['DDEMO', '69.000000', true, true],
      ['CDEMO', '100.000000', false, true],
    ],
  )
})
test('rate limits survive restart, permission gaps are visible and errors do not leak', async () => {
  let n = 0
  const f = fixture(
    async () =>
      [
        { status: 429, headers: new Headers({ 'retry-after': '130' }) },
        { ok: true, json: async () => ({ ok: false, error: 'missing_scope' }) },
        { ok: true, json: async () => ({ ok: false, error: 'external error text' }) },
        response([]),
      ][n++],
  )
  const first = f.open()
  await first.poll()
  assert.equal(first.status().retryAt, 330000)
  first.stop()
  const reader = f.open()
  await reader.poll()
  assert.equal(n, 1)
  f.advance(130000)
  await reader.poll()
  assert.equal(reader.status().error, 'missing_scope')
  f.advance(60000)
  await reader.poll()
  assert.equal(reader.status().error, 'sync_failed')
  f.advance(60000)
  await reader.poll()
  assert.equal(reader.status().gap, false)
})
test('retry interrupted delivery and pick up changes without duplicating previously accepted messages', async () => {
  let edit = null
  const f = fixture(async () => response([msg('101.000000'), msg(undefined, { edited: edit })]))
  const reader = f.open({
    onMessage: (m) => {
      if (m.ts === '101.000000') throw Error('delivery interrupted')
      f.received.push(m)
    },
  })
  await reader.poll()
  assert.equal(reader.status().lastSync, null)
  f.advance(60000)
  const next = f.open()
  await next.poll()
  edit = { ts: '120.000000' }
  await next.poll()
  assert.deepEqual(
    f.received.map((m) => m.editedTs || m.ts),
    ['100.000000', '101.000000', '120.000000'],
  )
})
test('stopping during a read prevents subsequent delivery', async () => {
  let reader
  const f = fixture(async () => {
    reader.stop()
    return response([msg()])
  })
  reader = f.open()
  await reader.poll()
  assert.equal(f.received.length, 0)
})
