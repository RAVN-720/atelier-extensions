import { installExperiments } from './install'
import { createController } from '../src/controller'
import { contextExperimentHost } from '@atelier-main/context-experiments'
import { SEED_LIVE_AT as LEAN_CONTEXT_LIVE_AT, SEED_PROFILE } from './seeds'
const { sweepContextExperiments } = createController(contextExperimentHost, { profile: () => SEED_PROFILE })
// @vitest-environment node
import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { dayStart, shiftDate } from '@atelier-main/atelier-owner-scoreboard'
import { cancelContextExperiment, enqueueContextExperiment, experimentInterim, getContextExperiment, listContextExperiments, switchState, type ExperimentDeps } from '@atelier-main/context-experiments'
import { listChangeRecords } from '@atelier-main/change-records'
import { completeExperimentReplay, getExperimentReplay, listExperimentReplays, startExperimentReplay } from '@atelier-main/context-replay-experiments'

const HOUR = 3_600_000, DAY = 24 * HOUR, MIN = 60_000
const at = (date: string, hour = 12) => dayStart(date) + hour * HOUR
const SEEDS = ['seed:lean-agent-context', 'seed:stage-outputs-window', 'seed:owner-ledger-summary', 'seed:listing-trims', 'seed:memory-owners-only', 'seed:minimal-instructions']
let db: Database.Database, dir: string, deps: ExperimentDeps & { notify: Mock<ExperimentDeps['notify']> }, seq = 0
beforeEach(() => { installExperiments();
  db = migratedMemoryDb(); seq = 0
  dir = mkdtempSync(join(tmpdir(), 'experiments-'))
  deps = { dir: () => dir, stamps: async () => ({ experiment: 'E' }), notify: vi.fn<ExperimentDeps['notify']>(), log: () => {} }
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

const bySlug = (slug: string) => listContextExperiments(db).find(e => e.slug === slug)!
const byId = (id: string) => getContextExperiment(db, id)!
const titles = () => listChangeRecords(db).map(r => r.title).reverse()
const base = { title: 'Stage window', hypothesis: 'Smaller prompts', switch: ['stage-outputs-window-on'], scope: 'stage' as const }
/** Mark the seeds as already handled so a test controls the whole queue. */
function noSeeds() {
  for (const seed of SEEDS) {
    db.prepare(`INSERT INTO context_experiments (id, request_id, fingerprint, slug, title, hypothesis, switch_mode, switch_files, scope, primary_metric, expected_direction,
      min_relative_change, guardrails, window_days, status, queue_order, created_at, updated_at) VALUES (?, ?, 'f', ?, 't', 'h', 'on-file', '[]', 'stage', 'first_request_input', 'down', 0.05, '[]', 7, 'canceled', 0, 0, 0)`).run(seed, seed, seed)
  }
}
function stageRuns(from: number, count: number, mean: number, runtime = 'claude') {
  for (let i = 0; i < count; i++) {
    const key = `run-${++seq}`
    db.prepare(`INSERT INTO model_requests (id, runtime, at, home, root_session_id, thread_id, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, kind, stage_record_id, created_at)
      VALUES (?, ?, ?, 'h', 'r', 't', ?, 0, 0, 0, 0, 'stage', ?, 0)`).run(key, runtime, from + i * MIN, mean + ((i % 5) - 2) * 400, key)
  }
}
function stageDays(from: string, days: number, perDay: number, failed: number) {
  db.prepare("INSERT OR IGNORE INTO tasks (id, title, status, created_at, updated_at) VALUES ('t', 't', 'in_progress', 0, 0)").run()
  for (let d = 0; d < days; d++) for (let i = 0; i < perDay; i++) {
    db.prepare("INSERT INTO task_stage_records (id, task_id, node_id, status, attempt, created_at, completed_at) VALUES (?, 't', 'n', ?, 1, 0, ?)").run(`rec-${++seq}`, i < failed ? 'failed' : 'done', at(shiftDate(from, d), 1 + i * 0.2))
  }
}
/** A kept_watching experiment started at `startedAt`, guarding stage failures only. */
function watched(slug: string, file: string, scope: 'stage' | 'all', startedAt: number) {
  const exp = enqueueContextExperiment(db, { ...base, requestId: slug, slug, title: slug, switch: [file], scope, guardrails: ['stage_failures'] }, 0)
  writeFileSync(join(dir, file), '')
  db.prepare("UPDATE context_experiments SET status='kept_watching', started_at=?, kept_at=?, watch_from=?, measurement_commit='E' WHERE id=?").run(startedAt, startedAt + HOUR, startedAt, exp.id)
  return exp.id
}

describe('seed and migration', () => {

  it('seeds nothing without a profile, and resolves profile seeds to the host switch files', async () => {
    await createController(contextExperimentHost).sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT + HOUR, deps)
    expect(listContextExperiments(db)).toEqual([])
    await sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT + HOUR, deps)
    expect(bySlug('listing-trims').switch.files).toEqual([contextExperimentHost.CLAUDE_LINEAR_KEPT_ONLY_ON_FILE, contextExperimentHost.CLAUDE_SKILLS_TRIM_ON_FILE, contextExperimentHost.CODEX_SKILLS_TRIM_ON_FILE])
    expect(bySlug('lean-agent-context').startedAt).toBe(LEAN_CONTEXT_LIVE_AT)
  })

  it('carries over rows from the day-window build: an old verdict is dropped, the requeued order is kept', async () => {
    await sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT + HOUR, deps)
    db.prepare("UPDATE context_experiments SET check_at=1, verdict=? WHERE slug='lean-agent-context'").run(JSON.stringify({ verdict: 'pending', reason: 'old', primary: {}, guardrails: [] }))
    cancelContextExperiment(db, bySlug('listing-trims').id)
    enqueueContextExperiment(db, { requestId: 'requeue:listing-trims-after-memory', slug: 'listing-trims-2', title: 'Listing trims', hypothesis: 'h', windowDays: 7,
      switch: [contextExperimentHost.CLAUDE_LINEAR_KEPT_ONLY_ON_FILE, 'claude-skills-trim-on', 'codex-skills-trim-on'], scope: 'all', primaryMetric: 'input_per_request' }, 0)
    expect(bySlug('lean-agent-context').verdict).toBeNull()
    await sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT + 2 * HOUR, deps)
    expect(listContextExperiments(db).map(e => [e.slug, e.status])).toEqual([
      ['lean-agent-context', 'running'], ['stage-outputs-window', 'queued'], ['owner-ledger-summary', 'queued'], ['listing-trims', 'canceled'],
      ['memory-owners-only', 'queued'], ['minimal-instructions', 'queued'], ['listing-trims-2', 'queued']
    ])
    expect(bySlug('lean-agent-context').verdict?.primary?.decision).toBe('pending')
  })
})

describe('primary flow', () => {
  it('keeps as soon as the runs show a drop, and starts the next non-overlapping experiments in the same sweep', async () => {
    const start = LEAN_CONTEXT_LIVE_AT
    await sweepContextExperiments(db, start + MIN, deps)
    stageRuns(start - 2 * HOUR, 30, 30_000)
    stageRuns(start + 2 * MIN, 25, 20_000)
    const now = start + 3 * HOUR
    await sweepContextExperiments(db, now, deps)
    expect(bySlug('lean-agent-context')).toMatchObject({ status: 'kept_watching', keptAt: now, verdict: { primary: { decision: 'keep' } } })
    expect(switchState(bySlug('lean-agent-context'), dir)).toBe('on')
    expect([bySlug('stage-outputs-window').status, bySlug('owner-ledger-summary').status]).toEqual(['running', 'running'])
    expect(existsSync(join(dir, 'stage-outputs-window-on')) && existsSync(join(dir, 'owner-ledger-summary-on'))).toBe(true)
    // memory-owners-only (all) waits for the running stage and owner ones, and holds the rest behind it.
    expect([bySlug('listing-trims').status, bySlug('memory-owners-only').status]).toEqual(['queued', 'queued'])
    expect(titles()).toEqual(expect.arrayContaining(['[experiment] kept Lean CLI context for agent runs', '[experiment] start Stage previous-outputs window']))
    expect(deps.notify).not.toHaveBeenCalled()
  })

  it('reverts a running experiment whose switch was changed outside the queue', async () => {
    await sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT + HOUR, deps)
    writeFileSync(join(dir, 'claude-lean-context-off'), '')
    await sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT + 2 * HOUR, deps)
    expect(bySlug('lean-agent-context').status).toBe('reverted')
    expect(switchState(bySlug('lean-agent-context'), dir)).toBe('off')
    expect(deps.notify).toHaveBeenCalledTimes(1)
  })
})

describe('watching', () => {
  const now = at('2026-11-20')

  it('reverts only the most recently started overlapping watched experiment on a hard regression, restarting the others', async () => {
    noSeeds()
    const older = watched('older', 'claude-lean-context-off', 'all', at('2026-11-16'))
    db.prepare("UPDATE context_experiments SET switch_mode='off-file' WHERE id=?").run(older)
    rmSync(join(dir, 'claude-lean-context-off'))
    const newer = watched('newer', 'stage-outputs-window-on', 'stage', at('2026-11-16', 14))
    stageDays('2026-11-09', 7, 10, 1); stageDays('2026-11-17', 3, 10, 4)
    await sweepContextExperiments(db, now, deps)
    expect(byId(newer)).toMatchObject({ status: 'reverted' })
    expect(existsSync(join(dir, 'stage-outputs-window-on'))).toBe(false)
    expect(byId(older)).toMatchObject({ status: 'kept_watching', watchFrom: now })
    expect(byId(older).notes.at(-1)).toContain('guardrail window restarted: overlapping newer was reverted for stage_failures 0.100 (2/20) -> 0.400 (12/30)')
    // newer's baseline starts at older's switch change, so it reached back two days for 20 events.
    expect(byId(newer).notes.at(-1)).toContain('reverted: hard guardrail regressed')
    expect(deps.notify).toHaveBeenCalledTimes(1)
    expect(deps.notify.mock.calls[0][3]).toContain('硬性指標')
  })

  it('notifies a soft regression once and keeps watching, then keeps once every guardrail is sufficient', async () => {
    noSeeds()
    const id = watched('soft', 'stage-outputs-window-on', 'stage', at('2026-11-16'))
    db.prepare("UPDATE context_experiments SET guardrails='[\"review_rounds\",\"stage_failures\"]' WHERE id=?").run(id)
    for (let d = 1; d <= 7; d++) for (let i = 0; i < 4; i++) {
      db.prepare("INSERT INTO work_units (task_id, origin, status, credited_at, rework_rounds, created_at, updated_at) VALUES (?, 'user', 'credited', ?, ?, 0, 0)").run(`b${d}${i}`, at(shiftDate('2026-11-16', -d)), 0)
      db.prepare("INSERT INTO work_units (task_id, origin, status, credited_at, rework_rounds, created_at, updated_at) VALUES (?, 'user', 'credited', ?, ?, 0, 0)").run(`a${d}${i}`, at(shiftDate('2026-11-16', d)), 2)
    }
    stageDays('2026-11-09', 7, 10, 1); stageDays('2026-11-17', 1, 5, 0)
    await sweepContextExperiments(db, at('2026-11-24'), deps)
    await sweepContextExperiments(db, at('2026-11-24', 13), deps)
    expect(byId(id)).toMatchObject({ status: 'kept_watching', notices: [`soft:review_rounds:${at('2026-11-16')}`] })
    expect(deps.notify).toHaveBeenCalledTimes(1)
    expect(deps.notify.mock.calls[0][3]).toContain('不會自動回復')
    expect(switchState(byId(id), dir)).toBe('on')
    stageDays('2026-11-18', 2, 10, 1)
    await sweepContextExperiments(db, at('2026-11-24', 14), deps)
    expect(byId(id)).toMatchObject({ status: 'kept', settledAt: at('2026-11-24', 14) })
    expect(byId(id).notes.at(-1)).toContain('watch complete')
  })

  it('stops watching after 30 days and keeps it, naming the insufficient guardrails', async () => {
    noSeeds()
    const id = watched('quiet', 'stage-outputs-window-on', 'stage', at('2026-11-16'))
    await sweepContextExperiments(db, at('2026-11-16', 13) + 29 * DAY, deps)
    expect(byId(id).status).toBe('kept_watching')
    await sweepContextExperiments(db, at('2026-11-16', 13) + 30 * DAY, deps)
    expect(byId(id).status).toBe('kept')
    expect(byId(id).notes.at(-1)).toContain('insufficient guardrails: stage_failures')
  })
})

describe('input', () => {
  it('is idempotent by requestId and refuses unknown or busy switches', () => {
    const first = enqueueContextExperiment(db, { ...base, requestId: 'r1', slug: 's1' }, 0)
    expect(enqueueContextExperiment(db, { ...base, requestId: 'r1', slug: 's1' }, 5)).toEqual(first)
    expect(() => enqueueContextExperiment(db, { ...base, requestId: 'r1', slug: 'other' }, 0)).toThrow('Request ID already used')
    expect(() => enqueueContextExperiment(db, { ...base, requestId: 'r2', slug: 's2' }, 0)).toThrow('Switch already used')
    expect(() => enqueueContextExperiment(db, { ...base, requestId: 'r3', slug: 's3', switch: ['../atelier.db'] }, 0)).toThrow('known switch files')
    expect(() => enqueueContextExperiment(db, { ...base, requestId: 'r4', slug: 's4', switch: ['owner-ledger-summary-on', 'codex-lean-context-off'] }, 0)).toThrow('one mode')
    expect(() => enqueueContextExperiment(db, { ...base, requestId: 'r5', slug: 's5', switch: ['owner-ledger-summary-on'], windowDays: 14 }, 0)).toThrow('data volume')
    expect(cancelContextExperiment(db, first.id).status).toBe('canceled')
    expect(enqueueContextExperiment(db, { ...base, requestId: 'r6', slug: 's1' }, 0).status).toBe('queued')
  })
})

it('records a paired replay and evidence without putting it in the switch queue', async () => {
  noSeeds()
  const startedAt = at('2026-11-16')
  const now = startedAt + HOUR
  const input = {
    requestId: 'replay:closeout', slug: 'closeout', title: 'Closeout prose', hypothesis: 'Outcome-first replies are shorter',
    scope: 'all' as const, startedAt, refs: ['chat-turn:control', 'chat-turn:treatment']
  }
  expect(() => startExperimentReplay(db, { ...input, refs: [] }, now)).toThrow('replay evidence references')
  const replay = startExperimentReplay(db, input, now)
  expect(replay).toMatchObject({ design: 'paired_replay', status: 'running', startedAt, summary: null })
  expect(startExperimentReplay(db, input, now + MIN)).toEqual(replay)
  expect(() => startExperimentReplay(db, { ...input, refs: ['different'] }, now)).toThrow('Request ID already used')
  expect(listExperimentReplays(db, 'running')).toEqual([replay])
  expect(listContextExperiments(db).some(exp => exp.id === replay.id)).toBe(false)

  const automatic = enqueueContextExperiment(db, { ...base, requestId: 'automatic', slug: 'automatic' }, now)
  await sweepContextExperiments(db, now + MIN, deps)
  expect(byId(automatic.id)).toMatchObject({ status: 'running' })
  expect(getExperimentReplay(db, replay.id)).toEqual(replay)
  expect(experimentInterim(db, byId(automatic.id), now + HOUR)?.primary?.baselineFrom).toBeNull()

  const result = { id: replay.id, summary: 'Two matched replies. Both include the blocking check.', refs: ['report:paired-replay'] }
  expect(() => completeExperimentReplay(db, { ...result, id: automatic.id }, now)).toThrow('Unknown paired replay experiment')
  const completed = completeExperimentReplay(db, result, now + HOUR)
  expect(completed).toMatchObject({ status: 'completed', settledAt: now + HOUR, summary: result.summary })
  expect(completed.changeRecordIds).toHaveLength(2)
  expect(listExperimentReplays(db, 'running')).toEqual([])
  expect(listExperimentReplays(db, 'completed')).toEqual([completed])
  expect(completeExperimentReplay(db, result, now + 2 * HOUR)).toEqual(completed)
  expect(() => completeExperimentReplay(db, { ...result, summary: 'different' }, now + 2 * HOUR)).toThrow('Request ID already used')
  expect(listChangeRecords(db).find(record => record.id === completed.changeRecordIds[1])?.refs).toEqual([`experiment:${replay.id}`, ...result.refs])
})

describe('scheduler lifecycle', () => {
  it('joins concurrent sweeps and preserves one start receipt', async () => {
    noSeeds()
    const exp = enqueueContextExperiment(db, { ...base, requestId: 'parallel', slug: 'parallel' }, 1)
    let finish!: (value: { experiment: string }) => void
    const stamps = new Promise<{ experiment: string }>(resolve => { finish = resolve })
    const concurrentDeps = { ...deps, stamps: () => stamps }
    const first = sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT, concurrentDeps)
    const second = sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT, concurrentDeps)
    expect(second).toBe(first)
    finish({ experiment: 'E' })
    await first
    expect(byId(exp.id).status).toBe('running')
    expect(db.prepare('SELECT * FROM context_experiment_switch_intents').all()).toEqual([])
    expect(listChangeRecords(db).filter(record => record.requestId === `experiment:${exp.id}:start`)).toHaveLength(1)
  })
  it('keeps queued switches untouched while measurement provenance is unknown', async () => {
    noSeeds()
    const exp = enqueueContextExperiment(db, { ...base, requestId: 'unknown', slug: 'unknown' }, 1)
    await sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT, { ...deps, stamps: async () => ({ experiment: null }) })
    expect(byId(exp.id).status).toBe('queued')
    expect(existsSync(join(dir, 'stage-outputs-window-on'))).toBe(false)
  })
  it('stops a suspended sweep before it can change a switch', async () => {
    noSeeds()
    const exp = enqueueContextExperiment(db, { ...base, requestId: 'stopped', slug: 'stopped' }, 1)
    const controller = createController(contextExperimentHost, { profile: () => SEED_PROFILE })
    const stop = controller.startContextExperiments(() => db)
    let finish!: (value: { experiment: string }) => void
    const stamps = new Promise<{ experiment: string }>(resolve => { finish = resolve })
    const work = controller.sweepContextExperiments(db, LEAN_CONTEXT_LIVE_AT, { ...deps, stamps: () => stamps })
    await Promise.resolve()
    stop(); finish({ experiment: 'E' })
    await expect(work).rejects.toThrow('stopped')
    expect(byId(exp.id).status).toBe('queued')
    expect(existsSync(join(dir, 'stage-outputs-window-on'))).toBe(false)
  })
})
