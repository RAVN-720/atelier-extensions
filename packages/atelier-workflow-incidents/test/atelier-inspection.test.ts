// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { queueTaskIncidentInspections, inspectionCurrent } from '@atelier-main/workflow-incident-inspection'
import { configureWorkflowIncidents, tripWorkflowCircuit, workflowSafety } from '@atelier-main/workflow-incident-policy'
import { readAssessment } from '@atelier-main/workflow-incident-store'
import { discoverAtelierIncidentEnds } from './detector'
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

function conversation(id = 'c') {
  insert('conversations', { id, task_id: 't', title: 'Task chat', session_owner: 'host:local', rail_state: 'failed', rail_turn_id: 'ct', rail_error: 'Tool failed', created_at: 400, updated_at: 500 })
}
function taskChat() {
  db.prepare('UPDATE tasks SET workflow_id=NULL,current_node_id=NULL,arrived_at=NULL WHERE id=?').run('t')
  conversation()
  insert('chat_turns', { id: 'ct', conversation_id: 'c', host: 'host', runtime: 'codex', draft_message_id: 'draft', user_message_id: 'user', session_id: 'chat-session', started_at: 400, completed_at: 500 })
  insert('messages', { id: 'user', conversation_id: 'c', role: 'user', content: 'Fix this task.', created_at: 399 })
  insert('messages', { id: 'answer', conversation_id: 'c', role: 'assistant', content: 'Tool failed.', created_at: 450 })
}

it('excludes stages and chats of owner-started tasks with a receipt, and does not reselect them', () => {
  insert('owner_task_links', { task_id: 't', bet_id: 'bet', request_id: 'req', created_at: 1 })
  conversation()
  insert('chat_turns', { id: 'ct', conversation_id: 'c', host: 'host', runtime: 'codex', draft_message_id: 'draft', session_id: 'chat-session', started_at: 400, completed_at: 500 })
  expect(discoverAtelierIncidentEnds(db, 'host', 0)).toBe(0)
  for (const id of ['atelier-stage:host:s', 'atelier-chat:host:ct']) {
    expect(readAssessment(db, id)).toMatchObject({ status: 'excluded', error: expect.stringContaining('started by an owner') })
  }
  expect(discoverAtelierIncidentEnds(db, 'host', 0)).toBe(0)
  expect(db.prepare('SELECT count(*) n FROM workflow_incident_ends').get()).toEqual({ n: 2 })
})

it('gives every stage end its error code and workflow name', () => {
  db.prepare("UPDATE task_stage_records SET error_code='tool_failure',error='Build tool crashed' WHERE id='s'").run()
  discoverAtelierIncidentEnds(db, 'host', 0)
  const end = readAssessment(db, 'atelier-stage:host:s')!.end
  expect(end.outcome).toBe('failed')
  expect(JSON.parse(end.evidence)).toMatchObject({ task: 'Scroll issue', workflow: 'Shop delivery', node: 'Intake', errorCode: 'tool_failure', error: 'Build tool crashed' })
  expect(JSON.parse(end.evidence)).not.toHaveProperty('context')
})

it('records excluded stage identity without reading its output', () => {
  insert('owner_task_links', { task_id: 't', bet_id: 'bet', request_id: 'req', created_at: 1 })
  db.prepare("UPDATE task_stage_records SET output='excluded sentinel' WHERE id='s'").run()
  db.function('substr', (value: unknown, start: number, count: number) => {
    if (value === 'excluded sentinel') throw new Error('Unexpected evidence read')
    return value === null ? null : String(value).slice(start - 1, start - 1 + count)
  })
  expect(discoverAtelierIncidentEnds(db, 'host', 0)).toBe(0)
  expect(readAssessment(db, 'atelier-stage:host:s')).toMatchObject({ status: 'excluded', end: { evidence: '' } })
})
