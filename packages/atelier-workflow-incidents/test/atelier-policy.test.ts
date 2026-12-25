// @vitest-environment node
import { beforeEach, afterEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureWorkflowIncidents, workflowSafety, reserveWorkflowRequest, reserveWorkflowDispatch, mayCreateWorkflowIncident, workflowSettings, tripWorkflowCircuit, type ConfigureIncidentsInput } from '@atelier-main/workflow-incident-policy'
import { enqueueIncidentEnd, listIncidents, readAssessment, saveIncident, incidentState, circuitTrips } from '@atelier-main/workflow-incident-store'
import { watchWorkflowRepairs } from '@atelier-main/workflow-incident-watch'
import { discoverAtelierIncidentEnds } from './detector'
import { redactIncidentText } from '@atelier-main/workflow-incident-evidence'
import type { IncidentEnd } from '@atelier-main/workflow-incident-types'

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

function chatFixture(internal = false) {
  db.close(); db = migratedMemoryDb()
  configureWorkflowIncidents(db, 'host', { enabled: true }, 0)
  db.prepare("INSERT INTO conversations (id,title,session_owner,created_at,updated_at) VALUES ('conv','Chat','host:local',1,1)").run()
  db.prepare(`INSERT INTO chat_turns (id,conversation_id,runtime,session_id,user_message_id,draft_message_id,started_at,completed_at,internal)
    VALUES ('turn','conv','codex','session','current-user','result',2000,3000,?)`).run(internal ? 1 : 0)
  const insert = db.prepare('INSERT INTO messages (id,role,content,created_at,conversation_id) VALUES (?,?,?,?,?)')
  insert.run('old', 'assistant', 'Old failure already repaired.', 1000, 'conv')
  insert.run('current-user', 'user', 'Check the now healthy build.', 1999, 'conv')
  insert.run('result', 'assistant', 'Current build passed.', 2900, 'conv')
}

it.each([
  { internal: false, prompt: 'user: Check the now healthy build', not: 'automated prompt' },
  { internal: true, prompt: /automated prompt \(.*not the user\): Check the now healthy build/, not: 'user: Check the now healthy build' }
])('separates prior chat history from the current turn and labels its prompt (automated: $internal)', ({ internal, prompt, not }) => {
  chatFixture(internal)
  discoverAtelierIncidentEnds(db, 'host', 0)
  const row = readAssessment(db, 'atelier-chat:host:turn')!
  const current = row.end.evidence.split('Current execution (2000..3000):')[1]
  expect(row).toMatchObject({ status: 'pending', end: { outcome: 'settled' } })
  expect(current).toMatch(prompt)
  expect(current).toContain('Current build passed')
  expect(current).not.toContain('Old failure')
  expect(row.end.evidence).not.toContain(not)
})

it('marks a chat turn that ended on an open question as awaiting_user and carries the question', () => {
  chatFixture()
  db.prepare(`INSERT INTO agent_interactions (id,request_key,scope_kind,scope_id,scope_version,conversation_id,title,description,html,status,created_at,updated_at)
    VALUES ('q','chat-turn:conv:turn:pick-repo','chat-turn','conv','turn','conv','Which repository?','Atelier or Shop? password=hidden-value','<form></form>','pending',2500,2500)`).run()
  db.prepare(`INSERT INTO agent_interactions (id,request_key,scope_kind,scope_id,scope_version,conversation_id,title,html,status,created_at,updated_at,answered_at)
    VALUES ('old-q','chat-turn:conv:older:x','chat-turn','conv','older','conv','Earlier question','<form></form>','answered',100,100,200)`).run()
  discoverAtelierIncidentEnds(db, 'host', 0)
  const end = readAssessment(db, 'atelier-chat:host:turn')!.end
  expect(end.outcome).toBe('awaiting_user')
  expect(end.evidence).toContain('Which repository?')
  expect(end.evidence).toContain('Atelier or Shop?')
  expect(end.evidence).not.toContain('Earlier question')
  expect(end.evidence).not.toContain('hidden-value')
})

it('gives system conversations and explicitly excluded sessions one excluded receipt and never reselects them', () => {
  chatFixture()
  db.prepare("INSERT INTO conversations (id,title,session_owner,created_at,updated_at) VALUES ('owner','Atelier Owner','host:local',1,1)").run()
  db.prepare("INSERT INTO owner_conversations (conversation_id, created_at) VALUES ('owner', 1)").run()
  db.prepare(`INSERT INTO chat_turns (id,conversation_id,runtime,session_id,draft_message_id,started_at,completed_at)
    VALUES ('owner-turn','owner','codex','owner-session','d1',2000,3000)`).run()
  db.prepare(`INSERT INTO chat_turns (id,conversation_id,runtime,session_id,draft_message_id,started_at,completed_at)
    VALUES ('monitor-turn','conv','codex','monitor','d2',3100,3200)`).run()
  configureWorkflowIncidents(db, 'host', { enabled: true, excludedSessionIds: ['monitor'] }, 10)
  expect(discoverAtelierIncidentEnds(db, 'host', 0)).toBe(1)
  expect(readAssessment(db, 'atelier-chat:host:owner-turn')).toMatchObject({ status: 'excluded', error: expect.stringContaining('System conversation') })
  expect(readAssessment(db, 'atelier-chat:host:monitor-turn')).toMatchObject({ status: 'excluded', error: 'Explicitly excluded session' })
  expect(discoverAtelierIncidentEnds(db, 'host', 0)).toBe(0)
  expect(db.prepare('SELECT count(*) n FROM workflow_incident_ends').get()).toEqual({ n: 3 })
})

it('excludes loop owners\' resident chats and dispatched tasks but still judges a task an owner only linked', () => {
  chatFixture()
  db.prepare("INSERT INTO owners (id,handle,name,conversation_id,kind,created_at,updated_at) VALUES ('o','o','O','resident','loop',1,1)").run()
  db.prepare("INSERT INTO owner_past_conversations (owner_id, conversation_id, retired_at) VALUES ('o','retired',1)").run()
  db.prepare("INSERT INTO owner_loop_tasks VALUES ('o','dispatched','dispatch',1), ('o','linked','link',1)").run()
  for (const [id, task] of [['resident', null], ['retired', null], ['dispatched-chat', 'dispatched'], ['linked-chat', 'linked']] as const) {
    db.prepare("INSERT INTO conversations (id,task_id,title,session_owner,created_at,updated_at) VALUES (?,?,'Chat','host:local',1,1)").run(id, task)
    db.prepare(`INSERT INTO chat_turns (id,conversation_id,runtime,session_id,draft_message_id,started_at,completed_at)
      VALUES (?,?,'claude',?,'d',2000,3000)`).run(`${id}-turn`, id, `${id}-session`)
  }
  discoverAtelierIncidentEnds(db, 'host', 0)
  for (const id of ['resident', 'retired']) expect(readAssessment(db, `atelier-chat:host:${id}-turn`)).toMatchObject({ status: 'excluded', error: expect.stringContaining('System conversation') })
  expect(readAssessment(db, 'atelier-chat:host:dispatched-chat-turn')).toMatchObject({ status: 'excluded', error: expect.stringContaining('Task started by an owner') })
  expect(readAssessment(db, 'atelier-chat:host:linked-chat-turn')?.status).not.toBe('excluded')
  expect(readAssessment(db, 'atelier-chat:host:turn')?.status).not.toBe('excluded')
})


it('preserves chronological UTF-16 tails across the earlier and current chat windows', () => {
  chatFixture()
  const insert = db.prepare("INSERT INTO messages (id,role,content,created_at,conversation_id) VALUES (?, 'assistant', ?, ?, 'conv')")
  insert.run('past', '前'.repeat(9200), 1100)
  insert.run('work1', 'a'.repeat(12000), 2100)
  insert.run('work2', '🚀'.repeat(6800), 2200)
  discoverAtelierIncidentEnds(db, 'host', 0)
  const end = readAssessment(db, 'atelier-chat:host:turn')!.end
  expect(end.incomplete).toBe(true)
  // The host may additionally clip redacted evidence. Compare to its normal redaction.
  const current = ['assistant: ' + 'a'.repeat(12000), 'assistant: ' + '🚀'.repeat(6800), 'assistant: Current build passed.'].join('\n')
  expect(end.evidence).toBe(redactIncidentText('Earlier context (reference only, not current failure):\n' + '前'.repeat(8000)
    + '\nCurrent execution (2000..3000):\n' + current.slice(-24000)))
})

it('keeps the newest tied messages with exact rowids and counts truncated history', () => {
  chatFixture()
  db.prepare('DELETE FROM messages').run()
  const insert = db.prepare("INSERT INTO messages (rowid,id,role,content,created_at,conversation_id) VALUES (?, ?, 'assistant', ?, 2500, 'conv')")
  for (let i = 0; i < 32; i++) insert.run(9007199254740992n + BigInt(i), 'message-' + i, String(i) + '-'.repeat(11997))
  discoverAtelierIncidentEnds(db, 'host', 0)
  const end = readAssessment(db, 'atelier-chat:host:turn')!.end
  expect(end.incomplete).toBe(true)
  const execution = ['30', '31'].map(value => 'assistant: ' + value + '-'.repeat(11997)).join('\n').slice(-24000)
  expect(end.evidence).toBe('Earlier context (reference only, not current failure):\n\nCurrent execution (2000..3000):\n' + execution)
})
