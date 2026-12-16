import type Database from 'better-sqlite3'

/** Additive, restart-safe storage for the daemon's cleanup monitor. */
export function migrateDiskCleanup(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS disk_cleanup_runs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('task','notice')),
      task_id TEXT,
      triggered_at INTEGER NOT NULL,
      path TEXT NOT NULL,
      total_bytes INTEGER NOT NULL,
      available_bytes INTEGER NOT NULL,
      used_percent REAL NOT NULL,
      baseline_available_bytes INTEGER,
      latest_at INTEGER, latest_available_bytes INTEGER, latest_used_percent REAL,
      status TEXT NOT NULL CHECK (status IN ('open','closed')),
      outcome TEXT,
      finished_at INTEGER, final_available_bytes INTEGER, final_used_percent REAL, freed_bytes INTEGER,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS disk_cleanup_runs_one_open ON disk_cleanup_runs(kind) WHERE status = 'open';
    CREATE INDEX IF NOT EXISTS disk_cleanup_runs_triggered ON disk_cleanup_runs(triggered_at);
    CREATE TABLE IF NOT EXISTS disk_cleanup_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      enabled_changed_at INTEGER,
      last_sample_at INTEGER, last_path TEXT, last_total_bytes INTEGER,
      last_available_bytes INTEGER, last_used_percent REAL, last_simulated INTEGER,
      last_below_at INTEGER
    );
    INSERT OR IGNORE INTO disk_cleanup_state (id, enabled) VALUES (1, 0);
    UPDATE disk_cleanup_runs SET outcome='below_threshold'
      WHERE kind='task' AND status='closed' AND outcome='nothing_freed' AND final_used_percent IS NOT NULL AND final_used_percent < 90;
  `)
  const columns = sqlite.prepare('PRAGMA table_info(disk_cleanup_runs)').all() as Array<{ name: string }>
  if (!columns.some(column => column.name === 'pending_prune')) sqlite.exec('ALTER TABLE disk_cleanup_runs ADD COLUMN pending_prune TEXT')
  if (!columns.some(column => column.name === 'chat_wait')) sqlite.exec('ALTER TABLE disk_cleanup_runs ADD COLUMN chat_wait TEXT')
}
