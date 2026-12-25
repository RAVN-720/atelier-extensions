// @vitest-environment node
import { setIncidentMode } from '@atelier-main/environment-incident-policy'
import { resolveIncident } from '@atelier-main/environment-incident-resolution'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, hostname } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { initDb, getDb } from '@atelier-main/db'
import { insertTaskRow } from '@atelier-main/task-persistence'
import { createOneOffWorkflowForTask } from '@atelier-main/one-off-workflow'
import { collectEnvironmentObservations, createIncidentTask } from '../src/index'
import { enqueueObservation, incidentBlocked, incidentLinks, pendingObservation } from '@atelier-main/environment-incident-store'
import { decideIncident } from '../src/environment-incident-decision'
import { environmentIncidentHost } from '@atelier-main/environment-incident-runtime'
import { getTaskWorkflowState } from '@atelier-main/workflow-read-model'
import { completeHumanStage, pump, resumeWorkSession } from '@atelier-main/ticket-engine'
import { deleteTaskWithChats } from '@atelier-main/work-deletion'
import { tasks, taskNodeVisits, conversations, chatTurns, workflowNodes } from '@atelier-main/db/schema'
import { eq } from 'drizzle-orm'
const runner = vi.hoisted(() => vi.fn(() => { throw new Error('Unexpected stage dispatch in observer fixture') }))
vi.mock('@atelier-main/stage-runner', async original => ({ ...await original<typeof import('@atelier-main/stage-runner')>(), spawnStageRun: runner }))
vi.mock('@atelier-main/budget', async original => ({ ...await original<typeof import('@atelier-main/budget')>(), getBudgetSnapshot: vi.fn(async () => null) }))
afterEach(() => { expect(runner).not.toHaveBeenCalled() })
const openRepair = (evidence: Parameters<typeof createIncidentTask>[1]) => createIncidentTask(environmentIncidentHost, evidence)
const dir = mkdtempSync(join(tmpdir(), 'atelier-environment-')), previous = process.env.ATELIER_DATA
beforeAll(() => { process.env.ATELIER_DATA = dir; initDb(); setIncidentMode(getDb().$client, 'active') })
afterAll(() => { if (previous === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = previous; rmSync(dir, { recursive: true, force: true }) })
it('collects live transcript errors once, creates a real task/workflow and projects an unbound step', async () => {
  const db = getDb(), now = Date.now(), task = insertTaskRow({ title: 'Source task', priority: 'none' })
  db.insert(conversations).values({ id: 'chat', taskId: task.id, title: 'Source', railTurnId: 'turn', railState: 'running', createdAt: now, updatedAt: now }).run()
  db.insert(chatTurns).values({ id: 'turn', conversationId: 'chat', runtime: 'codex', draftMessageId: 'draft', startedAt: now }).run()
  mkdirSync(join(dir, 'chat-runs'), { recursive: true })
  writeFileSync(join(dir, 'chat-runs/turn.out'), JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', exit_code: 75, aggregated_output: 'RESOURCE BLOCKED: memory pressure too high', command: 'guard check' } }) + '\n')
  collectEnvironmentObservations(environmentIncidentHost); collectEnvironmentObservations(environmentIncidentHost)
  const observation = pendingObservation(db.$client)!
  expect(observation).toMatchObject({ taskId: task.id, stepId: `task:${task.id}`, message: 'RESOURCE BLOCKED: memory pressure too high' })
  const decide = vi.fn().mockResolvedValueOnce({ incident: 'environmental' }).mockResolvedValueOnce({ match: 'new' })
  await decideIncident(db.$client, observation, openRepair, { ...environmentIncidentHost, decide })
  expect(pendingObservation(db.$client)).toBeUndefined()
  const state = getTaskWorkflowState(task.id)!
  expect(state).toMatchObject({ running: false, standaloneStep: { id: `task:${task.id}`, state: 'blocked' } })
  const incident = state.incidents![0], repair = db.select().from(tasks).where(eq(tasks.id, incident.taskId)).get()!
  expect(repair).toMatchObject({ status: 'in_progress', priority: 'high', incidentHandling: true })
  const repairStage = db.select().from(workflowNodes).where(eq(workflowNodes.workflowId, repair.workflowId!)).all().find(node => node.kind === 'stage')
  expect(repairStage).toMatchObject({ assigneeType: 'codex', model: null })
  expect(repair.workflowId).toBeTruthy(); expect(repair.id).not.toBe(task.id)
  expect(() => deleteTaskWithChats(repair.id)).toThrow('環境事件仍阻塞')
  db.update(tasks).set({ status: 'done' }).where(eq(tasks.id, repair.id)).run()
  resolveIncident(db.$client, { id: incidentLinks(db.$client, task.id)[0].id, kind: 'recovered', verification: 'Fresh successful operation verified for this test scope', verifiedAt: Date.now() })
  expect(getTaskWorkflowState(task.id)?.standaloneStep?.state).toBe('running')
  expect(() => deleteTaskWithChats(repair.id)).not.toThrow()
})
it('blocks exact-visit human completion and normal pumping, then permits completion after resolution', async () => {
  const db = getDb(), task = insertTaskRow({ title: 'Workflow source', priority: 'none' })
  createOneOffWorkflowForTask({ taskId: task.id, silent: true, stages: [{ name: 'Check', assigneeType: 'human', goal: 'Verify' }] })
  pump(task.id)
  const visit = db.select().from(taskNodeVisits).where(eq(taskNodeVisits.taskId, task.id)).all().find(v => v.status === 'active')!
  const o = { id: 'human-incident', taskId: task.id, stepId: `visit:${visit.id}`, visitId: visit.id, nodeId: visit.nodeId, host: hostname(), message: 'ENOSPC: no space left on device', createdAt: Date.now(), context: { version: 1 as const, sourceId: 'test', kind: 'command' as const, command: 'npm run build', cwd: '/work', runtime: 'codex', exitCode: 1, observedAt: Date.now(), sourceStartedAt: Date.now(), executionId: null, recovered: false } }
  enqueueObservation(db.$client, o)
  await decideIncident(db.$client, o, openRepair, { ...environmentIncidentHost, decide: vi.fn().mockResolvedValueOnce({ incident: 'environmental' }).mockResolvedValueOnce({ match: 'new' }) })
  pump(task.id)
  expect(getTaskWorkflowState(task.id)?.activeStages[0]).toMatchObject({ visitId: visit.id, state: 'blocked' })
  expect(completeHumanStage(task.id, undefined, undefined, undefined, visit.id)).toMatchObject({ ok: false })
  expect(incidentBlocked(db.$client, task.id, visit.id)).toBe(true)
  expect(() => resumeWorkSession({ taskId: task.id, visitId: visit.id, recordId: 'paused' })).toThrow('環境事件尚未解除')
  const repairId = incidentLinks(db.$client, task.id)[0].taskId
  db.update(tasks).set({ status: 'done' }).where(eq(tasks.id, repairId)).run(); resolveIncident(db.$client, { id: incidentLinks(db.$client, task.id)[0].id, kind: 'recovered', verification: 'Fresh successful operation verified for this test scope', verifiedAt: Date.now() })
  expect(completeHumanStage(task.id, undefined, undefined, undefined, visit.id)).toMatchObject({ ok: true })
})

it('ignores successful diagnostics and cooperative resource waits but still captures actual failures', () => {
  const db = getDb(), now = Date.now(), task = insertTaskRow({ title: 'Evidence filtering', priority: 'none' })
  db.insert(conversations).values({ id: 'filter-chat', taskId: task.id, title: 'Filtering', createdAt: now, updatedAt: now }).run()
  db.insert(chatTurns).values({ id: 'filter-turn', conversationId: 'filter-chat', runtime: 'codex', draftMessageId: 'filter-draft', startedAt: now }).run()
  const command = (exit_code: number, aggregated_output: string) => ({ type: 'item.completed', item: { type: 'command_execution', exit_code, aggregated_output, command: 'diagnostic' } })
  writeFileSync(join(dir, 'chat-runs/filter-turn.out'), [
    command(0, 'outputs/fixture.html\nAnother active test process. memory pressure normal, no error.'),
    command(75, 'RESOURCE BLOCKED: Another task holds desktop.lock; wait, do not bypass.'),
    { type: 'item.completed', item: { type: 'agent_message', text: 'RESOURCE BLOCKED: Another task holds simulator.lock; wait, do not bypass.' } },
    command(1, 'ENOSPC: no space left on device'),
    command(1, 'RESOURCE BLOCKED: Another task holds desktop.lock; wait, do not bypass.\nENOSPC: no space left on device')
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  collectEnvironmentObservations(environmentIncidentHost)
  const observations = db.$client.prepare('SELECT message FROM environment_observations WHERE task_id=?').all(task.id)
  expect(observations).toEqual([
    { message: 'ENOSPC: no space left on device' },
    { message: 'RESOURCE BLOCKED: Another task holds desktop.lock; wait, do not bypass.\nENOSPC: no space left on device' }
  ])
})
it('supports explicit incident lookup and dismissal', async () => {
  const { environmentIncidentHandlers } = await import('@atelier-main/environment-incident-handlers')
  const { taskHandlers } = await import('@atelier-main/task-handlers')
  const db = getDb(), task = insertTaskRow({ title: 'Dismissal source', priority: 'none' })
  const o = { id: 'dismissal', taskId: task.id, stepId: `task:${task.id}`, visitId: null, nodeId: null, host: hostname(),
    message: 'ENOSPC: no space left on device', createdAt: Date.now(),
    context: { version: 1 as const, sourceId: 'fixture', kind: 'command' as const, command: 'npm run build', cwd: '/dismissal-work', runtime: 'codex', exitCode: 1, observedAt: Date.now(), sourceStartedAt: Date.now(), executionId: null, recovered: false } }
  enqueueObservation(db.$client, o)
  await decideIncident(db.$client, o, openRepair, { ...environmentIncidentHost, decide: vi.fn().mockResolvedValueOnce({ incident: 'environmental' }).mockResolvedValueOnce({ match: 'new' }) })
  const incident = incidentLinks(db.$client, task.id)[0]
  expect(environmentIncidentHandlers['incident.get']({ taskId: incident.taskId })).toMatchObject({ id: incident.id })
  expect(() => taskHandlers['task.update']({ id: incident.taskId, status: 'done' })).toThrow('incident.resolve')
  expect(environmentIncidentHandlers['incident.resolve']({ id: incident.id, kind: 'false_positive', verification: 'Verified this was a fixture error, not a current external failure.', verifiedAt: Date.now() })).toEqual({ ok: true })
  taskHandlers['task.update']({ id: incident.taskId, status: 'done' })
  expect(incidentBlocked(db.$client, task.id)).toBe(false)
})

it('reads only unfinished sources and resumes each at its own cursor', () => {
  const db = getDb(), now = Date.now()
  const capture = vi.fn(environmentIncidentHost.readCapture)
  const host = { ...environmentIncidentHost, readCapture: capture }
  for (const suffix of ['closed', 'live']) {
    const task = insertTaskRow({ title: 'Cursor ' + suffix, priority: 'none' })
    const id = 'cursor-' + suffix
    db.insert(conversations).values({ id, taskId: task.id, title: 'Cursor', createdAt: now, updatedAt: now }).run()
    db.insert(chatTurns).values({ id, conversationId: id, runtime: 'codex', draftMessageId: id, startedAt: now }).run()
    db.$client.prepare('INSERT INTO environment_observer_cursors (id,offset,finished) VALUES (?,?,?)')
      .run('chat:' + id, 12, Number(suffix === 'closed'))
    mkdirSync(join(dir, 'chat-runs'), { recursive: true })
    writeFileSync(join(dir, 'chat-runs', id + '.out'), ' '.repeat(11) + '\n')
  }
  collectEnvironmentObservations(host)
  expect(capture.mock.calls.filter(([, id]) => id.startsWith('cursor-')))
    .toEqual([['chat-runs', 'cursor-live', true, 12]])
})
