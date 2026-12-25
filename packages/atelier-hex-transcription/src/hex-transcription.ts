import { gunzipSync } from 'node:zlib'
import dictation from './dictation-wasm.json'
import wavBytes from './wav-wasm.json'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { chmod, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

// Compile once before recording. Only dictionary data is shared. Each transcript
// gets private memory so the runtime cannot keep the last recording's text.
const converter = new WebAssembly.Module(gunzipSync(Buffer.from(dictation, 'base64')))
interface Dictation {
  memory: WebAssembly.Memory
  reserve(length: number): number
  convert(): number
  length(): number
}
export function normalizeDictationText(text: string): string {
  const guest = new WebAssembly.Instance(converter).exports as unknown as Dictation
  const address = guest.reserve(text.length)
  const input = new Uint16Array(guest.memory.buffer, address, text.length)
  for (let i = 0; i < input.length; i++) input[i] = text.charCodeAt(i)
  const result = guest.convert()
  return Buffer.from(guest.memory.buffer, result, guest.length() * 2).toString('utf16le')
}

const MODEL = 'qwen3_asr06_b'
const BINARY_HASH = '583d7310f38f3b79dc151f366c3f134d6a4f9978275d01e7993e78983adb2945'
const MODEL_HASH = 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8'
const binary = (directory: string) => join(directory, 'Hex.app', 'Contents', 'MacOS', 'hex')
const modelFile = (directory: string) => join(directory, 'support', 'models', 'Qwen3-ASR-0.6B-Q8_0.gguf')
const unavailable = () => new Error('Hex 語音尚未安裝完成，請先使用 GPT 訂閱；原錄音仍保留。')
const failure = () => new Error('Hex 轉錄未完成，原錄音仍保留，請重試。')
// Keep one identity for each of the three fixed artifacts. Changing
// directory always verifies the new file, even when metadata matches.
const verified = new Map<string, { path: string; identity: string }>()

async function verifyFile(path: string, bytes: number, expected: string) {
  const before = await stat(path)
  if (!before.isFile() || before.size !== bytes) throw unavailable()
  const identity = `${before.dev}:${before.ino}:${before.size}:${before.mtimeMs}:${before.ctimeMs}`
  const previous = verified.get(expected)
  if (previous?.path === path && previous.identity === identity) return
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  const after = await stat(path)
  if (hash.digest('hex') !== expected || `${after.dev}:${after.ino}:${after.size}:${after.mtimeMs}:${after.ctimeMs}` !== identity) throw unavailable()
  verified.set(expected, { path, identity })
}

async function verifyProvisioned(directory: string) {
  try {
    await chmod(directory, 0o700)
    await chmod(join(directory, 'support'), 0o700)
    await verifyFile(binary(directory), 60_035_840, BINARY_HASH)
    await verifyFile(modelFile(directory), 850_423_456, MODEL_HASH)
    await verifyFile(join(directory, 'support', 'models', 'silero-vad-v6.2-F32.gguf'), 1_241_056, '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6')
  } catch { throw unavailable() }
}

// Rust sees only the length. Blob copies the header and the requested PCM
// slice once. Fetch can send that immutable body without another typed array.
const wire = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wavBytes, 'base64'))).exports as unknown as {
  memory: WebAssembly.Memory
  response_capacity(size: number): number
  transcript_valid(units: number, trimmed: number): number
  response_step(events: boolean, done: boolean, used: number, chunk: number): number
  wav_header(length: number): number
}
function wav(pcm: Buffer): Blob {
  const address = wire.wav_header(pcm.length)
  if (!address) throw failure()
  const header = new Uint8Array(wire.memory.buffer, address, 44)
  // Node Blob cannot directly accept views backed by SharedArrayBuffer.
  const samples = pcm.buffer instanceof ArrayBuffer
    ? new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.length)
    : Uint8Array.from(pcm)
  return new Blob([header, samples], { type: 'audio/wav' })
}

type Owner = { child: ChildProcessWithoutNullStreams; controller: AbortController; url: string; token: string }
type Dependencies = {
  directory: () => string
  spawn: typeof spawn
  fetch: typeof fetch
  verifyProvisioned: (directory: string) => Promise<void>
  timeoutMs: number
  idleMs: number
}

/** One daemon-owned helper and inference; no client can choose a binary, model or URL. */
export function createHexVoiceRuntime(overrides: Partial<Dependencies> = {}) {
  const deps: Dependencies = { directory: () => { throw unavailable() }, spawn, fetch: globalThis.fetch, verifyProvisioned, timeoutMs: 30_000, idleMs: 60_000, ...overrides }
  let owner: Owner | null = null
  let prepared: Promise<{ ready: true }> | null = null
  let idle: ReturnType<typeof setTimeout> | null = null
  let epoch = 0
  let busy = false

  function dispose() {
    epoch++
    if (idle) clearTimeout(idle)
    idle = null
    prepared = null
    const previous = owner
    owner = null
    if (!previous) return
    previous.controller.abort(failure())
    previous.token = ''
    previous.child.stdin.end()
    if (previous.child.exitCode === null && previous.child.signalCode === null) {
      previous.child.kill('SIGTERM')
      const kill = setTimeout(() => {
        if (previous.child.exitCode === null && previous.child.signalCode === null) previous.child.kill('SIGKILL')
      }, 1000)
      kill.unref?.()
      previous.child.once('close', () => clearTimeout(kill))
    }
  }
  function scheduleIdle() {
    if (idle) clearTimeout(idle)
    if (busy || !owner) return
    idle = setTimeout(dispose, deps.idleMs)
    idle.unref?.()
  }
  async function bounded<T>(operation: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
    const controller = new AbortController()
    const abort = () => controller.abort(failure())
    parent?.addEventListener('abort', abort, { once: true })
    if (parent?.aborted) abort()
    const timeout = setTimeout(abort, deps.timeoutMs)
    let rejectAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(failure())
      controller.signal.addEventListener('abort', rejectAbort, { once: true })
      if (controller.signal.aborted) rejectAbort()
    })
    try { return await Promise.race([operation(controller.signal), aborted]) }
    finally {
      clearTimeout(timeout)
      parent?.removeEventListener('abort', abort)
      if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort)
    }
  }
  async function request(current: Owner, path: string, signal: AbortSignal, body?: Blob | string) {
    const response = await deps.fetch(current.url + path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${current.token}`, ...(body === undefined ? {} : { 'Content-Type': typeof body === 'string' ? 'application/json' : body.type }) },
      body,
    })
    if (!response.ok || response.redirected) { await response.body?.cancel(); throw failure() }
    return response
  }
  async function text(response: Response, events = false): Promise<string> {
    const reader = response.body?.getReader()
    if (!reader) throw failure()
    // Copy only the exposed bytes. A one-byte view may otherwise retain a
    // whole transport buffer until the final read. No helper data enters Wasm.
    let bytes = Buffer.alloc(0)
    let size = 0, start = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        const action = wire.response_step(events, done, size, value?.byteLength ?? 0)
        if (!action) throw failure()
        if (action === 1) return bytes.toString('utf8', 0, size)
        const offset = size
        const required = size + value!.byteLength
        if (required > bytes.length) {
          const grown = Buffer.alloc(wire.response_capacity(required))
          bytes.copy(grown, 0, 0, size)
          bytes = grown
        }
        bytes.set(value!, offset)
        size += value!.byteLength
        if (action !== 3) continue
        for (let i = offset; i < size; i++) {
          if (bytes[i] !== 10) continue
          const line = bytes.toString('utf8', start, i).trim()
          start = i + 1
          if (!line.startsWith('data:')) continue
          const event = JSON.parse(line.slice(5).trim())
          if (event.type === 'error') throw failure()
          if (event.type === 'ok') return ''
        }
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  }
  async function prepareModel(current: Owner, signal: AbortSignal) {
    const models: unknown = JSON.parse(await text(await request(current, '/models?language=zh', signal)))
    if (!Array.isArray(models) || !models.some(m => m?.id === MODEL && m.installed === true && m.verified === true)) throw unavailable()
    // Never call preparation for an absent/unverified model: that endpoint can download.
    await text(await request(current, `/models/${MODEL}/prepare?language=zh`, signal, '{}'), true)
  }
  function ready(current: Owner, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let line = ''
      const end = () => finish(failure())
      const finish = (error?: Error) => {
        current.child.stdout.removeListener('data', data)
        current.child.removeListener('error', end)
        current.child.removeListener('close', end)
        signal.removeEventListener('abort', end)
        if (error) reject(error); else resolve()
      }
      const data = (chunk: Buffer) => {
        line += chunk.toString('utf8')
        if (Buffer.byteLength(line) > 8192) { finish(failure()); return }
        const newline = line.indexOf('\n')
        if (newline < 0) return
        try {
          const value = JSON.parse(line.slice(0, newline))
          const url = new URL(value.url)
          if (value.type !== 'ready' || value.apiVersion !== '2' || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash || typeof value.token !== 'string' || value.token.length < 16 || value.token.length > 1024 || /[\r\n]/.test(value.token)) throw failure()
          current.url = url.origin; current.token = value.token
          finish()
          current.child.stdout.resume()
        } catch { finish(failure()) }
      }
      current.child.stdout.on('data', data)
      current.child.once('error', end)
      current.child.once('close', end)
      signal.addEventListener('abort', end, { once: true })
      if (signal.aborted) end()
    })
  }
  function prepare(): Promise<{ ready: true }> {
    if (prepared) { scheduleIdle(); return prepared }
    const generation = epoch
    const promise = bounded(async signal => {
      const directory = deps.directory()
      await deps.verifyProvisioned(directory)
      if (signal.aborted || generation !== epoch) throw failure()
      const env: NodeJS.ProcessEnv = { HEX_APPLICATION_SUPPORT_DIR: join(directory, 'support') }
      // The local helper needs platform paths and locale, not daemon/account credentials.
      for (const key of ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME']) if (process.env[key]) env[key] = process.env[key]
      const child = deps.spawn(binary(directory), ['service', '--embedded'], { env, stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams
      const current: Owner = { child, controller: new AbortController(), url: '', token: '' }
      owner = current
      child.stdin.on('error', () => {})
      child.stderr.resume() // Never retain helper diagnostics containing audio or credentials.
      child.on('error', () => { if (owner === current) dispose() })
      child.on('close', () => { if (owner === current) dispose() })
      const lifecycleSignal = AbortSignal.any([signal, current.controller.signal])
      await ready(current, lifecycleSignal)
      await prepareModel(current, lifecycleSignal)
      if (signal.aborted || generation !== epoch || owner !== current) throw failure()
      scheduleIdle()
      return { ready: true as const }
    }).catch(error => {
      if (generation === epoch) dispose()
      throw error instanceof Error && error.message === unavailable().message ? error : failure()
    })
    prepared = promise
    return promise
  }
  // The request body snapshots exactly the PCM slice. Release the view
  // and its potentially larger backing buffer while the helper works.
  function submit(active: Owner, body: Blob) {
    return bounded(async signal => {
      const result = JSON.parse(await text(await request(active, `/transcriptions?model=${MODEL}&language=zh`, signal, body)))
      if (typeof result?.transcript !== 'string') throw failure()
      const trimmed = result.transcript.trim()
      if (!wire.transcript_valid(result.transcript.length, trimmed.length)) throw failure()
      return { text: normalizeDictationText(trimmed), warning: '' }
    }, active.controller.signal)
  }
  async function transcribe(pcm: Buffer): Promise<{ text: string; warning: string }> {
    if (!Buffer.isBuffer(pcm) || !wire.wav_header(pcm.length)) throw new Error('錄音格式無效或超過 60 秒，原錄音仍保留。')
    if (busy) throw new Error('Hex 正在處理另一段錄音，原錄音仍保留，請稍後重試。')
    busy = true
    let current: Owner | null = null
    if (idle) clearTimeout(idle)
    try {
      await prepare()
      current = owner
      if (!current) throw failure()
      const body = wav(pcm)
      pcm = Buffer.alloc(0)
      return await submit(current, body)
    } catch (error) {
      if (current && owner === current) dispose()
      throw error instanceof Error && error.message === unavailable().message ? error : failure()
    } finally { busy = false; scheduleIdle() }
  }
  return { prepare, transcribe, dispose }
}

export function activate(context: {
  features: { register(id: string, implementation: { runtimeFor(directory: () => string): ReturnType<typeof createHexVoiceRuntime> }): void }
  onDispose(callback: () => void): void
}) {
  let runtime: ReturnType<typeof createHexVoiceRuntime> | undefined
  context.features.register('hex-transcription', {
    runtimeFor(directory) {
      return runtime ??= createHexVoiceRuntime({ directory })
    }
  })
  context.onDispose(() => runtime?.dispose())
}
