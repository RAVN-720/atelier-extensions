import { describe, expect, it } from 'vitest'
import { normalizeVoiceEvent } from '../src/voice'

describe('provider event boundary', () => {
  it.each([
    [{ role: 'user', text: 'exact' }, 'exact'],
    [{ item: { role: 'user', text: 'nested' } }, 'nested'],
    [{ role: 'user', transcript: 'legacy' }, 'legacy'],
    [{ role: 'user' }, 'partial']
  ])('normalizes a final turn without leaking provider fields', (params, expected) => {
    const partials = new Map<string, string>()
    normalizeVoiceEvent('thread/realtime/transcript/delta', { role: 'user', delta: 'partial' }, partials)
    expect(normalizeVoiceEvent('thread/realtime/transcript/done', params, partials)).toEqual({ method: 'voice/transcript/done', params: { role: 'user', text: expected } })
    expect(partials.size).toBe(0)
  })
  it('does not publish SDP, usage-only events, or unknown roles to clients', () => {
    for (const method of ['thread/realtime/sdp', 'thread/realtime/usage', 'unrelated']) expect(normalizeVoiceEvent(method, { sdp: 'private' })).toBeNull()
    expect(normalizeVoiceEvent('thread/realtime/transcript/done', { role: 'tool', text: 'ignored' })).toBeNull()
  })
})

it.each(['error', 'closed'])('drops both partial transcripts on %s', method => {
  const partials = new Map([['user', 'unfinished'], ['assistant', 'interrupted']])
  normalizeVoiceEvent('thread/realtime/' + method, {}, partials)
  expect(partials.size).toBe(0)
})

it('reassembles split UTF-8, ignores invalid frames and releases unfinished input on dispose', async () => {
  const { EventEmitter } = await import('node:events')
  const { createVoiceBridge } = await import('../src/voice')
  const stdout = new EventEmitter()
  const proc = Object.assign(new EventEmitter(), {
    stdout, stderr: { resume() {} }, kill() {},
    stdin: Object.assign(new EventEmitter(), {
      write(data: string) {
        const { method, id } = JSON.parse(data)
        if (!id) return true
        const frames = [JSON.stringify({ id, result: { thread: { id: 'local' } } })]
        if (method === 'thread/realtime/start') frames.push(JSON.stringify({ method: 'thread/realtime/sdp', params: { threadId: 'local', sdp: 'answer' } }))
        stdout.emit('data', Buffer.from(frames.join('\n') + '\n'))
        return true
      }
    })
  })
  const events: unknown[] = []
  const bridge = createVoiceBridge({
    openControlProcess: () => ({ process: proc as unknown as import('node:child_process').ChildProcessWithoutNullStreams, assertEnabled() {} }),
    workingDirectory: () => '/fixture', preferredVoice: () => 'cove',
    startVoiceSession() {}, finishVoiceSession() {}, recordRealtimeUsageEvent() {}
  }, e => events.push(e))
  try {
    await expect(bridge.voiceStart({ sdp: 'offer' })).resolves.toEqual({ answer: 'answer', threadId: 'local' })
    const delta = { method: 'thread/realtime/transcript/delta', params: { role: 'user', delta: '藍色🚀' } }
    for (const byte of Buffer.from('null\r\ninvalid\n' + JSON.stringify(delta) + '\n')) stdout.emit('data', Buffer.of(byte))
    stdout.emit('data', Buffer.from('{"method":"thread/realtime/transcript/done","params":{"role":"user"}}\n{"unfinished":'))
    expect(events).toEqual([
      { method: 'voice/transcript/delta', params: { role: 'user', delta: '藍色🚀' } },
      { method: 'voice/transcript/done', params: { role: 'user', text: '藍色🚀' } }
    ])
  } finally { bridge.dispose() }
  expect(stdout.listenerCount('data')).toBe(0)
  expect(proc.listenerCount('exit')).toBe(0)
  proc.stdin.emit('error', new Error('late write'))
  proc.emit('error', new Error('late exit'))
  expect(events).toHaveLength(2)
})

it('retains split UTF-16 exactly and gives empty final fields precedence', () => {
  const partials = new Map<string, string>()
  const next = (kind: string, fields: Record<string, unknown>) =>
    normalizeVoiceEvent('thread/realtime/transcript/' + kind, { role: 'user', ...fields }, partials)
  next('delta', { delta: 'x'.repeat(32) + '\ud83d' })
  next('delta', { delta: '\ude80' + '文'.repeat(32) })
  expect(next('done', {})).toMatchObject({ params: { text: 'x'.repeat(32) + '🚀' + '文'.repeat(32) } })
  next('delta', { delta: 'discard' })
  expect(next('done', { text: '', transcript: 'ignored' })).toMatchObject({ params: { text: '' } })
  expect(partials.size).toBe(0)
})
