import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AvatarColor, OwnedProject, OwnerAvatar, OwnerAvatarHost, PreparedOwnerAvatar } from './host'
import { wasm } from './limits-wasm.json'
// In a source checkout this module is in src/. The package entry runs at root.
declare const PACKAGED: boolean
const referencePath = join(__dirname, typeof PACKAGED === 'undefined' ? '../emblem.png' : 'emblem.png')

export type { OwnerAvatarHost, PreparedOwnerAvatar } from './host'

const limits = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64'))).exports as {
  memory: WebAssembly.Memory; scratch(): number; capacity(): number
  can_replace(active: boolean, handle: boolean, pointer: boolean): number
  image_length(length: number, picked: boolean): number
  symbol(project: boolean, emblem: boolean): number
  job_limit(index: number): number; prompts_ptr(): number; prompts_len(): number
  encoded_limit(): number; output(): number
  decoded_size(total: number, padding: number): number
  chunk(n: number, total: number, last: boolean): number
}
const prompts = Buffer.from(limits.memory.buffer, limits.prompts_ptr(), limits.prompts_len()).toString().split('\0')
const format = (id: number, ...values: string[]) => prompts[id].replace(/\{(\d)\}/g, (_, slot) => values[Number(slot)])
const TIMEOUT = limits.job_limit(0), PROMPT_DATA_CHARS = limits.job_limit(1), ERROR_CHARS = limits.job_limit(2)
// A short V8 substring can pin a full persona or loop until generation settles.
const promptData = (text: string) =>
  Buffer.from(text.slice(0, PROMPT_DATA_CHARS), 'utf16le').toString('utf16le')

// No full-input UTF-8 conversion. The guest checks each UTF-16 block for
// canonical standard Base64 and decodes it into a bounded scratch buffer.
function preparedBytes(text: string): Buffer {
  if (!text || text.length > limits.encoded_limit()) throw new Error('Prepared avatar exceeds the image limit or is empty')
  const invalid = () => new Error('Prepared avatar has invalid image encoding')
  const size = limits.decoded_size(text.length, text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0)
  if (!size) throw invalid()
  const capacity = limits.capacity()
  const input = Buffer.from(limits.memory.buffer, limits.scratch(), capacity * 2)
  const output = Buffer.from(limits.memory.buffer, limits.output(), capacity / 4 * 3)
  let bytes: Buffer | undefined
  let used = 0
  try {
    for (let start = 0; start < text.length; start += capacity) {
      const block = text.slice(start, start + capacity)
      input.write(block, 'utf16le')
      const count = limits.chunk(block.length, text.length, start + block.length === text.length)
      if (!count || used + count > size) throw invalid()
      bytes ??= Buffer.allocUnsafe(size)
      used += output.copy(bytes, used, 0, count)
    }
    if (!bytes || used !== size) throw invalid()
    return bytes
  } finally { input.fill(0); output.fill(0) }
}
interface Job { id: string; status: 'generating' | 'ready' | 'failed'; owner: number; startedAt: number; error?: string }

/** The host's per-install data (SDK 1.17 `context.profile()`); `{}` when none was contributed. */
export interface OwnerAvatarOptions { profile(): Readonly<Record<string, unknown>> }
const NO_PROFILE: OwnerAvatarOptions = { profile: () => ({}) }

/** Prepared replacements the host's profile lists under `preparedAvatars`; the package ships none. */
export function profileAvatars(profile: Readonly<Record<string, unknown>>): readonly PreparedOwnerAvatar[] {
  const list = profile.preparedAvatars
  if (!Array.isArray(list)) return []
  return list.filter((entry): entry is PreparedOwnerAvatar => !!entry && typeof entry === 'object'
    && typeof entry.ownerId === 'string' && typeof entry.handle === 'string' && typeof entry.pngBase64 === 'string'
    && (entry.expectedAvatarId === null || typeof entry.expectedAvatarId === 'string'))
}

export function createOwnerAvatarService(host: OwnerAvatarHost, options: OwnerAvatarOptions = NO_PROFILE) {
  const root = () => join(host.dataPath(), 'owner-avatars')
  const directory = (id: string) => join(root(), id)
  function createDirectory(id: string): string {
    const dir = directory(id)
    mkdirSync(root(), { recursive: true, mode: 0o700 })
    mkdirSync(dir, { mode: 0o700 })
    return dir
  }

  function store(job: Job): void {
    const dir = directory(job.id), temporary = join(dir, `job-${crypto.randomUUID()}.tmp`)
    writeFileSync(temporary, JSON.stringify(job), { mode: 0o600 })
    renameSync(temporary, join(dir, 'job.json'))
  }

  /** Keep the current picture until both the new image and its ready job are complete.
   * A losing compare-and-set leaves only an unreferenced private directory, never a partial avatar. */
  async function installPreparedOwnerAvatar(entry: PreparedOwnerAvatar, now = Date.now()): Promise<boolean> {
    const matches = () => {
      const row = host.owner(entry.ownerId)
      return row && limits.can_replace(row.status === 'active', row.handle === entry.handle, row.avatarId === entry.expectedAvatarId)
    }
    if (!matches()) return false
    const bytes = preparedBytes(entry.pngBase64)
    if (await host.decodeImage(bytes, { extension: '.png' }) !== 'png') throw new Error('Prepared avatar is not a valid PNG')
    if (!matches()) return false
    const id = crypto.randomUUID(), dir = createDirectory(id)
    await writeFile(join(dir, 'image.png'), bytes, { mode: 0o600, flag: 'wx' })
    store({ id, status: 'ready', owner: process.pid, startedAt: now })
    const { ownerId, handle, expectedAvatarId } = entry
    const changed = host.installPreparedPointer({ ownerId, handle, expectedAvatarId }, id, now)
    if (changed) host.notify(ownerId)
    return changed
  }

  /** The user picked this image (owners.setAvatar): it replaces whatever picture the owner has.
   * Synchronous so the caller's receipt transaction covers the pointer change; the bytes
   * were decoded as PNG by the caller from the same single read. */
  function installOwnerAvatarImage(ownerId: string, bytes: Buffer, now = Date.now()): OwnerAvatar {
    if (!limits.image_length(bytes.length, true)) throw new Error('頭像圖片是空的或超過大小限制')
    const id = crypto.randomUUID(), dir = createDirectory(id)
    writeFileSync(join(dir, 'image.png'), bytes, { mode: 0o600, flag: 'wx' })
    store({ id, status: 'ready', owner: process.pid, startedAt: now })
    if (!host.replaceActivePointer(ownerId, id, now)) throw new Error('負責人不存在或已封存')
    return { id, status: 'ready' }
  }

  /** Admits a new avatar job for the owner, stores its id on the owner and generates in the
   * background. The prompt data is the owner's persona, or its name and loop while the persona is empty. */
  function startOwnerAvatar(ownerId: string): OwnerAvatar {
    const row = host.owner(ownerId)
    if (!row) throw new Error(`Owner ${ownerId} does not exist`)
    const subject = promptData(row.persona.trim() || `${row.name}: ${row.loop}`)
    const id = crypto.randomUUID(), dir = createDirectory(id)
    const job: Job = { id, status: 'generating', owner: process.pid, startedAt: Date.now() }
    // Atomic and exclusive: the job file appears complete or not at all (temp file, then a hard link that fails on EEXIST).
    const temporary = join(dir, `job-${crypto.randomUUID()}.tmp`)
    writeFileSync(temporary, JSON.stringify(job), { mode: 0o600 })
    try { linkSync(temporary, join(dir, 'job.json')) } finally { unlinkSync(temporary) }
    host.setGeneratingAvatar(ownerId, id)
    const project = host.emblemStyle.hasReservedEmblem(row.handle) ? null : host.ownedProject(ownerId, row.projectId)
    void generate(job, ownerId, subject, promptData(row.loop), host.emblemStyle.color(row.handle), project).catch(() => { /* A disk error stays recoverable through the persisted deadline. */ })
    return { id, status: 'generating' }
  }

  async function generate(job: Job, ownerId: string, subject: string, loop: string, color: AvatarColor, project: OwnedProject | null = null): Promise<void> {
    const dir = directory(job.id), output = join(dir, 'result.png')
    try {
      // The approved reference is stored in the local extension package.
      const reference = join(dir, 'reference.png')
      writeFileSync(reference, readFileSync(referencePath), { mode: 0o600, flag: 'wx' })
      const images = [reference]
      if (project?.emblem) {
        const emblem = join(dir, `project-emblem.${project.emblem.extension}`)
        writeFileSync(emblem, project.emblem.bytes, { mode: 0o600, flag: 'wx' })
        images.push(emblem)
      }
      const run = host.runCodex({
        images,
        usage: { purpose: 'owner-avatar', sourceId: ownerId },
        cwd: dir, includeMcp: false, timeoutMs: TIMEOUT,
        systemPrompt: prompts[0],
        prompt: format(1, host.emblemStyle.language, host.emblemStyle.fillSquare,
          format(2 + limits.symbol(!!project, !!project?.emblem), host.emblemStyle.disc(color.name),
            project ? project.name : color.style), loop, subject, output)
      })
      return settle(job, ownerId, dir, output, run)
    } catch (error) {
      failed(job, error)
      host.notify(ownerId)
    }
  }

  // The suspended frame receives paths only, never the project emblem buffer.
  async function settle(job: Job, ownerId: string, dir: string, output: string, run: Promise<unknown>) {
    try {
      await run
      if (!existsSync(output) || await realpath(output) !== join(await realpath(dir), 'result.png')) throw new Error('Codex 未回傳圖片；請確認 Codex 已登入且支援內建圖片生成。')
      if (!limits.image_length(statSync(output).size, false)) throw new Error('生成圖片超過 20 MB，請重試。')
      const bytes = await readFile(output)
      if (await host.decodeImage(bytes, { extension: '.png' }) !== 'png') throw new Error('生成結果不是有效的 PNG 圖片，請重試。')
      await writeFile(join(dir, 'image.png'), bytes, { mode: 0o600 })
      store({ ...job, status: 'ready' })
    } catch (error) {
      failed(job, error)
    }
    host.notify(ownerId)
  }

  function failed(job: Job, error: unknown) {
    const detail = error instanceof Error && /逾時|圖片|Codex 未回傳/.test(error.message) ? error.message : '頭像生成失敗，請確認 Codex 登入、訂閱額度及網路後重試。'
    store({ ...job, status: 'failed', error: detail.slice(0, ERROR_CHARS) })
  }

  let refreshing: Promise<void> | null = null

  /** Release images install once by their expected old id; later sweeps skip before decoding.
   * Share one batch across concurrent sweeps without admitting another generator job. */
  function refreshOwnerAvatars(entries?: readonly PreparedOwnerAvatar[], now = Date.now()): Promise<void> {
    if (refreshing) return refreshing
    const batch = entries ?? profileAvatars(options.profile())
    refreshing = (async () => {
      for (const entry of batch) {
        try { await installPreparedOwnerAvatar(entry, now) }
        catch { console.error('[owners] prepared avatar installation failed:', entry.ownerId) }
      }
    })().finally(() => { refreshing = null })
    return refreshing
  }

  return { start: startOwnerAvatar, install: installOwnerAvatarImage, installPrepared: installPreparedOwnerAvatar,
    refresh: refreshOwnerAvatars }
}

export function activate(context: { features: { register(id: string, implementation: object): void }; profile?(): Readonly<Record<string, unknown>> }): void {
  const options: OwnerAvatarOptions = { profile: () => context.profile?.() ?? {} }
  context.features.register('owner-avatars', { createService: (host: OwnerAvatarHost) => createOwnerAvatarService(host, options) })
}
