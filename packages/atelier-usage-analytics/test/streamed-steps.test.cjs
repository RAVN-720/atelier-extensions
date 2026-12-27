'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createUsageAnalytics, runWeight } = require('../index.cjs')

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
  assert.equal(closed, 11) // Includes delivered task metadata, sample and delivery windows. No overruns here.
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
    let encoded, query
    read.all = (sql, args) => { encoded ??= args[0].fallback; query ??= sql; return all(sql) }
    if (stream) {
      const iterate = read.iterate
      read.iterate = (sql, args) => { encoded ??= args[0].fallback; query ??= sql; return iterate(sql, args) }
      read.fallbackLedger = () => assert.fail('unexpected array allocation')
      read.fallbackEntries = function* () { yield* rows }
    } else read.fallbackLedger = () => rows
    const result = report(host)
    assert.equal(result.coverage.runTotalTokens, 8)
    const columns = ['runtime','model','reasoning_effort','lane','at','input_tokens','cached_input_tokens','cache_write_tokens','output_tokens','reasoning_tokens',
      'kind','parent_kind','task_id','stage_record_id','visit_id','node_id','attempt','is_rework','helper_purpose']
    assert.equal(encoded, JSON.stringify(rows.map(row => columns.map(key => row[key]))))
    // Exercise the actual reader as well as its encoding. The SQL projection
    // must recover every available field in order and null for absent keys.
    const db = new (require('node:sqlite').DatabaseSync)(':memory:')
    try {
      const source = query.slice(0, query.indexOf(',\n    ledger AS ('))
      const actual = db.prepare(source + ' SELECT * FROM fallback_ledger').all({ fallback: encoded })
      assert.deepEqual(actual.map(row => ({ ...row })), rows.map(row => Object.fromEntries(columns.map(key => [key, row[key] ?? null]))))
    } finally { db.close() }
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

test('streams mixed subagents, repeated helper labels and ordered model rows with array-only parity', () => {
  const build = stream => {
    const host = reportHost(0, stream)
    const read = host.efficiency.reportReads()
    const prior = read.all
    const windows = sql => sql.includes('GROUP BY kind,task,label') || sql.includes('GROUP BY runtime,model,reasoning_effort')
    const tokens = { requests: 1, headline: 3, output: 2, uncachedInput: 1 }
    function * rows(sql) {
      if (sql.includes('GROUP BY kind,task,label')) {
        yield { ...tokens, kind: 'subagent', task: 1 }
        yield { ...tokens, kind: 'subagent', task: 0 }
        for (const label of ['B', 'A']) yield { ...tokens, kind: 'helper', label, task: 0 }
      } else if (sql.includes('GROUP BY runtime,model,reasoning_effort')) {
        for (const model of ['Y', 'X']) yield { ...tokens, runtime: 'local', model, effort: null }
      } else yield* prior(sql)
    }
    read.all = sql => {
      if (stream && windows(sql)) throw Error('unexpected buffered window')
      return [...rows(sql)]
    }
    if (stream) read.iterate = rows
    return report(host)
  }
  const out = build(true)
  assert.deepEqual(out, build(false))
  assert.deepEqual(out.kinds.map(k => [k.kind, k.task, k.tokens.headline]), [
    ['stage', true, 0], ['subagent', true, 3], ['subagent', false, 3], ['task_chat', true, 0],
    ['user_chat', false, 0], ['helper', false, 6], ['schedule', false, 0], ['owner', false, 0]
  ])
  assert.deepEqual(out.models.map(r => r.model), ['Y', 'X'])
  assert.deepEqual(out.overhead.slice(1).map(r => r.label), ['B', 'A'])
  assert.equal(out.totals.overheadTokenShare, 0.75)
})

test('closes an interrupted kind cursor and gives a nested report independent window counters', () => {
  const host = reportHost(0, true)
  const read = host.efficiency.reportReads(), iterate = read.iterate
  let closed = false, abort = true
  read.iterate = function * (sql) {
    if (!sql.includes('GROUP BY kind,task,label')) { yield* iterate(sql); return }
    try {
      yield { kind: 'stage', task: 1, requests: 1, headline: 7 }
      assert.equal(report(reportHost(0, false)).kinds[0].tokens.headline, 0)
      if (abort) throw Error('Interrupted kind cursor')
      yield { kind: 'stage', task: 1, requests: 1, headline: 2 }
    } finally {
      closed = true
    }
  }
  assert.throws(() => report(host), /Interrupted kind cursor/)
  assert.ok(closed)
  abort = false
  assert.equal(report(host).kinds[0].tokens.headline, 9)
})

test('streams samples, overrun details and deliveries, preserving locale ties and closing each cursor', () => {
  function run(stream) {
    const host = reportHost(0, stream)
    const read = host.efficiency.reportReads()
    const old = read.all
    const day = 86400000, now = 1900000000000
    const names = ['β','Å','文','a','Å'.normalize('NFD')]
    const isStudy = sql => /candidates AS MATERIALIZED|detail AS MATERIALIZED|FROM live LEFT JOIN costs/.test(sql)
    let closed = 0
    function *rows(sql, args) {
      if (!isStudy(sql)) { yield* old(sql, args); return }
      try {
        if (sql.includes('candidates AS MATERIALIZED')) {
          assert.equal(args[0].history, now - 90 * day)
          const sample = { project: null, workflow: 'w', points: 1, effort: 0, uncertainty: 0, scope: 0, verification: 0 }
          for (let i = 0; i < 10; i++) yield { ...sample, id: 'prior'+i, created: now-15*day, assessed: now-14*day,
            lastAt: now-13*day, credited: now-12*day, actual: 2 }
          for (const id of names) yield { ...sample, id, created: now-day, assessed: now-10, lastAt: now-5, credited: now, actual: 8 }
        } else if (sql.includes('detail AS MATERIALIZED')) {
          assert.deepEqual(JSON.parse(args[0].ids), [...names].sort((a,b) => a.localeCompare(b)))
          for (const id of names) {
            yield { id, title: id, step: 'check', cost: 8, rework: 1, retry: 2, unknown: 3 }
            yield { id, title: id, step: 'tie', cost: 8, rework: 2, retry: 3, unknown: 4 }
            yield { id, title: id, step: null, cost: 99, rework: 0, retry: 1, unknown: 1 }
          }
        } else {
          assert.equal(args[0].start, now - 13 * day)
          for (let i = 0; i < 5; i++) yield { at: now, points: 1, tokens: 2 }
        }
      } finally { closed++ }
    }
    read.all = (sql, args) => {
      if (stream && isStudy(sql)) throw Error('unexpected buffered calibration')
      return [...rows(sql,args)]
    }
    if (stream) read.iterate = rows
    const result = report(host).calibration
    assert.equal(closed, 3)
    assert.equal(result.trend.at(-1).perPoint, 2)
    assert.equal(result.rows.length, names.length)
    for (const row of result.rows) {
      assert.deepEqual([row.step, row.stepTokens, row.rework, row.retry, row.unclassified], ['check', 8, 3, 6, 8])
    }
    return result
  }
  assert.deepEqual(run(true),run(false))
})

test('closes a failing calibration cursor, and discards the partial guest', () => {
  const host = reportHost(0, true)
  const read = host.efficiency.reportReads(), iterate = read.iterate
  let closed = false
  read.iterate = function* (sql, args) {
    if (!sql.includes('candidates AS MATERIALIZED')) { yield* iterate(sql, args); return }
    try { yield { get created() { throw Error('bad sample') } } } finally { closed = true }
  }
  assert.throws(() => report(host), /bad sample/)
  assert.ok(closed)
  read.iterate = iterate
  assert.deepEqual(report(host), report(reportHost(0,false)))
})

test('resolves frozen visits, last record, node, profile and assessment without charging attempts twice', () => {
  function run(stream) {
    const inputs = [], closed = []
    const host = reportHost(0, false, { select: (saved, assessment) => {
      inputs.push([saved, assessment])
      return saved === 'invalid' ? null : { complexity: Number(saved ?? assessment), workload: 1 }
    } })
    const read = host.efficiency.reportReads()
    const base = { taskId: 't', nodeId: 'n' }
    function* rows(sql) {
      if (sql.includes('SELECT d.task_id AS id')) {
        yield { id: 't', assessment: '3', points: 1 }
        yield { id: 'z', assessment: '2', points: 0 }
      } else if (sql.includes('FROM model_routing_assignments')) {
        for (const [recordId, visitId, cell] of [['a','v','1'],['a','v','2'],['b','w','3']]) {
          yield { ...base, recordId, visitId, cell }
        }
      } else if (sql.includes('FROM model_task_profiles')) {
        yield { ...base, cell: 'ignore' }
        yield { ...base, taskId: 'z', cell: 'invalid' }
      } else if (sql.includes('SELECT r.task_id AS taskId,r.id,r.node_id')) {
        for (const [id, visitKey, taskId, nodeId] of [
          ['b','v','t','n'], ['a','other','t','n'], ['x','u','t','n'],
          ['a','v','z','n'], ['a','v','z','other'], ['a','v','z','other']
        ]) yield { id, visitKey, taskId, nodeId, workflowId: 'wf', workflowName: 'Demo',
          nodeName: nodeId, runtime: 'local', rework: 0, retained: 1 }
      }
    }
    read.all = sql => { assert.ok(!stream); return [...rows(sql)] }
    if (stream) read.iterate = function* (sql) {
      try { yield* rows(sql) } finally { closed.push(sql) }
    }
    const out = report(host)
    assert.deepEqual(inputs, [['1','3'],['2','3'],['3','3'],['invalid','2'],[undefined,'2']])
    assert.deepEqual(out.stepCells.map(c => c.complexity), [1, 2, 3, null, 2])
    assert.equal(out.totals.tasksDelivered, 2)
    assert.deepEqual(out.steps.map(s => s.attempts), [4, 2])
    if (stream) assert.equal(closed.length, 11)
    return out
  }
  assert.deepEqual(run(true), run(false))
})

test('closes the delivery cursor when tier selection throws', () => {
  let closed = false
  const host = reportHost(1, true, {
    close: sql => { if (sql.includes('SELECT d.task_id AS id')) closed = true }
  })
  host.efficiency.tierForWorkflow = () => { throw Error('tier lookup failed') }
  assert.throws(() => report(host), /tier lookup failed/)
  assert.ok(closed)
})

test('shares frozen classifications across tasks but keeps default and unknown results separate', () => {
  const calls = []
  const host = reportHost(0, false, { select(saved, assessment) {
    calls.push([saved, assessment])
    return saved === 'bad' ? null : { complexity: Number(saved ?? assessment), workload: 1 }
  } })
  const read = host.efficiency.reportReads()
  read.iterate = function* (sql) {
    for (const [taskId, assessment] of [['a', '1'], ['b', '3']]) {
      if (sql.includes('SELECT d.task_id AS id')) yield { id: taskId, assessment, points: 1 }
      else if (sql.includes('FROM model_task_profiles')) {
        yield { taskId, nodeId: 'frozen', cell: '2' }
        yield { taskId, nodeId: 'malformed', cell: 'bad' }
      } else if (sql.includes('SELECT r.task_id AS taskId,r.id,r.node_id')) {
        for (const nodeId of ['default', 'frozen', 'malformed', 'default']) yield {
          taskId, nodeId, id: taskId + nodeId, visitKey: taskId, workflowId: 'wf',
          workflowName: 'Example', nodeName: nodeId, runtime: 'local', rework: 0, retained: 1
        }
      }
    }
  }
  const out = report(host)
  assert.deepEqual(calls, [[undefined, '1'], ['2','1'], ['bad','1'], [undefined,'3']])
  assert.deepEqual(out.stepCells.map(c => [c.complexity, c.tasks]), [[1,1], [2,2], [null,2], [3,1]])
})

test('retains first-seen labels for equal rework shares and missing rate denominators', () => {
  const host = reportHost(0, true)
  host.efficiency.reportReads().iterate = function* (sql) {
    if (sql.includes('SELECT r.task_id AS taskId,r.id,r.node_id AS nodeId')) {
      for (const key of ['first', 'third', 'second']) yield {
        taskId: key, id: key, visitKey: key, nodeId: key, workflowId: 'wf', nodeName: key,
        workflowName: 'Demo', runtime: 'local', rework: Number(key !== 'first'), retained: 0
      }
    } else if (sql.includes('SELECT stage_record_id AS stageRecordId,COALESCE(runtime')) {
      for (const stageRecordId of ['first', 'second', 'third']) yield {
        stageRecordId, runtime: 'local', model: 'm', effort: null,
        requests: 1, uncachedInput: 1, output: 0, reasoning: 0, cacheWrite: 0, cachedInput: 0, headline: 1, retry: 0, subagent: 0
      }
    }
  }
  const out = report(host)
  assert.deepEqual(out.steps.map(s => s.nodeName), ['third', 'second', 'first'])
  assert.equal(out.totals.headlinePerTask, null)
  assert.equal(out.totals.pointsV2PerMTok, null)
  assert.equal(out.totals.firstPassShare, 0)
  assert.equal(out.totals.overheadTokenShare, null)
})

test('snapshots labels and numeric dimensions when the host reuses cursor rows', () => {
  const vector = { complexity: 0, workload: 1 }
  const host = reportHost(0, true, { select: () => {
    ++vector.complexity
    return vector
  } })
  host.efficiency.reportReads().iterate = function* (sql) {
    if (sql.includes('AS rejections')) yield { nodeId: 'first', rejections: 1 }
    if (sql.includes('SELECT stage_record_id AS stageRecordId,COALESCE(runtime')) {
      const row = { runtime: 'local', effort: null, requests: 1, uncachedInput: 1, output: 0, reasoning: 0,
        cacheWrite: 0, cachedInput: 0, headline: 1, retry: 0, subagent: 0 }
      for (const id of ['first', 'second']) yield Object.assign(row, { stageRecordId: id, model: id })
    }
    if (sql.includes('SELECT r.task_id AS taskId,r.id,r.node_id AS nodeId')) {
      const row = { workflowId: 'workflow', workflowName: 'Demo', runtime: 'local', rework: 0, retained: 0 }
      for (const id of ['first', 'second', 'first']) yield Object.assign(row, {
        taskId: id, id, nodeId: id, visitKey: id, nodeName: id
      })
    }
  }
  const out = report(host)
  assert.deepEqual(out.steps.map(s => [s.nodeName, s.models[0].model, s.rejectionRate, s.attempts]),
    [['first', 'first', 1, 2], ['second', 'second', null, 1]])
  assert.deepEqual(out.stepCells.map(c => [c.nodeName, c.complexity]), [['first', 1], ['second', 2]])
})

test('keeps a large borrowed window ordered through nested reports and reused cursor rows', () => {
  const host = reportHost(0, true)
  host.efficiency.reportReads().iterate = function* (sql) {
    if (!sql.includes('GROUP BY kind,task,label')) return
    const row = { kind: 'helper', task: 0 }
    for (let i = 0; i < 16384; i++) {
      if (i === 8192) assert.deepEqual(report(reportHost(0, true)).overhead, [])
      yield Object.assign(row, { label: String(i), headline: i % 2 })
    }
  }
  const out = report(host)
  assert.equal(out.overhead.length, 16384)
  assert.deepEqual([0, 8191, 8192, 16383].map(i => [out.overhead[i].label, out.overhead[i].share]),
    [['1', 1 / 8192], ['16383', 1 / 8192], ['0', 0], ['16382', 0]])
})

test('preserves overhead ties and uses every window group for the denominator', () => {
  const host = reportHost(0, true)
  host.efficiency.reportReads().iterate = function* (sql) {
    if (!sql.includes('GROUP BY kind,task,label')) return
    yield { kind: 'stage', task: 1, headline: 5 }
    for (const [label, headline] of [['A', 1], ['B', 4], ['C', 2], ['D', 4]]) yield { kind: 'helper', task: 0, label, headline }
  }
  const out = report(host)
  assert.deepEqual(out.overhead.map(r => [r.label, r.share]), [['B', 4/16], ['D', 4/16], ['C', 2/16], ['A', 1/16]])
  assert.equal(out.totals.overheadTokenShare, 11/16)
})


test('isolates nested weights from a live calibration read and discards invalid context labels', () => {
  const now = 1_900_000_000_000, day = 86_400_000
  const readReport = mixed => {
    const host = reportHost(0, true)
    host.efficiency.reportReads().iterate = function* (sql) {
      if (!sql.includes('candidates AS MATERIALIZED')) return
      for (let i = 0; i < 20; i++) {
        const row = { id: 'prior' + i, project: i % 2 ? null : 'w', workflow: i % 3 ? 'w' : null, points: 1,
          effort: 0, uncertainty: 0, scope: 0, verification: 0, actual: i + 1,
          created: now - 15*day, assessed: now - 14*day, credited: now - 12*day, lastAt: now - 13*day }
        if (mixed) yield { ...row, id: 'bad' + i, project: 'orphan' + i, workflow: 'other' + i, points: -1 }
        yield row
        if (mixed && i === 0) {
          const weight = (runtime, inputTokens, cachedInputTokens, outputTokens) =>
            runWeight({ runtime, inputTokens, cachedInputTokens, outputTokens })
          assert.deepEqual(weight('codex', 1, 0, 2), { weight: 17, estimated: false })
          assert.deepEqual(weight('claude', 100, 20, 3), { weight: 97, estimated: false })
          assert.deepEqual(weight('codex', 100, NaN, 3), { weight: 124, estimated: true })
          assert.deepEqual(weight('codex', Infinity, 0, 0), { weight: null, estimated: false })
        }
      }
      yield { project: null, workflow: 'w', points: 1, effort: 0, uncertainty: 0, scope: 0, verification: 0,
        id: 'active', created: now-day, assessed: now-10, lastAt: now-5, credited: null, actual: 100 }
    }
    return report(host).calibration
  }
  const clean = readReport(false)
  assert.equal(clean.active[0].taskId, 'active')
  assert.deepEqual(readReport(true), clean)
})

test('keeps host predicates literal, query-local and independent across reports', () => {
  for (const stream of [true, false]) {
    const host = reportHost(0, stream)
    const read = host.efficiency.reportReads()
    const queries = []
    const one = read.one
    read.one = (sql, args) => { queries.push(sql); return one(sql, args) }
    read.all = sql => { queries.push(sql); return [] }
    if (stream) read.iterate = read.all
    for (const id of ['a', 'b']) {
      queries.length = 0
      const visit = "v.name = '$&visit" + id + "'"
      const emission = "k.name = '$&emit" + id + "'"
      Object.assign(host.efficiency, { reworkVisitSql: visit, guardedEmissionSql: emission })
      report(host)
      // No overrun details without samples. Three uses in shares, one in records.
      assert.equal(queries.length, 14)
      assert.equal(queries.join('\n').split(visit).length - 1, 4)
      assert.equal(queries.join('\n').split(emission).length - 1, 1)
      assert.ok(queries.every(sql => !/__VISIT__|__EMISSION__/.test(sql)))
    }
  }
})
