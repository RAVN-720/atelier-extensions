// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { initDb, getDb } from '@atelier-main/db'
import { paceCauseSnapshot } from '@atelier-main/quota-pace-cause'

const directory = mkdtempSync(join(tmpdir(), 'atelier-quota-pace-cause-')), previous = process.env.ATELIER_DATA
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 12, 13)
beforeAll(() => {
  process.env.ATELIER_DATA = directory; initDb()
  getDb().$client.exec(`INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('t', 'Task', 'in_progress', 0, 0);
    INSERT INTO workflows (id, name, created_at, updated_at) VALUES ('w', 'Workflow', 0, 0);
    INSERT INTO workflow_nodes (id, workflow_id, name, kind, assignee_type, created_at, updated_at) VALUES
      ('agent', 'w', 'Dev', 'stage', 'codex', 0, 0), ('decision', 'w', 'Decide', 'stage', 'human', 0, 0), ('script', 'w', 'Check', 'stage', 'script', 0, 0)`)
})
afterAll(() => { getDb().$client.close(); if (previous === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = previous; rmSync(directory, { recursive: true, force: true }) })

let seq = 0
const stage = (status: string, createdAt: number, completedAt: number | null, errorCode: string | null = null, pausedAt: number | null = null, node = 'agent') => getDb().$client.prepare(`INSERT INTO task_stage_records
  (id, task_id, node_id, status, error_code, created_at, completed_at, user_paused_at) VALUES (?, 't', ?, ?, ?, ?, ?, ?)`).run(`s${++seq}`, node, status, errorCode, createdAt, completedAt, pausedAt)

it('counts only agent stage runs that were executing, not old paused, queued, human or script records', () => {
  // Hundreds of old paused attempts, which keep completed_at empty, and queued records.
  for (let i = 0; i < 300; i++) stage('failed', NOW - 48 * HOUR, null, i % 2 ? 'user_paused' : 'daemon_update_paused', NOW - 47 * HOUR)
  for (let i = 0; i < 20; i++) stage('waiting', NOW - 150 * 60_000, null, 'awaiting_resource')
  stage('running', NOW - 150 * 60_000, null)
  stage('running', NOW - 150 * 60_000, null)
  stage('done', NOW - 150 * 60_000, NOW - 2 * HOUR)
  // A stage waiting on the user's decision and a script stage hold no agent.
  stage('running', NOW - 150 * 60_000, null, null, null, 'decision')
  stage('done', NOW - 150 * 60_000, NOW - 30 * 60_000, null, null, 'script')
  // Paused inside the window: it ran until the pause.
  stage('failed', NOW - 150 * 60_000, null, 'user_paused', NOW - 100 * 60_000)
  const line = paceCauseSnapshot(getDb().$client, { key: 'k', providerId: 'codex-secondary', accountKey: 'account-b', since: NOW }, directory)
    .split('\n').find(text => text.startsWith('Concurrent stage runs'))!
  expect(line.split('; ').map(hour => Number(hour.split(' ').at(-1)))).toEqual([4, 3, 2])
})

it('lists stage runs still open at the alarm with their window tokens and a pending form, not paused or removed ones', () => {
  const db = getDb().$client
  db.exec(`INSERT INTO task_node_visits (id, task_id, node_id, status, arrived_at, created_at) VALUES ('v-open', 't', 'agent', 'active', 7, 7);
    INSERT INTO agent_interactions (id, request_key, scope_kind, scope_id, scope_version, interaction_kind, title, html, status, created_at, updated_at)
      VALUES ('q-open', 'workflow-stage:t:agent:go', 'workflow-stage', 't', 'agent:7', 'form', 'Go?', '<form></form>', 'pending', 0, 0)`)
  db.prepare(`INSERT INTO task_stage_records (id, task_id, node_id, visit_id, status, created_at) VALUES ('open-run', 't', 'agent', 'v-open', 'running', ?)`).run(NOW - 3 * HOUR)
  const usage = db.prepare(`INSERT INTO token_usage_events (id, source, source_id, ref_id, session_id, status, started_at, ended_at, created_at, updated_at)
    VALUES (?, 'task', 't', ?, ?, ?, ?, ?, 0, 0)`)
  usage.run('u-open', 'open-run', 'thread-open', 'started', NOW - 3 * HOUR, null)
  db.prepare(`INSERT INTO task_stage_records (id, task_id, node_id, status, created_at, completed_at)
    VALUES ('ended-run', 't', 'agent', 'completed', ?, ?)`).run(NOW - 3 * HOUR, NOW - HOUR)
  usage.run('u-ended', 'ended-run', 'thread-ended', 'recorded', NOW - 3 * HOUR, NOW - HOUR)
  // Events a pause or a deleted task left open before they were closed at the run's end.
  db.prepare(`INSERT INTO task_stage_records (id, task_id, node_id, status, error_code, created_at, user_paused_at) VALUES ('paused-run', 't', 'agent', 'failed', 'user_paused', ?, ?)`).run(NOW - 30 * HOUR, NOW - 29 * HOUR)
  usage.run('u-paused', 'paused-run', 'thread-paused', 'started', NOW - 30 * HOUR, null)
  usage.run('u-removed', 'removed-run', 'thread-removed', 'started', NOW - 30 * HOUR, null)
  const request = db.prepare(`INSERT INTO model_requests (id, runtime, at, home, root_session_id, thread_id, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, created_at)
    VALUES (?, 'codex', ?, 'home', ?, ?, ?, 0, 0, 0, 0, 0)`)
  // Unattributed polls inside the window count; spend before the window does not.
  for (let i = 0; i < 3; i++) request.run(`m-open-${i}`, NOW - HOUR + i, 'thread-open', 'thread-open', 400_000)
  request.run('m-before', NOW - 30 * HOUR, 'thread-open', 'thread-open', 9_000_000)
  request.run('m-ended', NOW - 2 * HOUR, 'thread-ended', 'thread-ended', 50_000)
  const openLine = () => paceCauseSnapshot(db, { key: 'k', providerId: 'codex-secondary', accountKey: 'account-b', since: NOW }, directory)
    .split('\n').find(text => text.startsWith('Open stage runs'))!
  expect(openLine()).toMatch(/^Open stage runs at alarm: 1; "Task" Dev open since .+, 1\.2M in window, form pending$/)

  const record = db.prepare(`INSERT INTO task_stage_records (id, task_id, node_id, status, created_at) VALUES (?, 't', ?, ?, ?)`)
  // Insert the later start first, then two identical starts in reverse alphabetical order.
  for (const [id, status, start, end] of [
    ['later', 'running', NOW, null],
    ['finished', 'completed', NOW - HOUR, NOW + 60_000],
    ['equal', 'running', NOW - HOUR, null],
    ['future', 'running', NOW + 60_000, null],
    ['queued', 'waiting', NOW - HOUR, null],
    ['boundary', 'completed', NOW - HOUR, NOW]
  ] as const) {
    record.run(id, id, status, start)
    usage.run('u-' + id, id, id, end ? 'recorded' : 'started', start, end)
    request.run('m-' + id, NOW, id, id, 50_000)
  }
  db.prepare(`INSERT INTO token_usage_events (id, source, source_id, ref_id, session_id, status, started_at, ended_at, created_at, updated_at)
    VALUES ('chat', 'chat', 't', 'finished', 'chat', 'recorded', ?, ?, 0, 0)`).run(NOW - HOUR, NOW + 1)

  db.exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<3000)
    INSERT INTO token_usage_events (id, source, source_id, ref_id, status, started_at, ended_at, created_at, updated_at)
    SELECT 'old-'||i, 'task', 't', 'old-'||i, 'recorded', i, i+1, 0, 0 FROM ids`)
  const prepare = vi.spyOn(db, 'prepare')
  const line = openLine()
  const sql = prepare.mock.calls.find(([query]) => query.includes('AS formPending'))![0]
  prepare.mockRestore()
  expect(line.split('; ')).toEqual([
    'Open stage runs at alarm: 4',
    expect.stringMatching(/^"Task" Dev open since .+, 1\.2M in window, form pending$/),
    ...['finished', 'equal', 'later'].map(id => expect.stringMatching(new RegExp(`^"Task" ${id} open since .+, 50k in window$`)))
  ])
  for (const analyze of [false, true]) {
    if (analyze) db.exec('ANALYZE')
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(NOW - 3 * HOUR, NOW, NOW, NOW, NOW) as { detail: string }[]
    const details = plan.map(row => row.detail).join('\n')
    expect(details).toContain('SEARCH e USING INTEGER PRIMARY KEY')
    expect(details).toContain('idx_token_usage_ended')
    expect(details).not.toContain('idx_token_usage_source')
    expect(openLine()).toBe(line)
  }
})

it('combines simultaneous hour boundaries and counts distinct subagents including zero-child runs', () => {
  const alarm = NOW + 100 * HOUR
  const db = getDb().$client
  stage('done', alarm - 4 * HOUR, alarm - 2 * HOUR)
  stage('done', alarm - 2 * HOUR, alarm - HOUR)
  stage('done', alarm - HOUR, alarm - HOUR)
  stage('done', alarm - HOUR, alarm - HOUR - 1)
  const insert = db.prepare(`INSERT INTO model_requests (id, runtime, at, home, root_session_id, thread_id, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, created_at, depth, stage_record_id)
    VALUES (?, 'codex', ?, 'home', 'session', ?, 0, 0, 0, 0, 0, 0, ?, ?)`)
  for (const [i, thread] of ['a', 'a', 'b', 'c'].entries()) insert.run('child-' + i, alarm, thread, i === 3 ? 0 : 1, i === 3 ? 'second' : 'first')
  const snapshot = paceCauseSnapshot(db, { key: 'k', providerId: 'codex-secondary', accountKey: 'account-b', since: alarm }, directory)
  // Earlier running stages stay open. Compare just the change at the boundaries.
  const peaks = snapshot.split('\n').find(text => text.startsWith('Concurrent stage runs'))!.split('; ').map(hour => Number(hour.split(' ').at(-1)))
  expect(peaks).toEqual([peaks[2] + 1, peaks[2] + 1, peaks[2]])
  expect(snapshot).toContain('Sub-agents per stage run: 2 runs, average 1.0, max 2')
})

it('streams ordered event deltas and closes the cursor at the end of the alarm window', async () => {
  const { hourlyPeaks } = await import('../src/pace')
  const closed = vi.fn()
  function* events() {
    try {
      yield { at: 0, delta: 2 }
      yield { at: HOUR, delta: -1 }
      yield { at: HOUR * 2 + 1, delta: 3 }
      yield { at: HOUR * 3, delta: 10 }
      throw new Error('read past window')
    } finally { closed() }
  }
  expect(hourlyPeaks(0, events()).map(row => row.peak)).toEqual([2, 1, 4])
  expect(closed).toHaveBeenCalledOnce()
})

it('propagates cursor failures and isolates the next snapshot', async () => {
  const { hourlyPeaks } = await import('../src/pace')
  const closed = vi.fn()
  function* broken() {
    try {
      yield { at: 0, delta: 2 }
      throw new Error('cursor failed')
    } finally { closed() }
  }
  expect(() => hourlyPeaks(0, broken())).toThrow('cursor failed')
  expect(closed).toHaveBeenCalledOnce()
  expect(hourlyPeaks(0, []).map(row => row.peak)).toEqual([0, 0, 0])
})
