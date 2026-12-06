"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.migrateRoutines = migrateRoutines;
/** Additive: the user's routines, one run per routine per date, and the desktop reminder claim. */
function migrateRoutines(db) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL, body_json TEXT NOT NULL, source_chat_id TEXT,
      author TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_routines_status ON routines(status);
    CREATE TABLE IF NOT EXISTS routine_runs (
      routine_id TEXT NOT NULL, date TEXT NOT NULL, checked_json TEXT NOT NULL DEFAULT '[]', step_done_at_json TEXT NOT NULL DEFAULT '{}',
      skipped_json TEXT NOT NULL DEFAULT '[]', started_at INTEGER, finished_at INTEGER, energy INTEGER, updated_at INTEGER NOT NULL,
      PRIMARY KEY (routine_id, date)
    );
    CREATE TABLE IF NOT EXISTS routine_reminders (
      routine_id TEXT NOT NULL, date TEXT NOT NULL, desktop_sent_at INTEGER NOT NULL, PRIMARY KEY (routine_id, date)
    );
  `);
}
