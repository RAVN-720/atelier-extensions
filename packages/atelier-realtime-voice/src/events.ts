import type { VoiceEvent } from './contract'

/** Provider aliases are decoded once; no raw payload crosses the host event boundary. */
export function normalizeVoiceEvent(method: string, params: Record<string, unknown>, partials = new Map<string, string>()): VoiceEvent | null {
  if (method === 'thread/realtime/error') return { method: 'voice/error', params: { message: String(params.message ?? '語音連線中斷。') } }
  if (method === 'thread/realtime/closed') return { method: 'voice/closed', params: { reason: String(params.reason ?? '') } }
  if (method !== 'thread/realtime/transcript/delta' && method !== 'thread/realtime/transcript/done') return null
  const item = params.item as { role?: unknown; text?: unknown } | undefined
  const rawRole = String(params.role ?? item?.role ?? '')
  const role = rawRole.includes('user') ? 'user' : rawRole.includes('assistant') ? 'assistant' : undefined
  if (!role) return null
  const key = role
  if (method.endsWith('/delta')) {
    const delta = String(params.delta ?? '')
    partials.set(key, (partials.get(key) ?? '') + delta)
    return { method: 'voice/transcript/delta', params: { role, delta } }
  }
  const text = String(params.text ?? params.transcript ?? item?.text ?? partials.get(key) ?? '')
  partials.delete(key)
  return { method: 'voice/transcript/done', params: { role, text } }
}
