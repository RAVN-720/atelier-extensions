import { appendEvidence } from './assessment'
import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'
import type { IncidentEnd } from '@atelier-main/workflow-incident-types'
import { NATIVE_INCIDENT_SCOPE_VERSION, type createNativeScope } from './scope'

export interface IncidentCursor {
  offset: number
  identity: string
  sessionId: string | null
  turnId: string | null
  history: string
  current: string
  incomplete: boolean
  droppingLine?: boolean
  excluded?: boolean
  sourceCwd?: string | null
  scopeVersion?: number
  providerRateLimited?: boolean
}
export const newIncidentCursor = (identity: string): IncidentCursor => ({ offset: 0, identity, sessionId: null, turnId: null, history: '', current: '', incomplete: false })

export function createIncidentDecoder(host: WorkflowIncidentHost, scope: ReturnType<typeof createNativeScope>) {
  const { redactIncidentText } = host.provenance
  const { isProviderRateLimit } = host.policy
  const { nativeMetadataScope } = scope

  const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  const text = (v: unknown) => typeof v === 'string' ? v : ''

  function append(cursor: IncidentCursor, value: string) {
    const updated = appendEvidence(cursor.current, redactIncidentText(value))
    if (updated.clipped) cursor.incomplete = true
    cursor.current = updated.value

  }

  /** Explicit terminal records only. No "idle for N minutes" inference. */
  function consumeIncidentEvent(cursor: IncidentCursor, event: unknown, context: { host: string; path: string; since: number }): IncidentEnd | null {
    const e = record(event), p = record(e.payload)
    if (e.type === 'session_meta') {
      const scope = nativeMetadataScope(p)
      cursor.sessionId = scope.sessionId
      cursor.sourceCwd = scope.cwd
      cursor.scopeVersion = NATIVE_INCIDENT_SCOPE_VERSION
      // Child tasks duplicate their parent's evidence and must not recursively
      // turn monitoring or repair work into another repair.
      cursor.excluded = scope.excluded
      return null
    }
    if (e.type === 'event_msg' && p.type === 'task_started') {
      cursor.turnId = text(p.turn_id) || null
      cursor.current = ''; cursor.incomplete = false; cursor.providerRateLimited = false
    }
    if ((e.type === 'event_msg' && ['error', 'turn_failed'].includes(text(p.type))) || e.type === 'error') {
      const envelope = e.type === 'error' ? e : p, failure = record(envelope.error)
      if (isProviderRateLimit(text(failure.message) || text(envelope.message) || text(envelope.error))) cursor.providerRateLimited = true
    }
    if (e.type === 'response_item' && p.type === 'message' && ['user', 'assistant'].includes(text(p.role)) && p.channel !== 'analysis') {
      const body = (Array.isArray(p.content) ? p.content : []).map(record)
        .filter(b => ['text', 'input_text', 'output_text'].includes(text(b.type))).map(b => text(b.text)).join('\n')
      // Injected machine instructions are not human intent or incident evidence.
      if (body && !body.startsWith('# AGENTS.md instructions') && !body.startsWith('<environment_context>')) append(cursor, `${p.role}: ${body}`)
    }
    if (e.type === 'event_msg' && p.type === 'item_completed') {
      const item = record(p.item)
      if (['CommandExecution', 'commandExecution'].includes(text(item.type))) {
        const code = item.exit_code ?? item.exitCode
        if (typeof code === 'number' && code !== 0) append(cursor, `Tool outcome: command exit=${code}; status=${text(item.status)}. Inspect source locator for details; arguments/output intentionally omitted.`)
      }
      if (['McpToolCall', 'mcpToolCall'].includes(text(item.type)) && ['failed', 'error'].includes(text(item.status))) append(cursor, 'Tool outcome: MCP call failed; inspect source locator.')
    }
    if (e.type !== 'event_msg' || !['task_complete', 'turn_aborted', 'turn_failed'].includes(text(p.type))) return null
    const turnId = text(p.turn_id) || cursor.turnId
    const endedAt = Date.parse(text(e.timestamp))
    if (!turnId || !cursor.sessionId || !Number.isFinite(endedAt)) { cursor.incomplete = true; return null }
    if (cursor.turnId && cursor.turnId !== turnId) return null // late end cannot consume a newer turn
    const final = text(p.last_agent_message)
    if (final && !cursor.current.includes(final)) append(cursor, `final: ${final}`)
    const evidence = `${cursor.history ? `Earlier session context (bounded):\n${cursor.history}\n` : ''}Current execution:\n${cursor.current}`
    const end: IncidentEnd = { id: `codex:${context.host}:${cursor.sessionId}:${turnId}`, host: context.host, source: 'codex', sessionId: cursor.sessionId,
      turnId, endedAt, outcome: text(p.type), locator: context.path, evidence, incomplete: cursor.incomplete, providerRateLimited: cursor.providerRateLimited }
    cursor.history = appendEvidence(cursor.history, cursor.current, true).value
    cursor.current = ''; cursor.turnId = null
    return !cursor.excluded && endedAt >= context.since ? end : null
  }

  return consumeIncidentEvent
}
