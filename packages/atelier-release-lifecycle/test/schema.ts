// Newer hosts fold these migrations into the Rust release batch. Apply just
// the requested schema so store fixtures still start with the same tables.
import type Database from 'better-sqlite3'
import * as schema from '@atelier-main/db/rust-schema'

function migration(name: string, batch: 'release-lifecycle' | 'release-runtime') {
  const legacy = (schema as unknown as Record<string, (db: Database.Database) => void>)[name]
  return legacy ?? ((db: Database.Database) => schema.applySchema(db, batch as Parameters<typeof schema.applySchema>[1]))
}
export const migrateReleaseLifecycle = migration('migrateReleaseLifecycle', 'release-lifecycle')
export const migrateReleaseRuntime = migration('migrateReleaseRuntime', 'release-runtime')
export const migrateReleaseEvidence = schema.migrateReleaseEvidence
