import {beforeEach as beforePolicies} from 'vitest'
import {registerOwnerAutomation} from './extension'
import {registerOwnerMetrics} from '../../atelier-owner-metrics/test/extension'
beforePolicies(()=>{registerOwnerMetrics();registerOwnerAutomation()})
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({ draft: vi.fn(async (_id: string) => {}) }))
vi.mock('@atelier-main/owners-handlers', () => ({ draftOwnerPersona: mocks.draft }))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
import { getDb, initDb } from '@atelier-main/db'
import { DISPATCH_HANDLE, DISPATCH_LOOP, LEGACY_DISPATCH_LOOP, upgradeDispatchMetrics } from './policy'
import { OWNER_PROJECT } from '@atelier-main/atelier-owner'
import { seedDispatchOwner } from '@atelier-main/dispatch-owner-context'

describe('seedDispatchOwner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-owner-'))
  const db = () => getDb().$client
  beforeAll(() => { process.env.ATELIER_DATA = dir; initDb() })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  beforeEach(() => {
    mocks.draft.mockClear()
    db().prepare("DELETE FROM efficiency_meta WHERE key IN ('dispatch_metrics_v2','dispatch_metrics_points_v2','dispatch_project_cleared')").run()
    for (const t of ['owner_metric_samples', 'owner_metrics', 'owners', 'projects']) db().prepare(`DELETE FROM ${t}`).run()
  })
  const flush = () => new Promise(resolve => setTimeout(resolve, 20))
  const owners = () => db().prepare('SELECT id, handle, name, loop, kind, scope, status, project_id AS projectId, conversation_id AS conversationId FROM owners WHERE handle=?').all(DISPATCH_HANDLE) as Array<Record<string, string | null>>

  it.each([
    [true, false],
    [true, true]
  ])('creates one cross-project loop owner with five efficiency metrics, idempotently (project: %s, prior migration: %s)', async (withProject, priorMigration) => {
    if (priorMigration) db().prepare("INSERT INTO efficiency_meta (key, value) VALUES ('dispatch_project_cleared', '1')").run()
    if (withProject) db().prepare('INSERT INTO projects (id, name, created_at) VALUES (?, ?, 0)').run(OWNER_PROJECT.id, OWNER_PROJECT.name)
    const id = seedDispatchOwner(db())
    expect(seedDispatchOwner(db())).toBeNull()
    const rows = owners()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id, kind: 'loop', scope: 'loop', status: 'active', projectId: null, loop: DISPATCH_LOOP })
    expect(db().prepare('SELECT 1 FROM conversations WHERE id=?').get(rows[0].conversationId)).toBeTruthy()
    const metrics = db().prepare('SELECT kind, key, direction FROM owner_metrics WHERE owner_id=? ORDER BY key').all(id)
    expect(metrics).toEqual([
      { kind: 'builtin', key: 'eff_ledger_coverage', direction: 'up' },
      { kind: 'builtin', key: 'eff_overhead_token_share', direction: 'down' },
      { kind: 'builtin', key: 'eff_points_v2_per_mtok', direction: 'up' },
      { kind: 'builtin', key: 'eff_rework_token_share', direction: 'down' },
      { kind: 'builtin', key: 'eff_tokens_per_task', direction: 'down' }
    ])
    await flush()
    expect(mocks.draft).toHaveBeenCalledExactlyOnceWith(id)
  })

  it('does not take over an active user-created owner with the dispatch handle', async () => {
    db().prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('cu', 'x', 0, 0)").run()
    db().prepare("INSERT INTO owners (id, handle, name, persona, loop, conversation_id, kind, scope, status, created_at, updated_at) VALUES ('ou', 'dispatch', 'Mine', '', '', 'cu', 'loop', 'loop', 'active', 0, 0)").run()
    expect(seedDispatchOwner(db())).toBeNull()
    await flush()
    expect(owners()).toHaveLength(1)
    expect(owners()[0].id).toBe('ou')
    expect(mocks.draft).not.toHaveBeenCalled()
  })

  it.each([
    true
  ])('clears the legacy project once, preserving metrics and later choices (interrupted: %s)', interrupted => {
    db().prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('legacy-context-chat', 'x', 0, 0) ON CONFLICT DO NOTHING").run()
    db().prepare("INSERT INTO owners (id, handle, name, persona, loop, project_id, conversation_id, kind, scope, status, created_at, updated_at) VALUES ('legacy-context', 'dispatch', 'Mine', '', '', ?, 'legacy-context-chat', 'loop', 'loop', 'active', 0, 0)").run(OWNER_PROJECT.id)
    db().prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, created_at) VALUES ('kept', 'legacy-context', 'builtin', 'eff_tokens_per_task', 'Kept', 'down', 'active', 0)").run()
    db().prepare("INSERT INTO owner_metric_samples (metric_id, date, value, measured_at) VALUES ('kept', '2026-11-25', 123, 0)").run()
    const metric = db().prepare('SELECT * FROM owner_metrics').all()
    const samples = db().prepare('SELECT * FROM owner_metric_samples').all()
    if (interrupted) {
      db().exec("CREATE TRIGGER interrupt_project_clear BEFORE INSERT ON efficiency_meta WHEN NEW.key='dispatch_project_cleared' BEGIN SELECT RAISE(ABORT, 'interrupted'); END")
      try {
        expect(() => seedDispatchOwner(db(), 100)).toThrow('interrupted')
        expect(owners()[0].projectId).toBe(OWNER_PROJECT.id)
        expect(db().prepare("SELECT 1 FROM efficiency_meta WHERE key='dispatch_project_cleared'").get()).toBeUndefined()
      } finally { db().exec('DROP TRIGGER interrupt_project_clear') }
    }
    expect(seedDispatchOwner(db(), 200)).toBeNull()
    expect(owners()[0].projectId).toBeNull()
    expect(db().prepare('SELECT * FROM owner_metrics').all()).toEqual(metric)
    expect(db().prepare('SELECT * FROM owner_metric_samples').all()).toEqual(samples)
    db().prepare("UPDATE owners SET project_id='manual-project' WHERE handle='dispatch'").run()
    expect(seedDispatchOwner(db(), 300)).toBeNull()
    expect(owners()[0].projectId).toBe('manual-project')
    expect(db().prepare("SELECT value FROM efficiency_meta WHERE key='dispatch_project_cleared'").get()).toEqual({ value: '200' })
  })

  it('does not recreate an archived dispatch owner', async () => {
    seedDispatchOwner(db())
    await flush()
    db().prepare("UPDATE owners SET status='archived' WHERE handle=?").run(DISPATCH_HANDLE)
    mocks.draft.mockClear()
    expect(seedDispatchOwner(db())).toBeNull()
    expect(owners()).toHaveLength(1)
    await flush()
    expect(mocks.draft).not.toHaveBeenCalled()
  })
})

describe('upgradeDispatchMetrics', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-upgrade-'))
  const db = () => getDb().$client
  beforeAll(() => { process.env.ATELIER_DATA = dir; initDb() })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  beforeEach(() => {
    for (const table of ['owner_metric_samples', 'owner_metrics', 'owners']) db().prepare(`DELETE FROM ${table}`).run()
    db().prepare("DELETE FROM efficiency_meta WHERE key IN ('dispatch_metrics_v2', 'dispatch_metrics_points_v2')").run()
  })
  function legacy(loop = LEGACY_DISPATCH_LOOP, status = 'active') {
    db().prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('legacy-conversation', 'x', 0, 0) ON CONFLICT DO NOTHING").run()
    db().prepare("INSERT INTO owners (id, handle, name, persona, loop, conversation_id, kind, scope, status, created_at, updated_at) VALUES ('legacy', 'dispatch', 'Mine', '', ?, 'legacy-conversation', 'loop', 'loop', ?, 0, 0)").run(loop, status)
    const old = ['eff_points_per_pct', 'eff_rework_cost_share', 'eff_overhead_share', 'eff_usage_coverage']
    for (const key of old) {
      db().prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, created_at) VALUES (?, 'legacy', 'builtin', ?, 'old', 'up', 'active', 0)").run(key, key)
      db().prepare("INSERT INTO owner_metric_samples (metric_id, date, value, measured_at) VALUES (?, '2026-11-04', 12.3, 0)").run(key)
    }
  }
  it('only replaces the exact legacy charter and leaves completed migrations alone', () => {
    const custom = LEGACY_DISPATCH_LOOP.toLowerCase()
    expect(custom).not.toBe(LEGACY_DISPATCH_LOOP)
    legacy(custom)
    upgradeDispatchMetrics(db(), 120)
    expect(db().prepare("SELECT loop FROM owners WHERE id='legacy'").pluck().get()).toBe(custom)
    const changes = () => db().prepare('SELECT total_changes()').pluck().get()
    const count = changes()
    upgradeDispatchMetrics(db(), 240)
    expect(changes()).toBe(count)
  })
  it('preserves a custom loop and archived status, and does not duplicate an existing proposed metric', () => {
    legacy('My custom loop', 'archived')
    db().prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, created_at) VALUES ('proposed', 'legacy', 'builtin', 'eff_tokens_per_task', 'custom label', 'down', 'proposed', 0)").run()
    upgradeDispatchMetrics(db(), 100)
    expect(db().prepare("SELECT loop, status FROM owners WHERE id='legacy'").get()).toEqual({ loop: 'My custom loop', status: 'archived' })
    expect(db().prepare("SELECT * FROM owner_metrics WHERE key='eff_tokens_per_task'").all()).toHaveLength(1)
    expect(db().prepare("SELECT * FROM owner_metrics WHERE status='active'").all()).toHaveLength(4)
  })
  it('rolls back an interrupted upgrade and safely retries on the next sweep', () => {
    legacy()
    db().exec("CREATE TRIGGER fail_upgrade BEFORE INSERT ON owner_metrics WHEN NEW.key='eff_points_v2_per_mtok' BEGIN SELECT RAISE(ABORT, 'interrupted'); END")
    expect(() => upgradeDispatchMetrics(db(), 100)).toThrow('interrupted')
    expect(db().prepare("SELECT * FROM efficiency_meta WHERE key='dispatch_metrics_v2'").get()).toBeUndefined()
    expect(db().prepare("SELECT * FROM owner_metrics WHERE status='retired'").all()).toHaveLength(0)
    db().exec('DROP TRIGGER fail_upgrade')
    upgradeDispatchMetrics(db(), 200)
    expect(db().prepare("SELECT * FROM owner_metrics WHERE status='active'").all()).toHaveLength(5)
  })
  it.each([
    ['moves an upgraded owner from v1 to v2 points once, keeping the v1 samples', 'active', ['eff_points_v2_per_mtok']],
    ['keeps the user\'s earlier retirement of the v1 metric', 'retired', []]
  ])('%s', (_name, v1Status, added) => {
    legacy()
    db().prepare("INSERT INTO efficiency_meta (key, value) VALUES ('dispatch_metrics_v2', '1')").run()
    db().prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, created_at) VALUES ('v1', 'legacy', 'builtin', 'eff_points_per_mtok', 'old', 'up', ?, 0)").run(v1Status)
    db().prepare("INSERT INTO owner_metric_samples (metric_id, date, value, measured_at) VALUES ('v1', '2026-11-04', 812, 0)").run()
    db().exec("CREATE TRIGGER fail_v2 BEFORE INSERT ON owner_metrics WHEN NEW.key='eff_points_v2_per_mtok' BEGIN SELECT RAISE(ABORT, 'interrupted'); END")
    if (added.length) {
      expect(() => upgradeDispatchMetrics(db(), 100)).toThrow('interrupted')
      expect(db().prepare("SELECT status FROM owner_metrics WHERE id='v1'").get()).toEqual({ status: 'active' })
    }
    db().exec('DROP TRIGGER fail_v2')
    upgradeDispatchMetrics(db(), 200)
    upgradeDispatchMetrics(db(), 300)
    expect(db().prepare("SELECT status FROM owner_metrics WHERE id='v1'").get()).toEqual({ status: 'retired' })
    expect(db().prepare("SELECT value FROM owner_metric_samples WHERE metric_id='v1'").all()).toEqual([{ value: 812 }])
    expect(db().prepare("SELECT key FROM owner_metrics WHERE key LIKE 'eff_points_v2%'").all().map(r => (r as { key: string }).key)).toEqual(added)
  })
})
