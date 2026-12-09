import test from 'node:test'
import assert from 'node:assert/strict'
import { importAssigned } from '../import.mjs'

const config = { workspaceGid: '10', assigneeGid: '20', atelierProjectId: 'target-project', workflowId: 'agent-workflow' }
const workflow = { id: 'agent-workflow', status: 'active', projectIds: ['target-project'], appliesToAllProjects: false,
  nodes: [{ id: 's', kind: 'start' }, { id: 'a', kind: 'stage', assigneeType: 'codex' }, { id: 'e', kind: 'end' }],
  edges: [{ fromNodeId: 's', toNodeId: 'a', label: null, conditionField: null }, { fromNodeId: 'a', toNodeId: 'e', label: null, conditionField: null }] }
function task(gid, overrides = {}) {
  return { gid, name: `Title ${gid}`, notes: 'Private text', created_at: '2026-01-01', completed: false, workspace: { gid: '10' },
    assignee: { gid: '20' }, dependencies: [], ...overrides }
}
function fixture(tasks, options = {}) {
  const links = new Map((options.links ?? []).map(link => [link.externalId, link]))
  const created = [], lists = [], rows = new Map()
  const asana = {
    async list(path, query) { assert.equal(path, '/tasks'); lists.push(query); return tasks },
    async get(path) {
      const id = path.split('/').at(-1)
      return options.refresh?.(id) ?? tasks.find(task => task.gid === id)
    }
  }
  async function call(name, input) {
    if (name === 'workflow.get') { assert.equal(input.id, 'agent-workflow'); return { ...workflow, ...options.workflow } }
    if (name === 'workflowReplacement.resolve') { assert.deepEqual(input.ids, ['agent-workflow']); return [options.replacement ?? 'agent-workflow'] }
    if (name === 'external.links') { assert.equal(input.source, 'asana'); return input.externalIds.flatMap(id => links.has(id) ? [links.get(id)] : []) }
    if (name === 'task.get') return rows.get(input.id)
    assert.equal(name, 'task.create')
    created.push(input)
    const externalId = input.externalSource.externalId, id = `local-${externalId}`
    const row = { id, projectId: input.projectId, workflowId: input.workflowId }
    rows.set(id, row)
    links.set(externalId, { source: 'asana', externalId, outcome: 'task', taskId: id, projectId: input.projectId, workflowId: input.workflowId })
    if (options.afterBind) return options.afterBind(links, externalId, row)
    return row
  }
  return { config, asana, call, lists, created }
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

test('creates linked agent tasks oldest first and verifies exactly-once binding across runs', async () => {
  const env = fixture([task('1'), task('2', { created_at: '2025-01-01', due_on: '2027-01-01', dependencies: [{ gid: '100' }] })])
  assert.equal((await importAssigned({ ...env, limit: 1 })).imported, 1)
  const input = env.created[0]
  assert.equal(input.externalSource.externalId, '2')
  assert.equal(input.projectId, 'target-project')
  assert.equal(input.workflowId, 'agent-workflow')
  assert.match(input.notes, /Private text/)
  assert.match(input.notes, /https:\/\/app\.asana\.com\/0\/0\/100/)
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

test('accepts a project workflow with a single Claude stage', async () => {
  const nodes = workflow.nodes.map(node => node.kind === 'stage' ? { ...node, assigneeType: 'claude' } : node)
  const env = fixture([task('1')], { workflow: { nodes } })
  assert.equal((await importAssigned(env)).imported, 1)
  assert.equal(env.created[0].workflowId, workflow.id)
})

test('requires the exact active project-specific start→agent→end workflow before even reading Asana tasks', async () => {
  for (const change of [{ status: 'archived' }, { appliesToAllProjects: true }, { projectIds: ['other-project'] }, { projectIds: ['target-project', 'other-project'] },
    ...['human', 'script'].map(assigneeType => ({ nodes: workflow.nodes.map(node => ({ ...node, assigneeType })) })), { nodes: [...workflow.nodes, { id: 'extra', kind: 'stage' }] },
    { edges: [{ fromNodeId: 's', toNodeId: 'e' }, workflow.edges[1]] }, { edges: [{ ...workflow.edges[0], label: 'sometimes' }, workflow.edges[1]] }]) {
    const env = fixture([task('1')], { workflow: change })
    await assert.rejects(importAssigned(env), /one Codex or Claude step/)
    assert.equal(env.lists.length, 0)
  }
  await assert.rejects(importAssigned(fixture([task('1')], { replacement: 'new' })), /replaced/)
})

test('recovers from a concurrent creation or lost response only after checking the actual bound agent task', async () => {
  const env = fixture([task('1')], { afterBind() { throw new Error('Lost response') } })
  assert.equal((await importAssigned(env)).alreadyLinked, 1)
  assert.equal((await importAssigned(env)).alreadyLinked, 1)
  assert.equal(env.created.length, 1)
  const missing = fixture([task('1')], { afterBind(links, key) { links.delete(key); throw new Error('Uncertain creation') } })
  await assert.rejects(importAssigned(missing), /Uncertain creation/)
})

test('rejects a different workflow or missing external binding after creating a task', async () => {
  const misplaced = fixture([task('1')], { afterBind(_, __, row) { return { ...row, workflowId: 'other' } } })
  await assert.rejects(importAssigned(misplaced), /Cannot verify the agent workflow/)
  const unbound = fixture([task('1')], { afterBind(links, key, row) { links.delete(key); return row } })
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
