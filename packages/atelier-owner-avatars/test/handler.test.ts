// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '@atelier-main/db/schema'

const mocks = vi.hoisted(() => ({
  orm: null as unknown as { $client: import('better-sqlite3').Database },
  run: vi.fn(), pending: vi.fn()
}))
vi.mock('@atelier-main/db', () => ({ getDb: () => mocks.orm }))
vi.mock('@atelier-main/chat-turn', () => ({ runChatTurn: mocks.run, pendingChatMessages: mocks.pending }))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
vi.mock('@atelier-main/codex', () => ({ runCodex: vi.fn() }))
vi.mock('@atelier-main/image-decode', () => ({ decodeImageFormat: vi.fn(async () => 'png') }))
import { runCodex } from '@atelier-main/codex'
import { resetOwnerRunAdmission } from '@atelier-main/owner-run-admission'
import { ownersHandlers } from '@atelier-main/owners-handlers'
import { bus } from '@atelier-main/bus'
import { ValidationError } from '@atelier-main/validation'
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { createOwnerAvatarService } from '../src/index'

function registerAvatars() {
  registerExtension({ id: 'fixture-owner-avatars', source: 'installed', version: '1.0.0' }, hooks => {
    hooks.feature('owner-avatars', () => ({ createService: createOwnerAvatarService }))
  })
}

let db: Database.Database, seq = 0, dataDir: string, priorData: string | undefined
const create = (over: Record<string, unknown> = {}) => ownersHandlers['owners.create']({ requestId: `req-${++seq}`, name: 'Shop Alerts', handle: 'shop-alerts', loop: 'Keep Shop alerts quiet', ...over } as never) as ReturnType<typeof Object> & { id: string; handle: string; conversationId: string }
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  seq = 0; vi.clearAllMocks()
  resetOwnerRunAdmission()
  resetExtensionsForTest()
  registerAvatars()
  priorData = process.env.ATELIER_DATA; dataDir = mkdtempSync(join(tmpdir(), 'owners-handlers-')); process.env.ATELIER_DATA = dataDir
  vi.mocked(runCodex).mockImplementation(async options => { writeFileSync(join(options.cwd!, 'result.png'), 'png bytes'); return { reply: '', sessionId: '', usage: null } })
  db = migratedMemoryDb()
  mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
  mocks.pending.mockReturnValue([])
  mocks.run.mockImplementation((_input: unknown, onQueued?: (id: string) => void) => { onQueued?.(`message-${++seq}`); return Promise.resolve({ conversationId: 'c', reply: '  Persona text  ', finalReply: '  Persona text  ' }) })
})
afterEach(() => { resetExtensionsForTest(); db.close(); if (priorData === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = priorData; rmSync(dataDir, { recursive: true, force: true }) })

type AvatarView = { avatar: { id: string; status: string; dataUrl?: string; error?: string } | null }
const avatarOf = (id: string) => (ownersHandlers['owners.list'](undefined as never) as Array<AvatarView & { id: string }>).find(item => item.id === id)?.avatar
const ready = (id: string) => vi.waitFor(() => expect(avatarOf(id)?.status).toBe('ready'))

describe('owner avatars', () => {
  it('starts the avatar only after the persona draft settles, from the persona text', async () => {
    let settle!: () => void
    mocks.run.mockImplementation((_input: unknown, onQueued?: (id: string) => void) => { onQueued?.('m'); return new Promise(resolve => { settle = () => resolve({ conversationId: 'c', reply: 'Quiet persona', finalReply: 'Quiet persona' }) }) })
    const owner = create()
    await flush()
    expect(runCodex).not.toHaveBeenCalled(); expect(avatarOf(owner.id)).toBeNull()
    settle()
    await ready(owner.id)
    expect(vi.mocked(runCodex).mock.calls[0][0].prompt).toContain('Persona data: Quiet persona')
    expect(avatarOf(owner.id)?.dataUrl).toBeUndefined()
    expect(ownersHandlers['owners.avatar']({ avatarId: avatarOf(owner.id)!.id } as never)).toEqual({ id: avatarOf(owner.id)!.id, status: 'ready', dataUrl: `data:image/png;base64,${Buffer.from('png bytes').toString('base64')}` })
  })
  it('sets the picture the user chose from outputs/ at once, replays by requestId, and refuses other files', async () => {
    const { mkdirSync } = await import('node:fs')
    const { decodeImageFormat } = await import('@atelier-main/image-decode')
    const owner = create(); await ready(owner.id)
    const before = avatarOf(owner.id)!.id
    mkdirSync(join(dataDir, 'agent', 'outputs'), { recursive: true })
    const pick = join(dataDir, 'agent', 'outputs', 'release-avatar-1.png')
    writeFileSync(pick, 'picked png')
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const set = await ownersHandlers['owners.setAvatar']({ requestId: 's1', ownerId: owner.id, path: pick } as never) as { id: string; status: string }
      expect(set).toEqual({ id: expect.any(String), status: 'ready' })
      expect(set.id).not.toBe(before)
      expect(avatarOf(owner.id)).toEqual({ id: set.id, status: 'ready' })
      expect(ownersHandlers['owners.avatar']({ avatarId: set.id } as never)).toMatchObject({ dataUrl: `data:image/png;base64,${Buffer.from('picked png').toString('base64')}` })
      expect(bus.broadcast).toHaveBeenCalledWith('owners:update', { ownerId: owner.id })
      expect(await ownersHandlers['owners.setAvatar']({ requestId: 's1', ownerId: owner.id, path: pick } as never)).toEqual(set)
      expect(avatarOf(owner.id)!.id).toBe(set.id)
      resetExtensionsForTest()
      expect(await ownersHandlers['owners.setAvatar']({ requestId: 's1', ownerId: owner.id, path: pick } as never)).toEqual(set)
      await expect(ownersHandlers['owners.setAvatar']({ requestId: 'without-feature', ownerId: owner.id, path: pick } as never))
        .rejects.toMatchObject({ code: 'owner_avatars_unavailable' })
      registerAvatars()
      const outside = join(dataDir, 'elsewhere.png'); writeFileSync(outside, 'png')
      await expect(ownersHandlers['owners.setAvatar']({ requestId: 's2', ownerId: owner.id, path: outside } as never)).rejects.toThrow(ValidationError)
      vi.mocked(decodeImageFormat).mockResolvedValueOnce('jpeg')
      await expect(ownersHandlers['owners.setAvatar']({ requestId: 's3', ownerId: owner.id, path: pick } as never)).rejects.toThrow('PNG')
      ownersHandlers['owners.archive']({ requestId: 'a', ownerId: owner.id } as never)
      await expect(ownersHandlers['owners.setAvatar']({ requestId: 's4', ownerId: owner.id, path: pick } as never)).rejects.toThrow('archived')
      expect(db.prepare('SELECT avatar_id AS id FROM owners WHERE id=?').get(owner.id)).toEqual({ id: set.id })
    } finally { log.mockRestore() }
  })
  it('regenerates with a new id, replays by requestId, and returns a running job as is', async () => {
    const owner = create(); await ready(owner.id)
    const before = avatarOf(owner.id)!.id
    let finish!: () => void
    vi.mocked(runCodex).mockImplementation(async options => { await new Promise<void>(resolve => { finish = resolve }); writeFileSync(join(options.cwd!, 'result.png'), 'second'); return { reply: '', sessionId: '', usage: null } })
    const first = ownersHandlers['owners.regenerateAvatar']({ requestId: 'regen', ownerId: owner.id } as never) as { id: string; status: string }
    expect(first).toMatchObject({ status: 'generating' }); expect(first.id).not.toBe(before)
    expect(ownersHandlers['owners.regenerateAvatar']({ requestId: 'regen', ownerId: owner.id } as never)).toEqual(first)
    expect(ownersHandlers['owners.regenerateAvatar']({ requestId: 'again', ownerId: owner.id } as never)).toEqual(first)
    expect(vi.mocked(runCodex)).toHaveBeenCalledTimes(2)
    finish(); await vi.waitFor(() => expect(avatarOf(owner.id)).toMatchObject({ id: first.id, status: 'ready' }))
  })
})

