// @vitest-environment node
// Moved from core src/main/owner-runs.test.ts: a manual wake's run conversation carries the owner's persona and charter.
import { afterEach, expect, it } from 'vitest'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { ownerLoopContext } from '@atelier-main/owner-charter'
// Loading the host module binds it, as the daemon's composition root does.
import '@atelier-main/owner-automation-host'
import { insertOwnerRow } from '@atelier-main/owners-store'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { registerOwnerAutomation } from './extension'

afterEach(resetExtensionsForTest)

it('gives a run conversation and the dialogue the owner, its persona and the loop charter; other chats get nothing', () => {
  registerOwnerAutomation()
  const db = migratedMemoryDb()
  try {
    for (const id of ['dialogue-shop', 'run-shop', 'plain']) db.prepare('INSERT INTO conversations (id,title,created_at,updated_at) VALUES (?,?,0,0)').run(id, id)
    insertOwnerRow(db, { id: 'owner-shop', handle: 'shop', name: 'Shop', persona: 'Calm and brief', loop: 'Loop shop', projectId: null, conversationId: 'dialogue-shop', avatarId: null, kind: 'loop', scope: 'loop', status: 'active', createdAt: 0, updatedAt: 0 })
    db.prepare("INSERT INTO owner_runs (id,owner_id,conversation_id,kind,title,status,started_at) VALUES ('run','owner-shop','run-shop','manual','手動喚醒','running',0)").run()
    const run = ownerLoopContext(db, 'run-shop')
    expect(run).toContain('persona: Calm and brief')
    expect(run).toContain('<owner_charter>\nYou are an Atelier loop owner.')
    expect(ownerLoopContext(db, 'dialogue-shop')).toBe(run)
    expect(ownerLoopContext(db, 'plain')).toBe('')
  } finally { db.close() }
})
