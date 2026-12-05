import type { ChildProcessWithoutNullStreams } from 'node:child_process'

export type VoiceEvent = {
  method: 'voice/error' | 'voice/closed' | 'voice/transcript/delta' | 'voice/transcript/done'
  params: { role?: 'user' | 'assistant'; text?: string; delta?: string; message?: string; reason?: string }
}
export interface VoiceStartInput {
  sdp: string
  voice?: string
  instructions?: string
  initialItems?: { role: 'user' | 'assistant' | 'developer'; text: string }[]
  label?: string | null
  purpose?: 'conversation' | 'dictation'
}
export interface VoiceBridge {
  voiceStart(input: VoiceStartInput): Promise<{ answer: string; threadId: string }>
  voiceStop(): Promise<void>
  voiceAppendText(input: { text: string }): Promise<void>
  isVoiceLive(): boolean
  dispose(): void
}
/** Trusted backend-only capability. Account identity and environment remain host-owned. */
export interface RealtimeVoiceHost {
  openControlProcess(request: { runtime: string; argumentsForModel(model: string): string[] }): {
    process: ChildProcessWithoutNullStreams
    assertEnabled(): void
  }
  workingDirectory(): string
  preferredVoice(): string
  startVoiceSession(input: { threadId: string; runtime?: string; label?: string | null }): void
  finishVoiceSession(input: { threadId: string; status?: 'ended' | 'failed' }): void
  recordRealtimeUsageEvent(input: { threadId: string; runtime?: string; eventId: string; inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; audioInputTokens?: number; audioOutputTokens?: number; reasoningTokens?: number }): void
}
export interface RealtimeVoiceFeature {
  voices(): readonly string[]
  createBridge(host: RealtimeVoiceHost, emit: (event: VoiceEvent) => void): VoiceBridge
}
