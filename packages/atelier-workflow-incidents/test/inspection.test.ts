// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { queueTaskIncidentInspections } from '@atelier-main/workflow-incident-inspection'
import { configureWorkflowIncidents, workflowSafety } from '@atelier-main/workflow-incident-policy'
import { enqueueIncidentEnd, listIncidents, readAssessment, saveAssessment, saveIncident } from '@atelier-main/workflow-incident-store'
import { discoverAtelierIncidentEnds } from './detector'
import type { WorkflowIncident } from '@atelier-main/workflow-incident-types'
import { assessNextIncident } from './detector'
const pending = vi.hoisted(() => vi.fn<(_conversationId: string) => Array<{ id: string }>>(() => []))
vi.mock('@atelier-main/deferred-chat-store', () => ({ pendingChatMessages: pending }))

let db: Database.Database
const insert = (table: string, values: Record<string, string | number | null>) => db.prepare(`INSERT INTO ${table} (${Object.keys(values).join(',')}) VALUES (${Object.keys(values).map(() => '?').join(',')})`).run(...Object.values(values))
beforeEach(() => {
  pending.mockReset().mockReturnValue([])
  db = migratedMemoryDb()
  configureWorkflowIncidents(db, 'host', { enabled: true }, 0)
  insert('projects', { id: 'p', name: 'Atelier', created_at: 1 })
  insert('workflows', { id: 'w', name: 'Shop delivery', status: 'active', created_at: 1, updated_at: 1 })
  insert('workflow_nodes', { id: 'n', workflow_id: 'w', name: 'Intake', kind: 'stage', assignee_type: 'agent', created_at: 1, updated_at: 1 })
  insert('tasks', { id: 't', project_id: 'p', title: 'Scroll issue', notes: 'Repair the attached Atelier screen.', status: 'in_progress', workflow_id: 'w', current_node_id: 'n', arrived_at: 100, created_at: 100, updated_at: 100 })
  insert('task_node_visits', { id: 'v', task_id: 't', node_id: 'n', round: 1, status: 'active', arrived_at: 100, created_at: 100 })
  insert('task_stage_records', { id: 's', task_id: 't', node_id: 'n', visit_id: 'v', status: 'failed', error: 'Agent asked the user to confirm the project.', error_code: 'awaiting_user', session_id: 'session', created_at: 200, completed_at: 300 })
  insert('agent_interactions', { id: 'i', request_key: 'request', scope_kind: 'workflow-stage', scope_id: 't', scope_version: 'n:100', task_id: 't', node_id: 'n', arrived_at: 100,
    title: 'Confirm project', description: 'Screenshot is Atelier, workflow is Shop. password=never-send', html: '<input value="raw-form-secret">', response: 'raw-response-secret', status: 'pending', created_at: 220, updated_at: 220 })
})
afterEach(() => db.close())
const queue = (now = 1000) => queueTaskIncidentInspections(db, 'host', { taskIds: ['t'] }, now)
const acceptedEnd = () => readAssessment(db, queue().accepted[0].sourceId)!.end

it.each([false, true])('fences changed user intent before/during classification: %s', async duringClassification => {
  const end = acceptedEnd()
  const answer = () => db.prepare("UPDATE agent_interactions SET status='answered',updated_at=1200 WHERE id='i'").run()
  if (!duringClassification) answer()
  let calls = 0
  await assessNextIncident(db, 'host', 1300, async () => { calls++; answer(); return { verdict: 'workflow' } })
  expect(calls).toBe(duringClassification ? 1 : 0)
  expect(readAssessment(db, end.id)?.status).toBe('excluded')
  expect(db.prepare('SELECT count(*) n FROM workflow_incidents').get()).toEqual({ n: 0 })
  expect(workflowSafety(db, 'host', 1300).requests).toHaveLength(duringClassification ? 1 : 0)
})

function staleAttention(change = true) {
  const end = acceptedEnd(), assessment = readAssessment(db, end.id)!
  assessment.status = 'assessed'; assessment.verdict = 'workflow'; assessment.incidentId = 'existing'
  saveAssessment(db, assessment)
  const incident: WorkflowIncident = { id: 'existing', host: 'host', kind: 'workflow', sourceId: end.id,
    summary: 'Old observation', conversationId: 'repair', status: 'attention', createdAt: 1000, updatedAt: 1100,
    error: 'Operator inspection became stale before dispatch', resolution: { outcome: 'blocked', rootCause: 'Old observation',
      compressedProcess: 'No accepted repair', evidence: [], verification: 'Not verified', automation: null, blocker: 'Stale observation' } }
  saveIncident(db, incident)
  insert('conversations', { id: 'repair', title: 'Existing incident repair', created_at: 1000, updated_at: 1100 })
  if (change) db.prepare("UPDATE tasks SET notes='Additional current project context',updated_at=1500 WHERE id='t'").run()
  return { end, incident }
}

it('refreshes a same-task stale incident from a new explicit assessment without duplicating its identity', async () => {
  const { end, incident } = staleAttention(), fresh = queue(2000).accepted[0]
  expect(fresh.sourceId).not.toBe(end.id)
  const judge = vi.fn().mockResolvedValue({ verdict: 'workflow', existingId: incident.id })
  await assessNextIncident(db, 'host', 2100, judge)
  expect(listIncidents(db, 'host')).toHaveLength(1)
  expect(listIncidents(db, 'host')[0]).toMatchObject({ id: incident.id, conversationId: incident.conversationId,
    createdAt: incident.createdAt, sourceId: fresh.sourceId, status: 'signal', updatedAt: 2100,
    summary: readAssessment(db, fresh.sourceId)!.end.evidence.slice(-6000) })
  expect(listIncidents(db, 'host')[0].error).toBeUndefined()
  expect(listIncidents(db, 'host')[0].resolution).toBeUndefined()
  expect(readAssessment(db, fresh.sourceId)).toMatchObject({ status: 'assessed', incidentId: incident.id })
  expect(readAssessment(db, end.id)?.end).toEqual(end)
  expect(queue(3000).accepted[0]).toMatchObject({ sourceId: fresh.sourceId, created: false, status: 'assessed' })
  await assessNextIncident(db, 'host', 33000, judge)
  expect(judge).toHaveBeenCalledTimes(1)
  expect(listIncidents(db, 'host')).toHaveLength(1)
})

it.each(['unfinished-repair', 'deferred-repair', 'different-task', 'native-source', 'missing-source', 'running', 'verified', 'still-current', 'automatic-source'] as const)(
  'does not replace a linked incident protected by %s', async guard => {
    const { end, incident } = staleAttention(guard !== 'still-current')
    if (guard === 'unfinished-repair') insert('chat_turns', { id: 'repair-turn', conversation_id: 'repair', host: 'host',
      runtime: 'codex', draft_message_id: 'repair-draft', started_at: 1200, completed_at: null })
    if (guard === 'deferred-repair') pending.mockImplementation(id => id === 'repair' ? [{ id: 'durable-repair-intent' }] : [])
    if (guard === 'different-task' || guard === 'native-source') {
      const prior = readAssessment(db, end.id)!
      if (guard === 'different-task') prior.end.inspectionTaskId = 'another-task'
      else prior.end.source = 'codex'
      saveAssessment(db, prior)
    }
    if (guard === 'missing-source') db.prepare('DELETE FROM workflow_incident_ends WHERE id=?').run(end.id)
    if (guard === 'running' || guard === 'verified') { incident.status = guard; saveIncident(db, incident) }
    // An automatic end matching the same cause is not an operator request to requeue it.
    if (guard === 'automatic-source') enqueueIncidentEnd(db, { ...end, id: 'automatic-source', source: 'atelier-stage', inspectionTaskId: undefined, endedAt: 2000 })
    const sourceId = guard === 'automatic-source' ? 'automatic-source' : queue(2000).accepted[0].sourceId
    await assessNextIncident(db, 'host', 2100, async () => ({ verdict: 'workflow', existingId: incident.id }))
    expect(readAssessment(db, sourceId)).toMatchObject({ status: 'assessed', incidentId: incident.id })
    expect(listIncidents(db, 'host')).toEqual([incident])
  })

it.each([null, 'agent'])('judges an automatic stop with task context and answer attribution %s', async answeredBy => {
  insert('agent_interactions', { id: 'prior', request_key: 'workflow-stage:t:other-node:pick-project', scope_kind: 'workflow-stage', scope_id: 't',
    scope_version: 'other-node:50', task_id: 't', node_id: 'other-node', arrived_at: 50, title: 'Which project is this?', html: '<form></form>',
    status: 'answered', answered_by: answeredBy, created_at: 60, updated_at: 70, answered_at: 70 })
  insert('agent_interactions', { id: 'again', request_key: 'workflow-stage:t:n:pick-project', scope_kind: 'workflow-stage', scope_id: 't',
    scope_version: 'n:100', task_id: 't', node_id: 'n', arrived_at: 100, title: 'Which project again?', html: '<form></form>',
    status: 'pending', created_at: 230, updated_at: 230 })
  db.prepare("UPDATE workflow_nodes SET role='Triage lead',goal='Classify the incoming request' WHERE id='n'").run()
  db.prepare("UPDATE task_stage_records SET input_tokens=1563607 WHERE id='s'").run()
  expect(discoverAtelierIncidentEnds(db, 'host', 0)).toBe(1)
  const automatic = readAssessment(db, 'atelier-stage:host:s')!
  expect(automatic).toMatchObject({ status: 'pending', end: { source: 'atelier-stage', outcome: 'awaiting_user' } })
  const evidence = JSON.parse(automatic.end.evidence)
  expect(evidence).toMatchObject({ workflow: 'Shop delivery', node: 'Intake', errorCode: 'awaiting_user', inputTokens: 1563607 })
  expect(evidence.context).toMatchObject({ task: { title: 'Scroll issue', notes: 'Repair the attached Atelier screen.' },
    project: { name: 'Atelier' }, workflow: { name: 'Shop delivery' },
    node: { name: 'Intake', role: 'Triage lead', goal: 'Classify the incoming request', assignee_type: 'agent' },
    stage: { error_code: 'awaiting_user', input_tokens: 1563607 },
    recentAnswered: [{ title: 'Which project is this?', answeredBy: answeredBy ?? 'user' }], repeatedRequestKeys: [{ key: 'pick-project', count: 2 }],
    questionsOnTask: { total: 3, answered: answeredBy ? 0 : 1, answeredByAgent: answeredBy ? 1 : 0, pending: 2 } })
  expect(evidence.context.interactions.map((i: { title: string }) => i.title)).toEqual(['Which project again?', 'Confirm project'])
  expect(evidence.context.interactions[1]).toMatchObject({ request_key: 'request', description: expect.stringContaining('workflow is Shop') })
  expect(automatic.end.evidence).not.toMatch(/never-send|raw-form-secret|raw-response-secret/)
  const judge = vi.fn().mockResolvedValue({ verdict: 'none', ask: 'avoidable_wrong_workflow' })
  await assessNextIncident(db, 'host', 1000, judge)
  expect(judge).toHaveBeenCalledOnce()
  expect(judge.mock.calls[0][0].outcome).toBe('awaiting_user')
  expect(readAssessment(db, automatic.end.id)).toMatchObject({ status: 'assessed', verdict: 'none', ask: 'avoidable_wrong_workflow' })
  expect(listIncidents(db, 'host')).toMatchObject([{ status: 'signal', kind: 'workflow', ask: 'avoidable_wrong_workflow', sourceId: automatic.end.id }])
  expect(acceptedEnd().source).toBe('operator-task')
})

it.each<[string, () => unknown]>([
  ['an old pending human-wait end without an error code', () => enqueueIncidentEnd(db, { id: 'atelier-stage:host:s', host: 'host', source: 'atelier-stage',
    sessionId: 'session', turnId: 's', endedAt: 300, outcome: 'failed', locator: 'task=t record=s', evidence: 'Old evidence omitted error_code', incomplete: false })],
  ['a real failure that merely quotes awaiting_user', () => {
    db.prepare("UPDATE task_stage_records SET error_code='tool_failure',error='quoted awaiting_user'").run()
    discoverAtelierIncidentEnds(db, 'host', 0)
  }]
])('judges %s instead of fencing it as a human wait', async (_case, setup) => {
  setup()
  await assessNextIncident(db, 'host', 1000, async () => ({ verdict: 'none' }))
  expect(readAssessment(db, 'atelier-stage:host:s')).toMatchObject({ status: 'assessed', verdict: 'none' })
})

