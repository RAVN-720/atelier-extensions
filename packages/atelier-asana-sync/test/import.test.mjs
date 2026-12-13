import test from 'node:test'
import assert from 'node:assert/strict'
import { InvalidTask, agentWorkflowFor, routeInput } from '../import.mjs'
import { SECTIONS, USERS, asanaTask, fakeAtelier, installation, ruleA, ruleB } from './fake.mjs'

const rule = { ...ruleB('acct'), id: 'b' }

test('routing input keeps fields editable, the full tracker title and precise timed deadlines', () => {
  const name = 'T'.repeat(498) + '🎵'.repeat(10)
  const long = routeInput(asanaTask('1', USERS.alex, SECTIONS.doing, { name, notes: 'x'.repeat(105_000) }), rule)
  assert.ok(long.title.length <= 500 && long.title.isWellFormed())
  assert.ok(long.notes.startsWith(name))
  assert.deepEqual([long.notes.length, long.content.length <= 8000, long.externalSource.title], [100_000, true, name])
  assert.deepEqual([long.allowedProjectIds, long.allowedWorkflowIds, long.workflowOnly], [['atelier-b'], ['wf-b1', 'wf-b2'], true])

  const timed = routeInput(asanaTask('2', USERS.alex, SECTIONS.doing, { name: '   ', due_at: '2026-12-09T01:00:00.000Z' }), rule)
  const instant = new Date('2026-12-09T01:00:00Z')
  const localDay = [instant.getFullYear(), instant.getMonth() + 1, instant.getDate()].map(n => String(n).padStart(2, '0')).join('-')
  assert.deepEqual([timed.title, timed.dueDate], ['Asana 2', localDay])
  assert.match(timed.notes, /2026-12-09T01:00:00.000Z/)
  assert.equal(routeInput(asanaTask('3', USERS.alex, SECTIONS.doing, { due_on: '2028-02-29' }), rule).dueDate, '2028-02-29')
  for (const broken of [{ due_on: '2027-02-29' }, { due_at: 'soon' }, { name: 5 }, { notes: {} }]) {
    assert.throws(() => routeInput(asanaTask('4', USERS.alex, SECTIONS.doing, broken), rule), InvalidTask, JSON.stringify(broken))
  }
  assert.equal(routeInput(asanaTask('5', USERS.alex, SECTIONS.doing, { permalink_url: 'https://evil.example/5' }), rule).externalSource.url, 'https://app.asana.com/0/0/5')
})

test('a workflow imports only when it is active for the project and opens on a Codex or Claude step', () => {
  const base = fakeAtelier().workflows.get('wf-a')
  const stage = assigneeType => ({ nodes: base.nodes.map(node => node.kind === 'stage' ? { ...node, assigneeType } : node) })
  const cases = [
    [{}, true],
    [stage('claude'), true],
    [{ projectIds: [], appliesToAllProjects: true }, true],
    [stage('human'), false],
    [stage('script'), false],
    [{ status: 'archived' }, false],
    [{ projectIds: ['other'] }, false],
    [{ edges: [{ fromNodeId: 's', toNodeId: 'e' }] }, false],
    [{ edges: [{ fromNodeId: 's', toNodeId: 'a' }, { fromNodeId: 's', toNodeId: 'h' }], nodes: [...base.nodes, { id: 'h', kind: 'stage', assigneeType: 'human' }] }, false]
  ]
  for (const [change, expected] of cases) assert.equal(agentWorkflowFor({ ...base, ...change }, 'atelier-a'), expected, JSON.stringify(change))
  assert.equal(agentWorkflowFor(null, 'atelier-a'), false)
})

test('imported tasks keep their blockers current after they close or leave the rule; an unreadable one keeps its prior edges', async t => {
  const env = await installation(t)
  env.asana.add(asanaTask('1', USERS.alex, SECTIONS.todo), asanaTask('2', USERS.alex, SECTIONS.todo), asanaTask('3', USERS.alex, SECTIONS.todo))
  const accountId = await env.connect()
  await env.engine.saveRules({ rules: [ruleA(accountId)] })
  await env.engine.run('manual')

  Object.assign(env.asana.tasks.get('1'), { completed: true })
  Object.assign(env.asana.tasks.get('2'), { assignee: { gid: USERS.mina } })
  env.asana.dependencies.set('1', ['9']).set('2', ['3'])
  env.asana.fail = (method, path) => path === '/tasks/3' ? 403 : undefined
  const run = await env.engine.run('manual')
  assert.deepEqual([run.totals.relationsRead, run.totals.relationsUnavailable], [2, 1])
  const sent = env.atelier.dependencySyncs.at(-1)
  assert.deepEqual(sent.dependencies, [{ externalId: '1', blockerExternalIds: ['9'] }, { externalId: '2', blockerExternalIds: ['3'] }])
  assert.deepEqual(sent.externalStates.find(row => row.externalId === '1').completed, true)
})

test('exactly 20 distinct blockers import; a repeated blocker is counted once', async t => {
  const env = await installation(t)
  env.asana.add(asanaTask('1', USERS.alex, SECTIONS.todo))
  const twenty = Array.from({ length: 20 }, (_, i) => String(300 + i))
  env.asana.dependencies.set('1', [...twenty, twenty[0]])
  const accountId = await env.connect()
  await env.engine.saveRules({ rules: [ruleA(accountId)] })
  const run = await env.engine.run('manual')
  assert.deepEqual([run.totals.imported, run.totals.overBlockerLimit ?? 0], [1, 0])
  assert.deepEqual(env.atelier.dependencySyncs[0].dependencies[0].blockerExternalIds, twenty)
})
