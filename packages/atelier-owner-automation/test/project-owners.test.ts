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
import { isProjectOwner, projectOwnerId, projectOwnerLoop, seedProjectOwners } from './policy'

describe('seedProjectOwners', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-owners-'))
  const db = () => getDb().$client
  beforeAll(() => { process.env.ATELIER_DATA = dir; initDb() })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  beforeEach(() => {
    mocks.draft.mockClear()
    for (const t of ['project_owners', 'owner_metric_samples', 'owner_metrics', 'owners', 'projects']) db().prepare(`DELETE FROM ${t}`).run()
  })
  const flush = () => new Promise(resolve => setTimeout(resolve, 20))
  const addProject = (id: string, name: string, over: { kind?: string; status?: string; sort?: number } = {}) =>
    db().prepare('INSERT INTO projects (id, name, kind, status, sort_order, created_at) VALUES (?, ?, ?, ?, ?, 0)').run(id, name, over.kind ?? 'standard', over.status ?? 'active', over.sort ?? 0)
  const ownerOf = (projectId: string) => db().prepare(`SELECT o.name, o.handle, o.loop, o.kind, o.scope, o.status, o.project_id AS projectId
    FROM owners o JOIN project_owners po ON po.owner_id=o.id WHERE po.project_id=?`).get(projectId)

  it('gives every active standard project one loop owner and drafts each persona', async () => {
    addProject('p-shop', 'Shop', { sort: 1 })
    addProject('p-trip', 'Trip', { sort: 2 })
    addProject('p-matter', 'Tax filing', { kind: 'matter' })
    addProject('p-closed', 'Old site', { status: 'closed' })
    const created = seedProjectOwners(db())
    expect(created).toHaveLength(2)
    expect(seedProjectOwners(db())).toEqual([])
    expect(ownerOf('p-shop')).toEqual({ name: 'Shop 負責人', handle: 'shop', loop: projectOwnerLoop('Shop'), kind: 'loop', scope: 'loop', status: 'active', projectId: 'p-shop' })
    expect(ownerOf('p-trip')).toMatchObject({ handle: 'trip', projectId: 'p-trip' })
    expect(projectOwnerId(db(), 'p-matter')).toBeNull()
    expect(projectOwnerId(db(), 'p-closed')).toBeNull()
    expect(created.every(id => isProjectOwner(db(), id))).toBe(true)
    await flush()
    expect(mocks.draft.mock.calls.map(([id]) => id)).toEqual(created)
  })

  it.each([
    { name: 'Atelier', handle: 'atelier-project' },
    { name: 'Pupil 作業｜後台', handle: 'pupil' },
    { name: '音樂工作室', handle: 'project' },
    { name: 'Melody Rover', handle: 'melody-rover' }
  ])('derives a valid handle from the project name ($name → $handle)', ({ name, handle }) => {
    addProject('p', name)
    seedProjectOwners(db())
    expect(ownerOf('p')).toMatchObject({ handle })
  })

  it('numbers the handle when another owner already uses it', () => {
    addProject('p-shop', 'Shop', { sort: 1 })
    addProject('p-shop-2', 'Shop', { sort: 2 })
    seedProjectOwners(db())
    expect([ownerOf('p-shop'), ownerOf('p-shop-2')]).toMatchObject([{ handle: 'shop' }, { handle: 'shop-2' }])
  })

  it('keeps an archived project owner archived and does not replace it', () => {
    addProject('p-shop', 'Shop')
    const [id] = seedProjectOwners(db())
    db().prepare("UPDATE owners SET status='archived' WHERE id=?").run(id)
    expect(seedProjectOwners(db())).toEqual([])
    expect(ownerOf('p-shop')).toMatchObject({ status: 'archived' })
    expect(projectOwnerId(db(), 'p-shop')).toBe(id)
  })

  it('does not count an owner that merely points at the project as its project owner', () => {
    addProject('p-atelier', 'Atelier')
    db().prepare(`INSERT INTO owners (id, handle, name, persona, loop, project_id, conversation_id, kind, scope, status, created_at, updated_at)
      VALUES ('o-dispatch', 'dispatch', '派工', '', 'Dispatch', 'p-atelier', 'c-dispatch', 'loop', 'loop', 'active', 0, 0)`).run()
    const [id] = seedProjectOwners(db())
    expect(id).not.toBe('o-dispatch')
    expect(isProjectOwner(db(), 'o-dispatch')).toBe(false)
  })
})
