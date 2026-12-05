import { createHash } from 'node:crypto'
import type { IncidentContext, IncidentProblem } from '@atelier-shared/incident-evidence'

const resourceWaitPattern = String.raw`(?:RESOURCE BLOCKED: Another task holds (?:desktop|simulator)\.lock; wait, do not bypass\.|RESOURCE BLOCKED: Another task holds simulator\.lock\. Do not poll or write a wait loop; report that the iOS Simulator is busy and stop, or retry once later\.|RESOURCE QUEUED: the iOS Simulator is in use by another task\. Atelier queued this stage \(position \d+\)\. End your turn now: do not poll, sleep or write a wait loop\. Atelier resumes this session when the Simulator is free; then rerun this command\.)`
const lockWait = new RegExp(resourceWaitPattern, 'gi')
const readCommand = /\b(?:cat|head|tail|less|more|rg|grep|find|ls|git\s+(?:show|log)|sqlite3)\b/
export type EvidenceGate = { verdict: 'none' | 'needs_evidence'; reason: string } | { verdict: 'candidate'; problem: IncidentProblem }

/** Conservative mechanical gate. JEV cannot override a rejected provenance. */
export function assessIncidentEvidence(message: string, context?: IncidentContext | null, now = Date.now()): EvidenceGate {
  if (!context || context.version !== 1) return { verdict: 'needs_evidence', reason: 'missing_execution_context' }
  if (!Number.isFinite(context.observedAt) || context.observedAt > now + 5000 || now - context.observedAt > 900_000) return { verdict: 'needs_evidence', reason: 'stale_evidence' }
  if (context.recovered) return { verdict: 'none', reason: 'later_success' }
  if (context.exitCode === 0) return { verdict: 'none', reason: 'successful_operation' }
  const residual = message.replace(lockWait, '').trim()
  if (!residual || (/Another task holds|RESOURCE QUEUED:|另有任務.*(?:鎖|占用)/.test(message) && !/ENOSPC|memory pressure|Cannot find module|429/.test(residual))) return { verdict: 'none', reason: 'normal_resource_wait' }
  if (context.kind === 'agent') return { verdict: 'needs_evidence', reason: 'prose_is_not_execution_proof' }
  if (context.command && readCommand.test(context.command)) return { verdict: 'needs_evidence', reason: 'diagnostic_or_historical_output' }
  if (/no matches found:|(?:rg|grep|find):.*(?:No such file|os error 2)/i.test(message) && !/ENOSPC/.test(message)) return { verdict: 'none', reason: 'search_or_shell_usage' }
  if (context.kind !== 'error' && context.exitCode == null) return { verdict: 'needs_evidence', reason: 'unknown_exit_status' }
  if (/AssertionError|Test Files[^\n]*failed|expected[^\n]*received/i.test(message)) return { verdict: 'needs_evidence', reason: 'mixed_test_failure_requires_probe' }
  let type: IncidentProblem['type'], resource: string, title: string
  if (/RESOURCE BLOCKED:.*(?:memory pressure|memory.*(?:free|insufficient))/i.test(message)) {
    type = 'memory_pressure'; resource = 'memory'; title = '記憶體壓力阻止執行'
  } else if (/\bENOSPC\b|no space left on device/i.test(message)) {
    type = 'disk_space'; resource = context.cwd ?? 'host-filesystem'; title = '磁碟空間不足'
  } else if (/\b429\b.*Too Many Requests|rate limit exceeded/i.test(message)) {
    if (!context.runtime) return { verdict: 'needs_evidence', reason: 'unknown_provider' }
    type = 'provider_rate_limit'; resource = context.runtime; title = '模型服務請求受限'
  } else if (/Cannot find module ['"]([^'"]+)['"]/.test(message)) {
    if (!context.cwd || !context.command || /\bcd\s|--prefix\b|\s-C\s/.test(context.command)) return { verdict: 'needs_evidence', reason: 'unknown_dependency_scope' }
    type = 'dependency_missing'; resource = context.cwd; title = '工作目錄缺少依賴套件'
  } else if (/Permission denied|EACCES/.test(message)) {
    if (!context.cwd) return { verdict: 'needs_evidence', reason: 'unknown_permission_scope' }
    type = 'permission_denied'; resource = context.cwd; title = '工作目錄存取權限受阻'
  } else if (/ECONNREFUSED|ENOTFOUND|service unavailable/i.test(message)) {
    return { verdict: 'needs_evidence', reason: 'service_scope_requires_verification' }
  } else return { verdict: 'needs_evidence', reason: 'unconfirmed_environment_failure' }
  // Host is added by the caller: never merge two different machines.
  return { verdict: 'candidate', problem: { type, resource, title, fingerprint: '' } }
}
export function incidentFingerprint(host: string, problem: Pick<IncidentProblem, 'type' | 'resource'>): string {
  return createHash('sha256').update(JSON.stringify([host, problem.type, problem.resource])).digest('hex')
}
