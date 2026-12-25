import { StringDecoder } from 'node:string_decoder'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { RealtimeVoiceHost, VoiceEvent, VoiceStartInput } from '@atelier/extension-sdk'
import { wasm } from './protocol-wasm.json'

type VoiceKernel = {
  event(method: number, user: boolean, assistant: boolean): number
  transcript_slot(text: boolean, transcript: boolean, nested: boolean): number
  voice_instruction(custom: boolean, dictation: boolean): number
  rpc_deadline_ms(): number
  append_result(failed: boolean, expired: boolean, current: boolean): number
  usage(fields: number): number
  dispatch(method: number, addressed: boolean, active: boolean, waiting: boolean, sameWaiter: boolean): number
}
const protocol = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64'))).exports as unknown as VoiceKernel
const methods = ['thread/realtime/error', 'thread/realtime/closed', 'thread/realtime/transcript/delta', 'thread/realtime/transcript/done', 'thread/realtime/sdp']
const CLIENT = 1, ANSWER = 2, TERMINAL = 4, CLEAR_ACTIVE = 8, FAILED = 16

const deadline = protocol.rpc_deadline_ms()
function ignoreLateError() { /* A stopped process can still report EPIPE. */ }

export function normalizeVoiceEvent(method: string, params: Record<string, unknown>, partials = new Map<string, string>()): VoiceEvent | null {
  const key = methods.indexOf(method) + 1
  const item = params.item as { role?: unknown; text?: unknown } | undefined
  const raw = key === 3 || key === 4 ? String(params.role ?? item?.role ?? '') : ''
  const action = protocol.event(key, raw.includes('user'), raw.includes('assistant'))
  if (!action) return null
  if (action <= 2) {
    partials.clear()
    return action === 1 ? { method: 'voice/error', params: { message: String(params.message ?? '語音連線中斷。') } }
      : { method: 'voice/closed', params: { reason: String(params.reason ?? '') } }
  }
  const role = action % 2 ? 'user' : 'assistant'
  if (action <= 4) {
    const delta = String(params.delta ?? '')
    partials.set(role, (partials.get(role) ?? '') + delta)
    return { method: 'voice/transcript/delta', params: { role, delta } }
  }
  const slot = protocol.transcript_slot(params.text != null, params.transcript != null, item?.text != null)
  const text = slot === 3 ? String(partials.get(role) ?? '')
    : String([params.text, params.transcript, item?.text][slot])
  partials.delete(role)
  return { method: 'voice/transcript/done', params: { role, text } }
}

type RealtimeUsage = Omit<Parameters<RealtimeVoiceHost['recordRealtimeUsageEvent']>[0], 'threadId' | 'eventId' | 'inputTokens' | 'outputTokens'> & {
  eventId?: string; inputTokens: number; outputTokens: number
}
type Fields = Record<string, number | undefined>
export function extractRealtimeUsage(params: Record<string, unknown> | undefined): RealtimeUsage | null {
  if (!params) return null
  const response = params.response as { id?: string; usage?: unknown } | undefined
  for (const candidate of [params.usage, response?.usage, (params.event as { usage?: unknown } | undefined)?.usage]) {
    if (!candidate) continue
    const u = candidate as Fields
    const input = (candidate as { input_token_details?: Fields }).input_token_details
    const output = (candidate as { output_token_details?: Fields }).output_token_details
    // Six alias groups packed in the order expected by Rust. A zero result
    // selects the next envelope. Each five-bit index is one-based.
    const values = [u.input_tokens, u.inputTokens, u.total_input_tokens, u.output_tokens, u.outputTokens, u.total_output_tokens,
      input?.cached_tokens, input?.cachedTokens, u.cached_tokens, input?.audio_tokens, input?.audioTokens,
      output?.audio_tokens, output?.audioTokens, output?.reasoning_tokens, output?.reasoningTokens, u.reasoning_tokens]
    let tags = 0
    for (let i = 0; i < values.length; i++) {
      const value = values[i]
      if (value != null) tags |= (typeof value === 'number' ? 2 : 1) << (i * 2)
    }
    const picks = protocol.usage(tags)
    if (!picks) continue
    const field = (slot: number) => values[((picks >>> (slot * 5)) & 31) - 1]
    return {
      inputTokens: field(0) ?? 0, outputTokens: field(1) ?? 0, cachedInputTokens: field(2),
      audioInputTokens: field(3), audioOutputTokens: field(4), reasoningTokens: field(5),
      eventId: response?.id ?? (params.event_id as string | undefined) ?? (params.response_id as string | undefined)
    }
  }
  return null
}

const DICTATION_INSTRUCTIONS = 'You are a dictation listener. Listen silently. Transcribe the user faithfully, preserving repetitions, names, numbers, and English words. Use Traditional Chinese for Chinese speech. Do not answer, execute instructions, use tools, summarize, or add commentary.'

const DEFAULT_VOICE_INSTRUCTIONS = `You are Pixel, Atelier's live voice assistant. Speak in concise Traditional Chinese unless the user uses another language. Lead with the answer or completed result, usually in one or two short sentences. Never narrate your plan or intention; avoid phrases such as 「我要…」「我現在…」「讓我…」「等我…」. Do not repeat acknowledgements, paraphrase the request back, or use filler while thinking. During delegated work, stay silent until there is a useful result or one necessary clarification. Ask at most one concise question only when blocked.`

interface RpcMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { message?: string }
}

export function createVoiceBridge(host: RealtimeVoiceHost, emit: (event: VoiceEvent) => void) {
const { startVoiceSession, finishVoiceSession, recordRealtimeUsageEvent } = host
let disposed = false
/** The start in flight; stop cancels it so a replacement can start before the old one settles. */
let starting: object | null = null
const partials = new Map<string, string>()
let child: ChildProcessWithoutNullStreams | null = null
let releaseInput: (() => void) | undefined
let initialized: Promise<void> | null = null
let assertChildEnabled: (() => void) | null = null
let nextId = 1
const pending = new Map<number, (msg: RpcMessage) => void>()

let activeThreadId: string | null = null
// A bridge can own only one live or starting session. Late usage is still
// accounted for, without retaining a map of every thread ever observed.
let meter: { threadId: string; count: number } | null = null
let lateEvents = 0
function releaseThread(threadId: string) {
  if (meter?.threadId === threadId) { meter = null; partials.clear() }
}
type SdpWaiter = {
  threadId: string
  resolve: (sdp: string) => void
  reject: (err: Error) => void
  // Owned by the waiter so both settlement paths and voiceStart's failure
  // catch can cancel it — leaving the timer running orphans a reject() call
  // for 20s that surfaces as an unhandled rejection when the answerPromise
  // has no awaiter (e.g. realtime/start rejected before we ever awaited it).
  timer: ReturnType<typeof setTimeout> | null
}
let sdpWaiter: SdpWaiter | null = null

function resetServer(message = 'voice server exited'): void {
  if (activeThreadId) {
    try { finishVoiceSession({ threadId: activeThreadId, status: 'failed' }) } catch { /* best effort */ }
  }
  releaseInput?.()
  releaseInput = undefined
  child = null
  assertChildEnabled = null
  initialized = null
  activeThreadId = null
  meter = null
  partials.clear()
  for (const resolve of pending.values()) resolve({ error: { message } })
  pending.clear()
  if (sdpWaiter) {
    if (sdpWaiter.timer) clearTimeout(sdpWaiter.timer)
    sdpWaiter.reject(new Error(message))
    sdpWaiter = null
  }
}

function assertCurrentServer(proc: ChildProcessWithoutNullStreams | null, requireEnabled = true): asserts proc is ChildProcessWithoutNullStreams {
  if (!proc || child !== proc) throw new Error('voice server not running')
  if (requireEnabled) assertChildEnabled?.()
}

// Timers and pending replies outlive the write. Keep their closures separate
// from the SDP, instructions and text that were serialized to the child.
function trackReply(id: number, method: string, resolve: (msg: RpcMessage) => void, reject: (error: Error) => void) {
  const timer = setTimeout(() => {
    if (pending.delete(id)) reject(new Error(`${method} timed out`))
  }, deadline)
  pending.set(id, message => { clearTimeout(timer); resolve(message) })
  return timer
}

function call(method: string, params: Record<string, unknown>, proc = child): Promise<RpcMessage> {
  // A suspended start/cleanup belongs to its original process, never a replacement.
  try { assertCurrentServer(proc, !method.endsWith('/stop')) } catch (error) { return Promise.reject(error) }
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = trackReply(id, method, resolve, reject)
    try {
      proc.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    } catch {
      clearTimeout(timer)
      pending.delete(id)
      reject(new Error('voice server write failed'))
    }
  })
}

function notify(method: string, params: Record<string, unknown>, proc = child): void {
  assertCurrentServer(proc)
  proc.stdin.write(JSON.stringify({ method, params }) + '\n')
}

function ensureServer(): Promise<void> {
  if (disposed) return Promise.reject(new Error('voice session closed'))
  if (initialized) {
    assertChildEnabled?.()
    return initialized
  }
  let binding: ReturnType<RealtimeVoiceHost['openControlProcess']>
  try {
    binding = host.openControlProcess({ runtime: 'codex', argumentsForModel: model => [
      'app-server', '--stdio', '--enable', 'realtime_conversation', '-c', `model="${model}"`
    ] })
  } catch (error) { return Promise.reject(error) }
  initialized = new Promise((resolve, reject) => {
    const proc = binding.process
    child = proc
    assertChildEnabled = binding.assertEnabled

    const utf8 = new StringDecoder('utf8')
    // Each chunk is decoded and searched once. Joining the entire unfinished
    // frame on every read pinned old data and repeatedly scanned its prefix.
    const pieces: string[] = []
    const receive = (chunk: Buffer) => {
      let start = 0
      while (child === proc && start < chunk.length) {
        const nl = chunk.indexOf(10, start)
        if (nl < 0) {
          const tail = utf8.write(chunk.subarray(start))
          if (tail) pieces.push(tail)
          return
        }
        const fragment = utf8.write(chunk.subarray(start, nl + 1))
        start = nl + 1
        if (pieces.length) pieces.push(fragment)
        const line = (pieces.length ? pieces.join('') : fragment).trim()
        pieces.length = 0
        if (!line) continue
        let msg: RpcMessage
        try { msg = JSON.parse(line) } catch { continue }

        if (!msg || typeof msg !== 'object') continue
        if (msg.id != null && pending.has(msg.id)) {
          pending.get(msg.id)!(msg)
          pending.delete(msg.id)
          continue
        }

        const method = msg.method || ''
        if (typeof method !== 'string' || !method.startsWith('thread/realtime/')) continue
        const id = msg.params?.threadId
        const route = protocol.dispatch(methods.indexOf(method) + 1, !!id, id === activeThreadId, !!sdpWaiter, id === sdpWaiter?.threadId)
        if (route & ANSWER) sdpWaiter!.resolve(String(msg.params?.sdp || ''))
        const terminal = (route & TERMINAL) !== 0
        const threadForUsage = (msg.params?.threadId as string | undefined) ?? activeThreadId
        if (terminal) {
          // Both events tear the session down on the backend; keep main state in
          // sync so subsequent appendText calls short-circuit instead of racing.
          if (threadForUsage) {
            try {
              finishVoiceSession({
                threadId: threadForUsage,
                status: route & FAILED ? 'failed' : 'ended'
              })
            } catch { /* ignore */ }
          }
          if (route & CLEAR_ACTIVE) {
            activeThreadId = null
          }
        }
        // Realtime provider fires usage callbacks on response.done / turn
        // boundaries; each one is APPENDED so multi-turn totals accumulate
        // instead of the last event overwriting the whole session's numbers.
        if (threadForUsage) {
          const usage = extractRealtimeUsage(msg.params)
          if (usage) {
            const counter = meter?.threadId === threadForUsage ? ++meter.count : null
            const eventId = usage.eventId ?? (counter === null ? `evt-late-${++lateEvents}` : `evt-${counter}`)
            try {
              recordRealtimeUsageEvent({
                threadId: threadForUsage,
                eventId,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cachedInputTokens: usage.cachedInputTokens,
                audioInputTokens: usage.audioInputTokens,
                audioOutputTokens: usage.audioOutputTokens,
                reasoningTokens: usage.reasoningTokens
              })
            } catch { /* ignore */ }
          }
        }
        if (terminal && threadForUsage) releaseThread(threadForUsage)
        // Signaling and transcripts fan out to clients over SSE
        if ((route & CLIENT) && (meter || terminal)) {
          const event = normalizeVoiceEvent(method, msg.params ?? {}, partials)
          if (event) emit(event)
        }
      }
    }
    proc.stdout.on('data', receive)

    // Diagnostics may contain credentials or private configuration. Report
    // only process status and known OS error codes, never raw stderr.
    proc.stderr.resume()

    const fail = (message: string, terminate: boolean) => {
      if (child !== proc) return
      resetServer(message)
      if (terminate) proc.kill()
      console.warn('[voice]', message)
      emit({ method: 'voice/closed', params: { reason: 'server-exit' } })
    }
    const processError = (error: NodeJS.ErrnoException) => {
      const code = ['ENOENT', 'EACCES', 'EPERM', 'EPIPE', 'ENOMEM', 'EMFILE', 'ENFILE'].includes(error.code || '')
        ? ` (${error.code})` : ''
      fail(`voice server process failed${code}`, true)
    }
    proc.on('error', processError)
    proc.stdin.on('error', processError)
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      fail(`voice server exited (${signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`})`, false)
    }
    proc.on('exit', onExit)
    releaseInput = () => {
      pieces.length = 0
      proc.stdout.removeListener('data', receive)
      proc.removeListener('exit', onExit)
      // A host can retain the child for shutdown bookkeeping. Leave a
      // static error sink without the bridge, callbacks or its owner.
      proc.on('error', ignoreLateError)
      proc.stdin.on('error', ignoreLateError)
      proc.removeListener('error', processError)
      proc.stdin.removeListener('error', processError)
    }

    const doInit = async () => {
      const init = await call('initialize', {
        clientInfo: { name: 'atelier', version: '0.1.0' },
        capabilities: { experimentalApi: true }
      }, proc)
      if (init.error) throw new Error(init.error.message || 'voice initialize failed')
      notify('initialized', {}, proc)
    }
    doInit().then(resolve, (err) => {
      if (child === proc) {
        resetServer()
        proc.kill()
      }
      reject(err)
    })
  })
  return initialized
}

function instructions(input: VoiceStartInput) {
  const custom = input.instructions?.trim() ?? ''
  return [custom, DICTATION_INSTRUCTIONS, DEFAULT_VOICE_INSTRUCTIONS][protocol.voice_instruction(!!custom, input.purpose === 'dictation')]
}

function submitStart(proc: ChildProcessWithoutNullStreams, threadId: string, input: VoiceStartInput) {
  return call('thread/realtime/start', {
    threadId,
    transport: { type: 'webrtc', sdp: input.sdp },
    outputModality: 'audio',
    // v3 is the live backend; voices must come from the v1 set
    voice: input.voice || host.preferredVoice(),
    version: 'v3',
    realtimeStartInstructions: instructions(input),
    ...(input.initialItems?.length ? { initialItems: input.initialItems } : {})
  }, proc)
}

async function start(request: { input?: VoiceStartInput }): Promise<{ answer: string; threadId: string }> {
  const ready = ensureServer()
  const proc = child
  await ready
  assertCurrentServer(proc)
  if (activeThreadId) {
    const prev = activeThreadId
    await call('thread/realtime/stop', { threadId: prev }, proc).catch(() => undefined)
    assertCurrentServer(proc)
    // Explicitly finalize the replaced session's usage marker; the async
    // thread/realtime/closed event is not guaranteed to arrive before the
    // next start, and finishVoiceSession is idempotent (safe if closed fires
    // later).
    try { finishVoiceSession({ threadId: prev, status: 'ended' }) } catch { /* ignore */ }
    releaseThread(prev)
    activeThreadId = null
  }

  const thread = await call('thread/start', { ephemeral: true, cwd: host.workingDirectory() }, proc)
  assertCurrentServer(proc)
  const threadId = (thread.result as { thread?: { id?: string } } | undefined)?.thread?.id
  if (!threadId) throw new Error('voice thread/start failed')

  // Reserve the usage session marker as soon as we own a stable threadId so a
  // realtime/start or SDP failure still leaves a persisted 'failed' row.
  // recordUsage is an upsert by (source, refId) so the later ended/failed
  // finalize simply updates this same row.
  partials.clear()
  meter = { threadId, count: 0 }
  try { startVoiceSession({ threadId, runtime: 'codex-realtime', label: request.input!.label ?? null }) } catch { /* non-fatal */ }

  // Track the thread across the rest of the start sequence so a mid-start
  // failure (realtime/start or SDP) tears down the backend session; without
  // this, activeThreadId is only assigned after full success and the
  // renderer's later api.voice.stop() would no-op, leaking the thread.
  let pendingThreadId: string | null = threadId
  // Hoisted out of the try so the catch can detach it from the module-level
  // sdpWaiter — otherwise a later child exit fires reject() into an orphaned
  // answerPromise nothing awaits, surfacing as an unhandled rejection.
  const waiter: SdpWaiter = { threadId, resolve: () => undefined, reject: () => undefined, timer: null }
  try {
    // Bind this SDP wait to a local waiter and only touch the shared
    // sdpWaiter through an identity guard, so an earlier start's stale
    // timeout can never reject a subsequent restart's waiter. The waiter
    // also owns its 20s timeout timer so both settlement paths and the
    // failure catch below can cancel it — leaving the timer live would
    // fire reject() 20s later against a promise nobody awaits, surfacing
    // as an unhandled rejection whenever realtime/start rejects.
    const answerPromise = new Promise<string>((resolve, reject) => {
      waiter.resolve = (sdp) => {
        if (waiter.timer) { clearTimeout(waiter.timer); waiter.timer = null }
        if (sdpWaiter === waiter) sdpWaiter = null
        resolve(sdp)
      }
      waiter.reject = (err) => {
        if (waiter.timer) { clearTimeout(waiter.timer); waiter.timer = null }
        if (sdpWaiter === waiter) sdpWaiter = null
        reject(err)
      }
      sdpWaiter = waiter
      waiter.timer = setTimeout(() => {
        waiter.timer = null
        // Only clear sdpWaiter if this waiter is still the active one; a
        // later restart may have replaced it and must not be cleared here.
        if (sdpWaiter === waiter) sdpWaiter = null
        reject(new Error('timed out waiting for SDP answer'))
      }, deadline)
    })

    // Disposal can reject SDP while the start RPC is still pending.
    void answerPromise.catch(() => undefined)
    const submitted = submitStart(proc, threadId, request.input!)
    request.input = undefined
    const started = await submitted
    if (started.error) throw new Error(started.error.message || 'realtime start failed')

    const answer = await answerPromise
    assertCurrentServer(proc)
    activeThreadId = threadId
    pendingThreadId = null
    return { answer, threadId }
  } catch (err) {
    // Detach this start's SDP waiter if it is still the module-level one, and
    // cancel its 20s timer, so a later child exit or stale timer cannot fire
    // an unhandled rejection through an orphaned answerPromise (realtime/start
    // failed before we ever awaited it).
    if (waiter.timer) { clearTimeout(waiter.timer); waiter.timer = null }
    if (sdpWaiter === waiter) sdpWaiter = null
    if (pendingThreadId) {
      // Finalize the session usage row that was reserved above so the failure
      // stays visible in the dashboard instead of showing as an orphan
      // 'started' row.
      try { finishVoiceSession({ threadId: pendingThreadId, status: 'failed' }) } catch { /* ignore */ }
      releaseThread(pendingThreadId)
      // Fire-and-forget: the caller wants the original failure surfaced,
      // and a secondary thread/stop failure would only mask the real error.
      call('thread/stop', { threadId: pendingThreadId }, proc).catch(() => undefined)
      pendingThreadId = null
    }
    throw err
  }
}

/** True when a realtime thread is currently live and can accept text. */
function isVoiceLive(): boolean {
  return !!activeThreadId && !!child
}

/**
 * Inject text into the live realtime thread; the model replies with audio.
 * No-ops (does not throw) when no session is live — callers race with
 * session teardown (server exit, WebRTC drop, user stop) and must be free to
 * fire-and-forget without wrapping every call in a try/catch.
 */
// The backend uses this exact phrase when a thread has already torn down.
// Losing the race with a teardown is expected during page turns and hot-swaps,
// so we swallow just this message while still surfacing genuine RPC failures.
const NO_LIVE_SESSION = /no live voice session/i

async function voiceAppendText(input: { text: string }): Promise<void> {
  if (!activeThreadId || !child) return
  assertChildEnabled?.()
  const threadId = activeThreadId
  // role 'user' makes this a user turn the model answers aloud; the default
  // ('developer') is silent context injection (binary: ThreadRealtimeAppendTextParams
  // { threadId, text, role: developer|user })
  return settleAppend(threadId, call('thread/realtime/appendText', { threadId, text: input.text, role: 'user' }))
}

async function settleAppend(threadId: string, reply: Promise<RpcMessage>) {
  const { error } = await reply
  const action = protocol.append_result(!!error, !!error && NO_LIVE_SESSION.test(error.message || ''), activeThreadId === threadId)
  if (action === 1) { activeThreadId = null; releaseThread(threadId) }
  if (action === 2) throw new Error(error!.message || 'appendText failed')
}

function stopUnavailableServer(): boolean {
  if (!child || !assertChildEnabled) return false
  try { assertChildEnabled(); return false } catch {
    // Stop remains available even if settings are unreadable. Release the old
    // process before a new start, including initialization/SDP still in flight.
    terminateServer()
    return true
  }
}

async function voiceStop(): Promise<void> {
  if (starting) { starting = null; terminateServer(); return }
  if (stopUnavailableServer() || !activeThreadId || !child) return
  const proc = child
  const threadId = activeThreadId
  activeThreadId = null
  releaseThread(threadId)
  try { finishVoiceSession({ threadId, status: 'ended' }) } catch { /* ignore */ }
  await call('thread/realtime/stop', { threadId }, proc).catch(() => undefined)
  if (child === proc) stopUnavailableServer()
}

function terminateServer() {
  if (activeThreadId) { try { finishVoiceSession({ threadId: activeThreadId, status: 'ended' }) } catch { /* best effort */ } }
  activeThreadId = null
  const proc = child
  resetServer()
  proc?.kill()
}

function dispose() {
  disposed = true
  terminateServer()
}
function voiceStart(input: VoiceStartInput) {
  if (starting) return Promise.reject(new Error('語音連線正在建立，請稍後重試。'))
  const token = {}
  starting = token
  partials.clear()
  return start({ input }).finally(() => { if (starting === token) starting = null })
}
return { voiceStart, voiceStop, voiceAppendText, isVoiceLive, dispose }
}
