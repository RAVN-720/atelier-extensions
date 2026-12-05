// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { migrateWorkflowIncidents } from '@atelier-main/db/workflow-incidents'
import { redactIncidentText } from '@atelier-main/workflow-incident-evidence'
import { saveIncident } from '@atelier-main/workflow-incident-store'
import { configureWorkflowIncidents } from '@atelier-main/workflow-incident-policy'
import { judgeIncident } from '../src/judge'
import { parseIncidentResolution } from '@atelier-main/workflow-incident-resolution'
import { prepareIncidentHandoff, reportedIncidentError } from '@atelier-main/workflow-incident-handoff'
import type { IncidentEnd, WorkflowIncident } from '@atelier-main/workflow-incident-types'

let db: Database.Database, directory: string
const end: IncidentEnd = { id: 'end-1', host: 'host', source: 'codex', sessionId: 'session', turnId: 'turn', endedAt: 2000,
  outcome: 'task_complete', locator: '/source.jsonl', evidence: 'The build could not start because its toolchain is missing.', incomplete: false }
beforeEach(() => {
  // Discovery canonicalizes roots; cursor keys and the helper cwd use that same
  // path on macOS, where /var is an alias of /private/var.
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'atelier-incident-')))
  vi.stubEnv('ATELIER_DATA', directory)
  db = new Database(':memory:'); migrateWorkflowIncidents(db)
  // These fixtures are native Codex ends, judged only with native sources on.
  configureWorkflowIncidents(db, 'host', { enabled: true, nativeSources: true }, 0)
  db.exec('CREATE TABLE chat_turns (session_id TEXT,conversation_id TEXT); CREATE TABLE task_stage_records (session_id TEXT);')
})
afterEach(() => { db.close(); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }) })

const event = (type: string, payload: object, timestamp = '2026-10-26T04:00:00Z') => ({ type, payload, timestamp })
const start = event('event_msg', { type: 'task_started', turn_id: 'turn' })
const ends = () => db.prepare('SELECT count(*) n FROM workflow_incident_ends').get()

it('asks Jev to judge all outcomes semantically and rejects invalid choices', async () => {
  const decide = vi.fn().mockResolvedValue({ verdict: 'none', existing: 'new' })
  await judgeIncident({ ...end, outcome: 'user-interrupted', evidence: 'The user stopped an otherwise healthy execution.' }, [], decide)
  expect(decide.mock.calls[0][0].questions.verdict.criteria).toHaveProperty('workflow')
  expect(decide.mock.calls[0][0].questions).not.toHaveProperty('ask')
  decide.mockResolvedValue({ verdict: 'environment', existing: 'i99' })
  await expect(judgeIncident(end, [], decide)).rejects.toThrow('Invalid incident match')
})

it('asks whether a question to the user was avoidable only for ends that stopped to ask', async () => {
  const decide = vi.fn().mockResolvedValue({ verdict: 'none', existing: 'new', ask: 'avoidable_wrong_workflow' })
  const asked = { ...end, outcome: 'awaiting_user' }
  await expect(judgeIncident(asked, [], decide)).resolves.toEqual({ verdict: 'none', existingId: undefined, ask: 'avoidable_wrong_workflow' })
  expect(Object.keys(decide.mock.calls[0][0].questions.ask.criteria)).toEqual(['avoidable_wrong_workflow', 'avoidable_missing_context',
    'avoidable_repeat', 'legitimate_decision', 'credential_or_permission', 'unsure'])
  decide.mockResolvedValue({ verdict: 'none', existing: 'new', ask: 'whatever' })
  await expect(judgeIncident(asked, [], decide)).rejects.toThrow('Invalid ask class')
})

const chatEnd: IncidentEnd = { id: 'source', host: 'host', source: 'atelier-chat', sessionId: 'session', turnId: 'turn', endedAt: 1,
  outcome: 'settled', locator: 'chat.history conversationId=original', evidence: '', incomplete: false }
const repair: WorkflowIncident = { id: 'incident', host: 'host', kind: 'environment', sourceId: 'source', summary: 'unused',
  conversationId: 'repair', status: 'queued', createdAt: 1, updatedAt: 1 }
