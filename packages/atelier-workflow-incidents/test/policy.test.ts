// @vitest-environment node
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureWorkflowIncidents, workflowSafety, reserveWorkflowDispatch } from '@atelier-main/workflow-incident-policy'
import { enqueueIncidentEnd, listIncidents, readAssessment, saveIncident, circuitTrips } from '@atelier-main/workflow-incident-store'
import type { IncidentEnd } from '@atelier-main/workflow-incident-types'
import { assessNextIncident, consumeIncidentEvent, newIncidentCursor } from './detector'

let db: Database.Database, root: string
const end: IncidentEnd = { id: 'end', host: 'host', source: 'codex', sessionId: 'session', turnId: 'turn', endedAt: 1000,
  outcome: 'task_complete', locator: '/source', evidence: 'Current toolchain failure.', incomplete: false }
beforeEach(() => {
  db = migratedMemoryDb()
  root = mkdtempSync(join(tmpdir(), 'incident-safety-'))
  // The fixture is a native Codex end, judged only with native sources on.
  configureWorkflowIncidents(db, 'host', { enabled: true, nativeSources: true }, 0)
})
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }) })

it('latches classifier 429 after one request, retains it across re-enable and does not dispatch', async () => {
  enqueueIncidentEnd(db, end)
  const judge = vi.fn().mockRejectedValue(new Error('Jev API 回應失敗（429）'))
  await assessNextIncident(db, 'host', 1000, judge)
  configureWorkflowIncidents(db, 'host', { enabled: false }, 1001)
  configureWorkflowIncidents(db, 'host', { enabled: true }, 1002)
  enqueueIncidentEnd(db, { ...end, id: 'new', endedAt: 1003 })
  await assessNextIncident(db, 'host', 90000, judge)
  expect(judge).toHaveBeenCalledTimes(1)
  expect(workflowSafety(db, 'host').circuit?.reason).toBe('provider_rate_limit')
  expect(reserveWorkflowDispatch(db, 'host', 90000)).toBe(false)
  expect(listIncidents(db, 'host')).toEqual([])
})

it('source runtime 429 trips without any classifier request or repair', async () => {
  enqueueIncidentEnd(db, { ...end, providerRateLimited: true })
  const judge = vi.fn()
  await assessNextIncident(db, 'host', 1000, judge)
  expect(judge).not.toHaveBeenCalled()
  expect(workflowSafety(db, 'host').circuit?.reason).toBe('source_provider_rate_limit')
})

it('fences disable/re-enable during a successful classification', async () => {
  enqueueIncidentEnd(db, end)
  let resolve!: (value: { verdict: 'workflow' }) => void
  const pending = assessNextIncident(db, 'host', 1000, () => new Promise(done => { resolve = done }))
  configureWorkflowIncidents(db, 'host', { enabled: false }, 1001)
  configureWorkflowIncidents(db, 'host', { enabled: true }, 1002)
  resolve({ verdict: 'workflow' }); await pending
  expect(listIncidents(db, 'host')).toEqual([])
  expect(readAssessment(db, end.id)?.status).toBe('excluded')
})

it('excludes a stale completion inserted by discovery after activation changed', async () => {
  configureWorkflowIncidents(db, 'host', { enabled: false }, 2000)
  configureWorkflowIncidents(db, 'host', { enabled: true, excludedSessionIds: ['monitor'] }, 3000)
  enqueueIncidentEnd(db, end)
  enqueueIncidentEnd(db, { ...end, id: 'monitor-end', sessionId: 'monitor', endedAt: 4000 })
  const judge = vi.fn()
  await assessNextIncident(db, 'host', 5000, judge)
  await assessNextIncident(db, 'host', 6000, judge)
  expect(judge).not.toHaveBeenCalled()
  expect(readAssessment(db, end.id)?.status).toBe('excluded')
  expect(readAssessment(db, 'monitor-end')?.status).toBe('excluded')
})

it('three non-429 errors halt the queue and cap unresolved incidents', async () => {
  const judge = vi.fn().mockRejectedValue(new Error('network unavailable'))
  for (let n = 0; n < 4; n++) {
    enqueueIncidentEnd(db, { ...end, id: `end-${n}` })
    await assessNextIncident(db, 'host', 1000 + n * 31000, judge)
  }
  expect(judge).toHaveBeenCalledTimes(3)
  expect(workflowSafety(db, 'host').circuit?.reason).toBe('classifier_error_budget')
})

it('two legacy attention incidents no longer block a positive verdict: it becomes a signal and the circuit stays closed', async () => {
  for (const id of ['legacy-1', 'legacy-2']) saveIncident(db, { id, host: 'host', kind: 'workflow', sourceId: id, summary: 'Old repair',
    conversationId: id, status: 'attention', createdAt: 10, updatedAt: 10, error: 'Repair blocked' })
  for (let n = 0; n < 3; n++) {
    enqueueIncidentEnd(db, { ...end, id: `distinct-${n}` })
    await assessNextIncident(db, 'host', 1000 + n * 31000, async () => ({ verdict: 'workflow' }))
  }
  expect(workflowSafety(db, 'host').circuit).toBeNull()
  expect(listIncidents(db, 'host').filter(i => i.status === 'signal').map(i => i.sourceId).sort()).toEqual(['distinct-0', 'distinct-1', 'distinct-2'])
  expect(reserveWorkflowDispatch(db, 'host', 100000)).toBe(true) // nothing consumed the repair budget
})

it.each([
  { type: 'error', message: 'Unexpected status 429 Too Many Requests' },
  { type: 'event_msg', payload: { type: 'error', error: { message: '429 rate limited' } } }
])('retains structured native provider error until terminal: %j', error => {
  const cursor = newIncidentCursor('id'), context = { host: 'host', path: '/source', since: 0 }
  consumeIncidentEvent(cursor, { type: 'session_meta', payload: { id: 'original' } }, context)
  consumeIncidentEvent(cursor, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn' } }, context)
  consumeIncidentEvent(cursor, error, context)
  const result = consumeIncidentEvent(cursor, { type: 'event_msg', timestamp: '2026-10-27T00:00:00Z', payload: { type: 'task_complete', turn_id: 'turn' } }, context)
  expect(result?.providerRateLimited).toBe(true)
})

it('explicitly acknowledges only reviewed source errors and retains a durable receipt without a model call', async () => {
  enqueueIncidentEnd(db, { ...end, providerRateLimited: true })
  enqueueIncidentEnd(db, { ...end, id: 'reviewed-too', endedAt: 1100, providerRateLimited: true })
  const judge = vi.fn()
  await assessNextIncident(db, 'host', 2000, judge)
  const trip = circuitTrips(db, 'host')[0]
  expect(JSON.parse(trip.evidence)).toMatchObject({ sourceEndId: end.id, sourceEndedAt: end.endedAt, sourceLocator: end.locator })
  configureWorkflowIncidents(db, 'host', { enabled: true, resetCircuit: true, expectedCircuitAt: 2000, acknowledgeSourceEndIds: [end.id, 'reviewed-too'] }, 3000)
  expect(readAssessment(db, end.id)).toMatchObject({ status: 'excluded', attempts: 0, end: { providerRateLimited: true, evidence: end.evidence },
    sourceRateLimitAcknowledgement: { trippedAt: 2000, acknowledgedAt: 3000 } })
  expect(await assessNextIncident(db, 'host', 4000, judge)).toBe(false)
  expect(judge).not.toHaveBeenCalled()
  expect(workflowSafety(db, 'host', 4000)).toMatchObject({ circuit: null, requests: [], dispatches: [] })
  expect(circuitTrips(db, 'host')[0]).toEqual(trip)
  await db.backup(join(root, 'restart.db'))
  db.close(); db = new Database(join(root, 'restart.db'))
  // Rediscovery/restart cannot overwrite the durable excluded end.
  expect(enqueueIncidentEnd(db, { ...end, providerRateLimited: true })).toBe(false)
  expect(readAssessment(db, end.id)?.status).toBe('excluded')
  // A late-discovered error from before reset but after the trip still latches.
  enqueueIncidentEnd(db, { ...end, id: 'new-error', endedAt: 2500, providerRateLimited: true })
  await assessNextIncident(db, 'host', 5000, judge)
  expect(workflowSafety(db, 'host').circuit).toEqual({ at: 5000, reason: 'source_provider_rate_limit' })
  expect(judge).not.toHaveBeenCalled()
})

it.each([
  { reset: 'a generic reset', acknowledged: [] as string[] },
  { reset: 'an acknowledgement that does not list it', acknowledged: [end.id] }
])('re-latches on an unacknowledged source error after $reset', async ({ acknowledged }) => {
  enqueueIncidentEnd(db, { ...end, providerRateLimited: true })
  enqueueIncidentEnd(db, { ...end, id: 'unreviewed', endedAt: 1100, providerRateLimited: true })
  await assessNextIncident(db, 'host', 2000, vi.fn())
  configureWorkflowIncidents(db, 'host', { enabled: true, resetCircuit: true,
    ...(acknowledged.length ? { expectedCircuitAt: 2000, acknowledgeSourceEndIds: acknowledged } : {}) }, 3000)
  await assessNextIncident(db, 'host', 4000, vi.fn())
  expect(workflowSafety(db, 'host').circuit).toEqual({ at: 4000, reason: 'source_provider_rate_limit' })
})

