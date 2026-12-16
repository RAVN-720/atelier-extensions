// @vitest-environment node
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { migrateDiskCleanup } from '../src/migration'

it('adds cleanup storage to existing data and preserves settings and history on restart', () => {
  const sql = new Database(':memory:')
  try {
    sql.exec("CREATE TABLE tasks (id TEXT PRIMARY KEY, notes TEXT); INSERT INTO tasks VALUES ('existing', 'keep me')")
    migrateDiskCleanup(sql)
    // A new install opts in; an existing row keeps whatever it holds.
    expect(sql.prepare('SELECT enabled FROM disk_cleanup_state').get()).toEqual({ enabled: 0 })
    sql.exec(`UPDATE disk_cleanup_state SET enabled=1, last_below_at=123;
      INSERT INTO disk_cleanup_runs (id,kind,task_id,triggered_at,path,total_bytes,available_bytes,used_percent,status)
      VALUES ('first','task','existing',1,'/data',100,9,91,'open')`)
    // Simulate a 1.1.x database with an open run.
    sql.exec('ALTER TABLE disk_cleanup_runs DROP COLUMN chat_wait; ALTER TABLE disk_cleanup_runs DROP COLUMN pending_prune')
    migrateDiskCleanup(sql)
    expect(sql.prepare('SELECT chat_wait,pending_prune FROM disk_cleanup_runs').get()).toEqual({ chat_wait: null, pending_prune: null })
    const wait = JSON.stringify({ since: 12, accounts: ['Claude'], resumeAt: 45 })
    sql.prepare('UPDATE disk_cleanup_runs SET chat_wait=? WHERE id=?').run(wait, 'first')
    migrateDiskCleanup(sql)
    expect(sql.prepare('SELECT chat_wait FROM disk_cleanup_runs').get()).toEqual({ chat_wait: wait })
    expect(sql.prepare('SELECT * FROM tasks').all()).toEqual([{ id: 'existing', notes: 'keep me' }])
    expect(sql.prepare('SELECT enabled,last_below_at FROM disk_cleanup_state').get()).toEqual({ enabled: 1, last_below_at: 123 })
    expect(sql.prepare('SELECT id,status FROM disk_cleanup_runs').all()).toEqual([{ id: 'first', status: 'open' }])
    expect(() => sql.exec(`INSERT INTO disk_cleanup_runs (id,kind,triggered_at,path,total_bytes,available_bytes,used_percent,status)
      VALUES ('second','task',2,'/data',100,9,91,'open')`)).toThrow(/UNIQUE/)
    sql.exec(`INSERT INTO disk_cleanup_runs (id,kind,triggered_at,path,total_bytes,available_bytes,used_percent,status,outcome)
      VALUES ('notice','notice',2,'/data',100,9,91,'closed','cap')`)
    sql.exec("UPDATE disk_cleanup_runs SET status='closed' WHERE id='first'")
    sql.exec(`INSERT INTO disk_cleanup_runs (id,kind,triggered_at,path,total_bytes,available_bytes,used_percent,status)
      VALUES ('second','task',3,'/data',100,9,91,'open')`)
    expect(sql.prepare("SELECT count(*) AS n FROM disk_cleanup_runs WHERE status='open'").get()).toEqual({ n: 1 })
  } finally { sql.close() }
})

it('backfills only closed below-threshold task outcomes, preserving measurements across restarts', () => {
  const sql = new Database(':memory:')
  try {
    migrateDiskCleanup(sql)
    const rows = [
      ['below', 'task', 'closed', 'nothing_freed', 81.49],
      ['high', 'task', 'closed', 'nothing_freed', 96.9],
      ['threshold', 'task', 'closed', 'nothing_freed', 90],
      ['unknown', 'task', 'closed', 'nothing_freed', null],
      ['notice', 'notice', 'closed', 'nothing_freed', 81.49],
      ['open', 'task', 'open', 'nothing_freed', 81.49],
      ['freed', 'task', 'closed', 'freed', 81.49],
      ['canceled', 'task', 'closed', 'canceled', 81.49],
      ['deleted', 'task', 'closed', 'deleted', 81.49]
    ]
    const insert = sql.prepare(`INSERT INTO disk_cleanup_runs
      (id,kind,status,outcome,final_used_percent,triggered_at,path,total_bytes,available_bytes,used_percent,baseline_available_bytes,freed_bytes)
      VALUES (?,?,?,?,?,1,'/data',100000000000,9000000000,91,19000000000,-550993920)`)
    for (const row of rows) insert.run(...row)
    const read = () => sql.prepare('SELECT * FROM disk_cleanup_runs ORDER BY id').all() as Array<{ id: string; outcome: string }>
    const before = read()
    migrateDiskCleanup(sql)
    expect(read()).toEqual(before.map(row => row.id === 'below' ? { ...row, outcome: 'below_threshold' } : row))
    const after = read()
    migrateDiskCleanup(sql)
    expect(read()).toEqual(after)
  } finally { sql.close() }
})
