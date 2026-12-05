// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initDb, getDb } from '@atelier-main/db'
import { projects, tasks, conversations, chatTurns, taskStageRecords } from '@atelier-main/db/schema'
import { insertTaskRow } from '@atelier-main/task-persistence'
import { deleteTaskWithChats } from '@atelier-main/work-deletion'
import { configureWorkflowIncidents, tripWorkflowCircuit, workflowSafety } from '@atelier-main/workflow-incident-policy'
import { circuitTrips, isIncidentSession, readAssessment, recordCircuitTrip, saveIncidentState } from '@atelier-main/workflow-incident-store'
import { reconcileCircuitTasks } from '@atelier-main/workflow-incident-recovery'
import { discoverAtelierIncidentEnds } from './detector'
import { eq } from 'drizzle-orm'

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

it('excludes recovery task chats and stages, including failures without a CLI session', () => {
  const db = getDb().$client
  tripWorkflowCircuit(db, host, 'classifier_request_budget', 1000)
  const [id] = reconcileCircuitTasks(db, host, create)
  const conversationId = crypto.randomUUID(), turnId = crypto.randomUUID(), stageId = crypto.randomUUID()
  getDb().insert(conversations).values({ id: conversationId, taskId: id, sessionOwner: `${host}:local`, createdAt: 1, updatedAt: 1 }).run()
  getDb().insert(chatTurns).values({ id: turnId, conversationId, runtime: 'codex', sessionId: 'recovery-session', draftMessageId: 'draft', startedAt: 2000, completedAt: 3000 }).run()
  getDb().insert(taskStageRecords).values({ id: stageId, taskId: id, nodeId: 'node', status: 'failed', createdAt: 2000, completedAt: 3000, error: '429 provider failure' }).run()
  expect(isIncidentSession(db, 'recovery-session')).toBe(true)
  discoverAtelierIncidentEnds(db, host, 0)
  expect(readAssessment(db, `atelier-chat:${host}:${turnId}`)?.status).toBe('excluded')
  expect(readAssessment(db, `atelier-stage:${host}:${stageId}`)?.status).toBe('excluded')
  expect(db.prepare("SELECT count(*) n FROM workflow_incident_ends WHERE host=? AND status='pending'").get(host)).toEqual({ n: 0 })
  // Receipt identity still excludes completed repair work after manual task deletion.
  getDb().delete(tasks).where(eq(tasks.id, id)).run()
  expect(isIncidentSession(db, 'recovery-session')).toBe(true)
})

