// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { dayStart, shiftDate } from '@atelier-main/atelier-owner-scoreboard'
import { createVerdict } from '../src/verdict'
import { installOwnerMetrics } from './install'
import { experimentVerdictHost } from '@atelier-main/context-experiment-feature'
import type { ContextExperiment } from '@atelier-shared/contracts/context-experiments'
type ExperimentSubject = Pick<ContextExperiment, 'scope' | 'filter' | 'primaryMetric' | 'expectedDirection' | 'minRelativeChange' | 'guardrails' | 'startedAt'>
const { evaluateGuardrails, evaluatePrimary, inputMoments, judgeRate, primaryResult } = createVerdict(experimentVerdictHost)

const HOUR = 3_600_000, MIN = 60_000
const START_DATE = '2026-11-16'
const at = (date: string, hour = 12) => dayStart(date) + hour * HOUR
const START = at(START_DATE)
let db: Database.Database, seq = 0
beforeEach(() => { installOwnerMetrics(); db = migratedMemoryDb(); seq = 0 })
afterEach(() => db.close())

function request(kind: string, runtime: string, when: number, input: number, run: string, patch: { depth?: number; ownerId?: string } = {}) {
  db.prepare(`INSERT INTO model_requests (id, runtime, at, home, root_session_id, thread_id, depth, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
    reasoning_tokens, kind, stage_record_id, chat_turn_id, owner_id, created_at) VALUES (?, ?, ?, 'h', 'root', 'thread', ?, ?, 0, 0, 0, 0, ?, ?, ?, ?, 0)`)
    .run(`req-${++seq}`, runtime, when, patch.depth ?? 0, input, kind, kind === 'stage' ? run : null, kind === 'stage' ? null : run, patch.ownerId ?? null)
}
/** One run: a first request of `first` tokens, then a larger follow-up. */
function run(kind: string, runtime: string, when: number, first: number, patch: { ownerId?: string } = {}) {
  const key = `run-${++seq}`
  request(kind, runtime, when, first, key, patch)
  request(kind, runtime, when + 1000, first * 2, key, patch)
  return key
}
/** `count` runs one minute apart from `from`, `mean` ± a deterministic spread. */
function runs(runtime: string, from: number, count: number, mean: number, kind = 'stage') {
  for (let i = 0; i < count; i++) run(kind, runtime, from + i * MIN, mean + ((i % 5) - 2) * 500)
}
const subject = (patch: Partial<ExperimentSubject> = {}): ExperimentSubject => ({
  scope: 'stage', filter: null, primaryMetric: 'first_request_input', expectedDirection: 'down', minRelativeChange: 0.05,
  guardrails: ['stage_failures'], startedAt: START, ...patch
})

describe('input metrics', () => {
  it('takes the first depth-0 request of each run per runtime and kind, skipping runs begun before the range', () => {
    run('stage', 'claude', START + MIN, 30_000)
    run('stage', 'codex', START + MIN, 18_000)
    run('user_chat', 'codex', START + MIN, 9_000)
    request('stage', 'claude', START + 2 * MIN, 99_000, 'sub', { depth: 1 })
    const early = run('stage', 'claude', START - 10, 1_000)
    request('stage', 'claude', START + 3 * MIN, 77_000, early)
    const stage = inputMoments(db, 'stage', null, 'first_request_input', START, START + HOUR)
    expect(Object.fromEntries([...stage].map(([k, m]) => [k, m.sum / m.n]))).toEqual({ 'claude/stage': 30_000, 'codex/stage': 18_000 })
    expect([...inputMoments(db, 'all', null, 'first_request_input', START, START + HOUR).keys()].sort()).toEqual(['claude/stage', 'codex/stage', 'codex/user_chat'])
    // Per request: both claude run requests, the early run's second request and its 77K follow-up (depth 1 excluded).
    expect(inputMoments(db, 'stage', null, 'input_per_request', START, START + HOUR).get('claude/stage')).toMatchObject({ n: 4 })
  })

  it('standardizes groups so a runtime mix shift is not an effect, and finds a real drop', () => {
    runs('claude', START - 2 * HOUR, 80, 30_000)
    runs('codex', START - 2 * HOUR, 20, 18_000)
    runs('claude', START + MIN, 20, 30_000)
    runs('codex', START + MIN, 80, 18_000)
    const shifted = primaryResult(db, subject(), 'first_request_input', null, START + 2 * HOUR)
    expect(shifted).toMatchObject({ improved: false, worsened: false })
    expect(shifted.relativeChange).toBeCloseTo(0, 6)
    db.prepare('DELETE FROM model_requests WHERE at >= ?').run(START)
    runs('claude', START + MIN, 60, 20_000)
    runs('codex', START + MIN, 60, 17_000)
    const dropped = primaryResult(db, subject(), 'first_request_input', null, START + 2 * HOUR)
    expect(dropped.improved).toBe(true)
    expect(dropped.relativeChange!).toBeLessThan(-0.2)
  })
})

describe('primary by data volume', () => {

  it('counts extended baselines only when the stratum becomes ready', () => {
    runs('claude', START - 5 * HOUR, 20, 30_000)
    runs('codex', START - 5 * HOUR, 10, 10_000)
    runs('claude', START + MIN, 19, 21_000)
    runs('codex', START + MIN, 30, 11_000)
    const read = () => primaryResult(db, subject(), 'first_request_input', START - HOUR, START + 3 * HOUR)
    expect(read()).toMatchObject({ settled: false, readyShare: 0, baselineContaminated: false, before: null })
    run('stage', 'claude', START + HOUR, 21_000)
    expect(read()).toMatchObject({ settled: true, readyShare: 1, baselineContaminated: true, before: 30_000 })
  })

  it('lets a rare group fall out once the others hold the ready share, and ignores groups with no baseline', () => {
    runs('claude', START - 5 * HOUR, 30, 30_000)
    runs('codex', START - 5 * HOUR, 30, 18_000)
    runs('claude', START + MIN, 100, 21_000)
    runs('codex', START + MIN, 15, 17_000)
    runs('codex', START + MIN, 50, 9_000, 'task_chat') // no baseline at all
    const pending = primaryResult(db, subject({ scope: 'all' }), 'first_request_input', null, START + 3 * HOUR)
    expect(pending).toMatchObject({ settled: false })
    expect(pending.readyShare!).toBeCloseTo(100 / 115, 3)
    expect(pending.strata.find(s => s.key === 'codex/task_chat')).toMatchObject({ noBaseline: true, ready: false })
    runs('claude', START + 2 * HOUR, 50, 21_000)
    const settled = primaryResult(db, subject({ scope: 'all' }), 'first_request_input', null, START + 4 * HOUR)
    expect(settled).toMatchObject({ settled: true, improved: true })
    expect(settled.strata.filter(s => s.ready).map(s => s.key)).toEqual(['claude/stage'])
  })

  it.each([
    [21_000, 'keep'],
    [36_000, 'worse']
  ])('decides %i-token after runs as %s', (after, decision) => {
    runs('claude', START - 3 * HOUR, 30, 30_000)
    runs('claude', START + MIN, 30, after)
    expect(evaluatePrimary(db, subject(), null, START + HOUR).decision).toBe(decision)
  })
})

describe('guardrail rule', () => {
  it.each([
    [{ numerator: 10, denominator: 100 }, { numerator: 25, denominator: 100 }, { sufficient: true, regressed: true }],
    [{ numerator: 20, denominator: 100 }, { numerator: 10, denominator: 100 }, { sufficient: true, regressed: false }],
    [{ numerator: 0, denominator: 50 }, { numerator: 8, denominator: 50 }, { sufficient: true, regressed: true }]
  ])('judges %o -> %o', (before, after, expected) => {
    const side = (s: { numerator: number; denominator: number }) => ({ ...s, rate: s.numerator / s.denominator })
    expect(judgeRate(side(before), side(after))).toEqual(expected)
  })
})

describe('guardrails while watching', () => {
  const dates = (from: string, count: number) => Array.from({ length: count }, (_, i) => shiftDate(from, i))
  function stageDays(from: string, days: number, perDay: number, failed: number) {
    db.prepare("INSERT OR IGNORE INTO tasks (id, title, status, created_at, updated_at) VALUES ('t', 't', 'in_progress', 0, 0)").run()
    for (const date of dates(from, days)) for (let i = 0; i < perDay; i++) {
      db.prepare("INSERT INTO task_stage_records (id, task_id, node_id, status, attempt, created_at, completed_at) VALUES (?, 't', 'node', ?, 1, 0, ?)").run(`rec-${++seq}`, i < failed ? 'failed' : 'done', at(date, 1 + i * 0.2))
    }
  }
  const now = at('2026-11-20')

  it('flags a hard regression with its numbers and leaves the start day out', () => {
    stageDays('2026-11-09', 7, 10, 1); stageDays(START_DATE, 1, 10, 10); stageDays('2026-11-17', 3, 10, 4)
    const g = evaluateGuardrails(db, subject(), null, START, now)
    expect(g.after).toEqual({ from: '2026-11-17', to: '2026-11-19' })
    expect(g.guardrails[0]).toMatchObject({ key: 'stage_failures', class: 'hard', before: { numerator: 7, denominator: 70 }, after: { numerator: 12, denominator: 30 }, sufficient: true, regressed: true, contaminated: false })
    expect(g.hardRegressed).toEqual(['stage_failures 0.100 (7/70) -> 0.400 (12/30)'])
    expect(g.softRegressed).toEqual([])
  })

  it('is insufficient until each side has enough events, and restarts from watchFrom', () => {
    stageDays('2026-11-09', 7, 10, 1); stageDays('2026-11-17', 1, 5, 0)
    expect(evaluateGuardrails(db, subject(), null, START, now)).toMatchObject({ allSufficient: false, hardRegressed: [] })
    stageDays('2026-11-18', 2, 10, 1)
    expect(evaluateGuardrails(db, subject(), null, START, now).allSufficient).toBe(true)
    expect(evaluateGuardrails(db, subject(), null, at('2026-11-19', 3), now).after).toEqual({ from: '2026-11-20', to: '2026-11-19' })
  })
})

describe('guardrail cursors', () => {
  it('streams all review and chat rows and closes each cursor before opening the next', () => {
    let busy = false, consumed = 0
    const cursorDb = {
      prepare(sql: string) {
        expect(busy).toBe(false)
        return {
          *iterate(start: number) {
            busy = true
            try {
              const date = start + HOUR
              if (sql.includes('work_units')) yield { credited_at: date, rework_rounds: 2 }
              else if (sql.includes('agent_interactions')) yield { created_at: date }
              else { yield { at: date }; yield { at: date } }
              consumed++
            } finally { busy = false }
          }
        }
      }
    } as unknown as Database.Database
    const result = evaluateGuardrails(cursorDb, subject({ guardrails: ['review_rounds', 'chat_asks'] }), null, START, at('2026-11-20'))
    expect(consumed).toBe(6)
    expect(result.guardrails.map(g => [g.before.rate, g.after.rate])).toEqual([[2, 2], [0.5, 0.5]])
  })
})
