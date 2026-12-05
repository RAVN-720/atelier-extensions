// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initDb, getDb } from '@atelier-main/db'
import { projects, tasks, conversations, chatTurns, taskStageRecords } from '@atelier-main/db/schema'
import { insertTaskRow } from '@atelier-main/task-persistence'
import { deleteConversationWithTask, deleteTaskWithChats } from '@atelier-main/work-deletion'
import { configureWorkflowIncidents } from '@atelier-main/workflow-incident-policy'
import { isIncidentSession, recordCircuitTrip } from '@atelier-main/workflow-incident-store'
import { eq } from 'drizzle-orm'
import { discoverNativeIncidentEnds } from './detector'

const root = mkdtempSync(join(tmpdir(), 'atelier-circuit-recovery-')), prior = process.env.ATELIER_DATA
let host: string
const create = vi.fn(insertTaskRow)
beforeAll(() => {
  process.env.ATELIER_DATA = root; initDb()
  getDb().insert(projects).values({ id: 'atelier', name: 'Atelier', createdAt: 1 }).run()
})
beforeEach(() => { host = crypto.randomUUID(); create.mockClear() })
afterAll(async () => {
  await new Promise(resolve => setImmediate(resolve)); getDb().$client.close()
  if (prior === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = prior
  rmSync(root, { recursive: true, force: true })
})
const task = (id: string) => getDb().select().from(tasks).where(eq(tasks.id, id)).get()!

function seed(recovery: boolean) {
  const db = getDb(), taskId = crypto.randomUUID(), chatId = crypto.randomUUID(), host = crypto.randomUUID()
  const sessions = { chat: crypto.randomUUID(), resumed: crypto.randomUUID(), stage: crypto.randomUUID() }
  db.insert(tasks).values({ id: taskId, title: 'Repair', status: 'done', createdAt: 1, updatedAt: 1 }).run()
  db.insert(conversations).values({ id: chatId, taskId, cliSessionId: sessions.resumed, createdAt: 1, updatedAt: 1 }).run()
  db.insert(chatTurns).values({ id: crypto.randomUUID(), conversationId: chatId, runtime: 'codex', sessionId: sessions.chat,
    draftMessageId: 'draft', startedAt: 1, completedAt: 2 }).run()
  db.insert(taskStageRecords).values({ id: crypto.randomUUID(), taskId, nodeId: 'node', status: 'failed',
    sessionId: sessions.stage, createdAt: 1, completedAt: 2 }).run()
  if (recovery) {
    recordCircuitTrip(db.$client, host, { at: 1, reason: 'classifier_request_budget' }, {})
    db.$client.prepare('UPDATE workflow_incident_circuit_trips SET task_id=? WHERE host=?').run(taskId, host)
  }
  return { taskId, chatId, host, sessions }
}

function rollout(directory: string, sessionId: string): void {
  const event = (type: string, payload: object) => ({ type, payload, timestamp: '2026-10-28T00:00:00Z' })
  writeFileSync(join(directory, `${sessionId}.jsonl`), [
    event('session_meta', { id: sessionId, cwd: '/projects/atelier', source: 'exec' }),
    event('event_msg', { type: 'task_started', turn_id: 'turn' }),
    event('event_msg', { type: 'task_complete', turn_id: 'turn' })
  ].map(value => JSON.stringify(value) + '\n').join(''))
}

it.each(['task', 'chat'] as const)('retains recovery identities through real %s deletion before native discovery', async entry => {
  const db = getDb(), fixture = seed(true), ordinary = seed(false)
  if (entry === 'task') deleteTaskWithChats(fixture.taskId)
  else deleteConversationWithTask(fixture.chatId)
  deleteTaskWithChats(ordinary.taskId)
  expect(db.select().from(conversations).where(eq(conversations.id, fixture.chatId)).get()).toBeUndefined()
  expect(db.select().from(taskStageRecords).where(eq(taskStageRecords.taskId, fixture.taskId)).all()).toEqual([])
  const directory = join(root, fixture.host); mkdirSync(directory)
  for (const session of Object.values(fixture.sessions)) {
    expect(isIncidentSession(db.$client, session)).toBe(true)
    rollout(directory, session)
  }
  for (const session of Object.values(ordinary.sessions)) expect(isIncidentSession(db.$client, session)).toBe(false)
  rollout(directory, ordinary.sessions.chat)
  // Discovery is fenced while the circuit is latched or detection is off; an operator reset keeps the recovery receipts.
  configureWorkflowIncidents(db.$client, fixture.host, { enabled: true, nativeSources: true, resetCircuit: true }, 2)
  await discoverNativeIncidentEnds(db.$client, [directory], fixture.host, 0)
  const rows = db.$client.prepare('SELECT body FROM workflow_incident_ends WHERE host=?').all(fixture.host) as Array<{ body: string }>
  expect(rows.map(row => JSON.parse(row.body).end.sessionId)).toEqual([ordinary.sessions.chat])
  expect(db.$client.prepare('SELECT count(*) n FROM workflow_incident_recovery_sessions WHERE task_id=?').get(fixture.taskId)).toEqual({ n: 3 })
})

