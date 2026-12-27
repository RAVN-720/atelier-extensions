// @vitest-environment node
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams,spawn } from 'node:child_process'
import { afterEach,describe,expect,it,vi } from 'vitest'
import { createHexVoiceRuntime } from '../src/hex-transcription'

const instances: ReturnType<typeof createHexVoiceRuntime>[] = []
afterEach(() => { for (const runtime of instances.splice(0)) runtime.dispose(); vi.unstubAllEnvs(); vi.useRealTimers() })

function harness(options: { handshake?: unknown; silent?: boolean; timeoutMs?: number; idleMs?: number; installed?: boolean; response?: (path: string, init: RequestInit) => Promise<Response>; verify?: () => Promise<void> } = {}) {
  const children: Array<ChildProcessWithoutNullStreams> = []
  const killed = vi.fn()
  const launch = vi.fn((_file: string, _args: string[], _options: unknown) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams
    Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null })
    child.kill = vi.fn(signal => {
      killed(signal)
      Object.assign(child, { signalCode: signal })
      queueMicrotask(() => child.emit('close', null, signal))
      return true
    })
    children.push(child)
    if (!options.silent) queueMicrotask(() => child.stdout.emit('data', Buffer.from(JSON.stringify(options.handshake ?? { type: 'ready', apiVersion: '2', url: 'http://127.0.0.1:41379', token: 'secret-test-token-only' })+'\n')))
    return child
  })
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname
    if (options.response) return options.response(path, init!)
    if (path === '/models') return Response.json([{ id: 'qwen3_asr06_b', installed: options.installed !== false, verified: true }])
    if (path.endsWith('/prepare')) return new Response('data: {"type":"loading"}\n\ndata: {"type":"ok"}\n\n')
    return Response.json({ transcript: '保留完整最後一句。' })
  })
  const verify = vi.fn(options.verify ?? (async () => {}))
  const runtime = createHexVoiceRuntime({ directory: () => '/private/voice-hex', spawn: launch as unknown as typeof spawn, fetch: fetch as typeof globalThis.fetch, verifyProvisioned: verify, timeoutMs: options.timeoutMs ?? 1000, idleMs: options.idleMs ?? 60_000 })
  instances.push(runtime)
  return { runtime, launch, fetch, children, killed, verify }
}

const models = () => Response.json([{ id: 'qwen3_asr06_b', installed: true, verified: true }])
const ready = () => new Response('data: {"type":"ok"}\n\n')

describe('Hex local voice runtime', () => {
  it('shares preparation, pins helper/model, sends one bounded 24kHz WAV with private authentication and returns Traditional text', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'not-for-hex')
    vi.stubEnv('ATELIER_TOKEN', 'not-for-hex-either')
    vi.stubEnv('TRANSCRIBE_DUMP_DIR', '/do-not-dump-audio')
    vi.stubEnv('DYLD_INSERT_LIBRARIES', '/do-not-inject')
    const h = harness({ response: async path => path === '/models' ? models() : path.endsWith('/prepare') ? ready() : Response.json({ transcript: '  请确认，确认 pull request 6082。\n头发发展，最后一句。  ' }) })
    await Promise.all([h.runtime.prepare(), h.runtime.prepare()])
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(h.verify).toHaveBeenCalledTimes(1)
    expect(h.launch).toHaveBeenCalledWith('/private/voice-hex/Hex.app/Contents/MacOS/hex', ['service', '--embedded'], expect.any(Object))
    const env = (h.launch.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
    expect(env.HEX_APPLICATION_SUPPORT_DIR).toBe('/private/voice-hex/support')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.ATELIER_TOKEN).toBeUndefined()
    expect(env.TRANSCRIBE_DUMP_DIR).toBeUndefined()
    expect(env.DYLD_INSERT_LIBRARIES).toBeUndefined()
    expect(process.env.OPENAI_API_KEY).toBe('not-for-hex')
    const pcm = Buffer.from([1, 0, 255, 127])
    expect(await h.runtime.transcribe(pcm)).toEqual({ text: '請確認，確認 pull request 6082。\n頭髮發展，最後一句。', warning: '' })
    expect(h.fetch.mock.calls.filter(([url]) => String(url).includes('/transcriptions?'))).toHaveLength(1)
    const [url, init] = h.fetch.mock.calls.at(-1)!
    expect(String(url)).toBe('http://127.0.0.1:41379/transcriptions?model=qwen3_asr06_b&language=zh')
    expect(init?.redirect).toBe('error')
    expect(init?.headers).toEqual({ Authorization: 'Bearer secret-test-token-only', 'Content-Type': 'audio/wav' })
    expect(init!.body).toBeInstanceOf(Blob)
    const body = Buffer.from(await (init!.body as Blob).arrayBuffer())
    expect(body.subarray(0, 4).toString()).toBe('RIFF')
    expect(body.readUInt32LE(24)).toBe(24_000)
    expect(body.readUInt16LE(22)).toBe(1)
    expect(body.readUInt16LE(34)).toBe(16)
    expect(body.readUInt32LE(40)).toBe(pcm.length)
    expect(body.subarray(44)).toEqual(pcm)
  })

  it.each([
  { type: 'ready', apiVersion: '2', url: 'http://example.com:41379', token: 'secret-test-token-only' },
  { type: 'ready', apiVersion: '3', url: 'http://127.0.0.1:41379', token: 'secret-test-token-only' }
])('rejects an invalid helper authority/handshake without sending credentials', async handshake => {
    const h = harness({ handshake })
    await expect(h.runtime.prepare()).rejects.toThrow('Hex')
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.killed).toHaveBeenCalledWith('SIGTERM')
  })

  it('refuses missing or unverified model before calling the downloading prepare endpoint', async () => {
    const h = harness({ installed: false })
    await expect(h.runtime.prepare()).rejects.toThrow('尚未安裝')
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.killed).toHaveBeenCalled()
  })

  it('does not launch artifacts that fail provisioning verification', async () => {
    const h = harness({ verify: async () => { throw new Error('private-checksum-details') } })
    await expect(h.runtime.prepare()).rejects.toThrow('原錄音仍保留')
    expect(h.launch).not.toHaveBeenCalled()
  })

  it('cancels preparation after disposal, even while file verification is pending', async () => {
    let resolve!: () => void
    const h = harness({ verify: () => new Promise<void>(r => { resolve = r }) })
    const pending = h.runtime.prepare()
    h.runtime.dispose()
    resolve()
    await expect(pending).rejects.toThrow('Hex')
    expect(h.launch).not.toHaveBeenCalled()
  })

  it('bounds a silent helper and closes only its owned child', async () => {
    const h = harness({ silent: true })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const rejected = expect(h.runtime.prepare()).rejects.toThrow('Hex')
    await vi.advanceTimersByTimeAsync(1000)
    await rejected
    expect(h.killed).toHaveBeenCalledWith('SIGTERM')
  })

  it('stops reading the preparation event stream at terminal ok without waiting for EOF', async () => {
    const cancel = vi.fn()
    const h = harness({ response: async path => path === '/models' ? models() : new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('data: {"type":"ok"}\n\n')) }, cancel })) })
    expect(await h.runtime.prepare()).toEqual({ ready: true })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('snapshots the exact PCM slice, including shared buffers and the full minute boundary', async () => {
    const h = harness()
    for (const buffer of [new ArrayBuffer(2_880_016), new SharedArrayBuffer(20)]) {
      const pcm = Buffer.from(buffer, 8, buffer.byteLength - 16)
      pcm.fill(37)
      await h.runtime.transcribe(pcm)
      const body = h.fetch.mock.calls.at(-1)![1]!.body as Blob
      pcm.fill(99)
      expect(body.size).toBe(44 + pcm.length)
      expect(body.type).toBe('audio/wav')
      const bytes = Buffer.from(await body.arrayBuffer())
      expect(bytes.readUInt32LE(4)).toBe(36 + pcm.length)
      expect(bytes.readUInt32LE(28)).toBe(48000)
      expect(bytes.readUInt32LE(40)).toBe(pcm.length)
      expect(bytes.subarray(44).equals(Buffer.alloc(pcm.length, 37))).toBe(true)
    }
  })

  it.each([
  Buffer.alloc(1),
  Buffer.alloc(0),
  Buffer.alloc(2_880_002)
])('rejects malformed/overlong PCM before any helper effect', async pcm => {
    const h = harness()
    await expect(h.runtime.transcribe(pcm)).rejects.toThrow('錄音格式')
    expect(h.launch).not.toHaveBeenCalled()
  })

  it('fails fast on overlapping inference without cancelling the admitted recording', async () => {
    let finish!: (response: Response) => void
    let entered!: () => void
    const enteredPromise = new Promise<void>(r => { entered = r })
    const h = harness({ response: async path => {
      if (path === '/models') return models()
      if (path.endsWith('/prepare')) return ready()
      entered()
      return new Promise<Response>(resolve => { finish = resolve })
    } })
    const first = h.runtime.transcribe(Buffer.alloc(48))
    await enteredPromise
    await expect(h.runtime.transcribe(Buffer.alloc(48))).rejects.toThrow('另一段錄音')
    expect(h.killed).not.toHaveBeenCalled()
    finish(Response.json({ transcript: '第一段完整。' }))
    expect(await first).toEqual({ text: '第一段完整。', warning: '' })
  })

  it('bounds hung inference, disposes the helper and can restart on next request', async () => {
    let hung = true
    const h = harness({ response: async path => {
      if (path === '/models') return models()
      if (path.endsWith('/prepare')) return ready()
      if (hung) return new Promise<Response>(() => {})
      return Response.json({ transcript: '重試成功。' })
    } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const rejected = expect(h.runtime.transcribe(Buffer.alloc(48))).rejects.toThrow('原錄音仍保留')
    await vi.advanceTimersByTimeAsync(1000)
    await rejected
    expect(h.killed).toHaveBeenCalledWith('SIGTERM')
    hung = false
    expect(await h.runtime.transcribe(Buffer.alloc(48))).toMatchObject({ text: '重試成功。' })
    expect(h.launch).toHaveBeenCalledTimes(2)
  })

  it.each([
  ' '.repeat(8)
])('rejects empty/oversized text and closes the helper', async transcript => {
    const h = harness({ response: async path => path === '/models' ? models() : path.endsWith('/prepare') ? ready() : Response.json({ transcript }) })
    await expect(h.runtime.transcribe(Buffer.alloc(48))).rejects.toThrow('原錄音仍保留')
    expect(h.killed).toHaveBeenCalled()
  })

  it('does not let a disposed inference destroy a newer preparation', async () => {
    let entered!: () => void
    const enteredPromise = new Promise<void>(resolve => { entered = resolve })
    const h = harness({ response: async path => {
      if (path === '/models') return models()
      if (path.endsWith('/prepare')) return ready()
      entered()
      return new Promise<Response>(() => {})
    } })
    const first = h.runtime.transcribe(Buffer.alloc(48))
    const rejected = expect(first).rejects.toThrow('Hex')
    await enteredPromise
    h.runtime.dispose()
    const next = h.runtime.prepare()
    await rejected
    await next
    expect(h.launch).toHaveBeenCalledTimes(2)
    expect(h.children[1].kill).not.toHaveBeenCalled()
    expect(await h.runtime.prepare()).toEqual({ ready: true })
  })

})

it('matches full-snapshot Taiwan conversion for mixed scripts, phrase context and IDS', async () => {
  const { normalizeDictationText } = await import('../src/hex-transcription')
  const { Converter } = await import('opencc-js/cn2t')
  const reference = Converter({ from: 'cn', to: 'tw' })
  for (const text of ['发展头发 软件鼠标', '⿰⿱发门车 后台', '⿰门', 'PN结 SQL注入', '豈𠮷 🌕', '\ud800门\udc00', '']) {
    expect(normalizeDictationText(text)).toBe(reference(text))
  }
})

describe('bounded helper frames', () => {
  const fragmented = (input: string) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(0))
      for (const byte of Buffer.from(input)) {
        const view = new Uint8Array(512).subarray(42, 43)
        view[0] = byte
        controller.enqueue(view)
      }
      controller.close()
    }
  }))
  it('reads split UTF-8, event boundaries, empty chunks and the first terminal event', async () => {
    const h = harness({ response: async path => path === '/models' ? models() : path.endsWith('/prepare')
      ? fragmented('\uFEFFdata: {"type":"loading","message":"語音"}\r\ndata: {"type":"ok"}\ninvalid')
      : fragmented('{"transcript":"确认🙂"}') })
    expect((await h.runtime.transcribe(Buffer.from([0, 0]))).text).toBe('確認🙂')
  })
  it.each([65536,65537])('enforces a byte limit on the full event chunk (%i)', async size => {
    const h = harness({ response: async path => path === '/models' ? models()
      : new Response('data: {"type":"ok"}\n'.padEnd(size)) })
    if (size === 65536) await expect(h.runtime.prepare()).resolves.toEqual({ ready: true })
    else await expect(h.runtime.prepare()).rejects.toThrow('Hex')
  })
})

it('preserves a long transcript split across response capacity boundaries', async () => {
  const transcript = '🙂'.repeat(10_000)
  const bytes = Buffer.from(JSON.stringify({ transcript }))
  const h = harness({ response: async path => path === '/models' ? models() : path.endsWith('/prepare')
    ? ready() : new Response(new ReadableStream({ start(controller) {
      for (let i = 0; i < bytes.length; i += 253) controller.enqueue(bytes.subarray(i, i + 253))
      controller.close()
    } })) })
  expect((await h.runtime.transcribe(Buffer.from([1, 2]))).text).toBe(transcript)
})

it('cancels and releases an unresponsive response reader on timeout', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const cancel = vi.fn()
  const stream = new ReadableStream<Uint8Array>({ cancel })
  const h = harness({ response: async path => path === '/models' ? models() : new Response(stream) })
  const rejected = expect(h.runtime.prepare()).rejects.toThrow('Hex')
  await vi.advanceTimersByTimeAsync(1000)
  await rejected
  expect(cancel).toHaveBeenCalledOnce()
  expect(stream.locked).toBe(false)
})

it('drops process listeners that retain a disposed runtime', async () => {
  const h = harness()
  await h.runtime.prepare()
  const child = h.children[0]
  const listeners = child.listeners('error')
  h.runtime.dispose()
  await Promise.resolve()
  for (const listener of listeners) expect(child.listeners('error')).not.toContain(listener)
  expect(child.listenerCount('close')).toBe(0)
  expect(() => child.emit('error', new Error('late'))).not.toThrow()
})

it.each([8192, 8193])('counts fragmented handshake bytes before sending requests (%i)', async length => {
  const h = harness({ silent: true })
  const pending = h.runtime.prepare()
  await new Promise(resolve => setImmediate(resolve))
  const child = h.children[0]
  const hello = Buffer.from(JSON.stringify({ type: 'ready', apiVersion: '2', url: 'http://127.0.0.1:41379', token: 'test-helper-token', note: '語音' }))
  const split = hello.indexOf('語') + 1
  child.stdout.emit('data', hello.subarray(0, split))
  child.stdout.emit('data', Buffer.concat([hello.subarray(split), Buffer.alloc(length - hello.length - 1, 32), Buffer.from('\n')]))
  if (length === 8192) await expect(pending).resolves.toEqual({ ready: true })
  else {
    await expect(pending).rejects.toThrow('Hex')
    expect(h.fetch).not.toHaveBeenCalled()
  }
  expect(child.stdout.listenerCount('data')).toBe(0)
})

it('counts consumed event lines against the total even after releasing them', async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 64; i++) controller.enqueue(Buffer.from(':'.padEnd(1023) + '\n'))
      controller.enqueue(Buffer.from('data: {"type":"ok"}\n'))
      controller.close()
    }
  })
  const h = harness({ response: async path => path === '/models' ? models() : new Response(stream) })
  await expect(h.runtime.prepare()).rejects.toThrow('Hex')
  expect(stream.locked).toBe(false)
})
