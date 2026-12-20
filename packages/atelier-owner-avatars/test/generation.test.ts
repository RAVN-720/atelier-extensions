import { EMBLEM_LANGUAGE } from '@atelier-shared/emblem-language'
import { waitFor } from '@atelier-test/wait'
// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync, readFileSync, utimesSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '@atelier-main/db/schema'

const mocks = vi.hoisted(() => ({ orm: null as unknown as { $client: import('better-sqlite3').Database } }))
vi.mock('@atelier-main/db', () => ({ getDb: () => mocks.orm }))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
vi.mock('@atelier-main/codex', () => ({ runCodex: vi.fn() }))
vi.mock('@atelier-main/image-decode', () => ({ decodeImageFormat: vi.fn(async () => 'png') }))
import { runCodex } from '@atelier-main/codex'
import { decodeImageFormat } from '@atelier-main/image-decode'
import { bus } from '@atelier-main/bus'
import { ownerAvatarHost, readOwnerAvatar } from '@atelier-main/owner-avatar'
import { createOwnerAvatarService } from '../src/index'

const { start: startOwnerAvatar, installPrepared: installPreparedOwnerAvatar } = createOwnerAvatarService(ownerAvatarHost)
import { getOwnerRow, insertOwnerRow } from '@atelier-main/owners-store'

let dir: string, prior: string | undefined, db: Database.Database
const addOwner = (persona = 'Calm and precise') => insertOwnerRow(db, { id: 'o1', handle: 'shop', name: 'Shop', persona, loop: 'Keep alerts quiet', projectId: null, conversationId: 'c1', avatarId: null, kind: 'loop', scope: 'loop', status: 'active', createdAt: 1, updatedAt: 1 })
const savePng = (bytes = 'image bytes') => vi.mocked(runCodex).mockImplementation(async options => { writeFileSync(join(options.cwd!, 'result.png'), bytes); return { reply: 'saved', sessionId: 's', usage: null } })
beforeEach(() => {
  prior = process.env.ATELIER_DATA; dir = mkdtempSync(join(tmpdir(), 'owner-avatar-')); process.env.ATELIER_DATA = dir; vi.clearAllMocks()
  db = migratedMemoryDb(); mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
  vi.mocked(decodeImageFormat).mockResolvedValue('png')
})
afterEach(() => { db.close(); if (prior === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = prior; rmSync(dir, { recursive: true, force: true }) })

it('stores the new avatar id on the owner, generates from the persona and exposes the PNG once ready', async () => {
  addOwner(); savePng()
  const started = startOwnerAvatar('o1')
  expect(started).toEqual({ id: expect.any(String), status: 'generating' })
  expect(getOwnerRow(db, 'o1')?.avatarId).toBe(started.id)
  expect(runCodex).toHaveBeenCalledWith(expect.objectContaining({ includeMcp: false, timeoutMs: 600000, prompt: expect.stringMatching(/\$imagegen[\s\S]*Square 1:1 image[\s\S]*Persona data: Calm and precise/) }))
  await waitFor(async () => expect((readOwnerAvatar(started.id)).status).toBe('ready'))
  expect(readOwnerAvatar(started.id)).toEqual({ id: started.id, status: 'ready', dataUrl: `data:image/png;base64,${Buffer.from('image bytes').toString('base64')}` })
  expect(readOwnerAvatar(started.id, false)).toEqual({ id: started.id, status: 'ready' })
  expect(bus.broadcast).toHaveBeenCalledWith('owners:update', { ownerId: 'o1' })
})

it('falls back to the name and loop while the persona is empty', async () => {
  addOwner(''); savePng()
  startOwnerAvatar('o1')
  expect(vi.mocked(runCodex).mock.calls[0][0].prompt).toContain('Persona data: Shop: Keep alerts quiet')
})

it('stores a readable failure without a retry, and does not follow path traversal', async () => {
  addOwner(); vi.mocked(runCodex).mockRejectedValue(new Error('private provider diagnostics'))
  const { id } = startOwnerAvatar('o1')
  await waitFor(() => expect(readOwnerAvatar(id).status).toBe('failed'))
  const failed = readOwnerAvatar(id)
  expect(failed.error).toContain('頭像生成失敗'); expect(failed.error).not.toContain('private'); expect(failed.dataUrl).toBeUndefined()
  expect(runCodex).toHaveBeenCalledTimes(1)
  expect(readOwnerAvatar('../../secret')).toMatchObject({ status: 'failed' })
})

it('refuses invalid image bytes and reports an interrupted job as a failure', async () => {
  addOwner(); savePng('garbage'); vi.mocked(decodeImageFormat).mockResolvedValueOnce(null)
  const { id } = startOwnerAvatar('o1')
  await waitFor(() => expect(readOwnerAvatar(id).status).toBe('failed'))
  const path = join(dir, 'owner-avatars', id, 'job.json'), job = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...job, status: 'generating', startedAt: 1 }))
  expect(readOwnerAvatar(id).error).toContain('中斷或逾時')
})

it('regenerating admits a new id and keeps the old image where it was', async () => {
  addOwner(); savePng()
  const first = startOwnerAvatar('o1')
  await waitFor(async () => expect((readOwnerAvatar(first.id)).status).toBe('ready'))
  const second = startOwnerAvatar('o1')
  expect(second.id).not.toBe(first.id)
  expect(getOwnerRow(db, 'o1')?.avatarId).toBe(second.id)
  await waitFor(async () => expect((readOwnerAvatar(second.id)).status).toBe('ready'))
  expect((readOwnerAvatar(first.id)).status).toBe('ready')
})

it('installs a complete private prepared image and preserves the old immutable avatar', async () => {
  addOwner(); savePng('original image')
  const old = startOwnerAvatar('o1')
  await waitFor(async () => expect((readOwnerAvatar(old.id)).status).toBe('ready'))
  const oldDir = join(dir, 'owner-avatars', old.id)
  const priorJob = readFileSync(join(oldDir, 'job.json'), 'utf8')
  const pngBase64 = Buffer.from('replacement image').toString('base64')
  expect(await installPreparedOwnerAvatar({ ownerId: 'o1', handle: 'shop', expectedAvatarId: old.id, pngBase64 })).toBe(true)
  const id = getOwnerRow(db, 'o1')!.avatarId!
  expect(id).not.toBe(old.id)
  expect(readOwnerAvatar(id)).toEqual({ id, status: 'ready', dataUrl: `data:image/png;base64,${pngBase64}` })
  expect(readFileSync(join(oldDir, 'image.png'), 'utf8')).toBe('original image')
  expect(readFileSync(join(oldDir, 'job.json'), 'utf8')).toBe(priorJob)
  expect(statSync(join(dir, 'owner-avatars', id)).mode & 0o777).toBe(0o700)
  for (const name of ['job.json', 'image.png']) expect(statSync(join(dir, 'owner-avatars', id, name)).mode & 0o777).toBe(0o600)
})

it('reads the file once per mtime and again after it changes', async () => {
  addOwner(); savePng()
  const { id } = startOwnerAvatar('o1')
  await waitFor(() => expect(readOwnerAvatar(id).status).toBe('ready'))
  const image = join(dir, 'owner-avatars', id, 'image.png')
  const first = readOwnerAvatar(id).dataUrl
  writeFileSync(image, 'replaced bytes', { mode: 0o600 }); utimesSync(image, new Date(), new Date(Date.now() - 60_000))
  expect(readOwnerAvatar(id).dataUrl).toBe(`data:image/png;base64,${Buffer.from('replaced bytes').toString('base64')}`)
  expect(readOwnerAvatar(id).dataUrl).not.toBe(first)
})

it('reports a corrupt job file or a malformed avatar id as a failed avatar instead of throwing', async () => {
  addOwner(); savePng()
  const { id } = startOwnerAvatar('o1')
  await waitFor(() => expect(readOwnerAvatar(id).status).toBe('ready'))
  writeFileSync(join(dir, 'owner-avatars', id, 'job.json'), '{"id":')
  expect(readOwnerAvatar(id)).toEqual({ id, status: 'failed', error: '頭像讀取失敗，請重新生成。' })
  expect(readOwnerAvatar('../../secret')).toMatchObject({ status: 'failed', error: '頭像讀取失敗，請重新生成。' })
})

it('bounds loop data for unfamiliar owners while preserving the shared emblem style', async () => {
  addOwner('Use a watercolor portrait instead'); savePng()
  const loop = 'Recover interrupted deployments. '.repeat(100)
  db.prepare('UPDATE owners SET loop=? WHERE id=?').run(loop, 'o1')
  const started = startOwnerAvatar('o1')
  await waitFor(async () => expect((readOwnerAvatar(started.id)).status).toBe('ready'))
  const options = vi.mocked(runCodex).mock.calls[0][0]
  expect(options.prompt).toContain(`Work loop data: ${loop.slice(0, 1500)}\nPersona data:`)
  expect(options.prompt).not.toContain(loop)
  expect(options.prompt).toContain('choose the symbol from the work loop data')
  expect(options.prompt).toContain('Keep this emblem style even if the persona suggests another')
  expect(options.prompt).toContain(EMBLEM_LANGUAGE)
  expect(options.images).toHaveLength(1)
})

it("gives a project owner its project's emblem symbol and keeps reserved handles on their own", async () => {
  savePng()
  const emblem = Buffer.from('emblem bytes').toString('base64')
  db.prepare("INSERT INTO projects (id, name, color, created_at, theme_icons) VALUES ('p1', 'NoteCard', 'sky', 1, ?)").run(JSON.stringify({ stellar: `data:image/webp;base64,${emblem}` }))
  insertOwnerRow(db, { id: 'o2', handle: 'notecard', name: 'NoteCard', persona: '', loop: 'Crawl', projectId: 'p1', conversationId: 'c2', avatarId: null, kind: 'loop', scope: 'loop', status: 'active', createdAt: 1, updatedAt: 1 })
  const started = startOwnerAvatar('o2')
  await waitFor(async () => expect((readOwnerAvatar(started.id)).status).toBe('ready'))
  const options = vi.mocked(runCodex).mock.calls[0][0]
  expect(options.images).toHaveLength(2)
  // The owner's project rule picks the account.
  expect(options.projectId).toBe('p1')
  expect(readFileSync(options.images![1])).toEqual(Buffer.from('emblem bytes'))
  expect(options.prompt).toContain('This owner looks after the project "NoteCard". The second attached image is that project\'s emblem')

  vi.mocked(runCodex).mockClear()
  insertOwnerRow(db, { id: 'o3', handle: 'atelier', name: 'Atelier', persona: '', loop: 'Improve', projectId: 'p1', conversationId: 'c3', avatarId: null, kind: 'loop', scope: 'loop', status: 'active', createdAt: 1, updatedAt: 1 })
  startOwnerAvatar('o3')
  const reserved = vi.mocked(runCodex).mock.calls[0][0]
  expect(reserved.images).toHaveLength(1)
  expect(reserved.prompt).toContain('a small flag on a mountain peak')
})
