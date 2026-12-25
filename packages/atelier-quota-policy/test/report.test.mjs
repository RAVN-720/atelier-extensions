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
