import type { MatterDatabase } from './host'

/** Add the existing matter notice table and leave project and conversation ownership in the host. */
export function migrateMatters(database: Pick<MatterDatabase, 'exec'>): void {
  database.exec(`CREATE TABLE IF NOT EXISTS matter_notices (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    title TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_matter_notices_turn ON matter_notices(turn_id, created_at)`)
}
