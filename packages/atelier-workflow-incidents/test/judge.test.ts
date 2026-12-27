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
import { appendEvidence, judgeIncident, estimateTokens, JUDGE_TOKEN_BUDGET } from '../src/assessment'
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

it('keeps every judge request inside the Jev size limit however many large signals are open', async () => {
  const decide = vi.fn().mockResolvedValue({ verdict: 'environment', existing: 'i0', ask: 'legitimate_decision' })
  const signals: WorkflowIncident[] = Array.from({ length: 40 }, (_, n) => ({ id: `signal-${n}`, host: 'host', kind: 'environment',
    sourceId: `source-${n}`, summary: `工作階段證據 ${n} `.repeat(800), error: 'x'.repeat(4000), status: 'open', createdAt: n, updatedAt: n }))
  const evidence = `TASK START ${'任務內容'.repeat(4000)} FINAL OUTCOME`
  await expect(judgeIncident({ ...end, outcome: 'awaiting_user', evidence }, signals, decide))
    .resolves.toMatchObject({ verdict: 'environment', existingId: 'signal-0' })
  const request = decide.mock.calls[0][0]
  expect(estimateTokens(JSON.stringify(request))).toBeLessThanOrEqual(JUDGE_TOKEN_BUDGET)
  expect(request.state.end.evidence).toMatch(/^TASK START[\s\S]*FINAL OUTCOME$/)
  expect(request.state.existingIncidents[0]).toEqual({ id: 'signal-0', sourceId: 'source-0' })
})

const chatEnd: IncidentEnd = { id: 'source', host: 'host', source: 'atelier-chat', sessionId: 'session', turnId: 'turn', endedAt: 1,
  outcome: 'settled', locator: 'chat.history conversationId=original', evidence: '', incomplete: false }
const repair: WorkflowIncident = { id: 'incident', host: 'host', kind: 'environment', sourceId: 'source', summary: 'unused',
  conversationId: 'repair', status: 'queued', createdAt: 1, updatedAt: 1 }

it('estimates UTF-16 windows without treating split surrogates as CJK', () => {
  const samples = ['abc', '雙語🚀', 'a'.repeat(4095) + '🚀日', '測試'.repeat(16000), String.fromCharCode(...Array.from({ length: 65536 }, (_, i) => i))]
  for (const text of samples) {
    const cjk = text.match(/[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g)?.length ?? 0
    expect(estimateTokens(text)).toBe(cjk + Math.ceil((text.length - cjk) / 4))
  }
})

it('retains the exact suffix of redacted evidence even at a split surrogate or newline', () => {
  for (const history of [false, true]) {
    const limit = history ? 8000 : 24000
    for (const prefix of ['', 'first', '前'.repeat(limit)]) {
      for (const length of [0, limit - 2, limit - 1, limit, limit + 1]) {
        const input = '🚀' + 'a'.repeat(length)
        const expected = prefix + '\n' + input
        expect(appendEvidence(prefix, input, history)).toEqual({ value: expected.slice(-limit), clipped: expected.length > limit })
      }
    }
  }
})

it('checks the candidate index and ask before abstaining on ambiguous incident identity', async () => {
  const asked = { ...end, outcome: 'awaiting_user' as const }
  const signals: WorkflowIncident[] = [{ id: 'test', host: 'host', kind: 'environment', sourceId: 'test',
    summary: 'x'.repeat(599) + '🙂', status: 'open', createdAt: 1, updatedAt: 1 }]
  const valid = { verdict: 'workflow', existing: 'i000', ask: 'legitimate_decision' }
  const decide = vi.fn().mockResolvedValue(valid)
  await expect(judgeIncident(asked, signals, decide)).resolves.toEqual({ verdict: 'workflow', existingId: 'test', ask: valid.ask })
  expect(decide.mock.calls[0][0].questions.existing.criteria.i0.summary).toBe('x'.repeat(599) + '\ud83d …[clipped]')
  decide.mockResolvedValue({ ...valid, existing: 'i' + '0'.repeat(8192) })
  await expect(judgeIncident(asked, signals, decide)).resolves.toMatchObject({ existingId: 'test' })
  decide.mockResolvedValue({ ...valid, existing: 'uncertain' })
  await expect(judgeIncident(asked, signals, decide)).resolves.toEqual({ verdict: 'unknown', existingId: undefined, ask: valid.ask })
  decide.mockResolvedValue({ ...valid, existing: 'i1', ask: 'bad' })
  await expect(judgeIncident(asked, signals, decide)).rejects.toThrow('Invalid incident match')
  decide.mockResolvedValue({ ...valid, existing: 'uncertain', ask: 'bad' })
  await expect(judgeIncident(asked, signals, decide)).rejects.toThrow('Invalid ask class')
})
