import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The mock and its shared handle live inside vi.hoisted so the vi.mock
// factories (hoisted above every top-level `let`/`const`) can reference them.
const { holder, mockSpawn, settings, mockGetExecutionSettings, mockCodexAccountHome } = vi.hoisted(() => {
  const { EventEmitter: EE } = require('events') as typeof import('events')

  type Fake = {
    stdout: InstanceType<typeof EE>
    stderr: InstanceType<typeof EE> & { resume: () => void }
    stdin: InstanceType<typeof EE> & { write: (data: string) => boolean }
    kill: ReturnType<typeof vi.fn>
    writes: string[]
    on: (event: string, cb: (...args: unknown[]) => void) => unknown
    emit: (event: string, ...args: unknown[]) => boolean
    removeListener: (event: string, cb: (...args: unknown[]) => void) => unknown
    emitLine: (obj: Record<string, unknown>) => void
    allRpc: () => Array<{ id?: number; method?: string; params?: Record<string, unknown> }>
  }

  const h: { fake: Fake | null; spawnArgs: unknown[] | null } = { fake: null, spawnArgs: null }
  const settings = { account: 'codex-primary' as 'codex-primary' | 'codex-secondary', disabledCodexAccounts: [] as Array<'codex-primary' | 'codex-secondary'> }

  return {
    holder: h,
    settings,
    mockGetExecutionSettings: vi.fn((): object => ({ codexAccount: settings.account, disabledCodexAccounts: settings.disabledCodexAccounts })),
    mockCodexAccountHome: vi.fn((account: string) => account === 'codex-primary' ? '/configured/account-one' : '/configured/account-two'),
    mockSpawn: (...args: unknown[]): Fake => {
      h.spawnArgs = args
      const emitter = new EE() as InstanceType<typeof EE> & Fake
      const writes: string[] = []
      const stdout = new EE()
      Object.assign(emitter, {
        stdout,
        stderr: Object.assign(new EE(), { resume: () => undefined }),
        writes,
        stdin: Object.assign(new EE(), { write: (data: string) => { writes.push(data); return true } }),
        kill: vi.fn(() => true),
        emitLine: (obj: Record<string, unknown>) => {
          stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'))
        },
        allRpc: () => writes.map((l) => JSON.parse(l))
      })
      h.fake = emitter as Fake
      return emitter as Fake
    }
  }
})

vi.mock('@atelier-main/agent-process', () => ({ spawnDirect: mockSpawn, assertAgentProcessAllowed: vi.fn() }))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
vi.mock('@atelier-main/paths', () => ({ agentDir: () => '/tmp' }))
vi.mock('@atelier-main/execution-settings', () => ({
  getExecutionSettings: mockGetExecutionSettings,
  codexAccountHome: mockCodexAccountHome,
  assertCodexHomeEnabled: (home: string) => {
    if (settings.disabledCodexAccounts.some(account => mockCodexAccountHome(account) === home)) throw new Error('此 Codex 帳號已停用')
  },
}))

function currentFake(): NonNullable<typeof holder.fake> {
  if (!holder.fake) throw new Error('spawn never called — codex app-server was not started')
  return holder.fake
}

// Import once; module state (activeThreadId, child) persists across tests, so
// each test either starts fresh from module-load idle or drives a full
// start → teardown cycle before the next.
import * as usage from '@atelier-main/token-usage'
import { registerExtension } from '@atelier-main/extensions/registry'
import { createVoiceBridge as createProviderBridge } from '../src/voice'
registerExtension({ id: 'voice-test', version: '1.0.0', source: 'installed' }, hooks => hooks.feature('realtime-voice', () => ({ createBridge: createProviderBridge })))
import { DEFAULT_MODEL_SETTINGS } from '@atelier-shared/model-settings'
import { createVoiceBridge } from '@atelier-main/voice'
const { isVoiceLive, voiceAppendText, voiceStart, voiceStop } = createVoiceBridge()

/**
 * Drive voiceStart to completion against the fake child. Answers the
 * initialize RPC, thread/start, thread/realtime/start, then feeds an SDP.
 */
async function bringUpLiveSession(threadId = 'thr-1', instructions?: string, startVoice = voiceStart): Promise<void> {
  const startPromise = startVoice({ sdp: 'offer-sdp', ...(instructions ? { instructions } : {}) })
  const flush = () => new Promise((r) => setImmediate(r))
  await flush()
  const fake = currentFake()
  // 1) initialize
  const init = fake.allRpc().find((m) => m.method === 'initialize')!
  fake.emitLine({ id: init.id!, result: {} })
  await flush()
  // 2) thread/start
  const start = fake.allRpc().find((m) => m.method === 'thread/start')!
  fake.emitLine({ id: start.id!, result: { thread: { id: threadId } } })
  await flush()
  // 3) thread/realtime/start
  const rtStart = fake.allRpc().find((m) => m.method === 'thread/realtime/start')!
  fake.emitLine({ id: rtStart.id!, result: {} })
  // 4) SDP answer arrives out-of-band
  fake.emitLine({ method: 'thread/realtime/sdp', params: { sdp: 'answer-sdp', threadId } })
  await startPromise
}

beforeEach(() => {
  holder.fake = null
  holder.spawnArgs = null
  settings.account = 'codex-primary'
  settings.disabledCodexAccounts = []
  mockGetExecutionSettings.mockClear()
  mockCodexAccountHome.mockClear()
})

afterEach(() => {
  // Reset module-level session state between tests. Emitting `exit` triggers
  // resetServer() inside voice.ts, which clears `initialized` (and
  // activeThreadId) so the next test spawns a fresh fake child instead of
  // reusing a drained one. Calling voiceStop() here would issue an RPC that
  // never gets answered — 20s timeout blows past the hook budget — so we
  // let the exit path do the teardown.
  if (holder.fake) {
    ;(holder.fake as unknown as EventEmitter).emit('exit', 0)
    holder.fake = null
  }
  vi.unstubAllEnvs()
})

describe('voice server lifecycle', () => {
  it('starts on the login that offers the model', async () => {
    const account = (id: string, model: string) => ({ id, home: null, status: 'active', models: [{ id: model, name: model }] })
    mockGetExecutionSettings.mockReturnValueOnce({ codexAccount: 'codex-primary', disabledCodexAccounts: [], accounts: [account('codex1', 'gpt-6-luna'), account('codex2', 'gpt-6-astra')] })
    await bringUpLiveSession('thr-model')
    expect(mockCodexAccountHome).toHaveBeenLastCalledWith('codex-secondary')
    expect(holder.spawnArgs![1]).toContain('model="gpt-6-astra"')
  })

  it.each([[undefined, 'juniper'], ['maple', 'maple']])('speaks with the voice of the settings unless the call names one (%s)', async (voice, expected) => {
    mockGetExecutionSettings.mockImplementation(() => ({ codexAccount: 'codex-primary', disabledCodexAccounts: [], models: { ...DEFAULT_MODEL_SETTINGS, slots: { ...DEFAULT_MODEL_SETTINGS.slots, codex: { main: 'gpt-6-sol', light: 'x' } }, voice: { input: 'hex', voice: 'juniper' } } }))
    await bringUpLiveSession('thr-voice', undefined, input => voiceStart({ ...input, ...(voice ? { voice } : {}) }))
    expect(currentFake().allRpc().find(call => call.method === 'thread/realtime/start')!.params).toMatchObject({ voice: expected })
    expect(holder.spawnArgs![1]).toContain('model="gpt-6-sol"')
    mockGetExecutionSettings.mockImplementation((): object => ({ codexAccount: settings.account, disabledCodexAccounts: settings.disabledCodexAccounts }))
  })

  it('passes the shared compaction limit to the app-server child', async () => {
    await bringUpLiveSession('thr-compact')
    const args = holder.spawnArgs![1] as string[]
    const limit = 'model_auto_compact_token_limit=120000'
    expect(args.filter(arg => arg === limit)).toHaveLength(1)
    expect(args[args.indexOf(limit) - 1]).toBe('-c')
  })

  it('finalizes crashed sessions as failed and intentional disposal as ended', async () => {
    const finish = vi.spyOn(usage, 'finishVoiceSession').mockImplementation(() => undefined)
    const bridge = createVoiceBridge(() => undefined)
    try {
      await bringUpLiveSession('thr-crash', undefined, bridge.voiceStart)
      currentFake().emit('exit', null, 'SIGTERM')
      expect(finish).toHaveBeenCalledExactlyOnceWith({ threadId: 'thr-crash', status: 'failed' })
      finish.mockClear()
      await bringUpLiveSession('thr-dispose', undefined, bridge.voiceStart)
      const child = currentFake()
      bridge.dispose()
      child.emit('exit', 0)
      expect(finish).toHaveBeenCalledExactlyOnceWith({ threadId: 'thr-dispose', status: 'ended' })
      expect(bridge.isVoiceLive()).toBe(false)
    } finally { bridge.dispose(); finish.mockRestore() }
  })

  it('kills a timed-out initializer and clears its request timers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const failed = voiceStart({ sdp: 'offer' })
      const rejected = expect(failed).rejects.toThrow('initialize timed out')
      const child = currentFake()
      await vi.advanceTimersByTimeAsync(20_000)
      await rejected
      expect(child.kill).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
      await bringUpLiveSession('thr-after-timeout')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('terminates failed initialization and ignores its late exit during retry', async () => {
    const first = voiceStart({ sdp: 'first' })
    const rejected = expect(first).rejects.toThrow('initialization rejected')
    const old = currentFake()
    old.emitLine({ id: old.allRpc()[0].id, error: { message: 'initialization rejected' } })
    await rejected

    const retry = bringUpLiveSession('thr-retry')
    const next = currentFake()
    expect(next).not.toBe(old)
    old.emit('exit', 1)
    await retry
    expect(old.kill).toHaveBeenCalledOnce()
    expect(isVoiceLive()).toBe(true)
  })

  it('handles spawn errors immediately and allows a fresh attempt', async () => {
    const failed = voiceStart({ sdp: 'offer' })
    const rejected = expect(failed).rejects.toThrow(/^voice server process failed \(ENOENT\)$/)
    currentFake().emit('error', Object.assign(new Error('private configuration'), { code: 'ENOENT' }))
    await rejected
    await bringUpLiveSession('thr-after-spawn-error')
    expect(isVoiceLive()).toBe(true)
  })

  it('handles stdin errors without exposing raw diagnostics', async () => {
    const failed = voiceStart({ sdp: 'offer' })
    const rejected = expect(failed).rejects.toThrow(/^voice server process failed \(EPIPE\)$/)
    currentFake().stdin.emit('error', Object.assign(new Error('secret-token'), { code: 'EPIPE' }))
    await rejected
    await bringUpLiveSession('thr-after-write-error')
  })

  it('reports exit status without exposing stderr or poisoning a retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const failed = voiceStart({ sdp: 'offer' })
      const rejected = expect(failed).rejects.toThrow(/^voice server exited \(code 2\)$/)
      currentFake().stderr.emit('data', Buffer.from('ERROR private configuration secret-token'))
      currentFake().emit('exit', 2, null)
      await rejected
      expect(warn).toHaveBeenCalledExactlyOnceWith('[voice]', 'voice server exited (code 2)')
      expect(error).not.toHaveBeenCalled()
      await bringUpLiveSession('thr-after-exit')
    } finally { warn.mockRestore(); error.mockRestore() }
  })
})

describe('voice.start — selected subscription account', () => {
  it.each([
    ['codex-primary', '/configured/account-one'],
    ['codex-secondary', '/configured/account-two'],
  ] as const)('uses %s without inheriting personal credentials or mutating the host environment', async (account, home) => {
    settings.account = account
    vi.stubEnv('CODEX_HOME', '/personal/codex')
    vi.stubEnv('OPENAI_API_KEY', 'personal-api-key')
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'test')
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')

    await bringUpLiveSession('thr-selected-account')

    const env = (holder.spawnArgs?.[2] as { env: NodeJS.ProcessEnv }).env
    expect(mockCodexAccountHome).toHaveBeenCalledWith(account)
    expect(env.CODEX_HOME).toBe(home)
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(process.env.CODEX_HOME).toBe('/personal/codex')
    expect(process.env.OPENAI_API_KEY).toBe('personal-api-key')
  })

  it('routes a retired selected account to the remaining enabled account', async () => {
    settings.disabledCodexAccounts = ['codex-primary']
    await bringUpLiveSession('thr-active-account')
    expect((holder.spawnArgs?.[2] as { env: NodeJS.ProcessEnv }).env.CODEX_HOME).toBe('/configured/account-two')
  })

  it('does not start a new session on a child whose account was retired', async () => {
    await bringUpLiveSession('thr-before-retirement')
    settings.disabledCodexAccounts = ['codex-primary']
    const before = currentFake().allRpc().length
    await expect(voiceStart({ sdp: 'offer-retired-child' })).rejects.toThrow('停用')
    await expect(voiceAppendText({ text: 'New request' })).rejects.toThrow('停用')
    expect(currentFake().allRpc()).toHaveLength(before)
    await voiceStop()
    expect(currentFake().kill).toHaveBeenCalledOnce()
  })

  it('stops a retired child and starts a fresh session on Account 2', async () => {
    await bringUpLiveSession('thr-retired')
    const old = currentFake()
    settings.disabledCodexAccounts = ['codex-primary']
    settings.account = 'codex-secondary'
    await voiceStop()
    expect(isVoiceLive()).toBe(false)
    expect(old.kill).toHaveBeenCalledOnce()
    await bringUpLiveSession('thr-enabled')
    expect(currentFake()).not.toBe(old)
    expect((holder.spawnArgs?.[2] as { env: NodeJS.ProcessEnv }).env.CODEX_HOME).toBe('/configured/account-two')
    old.emit('exit', 0)
    old.emitLine({ method: 'thread/realtime/closed', params: {} })
    expect(isVoiceLive()).toBe(true)
  })

  it.each(['initialize', 'thread/start', 'thread/realtime/start', 'sdp', 'answered-sdp'])(
    'recovers when retirement interrupts %s without sending old cleanup to the new child', async (phase) => {
      const starting = voiceStart({ sdp: 'old-offer' })
      const rejected = expect(starting).rejects.toThrow(/voice server/)
      const old = currentFake()
      const flush = () => new Promise(resolve => setImmediate(resolve))
      if (phase !== 'initialize') {
        old.emitLine({ id: old.allRpc()[0].id, result: {} })
        await flush()
        if (phase !== 'thread/start') {
          const start = old.allRpc().find(message => message.method === 'thread/start')!
          old.emitLine({ id: start.id, result: { thread: { id: 'thr-interrupted' } } })
          await flush()
          if (phase !== 'thread/realtime/start') {
            const realtime = old.allRpc().find(message => message.method === 'thread/realtime/start')!
            old.emitLine({ id: realtime.id, result: {} })
            await flush()
            if (phase === 'answered-sdp') {
              // Stop before the resolved answer's continuation resumes.
              old.emitLine({ method: 'thread/realtime/sdp', params: { threadId: 'thr-interrupted', sdp: 'old-answer' } })
            }
          }
        }
      }
      settings.disabledCodexAccounts = ['codex-primary']
      // Start the replacement before old async continuations settle.
      const stopping = voiceStop()
      const restarting = bringUpLiveSession('thr-replacement')
      const next = currentFake()
      old.emit('exit', 0)
      old.emitLine({ method: 'thread/realtime/sdp', params: { sdp: 'late-answer' } })
      await Promise.all([stopping, rejected, restarting])
      expect(old.kill).toHaveBeenCalledOnce()
      expect(next).not.toBe(old)
      expect(next.allRpc().filter(message => message.method?.endsWith('/stop'))).toEqual([])
      expect(isVoiceLive()).toBe(true)
    }
  )

  it.each(['initialize', 'thread/start'])('ignores an already answered %s when stop replaces its child before continuation', async (method) => {
    const starting = voiceStart({ sdp: 'old-offer' })
    const rejected = expect(starting).rejects.toThrow(/voice server/)
    const old = currentFake()
    if (method === 'thread/start') {
      old.emitLine({ id: old.allRpc()[0].id, result: {} })
      await new Promise(resolve => setImmediate(resolve))
    }
    const rpc = old.allRpc().find(message => message.method === method)!
    old.emitLine({ id: rpc.id, result: method === 'initialize' ? {} : { thread: { id: 'thr-old-answered' } } })
    settings.disabledCodexAccounts = ['codex-primary']
    const stopping = voiceStop()
    const restarting = bringUpLiveSession('thr-new-after-answer')
    const next = currentFake()
    await Promise.all([stopping, rejected, restarting])
    expect(next.allRpc().filter(message => message.method?.endsWith('/stop'))).toEqual([])
    expect(isVoiceLive()).toBe(true)
  })

  it('releases an idle retired child after a provider close', async () => {
    await bringUpLiveSession('thr-closed-before-retirement')
    const old = currentFake()
    old.emitLine({ method: 'thread/realtime/closed', params: { threadId: 'thr-closed-before-retirement' } })
    settings.disabledCodexAccounts = ['codex-primary']
    await voiceStop()
    expect(old.kill).toHaveBeenCalledOnce()
    await bringUpLiveSession('thr-after-idle-retirement')
    expect(isVoiceLive()).toBe(true)
  })

  it('releases a child retired while its stop RPC is pending', async () => {
    await bringUpLiveSession('thr-stopping')
    const old = currentFake()
    const stopping = voiceStop()
    settings.disabledCodexAccounts = ['codex-primary']
    const stop = old.allRpc().at(-1)!
    old.emitLine({ id: stop.id, result: {} })
    await stopping
    expect(old.kill).toHaveBeenCalledOnce()
    await bringUpLiveSession('thr-after-stopping')
  })

  it('keeps two bridges isolated while both recover from retirement', async () => {
    const first = createVoiceBridge(() => undefined)
    const second = createVoiceBridge(() => undefined)
    try {
      await bringUpLiveSession('thr-first-old', undefined, first.voiceStart)
      const firstOld = currentFake()
      await bringUpLiveSession('thr-second-old', undefined, second.voiceStart)
      const secondOld = currentFake()
      settings.disabledCodexAccounts = ['codex-primary']
      await first.voiceStop()
      expect(secondOld.kill).not.toHaveBeenCalled()
      await expect(second.voiceAppendText({ text: 'retired' })).rejects.toThrow('停用')
      await bringUpLiveSession('thr-first-new', undefined, first.voiceStart)
      await second.voiceStop()
      expect(first.isVoiceLive()).toBe(true)
      await bringUpLiveSession('thr-second-new', undefined, second.voiceStart)
      firstOld.emit('exit', 0)
      secondOld.emit('exit', 0)
      expect(first.isVoiceLive()).toBe(true)
      expect(second.isVoiceLive()).toBe(true)
    } finally { first.dispose(); second.dispose() }
  })

  it('keeps an existing child on its account and selects the updated account for the next child', async () => {
    await bringUpLiveSession('thr-account-one')
    const firstChild = currentFake()
    const firstEnvironment = (holder.spawnArgs?.[2] as { env: NodeJS.ProcessEnv }).env

    settings.account = 'codex-secondary'
    const flush = () => new Promise((resolve) => setImmediate(resolve))
    const nextSession = voiceStart({ sdp: 'offer-same-child' })
    await flush()
    const stop = firstChild.allRpc().filter((message) => message.method === 'thread/realtime/stop').at(-1)!
    firstChild.emitLine({ id: stop.id!, result: {} })
    await flush()
    const start = firstChild.allRpc().filter((message) => message.method === 'thread/start').at(-1)!
    firstChild.emitLine({ id: start.id!, result: { thread: { id: 'thr-same-child' } } })
    await flush()
    const realtime = firstChild.allRpc().filter((message) => message.method === 'thread/realtime/start').at(-1)!
    firstChild.emitLine({ id: realtime.id!, result: {} })
    firstChild.emitLine({ method: 'thread/realtime/sdp', params: { sdp: 'answer-same-child', threadId: 'thr-same-child' } })
    await nextSession
    expect(currentFake()).toBe(firstChild)
    expect(firstEnvironment.CODEX_HOME).toBe('/configured/account-one')
    expect(mockCodexAccountHome).toHaveBeenCalledTimes(1)

    firstChild.emit('exit', 0)
    await bringUpLiveSession('thr-account-two')
    expect(currentFake()).not.toBe(firstChild)
    expect((holder.spawnArgs?.[2] as { env: NodeJS.ProcessEnv }).env.CODEX_HOME).toBe('/configured/account-two')
    expect(mockCodexAccountHome).toHaveBeenCalledTimes(2)
  })

  it('refuses an invalid selected home without spawning and can retry after configuration is repaired', async () => {
    mockCodexAccountHome.mockImplementationOnce(() => { throw new Error('Configure an absolute Codex account home first.') })
    await expect(voiceStart({ sdp: 'offer-sdp' })).rejects.toThrow('Configure an absolute Codex account home first.')
    expect(holder.spawnArgs).toBeNull()

    await bringUpLiveSession('thr-repaired-home')
    expect(isVoiceLive()).toBe(true)
    expect((holder.spawnArgs?.[2] as { env: NodeJS.ProcessEnv }).env.CODEX_HOME).toBe('/configured/account-one')
  })
})

describe('voice.appendText — idle safety', () => {
  it('reports no live session at boot', () => {
    expect(isVoiceLive()).toBe(false)
  })

  it('append* resolve silently when nothing has been started (pre-session race)', async () => {
    await expect(voiceAppendText({ text: 'hello' })).resolves.toBeUndefined()
  })

  it('voiceStop is a no-op when there is nothing to stop', async () => {
    await expect(voiceStop()).resolves.toBeUndefined()
  })
})

describe('voice.start — spoken response style', () => {
  it('falls back to the default speech style when no instructions are given', async () => {
    await bringUpLiveSession('thr-default-style')
    const start = currentFake().allRpc().find((m) => m.method === 'thread/realtime/start')!
    expect(String(start.params?.realtimeStartInstructions).trim()).not.toBe('')
  })

  it('preserves explicit session instructions', async () => {
    const narrationInstructions = 'Answer in one short sentence.'
    await bringUpLiveSession('thr-narration-style', narrationInstructions)

    const start = currentFake().allRpc().find((m) => m.method === 'thread/realtime/start')!
    expect(start.params?.realtimeStartInstructions).toBe(narrationInstructions)
  })
})

describe('voice.appendText — live session teardown races', () => {
  it('goes idle after voiceStop(); subsequent appends short-circuit', async () => {
    await bringUpLiveSession('thr-stop')
    expect(isVoiceLive()).toBe(true)

    const stopPromise = voiceStop()
    await new Promise((r) => setImmediate(r))
    const fake = currentFake()
    const stopRpc = fake.allRpc().find((m) => m.method === 'thread/realtime/stop')!
    fake.emitLine({ id: stopRpc.id!, result: {} })
    await stopPromise

    expect(isVoiceLive()).toBe(false)
    await expect(voiceAppendText({ text: 'after stop' })).resolves.toBeUndefined()
  })

  it.each([
    ['closed', { threadId: 'thr-closed' }],
    ['error', { threadId: 'thr-closed', message: 'boom' }]
  ])('goes idle on thread/realtime/%s from the backend', async (event, params) => {
    await bringUpLiveSession('thr-closed')
    expect(isVoiceLive()).toBe(true)

    currentFake().emitLine({ method: `thread/realtime/${event}`, params })
    expect(isVoiceLive()).toBe(false)
    await expect(voiceAppendText({ text: `after ${event}` })).resolves.toBeUndefined()
  })

  it('leaves the replacement session live after an old append response', async () => {
    await bringUpLiveSession('prior')
    const fake = currentFake()
    const append = voiceAppendText(Object.freeze({ text: 'prior text' }))
    const appendId = fake.allRpc().find(m => m.method === 'thread/realtime/appendText')!.id!
    const next = voiceStart(Object.freeze({ sdp: 'offer' }))
    const respond = async (method: string, result: Record<string, unknown>) => {
      await new Promise(r => setImmediate(r))
      const rpc = fake.allRpc().filter(m => m.method === method).at(-1)!
      fake.emitLine({ id: rpc.id!, result })
    }
    await respond('thread/realtime/stop', {})
    await respond('thread/start', { thread: { id: 'current' } })
    await respond('thread/realtime/start', {})
    fake.emitLine({ method: 'thread/realtime/sdp', params: { threadId: 'current', sdp: 'answer' } })
    await expect(next).resolves.toEqual({ answer: 'answer', threadId: 'current' })
    fake.emitLine({ id: appendId, error: { message: 'No live voice session' } })
    await expect(append).resolves.toBeUndefined()
    expect(isVoiceLive()).toBe(true)
  })

  it('append-during-close race: backend replies "no live voice session" and it is swallowed', async () => {
    await bringUpLiveSession('thr-race')
    expect(isVoiceLive()).toBe(true)

    // Fire appendText while the session is still nominally live, then have the
    // backend respond with the teardown error rather than a success.
    const appendPromise = voiceAppendText({ text: 'racing' })
    await new Promise((r) => setImmediate(r))
    const fake = currentFake()
    const appendRpc = fake.allRpc().find((m) => m.method === 'thread/realtime/appendText')!
    fake.emitLine({ id: appendRpc.id!, error: { message: 'no live voice session' } })

    await expect(appendPromise).resolves.toBeUndefined()
    // Race error also flushes local state so further calls short-circuit.
    expect(isVoiceLive()).toBe(false)
  })

  it('realtime/start failure: sends thread/stop for the pending thread and rethrows', async () => {
    const startPromise = voiceStart({ sdp: 'offer-sdp' })
    const flush = () => new Promise((r) => setImmediate(r))
    await flush()
    const fake = currentFake()
    // 1) initialize
    const init = fake.allRpc().find((m) => m.method === 'initialize')!
    fake.emitLine({ id: init.id!, result: {} })
    await flush()
    // 2) thread/start resolves with a threadId
    const start = fake.allRpc().find((m) => m.method === 'thread/start')!
    fake.emitLine({ id: start.id!, result: { thread: { id: 'thr-rt-fail' } } })
    await flush()
    // 3) thread/realtime/start rejects with an RPC error
    const rtStart = fake.allRpc().find((m) => m.method === 'thread/realtime/start')!
    fake.emitLine({ id: rtStart.id!, error: { message: 'realtime unavailable' } })

    await expect(startPromise).rejects.toThrow(/realtime unavailable/)
    // Backend session must be released, not leaked.
    const stopRpc = fake.allRpc().find(
      (m) => m.method === 'thread/stop' && (m.params as { threadId?: string })?.threadId === 'thr-rt-fail'
    )
    expect(stopRpc).toBeTruthy()
    expect(isVoiceLive()).toBe(false)
  })

  it('realtime/start failure does not leave an unhandled SDP timeout (fake timers past 20s)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const onUnhandled = vi.fn()
    process.on('unhandledRejection', onUnhandled)
    try {
      const startPromise = voiceStart({ sdp: 'offer-sdp' })
      // Attach catch so the *awaited* rejection isn't itself an unhandled one.
      startPromise.catch(() => undefined)
      const flush = () => Promise.resolve().then(() => Promise.resolve())
      await flush()
      const fake = currentFake()
      const init = fake.allRpc().find((m) => m.method === 'initialize')!
      fake.emitLine({ id: init.id!, result: {} })
      await flush()
      const start = fake.allRpc().find((m) => m.method === 'thread/start')!
      fake.emitLine({ id: start.id!, result: { thread: { id: 'thr-rt-fail-timer' } } })
      await flush()
      const rtStart = fake.allRpc().find((m) => m.method === 'thread/realtime/start')!
      fake.emitLine({ id: rtStart.id!, error: { message: 'realtime unavailable' } })
      await expect(startPromise).rejects.toThrow(/realtime unavailable/)

      // Advance well past the 20s SDP timeout window. The waiter's timer
      // must have been cancelled by voiceStart's catch — otherwise the
      // orphaned answerPromise reject() surfaces here as unhandledRejection.
      vi.advanceTimersByTime(25_000)
      await flush()
      await flush()

      const stopRpc = fake.allRpc().find(
        (m) => m.method === 'thread/stop' && (m.params as { threadId?: string })?.threadId === 'thr-rt-fail-timer'
      )
      expect(stopRpc).toBeTruthy()
      expect(onUnhandled).not.toHaveBeenCalled()
    } finally {
      process.removeListener('unhandledRejection', onUnhandled)
      vi.useRealTimers()
    }
  })

  it('SDP failure: bound waiter times out and sends thread/stop for the pending thread', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const startPromise = voiceStart({ sdp: 'offer-sdp' })
      // Attach a catch handler immediately so the eventual rejection is not
      // reported as an unhandled promise rejection while the test drives the
      // RPC exchange to completion.
      const settled: { err?: unknown } = {}
      startPromise.catch((err) => { settled.err = err })

      const flush = () => Promise.resolve().then(() => Promise.resolve())
      await flush()
      const fake = currentFake()
      const init = fake.allRpc().find((m) => m.method === 'initialize')!
      fake.emitLine({ id: init.id!, result: {} })
      await flush()
      const start = fake.allRpc().find((m) => m.method === 'thread/start')!
      fake.emitLine({ id: start.id!, result: { thread: { id: 'thr-sdp-fail' } } })
      await flush()
      const rtStart = fake.allRpc().find((m) => m.method === 'thread/realtime/start')!
      fake.emitLine({ id: rtStart.id!, result: {} })
      await flush()

      // Trip the bound SDP timeout without answering /sdp; the waiter
      // rejects itself and voiceStart's catch fires thread/stop for the
      // pending thread.
      vi.advanceTimersByTime(20_001)
      await flush()
      await flush()

      await expect(startPromise).rejects.toThrow(/timed out waiting for SDP answer/)
      const stopRpc = fake.allRpc().find(
        (m) => m.method === 'thread/stop' && (m.params as { threadId?: string })?.threadId === 'thr-sdp-fail'
      )
      expect(stopRpc).toBeTruthy()
      expect(isVoiceLive()).toBe(false)
      void settled // silence unused-var linter
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not publish stale thread transcripts or closures into the current session', async () => {
    const events: unknown[] = []
    const bridge = createVoiceBridge(event => events.push(event))
    try {
      await bringUpLiveSession('current', undefined, bridge.voiceStart)
      const fake = currentFake()
      fake.emitLine({ method: 'thread/realtime/transcript/delta', params: { threadId: 'retired', role: 'user', delta: 'stale' } })
      fake.emitLine({ method: 'thread/realtime/closed', params: { threadId: 'retired' } })
      fake.emitLine({ method: 'thread/realtime/transcript/done', params: { threadId: 'current', role: 'user' } })
      expect(events).toEqual([{ method: 'voice/transcript/done', params: { role: 'user', text: '' } }])
      expect(bridge.isVoiceLive()).toBe(true)
    } finally { bridge.dispose() }
  })

  it('rejects overlapping starts without replacing the first session waiter', async () => {
    const first = voiceStart({ sdp: 'first' })
    const failed = expect(first).rejects.toThrow('voice server exited')
    await expect(voiceStart({ sdp: 'second' })).rejects.toThrow('語音連線正在建立')
    await voiceStop()
    await failed
    expect(currentFake().kill).toHaveBeenCalledOnce()
    await bringUpLiveSession('after-cancelled-start')
    expect(isVoiceLive()).toBe(true)
  })

  it('still surfaces unrelated RPC errors from appendText', async () => {
    await bringUpLiveSession('thr-hard')
    const appendPromise = voiceAppendText({ text: 'blows up' })
    await new Promise((r) => setImmediate(r))
    const fake = currentFake()
    const rpc = fake.allRpc().find((m) => m.method === 'thread/realtime/appendText')!
    fake.emitLine({ id: rpc.id!, error: { message: 'model overloaded' } })
    await expect(appendPromise).rejects.toThrow(/model overloaded/)
    // Real backend error left activeThreadId intact for the caller to decide.
    expect(isVoiceLive()).toBe(true)
  })
})

it('decodes split UTF-8 transcripts and accounts for late events without publishing closed turns', async () => {
  const events: unknown[] = []
  const bridge = createVoiceBridge(event => events.push(event))
  const record = vi.spyOn(usage, 'recordRealtimeUsageEvent').mockImplementation(() => undefined)
  try {
    await bringUpLiveSession('local', undefined, bridge.voiceStart)
    const fake = currentFake()
    const frame = Buffer.from(JSON.stringify({ method: 'thread/realtime/transcript/delta', params: { role: 'user', delta: '語音' } }) + '\n')
    const split = frame.indexOf('語') + 1
    fake.stdout.emit('data', frame.subarray(0, split))
    fake.stdout.emit('data', frame.subarray(split))
    const report = { method: 'thread/realtime/usage', params: { threadId: 'local', usage: { input_tokens: 3 } } }
    fake.emitLine(report)
    fake.emitLine({ method: 'thread/realtime/closed', params: { usage: { output_tokens: 8 } } })
    fake.emitLine(report)
    fake.emitLine({ method: 'thread/realtime/transcript/done', params: { role: 'user' } })
    expect(record.mock.calls.map(([row]) => [row.threadId, row.eventId, row.inputTokens, row.outputTokens])).toEqual([
      ['local', 'evt-1', 3, 0], ['local', 'evt-2', 0, 8], ['local', 'evt-late-1', 3, 0]
    ])
    expect(events).toEqual([
      { method: 'voice/transcript/delta', params: { role: 'user', delta: '語音' } },
      { method: 'voice/closed', params: { reason: '' } }
    ])
  } finally { bridge.dispose(); record.mockRestore() }
})

it.each([
  ['closed', true, false], ['closed', false, true],
  ['error', true, true], ['error', false, false]
] as const)('rejects %s during startup (addressed=%s, answer first=%s)', async (event, addressed, answered) => {
  const start = voiceStart({ sdp: 'offer' })
  const fake = currentFake()
  const reply = async (method: string, result = {}) => {
    await new Promise(resolve => setImmediate(resolve))
    fake.emitLine({ id: fake.allRpc().find(message => message.method === method)!.id, result })
  }
  const threadId = 'in-flight'
  await reply('initialize')
  await reply('thread/start', { thread: { id: threadId } })
  await reply('thread/realtime/start')
  const answer = () => fake.emitLine({ method: 'thread/realtime/sdp', params: { threadId, sdp: 'answer' } })
  const finish = vi.spyOn(usage, 'finishVoiceSession').mockImplementation(() => undefined)
  const record = vi.spyOn(usage, 'recordRealtimeUsageEvent').mockImplementation(() => undefined)
  try {
    if (answered) answer()
    const params = { threadId: addressed ? threadId : undefined, usage: { input_tokens: 3 } }
    fake.emitLine({ method: `thread/realtime/${event}`, params })
    if (!answered) answer()
    await expect(start).rejects.toThrow('voice session closed')
    expect(isVoiceLive()).toBe(false)
    expect(fake.allRpc().filter(m => m.method === 'thread/stop')).toHaveLength(1)
    expect(finish).toHaveBeenCalledExactlyOnceWith({ threadId, status: 'failed' })
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId, eventId: 'evt-1', inputTokens: 3 }))
  } finally { finish.mockRestore(); record.mockRestore() }
})
