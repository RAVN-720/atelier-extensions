import {beforeEach as beforeMetrics} from 'vitest'
import {metrics, registerOwnerMetrics} from './extension'
beforeMetrics(registerOwnerMetrics)
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDb, initDb } from '@atelier-main/db'
import { runCodex } from '@atelier-main/codex'
import type { WorkJudgment } from '@atelier-main/owner-metrics-contracts/work-points-v2'
const {
  attributeWorkPoints, liveEvidence, parseNumstat, parseWorkJudgment, reconcileWorkPoints, snapPoints, workPointsDrift, workPointsIdle, workPointsRecoverable, workPointsSettled,
  WORK_POINT_RULES, WORK_POINTS_VERSION
} = metrics['work-points-v2']
import { createOwnerMetrics } from '../src/index'
import { host } from './extension'

vi.mock('@atelier-main/codex', () => ({ runCodex: vi.fn(async () => { throw new Error('codex must not run in tests') }) }))

const DAY = 86_400_000
const NOW = 1_800_000_000_000

describe('snapPoints / parseWorkJudgment', () => {
  it.each([[0, 1], [1, 1], [4, 5], [6, 5], [10, 8], [30, 34], [100, 34]])('snaps %s to %s on the Fibonacci scale', (value, points) => {
    expect(snapPoints(value)).toBe(points)
  })
  it('reads fenced JSON and snaps both values', () => {
    expect(parseWorkJudgment('```json\n{"points":7,"anchor":9,"reason":"one stage"}\n```')).toMatchObject({ points: 8, anchor: 8, reason: 'one stage' })
    expect(parseWorkJudgment('{"points":13,"reason":"first"}\nCorrected:\n{"points":3,"reason":"second"}')).toMatchObject({ points: 3, reason: 'second' })
    expect(parseWorkJudgment('{"anchor":8}')).toBeNull()
    expect(parseWorkJudgment('no json')).toBeNull()
  })
  it('preserves first-touch ties, duplicate files, binary stats and opaque labels', () => {
    const out = '@abc\ud800\n-\t-\tsrc/套件/tests/one.ts\n1\t2\tdocs/guide\n3\t4\tdocs/guide\n1\t0\tsrc/套件/tests/one.ts\tignored'
    expect(parseNumstat(out)).toEqual({ files: 2, insertions: 5, deletions: 6, testFiles: 1, commits: ['abc\ud800'], areas: ['src/套件', 'docs'] })
    expect(parseNumstat('')).toEqual({ files: 0, insertions: 0, deletions: 0, testFiles: 0, commits: [], areas: [] })
  })
  it('totals every commit in the range', () => {
    const out = '@aaa\n10\t2\tsrc/main/x.ts\n5\t0\tsrc/main/x.test.ts\n@bbb\n100\t0\tdocs/y.md\n'
    expect(parseNumstat(out)).toMatchObject({ files: 3, insertions: 115, deletions: 2, testFiles: 1, commits: ['aaa', 'bbb'] })
  })
})

describe('work point anchors', () => {
  const anchors = {
    version: 'anchors-test-7',
    anchors: [
      { points: 2, taskId: 'task-a', title: 'Rename a settings label', evidence: 'one string in one file' },
      { points: 13, taskId: 'task-b', title: 'Add an import pipeline', evidence: 'new storage, API and runtime pieces' }
    ]
  }
  const pointsWith = (profile: Record<string, unknown>) => createOwnerMetrics(host, { profile: () => profile })['work-points-v2']

  it('keeps the version and prompt of the anchors a host profile supplies', () => {
    const points = pointsWith({ workPointAnchors: anchors })
    expect(points.WORK_POINTS_VERSION).toBe('v2/anchors-test-7')
    expect(points.WORK_POINT_ANCHORS).toEqual(anchors)
    expect(points.WORK_POINTS_PROMPT).toContain('- 2: "Rename a settings label": one string in one file\n- 13: "Add an import pipeline": new storage, API and runtime pieces\n')
    expect(points.judgePrompt({ title: 't', request: '', kind: 'delivered', diff: null, stages: [], tests: [], verification: null, closure: null, children: [] })).toContain('Add an import pipeline')
  })

  it('falls back to the example anchors when the profile has none or an incomplete set', () => {
    const fallback = pointsWith({})
    expect(fallback.WORK_POINTS_VERSION).toBe('v2/anchors-example-1')
    expect(fallback.WORK_POINT_ANCHORS.anchors.map(a => a.points)).toEqual([1, 8, 21])
    for (const workPointAnchors of [{ version: '', anchors: anchors.anchors }, { version: 'v', anchors: [] }, { version: 'v', anchors: [{ ...anchors.anchors[0], points: 4 }] }]) {
      expect(pointsWith({ workPointAnchors }).WORK_POINTS_VERSION).toBe(fallback.WORK_POINTS_VERSION)
    }
  })

  it('keeps one version across package releases and pins it to the prompt', () => {
    const next = createOwnerMetrics({ ...host, policyIdentity: 'atelier-owner-metrics@9.9.9:other' }, { profile: () => ({ workPointAnchors: anchors }) })['work-points-v2']
    expect(next.WORK_POINTS_VERSION).toBe('v2/anchors-test-7')
    // A different prompt grades differently: raise RUBRIC in work-points-v2.ts together with this pair.
    const digest = createHash('sha256').update(next.WORK_POINTS_PROMPT).digest('hex').slice(0, 16)
    expect([next.WORK_POINTS_VERSION.split('/')[0], digest]).toEqual(['v2', 'c33f0d00c8accb32'])
  })

  it('reads the profile each time it is used', () => {
    let profile: Record<string, unknown> = {}
    const points = createOwnerMetrics(host, { profile: () => profile })['work-points-v2']
    expect(points.WORK_POINTS_VERSION).toContain('anchors-example-1')
    profile = { workPointAnchors: anchors }
    expect(points.WORK_POINTS_VERSION).toContain('anchors-test-7')
  })
})

describe('work points v2 against the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'work-points-v2-'))
  const db = () => getDb().$client
  let seq = 0
  let judge: Mock<(prompt: string, taskId: string) => Promise<WorkJudgment>>
  let ranges: Record<string, string>
  let mainline: Set<string>
  const diff = async (_repos: string[], base: string, head: string) => ranges[`${base}..${head}`] ?? null
  const onMain = vi.fn(async (_repos: string[], sha: string) => mainline.has(sha))
  const pass = async (now = NOW) => { await reconcileWorkPoints(now, { judge, diff, onMain }); await workPointsIdle() }
  const row = (id: string) => db().prepare('SELECT * FROM work_points_v2 WHERE task_id=?').get(id) as Record<string, unknown> | undefined

  beforeAll(() => {
    process.env.ATELIER_DATA = dir
    initDb()
    db().pragma('foreign_keys = OFF')
    db().prepare("INSERT INTO workflow_nodes (id, workflow_id, name, role, created_at, updated_at) VALUES ('dev', 'wf', 'Dev', 'dev', 0, 0), ('deploy', 'wf', 'Deploy Watch', 'deployment', 0, 0), ('review', 'wf', 'Review', 'review', 0, 0)").run()
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  afterEach(() => vi.restoreAllMocks())
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const t of ['work_points_v2', 'work_points_v2_checks', 'work_units', 'tasks', 'task_stage_records', 'owner_task_links', 'task_follow_up_links']) db().prepare(`DELETE FROM ${t}`).run()
    db().prepare("DELETE FROM efficiency_meta WHERE key LIKE 'work_points_v2_%'").run()
    // Installed now, last re-judged now: the daily check stays out of the way until a test moves a day on.
    db().prepare("INSERT INTO efficiency_meta (key, value) VALUES ('work_points_v2_installed_at', ?), ('work_points_v2_checked_at', ?)").run(String(NOW), String(NOW))
    judge = vi.fn(async () => ({ points: 8, anchor: 8, reason: 'one stage', model: 'm' }))
    ranges = {}
    mainline = new Set()
    onMain.mockClear()
  })

  const task = (o: { status?: string; parent?: string; completedAt?: number; createdAt?: number } = {}) => {
    const id = `t${++seq}`
    db().prepare('INSERT INTO tasks (id, title, notes, status, parent_task_id, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, `Task ${id}`, 'notes', o.status ?? 'done', o.parent ?? null, o.createdAt ?? NOW - 2 * DAY, NOW - DAY, o.completedAt ?? NOW - DAY)
    return id
  }
  const stage = (taskId: string, node: string, output: Record<string, unknown>, status = 'done', at = NOW - DAY) => {
    db().prepare('INSERT INTO task_stage_records (id, task_id, node_id, status, output, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(`s${String(++seq).padStart(4, '0')}`, taskId, node, status, JSON.stringify(output), at, status === 'done' ? at : null)
    db().prepare('UPDATE tasks SET updated_at=MAX(updated_at, ?) WHERE id=?').run(at + 1, taskId)
  }
  const code = (taskId: string, head: string, base = 'base') => stage(taskId, 'dev', { baseSha: base, commitSha: head, worktreePath: '/nowhere' })

  it('credits work graded by an earlier release of the same standard again, and only that', async () => {
    const same = task(), other = task()
    await pass()
    const stamp = (id: string, version: string) => db().prepare('UPDATE work_points_v2 SET version=? WHERE task_id=?').run(version, id)
    stamp(same, `${WORK_POINTS_VERSION}/atelier-owner-metrics@1.3.33:abc`)
    stamp(other, 'v2/anchors-older/atelier-owner-metrics@1.3.33:abc')
    db().prepare('INSERT INTO work_points_v2_checks (task_id, version, points, rejudged, checked_at) VALUES (?, ?, 8, 8, ?)').run(same, `${WORK_POINTS_VERSION}/atelier-owner-metrics@1.3.33:abc`, NOW)
    const from = NOW - 3 * DAY, credited = () => (db().prepare("SELECT COALESCE(SUM(credited_points),0) AS n FROM work_points_v2 WHERE state='credited' AND version=? AND live_at>=?").get(WORK_POINTS_VERSION, from) as { n: number }).n
    expect(credited()).toBe(0)
    judge.mockClear()
    await pass(NOW + 1)
    expect(credited()).toBe(8)
    expect(row(other)?.version).toBe('v2/anchors-older/atelier-owner-metrics@1.3.33:abc')
    // The production role may only add checks, so an old one keeps its stamp.
    expect(db().prepare('SELECT version FROM work_points_v2_checks').pluck().all()).toEqual([`${WORK_POINTS_VERSION}/atelier-owner-metrics@1.3.33:abc`])
    expect(judge).not.toHaveBeenCalled()
    const changedAt = () => (db().prepare("SELECT value FROM efficiency_meta WHERE key='work_points_v2_changed_at'").get() as { value: string }).value
    expect(changedAt()).toBe(String(NOW + 1))
    await pass(NOW + 2)
    expect(changedAt()).toBe(String(NOW + 1))
  })

  it('keeps escaped and duplicate delivery keys, deployment barriers and highlight-only evidence', () => {
    const id = task(), row = { id, completed_at: NOW, directory: null }
    const summary = 'x'.repeat(132000)
    stage(id, 'dev', { summary })
    db().prepare("UPDATE task_stage_records SET output=? WHERE task_id=?").run(
      '{"summary":"' + summary + '","commitSha":"before","commit\\u0053ha":"after"}', id)
    stage(id, 'review', { summary, decision: 'merged' })
    expect(liveEvidence(db(), row)?.head).toBe('after')
    stage(id, 'deploy', { summary })
    expect(liveEvidence(db(), row)).toBeNull()
    const notes = { stages: [], tests: [], verification: null }
    liveEvidence(db(), row, null, notes)
    expect(notes.stages).toHaveLength(3)
  })

  it('clips retained highlights exactly and keeps the last stage and test windows', () => {
    const id = task(), row = { id, completed_at: NOW, directory: null }
    for (let n = 0; n < 13; n++) stage(id, 'dev', {
      summary: String(n).padStart(3, '0') + 'x'.repeat(296) + '🚀',
      tests: ['t' + n], deploymentVerification: 'a'.repeat(321)
    })
    const notes = { stages: [] as Array<{ name: string; summary: string }>, tests: [] as string[], verification: null }
    liveEvidence(db(), row, null, notes)
    expect(notes.stages).toHaveLength(8)
    expect(notes.stages[0].summary).toBe('005' + 'x'.repeat(296) + '\ud83d')
    expect(notes.tests).toEqual(['t7', 't8', 't9', 't10', 't11', 't12'])
    expect(notes.verification).toBe('a'.repeat(300))
  })

  it('checks the first Dev report even when an earlier release used the same SHA', async () => {
    const id = task()
    stage(id, 'deploy', { pushedCommitSha: 'h1', condition: 'deployed' })
    code(id, 'h1')
    stage(id, 'review', { decision: 'merged', mergedCommitSha: 'h2' })
    await pass()
    expect(row(id)?.state).toBe('unverified')
    expect(onMain).toHaveBeenCalledWith(expect.arrayContaining(['/nowhere']), 'h1')
  })

  it('keeps only the latest non-empty prompt highlights while reading long histories', async () => {
    const id = task()
    for (let n = 0; n < 12; n++) stage(id, 'review', {
      summary: `stage[${n}]`, tests: ['', `test[${n}]`], deploymentVerification: { verified: n }, other: 'x'.repeat(8192)
    })
    stage(id, 'review', { summary: 'ignored', tests: ['ignored'], deploymentVerification: 'ignored' }, 'failed')
    await pass()
    const prompt = judge.mock.calls[0][0]
    expect(prompt).toContain('stage[4]')
    expect(prompt).not.toContain('stage[3]')
    expect(prompt).toContain('test[6]')
    expect(prompt).not.toContain('test[5]')
    expect(prompt).toContain('{"verified":11}')
    expect(prompt).not.toContain('{"verified":10}')
  })

  it.each([
    ['a done task without code', (id: string) => void id, 'credited'],
    ['a deployed code task', (id: string) => { code(id, 'h1'); stage(id, 'deploy', { condition: 'deployed' }) }, 'credited'],
    ['a merged code task in a workflow without a deployment stage', (id: string) => { code(id, 'h1'); stage(id, 'review', { decision: 'merged' }) }, 'credited'],
    ['a code task whose deployment failed', (id: string) => { code(id, 'h1'); stage(id, 'review', { decision: 'merged' }); stage(id, 'deploy', { condition: 'deploy_failed' }) }, 'unverified'],
    ['a code task that was never merged', (id: string) => { code(id, 'h1') }, 'unverified'],
    ['a canceled task', (id: string) => { db().prepare("UPDATE tasks SET status='canceled' WHERE id=?").run(id) }, null]
  ])('credits only live work: %s', async (_name, setup, state) => {
    ranges['base..h1'] = '@c1\n3\t1\tsrc/main/a.ts\n'
    const id = task()
    setup(id)
    await pass()
    expect(row(id)?.state ?? null).toBe(state)
    expect(judge).toHaveBeenCalledTimes(state === 'credited' ? 1 : 0)
    if (state === 'credited') expect(row(id)).toMatchObject({ points: 8, version: WORK_POINTS_VERSION })
  })

  it('judges with a codex call under the task project\'s account rule', async () => {
    const id = task()
    db().prepare("UPDATE tasks SET project_id = 'p' WHERE id = ?").run(id)
    vi.mocked(runCodex).mockResolvedValueOnce({ reply: '{"points":5,"reason":"small"}', sessionId: 's', usage: null })
    await reconcileWorkPoints(NOW, { diff, onMain }); await workPointsIdle()
    expect(runCodex).toHaveBeenCalledWith(expect.objectContaining({ usage: { purpose: 'work-points-v2', sourceId: id }, projectId: 'p' }))
    expect(row(id)).toMatchObject({ state: 'credited', points: 5 })
  })

  it('credits an unverified task once its release lands, and keeps the v1 intake estimate beside the judgment', async () => {
    const id = task()
    db().prepare("INSERT INTO work_units (task_id, origin, status, points, credited_points, created_at, updated_at) VALUES (?, 'live', 'credited', 9, 9, 0, 0)").run(id)
    db().prepare("UPDATE tasks SET complexity='large' WHERE id=?").run(id)
    code(id, 'h1')
    await pass()
    expect(row(id)).toMatchObject({ state: 'unverified', points: null })
    expect(judge).not.toHaveBeenCalled()
    stage(id, 'deploy', { condition: 'deployed' }, 'done', NOW + 10)
    await pass(NOW + 20)
    expect(row(id)).toMatchObject({ state: 'credited', points: 8, live_at: NOW + 10, live_kind: 'release', version: WORK_POINTS_VERSION })
    expect(JSON.parse(row(id)!.estimate as string)).toEqual({ v1Points: 9, complexity: 'large' })
    // v1 is never rewritten by v2.
    expect(db().prepare('SELECT points, credited_points FROM work_units WHERE task_id=?').get(id)).toEqual({ points: 9, credited_points: 9 })
  })

  it('credits a code task whose release stage failed once git shows its commit on the default branch, rechecking every six hours', async () => {
    ranges['base..h1'] = '@c1\n3\t1\tsrc/main/a.ts\n'
    const id = task()
    code(id, 'h1'); stage(id, 'deploy', { condition: 'deploy_failed' })
    await pass()
    expect(row(id)).toMatchObject({ state: 'unverified', mainline_sha: null, mainline_checked_at: NOW })
    // Merged by hand later: not looked up again before six hours have passed.
    mainline.add('h1')
    await pass(NOW + 3_600_000)
    expect(row(id)?.state).toBe('unverified')
    expect(onMain).toHaveBeenCalledTimes(1)
    await pass(NOW + 6 * 3_600_000)
    expect(row(id)).toMatchObject({ state: 'credited', points: 8, live_kind: 'release', live_at: NOW - DAY, mainline_sha: 'h1' })
    expect(judge.mock.calls[0][0]).toContain('default branch')
    // Redelivered with a new head that is not on the default branch: unverified again until it is.
    stage(id, 'dev', { baseSha: 'base', commitSha: 'h2', worktreePath: '/nowhere' }, 'done', NOW + 6.5 * 3_600_000)
    await pass(NOW + 7 * 3_600_000)
    expect(row(id)?.state).toBe('unverified')
    expect(onMain).toHaveBeenLastCalledWith(['/nowhere'], 'h2')
  })

  it('judges a parent after its children and credits each piece of work once', async () => {
    const parent = task()
    const child = task({ parent })
    const duplicate = task()
    ranges['p0..p2'] = '@c1\n50\t0\tsrc/main/a.ts\n@c2\n10\t0\tsrc/main/b.ts\n'
    ranges['p0..c1'] = '@c1\n50\t0\tsrc/main/a.ts\n'
    code(parent, 'p2', 'p0'); stage(parent, 'deploy', { condition: 'deployed' })
    code(child, 'c1', 'p0'); stage(child, 'deploy', { condition: 'deployed' })
    // Delivered earlier, so judged after the child within the same batch.
    stage(duplicate, 'dev', { baseSha: 'p0', commitSha: 'c1', worktreePath: '/nowhere' }, 'done', NOW - 2 * DAY)
    stage(duplicate, 'deploy', { condition: 'deployed' }, 'done', NOW - 2 * DAY)
    const order: string[] = []
    judge.mockImplementation(async (_prompt, taskId) => { order.push(taskId); return { points: taskId === parent ? 13 : 8, anchor: 8, reason: 'r', model: 'm' } })
    for (let i = 0; i < 3; i++) await pass(NOW + i)
    // The duplicate shares the child's head: one delivery, never judged on its own.
    expect(order).toEqual([child, parent])
    expect(row(child)).toMatchObject({ state: 'credited', points: 8, credited_points: 8 })
    expect(row(duplicate)).toMatchObject({ state: 'covered', credited_points: 0, covered_by: child })
    // The parent is judged on the whole delivery and credited what its child is not.
    expect(row(parent)).toMatchObject({ state: 'credited', points: 13, credited_points: 5 })
    expect(JSON.parse(row(parent)!.commits as string)).toEqual(['c1', 'c2'])
    expect(judge.mock.calls[1][0]).toContain('[done, 8 points]')
  })

  it('credits one delivery once when two tasks carry the same work commits under different merge heads', async () => {
    ranges['base..m1'] = '@c1\n50\t0\tsrc/main/a.ts\n'
    ranges['base..m2'] = '@c1\n50\t0\tsrc/main/a.ts\n'
    const a = task(), b = task()
    stage(a, 'dev', { baseSha: 'base', commitSha: 'm1', worktreePath: '/nowhere' }, 'done', NOW - 2 * DAY)
    stage(a, 'deploy', { condition: 'deployed' }, 'done', NOW - 2 * DAY)
    code(b, 'm2'); stage(b, 'deploy', { condition: 'deployed' })
    await pass(); await pass(NOW + 1)
    // Both are judged (only the diff shows the shared work); the later one, judged first, keeps the credit.
    expect(row(b)).toMatchObject({ state: 'credited', credited_points: 8 })
    expect(row(a)).toMatchObject({ state: 'covered', covered_by: b, credited_points: 0 })
    // The credit moves to the other task when the one holding it reopens.
    db().prepare("UPDATE tasks SET status='in_progress', updated_at=? WHERE id=?").run(NOW + 2, b)
    await pass(NOW + 3)
    expect(row(a)).toMatchObject({ state: 'credited', covered_by: null, credited_points: 8 })
  })

  it('takes the shared share of an earlier delivery off a later one that overlaps it', async () => {
    ranges['base..h1'] = '@c1\n50\t0\tsrc/main/a.ts\n@c2\n10\t0\tsrc/main/b.ts\n'
    ranges['base..h2'] = '@c2\n10\t0\tsrc/main/b.ts\n@c3\n10\t0\tsrc/main/c.ts\n'
    const earlier = task(), later = task()
    stage(earlier, 'dev', { baseSha: 'base', commitSha: 'h1', worktreePath: '/nowhere' }, 'done', NOW - 2 * DAY)
    stage(earlier, 'deploy', { condition: 'deployed' }, 'done', NOW - 2 * DAY)
    code(later, 'h2'); stage(later, 'deploy', { condition: 'deployed' })
    await pass(); await pass(NOW + 1)
    expect([row(earlier)?.credited_points, row(later)?.credited_points]).toEqual([8, 4])
  })

  it.each([['in one order', false], ['with the task ids swapped', true]])('settles nested and partly overlapping deliveries the same way %s', async (_name, swapped) => {
    // x ⊂ y; y and z share c2, c3; x and z share c3. Delivered y, then z, then x.
    const file = (sha: string) => `@${sha}\n5\t0\tsrc/main/${sha}.ts\n`
    const deliveries = [['x', ['c1', 'c3'], 5, NOW - DAY], ['y', ['c1', 'c2', 'c3'], 13, NOW - 3 * DAY], ['z', ['c2', 'c3', 'c4'], 8, NOW - 2 * DAY]] as const
    const ids = [task(), task(), task()]
    if (swapped) ids.reverse()
    for (const [i, [head, shas, , at]] of deliveries.entries()) {
      ranges[`base..${head}`] = shas.map(file).join('')
      stage(ids[i], 'dev', { baseSha: 'base', commitSha: head, worktreePath: '/nowhere' }, 'done', at)
      stage(ids[i], 'deploy', { condition: 'deployed' }, 'done', at)
    }
    judge.mockImplementation(async (_prompt, taskId) => ({ points: deliveries[ids.indexOf(taskId)][2], anchor: 8, reason: 'r', model: 'm' }))
    await pass(); await pass(NOW + 1)
    // Fewest commits settle first, then the earlier: x 5; y 13 - x; z 8 - half of x - two thirds of y, floored at 0.
    expect(ids.map(id => row(id)?.credited_points)).toEqual([5, 8, 0])
  })

  it('credits the parent in full while its child stops counting, and subtracts the child again once it is back', async () => {
    const parent = task(), child = task({ parent })
    ranges['p0..p2'] = '@c1\n50\t0\tsrc/main/a.ts\n@c2\n10\t0\tsrc/main/b.ts\n'
    ranges['p0..c1'] = '@c1\n50\t0\tsrc/main/a.ts\n'
    code(parent, 'p2', 'p0'); stage(parent, 'deploy', { condition: 'deployed' })
    code(child, 'c1', 'p0'); stage(child, 'deploy', { condition: 'deployed' })
    judge.mockImplementation(async (_prompt, taskId) => ({ points: taskId === parent ? 13 : 8, anchor: 8, reason: 'r', model: 'm' }))
    await pass(); await pass(NOW + 1)
    db().prepare("UPDATE tasks SET status='in_progress', updated_at=? WHERE id=?").run(NOW + 2, child)
    await pass(NOW + 3)
    expect([row(child)?.state, row(parent)?.credited_points]).toEqual(['waiting', 13])
    db().prepare("UPDATE tasks SET status='done', updated_at=? WHERE id=?").run(NOW + 4, child)
    await pass(NOW + 5)
    expect([row(child)?.credited_points, row(parent)?.credited_points]).toEqual([8, 5])
    expect(judge).toHaveBeenCalledTimes(2)
  })

  it('credits a parent that shares its child\'s head once, through the child, when the checkout is gone', async () => {
    const parent = task(), child = task({ parent })
    code(parent, 'h1'); stage(parent, 'deploy', { condition: 'deployed' })
    code(child, 'h1'); stage(child, 'deploy', { condition: 'deployed' })
    await pass(); await pass(NOW + 1)
    expect(row(child)).toMatchObject({ state: 'credited', credited_points: 8, commits: '["h1"]' })
    expect(row(parent)).toMatchObject({ state: 'covered', covered_by: child, credited_points: 0 })
  })

  it('moves the credit to a covered duplicate once the task holding it reopens, and keeps it there', async () => {
    ranges['base..h1'] = '@c1\n3\t1\tsrc/main/a.ts\n'
    const a = task()
    code(a, 'h1'); stage(a, 'deploy', { condition: 'deployed' })
    await pass()
    const b = task()
    code(b, 'h1'); stage(b, 'deploy', { condition: 'deployed' })
    await pass(NOW + 1)
    expect(row(b)).toMatchObject({ state: 'covered', covered_by: a })
    db().prepare("UPDATE tasks SET status='in_progress', updated_at=? WHERE id=?").run(NOW + 2, a)
    await pass(NOW + 3)
    expect(row(b)).toMatchObject({ state: 'credited', covered_by: null, credited_points: 8 })
    db().prepare("UPDATE tasks SET status='done', updated_at=? WHERE id=?").run(NOW + 4, a)
    await pass(NOW + 5)
    expect([row(a)?.state, row(a)?.covered_by, row(b)?.state]).toEqual(['covered', b, 'credited'])
  })

  it('stops counting a deleted task', async () => {
    const id = task()
    await pass()
    db().prepare('DELETE FROM tasks WHERE id=?').run(id)
    await pass(NOW + 1)
    expect(row(id)).toMatchObject({ state: 'excluded', credited_points: 0 })
  })

  it('does not let an earlier delivery\'s release verify a new head', async () => {
    const id = task()
    code(id, 'h1'); stage(id, 'deploy', { condition: 'deployed' })
    await pass()
    stage(id, 'dev', { baseSha: 'base', commitSha: 'h2', worktreePath: '/nowhere' }, 'done', NOW + 10)
    stage(id, 'deploy', { condition: 'deploy_failed' }, 'done', NOW + 11)
    await pass(NOW + 20)
    expect(row(id)).toMatchObject({ state: 'unverified', credited_points: 0 })
  })

  it.each([
    ['reopened', "status='in_progress'"],
    ['canceled', "status='canceled'"]
  ])('drops a judgment that returns after the task was %s', async (_name, change) => {
    const id = task()
    judge.mockImplementation(async () => {
      db().prepare(`UPDATE tasks SET ${change}, updated_at=? WHERE id=?`).run(NOW + 1, id)
      return { points: 8, anchor: 8, reason: 'old evidence', model: 'm' }
    })
    await pass()
    expect(row(id)).toMatchObject({ state: 'pending', points: null, attempts: 0 })
    await pass(NOW + 2)
    expect(row(id)?.state).toBe(change.includes('canceled') ? 'excluded' : 'waiting')
  })

  it('stops counting a reopened task and judges a new delivery again', async () => {
    ranges['base..h1'] = '@c1\n3\t1\tsrc/main/a.ts\n'
    ranges['base..h2'] = '@c1\n3\t1\tsrc/main/a.ts\n@c2\n3\t1\tsrc/main/a.ts\n'
    const id = task()
    code(id, 'h1'); stage(id, 'deploy', { condition: 'deployed' })
    await pass()
    expect(row(id)).toMatchObject({ state: 'credited' })
    db().prepare("UPDATE tasks SET status='in_progress', updated_at=? WHERE id=?").run(NOW + 1, id)
    await pass(NOW + 2)
    expect(row(id)).toMatchObject({ state: 'waiting', credited_points: 0 })
    db().prepare("UPDATE tasks SET status='done', updated_at=? WHERE id=?").run(NOW + 3, id)
    code(id, 'h2'); stage(id, 'deploy', { condition: 'deployed' }, 'done', NOW + 4)
    await pass(NOW + 5)
    expect(row(id)).toMatchObject({ state: 'credited', judged_key: 'code:h2' })
    expect(judge).toHaveBeenCalledTimes(2)
  })

  it('backs off a failed judgment and retries from the stored schedule', async () => {
    const id = task()
    judge.mockRejectedValueOnce(new Error('timeout'))
    await pass()
    expect(row(id)).toMatchObject({ state: 'pending', attempts: 1, next_assess_at: NOW + WORK_POINT_RULES.backoffMs })
    await pass(NOW + 1)
    expect(judge).toHaveBeenCalledTimes(1)
    await pass(NOW + WORK_POINT_RULES.backoffMs)
    expect(row(id)).toMatchObject({ state: 'credited', points: 8 })
  })

  it('marks a judgment failed after the last attempt, retries it daily, and keeps the drift check running', async () => {
    const settled = task()
    await pass()
    const failed = task()
    judge.mockImplementation(async (_p, id) => {
      if (id === failed) throw new Error('unjudgeable')
      return { points: 8, anchor: 8, reason: 'recheck', model: 'm' }
    })
    for (let i = 1; i <= WORK_POINT_RULES.maxAttempts; i++) await pass(NOW + i * DAY)
    expect(row(failed)).toMatchObject({ state: 'failed', attempts: WORK_POINT_RULES.maxAttempts, next_assess_at: NOW + 5 * DAY + WORK_POINT_RULES.failedRetryMs })
    expect(workPointsDrift(db(), NOW + 5 * DAY).checks).toBeGreaterThan(0)
    // Still failed when its task changes without a new delivery, and judged again a day later.
    judge.mockImplementation(async () => ({ points: 5, anchor: 8, reason: 'r', model: 'm' }))
    db().prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(NOW + 5 * DAY + 1, failed)
    await pass(NOW + 5 * DAY + 1)
    expect(row(failed)?.state).toBe('failed')
    await pass(NOW + 6 * DAY)
    expect(row(failed)).toMatchObject({ state: 'credited', points: 5 })
    expect(row(settled)?.state).toBe('credited')
  })

  const settled = () => workPointsSettled(db(), NOW - 7 * DAY, NOW, NOW)
  it('settles eligible rows once across page boundaries and rolls all pages back on failure', () => {
    const ids = Array.from({ length: 2060 }, () => task())
    db().prepare("UPDATE tasks SET status='in_progress' WHERE id=?").run(ids[3])
    db().prepare('UPDATE tasks SET rowid=9007199254740993 + rowid WHERE rowid > 2040').run()
    db().prepare("INSERT INTO owner_task_links (task_id, bet_id, request_id, created_at) VALUES (?, 'b', 'r', 0)").run(ids[2050])
    db().exec(`CREATE TEMP TRIGGER stop_page BEFORE INSERT ON work_points_v2
      WHEN (SELECT count(*) FROM work_points_v2) = 2051 BEGIN SELECT RAISE(ABORT, 'rollback page'); END`)
    try {
      expect(settled).toThrow('rollback page')
      expect(db().prepare('SELECT count(*) FROM work_points_v2').pluck().get()).toBe(0)
    } finally { db().exec('DROP TRIGGER stop_page') }
    expect(settled()).toBe(false)
    expect(db().prepare('SELECT task_id FROM work_points_v2 ORDER BY rowid').pluck().all()).toEqual(ids.filter((_, i) => i !== 3))
    expect(row(ids[2050])?.origin_kind).toBe('owner')
    db().prepare("UPDATE tasks SET status='canceled', updated_at=?").run(NOW)
    expect(settled()).toBe(true)
    expect(db().prepare("SELECT count(*) FROM work_points_v2 WHERE state='excluded'").pluck().get()).toBe(2059)
  })

  it('keeps complete complexity payloads while syncing a snapshot and rolls back failed writes', () => {
    const ids = Array.from({ length: 16 }, () => task())
    const text = JSON.stringify({ evidence: '大'.repeat(16000) })
    db().prepare('UPDATE tasks SET complexity=?').run(text)
    db().exec(`CREATE TEMP TRIGGER stop_sync BEFORE INSERT ON work_points_v2
      WHEN (SELECT count(*) FROM work_points_v2) = 5 BEGIN SELECT RAISE(ABORT, 'test rollback'); END`)
    try {
      expect(settled).toThrow('test rollback')
      expect(db().prepare('SELECT count(*) FROM work_points_v2').pluck().get()).toBe(0)
    } finally { db().exec('DROP TRIGGER stop_sync') }
    expect(settled()).toBe(false)
    for (const id of ids) expect(JSON.parse(row(id)!.estimate as string)).toEqual({ v1Points: null, complexity: text })
    expect(workPointsDrift(db(), NOW)).toEqual({ checks: 0, same: 0, withinOneStep: 0, meanSteps: null })
  })

  it('invalidates a sample taken during an asynchronous judgment on the caller clock', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    task()
    judge.mockImplementationOnce(async () => {
      clock.mockReturnValue(121000)
      return { points: 8, anchor: 8, reason: 'one stage', model: 'm' }
    })
    await pass()
    expect(metrics['work-points-v2'].workPointsChangedAt(db())).toBeGreaterThan(NOW + 60_000)
  })

  const provisional = () => workPointsRecoverable(db(), NOW - 7 * DAY, NOW, NOW)
  it.each([
    ['a judgment still to come', () => { task() }, false, [false, false]],
    ['a code task not yet looked up on its default branch', () => { code(task(), 'h1') }, false, [true, true]],
    ['a judgment that ran out of attempts', () => { const id = task(); settled(); db().prepare("UPDATE work_points_v2 SET state='failed' WHERE task_id=?").run(id) }, true, [true, false]],
    ['a delivery before the window', () => { task({ completedAt: NOW - 8 * DAY }) }, true, [false, false]]
  ])('holds a daily sample back for %s only until the pass settles it, and marks it provisional while credit can still come', async (_name, setup, ready, [before, after]) => {
    setup()
    expect([settled(), provisional()]).toEqual([ready, before])
    await pass()
    expect([settled(), provisional()]).toEqual([true, after])
  })

  it('backfills only tasks delivered within the window before install', async () => {
    const recent = task({ completedAt: NOW - 27 * DAY })
    const old = task({ completedAt: NOW - 29 * DAY })
    await pass()
    expect(row(recent)?.state).toBe('credited')
    expect(row(old)).toBeUndefined()
  })

  it('re-judges a few credited tasks once a day and reports drift without changing credit', async () => {
    const a = task(), b = task()
    await pass()
    judge.mockImplementation(async (_p, taskId) => ({ points: taskId === a ? 8 : 13, anchor: 8, reason: 'again', model: 'm' }))
    await pass(NOW + DAY)
    expect(workPointsDrift(db(), NOW + DAY)).toEqual({ checks: 2, same: 1, withinOneStep: 2, meanSteps: 0.5 })
    expect([row(a)?.points, row(b)?.points]).toEqual([8, 8])
    await pass(NOW + DAY + 1)
    expect(workPointsDrift(db(), NOW + DAY + 1).checks).toBe(2)
  })

  it('records who proposed the work', async () => {
    const user = task(), owner = task(), atelier = task()
    db().prepare("INSERT INTO owner_task_links (task_id, bet_id, request_id, created_at) VALUES (?, 'b', 'r', 0)").run(owner)
    db().prepare("INSERT INTO task_follow_up_links (source_task_id, proposal_key, title, created_task_id, created_at) VALUES ('src', 'k', 'x', ?, 0)").run(atelier)
    await pass()
    expect([row(user)?.origin_kind, row(owner)?.origin_kind, row(atelier)?.origin_kind]).toEqual(['user', 'owner', 'atelier'])
  })
})

describe('delivery attribution', () => {
  it('retains the credited member of a transitive group and deducts it only once across an inactive parent', () => {
    const records = [
      ['first', 'code:a', ['one', 'two'], 8, null],
      ['second', 'code:b', ['two', 'one'], 5, null],
      ['kept', 'code:b', ['one'], 3, 3],
      ['ancestor', 'code:c', ['one', 'three'], 8, null],
    ].map(([id, key, commits, points, credited]) => ({
      id, key, judgedKey: key, commits: JSON.stringify(commits), points, credited,
      coveredBy: null, liveAt: 1, state: 'credited'
    }))
    const writes: unknown[][] = []
    const db = {
      prepare(sql: string) {
        return {
          iterate: () => sql.includes('FROM work_points_v2') ? records : [{ id: 'first', parent: 'inactive' }, { id: 'inactive', parent: 'ancestor' }],
          run: (...args: unknown[]) => { if (sql.startsWith('UPDATE ')) writes.push(args) }
        }
      }
    } as unknown as ReturnType<typeof getDb>
    attributeWorkPoints(db, NOW)
    expect(writes).toEqual([
      ['covered', 'kept', 0, 'first'], ['covered', 'kept', 0, 'second'],
      ['credited', null, 5, 'ancestor']
    ])
  })
})

describe('streamed credit rows', () => {
  it('uses UTF-16 priority even when the SQL order differs, and closes both cursors before updating', () => {
    const records = ['\ue000', '🚀'].map(id => ({
      id, key: 'code:shared', judgedKey: 'code:shared', commits: '["example"]',
      points: 5, credited: null, coveredBy: null, liveAt: 42, state: 'credited'
    }))
    let open = 0
    const writes: unknown[][] = []
    const db = {
      prepare(sql: string) {
        return {
          *iterate() {
            open++
            try { if (sql.includes('FROM work_points_v2')) yield* records }
            finally { open-- }
          },
          run(...args: unknown[]) {
            expect(open).toBe(0)
            if (sql.startsWith('UPDATE ')) writes.push(args)
          }
        }
      }
    } as unknown as ReturnType<typeof getDb>
    attributeWorkPoints(db, NOW)
    expect(writes).toEqual([['covered', '🚀', 0, '\ue000'], ['credited', null, 5, '🚀']])
    expect(open).toBe(0)
    writes.length = 0
    records[1].commits = '['
    expect(() => attributeWorkPoints(db, NOW)).toThrow(SyntaxError)
    expect(open).toBe(0)
    expect(writes).toEqual([])
  })
})

it('repairs inactive rows in ledger order and treats null-to-zero as metadata only', () => {
  const updates: unknown[][] = []
  let open = false
  const records = [
    { id: 'a', state: 'excluded', credited: 0, coveredBy: null },
    { id: 'b', state: 'unverified', credited: null, coveredBy: null },
    { id: 'c', state: 'failed', credited: null, coveredBy: null },
    { id: 'd', state: 'excluded', credited: 0, coveredBy: 'a' }
  ]
  const db = { prepare(sql: string) {
    return {
      *iterate() {
        open = true
        try { if (sql.includes('FROM work_points_v2')) yield* records }
        finally { open = false }
      },
      run(...args: unknown[]) {
        expect(open).toBe(false)
        updates.push(args)
      }
    }
  } } as unknown as ReturnType<typeof getDb>
  attributeWorkPoints(db, NOW)
  expect(updates).toEqual([['unverified', null, 0, 'b'], ['failed', null, 0, 'c'], ['excluded', null, 0, 'd']])
})
