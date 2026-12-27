import assert from 'node:assert/strict'
import test from 'node:test'
import { quotaPolicy } from '../dist/index.cjs'

function host(stream = true, beforeRow = () => {}) {
  let active = 0, closed = 0, arrays = 0
  return {
    stats: () => ({ active, closed, arrays }),
    alarm: { since: 10_800_000, providerId: 'example', accountKey: 'demo' },
    timeZone: 'UTC',
    ledgerCoverage: () => ({ coverage: 0.75, scanPending: true, scanBacklogBytes: 1_000_001, met: false }),
    settingModifiedAt() { throw new Error('no settings') },
    db: {
      prepare(sql) {
        assert.equal(active, 0, 'close the previous cursor before preparing another')
        function* rows(...params) {
          active++
          try {
            if (sql.includes('AS formPending')) {
              assert.deepEqual(params, [0, 10_800_000, 10_800_000, 10_800_000, 10_800_000])
              for (let i = 0; i < 300; i++) {
                const run = { title: 'task 🧩 ' + i, node: null, startedAt: 0, tokens: 1_250_000, formPending: i === 0 }
                beforeRow(i, run)
                yield run
              }
            } else if (sql.includes('AS peak')) {
              yield { runs: 4, total: 5, peak: 3 }
              assert.fail('a single aggregate row is sufficient')
            } else if (sql.includes('FROM change_records')) {
              yield { category: 'sample', at: 0, title: 'changed' }
            }
          } finally { active--; closed++ }
        }
        return {
          iterate: stream ? rows : undefined,
          all(...params) {
            arrays++
            if (sql.includes('AS peak')) return [{ runs: 4, total: 5, peak: 3 }]
            return Array.from(rows(...params))
          }
        }
      }
    }
  }
}

test('report preserves Unicode, ordering, counts and rounding across cursor and legacy hosts', () => {
  const streaming = host(), legacy = host(false)
  const report = quotaPolicy.cause(streaming)
  assert.equal(report, quotaPolicy.cause(legacy))
  assert.deepEqual(streaming.stats(), { active: 0, closed: 7, arrays: 0 })
  assert.equal(legacy.stats().arrays, 7)
  assert.ok(report.includes('scan still catching up, 2 MB unread'))
  assert.ok(report.includes('Open stage runs at alarm: 300; "task 🧩 0" - open since 01/01, 00:00, 1.3M in window, form pending; '))
  assert.ok(report.includes('"task 🧩 299" - open since 01/01, 00:00, 1.3M in window\nTokens by lane: none recorded'))
  assert.ok(report.includes('4 runs, average 1.3, max 3'))
  assert.ok(report.endsWith('[sample] changed\nSettings saved, last 24h:\n- none'))
})

test('iterator and formatting errors close the cursor without replay', () => {
  for (const fail of [() => { throw new Error('read failed') }, run => { run.startedAt = NaN }]) {
    const source = host(true, (i, run) => { if (i === 101) fail(run) })
    assert.throws(() => quotaPolicy.cause(source), /read failed|Invalid time value/)
    assert.deepEqual(source.stats(), { active: 0, closed: 2, arrays: 0 })
  }
})

test('a nested report cannot corrupt the outer cursor or count', () => {
  const expected = quotaPolicy.cause(host())
  const source = host(true, i => { if (i === 221) assert.equal(quotaPolicy.cause(host()), expected) })
  assert.equal(quotaPolicy.cause(source), expected)
  assert.deepEqual(source.stats(), { active: 0, closed: 7, arrays: 0 })
})

test('out-of-order history skips invalid timestamps and preserves ties for the gain callback', () => {
  const hour = 3600000, now = 6 * hour, resetAtMs = 20 * hour
  const provider = { id: 'codex', accountKey: 'demo', name: 'Account', connected: true, weekly: { usedPercent: 30, resetAtMs } }
  const snapshot = { checkedAt: now, providers: [provider] }
  const history = [now, now-hour, NaN, now-hour, now-2*hour].map((at, i) => Object.freeze({
    at, providerId: provider.id, connected: true, accountKey: provider.accountKey, usedPercent: 20+i, resetAtMs
  }))
  const groups = []
  const usedGains = readings => {
    groups.push(readings.map(x => x.usedPercent))
    return readings.map(() => ({gain:1, elapsedMs:hour}))
  }
  const read = rows => quotaPolicy.observations({ snapshot, settings: {}, now, history: rows, usedGains })
  const output = read(Object.freeze(history))
  assert.deepEqual(groups[0], [24,21,23,20])
  assert.deepEqual(output, read([history[4],history[1],history[3],history[0]]))
})

test('an exception or nested gain read cannot leak an index into the next poll', () => {
  const hour = 3600000, now = 6 * hour, resetAtMs = 20 * hour
  const provider = { id: 'codex', accountKey: 'demo', name: 'Account', connected: true, weekly: { usedPercent: 30, resetAtMs } }
  const history = [now, now-hour, now-2*hour].map((at, i) => ({
    at, providerId: 'codex', connected: true, accountKey: 'demo', usedPercent: 30-i, resetAtMs
  }))
  const snapshot = { checkedAt: now, providers: [provider] }
  const read = usedGains => quotaPolicy.observations({ snapshot, settings: {}, now, history, usedGains })
  const gains = rows => rows.map(() => ({gain:1, elapsedMs:hour}))
  const first = read(gains)
  assert.throws(() => read(() => { throw Error('fixture') }), /fixture/)
  assert.deepEqual(read(rows => { assert.deepEqual(read(gains), first); return gains(rows) }), first)
})

test('dense and sparse providers get isolated prefixes across repeated gain callbacks', () => {
  const hour = 3600000, now = 10 * hour, resetAtMs = now + 30 * hour
  const providers = ['codex', 'claude', 'codex-secondary'].map(id => ({
    id, name: id, accountKey: id, connected: true, weekly: { usedPercent: 34, resetAtMs }
  }))
  const history = [0, 0, 0, 0, 1, 2, 1, 2, 1, 2, 1, 2].map((id, index) => Object.freeze({
    providerId: providers[id].id, accountKey: providers[id].id, at: now - (11-index)*hour/2,
    usedPercent: index, connected: true, resetAtMs
  }))
  const calls = []
  quotaPolicy.observations({ snapshot: { checkedAt: now, providers }, settings: {}, now,
    history: Object.freeze(history), usedGains(rows) {
      calls.push(rows.map(item => item.usedPercent))
      const gains = rows.map(() => ({ gain: 1, elapsedMs: hour }))
      rows.length = 0
      return gains
    } })
  assert.deepEqual(calls, [[0,1,2,3], [0,1,2], [4,6,8,10], [4,6,8], [5,7,9,11], [5,7,9]])
})

test('streams ordered deltas through the real alarm report and closes at the last boundary', () => {
  const hour = 3_600_000
  const peaks = source => quotaPolicy.cause(source).split('\n').find(line => line.startsWith('Concurrent stage runs'))
    .split('; ').map(label => Number(label.split(' ').at(-1)))
  const source = host(), prepare = source.db.prepare
  let closed = 0, fail = false
  source.db.prepare = sql => sql.includes('SUM(delta) AS delta') ? {
    *iterate() {
      try {
        yield { at: 0, delta: 2 }
        if (fail) throw new Error('cursor failed')
        yield { at: hour, delta: -1 }
        yield { at: 2 * hour + 1, delta: 3 }
        yield { at: 3 * hour, delta: 10 }
        throw new Error('read past window')
      } finally { closed++ }
    }
  } : prepare(sql)
  assert.deepEqual(peaks(source), [2, 1, 4])
  assert.equal(closed, 1)
  fail = true
  assert.throws(() => peaks(source), /cursor failed/)
  assert.equal(closed, 2)
  assert.deepEqual(peaks(host()), [0, 0, 0])
})
