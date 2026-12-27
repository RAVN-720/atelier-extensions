import {beforeEach as beforeMetrics} from 'vitest'
import {registerOwnerMetrics} from './extension'
beforeMetrics(registerOwnerMetrics)
// @vitest-environment node
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildOwnerScoreboard, dayStart, ownerBetVerdict, ownerCounterDays, ownerOwnAsks, ownerRate, settleOwnerBet, shiftDate, verdictReadyAt } from './modules/atelier-owner-scoreboard'
import type { OwnerBet } from '@atelier-shared/contracts/atelier-owner'
import { attentionMs, buildOwnerKpi, judgeOwnerBet, OWNER_KPI_RULES } from './modules/owner-kpi'
import { WORK_POINTS_VERSION } from './modules/work-points-v2'

const HOUR = 3_600_000
let db: Database.Database, seq = 0
const at = (date: string, hour = 12) => dayStart(date) + hour * HOUR
const id = (prefix: string) => `${prefix}-${++seq}`

beforeEach(() => { db = migratedMemoryDb(); seq = 0 })
afterEach(() => db.close())

function task(taskId: string, status = 'in_progress', completedAt: number | null = null) {
  db.prepare('INSERT INTO tasks (id, title, status, created_at, updated_at, completed_at) VALUES (?, ?, ?, 0, 0, ?)').run(taskId, taskId, status, completedAt)
}
function record(taskId: string, completedAt: number, patch: { status?: string; attempt?: number; errorCode?: string | null; visitId?: string | null; nodeId?: string; decidedBy?: string } = {}) {
  const recordId = id('record')
  db.prepare(`INSERT INTO task_stage_records (id, task_id, node_id, status, attempt, error_code, visit_id, decided_by, created_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(recordId, taskId, patch.nodeId ?? 'node', patch.status ?? 'done', patch.attempt ?? 1, patch.errorCode ?? null,
    patch.visitId ?? null, patch.decidedBy ?? null, completedAt - 1000, completedAt)
  return recordId
}
function ask(createdAt: number, patch: { taskId?: string | null; conversationId?: string | null; scope?: string } = {}) {
  const askId = id('ask')
  db.prepare(`INSERT INTO agent_interactions (id, request_key, scope_kind, scope_id, scope_version, task_id, conversation_id, title, html, created_at, updated_at)
    VALUES (?, ?, ?, 'scope', 'v', ?, ?, 'Question', '<form></form>', ?, ?)`).run(askId, askId, patch.scope ?? 'workflow-stage', patch.taskId ?? null, patch.conversationId ?? null, createdAt, createdAt)
}
function end(endedAt: number, askClass: string, source: Record<string, unknown>) {
  const endId = id('end')
  const body = { end: { id: endId, host: 'h', sessionId: null, endedAt, outcome: 'awaiting_user', locator: '', evidence: '', incomplete: false, turnId: '', ...source }, status: 'assessed', attempts: 1, nextAt: 0, ask: askClass }
  db.prepare('INSERT INTO workflow_incident_ends VALUES (?, ?, ?, ?, ?, ?)').run(endId, 'h', endedAt, 'assessed', 0, JSON.stringify(body))
}
function conversation(conversationId: string, taskId: string | null = null) {
  db.prepare('INSERT INTO conversations (id, task_id, title, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(conversationId, taskId, conversationId)
}
describe('owner counters', () => {
  it('reuses only the previous seven complete days and keeps counters separate per task', () => {
    const D = '2026-10-20'
    const first = at(shiftDate(D, -7)), last = at(shiftDate(D, -1))
    task('a', 'done', first)
    task('b', 'done', last)
    for (const visitId of ['x', 'y', 'y', 'z']) record('a', first, { visitId })
    record('b', last, { status: 'failed', errorCode: 'account_removed', attempt: 2 })
    record('b', last, { status: 'failed' })
    record('b', at(D), { status: 'failed' })
    record('b', at(shiftDate(D, -8)), { status: 'failed' })
    const usage = db.prepare("INSERT INTO token_usage_events (id, source, source_id, ref_id, input_tokens, started_at, created_at, updated_at) VALUES (?, 'task', ?, ?, ?, 0, 0, 0)")
    usage.run('u1', 'a', '1', 11)
    usage.run('u2', 'a', '2', 17)
    usage.run('u3', 'b', '3', 19)
    for (const days of [1, 7, 8, 14]) {
      const board = buildOwnerScoreboard(db, { now: at(D), days })
      expect(board.rates.stage_failures).toEqual({ numerator: 1, denominator: 6, rate: 1 / 6, days: 7 })
      expect(board.rates.stage_retries.numerator).toBe(1)
      if (days >= 8) {
        expect(board.counters.user[7]).toMatchObject({ inputTokens: 28, taskReworks: 2 })
        expect(board.counters.user[1]).toMatchObject({ inputTokens: 19, taskReworks: 0 })
      }
    }
  })

  it('counts only the requested seven owner days without reading unrelated reports', () => {
    const today = '2026-10-20', first = dayStart(shiftDate(today, -6)), end = dayStart(shiftDate(today, 1))
    db.prepare("INSERT INTO owner_conversations (conversation_id, created_at) VALUES ('owner-chat', 0)").run()
    conversation('owner-chat')
    conversation('other-chat')
    for (const at of [first - 1, first, end - 1, end]) ask(at, { conversationId: 'owner-chat' })
    ask(first, { conversationId: 'owner-chat', scope: 'chat-turn' })
    ask(first, { conversationId: 'other-chat' })
    ask(first, {})
    expect(ownerCounterDays(db, shiftDate(today, -6), today).ownerAsks).toBe(3)
    db.prepare('INSERT INTO workflow_incident_ends VALUES (?, ?, ?, ?, ?, ?)').run('unrelated', 'h', first, 'assessed', 0, JSON.stringify({ ask: 'avoidable_wrong_workflow', end: null }))
    expect(ownerOwnAsks(db, at(today))).toBe(3)
  })

  it('releases a failed assessment cursor before the next write', () => {
    const D = '2026-10-20'
    db.prepare('INSERT INTO workflow_incident_ends VALUES (?, ?, ?, ?, ?, ?)').run('bad', 'h', at(D), 'assessed', 0, JSON.stringify({ ask: 'avoidable_wrong_workflow', end: null }))
    expect(() => ownerCounterDays(db, D, D)).toThrow()
    db.prepare('DELETE FROM workflow_incident_ends').run()
    expect(ownerCounterDays(db, D, D).user[0].avoidableAsks).toBe(0)
  })

  it('counts each owner day and splits user from owner work', () => {
    const D = '2026-10-20'
    task('user-task', 'done', at(D, 20)); task('owner-task', 'done', at(D, 21)); task('other')
    db.prepare("INSERT INTO owner_task_links VALUES ('owner-task', 'bet', 'req', 0)").run()
    db.prepare("INSERT INTO owner_conversations (conversation_id, created_at) VALUES ('owner-chat', 0)").run()
    conversation('owner-chat'); conversation('owner-task-chat', 'owner-task'); conversation('user-chat')

    const stageRecord = record('user-task', at(D, 10), { visitId: 'v1', nodeId: 'n1' })
    record('user-task', at(D, 11), { status: 'failed', attempt: 2, visitId: 'v2', nodeId: 'n1' })
    record('user-task', at(D, 23.5), { status: 'failed', errorCode: 'awaiting_user', visitId: 'v3', nodeId: 'n2' })
    record('user-task', at(D, 12), { decidedBy: 'human', visitId: 'v3', nodeId: 'n2' })
    record('user-task', at(shiftDate(D, 1), 0.5), { visitId: 'v4', nodeId: 'n3' })
    record('owner-task', at(D, 9))

    ask(at(D, 9), { taskId: 'user-task' })
    ask(at(D, 9), { scope: 'chat-turn', conversationId: 'user-chat' })
    ask(at(D, 9), { scope: 'chat-turn', conversationId: 'owner-chat' })
    ask(at(D, 9), { scope: 'chat-turn', conversationId: 'owner-task-chat' })

    end(at(D, 13), 'avoidable_wrong_workflow', { source: 'atelier-stage', turnId: stageRecord })
    end(at(D, 13), 'legitimate_decision', { source: 'atelier-stage', turnId: stageRecord })
    end(at(D, 14), 'avoidable_missing_context', { source: 'operator-task', inspectionTaskId: 'owner-task' })
    db.prepare("INSERT INTO token_usage_events (id, source, source_id, ref_id, input_tokens, started_at, created_at, updated_at) VALUES ('u1', 'task', 'user-task', 'r', 1000, 0, 0, 0)").run()

    const counts = ownerCounterDays(db, D, shiftDate(D, 1))
    expect(counts.user.map(day => day.date)).toEqual([shiftDate(D, 1), D])
    expect(counts.user[1]).toEqual({ date: D, origin: 'user', stageRecords: 3, stageFailures: 1, stageRetries: 1, asks: 2, avoidableAsks: 1, tasksDone: 1, taskReworks: 1, inputTokens: 1000 })
    expect(counts.owner[1]).toMatchObject({ stageRecords: 1, asks: 1, avoidableAsks: 1, tasksDone: 1, taskReworks: 0 })
    expect(counts.user[0]).toMatchObject({ stageRecords: 1 })
    expect(counts.ownerAsks).toBe(1)

    expect(ownerRate('asks', counts.user)).toEqual({ numerator: 2, denominator: 4, rate: 5, days: 2 })
    expect(ownerRate('stage_failures', counts.user)).toEqual({ numerator: 1, denominator: 4, rate: 0.25, days: 2 })
    expect(ownerRate('task_reworks', counts.owner)).toEqual({ numerator: 0, denominator: 1, rate: 0, days: 2 })
    expect(ownerRate('stage_retries', [])).toEqual({ numerator: 0, denominator: 0, rate: null, days: 0 })
  })
})

describe('bet verdicts', () => {
  const L = '2026-10-10'
  const landedAt = at(L, 12)
  const bet = (patch: Partial<OwnerBet> = {}): OwnerBet => ({ id: 'bet', requestId: 'r', title: 'Fewer failures', hypothesis: 'h', counter: 'stage_failures',
    expectedEffect: 'e', signalIds: [], status: 'landed', changes: [], counterCommit: 'K', openedAt: landedAt - HOUR, landedAt, checkAt: null, closedAt: null, ...patch })
  function day(date: string, total: number, failures: number) {
    task(`t-${date}`)
    for (let i = 0; i < total; i++) record(`t-${date}`, at(date, 10), { status: i < failures ? 'failed' : 'done' })
  }
  function window(offsets: number[], total: number, failures: number) { for (const offset of offsets) day(shiftDate(L, offset), total, failures) }
  const before = [-7, -6, -5, -4, -3, -2, -1], after = [1, 2, 3, 4, 5, 6, 7]
  const ready7 = verdictReadyAt(landedAt, 7)
  const v = (counter = 'K') => ({ counter })

  it('stays pending until the after window and its grace period are complete', () => {
    window(before, 20, 10); window(after, 20, 2)
    expect(ready7).toBe(dayStart(shiftDate(L, 8)) + 12 * HOUR)
    const early = ownerBetVerdict(db, bet(), ready7 - 1, v())
    expect(early.verdict).toBe('pending')
    expect(settleOwnerBet(bet(), early, ready7 - 1)).toMatchObject({ status: 'landed', checkAt: ready7 })
  })

  const improved = () => { window(before, 20, 10); window(after, 20, 2) }
  it.each([
    ['effective at >=30% and >=2 standard errors with enough events', improved, {}, v(),
      { verdict: 'effective', measurementChanged: false, before: { numerator: 70, denominator: 140, rate: 0.5 }, after: { numerator: 14, denominator: 140 } },
      { status: 'closed', closedAt: ready7, checkAt: null }],
    ['regressed when the counter worsens, and stays landed for a revert', () => { window(before, 20, 4); window(after, 20, 12) }, {}, v(),
      { verdict: 'regressed', reason: expect.stringContaining('stage_failures worsened') }, { status: 'landed', checkAt: null, measurement: { verdict: 'regressed' } }]
  ])('is %s', (_name, setup, patch, version, expected, settled) => {
    setup()
    const result = ownerBetVerdict(db, bet(patch), ready7, version)
    expect(result).toMatchObject(expected)
    if (settled) expect(settleOwnerBet(bet(patch), result, ready7)).toMatchObject(settled)
  })

  it('extends to 14 days when a side has fewer than 20 events, then decides or gives up', () => {
    window(before, 1, 0); window(after, 1, 0)
    const extended = ownerBetVerdict(db, bet(), ready7, v())
    expect(extended.verdict).toBe('pending')
    expect(settleOwnerBet(bet(), extended, ready7).checkAt).toBe(verdictReadyAt(landedAt, 14))
    const ready14 = verdictReadyAt(landedAt, 14)
    expect(ownerBetVerdict(db, bet(), ready14, v())).toMatchObject({ verdict: 'inconclusive', reason: expect.stringContaining('Insufficient data at day 14') })
    window([-14, -13, -12, -11, -10, -9, -8], 3, 2); window([8, 9, 10, 11, 12, 13, 14], 3, 0)
    // 14-day sides: before 14/28 failed, after 0/28.
    expect(ownerBetVerdict(db, bet(), ready14, v())).toMatchObject({ verdict: 'effective', before: { numerator: 14, denominator: 28 }, after: { numerator: 0, denominator: 28 } })
  })
})

describe('owner KPI', () => {
  const MIN = 60_000
  /** A work points v2 row delivered at `liveAt`, requested `leadHours` before. */
  function credit(liveAt: number, points: number, leadHours: number, patch: { origin?: string; project?: string | null; state?: string; version?: string; size?: number } = {}) {
    db.prepare(`INSERT INTO work_points_v2 (task_id, version, state, points, credited_points, live_at, requested_at, origin_kind, project_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`).run(id('task'), patch.version ?? WORK_POINTS_VERSION, patch.state ?? 'credited', patch.size ?? points, points, liveAt, liveAt - leadHours * HOUR,
      patch.origin ?? 'user', patch.project === undefined ? 'p1' : patch.project)
  }
  const presence = (...times: number[]) => { for (const t of times) db.prepare("INSERT INTO user_presence (surface, at) VALUES ('desktop', ?)").run(t) }
  const order = (projectIds: string[], setAt: number) => db.prepare("INSERT OR REPLACE INTO owner_state (id, body) VALUES ('project-priorities', ?)").run(JSON.stringify({ projectIds, setAt }))

  it('discards an interrupted ledger before the next board and never replays its cursor', () => {
    const now = at('2026-10-20')
    credit(at('2026-10-18'), 5, 10)
    let opened = 0, closed = 0
    const failing = new Proxy(db, {
      get(target, key) {
        if (key !== 'prepare') return Reflect.get(target, key)
        return (sql: string) => {
          const statement = target.prepare(sql)
          if (!sql.includes('credited_points AS points')) return statement
          return {
            *iterate(...params: unknown[]) {
              opened++
              try {
                for (const row of statement.iterate(...params)) {
                  yield row
                  throw new Error('interrupted ledger')
                }
              } finally { closed++ }
            },
            all() { throw new Error('unexpected replay') }
          }
        }
      }
    })
    expect(() => buildOwnerKpi(failing, now)).toThrow('interrupted ledger')
    expect([opened, closed]).toEqual([1, 1])
    expect(buildOwnerKpi(db, now).rolling7).toMatchObject({ points: 5, tasks: 1 })
  })

  it('counts overlapping attention beats once and cuts the last at the day end', () => {
    expect(attentionMs([0, 2 * MIN, 20 * MIN], 22 * MIN)).toBe(2 * MIN + 5 * MIN + 2 * MIN)
    expect(attentionMs([], 0)).toBe(0)
  })

  it('computes the four KPIs over the last 7 complete days and by week, from credited v2 points only', () => {
    const now = at('2026-10-20')
    credit(at('2026-10-14'), 1, 2)
    credit(at('2026-10-15'), 3, 4, { origin: 'owner', project: 'p2' })
    credit(at('2026-10-16'), 8, 24)
    credit(at('2026-10-17'), 13, 72, { origin: 'atelier', project: null })
    credit(at('2026-10-18'), 5, 10, { project: 'p3' })
    // Not in the 7-day window: today, and before it.
    credit(at('2026-10-20'), 1, 1); credit(at('2026-10-12'), 2, 1)
    // Never counted: covered by another task, not yet judged, judged at another version.
    credit(at('2026-10-16'), 0, 1, { state: 'covered' }); credit(at('2026-10-16'), 8, 1, { state: 'pending' }); credit(at('2026-10-16'), 8, 1, { version: 'v2/old' })
    presence(at('2026-10-14', 10), at('2026-10-14', 10) + 2 * MIN, at('2026-10-15'))
    order(['p1', 'p2'], 0)

    const board = buildOwnerKpi(db, now)
    expect(board.rolling7).toMatchObject({
      from: '2026-10-13', to: '2026-10-19', points: 30, tasks: 5,
      leadTimeHours: 10,
      leadTimeBuckets: { small: { medianHours: 3, tasks: 2 }, medium: { medianHours: 17, tasks: 2 }, large: { medianHours: 72, tasks: 1 } },
      selfPoints: 16
    })
    expect(board.rolling7.attentionHours).toBeCloseTo(12 / 60, 9)
    expect(board.rolling7.pointsPerAttentionHour).toBeCloseTo(150, 9)
    expect(board.rolling7.selfShare).toBeCloseTo(16 / 30, 9)
    // p1 9 x 1 + p2 3 x 1/2 + p3 5 x 1/3 + no project 13 x 1/3.
    expect(board.rolling7.progress).toBeCloseTo(16.5, 9)
    expect(board.rolling7.projects[0]).toMatchObject({ projectId: 'p1', points: 9, weight: 1 })
    expect(board.days[0]).toMatchObject({ date: '2026-10-19', points: 30 })
    // 2026-10-20 is a Tuesday: this week so far, then the full week before.
    expect(board.weeks.slice(0, 2).map(w => [w.from, w.to, w.points, w.tasks])).toEqual([['2026-10-19', '2026-10-20', 1, 1], ['2026-10-12', '2026-10-18', 32, 6]])
    expect(board).toMatchObject({ version: WORK_POINTS_VERSION, priorities: { projectIds: ['p1', 'p2'] } })
  })

  describe('KPI bet verdicts', () => {
    const L = '2026-10-10'
    const landedAt = at(L, 12)
    const ready7 = verdictReadyAt(landedAt, 7), ready14 = verdictReadyAt(landedAt, 14)
    const bet = (patch: Partial<OwnerBet> = {}): OwnerBet => ({ id: 'bet', requestId: 'r', title: 'Faster delivery', hypothesis: 'h', counter: 'lead_time',
      expectedEffect: 'e', signalIds: [], status: 'landed', changes: [], counterCommit: 'K', openedAt: landedAt - HOUR, landedAt, checkAt: null, closedAt: null, ...patch })
    /** Two credited tasks a day on each side, with these lead times in hours. */
    function side(offsets: number[], leads: number[], patch: { project?: string } = {}) {
      for (const offset of offsets) for (const lead of leads) credit(at(shiftDate(L, offset)), 5, lead, patch)
    }
    const before = [-7, -6, -5, -4, -3, -2, -1], after = [1, 2, 3, 4, 5, 6, 7]
    const v = (counter = 'K') => ({ counter })

    it.each([
      ['effective when lead time falls >=30% and >=2 standard errors', () => { side(before, [20, 30]); side(after, [5, 8]) }, {}, v(),
        { verdict: 'effective', measurementChanged: false, before: { denominator: 14, rate: 25 }, after: { denominator: 14, rate: 6.5 } }],
      ['ineffective when lead time barely moves', () => { side(before, [20, 30]); side(after, [19, 29]) }, {}, v(), { verdict: 'ineffective' }],
      ['inconclusive when the user reordered projects after a project progress bet landed', () => {
        side(before, [1, 1]); side(after, [1, 1, 1, 1]); order(['p1'], landedAt + HOUR)
      }, { counter: 'project_progress' }, v(), { verdict: 'inconclusive', measurementChanged: true, reason: expect.stringContaining('project order') }],
      ['settled on its counter when the bet targets a counter', () => {}, { counter: 'stage_failures' }, v(),
        { counter: 'stage_failures', reason: expect.stringContaining('Fewer than 20') }]
    ])('is %s', (_name, setup, patch, version, expected) => {
      setup()
      expect(judgeOwnerBet(db, bet(patch as Partial<OwnerBet>), ready7, version)).toMatchObject(expected)
    })

    it(`waits for ${OWNER_KPI_RULES.minTasks} credited tasks a side, extends to 14 days, then gives up`, () => {
      side(before, [20]); side(after, [5])
      expect(judgeOwnerBet(db, bet(), ready7 - 1, v())).toMatchObject({ verdict: 'pending' })
      expect(judgeOwnerBet(db, bet(), ready7, v())).toMatchObject({ verdict: 'pending', reason: expect.stringContaining('extend to 14 days') })
      expect(judgeOwnerBet(db, bet(), ready14, v())).toMatchObject({ verdict: 'inconclusive', reason: expect.stringContaining('Insufficient data at day 14') })
      side([-14, -13, -12, -11, -10, -9, -8], [30]); side([8, 9, 10, 11, 12, 13, 14], [8])
      expect(judgeOwnerBet(db, bet(), ready14, v())).toMatchObject({ verdict: 'effective', before: { denominator: 14 }, after: { denominator: 14 } })
    })
  })
})
