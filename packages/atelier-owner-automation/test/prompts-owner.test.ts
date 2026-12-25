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
import { PROMPTS_HANDLE, PROMPTS_LOOP, seedPromptsOwner } from './policy'

describe('seedPromptsOwner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prompts-owner-'))
  const db = () => getDb().$client
  beforeAll(() => { process.env.ATELIER_DATA = dir; initDb() })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  beforeEach(() => {
    mocks.draft.mockClear()
    for (const t of ['owner_metric_samples', 'owner_metrics', 'owners', 'projects']) db().prepare(`DELETE FROM ${t}`).run()
  })
  const flush = () => new Promise(resolve => setTimeout(resolve, 20))
  const owners = () => db().prepare('SELECT id, name, loop, kind, scope, status, project_id AS projectId FROM owners WHERE handle=?').all(PROMPTS_HANDLE) as Array<Record<string, string | null>>

  it('creates 「指令品質」 once in the Atelier project with the seven prompt metrics', async () => {
    db().prepare("INSERT INTO projects (id, name, created_at) VALUES ('p-atelier', 'Atelier', 0)").run()
    const id = seedPromptsOwner(db())
    expect(seedPromptsOwner(db())).toBeNull()
    expect(owners()).toEqual([{ id, name: '指令品質', loop: PROMPTS_LOOP, kind: 'loop', scope: 'loop', status: 'active', projectId: 'p-atelier' }])
    expect(db().prepare('SELECT key, direction FROM owner_metrics WHERE owner_id=? ORDER BY key').all(id)).toEqual([
      { key: 'prompt_clarity', direction: 'up' }, { key: 'prompt_contradiction', direction: 'up' }, { key: 'prompt_duplication', direction: 'up' },
      { key: 'prompt_layering', direction: 'up' }, { key: 'prompt_length', direction: 'up' }, { key: 'prompt_rules_lost', direction: 'down' }, { key: 'prompt_score', direction: 'up' }
    ])
    await flush()
    expect(mocks.draft).toHaveBeenCalledExactlyOnceWith(id)
  })

  it('leaves the project unset when its name is ambiguous', async () => {
    for (const id of ['a', 'b', 'c']) db().prepare("INSERT INTO projects (id, name, created_at) VALUES (?, 'Atelier', 0)").run(id)
    const id = seedPromptsOwner(db())
    expect(owners()).toMatchObject([{ id, projectId: null }])
    await flush()
  })

  it('does not recreate an archived owner', async () => {
    seedPromptsOwner(db())
    db().prepare("UPDATE owners SET status='archived' WHERE handle=?").run(PROMPTS_HANDLE)
    expect(seedPromptsOwner(db())).toBeNull()
    expect(owners()).toMatchObject([{ status: 'archived' }])
  })
})
