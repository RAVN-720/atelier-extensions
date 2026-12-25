'use strict'

const assert = require('node:assert/strict')
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { test } = require('node:test')
const { activate, createMatterService, createMatterStore, migrateMatters } = require('..')

const START = Date.parse('2026-11-10T01:00:00.000Z')
const MINIMUM = 15 * 60_000
const MAXIMUM = 7 * 24 * 60 * 60_000
class ValidationError extends Error {}
class AgentInteractionValidationError extends Error {}

function setup(t) {
  const db = new DatabaseSync(':memory:')
  const path = mkdtempSync(join(tmpdir(), 'atelier-matters-'))
  t.after(() => { db.close(); rmSync(path, { recursive: true, force: true }) })
  db.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'folder', description TEXT,
      color TEXT NOT NULL DEFAULT 'terracotta', sort_order INTEGER NOT NULL DEFAULT 0, directory TEXT,
      kind TEXT NOT NULL DEFAULT 'standard', status TEXT NOT NULL DEFAULT 'active', closed_at INTEGER, seen_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'New chat', runtime TEXT NOT NULL DEFAULT 'codex',
      project_id TEXT, rail_state TEXT, rail_turn_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE agent_schedules (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'scheduled', last_conversation_id TEXT, next_run_at INTEGER, next_reason TEXT,
      workflow_id TEXT, project_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE agent_interactions (
      id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, conversation_id TEXT, status TEXT NOT NULL,
      description TEXT, response TEXT, answered_by TEXT, created_at INTEGER NOT NULL
    );
    CREATE TABLE chat_turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, schedule_id TEXT, continuation_of TEXT);
    CREATE TABLE creation_receipt_fixture (request_id TEXT PRIMARY KEY, projection TEXT NOT NULL, accepted TEXT NOT NULL);
  `)
  let now = START, sequence = 0
  const events = [], forms = []
  const database = () => ({
    exec: sql => db.exec(sql),
    prepare: sql => db.prepare(sql),
    transaction(work) {
      db.exec('BEGIN IMMEDIATE')
      try { const result = work(); db.exec('COMMIT'); return result }
      catch (error) { db.exec('ROLLBACK'); throw error }
    }
  })
  const services = {
    database, dataDir: () => path, now: () => now, ValidationError, AgentInteractionValidationError,
    newChatVendor: () => 'claude',
    creation(path, input, projection, mutate, current, announce) {
      assert.equal(path, 'matter.create')
      if (!input?.requestId?.trim() || input.requestId.length > 100) {
        return { ok: false, error: 'A creation request identifier is required', code: 'validation', disposition: 'edit' }
      }
      let value
      try { value = JSON.stringify(projection()) }
      catch (error) {
        if (!(error instanceof ValidationError)) throw error
        return { ok: false, error: error.message, code: 'validation', disposition: 'edit' }
      }
      const prior = db.prepare('SELECT * FROM creation_receipt_fixture WHERE request_id = ?').get(input.requestId)
      if (prior && prior.projection !== value) {
        return { ok: false, error: 'Request already used', code: 'request_conflict', disposition: 'retain' }
      }
      let accepted
      if (prior) accepted = JSON.parse(prior.accepted)
      else {
        accepted = database().transaction(() => {
          const row = mutate()
          db.prepare('INSERT INTO creation_receipt_fixture VALUES (?, ?, ?)').run(input.requestId, value, JSON.stringify(row))
          return row
        })
        announce(accepted)
      }
      return { ok: true, accepted, current: current(accepted) }
    },
    insertSchedule(input) {
      const id = 'schedule-' + ++sequence
      db.prepare(`INSERT INTO agent_schedules (id, title, prompt, next_run_at, next_reason, project_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.title, input.prompt, input.runAt, input.nextReason, input.projectId, now, now)
      return { id }
    },
    updateSchedule({ id, enabled, runAt, nextReason }) {
      db.prepare('UPDATE agent_schedules SET enabled = ?, next_run_at = ?, next_reason = ? WHERE id = ?')
        .run(Number(enabled), runAt, nextReason, id)
    },
    announceScheduleCreated: id => events.push(['schedule', id]),
    createOrGetAgentInteractionResult(input) {
      assert.equal(input.scope.kind, 'chat-turn')
      if (!input.scope.turnId) throw new AgentInteractionValidationError('No active turn')
      const key = input.scope.turnId + ':' + input.key
      const prior = db.prepare(`SELECT id, status, response, created_at AS createdAt FROM agent_interactions
        WHERE request_key = ?`).get(key)
      if (prior) return { row: { ...prior, response: prior.response == null ? null : JSON.parse(prior.response) }, created: false }
      const id = 'interaction-' + ++sequence
      db.prepare('INSERT INTO agent_interactions VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)')
        .run(id, key, input.scope.conversationId, 'pending', input.description, now)
      forms.push(input)
      return { row: { id, status: 'pending', response: null, createdAt: now }, created: true }
    },
    answeredByUser: row => row.answeredBy === null,
    broadcast: (name, payload) => events.push([name, payload])
  }
  const service = createMatterService(services)
  return { service, services, db, path, events, forms, advance: ms => { now += ms }, now: () => now }
}

const draft = {
  title: 'Example Host case', summary: 'Track the example reply', identifiers: { caseId: '12345' },
  sources: ['Example case portal'], doneCondition: 'The example team replies', firstCheckAt: START - 10_000,
  requestId: 'matter-create-fixture'
}

function create(fixture) {
  const result = fixture.service.createMatter(draft)
  assert.equal(result.ok, true)
  return result.accepted
}

test('chat instructions prefer existing tracking and reserve matters for standalone external cases', () => {
  const prompt = require('../package.json').contributes.chatInstructions.join('\n')
  assert.match(prompt, /pending Deploy Watch.*background watch.*subtask.*independent deliverable.*matter\.create.*standalone external cases/is)
  assert.doesNotMatch(prompt, /waiting on an outside party, open a matter/i)
})

test('declares the standard feature and creates one project, folder and monitor for a durable command', t => {
  const manifest = require('../package.json')
  let registration
  activate({ features: { register: (...args) => { registration = args } } })
  assert.equal(manifest.engines.atelier, '^1.18.0')
  assert.deepEqual(manifest.contributes.features, ['matters'])
  assert.deepEqual(registration, ['matters', { createMatterService, createMatterStore, migrateMatters }])

  const f = setup(t)
  migrateMatters(f.db)
  migrateMatters(f.db)
  const accepted = create(f)
  assert.equal(accepted.nextCheckAt, START + MINIMUM)
  assert.equal(f.service.mattersDir(), join(f.path, 'matters'))
  assert.equal(f.db.prepare('SELECT runtime FROM conversations WHERE id = ?').get(accepted.conversationId).runtime, 'claude')
  const project = f.db.prepare('SELECT kind, icon, color, sort_order AS sortOrder FROM projects WHERE id = ?').get(accepted.projectId)
  assert.deepEqual({ ...project }, { kind: 'matter', icon: 'calendar', color: 'butter', sortOrder: 1 })
  const schedule = f.db.prepare('SELECT last_conversation_id AS conversationId, prompt FROM agent_schedules WHERE id = ?').get(accepted.scheduleId)
  assert.equal(schedule.conversationId, accepted.conversationId)
  assert.match(schedule.prompt, /scheduled, unattended check/)
  assert.match(readFileSync(join(accepted.directory, 'AGENTS.md'), 'utf8'), /caseId: 12345/)
  assert.equal(readFileSync(join(accepted.directory, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n')
  assert.ok(existsSync(join(accepted.directory, 'evidence')))
  assert.deepEqual(create(f), accepted)
  const conflict = f.service.createMatter({ ...draft, title: 'Different matter' })
  assert.equal(conflict.code, 'request_conflict')
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM projects').get().count, 1)
  assert.deepEqual(f.events, [['schedule', accepted.scheduleId], ['project:changed', { projectId: accepted.projectId }]])
})

test('preserves monitor scheduling, notices across continuation and seen state', t => {
  const f = setup(t)
  migrateMatters(f.db)
  const { projectId, scheduleId, conversationId } = create(f)
  const { service, db } = f
  assert.equal(service.matterNextChecks().get(projectId), START + MINIMUM)
  assert.equal(service.scheduleNextCheck({ projectId, runAt: START + 2 * MAXIMUM, reason: 'wait for reply' }).nextCheckAt, START + MAXIMUM)
  const current = { id: scheduleId, projectId, enabled: 1, nextRunAt: null }
  const fallback = service.matterRearm(current, null, START)
  assert.equal(fallback.nextRunAt, START + 24 * 60 * 60_000)
  assert.match(fallback.nextReason, /fallback/)
  assert.deepEqual(service.matterRearm({ ...current, nextRunAt: START - 1 }, null, START), { nextRunAt: START })
  assert.deepEqual(service.matterRearm({ ...current, enabled: 0 }, null, START), { nextRunAt: null })
  assert.equal(service.mattersOff(), false)
  writeFileSync(join(f.path, 'matters-off'), '')
  assert.equal(service.mattersOff(), true)

  db.prepare('INSERT INTO chat_turns VALUES (?, ?, ?, ?)').run('turn-initial', conversationId, scheduleId, null)
  db.prepare('INSERT INTO chat_turns VALUES (?, ?, ?, ?)').run('turn-resumed', conversationId, scheduleId, 'turn-initial')
  assert.equal(service.quietMatterMonitorTurn(conversationId, 'turn-initial'), true)
  assert.throws(() => service.notifyMatter({ projectId, title: 'Changed', message: 'A reply arrived.' }), ValidationError)
  db.prepare("UPDATE conversations SET rail_turn_id = 'turn-initial', rail_state = 'running' WHERE id = ?").run(conversationId)
  f.advance(1000)
  service.notifyMatter({ projectId, title: 'Changed', message: 'A reply arrived.' })
  assert.equal(service.quietMatterMonitorTurn(conversationId, 'turn-initial'), false)
  assert.equal(service.matterTurnNotice('turn-resumed'), 'Changed：A reply arrived.')
  const summary = service.getMatter({ projectId })
  assert.equal(summary.unread, true)
  assert.equal(summary.attention, 'notice')
  assert.equal(summary.summary, draft.summary)
  assert.equal(summary.doneCondition, draft.doneCondition)
  assert.deepEqual(summary.identifiers, draft.identifiers)
  assert.ok(summary.timeline.some(entry => entry.kind === 'fallback'))
  assert.ok(summary.timeline.some(entry => entry.kind === 'notified' && entry.unread))
  assert.deepEqual(service.markMatterSeen({ projectId }), { ok: true, seenAt: f.now() })
  assert.equal(service.getMatter({ projectId }).unread, false)
})

test('requires a user close answer from this matter and preserves a running monitor claim', t => {
  const f = setup(t)
  migrateMatters(f.db)
  const { projectId, scheduleId, conversationId } = create(f)
  const { service, db } = f
  assert.throws(() => service.proposeClose({ projectId, reason: 'Reply arrived' }), ValidationError)
  db.prepare("UPDATE conversations SET rail_turn_id = 'turn-close', rail_state = 'running' WHERE id = ?").run(conversationId)
  const proposal = service.proposeClose({ projectId, reason: 'Reply arrived' })
  assert.equal(service.proposeClose({ projectId, reason: 'Repeated' }).interactionId, proposal.interactionId)
  assert.equal(f.forms.length, 1)
  assert.match(f.forms[0].html, /value="結案" required/)
  assert.match(f.forms[0].html, /value="繼續追蹤"/)
  const log = () => readFileSync(join(service.getMatter({ projectId }).directory, 'log.md'), 'utf8')
  assert.equal(log().match(/matter:close-asked/g).length, 1)
  assert.deepEqual(service.matterAttention(projectId).get(projectId), { closeOpen: true, unread: true })
  assert.equal(service.getMatter({ projectId }).attention, 'close')
  service.markMatterSeen({ projectId })
  assert.deepEqual(service.matterAttention(projectId).get(projectId), { closeOpen: true, unread: false })
  assert.throws(() => service.closeMatter({ projectId, interactionId: 'missing' }), ValidationError)
  const close = () => service.closeMatter({ projectId, interactionId: proposal.interactionId })
  assert.throws(close, ValidationError)
  const answer = (decision, answeredBy) => db.prepare("UPDATE agent_interactions SET status = 'answered', response = ?, answered_by = ? WHERE id = ?")
    .run(JSON.stringify({ decision }), answeredBy, proposal.interactionId)
  answer('結案', 'agent')
  assert.throws(close, ValidationError)
  answer('繼續追蹤', null)
  assert.throws(close, ValidationError)
  answer('結案', null)
  db.prepare("UPDATE agent_schedules SET status = 'running', updated_at = 7 WHERE id = ?").run(scheduleId)
  f.advance(1000)
  const closed = close()
  assert.equal(closed.status, 'closed')
  assert.equal(closed.nextCheckAt, null)
  const schedule = db.prepare('SELECT * FROM agent_schedules WHERE id = ?').get(scheduleId)
  assert.equal(schedule.status, 'running')
  assert.equal(schedule.updated_at, 7)
  assert.equal(schedule.enabled, 0)
  assert.equal(schedule.next_reason, null)
  assert.equal(service.getMatter({ projectId }).timeline[0].kind, 'closed')
  assert.equal(service.matterAttention(projectId).has(projectId), false)
  assert.throws(() => service.scheduleNextCheck({ projectId, runAt: START, reason: 'Do not run' }), /closed/)
  f.advance(1000)
  const reopened = service.reopenMatter({ projectId, reason: 'New reply', runAt: START })
  assert.equal(reopened.status, 'active')
  assert.equal(reopened.scheduleId, scheduleId)
  assert.equal(reopened.nextCheckAt, f.now() + MINIMUM)
  assert.equal(service.listMatters({ status: 'active' })[0].projectId, projectId)
  db.prepare("UPDATE conversations SET rail_turn_id = 'turn-next' WHERE id = ?").run(conversationId)
  const next = service.proposeClose({ projectId, reason: 'New answer' })
  assert.notEqual(next.interactionId, proposal.interactionId)
  assert.deepEqual(service.proposeClose({ projectId, reason: 'New answer' }), next)
  assert.equal(log().match(/matter:close-asked/g).length, 2)
})

test('invalid create projections leave the host receipt, folders, and schedules untouched', t => {
  const f = setup(t)
  migrateMatters(f.db)
  for (const [patch, error] of [
    [{ title: ' ' }, /title is required/],
    [{ sources: [] }, /needs at least one source/],
    [{ identifiers: { case: 42 } }, /identifiers must map/],
    [{ firstCheckAt: Infinity }, /epoch milliseconds/]
  ]) {
    const result = f.service.createMatter({ ...draft, ...patch })
    assert.equal(result.ok, false)
    assert.equal(result.disposition, 'edit')
    assert.match(result.error, error)
  }
  for (const table of ['projects', 'agent_schedules', 'creation_receipt_fixture']) {
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0)
  }
  assert.equal(existsSync(f.service.mattersDir()), false)
  assert.deepEqual(f.events, [])
})

// Moved from core's agent-call-marker test: the monitor prompt teaches raw calls, so it must say an agent run is calling.
for (const project of [
  { id: 'p', name: 'Matter' },
  { id: '0e6c1437-e321-492a-a06a-a5650813fc2c', name: '等待退款確認與客服回覆' }
]) test(`the monitor prompt stays within budget, links shipped policy and marks agent calls (${project.name})`, () => {
  const prompt = createMatterStore({ database: () => { throw new Error('unused') }, dataDir: () => tmpdir() }).matterMonitorPrompt(project)
  assert.ok(prompt.length <= 1500, `monitor prompt is ${prompt.length} characters`)
  for (const procedure of ['matter.notify', 'matter.proposeClose', 'matter.close', 'matter.scheduleNext']) {
    assert.ok(prompt.includes('`' + procedure + '`'), `missing ${procedure}`)
  }
  const policyPath = prompt.match(/^Read (.+) \(Monitor policy\)/m)?.[1]
  assert.ok(policyPath, 'monitor policy must be reachable from the matter folder')
  assert.match(readFileSync(policyPath, 'utf8'), /## Monitor policy/)
  const calls = prompt.split('\n').filter(line => /POST[^\n]{0,60}\/call\b/.test(line))
  assert.ok(calls.length > 0)
  for (const line of calls) assert.match(line.toLowerCase(), /x-atelier-agent-run/)
})

test('list previews preserve the exact UTF-16 suffix of a large UTF-8 log', () => {
  const { lastMatterLogLine } = require('../dist/matter-store.js')
  const root = mkdtempSync(join(tmpdir(), 'matter-log-tail-'))
  try {
    assert.equal(lastMatterLogLine(root), null)
    for (const suffix of ['latest\n  \r\n', '查'.repeat(8192), '🚀' + 'x'.repeat(8191), ' '.repeat(8192), '測試\r\n　']) {
      const text = '前文'.repeat(20000) + '\n' + suffix
      writeFileSync(join(root, 'log.md'), text)
      assert.equal(lastMatterLogLine(root), text.slice(-8192).split('\n').map(row => row.trim()).filter(Boolean).at(-1) ?? null)
    }
  } finally { rmSync(root, { force: true, recursive: true }) }
})

test('one list query keeps the first monitor and separates pending actions from unread history', t => {
  const { db, services } = setup(t)
  migrateMatters(db)
  db.exec(`
    INSERT INTO projects(id, name, kind, status, created_at, seen_at) VALUES
      ('a','A','matter','active',5,30), ('b','B','matter','active',4,NULL),
      ('c','C','matter','active',3,10), ('d','D','matter','closed',2,NULL),
      ('e','E','matter','active',1,10), ('f','F','standard','active',8,NULL);
    INSERT INTO agent_schedules(id,title,prompt,project_id,workflow_id,created_at,updated_at,next_run_at,enabled) VALUES
      ('workflow','W','W','a','other',1,1,1,1), ('first','A','A','a',NULL,2,2,2,1),
      ('later','A','A','a',NULL,3,3,3,1), ('paused','B','B','b',NULL,1,1,1,0),
      ('closed','D','D','d',NULL,1,1,1,1);
    INSERT INTO conversations(id,project_id,created_at,updated_at) SELECT id,id,1,1 FROM projects;
    INSERT INTO agent_interactions(id,request_key,conversation_id,status,created_at) VALUES
      ('1','a:matter-close','a','pending',30), ('2','b:matter-close','b','answered',12),
      ('3','d:matter-close','d','pending',10), ('4','e:matter-close','e','pending',20);
    INSERT INTO matter_notices SELECT id,id,id,id,'Title','Body',20 FROM projects WHERE id IN ('c','d','e');
  `)
  let statements = 0
  const service = createMatterService({ ...services, database: () => ({
    prepare(sql) { statements++; return db.prepare(sql) }
  }) })
  const rows = service.listMatters()
  assert.equal(statements, 1)
  assert.deepEqual(rows.map(r => [r.projectId, r.scheduleId, r.nextCheckAt, r.attention, r.unread]), [
    ['a', 'first', 2, 'close', false], ['b', 'paused', null, 'none', true],
    ['c', null, null, 'notice', true], ['d', 'closed', null, 'none', false], ['e', null, null, 'close', true]
  ])
  for (const status of ['active', 'closed']) {
    assert.deepEqual(service.listMatters({ status }), rows.filter(row => row.status === status))
  }
  assert.equal(statements, 3)
})

test('store projections consume cursors synchronously and close on row errors', () => {
  let closed = 0, broken = false
  const bindings = []
  const store = createMatterStore({
    dataDir: () => '',
    database: () => ({
      prepare: sql => ({
        all() { throw new Error('unexpected materialization') },
        *iterate(...args) {
          try {
            bindings.push(args)
            if (broken) yield { get id() { throw new Error('bad row') } }
            yield { id: 'p', nextRunAt: null, closeOpen: 1, noticeUnread: 0, questionUnread: 1 }
          } finally { closed++ }
        }
      })
    })
  })
  assert.deepEqual(store.matterNextChecks(), new Map([['p', null]]))
  assert.deepEqual(store.matterAttention('p'), new Map([['p', { closeOpen: true, unread: true }]]))
  assert.deepEqual(bindings, [[], ['p']])
  assert.equal(closed, 2)
  broken = true
  assert.throws(() => store.matterAttention(), /bad row/)
  assert.equal(closed, 3)
  const oldHost = createMatterStore({database: () => ({prepare: () => ({
    all: () => [{ id: 'p', closeOpen: 0, noticeUnread: 1, questionUnread: 0, nextRunAt: 0 }]
  })})})
  assert.deepEqual(oldHost.matterNextChecks(), new Map([['p', 0]]))
  assert.deepEqual(oldHost.matterAttention(), new Map([['p', { closeOpen: false, unread: true }]]))
})

test('summary cursors close before log reads and on projection failure', t => {
  let open = false, fail = false, closed = 0, openedDuringQuery = false
  const fs = require('node:fs')
  const probe = t.mock.method(fs, 'openSync', () => {
    openedDuringQuery ||= open
    throw new Error('fixture log missing')
  })
  const service = createMatterService({
    database: () => ({ prepare: () => ({
      *iterate(...values) {
        assert.deepEqual(values, ['active'])
        open = true
        try {
          yield { projectId: 'a', directory: 'fixture', status: 'active' }
          if (fail) yield { get status() { throw new Error('projection failed') } }
        } finally { open = false; closed++ }
      },
      all() { throw new Error('unexpected materialization') }
    }) })
  })
  assert.equal(service.listMatters({ status: 'active' })[0].lastLogLine, null)
  assert.equal(closed, 1)
  assert.equal(probe.mock.callCount(), 1)
  assert.equal(openedDuringQuery, false)
  fail = true
  assert.throws(() => service.listMatters({ status: 'active' }), /projection failed/)
  assert.equal(closed, 2)
  assert.equal(probe.mock.callCount(), 1)
})
