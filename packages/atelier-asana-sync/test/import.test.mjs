import test from 'node:test'
import assert from 'node:assert/strict'
import { importAssigned } from '../import.mjs'

const config = { workspaceGid: '10', assigneeGid: '20', atelierProjectId: 'target-project' }
function task(gid, overrides = {}) {
  return { gid, name: `Title ${gid}`, notes: 'Private text', created_at: '2026-01-01', completed: false, workspace: { gid: '10' },
    assignee: { gid: '20' }, parent: null, dependencies: [], ...overrides }
}
function fixture(tasks, options = {}) {
  const links = new Map((options.links ?? []).map(link => [link.externalId, link]))
  const created = [], lists = [], writes = [], rows = new Map()
  const asana = {
    async list(path, query) {
      if (path === '/tasks') { lists.push(query); return tasks }
      assert.match(path, /^\/tasks\/\d+\/dependencies$/)
      const id = path.split('/')[2]
      return options.blockers?.(id) ?? tasks.find(t => t.gid === id).dependencies.map(ref => task(ref.gid, ref))
    },
    async get(path) {
      const id = path.split('/').at(-1)
      return options.refresh?.(id) ?? tasks.find(task => task.gid === id)
    }
  }
  async function call(name, input) {
    if (name === 'external.capabilities') return { trackerAsanaRelations: options.capability ?? 1, trackerAutoRoute: options.autoRoute ?? 1 }
    if (name === 'external.links') {
      assert.equal(input.source, 'asana')
      return input.externalIds ? input.externalIds.flatMap(id => links.has(id) ? [links.get(id)] : []) : [...links.values()]
    }
    if (name === 'task.get') return rows.get(input.id)
    writes.push({ name, input })
    if (name === 'external.syncDependencies') return { unresolvedCount: 0 }
    if (name === 'external.syncParents') return { unresolved: 0, conflicts: 0 }
    assert.equal(name, 'task.createRouted')
    created.push(input)
    const externalId = input.externalSource.externalId, id = `local-${externalId}`
    // The daemon routes: each Asana gid may name the routing outcome the fixture daemon reports.
    const routing = options.routing?.(externalId) ?? 'routed'
    const workflowId = routing === 'routed' ? 'routed-workflow' : null
    const row = { id, projectId: input.projectId, workflowId }
    rows.set(id, row)
    links.set(externalId, { source: 'asana', externalId, outcome: 'task', taskId: id, projectId: input.projectId, workflowId })
    if (options.afterBind) return options.afterBind(links, externalId, row)
    return { task: row, routing }
  }
  return { config, asana, call, lists, created, writes }
}

test('imports only assigned open workspace tasks, across projects, de-duplicating pages and existing links', async () => {
  const env = fixture([task('1'), task('1'), task('2', { workspace: { gid: '11' } }), task('3', { completed: true }),
    task('4', { assignee: { gid: '21' } }), task('5', { projects: [] }), task('6'), task('7', { completed: undefined })], {
    links: [{ externalId: '6', outcome: 'skipped' }]
  })
  const summary = await importAssigned({ ...env, dryRun: true })
  assert.equal(summary.planned, 2)
  assert.equal(summary.alreadyLinked, 1)
  assert.equal(env.created.length, 0)
  assert.equal(env.lists[0].workspace, '10')
  assert.equal(env.lists[0].assignee, '20')
  assert.doesNotMatch(JSON.stringify(summary), /Private text|Title/)
})

test('creates linked tasks oldest first in the configured project, leaves the workflow to the daemon, and binds exactly once', async () => {
  const env = fixture([task('1'), task('2', { created_at: '2025-01-01', due_on: '2027-01-01', dependencies: [{ gid: '100' }] })])
  assert.equal((await importAssigned({ ...env, limit: 1 })).imported, 1)
  const input = env.created[0]
  assert.equal(input.externalSource.externalId, '2')
  assert.equal(input.projectId, 'target-project')
  assert.equal('workflowId' in input, false)
  assert.match(input.notes, /Private text/)
  assert.equal(env.writes[0].name, 'external.syncDependencies')
  assert.deepEqual(env.writes[0].input.dependencies, [{ externalId: '2', blockerExternalIds: ['100'] }])
  assert.equal(input.dueDate, '2027-01-01')
  assert.equal(input.externalSource.source, 'asana')
  assert.equal((await importAssigned(env)).imported, 1)
  assert.equal((await importAssigned(env)).alreadyLinked, 2)
  assert.equal(env.created.length, 2)
})

test('rechecks live scope and avoids creating a reassigned task', async () => {
  const env = fixture([task('1')], { refresh: id => task(id, { assignee: null }) })
  assert.equal((await importAssigned(env)).scopeChanged, 1)
  assert.equal(env.created.length, 0)
})

test('counts each routing outcome; routing that chooses nothing or fails still imports the task unbound', async () => {
  const outcomes = { 1: 'routed', 2: 'unrouted', 3: 'failed', 4: 'routed' }
  const env = fixture(['1', '2', '3', '4'].map(id => task(id)), { routing: id => outcomes[id] })
  const summary = await importAssigned(env)
  assert.deepEqual([summary.imported, summary.routed, summary.unrouted, summary.routingFailed, summary.failed], [4, 2, 1, 1, 0])
  const again = await importAssigned(env)
  assert.deepEqual([again.imported, again.alreadyLinked], [0, 4])
  assert.equal(env.created.length, 4)
})

test('ignores a workflowId left in an older configuration', async () => {
  const env = fixture([task('1')])
  const summary = await importAssigned({ ...env, config: { ...config, workflowId: 'single-agent-workflow' } })
  assert.equal(summary.imported, 1)
  assert.equal('workflowId' in env.created[0], false)
})

test('requires daemon-side routing before reading Asana tasks; a dry run never routes', async () => {
  const legacy = fixture([task('1')], { autoRoute: 0 })
  await assert.rejects(importAssigned(legacy), /automatic workflow routing/)
  assert.equal(legacy.lists.length, 0)
  assert.equal(legacy.writes.length, 0)
  const env = fixture([task('1'), task('2')])
  const summary = await importAssigned({ ...env, dryRun: true })
  assert.deepEqual([summary.planned, summary.imported, summary.routed], [2, 0, 0])
  assert.equal(env.created.length, 0)
  assert.equal(env.writes.length, 0)
})

test('recovers from a concurrent creation or lost response only after checking the actual bound agent task', async () => {
  const env = fixture([task('1')], { afterBind() { throw new Error('Lost response') } })
  assert.equal((await importAssigned(env)).alreadyLinked, 1)
  assert.equal((await importAssigned(env)).alreadyLinked, 1)
  assert.equal(env.created.length, 1)
  const missing = fixture([task('1')], { afterBind(links, key) { links.delete(key); throw new Error('Uncertain creation') } })
  await assert.rejects(importAssigned(missing), /Uncertain creation/)
})

test('rejects a task in another project, an unknown routing outcome or a missing external binding after creation', async () => {
  const misplaced = fixture([task('1')], { afterBind(_, __, row) { return { task: { ...row, projectId: 'other' }, routing: 'routed' } } })
  await assert.rejects(importAssigned(misplaced), /Cannot verify the Atelier task/)
  const unknown = fixture([task('1')], { afterBind(_, __, row) { return { task: row, routing: 'maybe' } } })
  await assert.rejects(importAssigned(unknown), /Cannot verify the Atelier task/)
  const legacyShape = fixture([task('1')], { afterBind(_, __, row) { return row } })
  await assert.rejects(importAssigned(legacyShape), /Cannot verify the Atelier task/)
  const unbound = fixture([task('1')], { afterBind(links, key, row) { links.delete(key); return { task: row, routing: 'routed' } } })
  await assert.rejects(importAssigned(unbound), /Cannot verify the Atelier binding/)
})

test('preserves editable field sizes, the full tracker title, and precise timed deadlines', async () => {
  const name = 'T'.repeat(498) + '🎵'.repeat(10)
  const env = fixture([task('1', { name, notes: 'x'.repeat(105_000) }),
    task('2', { name: '   ', due_at: '2026-12-09T01:00:00.000Z' }), task('3', { due_on: '2028-02-29' })])
  assert.equal((await importAssigned(env)).imported, 3)
  const [long, timed, allDay] = env.created
  assert.ok(long.title.length <= 500)
  assert.ok(long.title.isWellFormed())
  assert.ok(long.notes.startsWith(name))
  assert.equal(long.externalSource.title, name)
  assert.equal(long.notes.length, 100_000)
  assert.ok(long.externalSource.url)
  assert.equal(timed.title, 'Asana 2')
  const instant = new Date('2026-12-09T01:00:00Z')
  const isoLocal = [instant.getFullYear(), instant.getMonth() + 1, instant.getDate()].map(n => String(n).padStart(2, '0')).join('-')
  assert.equal(timed.dueDate, isoLocal)
  assert.match(timed.notes, /2026-12-09T01:00:00.000Z/)
  assert.equal(allDay.dueDate, '2028-02-29')
})

test('deleted, inaccessible, or malformed tasks remain unbound and do not starve newer work', async () => {
  const tasks = ['1', '2', '3', '4', '5'].map(id => task(id))
  const env = fixture(tasks, { refresh(id) {
    if (id === '1' || id === '2') throw Object.assign(new Error('Unavailable'), { status: id === '1' ? 403 : 404 })
    if (id === '3') return task(id, { due_on: '2026-02-30' })
    if (id === '4') return task(id, { notes: {} })
    return task(id)
  } })
  const summary = await importAssigned({ ...env, limit: 1 })
  assert.equal(summary.unavailable, 2)
  assert.equal(summary.failed, 2)
  assert.equal(summary.imported, 1)
  assert.equal(env.created[0].externalSource.externalId, '5')
})

test('request throttling stops the run and retries after the last durably bound task', async () => {
  let throttled = true
  const env = fixture([task('1'), task('2'), task('3')], { refresh(id) {
    if (id === '2' && throttled) throw Object.assign(new Error('Rate limited'), { status: 429 })
    return task(id)
  } })
  await assert.rejects(importAssigned(env), /Rate limited/)
  throttled = false
  const retry = await importAssigned(env)
  assert.equal(retry.imported, 2)
  assert.equal(retry.alreadyLinked, 1)
  assert.equal(env.created.length, 3)
})

const taskLink = (externalId, projectId = config.atelierProjectId) => ({ externalId, outcome: 'task', taskId: `local-${externalId}`, projectId })

test('backfills closed or reassigned bindings, tracking complete blocker and parent snapshots across edits', async () => {
  const child = task('1', { completed: true, assignee: null, parent: { gid: '2', name: 'Program' } })
  const assignedElsewhere = task('3', { assignee: { gid: '99' } })
  const tracked = task('4', { parent: { gid: '5' } })
  const env = fixture([child, assignedElsewhere, tracked], { links: [taskLink('1'), taskLink('3', 'other-project')] })
  child.dependencies.push(assignedElsewhere)
  const run = await importAssigned(env)
  assert.equal(run.relationsRead, 2)
  assert.equal(run.imported, 1)
  assert.equal(run.parentEdges, 2)
  assert.equal(run.blockerEdges, 1)
  assert.deepEqual(env.created.map(row => row.externalSource.externalId), ['4'])
  const existing = env.writes[0].input
  assert.deepEqual(existing.dependencies, [{ externalId: '1', blockerExternalIds: ['3'] }])
  assert.deepEqual(existing.externalStates, [
    { externalId: '1', completed: true, title: 'Title 1' }, { externalId: '3', completed: false, title: 'Title 3' }
  ])
  assert.deepEqual(env.writes.at(-1).input, { source: 'asana', projectId: config.atelierProjectId, parents: [
    { externalId: '1', parentExternalId: '2', parentUrl: 'https://app.asana.com/0/0/2', parentTitle: 'Program' },
    { externalId: '4', parentExternalId: '5', parentUrl: 'https://app.asana.com/0/0/5' }
  ] })
  child.parent = null
  assignedElsewhere.completed = true
  env.writes.length = 0
  await importAssigned(env)
  assert.equal(env.writes[0].input.externalStates.find(x => x.externalId === '3').completed, true)
  assert.deepEqual(env.writes.at(-1).input.parents[0], { externalId: '1', parentExternalId: null })
  assignedElsewhere.completed = false
  await importAssigned(env)
  assert.equal(env.writes.at(-2).input.externalStates.find(x => x.externalId === '3').completed, false)
  child.dependencies = []
  await importAssigned(env)
  assert.deepEqual(env.writes.at(-2).input.dependencies[0], { externalId: '1', blockerExternalIds: [] })
  assert.equal(env.created.length, 1)
})

test('skips inaccessible or malformed relationship snapshots, preserves prior edges and does not start unverified work', async () => {
  const env = fixture([task('1'), task('2', { parent: undefined }), task('3'), task('4')], {
    links: [taskLink('1'), taskLink('2')], blockers(id) {
      if (id === '1') throw Object.assign(new Error('Unavailable'), { status: 403 })
      if (id === '3') return [task('5', { completed: undefined })]
      return []
    }
  })
  const result = await importAssigned(env)
  assert.equal(result.failed, 2)
  assert.equal(result.relationsUnavailable, 1)
  assert.equal(result.relationsRead, 1)
  assert.deepEqual(env.created.map(row => row.externalSource.externalId), ['4'])
  assert.deepEqual(env.writes.flatMap(row => row.input.parents ?? []).map(row => row.externalId), ['4'])
  assert.deepEqual(env.writes.flatMap(row => row.input.dependencies ?? []).map(row => row.externalId), ['4'])
})

test('dry run previews relationship counts without publishing snapshots; old daemons cannot launch unguarded work', async () => {
  const env = fixture([task('1', { parent: { gid: '2' }, dependencies: [{ gid: '3' }] })], { links: [taskLink('1')] })
  const result = await importAssigned({ ...env, dryRun: true })
  assert.deepEqual([result.relationsRead, result.parentEdges, result.blockerEdges], [1, 1, 1])
  assert.equal(env.writes.length, 0)
  const legacy = fixture([task('1')], { capability: 0 })
  await assert.rejects(importAssigned(legacy), /Asana relationship synchronization support/)
  assert.equal(legacy.writes.length, 0)
})

test('isolates oversized prerequisite sets on existing and new issues and accepts exactly 20 distinct blockers', async () => {
  const refs = Array.from({ length: 21 }, (_, i) => ({ gid: String(100 + i) }))
  const env = fixture([
    task('1', { dependencies: refs, parent: { gid: '9' } }), task('2', { dependencies: refs }),
    task('3', { dependencies: [...refs.slice(0, 20), refs[0]] }), task('4')
  ], { links: [taskLink('1'), taskLink('3')] })
  for (const dryRun of [true, false]) {
    const result = await importAssigned({ ...env, dryRun })
    assert.equal(result.failed, 2)
    assert.equal(result.overBlockerLimit, 2)
    assert.equal(result.relationsRead, 2)
    assert.equal(result.blockerEdges, 20)
    if (dryRun) assert.equal(env.writes.length, 0)
  }
  assert.deepEqual(env.created.map(row => row.externalSource.externalId), ['4'])
  assert.deepEqual(env.writes.flatMap(row => row.input.dependencies ?? []).map(row => row.externalId), ['3', '4'])
  assert.deepEqual(env.writes.flatMap(row => row.input.parents ?? []).map(row => row.externalId), ['3', '4'])
})
