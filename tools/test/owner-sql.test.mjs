import { test } from 'node:test'
import assert from 'node:assert/strict'
import metrics from '../../packages/atelier-owner-metrics/index.cjs'

// Exercise the deployed entry point, including the lazy second page. Only the
// host knows the SQL fragment it injects, so pass a slot, never a fixture read.
test('work point sync requests both pages and leaves checks append-only', () => {
  const host = new Proxy({ __system_conversations: { OWNER_TASK_IDS_SQL: '{{host.OWNER_TASK_IDS_SQL}}' } },
    { get: (target, name) => target[name] ?? {} })
  const { syncWorkPoints } = metrics.createOwnerMetrics(host)['work-points-v2']
  const queries = []
  const db = {
    transaction: fn => fn,
    prepare(sql) {
      queries.push(sql)
      return {
        run: () => ({ changes: sql.startsWith('UPDATE work_points_v2 SET version') ? 1 : 0 }),
        get: () => ({ value: '1', status: 'canceled', points: null }),
        iterate: () => [{ id: 'task-1', state: 'excluded', credited: 2, coveredBy: null }],
        all: (...args) => args.length === 1
          ? Array.from({ length: 2048 }, (_, i) => ({ id: String(i), cursor: String(i), origin: 'user' }))
          : []
      }
    }
  }
  syncWorkPoints(db, 100)
  const pages = queries.filter(sql => sql.includes('{{host.OWNER_TASK_IDS_SQL}}'))
  assert.equal(pages.length, 2)
  assert.match(pages[1], /rowid > \?/)
  assert(!queries.some(sql => /UPDATE work_points_v2_checks\b/.test(sql)))
})
