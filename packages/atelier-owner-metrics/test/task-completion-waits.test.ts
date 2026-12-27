// @vitest-environment node
// Moved from core src/main/task-completion-retirement.test.ts: closing a workflow task retires its human wait for the user's score.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initDb, getDb } from '@atelier-main/db'
import { taskHandlers } from '@atelier-main/task-handlers'
import { metrics, registerOwnerMetrics } from './extension'
const { userWaits, openUserWaits } = metrics['user-engagement']

const dir = mkdtempSync(join(tmpdir(), 'owner-metrics-completion-'))
const previous = process.env.ATELIER_DATA
const now = new Date('2026-11-06T12:00:00+08:00').getTime()
const arrived = now - 2 * 86_400_000
beforeAll(() => { process.env.ATELIER_DATA = dir; initDb() })
beforeEach(registerOwnerMetrics)
afterAll(() => {
  vi.restoreAllMocks()
  getDb().$client.close()
  if (previous === undefined) delete process.env.ATELIER_DATA
  else process.env.ATELIER_DATA = previous
  rmSync(dir, { recursive: true, force: true })
})

it('marking a parallel workflow done ends its human wait on that day and later', () => {
  const id = 'parallel-complete', sql = getDb().$client
  sql.prepare('INSERT INTO workflows(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(id, id, arrived, arrived)
  sql.prepare("INSERT INTO tasks(id,title,status,workflow_id,created_at,updated_at) VALUES(?,?,'in_progress',?,?,?)").run(id, id, id, arrived, arrived)
  const node = sql.prepare("INSERT INTO workflow_nodes(id,workflow_id,name,kind,assignee_type,created_at,updated_at) VALUES(?,?,?,'stage',?,?,?)")
  node.run(`${id}-agent`, id, 'Implementation', 'codex', arrived, arrived)
  node.run(`${id}-human`, id, 'Review', 'human', arrived, arrived)
  sql.prepare("INSERT INTO task_node_visits(id,task_id,node_id,status,arrived_at,created_at,completed_at,routed_at) VALUES(?,?,?,'done',?,?,?,?)")
    .run(`${id}-agent`, id, `${id}-agent`, arrived, arrived, arrived + 100, arrived + 100)
  sql.prepare("INSERT INTO task_node_visits(id,task_id,node_id,status,arrived_at,created_at,escalation) VALUES(?,?,?,'active',?,?,'Needs review')")
    .run(`${id}-human`, id, `${id}-human`, arrived, arrived)
  sql.prepare("INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,created_at,completed_at,output) VALUES(?,?,?,?,'done',?,?,?)")
    .run(`${id}-done`, id, `${id}-agent`, `${id}-agent`, arrived, arrived + 100, '{"summary":"Implemented"}')
  sql.prepare("INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,created_at,retryable,next_retry_at) VALUES(?,?,?,?,'waiting',?,1,?)")
    .run(`${id}-record`, id, `${id}-human`, `${id}-human`, arrived, now + 1000)
  sql.prepare("INSERT INTO agent_interactions(id,request_key,scope_kind,scope_id,scope_version,task_id,title,html,status,created_at,updated_at) VALUES(?,?,'workflow-stage',?,'1',?,'Review','<form></form>','pending',?,?)")
    .run(`${id}-question`, `${id}-question`, id, id, arrived, arrived)
  expect(userWaits(sql, '2026-11-06').stale.some(row => row.taskId === id)).toBe(true)
  expect(openUserWaits(sql, now).some(row => row.taskId === id)).toBe(true)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  taskHandlers['task.update']({ id, status: 'done' })
  expect(sql.prepare('SELECT status FROM tasks WHERE id=?').get(id)).toEqual({ status: 'done' })
  expect(userWaits(sql, '2026-11-06').stale.some(row => row.taskId === id)).toBe(false)
  expect(openUserWaits(sql, now).some(row => row.taskId === id)).toBe(false)
  expect(userWaits(sql, '2026-11-07').stale.some(row => row.taskId === id)).toBe(false)
})
