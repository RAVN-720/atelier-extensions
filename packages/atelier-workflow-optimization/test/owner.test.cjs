'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { activate } = require('../index.cjs')
const day = 86_400_000
const week = 7 * day
const now = Date.UTC(2026, 11, 15)
let owner
activate({ features: { register(key, spec) {
  assert.equal(key, 'loop-owner-workflow')
  owner = spec
} } })

function project(patch = {}) {
  return { runs: [], tasks: [], stages: [], verifiedReleases: [], instructions: '', automations: [], ...patch }
}
function run(taskId = 'task', patch = {}) {
  return { taskId, nodeId: 'write', status: 'done', completedAt: now, ...patch }
}
function setup(projects, actions = [], ok = true) {
  const calls = []
  const workflows = {
    workflowProjects: () => Object.keys(projects),
    workflowActions: () => actions,
    workflowEvidence(id) {
      if (!projects[id]) throw Error('Invalid workspace PostgreSQL operation')
      return projects[id]
    },
    applyWorkflowAction(id, key) { calls.push(['apply', id, key]); return ok },
    undoWorkflowAction(id, key) { calls.push(['undo', id, key]); return ok }
  }
  return { calls, inspect: (opts = {}) => owner.inspect({ workflows, now, period: 'daily', apply: false, ...opts }) }
}
const data = result => JSON.parse(result.facts.split('\n')[2])
const candidate = (kind, id = 'edit') => ({ id, kind, appliedAt: null })
test('the owner has a weekly review and quiet idle workspaces', () => {
  assert.deepEqual(owner.schedule, { dailyHour: 9, weeklyDay: 1 })
  const result = setup({}).inspect()
  assert.equal(result.fingerprint, null)
  assert.equal(result.metrics.delivered, 0)
  assert.equal(result.metrics.cycleHours, undefined)
  assert.ok(Object.keys(result.metrics).every(k => owner.kpis.some(metric => metric.key === k)))
})

test('rolls up all authorized projects by task volume and preserves stage and delivery evidence', () => {
  const result = setup({
    alpha: project({
      stages: [{ nodeId: 'new', workflowId: 'flow', createdAt: now }, { nodeId: 'copy', workflowId: 'fork', oneOff: true, inherited: true, createdAt: now }],
      runs: [run(), run(), run('task', { noOp: true, inputTokens: 19, outputTokens: 1, waitMs: 120000 }),
        run('task', { noOp: true, bypassed: true }), run('task', { completedAt: now - week }),
        run('task', { completedAt: now - 2 * week }), run('task', { completedAt: null })],
      verifiedReleases: [{ sha: 'a', closedAt: now }, { sha: 'a', closedAt: now - day }, { sha: 'b', closedAt: now - week }],
      tasks: [{ status: 'done', completedAt: now, createdAt: now - day, decisions: 1, reopened: true }]
    }),
    beta: project({ runs: [run('other'), run('different')] })
  }).inspect()
  assert.ok(result.fingerprint)
  const row = data(result)
  assert.equal(row.current.repeats, 2)
  assert.equal(row.current.noOps, 1)
  assert.equal(row.current.bypassed, 1)
  assert.equal(row.current.newActiveStages, 1)
  assert.equal(row.active.extraOneOffStages, 0)
  assert.equal(row.previous.completed, 1)
  assert.equal(row.previous.verifiedReleases, 1)
  assert.equal(result.metrics.verifiedReleases, 1)
  assert.equal(result.metrics.stagesPerTask, 1.67)
  assert.equal(result.metrics.waitMinutesPerTask, 0.67)
  assert.equal(result.metrics.tokensPerDelivery, 20)
  assert.equal(result.metrics.reopened, 1)
  assert.equal(result.metrics.cycleHours, 24)
})

test('weekly checks find repeated work without sharing instructions or merging scheduled jobs', () => {
  const text = 'Use the private source material'
  const fixture = setup({ alpha: project({
    instructions: text + '\n' + text,
    stages: [{ goal: text, role: 'writer' }, { goal: text, role: 'writer' }],
    automations: [{ name: text, schedule: 'weekly' }, { name: text, schedule: 'weekly' }]
  }) }, [candidate('duplicate_schedule')])
  assert.equal(fixture.inspect().fingerprint, null)
  const weekly = fixture.inspect({ period: 'weekly', apply: true })
  assert.equal(weekly.metrics.matchingSchedules, 1)
  assert.equal(weekly.metrics.duplicateLines, 1)
  assert.equal(weekly.metrics.duplicateGoals, 1)
  assert.equal(weekly.facts.includes(text), false)
  assert.ok(weekly.fingerprint)
  assert.deepEqual(fixture.calls, [])
})

test('only unresolved dependencies older than a day wake the owner and elapsed time has a stable signal', () => {
  const waiting = { taskId: 'work', dependsOn: 'input', waitMs: 2 * day }
  const fixture = setup({ alpha: project({ dependencies: [waiting, { ...waiting, resolved: true }, { ...waiting, waitMs: 10 }] }) })
  const first = fixture.inspect()
  assert.ok(first.fingerprint)
  assert.equal(data(first).waits.length, 1)
  waiting.waitMs += day
  assert.equal(fixture.inspect().fingerprint, first.fingerprint)
  waiting.resolved = true
  assert.equal(fixture.inspect().fingerprint, null)
})

test('only a scheduled review applies one eligible edit per project and saves the result quietly', () => {
  const fixture = setup({ alpha: project() }, [candidate('duplicate_instruction', 'second'), candidate('duplicate_instruction', 'first')])
  assert.equal(data(fixture.inspect()).change.status, 'proposed')
  assert.deepEqual(fixture.calls, [])
  const applied = fixture.inspect({ apply: true })
  assert.equal(applied.fingerprint, null)
  assert.equal(data(applied).change.status, 'applied')
  assert.deepEqual(fixture.calls, [['apply', 'alpha', 'first']])
  const weekly = setup({ alpha: project() }, [candidate('duplicate_edge')], false)
  weekly.inspect({ apply: true })
  assert.deepEqual(weekly.calls, [])
  assert.equal(data(weekly.inspect({ period: 'weekly', apply: true })).change.status, 'skipped')
})

test('compares the same fixed weeks, waits for samples and rolls back quality regressions', () => {
  const prior = { ...candidate('duplicate_edge'), appliedAt: now - week }
  const runs = Array.from({ length: 5 }, (_, i) => run('task' + i, { rejected: i < 2 }))
  const fixture = setup({ alpha: project({ runs }) }, [prior, candidate('duplicate_instruction', 'new')])
  assert.equal(data(fixture.inspect({ now: now - day, apply: true })).review.status, 'observing')
  assert.equal(data(fixture.inspect({ apply: true })).review.status, 'small sample')
  runs.push(...Array.from({ length: 5 }, (_, i) => run('earlier' + i, { completedAt: now - week })))
  assert.equal(data(fixture.inspect()).review.status, 'restore proposed')
  assert.deepEqual(fixture.calls, [])
  const result = fixture.inspect({ now: now + day, apply: true })
  assert.deepEqual(fixture.calls, [['undo', 'alpha', 'edit']])
  assert.equal(result.metrics.reverted, 1)
  assert.equal(data(result).review.after.affectedRate, 0.4)
})

test('one unavailable project leaves other evidence intact and the brief stays bounded', () => {
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => ['p' + i, project({ runs: [run(), run(), run()] })]))
  const result = setup({ missing: null, ...many }).inspect()
  assert.equal(result.metrics.unavailable, 1)
  assert.equal(result.metrics.repeatsPerTask, 2)
  assert.ok(result.facts.length < 16000)
  assert.ok(result.facts.includes('other projects included'))
  assert.deepEqual(JSON.parse(result.facts.split('\n')[1]).reasons, { missing: 'Invalid workspace PostgreSQL operation' })

  const failure = { get missing() { throw Error(`Unexpected token 'x', "secret output" is not valid JSON\nprivate details`) }, ...many }
  const changed = setup(failure).inspect()
  assert.deepEqual(changed.metrics, result.metrics)
  assert.equal(changed.fingerprint, result.fingerprint)
  assert.deepEqual(JSON.parse(changed.facts.split('\n')[1]).reasons, { missing: 'Unexpected token …, … is not valid JSON' })
  assert.doesNotMatch(changed.facts, /secret output|private details/)
})

test('reports short reasons for the first five missing projects and counts all of them', () => {
  const failures = {
    alpha: 'a'.repeat(150),
    bravo: new Error(),
    charlie: '  unable   to read `private details`\rstack',
    delta: String.raw`bad "escaped \"private details\"" input`,
    echo: Object.create(null),
    foxtrot: 'omitted reason'
  }
  const workflows = {
    workflowProjects: () => Object.keys(failures).reverse(),
    workflowActions(id) { throw failures[id] }
  }
  const result = owner.inspect({ workflows, now, period: 'weekly', apply: true })
  assert.equal(result.metrics.unavailable, 6)
  const brief = JSON.parse(result.facts.split('\n')[1])
  assert.deepEqual(brief.missing, ['alpha', 'bravo', 'charlie', 'delta', 'echo'])
  assert.deepEqual(brief.reasons, {
    alpha: 'a'.repeat(120), bravo: 'Unknown error', charlie: 'unable to read …',
    delta: 'bad … input', echo: 'Unknown error'
  })
})

test('archives up to five approved finished copies independently of active workflow reviews', () => {
  const copies = Array.from({ length: 6 }, (_, index) => candidate('archive_copy', 'copy' + index))
  const fixture = setup({ alpha: project() }, [...copies, { ...candidate('duplicate_instruction'), appliedAt: now - day }])
  assert.equal(data(fixture.inspect()).archive.archived, 0)
  assert.deepEqual(fixture.calls, [])
  const result = fixture.inspect({ apply: true })
  assert.equal(result.metrics.archivedCopies, 5)
  assert.equal(data(result).review.status, 'observing')
  assert.equal(result.fingerprint, null)
})
