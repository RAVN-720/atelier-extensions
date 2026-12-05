// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { workflowIncidentHost } from '@atelier-main/workflow-incident-host'
import { configureWorkflowIncidents } from '@atelier-main/workflow-incident-policy'
import { incidentState, enqueueIncidentEnd, readAssessment, listIncidents } from '@atelier-main/workflow-incident-store'
import { createDetector } from '../src/detector'

let db: Database.Database, root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'atelier-incident-detector-')))
  mkdirSync(join(root, 'sessions'))
  db = migratedMemoryDb()
})
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }) })

const detector = () => createDetector({ ...workflowIncidentHost, database: () => db, hostname: () => 'host', dataPath: () => root,
  nativeSessionRoots: () => [join(root, 'sessions')] })

it('skips native discovery by default but keeps coverage fresh; nativeSources turns it on', async () => {
  configureWorkflowIncidents(db, 'host', { enabled: true }, 0)
  const { detect } = detector()
  await detect()
  expect(incidentState(db, 'coverage:host')).toMatchObject({ native: false, processed: 0, issues: [] })
  configureWorkflowIncidents(db, 'host', { enabled: true, nativeSources: true }, 0)
  await detect()
  expect(incidentState(db, 'coverage:host')).toMatchObject({ native: true, checkedAt: expect.any(Number) })
})

it('does not continue discovery after its feature is disposed', async () => {
  configureWorkflowIncidents(db, 'host', { enabled: true }, 0)
  const value = detector()
  value.stop()
  await value.detect()
  expect(incidentState(db, 'coverage:host')).toBeNull()
})

it.each(['resolved', 'rejected'] as const)('fences an in-flight %s verdict on disposal and admits only one concurrent pass', async outcome => {
  configureWorkflowIncidents(db, 'host', { enabled: true }, 0)
  enqueueIncidentEnd(db, { id: 'pending', host: 'host', source: 'atelier-stage', sessionId: null, turnId: 'turn',
    endedAt: Date.now(), outcome: 'failed', locator: 'retained', evidence: 'Current toolchain failure', incomplete: false })
  let resolve!: (value: Record<string, string>) => void, reject!: (error: Error) => void
  const decide = vi.fn(() => new Promise<Record<string, string>>((done, fail) => { resolve = done; reject = fail }))
  const value = createDetector({ ...workflowIncidentHost, database: () => db, hostname: () => 'host', dataPath: () => root, decide })
  const pending = value.detect()
  await value.detect()
  expect(decide).toHaveBeenCalledTimes(1)
  value.stop()
  if (outcome === 'resolved') resolve({ verdict: 'workflow', existing: 'new' })
  else reject(new Error('late provider failure'))
  await pending
  expect(readAssessment(db, 'pending')?.status).toBe('pending')
  expect(listIncidents(db, 'host')).toEqual([])
  await value.detect()
  expect(decide).toHaveBeenCalledTimes(1)
})
