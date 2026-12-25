import { createMatterService } from './matters'
const { createMatterStore } = require('../dist/matter-store.js') as StoreBinding
import type { MatterDatabase, MatterContext, StoreBinding } from './host'
const { useMatterContext } = require('../dist/settings.js') as { useMatterContext(value: MatterContext | null): void }

export { createMatterService, createMatterStore, useMatterContext }
export type { MatterDatabase, MatterHost, MatterReadHost, CreationReply } from './host'
export type * from './contracts'
export type { MatterAttentionState, MatterRow } from './host'

/** Add the existing matter notice table and leave project and conversation ownership in the host. */
export function migrateMatters(database: Pick<MatterDatabase, 'exec'>): void {
  database.exec(`CREATE TABLE IF NOT EXISTS matter_notices (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    title TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_matter_notices_turn ON matter_notices(turn_id, created_at)`)
}

const feature = { createMatterService, createMatterStore, migrateMatters }

export type MatterFeature = typeof feature

export function activate(context: MatterContext & { features: { register<T extends object>(id: string, implementation: T): void } }): void {
  // Time zone and profile are read through the context each time they are used (SDK 1.17).
  useMatterContext(context)
  context.features.register('matters', feature)
}
