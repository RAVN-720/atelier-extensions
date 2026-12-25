'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createUsageAnalytics } = require('../index.cjs')

const window = { rangeStart: 0, rangeEnd: 50, account: null }
const host = { seededAccounts: ['codex1'], isAccountId: id => id === 'codex1' || id === 'codex2' }
const row = (id, extra = {}) => ({
  source: 'task', sourceId: id, runtime: 'codex', account: 'codex1', at: 4, inputTokens: 10,
  cachedInputTokens: 0, outputTokens: 0, taskTitle: id, projectName: null, ...extra
})

test('stream and array hosts keep first labels, account filters and stable cutoffs', () => {
  const rows = [
    row('first', { taskTitle: 'First name', inputTokens: 0 }),
    ...Array.from({ length: 40 }, (_, i) => row('t' + i)),
    row('chat', { source: 'chat', chatTaskId: 'first', chatTaskTitle: 'Renamed task', account: 'codex2' }),
    row('chat', { source: 'chat', chatTitle: 'Chat', account: null })
  ]
  const fallback = createUsageAnalytics({ ...host, rankingRows: () => rows })
  let calls = 0, closes = 0
  const cursor = createUsageAnalytics({
    ...host,
    rankingRows() { assert.fail('unnecessary array read') },
    *rankingEntries(start, end) {
      assert.deepEqual([start, end], [0, 50])
      calls++
      try { yield* rows } finally { closes++ }
    }
  })
  for (const account of [null, 'codex1', 'codex2', 'claude']) {
    const range = { ...window, account }
    assert.deepEqual(cursor.ranking(range), fallback.ranking(range))
  }
  const { entries } = cursor.ranking(window)
  assert.equal(entries.length, 31)
  assert.equal(entries[0].label, 'First name')
  assert.deepEqual(entries[0].allAccounts, ['codex1', 'codex2'])
  assert.equal(entries[29].id, 't28')
  assert.equal(entries[30].kind, 'chat')
  assert.equal(calls, 5)
  assert.equal(closes, calls)
})

test('classification failure closes the cursor and cannot leak prior totals into a nested or later call', () => {
  let fail = true, closed = 0
  const service = createUsageAnalytics({
    ...host,
    *rankingEntries() {
      try { yield row('a'); yield row('b', { account: 'codex2' }) }
      finally { closed++ }
    },
    isAccountId(id) {
      if (id === 'codex2' && fail) {
        fail = false
        assert.equal(service.ranking(window).totalWeightedTokens, 20)
        throw Error('classification failed')
      }
      return true
    },
    rankingRows() { assert.fail('a cursor error must propagate') }
  })
  assert.throws(() => service.ranking(window), /classification failed/)
  assert.equal(closed, 2)
  assert.equal(service.ranking(window).totalWeightedTokens, 20)
  assert.equal(closed, 3)
})

test('paces a one-shot work source without retaining a partial or nested calculation', () => {
  const hour = 3600000
  const range = { ...window, cap: 100, rangeEnd: 2 * hour }
  const rows = [{ taskId: 'same', bucket: 0, tokens: 4 }, { taskId: 'unscored', bucket: 0, tokens: 3 }]
  const pacing = work => createUsageAnalytics({
    quotaAccountId: () => 'account', usedGains: () => [{ gain: 3 }],
    pacingWork: () => ({ work, points: new Map([['same', 2]]) }),
    pacingSamples: () => [{ at: 0, used: 10, resetAt: hour, accountKey: null }]
  }).pacing(range, hour)
  const expected = pacing(rows)
  function* nested() {
    yield rows[0]
    assert.deepEqual(pacing(rows), expected)
    yield rows[1]
  }
  assert.deepEqual(pacing(nested()), expected)
  assert.equal(expected.hours[0].tokens, 7)
  assert.equal(expected.hours[0].tokensPerPoint, 2)
  assert.throws(() => pacing((function* () { yield rows[0]; throw Error('incomplete work') })()), /incomplete work/)
  assert.deepEqual(pacing(rows), expected)
})
