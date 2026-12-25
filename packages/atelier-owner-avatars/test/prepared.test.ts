// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '@atelier-main/db/schema'

const mocks = vi.hoisted(() => ({ orm: null as unknown as { $client: import('better-sqlite3').Database } }))
vi.mock('@atelier-main/db', () => ({ getDb: () => mocks.orm }))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
vi.mock('@atelier-main/codex', () => ({ runCodex: vi.fn() }))
vi.mock('@atelier-main/image-decode', () => ({ decodeImageFormat: vi.fn(async () => 'png') }))
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, writeFile: vi.fn(original.writeFile) }
})
import { bus } from '@atelier-main/bus'
import { decodeImageFormat } from '@atelier-main/image-decode'
import { ownerAvatarHost, readOwnerAvatar } from '@atelier-main/owner-avatar'
import { createOwnerAvatarService, profileAvatars, type PreparedOwnerAvatar } from '../src/index'

const { refresh: refreshOwnerAvatars, installPrepared: installPreparedOwnerAvatar } = createOwnerAvatarService(ownerAvatarHost)
import { getOwnerRow, insertOwnerRow, updateOwnerRow } from '@atelier-main/owners-store'
import { createHash } from 'node:crypto'
import emblemReference from '../src/emblem-reference.json'

let dir: string, prior: string | undefined, db: Database.Database
const pngBase64 = Buffer.from('decoded test image').toString('base64')
const target = (handle = 'release'): PreparedOwnerAvatar => ({ ownerId: `owner-${handle}`, handle, expectedAvatarId: null, pngBase64 })
const add = (handle = 'release') => insertOwnerRow(db, {
  id: `owner-${handle}`, handle, name: handle, persona: '', loop: '', projectId: null, conversationId: `chat-${handle}`,
  avatarId: null, kind: 'loop', scope: 'loop', status: 'active', createdAt: 1, updatedAt: 1
})
const current = (handle = 'release') => getOwnerRow(db, `owner-${handle}`)!.avatarId
beforeEach(() => {
  vi.clearAllMocks()
  prior = process.env.ATELIER_DATA; dir = mkdtempSync(join(tmpdir(), 'owner-avatar-refresh-')); process.env.ATELIER_DATA = dir
  db = migratedMemoryDb(); mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
  vi.mocked(decodeImageFormat).mockResolvedValue('png')
})
afterEach(() => {
  vi.restoreAllMocks(); db.close()
  if (prior === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = prior
  rmSync(dir, { recursive: true, force: true })
})

it('shares concurrent batches and skips later sweeps before decoding', async () => {
  add()
  let finish!: (value: 'png') => void
  vi.mocked(decodeImageFormat).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const first = refreshOwnerAvatars([target()])
  const concurrent = refreshOwnerAvatars([target()])
  expect(concurrent).toBe(first)
  expect(current()).toBeNull()
  finish('png'); await Promise.all([first, concurrent])
  const installed = current()!
  expect(readOwnerAvatar(installed)).toEqual({ id: installed, status: 'ready', dataUrl: `data:image/png;base64,${pngBase64}` })
  await refreshOwnerAvatars([target()])
  expect(current()).toBe(installed)
  expect(decodeImageFormat).toHaveBeenCalledTimes(1)
  expect(bus.broadcast).toHaveBeenCalledTimes(1)
  expect(readdirSync(join(dir, 'owner-avatars'))).toEqual([installed])
})

it('leaves manual regeneration intact when it wins during image decoding', async () => {
  add()
  let finish!: (value: 'png') => void
  vi.mocked(decodeImageFormat).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = refreshOwnerAvatars([target()])
  const manual = crypto.randomUUID()
  updateOwnerRow(db, 'owner-release', { avatarId: manual })
  finish('png'); await pending
  expect(current()).toBe(manual)
  expect(bus.broadcast).not.toHaveBeenCalled()
  expect(readdirSync(dir)).toEqual([])
})

it('compares again after the awaited image write before replacing the owner pointer', async () => {
  add()
  const manual = crypto.randomUUID()
  vi.mocked(writeFile).mockImplementationOnce(async (path, bytes) => {
    if (typeof path !== 'string') throw new Error('Expected an avatar file path')
    writeFileSync(path, bytes as Uint8Array, { mode: 0o600 })
    updateOwnerRow(db, 'owner-release', { avatarId: manual })
  })
  await refreshOwnerAvatars([target()])
  expect(current()).toBe(manual)
  expect(bus.broadcast).not.toHaveBeenCalled()
})

it('skips missing, archived, mismatched and already replaced owners without decoding', async () => {
  add('release'); add('capacity'); add('coach')
  updateOwnerRow(db, 'owner-release', { status: 'archived' })
  updateOwnerRow(db, 'owner-coach', { avatarId: crypto.randomUUID() })
  await refreshOwnerAvatars([target('missing'), target('release'), { ...target('capacity'), handle: 'wrong' }, target('coach')])
  expect(decodeImageFormat).not.toHaveBeenCalled()
  expect(bus.broadcast).not.toHaveBeenCalled()
  expect(readdirSync(dir)).toEqual([])
})

it('records a safe failure and continues installing other entries', async () => {
  add('release'); add('capacity')
  vi.mocked(decodeImageFormat).mockRejectedValueOnce(new Error('sensitive diagnostics'))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await refreshOwnerAvatars([target('release'), target('capacity')])
  expect(current('release')).toBeNull()
  expect(readOwnerAvatar(current('capacity')!).status).toBe('ready')
  expect(error).toHaveBeenCalledExactlyOnceWith('[owners] prepared avatar installation failed:', 'owner-release')
})

it('rejects malformed, oversized and non-PNG images before exposing a replacement', async () => {
  add()
  for (const invalid of ['', 'invalid base64!', 'AB==', 'AAB=', 'ŁAAA', 'AA==AAAA', 'AAAA'.repeat(2047) + 'AA==AAAA', 'A'.repeat(Math.ceil(20 * 1024 * 1024 / 3) * 4 + 1)]) {
    await expect(installPreparedOwnerAvatar({ ...target(), pngBase64: invalid })).rejects.toThrow()
  }
  expect(decodeImageFormat).not.toHaveBeenCalled()
  vi.mocked(decodeImageFormat).mockResolvedValueOnce(null)
  await expect(installPreparedOwnerAvatar(target())).rejects.toThrow('not a valid PNG')
  expect(current()).toBeNull()
  expect(bus.broadcast).not.toHaveBeenCalled()
  expect(readdirSync(dir)).toEqual([])
})

it('keeps the previous pointer on a file write failure and retries on a later sweep', async () => {
  add()
  vi.mocked(writeFile).mockRejectedValueOnce(new Error('disk full'))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await refreshOwnerAvatars([target()])
  expect(current()).toBeNull()
  expect(bus.broadcast).not.toHaveBeenCalled()
  await refreshOwnerAvatars([target()])
  expect(readOwnerAvatar(current()!).status).toBe('ready')
  expect(error).toHaveBeenCalledTimes(1)
})

/** Reopen persisted state and reload the sweep instead of relying on its in-process single-flight. */
async function restartSweep(): Promise<typeof refreshOwnerAvatars> {
  const file = join(dir, 'owners.sqlite')
  await db.backup(file)
  db.close()
  db = new Database(file)
  mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
  vi.resetModules()
  return (await import('../src/index')).createOwnerAvatarService(ownerAvatarHost).refresh
}

it('does not replace an installed avatar after reopening persisted state and restarting the sweep', async () => {
  add()
  await refreshOwnerAvatars([target()])
  const installed = current()!
  const restartedRefresh = await restartSweep()
  await restartedRefresh([target()])
  expect(current()).toBe(installed)
  expect(readOwnerAvatar(installed).status).toBe('ready')
  expect(decodeImageFormat).toHaveBeenCalledTimes(1)
  expect(bus.broadcast).toHaveBeenCalledTimes(1)
  expect(readdirSync(join(dir, 'owner-avatars'))).toEqual([installed])
})

it('recovers after interruption between writing the replacement bytes and publishing its ready pointer', async () => {
  add()
  const previous = crypto.randomUUID()
  updateOwnerRow(db, 'owner-release', { avatarId: previous })
  const entry = { ...target(), expectedAvatarId: previous }
  vi.mocked(writeFile).mockImplementationOnce(async (path, bytes) => {
    if (typeof path !== 'string') throw new Error('Expected an avatar file path')
    writeFileSync(path, bytes as Uint8Array, { mode: 0o600 })
    throw new Error('simulated interruption after image write')
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await refreshOwnerAvatars([entry])
  expect(current()).toBe(previous)
  expect(bus.broadcast).not.toHaveBeenCalled()
  const [orphan] = readdirSync(join(dir, 'owner-avatars'))
  expect(readOwnerAvatar(orphan).status).toBe('failed')

  const restartedRefresh = await restartSweep()
  await restartedRefresh([entry])
  const installed = current()!
  expect(installed).not.toBe(previous)
  expect(installed).not.toBe(orphan)
  expect(readOwnerAvatar(installed)).toMatchObject({ status: 'ready', dataUrl: `data:image/png;base64,${pngBase64}` })
  await restartedRefresh([entry])
  expect(current()).toBe(installed)
  expect(bus.broadcast).toHaveBeenCalledTimes(1)
})

it('publishes exactly one complete avatar when independent installers race without the batch single-flight', async () => {
  add()
  const results = await Promise.all([installPreparedOwnerAvatar(target()), installPreparedOwnerAvatar(target())])
  expect(results.filter(Boolean)).toHaveLength(1)
  const installed = current()!
  expect(readOwnerAvatar(installed)).toEqual({ id: installed, status: 'ready', dataUrl: `data:image/png;base64,${pngBase64}` })
  expect(bus.broadcast).toHaveBeenCalledExactlyOnceWith('owners:update', { ownerId: 'owner-release' })
  await refreshOwnerAvatars([target()])
  expect(current()).toBe(installed)
  expect(decodeImageFormat).toHaveBeenCalledTimes(2)
})

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

it('ships no prepared avatars and installs the ones the profile lists when a sweep runs', async () => {
  add()
  let profile: Record<string, unknown> = {}
  const refresh = createOwnerAvatarService(ownerAvatarHost, { profile: () => profile }).refresh
  await refresh()
  expect(current()).toBeNull()
  expect(decodeImageFormat).not.toHaveBeenCalled()
  profile = { preparedAvatars: [target()] }
  await refresh()
  expect(readOwnerAvatar(current()!)).toMatchObject({ status: 'ready', dataUrl: `data:image/png;base64,${pngBase64}` })
})

it('keeps only well-formed profile entries', () => {
  expect(profileAvatars({})).toEqual([])
  expect(profileAvatars({ preparedAvatars: 'nope' })).toEqual([])
  expect(profileAvatars({ preparedAvatars: [target(), null, { ...target(), pngBase64: 1 }, { ...target(), expectedAvatarId: 3 }, { handle: 'x' }] })).toEqual([target()])
})

it('preserves the original emblem reference in release bundles', () => {
  const reference = Buffer.from(emblemReference.pngBase64, 'base64')
  expect(reference.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true)
  expect(createHash('sha256').update(reference).digest('hex')).toBe('e0b6a6d31e38384b76bd883d9f42857f5e3a3632af6b7fad11922c5905864422')
})
