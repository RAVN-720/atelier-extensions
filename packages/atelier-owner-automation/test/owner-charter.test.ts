// @vitest-environment node
// Moved from core src/main/owner-runs.test.ts: a manual wake's run conversation carries the owner's persona and charter.
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOwnerAutomationHost } from '@atelier-main/owner-automation-host'
import { createOwnerAutomation } from '../src/index'
import { registerOwnerMetrics } from '../../atelier-owner-metrics/test/extension'
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { ownerLoopContext } from '@atelier-main/owner-charter'
// Loading the host module binds it, as the daemon's composition root does.
import '@atelier-main/owner-automation-host'
import { insertOwnerRow } from '@atelier-main/owners-store'
import { instructionCorpus } from '@atelier-main/prompt-corpus'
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
    const literal = 'Keep {{rules}} and {{name}} literally $& 🧩'
    db.prepare("UPDATE owners SET persona=? WHERE id='owner-shop'").run(literal)
    expect(ownerLoopContext(db, 'run-shop')).toBe(run.replace('Calm and brief', () => literal))
  } finally { db.close() }
})


it.each([false, true])('shares the fixed context instructions with resident and background summary turns (summary=%s)', async summary => {
  registerOwnerMetrics()
  const db = migratedMemoryDb(), dir = mkdtempSync(join(tmpdir(), 'owner-context-'))
  try {
    const host = createOwnerAutomationHost()
    const service = createOwnerAutomation({ ...host, policy: { ...host.policy,
      __paths: { dataDir: () => dir }, __system_conversations: { isOwnerConversation: (_db, id) => id === 'dialogue' }
    } })
    for (const id of ['dialogue', 'background', 'plain']) db.prepare('INSERT INTO conversations (id,title,created_at,updated_at) VALUES (?,?,0,0)').run(id, id)
    db.prepare("INSERT INTO owner_runs (id,owner_id,conversation_id,kind,title,status,started_at) VALUES ('run','atelier','background','manual','Manual wake','running',0)").run()
    if (summary) writeFileSync(join(dir, service.OWNER_LEDGER_SUMMARY_ON_FILE), '')
    registerExtension({ id: 'atelier-owner-automation', source: 'installed', version: '1.3.2', contentHash: 'context-fixture' }, hooks => {
      hooks.feature('owner-automation', () => ({ contractVersion: 2, createService: () => service }))
    })
    const corpus = await instructionCorpus(db, { repoRoot: null, home: dir })
    const block = corpus.blocks.find(block => block.id === 'extension:owner:ledger-summary')!
    const instructions = service.ownerContextInstructions()
    expect(block).toMatchObject({ text: instructions, source: 'extension:atelier-owner-automation/src/atelier-owner-context.ts#ownerContextInstructions' })
    for (const id of ['owner:ledger-summary', 'owner:wake:ledger-summary']) {
      expect(corpus.bundles.find(bundle => bundle.id === id)?.blocks).toEqual(expect.arrayContaining(['charter:atelier', block.id]))
    }
    expect(corpus.bundles.find(bundle => bundle.id === 'owner:wake:ledger-summary')?.blocks).toContain('extension:owner:wake')
    expect(instructions).toContain(service.OWNER_LEDGER_READS)
    for (const id of ['dialogue', 'background']) {
      const rendered = service.ownerContext(db, id, 0)
      expect(rendered.includes(instructions)).toBe(summary)
      expect(rendered).toContain(service.ownerCharter())
      // The fixed corpus contribution excludes the serialized per-turn ledger in either mode.
      const ledger = rendered.slice(rendered.indexOf('\nLedger') + 1, rendered.lastIndexOf('\n</owner_context>'))
      const body = ledger.slice(ledger.indexOf(': {') + 2)
      expect(JSON.parse(body)).toHaveProperty('counterCommit')
      expect(instructions).not.toContain(body)
    }
    expect(service.ownerContext(db, 'plain', 0)).toBe('')
    // A mode switch does not mutate the text used to score the supported summary variant.
    expect(service.ownerContextInstructions()).toBe(instructions)
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
})
