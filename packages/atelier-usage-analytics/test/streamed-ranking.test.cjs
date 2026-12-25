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

test('uses host pacing rows without requesting task identities or changing totals', () => {
  const hour = 3600000, now = 1700000000000
  const range = { account: 'codex1', rangeStart: now - 3 * hour, rangeEnd: now, cap: 95 }
  const rows = [
    { taskId: 'repeat', tokens: 10, bucket: 0 }, { taskId: 'missing', tokens: 13, bucket: 0 },
    { taskId: 'zero', tokens: 15, bucket: 0 }, { taskId: 'repeat', tokens: 3, bucket: 1 },
    { taskId: 'partial', tokens: 0, bucket: 2 }, { taskId: 'repeat', tokens: 6, bucket: 4 }
  ]
  const points = new Map([['repeat', 2], ['zero', 0], ['partial', 0.25]])
  const host = {
    quotaAccountId: () => 'account', usedGains: () => [{ gain: 3 }],
    pacingWork: () => ({ work: rows, points }),
    pacingSamples: () => [{ at: now-hour, used: 20, resetAt: now+hour, accountKey: 'key' }],
    paceAlarmSince: () => now - hour
  }
  const expected = createUsageAnalytics(host).pacing(range, now)
  let reads = 0
  const current = {
    ...host, pacingWork() { assert.fail('unexpected legacy read') },
    pacingRows(...args) {
      assert.deepEqual(args, [range.account, range.rangeStart, range.rangeEnd])
      reads++
      return rows.map(({ bucket, tokens, taskId }) => ({ bucket, tokens, points: points.get(taskId) ?? null }))
    }
  }
  assert.deepEqual(createUsageAnalytics(current).pacing(range, now), expected)
  assert.equal(reads, 1)
  assert.equal(expected.hours[0].tokens, 38)
  assert.equal(expected.hours[0].tokensPerPoint, 5)
  assert.deepEqual(createUsageAnalytics({ ...current, pacingRows: () => [] }).pacing(range, now),
    createUsageAnalytics({ ...host, pacingWork: () => ({ work: [], points }) }).pacing(range, now))
  assert.throws(() => createUsageAnalytics({ ...current, pacingRows() { throw Error('read failed') } }).pacing(range, now), /read failed/)
})

test('Rust resolves linked tasks, deleted items and automation labels before projecting winners', () => {
  const rows = [
    row('deleted-123', { taskTitle: null }),
    row('empty', { taskTitle: '' }),
    row('chat', { source: 'chat', chatTaskId: 'linked', chatTaskTitle: 'Linked', ownerName: 'Hidden' }),
    row('owner', { source: 'chat', ownerName: 'Example', chatTitle: 'Hidden' }),
    row('gone', { source: 'chat', chatTitle: null }),
    row('v', { source: 'voice' }), row('n', { source: 'narration', label: '' }),
    row('x', { source: 'bot', label: 'Job' })
  ]
  const result = createUsageAnalytics({ ...host, rankingRows: () => rows }).ranking(window)
  assert.deepEqual(result.entries.map(e => [e.kind, e.id, e.label, e.openable]), [
    ['task', 'deleted-123', '已刪除的任務', false], ['task', 'empty', '', true],
    ['task', 'linked', 'Linked', true], ['chat', 'gone', '已刪除的對話', false],
    ['session', 'owner', '負責人：Example', true], ['session', 'label:語音', '語音', false],
    ['session', 'label:旁白', '旁白', false], ['session', 'label:Job', 'Job', false]
  ])
  assert.equal(result.entries[0].detail, 'deleted-')
})
