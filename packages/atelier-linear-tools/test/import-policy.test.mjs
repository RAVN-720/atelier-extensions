import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  buildRoutingMessage,
  checkRoutingGuard,
  linkRecordFor,
  resolveAssignee,
  selectImportableIssues
} from '../lib/linear-import.mjs'
import { beginImportAttempt, finishImportAttempt } from '../lib/linear-import-attempts.mjs'

const assignee = { id: 'user-sam', email: 'sam@example.com', name: 'Sam Lee' }
const other = { id: 'user-other', email: 'someone@example.com', name: 'Sam Lee' }
const product = { workspace: 'acme', team: 'Core', product: 'Acme' }

function issue(overrides = {}) {
  return {
    uuid: 'uuid-1',
    id: 'TKT-1',
    title: 'Fix the thing',
    description: 'Steps to reproduce',
    url: 'https://linear.app/acme/issue/TKT-1',
    status: 'Todo',
    statusType: 'unstarted',
    createdAt: '2026-01-01T00:00:00.000Z',
    team: 'Core',
    project: 'Inventory Planning',
    assignee: 'Sam Lee',
    assigneeId: assignee.id,
    assigneeEmail: assignee.email,
    ...overrides
  }
}

describe('resolveAssignee', () => {
  it('matches by email even when users have the same display name', () => {
    assert.deepEqual(resolveAssignee([other, assignee], 'SAM@example.com'), assignee)
  })

  it('refuses an ambiguous email match', () => {
    assert.throws(() => resolveAssignee([assignee, { ...assignee, id: 'dup' }], assignee.email))
  })
})

describe('selectImportableIssues', () => {
  it('orders issues from oldest to newest across limited runs', () => {
    const issues = [
      issue({ uuid: 'b', createdAt: '2026-03-01T00:00:00.000Z' }),
      issue({ uuid: 'a', createdAt: '2026-01-01T00:00:00.000Z' })
    ]
    const result = selectImportableIssues(issues, { assignee })
    assert.deepEqual(result.selected.map(entry => entry.uuid), ['a', 'b'])
    assert.deepEqual(result.skipped, [])
  })

  it('rejects a matching user ID with a different email', () => {
    const result = selectImportableIssues([issue({ assigneeEmail: other.email })], { assignee })
    assert.deepEqual(result.selected, [])
    assert.deepEqual(result.skipped.map(entry => entry.reason), ['assignee_email_mismatch'])
  })

  it('requires the configured label case-insensitively', () => {
    const issues = [
      issue({ uuid: 'a', labels: ['Bug', 'Atelier'] }),
      issue({ uuid: 'b', labels: ['Bug'] }),
      issue({ uuid: 'c', labels: undefined })
    ]
    const result = selectImportableIssues(issues, { assignee, requireLabel: 'atelier' })
    assert.deepEqual(result.selected.map(entry => entry.uuid), ['a'])
    assert.deepEqual(result.skipped.map(entry => entry.reason), ['missing_required_label', 'missing_required_label'])
  })
})

describe('buildRoutingMessage', () => {
  it('requires a workspace', () => {
    assert.throws(() => buildRoutingMessage(issue({ team: null }), { ...product, workspace: undefined }), /needs the Linear/)
  })

  it('carries identifiers and acceptance criteria with or without a description', () => {
    const message = buildRoutingMessage(issue({ description: '## 驗收條件\n- 修好' }), product)
    assert.equal(message.title, 'TKT-1 Fix the thing')
    assert.ok(message.content.includes('Linear issue UUID: uuid-1'))
    assert.ok(message.content.includes('https://linear.app/acme/issue/TKT-1'))
    assert.ok(message.content.includes('team: Core'))
    assert.ok(message.content.includes('驗收條件'))
    assert.equal(message.notes, '## 驗收條件\n- 修好')
    const empty = buildRoutingMessage(issue({ description: '' }), product)
    assert.ok(empty.content.includes('no description'))
    assert.equal(empty.notes, '')
  })
})

it('rejects projectless routing under an explicit project guard', () => {
  const guard = { allowedProjectIds: ['shop'], allowedWorkflowIds: ['wf-shop'] }
  assert.equal(checkRoutingGuard({ kind: 'chat', projectId: null }, guard).ok, false)
})

it('binds a chat result to its conversation', () => {
  const record = linkRecordFor(issue(), { kind: 'chat', conversationId: 'conv-1', projectId: 'shop' })
  assert.equal(record.externalId, 'uuid-1')
  assert.equal(record.outcome, 'chat')
  assert.equal(record.conversationId, 'conv-1')
  assert.equal(record.taskId, null)
  assert.equal(record.workflowId, null)
})

it('blocks concurrent and crash retries until the issue outcome is recorded', t => {
  const directory = mkdtempSync(join(tmpdir(), 'linear-attempt-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = beginImportAttempt(directory, 'daemon', 'Lee@example.com', 'uuid')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).externalId, 'uuid')
  assert.throws(() => beginImportAttempt(directory, 'daemon', 'lee@example.com', 'uuid'), /unresolved import attempt/)
  assert.doesNotThrow(() => beginImportAttempt(directory, 'daemon', 'lee@example.com', 'two'))
  finishImportAttempt(path)
  assert.doesNotThrow(() => beginImportAttempt(directory, 'daemon', 'lee@example.com', 'uuid'))
})

it('preserves recognized report provenance in the durable tracker record', () => {
  const reportSource = 'slack_bm'
  const snapshot = issue({ reportSource })
  assert.doesNotThrow(() => buildRoutingMessage(snapshot, product))
  assert.equal(linkRecordFor(snapshot, { kind: 'task', task: { id: 'task' } }).detail.reportSource, reportSource)
})

it('rejects unrecognized report provenance before routing', () => {
  assert.throws(() => buildRoutingMessage(issue({ reportSource: 'slack' }), product), /reportSource/)
})
