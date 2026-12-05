import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildRoutingMessage,
  checkRoutingGuard,
  linkRecordFor,
  resolveAssignee,
  selectImportableIssues
} from '../../lib/linear-import.mjs'
import { beginImportAttempt, finishImportAttempt } from '../../lib/linear-import-attempts.mjs'

const ASSIGNEE = { id: 'user-sam', email: 'sam@example.com', name: 'Sam Lee' }
const OTHER = { id: 'user-other', email: 'someone@example.com', name: 'Sam Lee' }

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
    assigneeId: ASSIGNEE.id,
    assigneeEmail: ASSIGNEE.email,
    ...overrides
  }
}

describe('resolveAssignee', () => {
  it('matches on email, not on display name', () => {
    expect(resolveAssignee([OTHER, ASSIGNEE], 'SAM@example.com')).toEqual(ASSIGNEE)
  })

  it.each([
    ['nobody has the email', [OTHER]],
    ['the email is ambiguous', [ASSIGNEE, { ...ASSIGNEE, id: 'dup' }]]
  ])('refuses rather than guessing when %s', (_name, users) => {
    expect(() => resolveAssignee(users, ASSIGNEE.email)).toThrow()
  })
})

describe('selectImportableIssues', () => {
  const inventory = [
    issue({ uuid: 'project', project: 'Inventory Planning' }),
    issue({ uuid: 'title', project: 'Other', title: '補貨建議' }),
    issue({ uuid: 'body', project: 'Other', description: '調整庫存流程' }),
    issue({ uuid: 'safe', project: 'Automation', title: 'Open hours', description: 'Shift schedule' })
  ]
  it.each([
    ['an open issue owned by the resolved account', [issue()], {}, ['uuid-1'], []],
    ['oldest first so a limited run is stable across re-runs', [
      issue({ uuid: 'b', createdAt: '2026-03-01T00:00:00.000Z' }),
      issue({ uuid: 'a', createdAt: '2026-01-01T00:00:00.000Z' })
    ], {}, ['a', 'b'], []],
    ['finished issues, with the state that excluded them', [
      issue({ uuid: 'a', statusType: 'completed' }), issue({ uuid: 'b', statusType: 'canceled' }), issue({ uuid: 'c', statusType: 'duplicate' })
    ], {}, [], ['closed:completed', 'closed:canceled', 'closed:duplicate']],
    ['missing or unknown state, never as unfinished', [issue({ statusType: null }), issue({ uuid: 'other', statusType: 'unknown' })], {}, [], ['unknown_status', 'unknown_status']],
    ['an assignee that only matches by name', [issue({ assigneeId: OTHER.id, assigneeEmail: OTHER.email })], {}, [], ['assignee_id_mismatch']],
    ['a matching id whose email does not match', [issue({ assigneeEmail: OTHER.email })], {}, [], ['assignee_email_mismatch']],
    ['issues already bound to Atelier work', [issue()], { linkedExternalIds: ['uuid-1'] }, [], ['already_linked']],
    ['the same UUID twice in one snapshot', [issue(), issue()], {}, ['uuid-1'], ['duplicate_snapshot_uuid']],
    ['only labelled issues when a label is required', [
      issue({ uuid: 'a', labels: ['Bug', 'Atelier'] }), issue({ uuid: 'b', labels: ['Bug'] }), issue({ uuid: 'c', labels: undefined })
    ], { requireLabel: 'atelier' }, ['a'], ['missing_required_label', 'missing_required_label']],
    ['inventory project, title and description matches as held, not imported', inventory, { pauseInventory: true }, ['safe'],
      ['inventory_paused_by_user', 'inventory_paused_by_user', 'inventory_paused_by_user']]
  ])('handles %s', (_name, issues, options, selected, reasons) => {
    const result = selectImportableIssues(issues, { assignee: ASSIGNEE, ...options })
    expect(result.selected.map((entry) => entry.uuid)).toEqual(selected)
    expect(result.skipped.map((entry) => entry.reason)).toEqual(reasons)
  })

  it('refuses to run without a resolved assignee', () => {
    expect(() => selectImportableIssues([issue()], { assignee: { id: 'x' } })).toThrow(/resolved assignee/)
  })
})

const product = { workspace: 'acme', team: 'Core', product: 'Acme' }
describe('buildRoutingMessage', () => {
  it.each(['workspace', 'team', 'product'])('refuses to write a message without the %s', name => {
    expect(() => buildRoutingMessage(issue({ team: null }), { ...product, [name]: undefined })).toThrow('needs the Linear')
  })
  it('uses the configured team only for an issue that carries none', () => {
    expect(buildRoutingMessage(issue({ team: 'Other' }), product).content).toContain('team: Other')
    expect(buildRoutingMessage(issue({ team: null }), product).content).toContain('team: Core')
  })
  it('carries the identifiers a later run needs, keeps the title short and never routes an empty body', () => {
    const message = buildRoutingMessage(issue({ description: '## 驗收條件\n- 修好' }), product)
    expect(message.title).toBe('TKT-1 Fix the thing')
    expect(message.content).toContain('Linear issue UUID: uuid-1')
    expect(message.content).toContain('https://linear.app/acme/issue/TKT-1')
    expect(message.content).toContain('team: Core')
    expect(message.content).toContain('驗收條件')
    expect(message.notes).toBe('## 驗收條件\n- 修好')
    const empty = buildRoutingMessage(issue({ description: '' }), product)
    expect(empty.content).toContain('no description')
    expect(empty.notes).toBe('')
  })
})

describe('checkRoutingGuard', () => {
  const guard = { allowedProjectIds: ['shop'], allowedWorkflowIds: ['wf-shop'] }
  it.each([
    ['a task inside the allowed project and workflow', { kind: 'task', projectId: 'shop', workflowId: 'wf-shop' }, guard, true],
    ['another project', { kind: 'task', projectId: 'atelier', workflowId: 'wf-shop' }, guard, false],
    ['a projectless routing decision', { kind: 'chat', projectId: null }, guard, false],
    ['a workflow outside the allowed set', { kind: 'task', projectId: 'shop', workflowId: 'wf-other' }, guard, false],
    ['anything when no guard was configured', { kind: 'task', projectId: 'anything', workflowId: 'any' }, {}, true]
  ])('judges %s', (_name, decision, rules, ok) => {
    expect(checkRoutingGuard(decision, rules).ok).toBe(ok)
  })
})

describe('linkRecordFor', () => {
  it.each([
    ['a task result to the Linear UUID',
      { kind: 'task', task: { id: 'task-1' }, projectId: 'shop', workflowId: 'wf-shop', model: 'gpt-6-astra' },
      { source: 'linear', externalId: 'uuid-1', externalKey: 'TKT-1', outcome: 'task', taskId: 'task-1', conversationId: null,
        projectId: 'shop', workflowId: 'wf-shop', detail: { routedBy: 'chat.routeInitial', model: 'gpt-6-astra', team: 'Core', linearProject: 'Inventory Planning' } }],
    ['a chat result to the conversation instead', { kind: 'chat', conversationId: 'conv-1', projectId: 'shop' },
      { externalId: 'uuid-1', outcome: 'chat', conversationId: 'conv-1', taskId: null, workflowId: null }]
  ])('binds %s', (_name, decision, expected) => {
    expect(linkRecordFor(issue(), decision)).toMatchObject(expected)
  })
})

describe('durable import attempt protection', () => {
  const dirs = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
  it('blocks concurrent and crash retries of one issue until its outcome is recorded, never distinct issues', () => {
    const d = mkdtempSync(join(tmpdir(), 'linear-attempt-')); dirs.push(d)
    const path = beginImportAttempt(d, 'daemon', 'Lee@example.com', 'uuid')
    expect(JSON.parse(readFileSync(path, 'utf8')).externalId).toBe('uuid')
    expect(() => beginImportAttempt(d, 'daemon', 'lee@example.com', 'uuid')).toThrow(/unresolved import attempt/)
    expect(() => beginImportAttempt(d, 'daemon', 'lee@example.com', 'two')).not.toThrow()
    finishImportAttempt(path)
    expect(() => beginImportAttempt(d, 'daemon', 'lee@example.com', 'uuid')).not.toThrow()
  })
})

describe('confirmed report provenance', () => {
  it.each(['gleap', 'slack_customer', 'slack_bm'])('preserves %s in the durable tracker record', reportSource => {
    const snapshot = issue({ reportSource })
    expect(() => buildRoutingMessage(snapshot, product)).not.toThrow()
    expect(linkRecordFor(snapshot, { kind: 'task', task: { id: 'task' } }).detail).toMatchObject({ reportSource })
  })
  it('rejects an unrecognized report source before routing', () => {
    expect(() => buildRoutingMessage(issue({ reportSource: 'slack' }), product)).toThrow('reportSource')
  })
})
