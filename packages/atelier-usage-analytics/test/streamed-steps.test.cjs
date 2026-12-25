'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createUsageAnalytics } = require('../index.cjs')

function reportHost(count, stream, hooks = {}) {
  function* rows(sql) {
    if (sql.includes('SELECT d.task_id AS id')) {
      yield { id: 'task', points: 2, assessment: null }
    } else if (sql.includes('SELECT r.task_id AS taskId,r.id,r.node_id AS nodeId')) {
      for (let n = 0; n < count; n++) yield {
        taskId: 'task', id: 'r' + (n === 2 ? 0 : n), nodeId: 'step', visitKey: 'v' + Math.floor(n / 2),
        workflowId: 'workflow', workflowName: 'Demo', nodeName: 'Check', runtime: 'local',
        rework: n % 3 ? 0 : 1, retained: n === 2 ? 1 : 0
      }
    } else if (sql.includes('SELECT stage_record_id AS stageRecordId,COALESCE(runtime')) {
      for (let j = 0; j < 2; j++) for (let i = count - 2; i >= 0; i--) yield {
        stageRecordId: 'r' + i, runtime: 'local', model: 'm' + j, effort: null,
        requests: 1, uncachedInput: 1, cacheWrite: 0, cachedInput: 0, output: j, reasoning: 0,
        headline: 1 + j, retry: j, subagent: i % 2
      }
    }
  }
  const read = {
    fallbackLedger: () => [],
    one: () => ({ n: 0, scored: 0, points: 0, headline: 0, retry: 0, rework: 0, unclassified: 0 }),
    all: sql => [...rows(sql)]
  }
  if (stream) read.iterate = function* (sql) {
    try { yield* rows(sql) } finally { hooks.close?.(sql) }
  }
  return { efficiency: {
    reportReads: () => read, accountLabels: () => ({}), tierForWorkflow: () => 'other',
    selectedCell: hooks.select ?? (() => null), ledgerCoverage: () => ({}), workPointsVersion: 'test'
  } }
}

function report(host) {
  return createUsageAnalytics(host).efficiency({ days: 7 }, 1_900_000_000_000)
}

test('keeps repeated records, retries, empty attempts and model order on both hosts', () => {
  const legacy = report(reportHost(6, false))
  let closed = 0
  const current = report(reportHost(6, true, { close: () => { closed++ } }))
  assert.deepEqual(current, legacy)
  assert.equal(closed, 5)
  assert.equal(current.steps[0].attempts, 6)
  assert.equal(current.steps[0].visits, 3)
  assert.deepEqual(current.steps[0].models.map(m => [m.model, m.tokens.headline]), [['m0', 5], ['m1', 10]])
})

test('closes the record iterator after classifier failure and isolates nested reports', () => {
  let closed = false
  assert.throws(() => report(reportHost(4, true, {
    close: sql => { if (sql.includes('SELECT r.task_id AS taskId,r.id,r.node_id')) closed = true },
    select: () => { throw Error('classifier stopped') }
  })), /classifier stopped/)
  assert.ok(closed)
  const outer = report(reportHost(6, true, {
    select: () => { assert.equal(report(reportHost(4, true)).steps[0].attempts, 4); return null }
  }))
  assert.deepEqual(outer, report(reportHost(6, false)))
})
