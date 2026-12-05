import { expect, it } from 'vitest'
import { extractRealtimeUsage } from '../src/usage'
  it('extracts realtime usage from several payload shapes including cached / audio breakdowns', () => {
    expect(extractRealtimeUsage(undefined)).toBeNull()
    expect(extractRealtimeUsage({})).toBeNull()
    expect(extractRealtimeUsage({ usage: { input_tokens: 10, output_tokens: 5 } }))
      .toEqual({ inputTokens: 10, outputTokens: 5, cachedInputTokens: undefined, audioInputTokens: undefined, audioOutputTokens: undefined, reasoningTokens: undefined, eventId: undefined })
    const detailed = extractRealtimeUsage({
      response: { id: 'resp-abc', usage: {
        input_tokens: 100, output_tokens: 200,
        input_token_details: { cached_tokens: 40, audio_tokens: 30 },
        output_token_details: { audio_tokens: 50, reasoning_tokens: 20 }
      } }
    })
    expect(detailed).toEqual({
      inputTokens: 100, outputTokens: 200,
      cachedInputTokens: 40, audioInputTokens: 30, audioOutputTokens: 50, reasoningTokens: 20,
      eventId: 'resp-abc'
    })
  })
