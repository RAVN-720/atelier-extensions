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
  assert.equal(closed, 6)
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

function deliveryHost(stream, count = 8) {
  const host = reportHost(0, stream)
  const read = host.efficiency.reportReads()
  function* rows(sql) {
    if (sql.includes('SELECT d.task_id AS id')) {
      for (let n = 0; n < count; n++) yield { id: 't' + n, points: n + .5, assessment: null }
    } else if (sql.includes('FROM task_ledger GROUP BY task_id,lane,runtime,model,reasoning_effort')) {
      for (let j = 0; j < 5; j++) for (let i = count - 2; i >= 0; i--) {
        const input = i % 5 === 0 ? 0 : i + 1
        yield {
          taskId: 't' + i, lane: j % 2 ? 'codex1' : 'codex2', model: 'm' + j, runtime: 'local', effort: null,
          requests: 1, uncachedInput: input, cacheWrite: 0, cachedInput: 2, output: 0,
          reasoning: 0, headline: input
        }
      }
    }
  }
  read.all = sql => [...rows(sql)]
  if (stream) read.iterate = rows
  return host
}

test('keeps cache-only credit separate from actual model usage and preserves the first model order', () => {
  const result = report(deliveryHost(true))
  assert.deepEqual(result, report(deliveryHost(false)))
  assert.equal(result.totals.tasksDelivered, 8)
  assert.equal(result.totals.creditedPoints, 32)
  assert.deepEqual(result.totals.models.map(m => m.model), ['m0', 'm1', 'm2', 'm3', 'm4'])
  assert.equal(result.totals.models[0].tokens.cachedInput, 14)
  const unknown = result.groups.find(group => group.dimension === 'model' && group.key === 'unknown')
  assert.equal(unknown.tasks, 3)
  assert.equal(unknown.points, 13.5)
})

test('streams fallback rows in bounded batches without dropping earlier task evidence', () => {
  const end = 1_900_000_000_000, begin = end - 7 * 86_400_000
  const rows = Array.from({ length: 257 }, (_, i) => ({
    task_id: 'task', at: i === 0 ? begin : i === 256 ? end : begin - 1,
    model: 'm"🧩' + i, input_tokens: 7, cached_input_tokens: i === 0 ? 9 : 3, output_tokens: 2,
    ignored: 'not a ledger column'
  }))
  function run(stream) {
    const host = reportHost(0, stream)
    const read = host.efficiency.reportReads()
    const all = read.all
    let encoded
    read.all = (sql, args) => { encoded ??= args[0].fallback; return all(sql) }
    if (stream) {
      read.fallbackLedger = () => assert.fail('unexpected array allocation')
      read.fallbackEntries = function* () { yield* rows }
    } else read.fallbackLedger = () => rows
    const result = report(host)
    assert.equal(result.coverage.runTotalTokens, 8)
    assert.equal(encoded, JSON.stringify(rows, ['model', 'at', 'input_tokens', 'cached_input_tokens', 'output_tokens', 'task_id']))
    return result
  }
  assert.deepEqual(run(true), run(false))
})

test('closes fallback entries when JSON encoding fails', () => {
  const host = reportHost(0, true)
  let closed = false
  host.efficiency.reportReads().fallbackEntries = function* () {
    try { for (let i = 0; i < 257; i++) yield { at: 1, task_id: 1n } }
    finally { closed = true }
  }
  assert.throws(() => report(host), /BigInt/)
  assert.ok(closed)
})
