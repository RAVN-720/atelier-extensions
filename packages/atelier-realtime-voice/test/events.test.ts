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
