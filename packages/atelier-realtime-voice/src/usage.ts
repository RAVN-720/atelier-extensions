interface RealtimeUsage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  audioInputTokens?: number
  audioOutputTokens?: number
  reasoningTokens?: number
  eventId?: string
}

/**
 * Extract usage numbers from any realtime event payload — different codex
 * versions bury them under different keys, so we scan common shapes.
 */
export function extractRealtimeUsage(params: Record<string, unknown> | undefined): RealtimeUsage | null {
  if (!params) return null
  const candidates: unknown[] = [
    params.usage,
    (params.response as { usage?: unknown } | undefined)?.usage,
    (params.event as { usage?: unknown } | undefined)?.usage
  ].filter(Boolean)
  for (const cand of candidates) {
    const u = cand as {
      input_tokens?: number; output_tokens?: number
      inputTokens?: number; outputTokens?: number
      total_input_tokens?: number; total_output_tokens?: number
      input_token_details?: {
        cached_tokens?: number; cachedTokens?: number
        audio_tokens?: number; audioTokens?: number
      }
      output_token_details?: {
        audio_tokens?: number; audioTokens?: number
        reasoning_tokens?: number; reasoningTokens?: number
      }
      cached_tokens?: number
      reasoning_tokens?: number
    }
    const input = u.input_tokens ?? u.inputTokens ?? u.total_input_tokens
    const output = u.output_tokens ?? u.outputTokens ?? u.total_output_tokens
    if (typeof input === 'number' || typeof output === 'number') {
      const cached = u.input_token_details?.cached_tokens ?? u.input_token_details?.cachedTokens ?? u.cached_tokens
      const audioIn = u.input_token_details?.audio_tokens ?? u.input_token_details?.audioTokens
      const audioOut = u.output_token_details?.audio_tokens ?? u.output_token_details?.audioTokens
      const reasoning = u.output_token_details?.reasoning_tokens ?? u.output_token_details?.reasoningTokens ?? u.reasoning_tokens
      const response = params.response as { id?: string } | undefined
      const eventId = response?.id
        ?? (params.event_id as string | undefined)
        ?? (params.response_id as string | undefined)
      return {
        inputTokens: input ?? 0,
        outputTokens: output ?? 0,
        cachedInputTokens: typeof cached === 'number' ? cached : undefined,
        audioInputTokens: typeof audioIn === 'number' ? audioIn : undefined,
        audioOutputTokens: typeof audioOut === 'number' ? audioOut : undefined,
        reasoningTokens: typeof reasoning === 'number' ? reasoning : undefined,
        eventId
      }
    }
  }
  return null
}

