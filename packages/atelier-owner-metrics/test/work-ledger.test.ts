import {beforeEach as beforeMetrics} from 'vitest'
import {metrics, registerOwnerMetrics} from './extension'
beforeMetrics(registerOwnerMetrics)
import { waitFor } from '@atelier-test/wait'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDb, initDb } from '@atelier-main/db'
import { runCodex } from '@atelier-main/codex'
import type { WorkAssessment } from '@atelier-main/owner-metrics-contracts/work-ledger'
const {
  creditOf, parseWorkAssessment, pointsOf, reconcileWorkLedger, reworkRoundsOf
} = metrics['work-ledger']

vi.mock('@atelier-main/codex', () => ({ runCodex: vi.fn() }))

const MIN = 60_000
/** Lets a finished background assessment release its single-flight slot. */
const idle = () => new Promise(resolve => setTimeout(resolve, 0))
const assessment = (effort: number, uncertainty: number, scope: number, verification: number): WorkAssessment =>
  ({ dimensions: { effort, uncertainty, scope, verification }, reason: 'r', model: 'm' })

describe('pointsOf / creditOf', () => {
  it('adds one to the four clamped dimensions', () => {
    expect(pointsOf(assessment(0, 0, 0, 0))).toBe(1)
    expect(pointsOf(assessment(2, 2, 2, 2))).toBe(9)
    expect(pointsOf(assessment(3, 0, 0, 0))).toBe(3)
  })
  it('discounts by rework rounds and reopens', () => {
    expect(creditOf(5, 2, 0)).toBe(2.5)
    expect(creditOf(5, 0, 1)).toBeCloseTo(3.333, 3)
    expect(creditOf(5, 0, 0)).toBe(5)
  })
})

describe('parseWorkAssessment', () => {
  it('accepts fenced JSON', () => {
    const text = 'Here:\n```json\n{"dimensions":{"effort":2,"uncertainty":1,"scope":0,"verification":1},"reason":"small fix"}\n```'
    expect(parseWorkAssessment(text)).toMatchObject({ dimensions: { effort: 2, uncertainty: 1, scope: 0, verification: 1 }, reason: 'small fix' })
  })
  it('reads the corrected assessment when the model rewrites its answer', () => {
    const text = '{"dimensions":{"effort":3,"uncertainty":1,"scope":0,"verification":1},"reason":"first"}\nCorrection:\n{"dimensions":{"effort":1,"uncertainty":0,"scope":0,"verification":1},"reason":"second"}'
    expect(parseWorkAssessment(text)).toMatchObject({ dimensions: { effort: 1, uncertainty: 0, scope: 0, verification: 1 }, reason: 'second' })
  })
  it('rejects a missing dimension', () => {
    expect(parseWorkAssessment('{"dimensions":{"effort":2,"uncertainty":1,"scope":0},"reason":"x"}')).toBeNull()
    expect(parseWorkAssessment('not json')).toBeNull()
  })
})

describe('ledger against the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'work-ledger-'))
  let seq = 0
  const db = () => getDb().$client
  beforeAll(() => { process.env.ATELIER_DATA = dir; initDb(); db().pragma('foreign_keys = OFF') })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  afterEach(() => vi.restoreAllMocks())
  beforeEach(() => {
    // Failed assessments are logged; keep the test output clean.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const t of ['work_units', 'tasks', 'task_node_visits', 'workflow_tokens', 'workflow_edges']) db().prepare(`DELETE FROM ${t}`).run()
    db().prepare("UPDATE efficiency_meta SET value='1000' WHERE key='installed_at'").run()
  })

  const task = (o: { status?: string; createdAt?: number; completedAt?: number | null; title?: string; notes?: string } = {}) => {
    const id = `t${++seq}`
    db().prepare('INSERT INTO tasks (id, title, notes, status, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, o.title ?? 'Task ' + id, o.notes ?? null, o.status ?? 'in_progress', o.createdAt ?? 2000 + seq, 0, o.completedAt ?? null)
    return id
  }
  const setTask = (id: string, status: string, completedAt: number | null) =>
    db().prepare('UPDATE tasks SET status=?, completed_at=? WHERE id=?').run(status, completedAt, id)
  const unit = (id: string) => db().prepare('SELECT * FROM work_units WHERE task_id=?').get(id) as Record<string, any>
  const edge = (id: string, label: string | null) =>
    db().prepare("INSERT INTO workflow_edges (id, workflow_id, from_node_id, to_node_id, label, created_at) VALUES (?, 'w', 'a', 'b', ?, 0)").run(id, label)
  const visit = (id: string, taskId: string, nodeId: string, round: number) =>
    db().prepare('INSERT INTO task_node_visits (id, task_id, node_id, round, status, arrived_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, taskId, nodeId, round, 'done', round, round)
  const token = (taskId: string, edgeId: string, consumedBy: string, sourceKey: string, sourceVisitId: string | null) =>
    db().prepare("INSERT INTO workflow_tokens (id, task_id, edge_id, to_node_id, source_key, source_visit_id, status, consumed_by_visit_id, created_at) VALUES (?, ?, ?, 'dev', ?, ?, 'consumed', ?, 0)")
      .run(`k${++seq}`, taskId, edgeId, sourceKey, sourceVisitId, consumedBy)

  /** Scores every pending row with a fixed 2+1+1+0 → 5 points and waits for the writes. */
  async function scoreAll(now: number) {
    await reconcileWorkLedger(now, { assess: async () => assessment(2, 1, 1, 0) })
    await waitFor(() => expect(db().prepare('SELECT COUNT(*) AS n FROM work_units WHERE points IS NULL').get()).toEqual({ n: 0 }))
    await idle()
  }

  describe('reworkRoundsOf', () => {
    it('counts a re-visit opened by a labeled edge from an agent stage', () => {
      const id = task()
      edge('rework', 'changes_requested'); edge('plain', null)
      visit('v1', id, 'dev', 1); visit('r1', id, 'review', 1); visit('v2', id, 'dev', 2)
      token(id, 'plain', 'r1', 'v1', 'v1')
      token(id, 'rework', 'v2', 'r1', 'r1')
      expect(reworkRoundsOf(id)).toBe(1)
    })
    it('does not count a re-visit from an unlabeled or synthetic token', () => {
      const id = task()
      edge('rework', 'changes_requested'); edge('plain', null)
      visit('v1', id, 'dev', 1); visit('v2', id, 'dev', 2); visit('v3', id, 'dev', 3); visit('v4', id, 'dev', 4)
      token(id, 'plain', 'v2', 'v1', 'v1')
      token(id, 'rework', 'v3', 'rebind:w:3', null)
      token(id, 'rework', 'v4', 'deployment-recovery:x', 'v1')
      expect(reworkRoundsOf(id)).toBe(0)
    })
    it('does not count a first visit even when it came from a labeled edge', () => {
      const id = task()
      edge('rework', 'fix')
      visit('r1', id, 'review', 1); visit('f1', id, 'fixer', 2)
      token(id, 'rework', 'f1', 'r1', 'r1')
      expect(reworkRoundsOf(id)).toBe(0)
    })
  })

  describe('reconcileWorkLedger', () => {
    it('settles complete pages once even as writes change the candidate set', async () => {
      const ids = db().transaction(() => Array.from({ length: 513 }, (_, i) =>
        task({ status: i % 2 ? 'done' : 'canceled', completedAt: 4200 })))()
      db().exec("INSERT INTO work_units (task_id,origin,status,points,completed_at_seen,created_at,updated_at) SELECT id,'live','credited',6,4100,0,0 FROM tasks")
      await reconcileWorkLedger(5000)
      await idle()
      await reconcileWorkLedger(5100)
      await idle()
      expect(db().prepare("SELECT count(*) FROM work_units WHERE status='credited' AND reopens=1 AND credited_points=4 AND updated_at=5000").pluck().get()).toBe(256)
      expect(db().prepare("SELECT count(*) FROM work_units WHERE status='canceled' AND credited_points=0 AND updated_at=5000").pluck().get()).toBe(257)
      setTask(ids[0], 'done', 5300)
      await reconcileWorkLedger(5400)
      await idle()
      expect(unit(ids[0])).toMatchObject({ status: 'credited', credited_points: 6, reopens: 0 })
    })
    it('keeps the 2,000 UTF-16 unit note limit with emoji and embedded zeroes', async () => {
      const notes = '😀'.repeat(999) + 'a😀z'
      task({ title: 'First', notes })
      task({ title: 'Second', notes: 'a\u0000b' })
      const assess = vi.fn(async (_: string) => assessment(1, 0, 1, 0))
      await reconcileWorkLedger(5000, { assess })
      await idle()
      expect(assess.mock.calls.map(([body]) => body)).toEqual(['Second\n\na\u0000b', 'First\n\n' + notes.slice(0, 2000)])
    })
    it('tags tasks older than installation as backfill', async () => {
      const old = task({ createdAt: 500 }), fresh = task({ createdAt: 5000 })
      await reconcileWorkLedger(10_000, { assess: async () => { throw new Error('skip') } })
      expect(unit(old).origin).toBe('backfill')
      expect(unit(fresh).origin).toBe('live')
    })

    it('scores a new task with title and notes, newest first, two at a time', async () => {
      const a = task({ createdAt: 3000, title: 'A' }), b = task({ createdAt: 4000, title: 'B', notes: 'n'.repeat(3000) }), c = task({ createdAt: 5000, title: 'C' })
      const assess = vi.fn(async (_: string) => assessment(2, 1, 1, 0))
      await reconcileWorkLedger(10_000, { assess })
      await waitFor(() => expect(unit(b).points).toBe(5))
      await idle()
      expect(assess).toHaveBeenCalledTimes(2)
      expect(assess.mock.calls[0][0]).toBe('C\n\n')
      expect(assess.mock.calls[1][0]).toBe('B\n\n' + 'n'.repeat(2000))
      expect(unit(c)).toMatchObject({ points: 5, status: 'open' })
      expect(JSON.parse(unit(c).assessment)).toMatchObject({ dimensions: { effort: 2 } })
      expect(unit(a).points).toBeNull()
    })

    it('credits a done task, revokes on reopen, re-credits with a reopen', async () => {
      const id = task()
      await scoreAll(10_000)
      expect(unit(id)).toMatchObject({ points: 5, status: 'open', credited_points: null })

      setTask(id, 'done', 20_000)
      await reconcileWorkLedger(21_000)
      expect(unit(id)).toMatchObject({ status: 'credited', credited_points: 5, credited_at: 20_000, completed_at_seen: 20_000, reopens: 0 })

      setTask(id, 'in_progress', null)
      await reconcileWorkLedger(22_000)
      expect(unit(id)).toMatchObject({ status: 'open', credited_points: null, credited_at: null, reopens: 1 })

      setTask(id, 'done', 30_000)
      await reconcileWorkLedger(31_000)
      expect(unit(id)).toMatchObject({ status: 'credited', credited_at: 30_000, completed_at_seen: 30_000, reopens: 1 })
      expect(unit(id).credited_points).toBeCloseTo(5 / 1.5)
    })

    it('counts a done-again with a new completion time as a reopen', async () => {
      const id = task()
      await scoreAll(10_000)
      setTask(id, 'done', 20_000)
      await reconcileWorkLedger(21_000)
      setTask(id, 'done', 25_000)
      await reconcileWorkLedger(26_000)
      expect(unit(id)).toMatchObject({ status: 'credited', reopens: 1, completed_at_seen: 25_000, credited_at: 25_000 })
    })

    it('discounts rework rounds at credit time', async () => {
      const id = task()
      edge('rework', 'changes_requested')
      visit('v1', id, 'dev', 1); visit('r1', id, 'review', 1); visit('v2', id, 'dev', 2)
      token(id, 'rework', 'v2', 'r1', 'r1')
      await scoreAll(10_000)
      setTask(id, 'done', 20_000)
      await reconcileWorkLedger(21_000)
      expect(unit(id)).toMatchObject({ status: 'credited', rework_rounds: 1 })
      expect(unit(id).credited_points).toBeCloseTo(5 / 1.5)
    })

    it('does not credit a done task until it is scored', async () => {
      const id = task({ status: 'done', completedAt: 20_000 })
      await reconcileWorkLedger(21_000, { assess: async () => { throw new Error('down') } })
      await waitFor(() => expect(unit(id).assess_attempts).toBe(1))
      await idle()
      expect(unit(id)).toMatchObject({ status: 'open', credited_points: null })
      await reconcileWorkLedger(21_000 + 11 * MIN, { assess: async () => assessment(0, 0, 0, 0) })
      await waitFor(() => expect(unit(id)).toMatchObject({ status: 'credited', credited_points: 1, credited_at: 20_000 }))
    })

    it('credits a canceled task with zero', async () => {
      const id = task()
      await scoreAll(10_000)
      setTask(id, 'canceled', 40_000)
      await reconcileWorkLedger(41_000)
      expect(unit(id)).toMatchObject({ status: 'canceled', credited_points: 0, credited_at: 40_000 })
    })

    it('backs off a failing assessment and stops after five attempts', async () => {
      const id = task()
      const assess = vi.fn(async () => { throw new Error('codex down') })
      let now = 10_000
      for (let attempt = 1; attempt <= 5; attempt++) {
        await reconcileWorkLedger(now, { assess })
        await waitFor(() => expect(unit(id).assess_attempts).toBe(attempt))
        await idle()
        expect(unit(id).next_assess_at).toBe(now + 10 * MIN * attempt)
        await reconcileWorkLedger(now + 10 * MIN * attempt - 1, { assess })
        await idle()
        expect(assess).toHaveBeenCalledTimes(attempt)
        now += 10 * MIN * attempt
      }
      await reconcileWorkLedger(now + 1e9, { assess })
      await idle()
      expect(assess).toHaveBeenCalledTimes(5)
      expect(unit(id).points).toBeNull()
    })

    it('releases the single-flight slot after a rejected assessment', async () => {
      const a = task({ createdAt: 3000 }), b = task({ createdAt: 4000 }), c = task({ createdAt: 5000 })
      await reconcileWorkLedger(10_000, { assess: async () => { throw new Error('timed out') } })
      await waitFor(() => expect(unit(b).assess_attempts).toBe(1))
      await idle()
      const assess = vi.fn(async () => assessment(0, 0, 0, 0))
      await reconcileWorkLedger(10_001, { assess })
      await waitFor(() => expect(unit(a).points).toBe(1))
      await idle()
      expect(assess).toHaveBeenCalledTimes(1)
      expect(unit(c).points).toBeNull()
    })

    it('scores with a time-limited, text-only codex call under the task project\'s account rule', async () => {
      const id = task()
      db().prepare("UPDATE tasks SET project_id = 'p' WHERE id = ?").run(id)
      vi.mocked(runCodex).mockResolvedValueOnce({ reply: '{"dimensions":{"effort":1,"uncertainty":1,"scope":1,"verification":1},"reason":"x"}', sessionId: 's', usage: null })
      await reconcileWorkLedger(10_000)
      await waitFor(() => expect(unit(id).points).toBe(5))
      await idle()
      expect(runCodex).toHaveBeenCalledWith(expect.objectContaining({
        usage: { purpose: 'work-ledger', sourceId: id }, projectId: 'p', timeoutMs: 180_000, textOnly: true, readOnly: true, includeMcp: false, model: 'gpt-6-luna', reasoningEffort: 'medium'
      }))
      expect(JSON.parse(unit(id).assessment).model).toBe('gpt-6-luna')
    })

    it('keeps the row of a deleted task as it is', async () => {
      const id = task()
      await scoreAll(10_000)
      db().prepare('DELETE FROM tasks WHERE id=?').run(id)
      await reconcileWorkLedger(50_000)
      expect(unit(id)).toMatchObject({ points: 5, status: 'open' })
    })
  })
})
