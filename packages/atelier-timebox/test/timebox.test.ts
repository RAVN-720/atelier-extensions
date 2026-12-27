import Database from 'better-sqlite3'
import { migrateTimebox } from '../src/shared/timebox-rules'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTimeboxRuntime } from '../src/runtime'
import { REPORT_HELP } from '../src/main/timebox'
import type { CalendarBlockWrite, CalendarSource as TimeboxCalendarSource } from '../src/main/calendar-contract'
import type { CalendarProvider } from '../src/main/calendar-contract'
import { taskKindKey } from '../src/shared/timebox-rules'
import { DAY_MS, instantAt } from '../src/shared/timebox-time'
import type { NewItem, TimeboxEditResult } from '../src/shared/contracts/timebox'
import { getDb, timeboxStorage } from './fixtures/database'
import { INTERNAL_BLOCK_PREFIX, internalCalendarSource } from './fixtures/internal-calendar'
import { timeboxObservations } from './fixtures/timebox-observations'

const DATE = '2026-11-09'
const hm = (text: string) => { const [h, m] = text.split(':').map(Number); return instantAt(DATE, h * 60 + m) }
let current = hm('08:30')
const jev = vi.fn()
let jevOn = false
const events: Array<{ channel: string; payload: unknown }> = []
const providers = new Map<string, CalendarProvider>()
const resetExtensionsForTest = () => providers.clear()
class ValidationError extends Error {
  constructor(message: string, readonly code?: string) { super(message) }
}
const priorities = ['urgent', 'high', 'medium', 'low', 'none']
const taskPriorityRank = (priority?: string | null) => {
  const rank = priorities.indexOf(priority ?? 'none')
  return rank < 0 ? 4 : rank
}
const { commands, store, calendar, rules, handlers } = createTimeboxRuntime({
  storage: timeboxStorage,
  observations: timeboxObservations,
  calendarProvider: id => providers.get(id),
  calendarProviderIds: () => [...providers.keys()].sort(),
  internalCalendarSource,
  now: () => current,
  decide: jev,
  jevEnabled: () => jevOn,
  completeTask: id => sql('UPDATE tasks SET status = ? WHERE id = ?', 'done', id),
  taskPriorityRank,
  ValidationError,
  announce: date => events.push({ channel: 'timebox:changed', payload: { date } }),
  logErrorBestEffort: () => {}
})
const {
  timeboxAddItem, timeboxApplyReplan, timeboxCommitPlan, timeboxComplete, timeboxDay, timeboxDayView, timeboxDiscardReplan,
  timeboxExtend, timeboxGuessItem, timeboxNow, timeboxPlanningDraft, timeboxPullFragment, timeboxReclassify,
  timeboxRemoveBlock, timeboxReport, timeboxResizeBlock, timeboxStartNext
} = commands
const { scheduleCalendarSync, readBusyEvents } = calendar
const { calendarLinks, recordActual } = store
const { timeboxRemoveScheduleRule, timeboxSaveScheduleRule, timeboxScheduleRules } = rules

afterAll(() => getDb().$client.close())

const sql = (text: string, ...args: unknown[]) => getDb().$client.prepare(text).run(...args)

function task(id: string, fields: { title?: string; workflowId?: string | null; priority?: string; dueDate?: string | null; status?: string } = {}) {
  const now = current
  sql(`INSERT INTO tasks (id, project_id, title, status, priority, due_date, workflow_id, created_at, updated_at) VALUES (?, 'p1', ?, ?, ?, ?, ?, ?, ?)`,
    id, fields.title ?? id, fields.status ?? 'in_progress', fields.priority ?? 'none', fields.dueDate ?? null, fields.workflowId ?? null, now, now)
}
function interaction(id: string, createdAt: number, scope: { taskId?: string; conversationId?: string; blocking?: boolean } = {}) {
  if (scope.conversationId) {
    sql(`INSERT INTO conversations (id, title, runtime, rail_state, rail_turn_id, created_at, updated_at) VALUES (?, 'chat', 'claude', ?, 'turn', ?, ?)`,
      scope.conversationId, scope.blocking ? 'awaiting_user' : null, createdAt, createdAt)
  }
  sql(`INSERT INTO agent_interactions (id, request_key, scope_kind, scope_id, scope_version, task_id, conversation_id, title, html, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '<form><input id=a></form>', 'pending', ?, ?)`,
    id, id, scope.conversationId ? 'chat-turn' : 'workflow-stage', scope.conversationId ?? scope.taskId ?? 'x', scope.conversationId ? 'turn' : 'n:1',
    scope.taskId ?? null, scope.conversationId ?? null, `問題 ${id}`, createdAt, createdAt)
}

beforeEach(() => {
  current = hm('08:30')
  jev.mockReset(); jevOn = false
  resetExtensionsForTest()
  for (const table of ['timebox_days', 'timebox_blocks', 'timebox_focus_items', 'timebox_class_overrides', 'timebox_class_cache', 'timebox_actuals', 'timebox_proposals', 'timebox_rewards', 'timebox_series', 'timebox_schedule_rules',
    'agent_interactions', 'conversations', 'events', 'task_stage_records', 'task_node_visits', 'workflow_nodes', 'workflows', 'tasks', 'projects']) sql(`DELETE FROM ${table}`)
  sql(`INSERT INTO projects (id, name, created_at) VALUES ('p1', 'Atelier', ?)`, current)
  // The user's own meeting in the internal calendar.
  sql(`INSERT INTO events (id, title, date, start_minute, duration_minutes, color, created_at, updated_at) VALUES ('standup', '站會', ?, 600, 30, 'sky', ?, ?)`, DATE, current, current)
  // A workflow that has finished work by itself: its tasks are fragments.
  sql(`INSERT INTO workflows (id, name, status, created_at, updated_at) VALUES ('wf', 'Dev', 'active', ?, ?)`, current, current)
  sql(`INSERT INTO workflow_nodes (id, workflow_id, name, kind, assignee_type, created_at, updated_at) VALUES ('wf-dev', 'wf', '開發', 'stage', 'codex', ?, ?)`, current, current)
  sql(`INSERT INTO workflow_nodes (id, workflow_id, name, kind, assignee_type, created_at, updated_at) VALUES ('wf-review', 'wf', 'Review', 'stage', 'human', ?, ?)`, current, current)
  task('shipped', { workflowId: 'wf', status: 'done' })
  sql(`INSERT INTO task_stage_records (id, task_id, node_id, status, created_at) VALUES ('r1', 'shipped', 'wf-dev', 'done', ?)`, current)
  events.length = 0
})

describe('planning', () => {
  it('learns only visible estimates while keeping every held task in stable priority order', async () => {
    for (let i = 0; i < 75; i++) task('item-' + i)
    task('late-priority', { priority: 'urgent' })
    task('due', { dueDate: DATE })
    task('held-a')
    task('held-b', { priority: 'high' })
    sql("UPDATE tasks SET project_id=NULL WHERE id NOT LIKE 'held-%'")
    timeboxSaveScheduleRule({ text: 'Weekends', effect: { kind: 'projectDays', projectIds: ['p1'], weekdays: [6, 0] } })
    const prepare = vi.spyOn(getDb().$client, 'prepare')
    try {
      const draft = await timeboxPlanningDraft({ date: DATE })
      expect(draft.focus.map(item => item.id)).toEqual(['due', 'late-priority', ...Array.from({ length: 38 }, (_, i) => 'item-' + i)])
      expect(draft.ruleHeld.map(item => item.id)).toEqual(['held-b', 'held-a'])
      const reads = prepare.mock.calls.filter(([sql]) => /from "timebox_actuals"/i.test(sql))
      expect(reads).toHaveLength(2)
    } finally { prepare.mockRestore() }
  })

  it.each(['high', 'urgent'])('selects %s focus candidates with reasons, due fragments, and capacity', async priority => {
    task('design', { title: '設計時間盒 UI', priority })
    task('dev', { title: '一般開發', workflowId: 'wf' })
    task('review-me', { title: '要審查的功能', workflowId: 'wf' })
    sql(`INSERT INTO task_node_visits (id, task_id, node_id, status, arrived_at, created_at) VALUES ('v1', 'review-me', 'wf-review', 'active', ?, ?)`, current - 2 * DAY_MS, current)
    interaction('q1', current - 3600_000, { conversationId: 'c1', blocking: true })
    const draft = await timeboxPlanningDraft({ date: DATE })
    expect(draft).toMatchObject({ date: DATE, workStart: 570, workEnd: 1110, calendarSource: 'internal', calendarWarning: null })
    expect(draft.focus.map(item => [item.id, item.reason, item.classSource, item.selected])).toEqual([['design', '沒有工作流程，要你親自做', 'rule', true]])
    expect(draft.fragments.map(item => [item.id, item.due, item.blocking, item.estimateMinutes])).toEqual([
      ['human-stage:v1', 'morning', false, 15], ['interaction:q1', 'morning', true, 5]
    ])
    // 09:30–10:00 + 10:40–12:10 + 13:10–18:30
    expect(draft.freeMinutes).toBe(30 + 90 + 320)
    expect(draft.wontFit).toEqual([])
  })

  it('commits the plan, writes Atelier blocks to the calendar and never reads them back as meetings', async () => {
    task('design', { title: '設計' })
    const plan = await timeboxCommitPlan({ date: DATE, focus: [{ id: 'design', selected: true, estimateMinutes: 120 }], addFocus: [{ title: '短片試拍', estimateMinutes: 60 }] })
    expect(plan.revision).toBe(1)
    expect(plan.blocks.map(block => [block.kind, block.title, block.start, block.end])).toEqual([
      ['meeting', '站會', 600, 630], ['focus', '設計', 640, 700], ['break', '午餐', 730, 780], ['focus', '設計', 790, 850], ['focus', '短片試拍', 860, 920]
    ])
    expect(events.some(event => event.channel === 'timebox:changed' && (event.payload as { date: string }).date === DATE)).toBe(true)
    await scheduleCalendarSync(DATE)
    const written = getDb().$client.prepare(`SELECT id, title, start_minute FROM events WHERE id LIKE '${INTERNAL_BLOCK_PREFIX}%' ORDER BY start_minute`).all() as Array<{ title: string }>
    expect(written.map(row => row.title)).toEqual(['設計 1/2', '設計 2/2', '短片試拍'])
    const day = timeboxDay({ date: DATE })!
    expect(day.blocks.filter(block => block.kind === 'focus').every(block => block.calendarEventId?.startsWith(INTERNAL_BLOCK_PREFIX))).toBe(true)
    const draft = await timeboxPlanningDraft({ date: DATE })
    expect(draft.focus.find(item => item.id === 'design')).toMatchObject({ selected: true, estimateMinutes: 120 })
    expect(draft.focus.some(item => item.title === '短片試拍')).toBe(true)
    expect(draft.freeMinutes).toBe(30 + 90 + 320)
  })

  it.each(['fragment_ids_json', 'deadline_json', 'repeat_json', 'moved_json'])(
    'stops before the first calendar write when %s is corrupt', async column => {
      await scheduleCalendarSync(DATE)
      sql('INSERT INTO timebox_days (date, work_start, work_end, revision, created_at, updated_at) VALUES (?, 480, 900, 1, 1, 1)', DATE)
      sql(`INSERT INTO timebox_blocks (id, date, kind, title, start_minute, end_minute, planned_minutes, created_at, updated_at)
           VALUES ('a', ?, 'focus', 'task', 480, 510, 30, 1, 1), ('b', ?, 'focus', 'next', 510, 540, 30, 1, 1)`, DATE, DATE)
      if (column === 'moved_json') sql("UPDATE timebox_days SET moved_json = '{' WHERE date = ?", DATE)
      else sql(`UPDATE timebox_blocks SET ${column} = '{' WHERE id = 'b'`)
      await scheduleCalendarSync(DATE)
      expect(calendarLinks(DATE).map(link => link.calendarEventId)).toEqual([null, null])
      expect(getDb().$client.prepare('SELECT id FROM events').all()).toEqual([{ id: 'standup' }])
    }
  )

  it('preserves linked calendar events across an absent or disconnected provider and resumes through their owner', async () => {
    const mockSource = (kind: string) => ({
      kind,
      busyEvents: vi.fn(async () => []),
      createBlock: vi.fn(async (block: CalendarBlockWrite) => `${kind}-${block.blockId}`),
      updateBlock: vi.fn<TimeboxCalendarSource['updateBlock']>().mockResolvedValue('updated'),
      removeBlock: vi.fn(async () => {})
    })
    const google = mockSource('google'), other = mockSource('example-calendar')
    let connected = true
    const register = (id: string, source: () => TimeboxCalendarSource | null) => {
      const unused = () => { throw new Error('Unexpected calendar settings call') }
      providers.set(id, { source, status: unused, listSources: unused, selectCalendars: unused, startAuth: unused, connect: unused, disconnect: unused })
    }
    try {
      register('google', () => connected ? google : null)
      await timeboxCommitPlan({ date: DATE, focus: [], addFocus: [
        { title: 'Keep this block', estimateMinutes: 30 }, { title: 'Remove this block', estimateMinutes: 30 }
      ] })
      await scheduleCalendarSync(DATE)
      const links = calendarLinks(DATE)
      expect(links).toHaveLength(2)
      expect(links.every(link => link.calendarSource === 'google' && link.calendarEventId)).toBe(true)
      const keep = links.find(link => link.title === 'Keep this block')!
      const drop = links.find(link => link.title === 'Remove this block')!

      expect(calendarLinks(DATE, keep.id)).toEqual([keep])
      expect(calendarLinks('2026-11-10', keep.id)).toEqual([])
      expect(calendarLinks(DATE, 'missing-block')).toEqual([])

      resetExtensionsForTest()
      sql('UPDATE timebox_blocks SET title = ? WHERE id = ?', 'Changed during outage', keep.id)
      sql('UPDATE timebox_blocks SET removed_at = ? WHERE id = ?', current, drop.id)
      expect(await readBusyEvents(DATE)).toMatchObject({ source: 'internal', events: [{ id: 'standup' }] })
      await scheduleCalendarSync(DATE)
      expect(calendarLinks(DATE)).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: keep.id, calendarSource: 'google', calendarEventId: keep.calendarEventId, calendarWritten: keep.calendarWritten }),
        expect.objectContaining({ id: drop.id, calendarSource: 'google', calendarEventId: drop.calendarEventId, removed: true })
      ]))
      expect(getDb().$client.prepare('SELECT id FROM events').all()).toEqual([{ id: 'standup' }])

      connected = false
      register('google', () => connected ? google : null)
      register('example-calendar', () => other)
      expect(await timeboxPlanningDraft({ date: DATE })).toMatchObject({ calendarSource: 'example-calendar' })
      other.busyEvents.mockRejectedValueOnce(new Error('Fixture calendar unavailable'))
      expect(await timeboxPlanningDraft({ date: DATE })).toMatchObject({ calendarSource: 'internal', calendarWarning: expect.stringContaining('Fixture calendar unavailable') })
      await scheduleCalendarSync(DATE)
      expect(google.updateBlock).not.toHaveBeenCalled()
      expect(google.removeBlock).not.toHaveBeenCalled()
      expect(other.createBlock).not.toHaveBeenCalled()

      connected = true
      expect(await timeboxPlanningDraft({ date: DATE })).toMatchObject({ calendarSource: 'example-calendar' })
      await scheduleCalendarSync(DATE)
      expect(google.updateBlock).toHaveBeenCalledExactlyOnceWith(keep.calendarEventId, expect.objectContaining({ title: 'Changed during outage' }))
      expect(google.removeBlock).toHaveBeenCalledExactlyOnceWith(drop.calendarEventId)
      expect(google.createBlock).toHaveBeenCalledTimes(2)
      expect(other.createBlock).not.toHaveBeenCalled()
      expect(calendarLinks(DATE)).toEqual([expect.objectContaining({ id: keep.id, calendarSource: 'google', calendarEventId: keep.calendarEventId, removed: false })])

      google.updateBlock.mockResolvedValueOnce('not_found')
      google.createBlock.mockResolvedValueOnce('replacement-event')
      sql('UPDATE timebox_blocks SET title = ? WHERE id = ?', 'Changed after reconnect', keep.id)
      await scheduleCalendarSync(DATE)
      expect(calendarLinks(DATE)).toEqual([expect.objectContaining({ id: keep.id, calendarSource: 'google', calendarEventId: 'replacement-event' })])
    } finally { resetExtensionsForTest() }
  })

  it('caps kind counts for a draft, preserves exact counts and observes changes on the next draft', async () => {
    for (const id of ['a', 'b', 'c', 'd']) task(id)
    for (const id of ['a', 'b', 'c']) store.saveOverride(id, 'task:p1:none', 'fragment')
    expect(store.kindOverrideCounts('task:p1:none', 'd')).toEqual({ focus: 0, fragment: 3 })
    expect(store.kindOverrideCounts('task:p1:none', 'd', 2)).toEqual({ focus: 0, fragment: 2 })
    expect((await timeboxPlanningDraft({ date: DATE })).focus).toEqual([])
    store.saveOverride('a', 'task:p1:none', 'focus')
    expect((await timeboxPlanningDraft({ date: DATE })).focus.map(item => item.id).sort()).toEqual(['a', 'd'])
  })

  it('keeps decisions aligned with their task while retrying only changed or expired failures', async () => {
    task('manual', { priority: 'urgent' })
    for (const id of ['first', 'second']) {
      task(id)
      sql(`INSERT INTO conversations (id, task_id, title, runtime, created_at, updated_at) VALUES (?, ?, 'chat', 'claude', ?, ?)`, id, id, current, current)
      sql(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'assistant', 'done', ?)`, id, id, current)
    }
    jevOn = true
    jev.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ q0: 'fragment' }).mockResolvedValueOnce({ q0: 'focus' })
    const read = async () => (await timeboxPlanningDraft({ date: DATE })).focus
    expect(await read()).toHaveLength(3)
    current += 30 * 60_000 - 1
    expect(await read()).toHaveLength(3)
    expect(jev).toHaveBeenCalledTimes(1)
    sql("UPDATE tasks SET title = 'changed' WHERE id = 'second'")
    expect((await read()).map(row => row.id)).toEqual(['manual', 'first'])
    expect(jev.mock.calls[1][0].state).toEqual({ t0: expect.objectContaining({ title: 'changed' }) })
    current++
    expect(await read()).toEqual([
      expect.objectContaining({ id: 'manual', classSource: 'rule' }),
      expect.objectContaining({ id: 'first', classSource: 'jev', reason: 'Jev 判斷要你親自投入' })
    ])
    expect(jev.mock.calls[2][0].state).toEqual({ t0: expect.objectContaining({ title: 'first' }) })
    await read()
    expect(jev).toHaveBeenCalledTimes(3)
  })

  it("lets the user's override outrank the rules, and asks Jev only what the rules cannot settle, once", async () => {
    task('design', { title: '設計' })
    await timeboxReclassify({ itemId: 'design', workClass: 'fragment' })
    expect((await timeboxPlanningDraft({ date: DATE })).focus).toEqual([])
    await timeboxReclassify({ itemId: 'design', workClass: 'focus' })
    expect((await timeboxPlanningDraft({ date: DATE })).focus[0]).toMatchObject({ classSource: 'user', reason: '你指定為專注工作' })

    task('chatty', { title: 'AI 在聊天裡做的事' })
    sql('UPDATE tasks SET notes = ? WHERE id = ?', '測'.repeat(16000), 'chatty')
    sql(`INSERT INTO conversations (id, task_id, title, runtime, created_at, updated_at) VALUES ('cc', 'chatty', 'c', 'claude', ?, ?)`, current, current)
    sql(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m1', 'cc', 'assistant', 'done', ?)`, current)
    jevOn = true
    jev.mockResolvedValue({ q0: 'fragment' })
    expect((await timeboxPlanningDraft({ date: DATE })).focus.some(item => item.id === 'chatty')).toBe(false)
    await timeboxPlanningDraft({ date: DATE })
    expect(jev).toHaveBeenCalledTimes(1)
    expect(jev).toHaveBeenCalledWith(expect.objectContaining({
      state: { t0: expect.objectContaining({ notes: '測'.repeat(400) + '…' }) }
    }))
    jevOn = false
    task('chatty2', { title: '另一件' })
    sql(`INSERT INTO conversations (id, task_id, title, runtime, created_at, updated_at) VALUES ('cc2', 'chatty2', 'c', 'claude', ?, ?)`, current, current)
    sql(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m2', 'cc2', 'assistant', 'done', ?)`, current)
    expect((await timeboxPlanningDraft({ date: DATE })).focus.find(item => item.id === 'chatty2')).toMatchObject({ classSource: 'rule', reason: '規則判斷不了，先當專注工作' })
  })

  it('follows a scheduling rule: work of a project held off this day is listed with the reason, not placed, and comes back on an allowed day', async () => {
    task('design', { title: '設計時間盒 UI', priority: 'high' })
    task('review-me', { title: '要審查的功能', workflowId: 'wf' })
    sql(`INSERT INTO task_node_visits (id, task_id, node_id, status, arrived_at, created_at) VALUES ('v1', 'review-me', 'wf-review', 'active', ?, ?)`, current - DAY_MS, current)
    interaction('q1', current - 3600_000, { conversationId: 'c1', blocking: true })
    // DATE is a Monday: Atelier only on weekends holds both tasks; the chat question has no project and stays.
    const saved = timeboxSaveScheduleRule({ text: '週末才做 Atelier', effect: { kind: 'projectDays', projectIds: ['p1'], weekdays: [6, 0] } })
    expect(saved.rules.map(rule => [rule.summary, rule.author])).toEqual([['Atelier 只排在週六、日', 'agent']])
    const draft = await timeboxPlanningDraft({ date: DATE })
    expect(draft.focus).toEqual([])
    expect(draft.fragments.map(item => item.id)).toEqual(['interaction:q1'])
    expect(draft.ruleHeld?.map(item => [item.id, item.reason])).toEqual([['design', '排程規則：Atelier 只排在週六、日'], ['human-stage:v1', '排程規則：Atelier 只排在週六、日']])
    await expect(timeboxCommitPlan({ date: DATE, focus: [{ id: 'design', selected: true, estimateMinutes: 60 }] })).rejects.toThrow('這天不排')
    const plan = await timeboxCommitPlan({ date: DATE, focus: [] })
    expect(plan.blocks.some(block => block.kind === 'focus' || (block.kind === 'fragment' && block.fragmentIds.includes('human-stage:v1')))).toBe(false)

    const saturday = await timeboxPlanningDraft({ date: '2026-11-14' })
    expect(saturday.focus.map(item => item.id)).toEqual(['design'])
    expect(saturday.ruleHeld).toEqual([])
    timeboxRemoveScheduleRule({ id: saved.rules[0].id })
    expect(timeboxScheduleRules().rules).toEqual([])
  })

  it.each([
    ['an unknown project', { text: 'x', effect: { kind: 'projectDays' as const, projectIds: ['gone'], weekdays: [1 as const] } }],
    ['an edit of a rule that is gone', { id: 'rule-gone', text: 'x', effect: null }]
  ])('refuses a scheduling rule with %s', (_case, input) => {
    expect(() => timeboxSaveScheduleRule(input)).toThrow()
  })

  it("reads and moves a rule author stored under the user's former name to user, once; other input names are the user too", () => {
    sql(`INSERT INTO timebox_schedule_rules (id, text, effect_json, author, created_at, updated_at) VALUES ('old-rule', '週末才做 Atelier', NULL, 'legacy-owner', ?, ?)`, current, current)
    sql(`INSERT INTO timebox_schedule_rules (id, text, effect_json, author, created_at, updated_at) VALUES ('agent-rule', '晚上不排', NULL, 'agent', ?, ?)`, current + 1, current + 1)
    expect(timeboxScheduleRules().rules.map(rule => [rule.id, rule.author])).toEqual([['old-rule', 'user'], ['agent-rule', 'agent']])
    expect(store.migrateScheduleRuleAuthors()).toBe(1)
    expect(store.migrateScheduleRuleAuthors()).toBe(0)
    expect(getDb().$client.prepare('SELECT id, author FROM timebox_schedule_rules ORDER BY created_at').all())
      .toEqual([{ id: 'old-rule', author: 'user' }, { id: 'agent-rule', author: 'agent' }])
    const saved = (author: string | undefined) => timeboxSaveScheduleRule({ id: 'agent-rule', text: '晚上不排', effect: null, author }).rules.find(rule => rule.id === 'agent-rule')!.author
    expect([saved('older-client-name'), saved(undefined), saved('user'), saved('agent')]).toEqual(['user', 'agent', 'user', 'agent'])
  })

  it('shrinks estimates for work that keeps finishing early, and says so', async () => {
    task('design', { title: '設計' })
    for (let n = 0; n < 3; n++) recordActual({ blockId: `old${n}`, kindKey: taskKindKey('p1', null), estimateMinutes: 60, actualMinutes: 40, date: '2026-11-01' })
    expect((await timeboxPlanningDraft({ date: DATE })).focus[0]).toMatchObject({ estimateMinutes: 40, estimateNote: '這類工作通常比預估快 33%' })
  })
})

describe('the day', () => {
  async function planDesign(minutes = 60) {
    task('design', { title: '設計' })
    return timeboxCommitPlan({ date: DATE, focus: [{ id: 'design', selected: true, estimateMinutes: minutes }] })
  }

  it('reads the badge through focus, held fragments, time up and overrun, and never advances', async () => {
    const plan = await planDesign()
    const focus = plan.blocks.find(block => block.kind === 'focus')!
    current = instantAt(DATE, focus.start + 10)
    interaction('late', current - 60_000, { taskId: 'x' })
    interaction('ask', current - 30_000, { conversationId: 'c1', blocking: true })
    expect(timeboxNow()).toMatchObject({ state: 'focus', minutesLeft: 50, heldFragmentCount: 2, block: { id: focus.id } })
    expect(timeboxNow()).not.toHaveProperty('blockingQuestion')
    current = instantAt(DATE, focus.end - 3)
    expect(timeboxNow().state).toBe('headsUp')
    current = instantAt(DATE, focus.end + 8)
    expect(timeboxNow()).toMatchObject({ state: 'overrun', overrunMinutes: 8, block: { id: focus.id } })
  })

  it('completes once: closes the task and records the duration', async () => {
    const plan = await planDesign()
    const focus = plan.blocks.find(block => block.kind === 'focus')!
    current = instantAt(DATE, focus.start + 45)
    const done = await timeboxComplete({ blockId: focus.id })
    expect(done.plan.blocks.find(block => block.id === focus.id)).toMatchObject({ status: 'done', earlyMinutes: 15 })
    expect((getDb().$client.prepare("SELECT status FROM tasks WHERE id = 'design'").get() as { status: string }).status).toBe('done')
    await timeboxComplete({ blockId: focus.id })
    expect(getDb().$client.prepare('SELECT actual_minutes AS actual FROM timebox_actuals').all()).toEqual([{ actual: 45 }])
    expect(timeboxNow()).toMatchObject({ state: 'earlyDone', block: { id: focus.id, status: 'done' } })
  })

  it('re-planning mid-day keeps the block under way and does not place it twice', async () => {
    const plan = await planDesign()
    const focus = plan.blocks.find(block => block.kind === 'focus')!
    current = instantAt(DATE, focus.start + 10)
    const again = await timeboxCommitPlan({ date: DATE, focus: [{ id: 'design', selected: true, estimateMinutes: 60 }] })
    expect(again.blocks.filter(block => block.kind === 'focus').map(block => [block.id, block.status])).toEqual([[focus.id, 'current']])
  })

  it('in freed time, pulls the most stale fragment and closes it once cleared', async () => {
    const plan = await planDesign()
    const focus = plan.blocks.find(block => block.kind === 'focus')!
    current = instantAt(DATE, focus.start + 20)
    await timeboxComplete({ blockId: focus.id })
    interaction('stale', current - 3 * DAY_MS, { taskId: 'x' })
    const now = timeboxNow()
    expect(now).toMatchObject({ state: 'earlyDone', staleFragment: { id: 'interaction:stale' } })
    const pulled = timeboxPullFragment({ fragmentId: 'interaction:stale' })
    const block = pulled.blocks.find(candidate => candidate.fragmentIds.includes('interaction:stale'))!
    expect(timeboxNow()).toMatchObject({ state: 'fragment', fragments: [{ id: 'interaction:stale' }] })
    sql(`UPDATE agent_interactions SET status = 'answered' WHERE id = 'stale'`)
    current += 4 * 60_000
    expect((await timeboxComplete({ blockId: block.id })).plan.blocks.find(candidate => candidate.id === block.id)).toMatchObject({ status: 'done' })
  })

  it('starts the next block early, keeping its length', async () => {
    for (const id of ['a', 'b', 'c']) task(id, { title: id })
    const plan = await timeboxCommitPlan({ date: DATE, focus: [{ id: 'a', selected: true, estimateMinutes: 20 }, { id: 'b', selected: true, estimateMinutes: 30 }, { id: 'c', selected: true, estimateMinutes: 30 }] })
    expect(plan.blocks.filter(block => block.kind === 'focus').map(block => [block.title, block.start, block.end])).toEqual([['a', 570, 590], ['b', 640, 670], ['c', 680, 710]])
    const b = plan.blocks.find(block => block.title === 'b')!
    current = instantAt(DATE, 650)
    await timeboxComplete({ blockId: b.id })
    const next = timeboxStartNext()
    expect(next.blocks.find(block => block.title === 'c')).toMatchObject({ start: 650, end: 680, status: 'current' })
    expect(next.revision).toBe(plan.revision + 2)
    expect(() => timeboxStartNext()).toThrow('現在還在時間盒裡')
  })

  it('replans from one sentence; nothing changes until applied; stale proposals are rejected', async () => {
    const plan = await planDesign(90)
    const focus = plan.blocks.find(block => block.kind === 'focus')!
    current = instantAt(DATE, focus.end - 10)
    const proposal = await timeboxReport({ text: '還要 40 分' })
    expect(proposal).toMatchObject({ report: '還要 40 分', baseRevision: plan.revision })
    expect(proposal.changes[0]).toMatchObject({ blockId: focus.id, note: '延長 40 分', after: { start: focus.start, end: focus.end + 40 } })
    expect(timeboxDay({ date: DATE })!.revision).toBe(plan.revision)
    const second = await timeboxExtend({ blockId: focus.id, minutes: 10 })
    const applied = await timeboxApplyReplan({ proposalId: proposal.id })
    expect(applied.revision).toBe(plan.revision + 1)
    expect(applied.blocks.find(block => block.id === focus.id)).toMatchObject({ end: focus.end + 40, extendedMinutes: 40 })
    await expect(timeboxApplyReplan({ proposalId: second.id })).rejects.toThrow('過期')
    await expect(timeboxApplyReplan({ proposalId: proposal.id })).rejects.toThrow('已經套用')
    expect(timeboxDiscardReplan({ proposalId: second.id })).toEqual({ discarded: true })
  })

  it('carries what moved to tomorrow into the next draft and rejects reports it cannot read', async () => {
    const plan = await timeboxCommitPlan({ date: DATE, focus: [], addFocus: [{ title: '短片試拍', estimateMinutes: 60 }] })
    const film = plan.blocks.find(block => block.kind === 'focus')!
    current = instantAt(DATE, film.start + 20)
    await expect(timeboxReport({ text: '好累' })).rejects.toThrow(REPORT_HELP)
    const proposal = await timeboxReport({ text: '這件今天做不完' })
    await timeboxApplyReplan({ proposalId: proposal.id })
    expect(timeboxNow().state).toBe('free')
    const tomorrow = await timeboxPlanningDraft({ date: '2026-11-10' })
    expect(tomorrow.focus.find(item => item.title === '短片試拍')).toMatchObject({ estimateMinutes: 40, selected: true, reason: '昨天沒排進去' })
  })
})

describe('the day panel', () => {
  const newItem = (fields: Partial<NewItem>): NewItem => ({
    title: '新的事', estimateMinutes: 60, priority: 'normal', deadline: { kind: 'today' }, complexity: 'medium', fixedStart: null, repeat: null, ...fields
  })
  /** 站會 10:00–10:30, 短片試拍 10:40–11:40, 午餐 12:10–13:00; then it is 09:00. */
  async function planFilm() {
    const plan = await timeboxCommitPlan({ date: DATE, focus: [], addFocus: [{ title: '短片試拍', estimateMinutes: 60 }] })
    current = hm('09:00')
    return plan
  }
  const proposalOf = (result: TimeboxEditResult) => { if (result.kind !== 'proposal') throw new Error(`expected a proposal, got ${result.kind}`); return result.proposal }
  const span = (block: { start: number; end: number }) => [block.start, block.end]

  it('guesses from the sentence, asks Jev only for what it left unread, and falls back to defaults', async () => {
    expect(await timeboxGuessItem({ text: '整理客戶提案，5 點前寄出' })).toEqual(newItem({ title: '整理客戶提案', deadline: { kind: 'time', minute: 1020 } }))
    expect(jev).not.toHaveBeenCalled()
    jevOn = true
    jev.mockResolvedValue({ priority: 'high', complexity: 'low' })
    expect(await timeboxGuessItem({ text: '急！回覆客戶' })).toMatchObject({ priority: 'high', complexity: 'low' })
    expect(Object.keys(jev.mock.calls[0][0].questions)).toEqual(['complexity'])
    jev.mockRejectedValue(new Error('down'))
    expect(await timeboxGuessItem({ text: '整理書櫃' })).toMatchObject({ priority: 'normal', complexity: 'medium' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      jev.mockReturnValue(new Promise(() => {}))
      const slow = timeboxGuessItem({ text: '整理書櫃' })
      await vi.advanceTimersByTimeAsync(4000)
      expect(await slow).toMatchObject({ priority: 'normal', complexity: 'medium' })
    } finally { vi.useRealTimers() }
    await expect(timeboxGuessItem({ text: '  ' })).rejects.toThrow('一句話')
    await expect(timeboxGuessItem({ text: 'x'.repeat(201) })).rejects.toThrow('一句話')
  })

  it('a free gap is applied at once, written to the calendar, and announced', async () => {
    const plan = await planFilm()
    events.length = 0
    const result = await timeboxAddItem({ item: newItem({ title: '回信', estimateMinutes: 30 }) })
    expect(result).toMatchObject({ kind: 'applied', note: '已加入 上午9:30 – 10:00' })
    if (result.kind !== 'applied') return
    expect(result.plan.revision).toBe(plan.revision + 1)
    expect(result.plan.blocks.find(block => block.title === '回信')).toMatchObject({ kind: 'focus', start: 570, end: 600, own: true, priority: 'normal', complexity: 'medium' })
    expect(events.some(event => event.channel === 'timebox:changed')).toBe(true)
    await scheduleCalendarSync(DATE)
    const written = getDb().$client.prepare(`SELECT title FROM events WHERE id LIKE '${INTERNAL_BLOCK_PREFIX}%' ORDER BY start_minute`).all() as Array<{ title: string }>
    expect(written.map(row => row.title)).toEqual(['回信', '短片試拍'])
  })

  it('works on a day nobody planned yet', async () => {
    current = hm('09:00')
    const result = await timeboxAddItem({ item: newItem({ title: '回信', estimateMinutes: 30 }) })
    expect(result).toMatchObject({ kind: 'applied' })
    expect(timeboxDay({ date: DATE })!.blocks.map(block => block.title)).toEqual(['回信', '站會', '午餐'])
  })

  it('anything else moving makes a proposal with a preview; applying writes it and the own item', async () => {
    const plan = await planFilm()
    const film = plan.blocks.find(block => block.title === '短片試拍')!
    const proposal = proposalOf(await timeboxAddItem({ item: newItem({ title: '急件', priority: 'high' }) }))
    expect(proposal).toMatchObject({ report: '加入「急件」', baseRevision: plan.revision, warnings: [], arrivedFragmentIds: [], rebuiltNote: null })
    expect(proposal.preview!.blocks.find(block => block.title === '急件')).toMatchObject({ start: 640, end: 700, own: true, priority: 'high' })
    expect(proposal.changes.find(change => change.blockId === film.id)).toMatchObject({ before: { start: 640, end: 700 }, after: { start: 790, end: 850 } })
    expect(timeboxDay({ date: DATE })!.revision).toBe(plan.revision)
    const applied = await timeboxApplyReplan({ proposalId: proposal.id })
    expect(applied.blocks.filter(block => block.kind === 'focus').map(block => [block.title, ...span(block)])).toEqual([['急件', 640, 700], ['短片試拍', 790, 850]])
    // Planning again keeps the own item with its labels.
    current = hm('09:05')
    const again = await timeboxCommitPlan({ date: DATE, focus: (await timeboxPlanningDraft({ date: DATE })).focus.map(item => ({ id: item.id, selected: item.selected, estimateMinutes: item.estimateMinutes })) })
    expect(again.blocks.find(block => block.title === '急件')).toMatchObject({ own: true, priority: 'high' })
  })

  it('refuses a stale proposal; the rebuilt one says what came in and where it went', async () => {
    await planFilm()
    const first = proposalOf(await timeboxAddItem({ item: newItem({ title: '急件', priority: 'high' }) }))
    interaction('q1', current - 60_000, { taskId: 'x' })
    await expect(timeboxApplyReplan({ proposalId: first.id })).rejects.toMatchObject({ code: 'timebox_stale_proposal' })
    const rebuilt = proposalOf(await timeboxAddItem({ item: newItem({ title: '急件', priority: 'high' }), replaces: first.id }))
    expect(rebuilt.rebuiltNote).toBe('排的時候又進來 1 件零碎工作，已一起排進上午9:30')
    expect(rebuilt.arrivedFragmentIds).toEqual(['interaction:q1'])
    await expect(timeboxApplyReplan({ proposalId: first.id })).rejects.toThrow('已經取消')
    const applied = await timeboxApplyReplan({ proposalId: rebuilt.id })
    expect(applied.blocks.find(block => block.kind === 'fragment')).toMatchObject({ start: 570, fragmentIds: ['interaction:q1'] })
  })

  it('a calendar change makes the proposal stale and the rebuild reads the new meeting', async () => {
    await planFilm()
    const first = proposalOf(await timeboxAddItem({ item: newItem({ title: '急件', priority: 'high' }) }))
    sql(`INSERT INTO events (id, title, date, start_minute, duration_minutes, color, created_at, updated_at) VALUES ('interview', '面試', ?, 795, 30, 'sky', ?, ?)`, DATE, current, current)
    await expect(timeboxApplyReplan({ proposalId: first.id })).rejects.toThrow('過期')
    const rebuilt = proposalOf(await timeboxAddItem({ item: newItem({ title: '急件', priority: 'high' }), replaces: first.id }))
    expect(rebuilt.rebuiltNote).toBe('排的時候日曆有變動，已重算')
    expect(rebuilt.changes.find(change => change.title === '面試')).toMatchObject({ added: true, kind: 'meeting' })
  })

  it('resizes: only its own block changes → applied; meetings refuse', async () => {
    const plan = await planFilm()
    const film = plan.blocks.find(block => block.title === '短片試拍')!
    expect(await timeboxResizeBlock({ blockId: film.id, start: 640, end: 685 })).toMatchObject({ kind: 'applied', note: '已改成 45 分' })
    expect(timeboxDay({ date: DATE })!.blocks.find(block => block.id === film.id)).toMatchObject({ start: 640, end: 685 })
    const standup = plan.blocks.find(block => block.kind === 'meeting')!
    await expect(timeboxResizeBlock({ blockId: standup.id, start: 600, end: 620 })).rejects.toThrow('會議')
  })

  it('removes own blocks and rests only; Atelier work keeps 今天不做', async () => {
    const plan = await planFilm()
    const added = await timeboxAddItem({ item: newItem({ title: '回信', estimateMinutes: 30 }) })
    const own = added.kind === 'applied' ? added.plan.blocks.find(block => block.title === '回信')! : null
    const after = await timeboxRemoveBlock({ blockId: own!.id })
    expect(after.blocks.some(block => block.id === own!.id)).toBe(false)
    expect(after.blocks.map(block => block.title)).toEqual(plan.blocks.map(block => block.title))
    const film = plan.blocks.find(block => block.title === '短片試拍')!
    await expect(timeboxRemoveBlock({ blockId: film.id })).rejects.toThrow('今天不做')
  })

  it('repeats: a later first date is only saved; set-time occurrences hold their slot, unset ones join the morning list', async () => {
    current = hm('09:00')
    const writing = await timeboxAddItem({ item: newItem({ title: '晨間寫作', estimateMinutes: 45, fixedStart: 570, repeat: { freq: 'weekly', interval: 1, weekdays: [2], ends: { kind: 'never' } } }) })
    expect(writing).toEqual({ kind: 'scheduled', firstDate: '2026-11-10', note: '已建立，從 11/10 週二開始' })
    expect(timeboxDay({ date: DATE })).toBeNull()
    // A daily item whose first occurrence is today goes through the add flow.
    const meditation = await timeboxAddItem({ item: newItem({ title: '冥想', estimateMinutes: 15, repeat: { freq: 'daily', interval: 1, ends: { kind: 'never' } } }) })
    expect(meditation.kind).toBe('applied')
    const today = timeboxDay({ date: DATE })!.blocks.find(block => block.title === '冥想')!
    expect(today).toMatchObject({ own: true, repeat: { freq: 'daily' } })
    expect(today.seriesId).toMatch(/^series-/)

    const tuesday = '2026-11-10'
    const draft = await timeboxPlanningDraft({ date: tuesday })
    expect(draft.focus.find(item => item.title === '冥想')).toMatchObject({ reason: '每天重複', selected: true, estimateMinutes: 15 })
    expect(draft.focus.some(item => item.title === '晨間寫作')).toBe(false)
    const plan = await timeboxCommitPlan({ date: tuesday, focus: draft.focus.map(item => ({ id: item.id, selected: item.selected, estimateMinutes: item.estimateMinutes })) })
    const occurrence = plan.blocks.find(block => block.title === '晨間寫作')!
    expect(occurrence).toMatchObject({ start: 570, end: 615, fixed: true, own: true, repeat: { weekdays: [2] } })
    expect(plan.blocks.find(block => block.title === '冥想')).toMatchObject({ own: true, seriesId: today.seriesId })

    current = instantAt(tuesday, 8 * 60)
    await expect(timeboxResizeBlock({ blockId: occurrence.id, start: 570, end: 630 })).rejects.toMatchObject({ code: 'timebox_scope_required' })
    // 冥想 sits right after it, so the longer occurrence pushes it: a proposal; the series changes only when it is applied.
    const resized = proposalOf(await timeboxResizeBlock({ blockId: occurrence.id, start: 570, end: 630, scope: 'following' }))
    expect(getDb().$client.prepare('SELECT COUNT(*) AS count FROM timebox_series WHERE title = ?').get('晨間寫作')).toEqual({ count: 1 })
    await timeboxApplyReplan({ proposalId: resized.id })
    const series = getDb().$client.prepare('SELECT start_date AS start, end_date AS endDate, estimate_minutes AS minutes FROM timebox_series WHERE title = ? ORDER BY start_date, end_date IS NULL').all('晨間寫作')
    expect(series).toEqual([{ start: '2026-11-10', endDate: '2026-11-09', minutes: 45 }, { start: '2026-11-10', endDate: null, minutes: 60 }])
    const moved = timeboxDay({ date: tuesday })!.blocks.find(block => block.title === '晨間寫作')!
    expect(moved.end).toBe(630)
    await timeboxRemoveBlock({ blockId: moved.id, scope: 'one' })
    const exceptions = getDb().$client.prepare('SELECT exceptions_json AS json FROM timebox_series WHERE end_date IS NULL AND title = ?').get('晨間寫作') as { json: string }
    expect(JSON.parse(exceptions.json)).toEqual({ [tuesday]: { removed: true } })
    expect((await timeboxPlanningDraft({ date: '2026-11-17' })).focus.some(item => item.title === '晨間寫作')).toBe(false)
    const nextWeek = await timeboxCommitPlan({ date: '2026-11-17', focus: [] })
    expect(nextWeek.blocks.find(block => block.title === '晨間寫作')).toMatchObject({ start: 570, end: 630 })
  })
})

describe('any day in the day panel', () => {
  const newItem = (fields: Partial<NewItem>): NewItem => ({
    title: '新的事', estimateMinutes: 60, priority: 'normal', deadline: { kind: 'today' }, complexity: 'medium', fixedStart: null, repeat: null, ...fields
  })
  const PAST = '2026-11-06'
  const TOMORROW = '2026-11-10'
  /** Wednesday: the user's review at 14:00 in the internal calendar. */
  const LATER = '2026-11-11'
  const daily = { freq: 'daily', interval: 1, ends: { kind: 'never' } } as const
  const wednesdays = { freq: 'weekly', interval: 1, weekdays: [3], ends: { kind: 'never' } } as NewItem['repeat']
  const meeting = (id: string, date: string, start: number, minutes: number) =>
    sql(`INSERT INTO events (id, title, date, start_minute, duration_minutes, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'sky', ?, ?)`, id, id, date, start, minutes, current, current)
  const outline = (plan: { blocks: Array<{ id: string; title: string; start: number; end: number }> }) => plan.blocks.map(block => [block.title, block.start, block.end])
  const proposalOf = (result: TimeboxEditResult) => { if (result.kind !== 'proposal') throw new Error(`expected a proposal, got ${result.kind}`); return result.proposal }
  const plannedRows = () => getDb().$client.prepare('SELECT COUNT(*) AS count FROM timebox_days').get() as { count: number }

  /** On LATER: 晨間寫作 every Wednesday at 8:00, 冥想 daily without a time, 看牙醫 at 9:00, 整理書櫃 without a time. */
  async function saveLater() {
    meeting('review', LATER, 840, 60)
    const results = [
      await timeboxAddItem({ item: newItem({ title: '晨間寫作', estimateMinutes: 45, fixedStart: 480, repeat: wednesdays }), date: LATER }),
      await timeboxAddItem({ item: newItem({ title: '冥想', estimateMinutes: 15, repeat: daily }), date: LATER }),
      await timeboxAddItem({ item: newItem({ title: '看牙醫', fixedStart: 540 }), date: LATER }),
      await timeboxAddItem({ item: newItem({ title: '整理書櫃', estimateMinutes: 30, priority: 'low' }), date: LATER })
    ]
    return results
  }

  it('a day not planned yet saves what the user adds and projects meetings, lunch, set-time repeats and saved items with stable ids', async () => {
    const results = await saveLater()
    expect(results).toEqual([
      { kind: 'scheduled', firstDate: LATER, note: '已建立，從 11/11 週三開始' },
      { kind: 'scheduled', firstDate: LATER, note: '已建立，從 11/11 週三開始' },
      { kind: 'scheduled', firstDate: LATER, note: '已加入 11 月 11 日 上午9:00 – 10:00' },
      { kind: 'scheduled', firstDate: LATER, note: '已加入 11 月 11 日，排計畫時放進去' }
    ])
    expect(events.some(event => event.channel === 'timebox:changed' && (event.payload as { date: string }).date === LATER)).toBe(true)
    const view = await timeboxDayView({ date: LATER })
    expect(view).toMatchObject({ date: LATER, planned: false, plan: { date: LATER, revision: 0 } })
    expect(outline(view.plan)).toEqual([['晨間寫作', 480, 525], ['看牙醫', 540, 600], ['午餐', 730, 780], ['review', 840, 900]])
    expect(view.plan.blocks.map(block => block.id)).toEqual([expect.stringMatching(/^occ:series-/), expect.stringMatching(/^saved:free:/), 'lunch', 'meeting:review'])
    expect(view.plan.blocks.every(block => block.status === 'upcoming')).toBe(true)
    expect(view.plan.blocks[1]).toMatchObject({ own: true, fixed: true, priority: 'normal', complexity: 'medium' })
    expect(view.plan.blocks[0]).toMatchObject({ own: true, fixed: true, repeat: wednesdays })
    expect(view.unplaced).toEqual([
      { id: expect.stringMatching(/^saved:free:/), title: '整理書櫃', estimateMinutes: 30, priority: 'low', deadline: { kind: 'today' }, complexity: 'medium' },
      { id: expect.stringMatching(/^occ:series-/), title: '冥想', estimateMinutes: 15, priority: 'normal', deadline: { kind: 'today' }, complexity: 'medium', seriesId: expect.stringMatching(/^series-/), repeat: daily }
    ])
    const again = await timeboxDayView({ date: LATER })
    expect(again.plan.blocks.map(block => block.id)).toEqual(view.plan.blocks.map(block => block.id))
    expect(again.unplaced.map(item => item.id)).toEqual(view.unplaced.map(item => item.id))
    // Nothing was planned or written for that day.
    expect(timeboxDay({ date: LATER })).toBeNull()
    expect(plannedRows()).toEqual({ count: 0 })
    await expect(timeboxDayView({ date: '2026-02-30' })).rejects.toThrow('日期格式')
    await expect(timeboxDayView(undefined as never)).rejects.toThrow('日期格式')
  })

  it('planning that day keeps set-time saved items as fixed blocks and offers the others, selected', async () => {
    await saveLater()
    const draft = await timeboxPlanningDraft({ date: LATER })
    expect(draft.focus.map(item => [item.title, item.reason, item.selected])).toEqual([['整理書櫃', '你從日曆加入', true], ['冥想', '每天重複', true]])
    const choices = draft.focus.map(item => ({ id: item.id, selected: item.selected, estimateMinutes: item.estimateMinutes }))
    const plan = await timeboxCommitPlan({ date: LATER, focus: choices })
    expect(plan.blocks.find(block => block.title === '看牙醫')).toMatchObject({ start: 540, end: 600, fixed: true, own: true })
    expect(plan.blocks.find(block => block.title === '晨間寫作')).toMatchObject({ start: 480, end: 525, fixed: true })
    expect(plan.blocks.find(block => block.title === '整理書櫃')).toMatchObject({ own: true, priority: 'low', end: expect.any(Number) })
    // Committing again neither loses nor doubles the set-time item.
    const again = await timeboxCommitPlan({ date: LATER, focus: (await timeboxPlanningDraft({ date: LATER })).focus.map(item => ({ id: item.id, selected: item.selected, estimateMinutes: item.estimateMinutes })) })
    expect(again.blocks.filter(block => block.title === '看牙醫').map(block => [block.start, block.end])).toEqual([[540, 600]])
    expect(await timeboxDayView({ date: LATER })).toMatchObject({ planned: true, unplaced: [], plan: { revision: again.revision } })
  })

  it('a day not planned yet: saved items resize and delete, occurrences change by scope, meetings and lunch refuse', async () => {
    await saveLater()
    const view = await timeboxDayView({ date: LATER })
    const [writing, dentist] = view.plan.blocks
    expect(await timeboxResizeBlock({ blockId: dentist.id, start: 555, end: 600, date: LATER })).toMatchObject({ kind: 'applied', note: '已改成 45 分', plan: { revision: 0 } })
    await expect(timeboxResizeBlock({ blockId: writing.id, start: 480, end: 540, date: LATER })).rejects.toMatchObject({ code: 'timebox_scope_required' })
    await timeboxResizeBlock({ blockId: writing.id, start: 480, end: 540, date: LATER, scope: 'one' })
    expect(outline((await timeboxDayView({ date: LATER })).plan).slice(0, 2)).toEqual([['晨間寫作', 480, 540], ['看牙醫', 555, 600]])
    expect(outline((await timeboxDayView({ date: '2026-11-18' })).plan)[0]).toEqual(['晨間寫作', 480, 525])
    await expect(timeboxResizeBlock({ blockId: 'meeting:review', start: 840, end: 870, date: LATER })).rejects.toThrow('會議')
    await expect(timeboxResizeBlock({ blockId: 'lunch', start: 730, end: 760, date: LATER })).rejects.toThrow('午餐')
    await expect(timeboxResizeBlock({ blockId: view.unplaced[0].id, start: 600, end: 630, date: LATER })).rejects.toThrow('還沒有時間')
    await expect(timeboxRemoveBlock({ blockId: 'meeting:review', date: LATER })).rejects.toThrow('會議')

    const removed = await timeboxRemoveBlock({ blockId: dentist.id, date: LATER })
    expect(removed.blocks.some(block => block.title === '看牙醫')).toBe(false)
    const [shelf, meditation] = view.unplaced
    await timeboxRemoveBlock({ blockId: shelf.id, date: LATER })
    await expect(timeboxRemoveBlock({ blockId: meditation.id, date: LATER })).rejects.toMatchObject({ code: 'timebox_scope_required' })
    await timeboxRemoveBlock({ blockId: meditation.id, date: LATER, scope: 'one' })
    expect((await timeboxDayView({ date: LATER })).unplaced).toEqual([])
    expect((await timeboxDayView({ date: '2026-11-12' })).unplaced.map(item => item.title)).toEqual(['冥想'])
    await expect(timeboxRemoveBlock({ blockId: shelf.id, date: LATER })).rejects.toThrow('找不到')
    expect(plannedRows()).toEqual({ count: 0 })
  })

  it('a past day never planned needs a set time; the item is saved there as a record', async () => {
    await expect(timeboxAddItem({ item: newItem({}), date: PAST })).rejects.toThrow('過去的日子要選時間。')
    await expect(timeboxAddItem({ item: newItem({ fixedStart: 600 }), date: '2026-02-30' })).rejects.toThrow('日期格式')
    expect(await timeboxAddItem({ item: newItem({ title: '補記：客戶電話', estimateMinutes: 30, fixedStart: 600 }), date: PAST }))
      .toEqual({ kind: 'scheduled', firstDate: PAST, note: '已加入 11 月 6 日 上午10:00 – 10:30' })
    const view = await timeboxDayView({ date: PAST })
    const call = view.plan.blocks.find(block => block.title === '補記：客戶電話')!
    expect(call).toMatchObject({ start: 600, end: 630, status: 'past', own: true })
    expect(await timeboxResizeBlock({ blockId: call.id, start: 600, end: 645, date: PAST })).toMatchObject({ kind: 'applied', note: '已改成 45 分' })
    expect((await timeboxRemoveBlock({ blockId: call.id, date: PAST })).blocks.some(block => block.id === call.id)).toBe(false)
  })

  it('today: a set time earlier today is recorded as-is, and a repeat still puts today\'s occurrence on today', async () => {
    const plan = await timeboxCommitPlan({ date: DATE, focus: [], addFocus: [{ title: '短片試拍', estimateMinutes: 60 }] })
    const film = plan.blocks.find(block => block.title === '短片試拍')!
    current = hm('11:00')
    const result = await timeboxAddItem({ item: newItem({ title: '補記：電話', estimateMinutes: 20, fixedStart: 540 }) })
    expect(result).toMatchObject({ kind: 'applied', note: '已加入 上午9:00 – 9:20' })
    const day = timeboxDay({ date: DATE })!
    expect(day.blocks.find(block => block.title === '補記：電話')).toMatchObject({ start: 540, end: 560, status: 'past', own: true, fixed: true })
    expect(outline(day).filter(([title]) => title !== '補記：電話')).toEqual(outline(plan))
    // A record is never the block the user is in.
    expect(timeboxNow()).toMatchObject({ state: 'focus', block: { id: film.id } })
    const run = await timeboxAddItem({ item: newItem({ title: '晨跑', estimateMinutes: 30, fixedStart: 420, repeat: daily }) })
    expect(run.kind).toBe('applied')
    expect(timeboxDay({ date: DATE })!.blocks.find(block => block.title === '晨跑')).toMatchObject({ start: 420, end: 450, seriesId: expect.stringMatching(/^series-/), status: 'past' })
    expect(getDb().$client.prepare('SELECT start_date AS start FROM timebox_series WHERE title = ?').get('晨跑')).toEqual({ start: DATE })
  })

  it('today before it is planned shows what was saved for it; one that already ended is a record, and the first add writes it into the plan', async () => {
    current = instantAt('2026-11-08', 20 * 60)
    expect(await timeboxAddItem({ item: newItem({ title: '看牙醫', fixedStart: 540 }), date: DATE })).toMatchObject({ kind: 'scheduled', firstDate: DATE })
    current = hm('11:00')
    const view = await timeboxDayView({ date: DATE })
    expect(view.planned).toBe(false)
    expect(view.plan.blocks.find(block => block.title === '看牙醫')).toMatchObject({ id: expect.stringMatching(/^saved:free:/), status: 'past' })
    expect(view.plan.blocks.find(block => block.title === '站會')).toMatchObject({ id: 'meeting:standup', status: 'past' })
    expect(await timeboxAddItem({ item: newItem({ title: '回信', estimateMinutes: 30 }) })).toMatchObject({ kind: 'applied', note: '已加入 上午11:00 – 11:30' })
    const day = timeboxDay({ date: DATE })!
    expect(day.blocks.find(block => block.title === '看牙醫')).toMatchObject({ id: expect.stringMatching(/^tb-/), start: 540, end: 600, status: 'past', own: true, fixed: true })
    expect(timeboxNow()).toMatchObject({ state: 'focus', block: { title: '回信' } })
  })

  it('a planned day before today records any set time as-is: nothing moves, no fragment joins, applied at once', async () => {
    const plan = await timeboxCommitPlan({ date: DATE, focus: [], addFocus: [{ title: '短片試拍', estimateMinutes: 60 }] })
    current = instantAt(TOMORROW, 9 * 60)
    interaction('q1', current - 60_000, { taskId: 'x' })
    await expect(timeboxAddItem({ item: newItem({ title: '補記' }), date: DATE })).rejects.toThrow('過去的日子要選時間。')
    const result = await timeboxAddItem({ item: newItem({ title: '補記', estimateMinutes: 30, fixedStart: 650 }), date: DATE })
    expect(result).toMatchObject({ kind: 'applied', note: '已加入 11 月 9 日 上午10:50 – 11:20' })
    const day = timeboxDay({ date: DATE })!
    expect(outline(day).filter(([title]) => title !== '補記')).toEqual(outline(plan))
    expect(day.blocks.some(block => block.kind === 'fragment')).toBe(false)
    const record = day.blocks.find(block => block.title === '補記')!
    expect(record).toMatchObject({ status: 'past', own: true })
    expect(await timeboxResizeBlock({ blockId: record.id, start: 650, end: 700, date: DATE })).toMatchObject({ kind: 'applied', note: '已改成 50 分' })
    const film = plan.blocks.find(block => block.title === '短片試拍')!
    await expect(timeboxResizeBlock({ blockId: film.id, start: 640, end: 690, date: DATE })).rejects.toThrow('已經過去')
    const after = await timeboxRemoveBlock({ blockId: record.id, date: DATE })
    expect(outline(after)).toEqual(outline(plan))
  })

  it('a planned day after today uses the placement rules with nothing past; its proposals are checked against that day', async () => {
    await timeboxCommitPlan({ date: TOMORROW, focus: [], addFocus: [{ title: '剪輯', estimateMinutes: 60 }] })
    current = hm('15:00')
    interaction('q1', current - 60_000, { taskId: 'x' })
    const reply = await timeboxAddItem({ item: newItem({ title: '回信', estimateMinutes: 30 }), date: TOMORROW })
    expect(reply).toMatchObject({ kind: 'applied', note: '已加入 11 月 10 日 上午10:40 – 11:10' })
    expect(timeboxDay({ date: TOMORROW })!.blocks.some(block => block.fragmentIds.includes('interaction:q1'))).toBe(false)
    expect(timeboxDay({ date: DATE })).toBeNull()

    const urgent = proposalOf(await timeboxAddItem({ item: newItem({ title: '急件', priority: 'high' }), date: TOMORROW }))
    expect(urgent).toMatchObject({ date: TOMORROW, arrivedFragmentIds: [] })
    expect(urgent.preview!.blocks.find(block => block.title === '急件')).toMatchObject({ start: 570, end: 630 })
    const applied = await timeboxApplyReplan({ proposalId: urgent.id })
    expect(applied.date).toBe(TOMORROW)
    expect(applied.blocks.find(block => block.title === '急件')).toMatchObject({ start: 570, own: true })

    const second = proposalOf(await timeboxAddItem({ item: newItem({ title: '另一件急件', priority: 'high' }), date: TOMORROW }))
    const edit = applied.blocks.find(block => block.title === '回信')!
    expect(await timeboxResizeBlock({ blockId: edit.id, start: edit.start, end: edit.end - 10, date: TOMORROW })).toMatchObject({ kind: 'applied' })
    await expect(timeboxApplyReplan({ proposalId: second.id })).rejects.toMatchObject({ code: 'timebox_stale_proposal' })

    const later = proposalOf(await timeboxAddItem({ item: newItem({ title: '第三件急件', priority: 'high' }), date: TOMORROW }))
    current = instantAt('2026-11-11', 9 * 60)
    await expect(timeboxApplyReplan({ proposalId: later.id })).rejects.toMatchObject({ code: 'timebox_stale_proposal' })
  })
})

it('publishes only planner methods, leaving calendar authorization to the host', async () => {
  expect(Object.keys(handlers)).toEqual([
    'timebox.planningDraft', 'timebox.commitPlan', 'timebox.day', 'timebox.now',
    'timebox.complete', 'timebox.extend', 'timebox.report', 'timebox.applyReplan',
    'timebox.discardReplan', 'timebox.startNext', 'timebox.pullFragment', 'timebox.reclassify',
    'timebox.guessItem', 'timebox.dayView', 'timebox.addItem', 'timebox.resizeBlock', 'timebox.removeBlock',
    'timebox.scheduleRules', 'timebox.saveScheduleRule', 'timebox.removeScheduleRule', 'timebox.saveSettings'
  ])
  expect(handlers['timebox.scheduleRules']()).toEqual(timeboxScheduleRules())
  await expect(handlers['timebox.saveSettings']({ workStart: -1 })).rejects.toBeInstanceOf(ValidationError)
  await expect(handlers['timebox.saveSettings']({ workStart: 465 })).resolves.toMatchObject({ workStart: 465 })
})

it('upgrades partial Timebox schemas once without losing rows or repeating a table survey', () => {
  const db = new Database(':memory:')
  try {
    db.exec(`CREATE TABLE timebox_settings (id TEXT PRIMARY KEY, work_start INTEGER NOT NULL, work_end INTEGER NOT NULL,
      lunch_start INTEGER, lunch_end INTEGER, buffer_minutes INTEGER NOT NULL, split_minutes INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, rest_minutes INTEGER NOT NULL DEFAULT 15);
      INSERT INTO timebox_settings VALUES ('user', 480, 900, NULL, NULL, 5, 60, 0, 45)`)
    const migrate = () => {
      const reads: string[] = [], writes: string[] = []
      db.transaction(() => migrateTimebox({
        prepare(sql) { reads.push(sql); return db.prepare(sql) },
        exec(sql) { writes.push(sql); db.exec(sql) }
      })).immediate()
      expect(reads).toHaveLength(4)
      expect(new Set(reads).size).toBe(4)
      expect(db.prepare('SELECT rest_after_minutes, rest_minutes FROM timebox_settings').get())
        .toEqual({ rest_after_minutes: 120, rest_minutes: 45 })
      return writes.filter(sql => sql.startsWith('ALTER TABLE'))
    }
    expect(migrate()).toHaveLength(12)
    expect(migrate()).toEqual([])
  } finally { db.close() }
})
