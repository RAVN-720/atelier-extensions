import { judgeIncident } from './judge'
import { randomUUID } from 'node:crypto'
import type { createNativeScope } from './scope'
import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'
import type { IncidentDatabase, WorkflowIncident, IncidentAssessment, IncidentAskClass, IncidentEnd, IncidentVerdict } from '@atelier-main/workflow-incident-types'

export type IncidentJudgement = { verdict: IncidentVerdict; existingId?: string; ask?: IncidentAskClass }

export function createIncidentAssessment(host: WorkflowIncidentHost, scope: ReturnType<typeof createNativeScope>) {
  const judgeWithHost = (end: IncidentEnd, incidents: WorkflowIncident[]) => judgeIncident(end, incidents, host.decide)
  const { nativeIncidentExclusion } = scope
  const { isAvoidableAsk, pendingChatMessages } = host
  const { inspectionCurrent } = host.provenance
  const { incidentCandidates, nextAssessment, readAssessment, readIncident, saveAssessment, saveIncident } = host.store
  const { workflowSettings, workflowMayRun, reserveWorkflowRequest, recordWorkflowFailure, mayCreateWorkflowSignal, tripWorkflowCircuit } = host.policy

  /** A signal keeps its newest recurrences only; the assessments keep the rest. */
  const MAX_RECURRENCES = 100

  /** Claim/finalize fences separate asynchronous provider IO from DB transactions.
   * Sensor mode: a positive verdict or an avoidable question becomes (or recurs on)
   * a 'signal' for the Atelier Owner; nothing here queues a repair agent. */
  async function assessNextIncident(db: IncidentDatabase, host: string, now: number,
    judge: (end: IncidentEnd, incidents: WorkflowIncident[]) => Promise<IncidentJudgement> = judgeWithHost) {
    const selected = db.transaction(() => {
      if (!workflowMayRun(db, host)) return null
      const row = nextAssessment(db, host, now)
      if (!row) return null
      const config = workflowSettings(db, host)
      const exclusion = !inspectionCurrent(db, row.end) ? 'Operator inspection is stale; current task state changed'
        : row.end.source === 'codex' && !config.nativeSources ? 'Native sources are off; only work Atelier runs is judged'
          : nativeIncidentExclusion(row.end)
      if (exclusion || row.end.endedAt < config.since || (row.end.sessionId && config.excludedSessionIds.includes(row.end.sessionId))) {
        row.status = 'excluded'; row.error = exclusion ?? 'Outside the active source scope'; saveAssessment(db, row); return null
      }
      if (row.end.providerRateLimited) {
        tripWorkflowCircuit(db, host, 'source_provider_rate_limit', now, {
          sourceEndId: row.end.id, sourceEndedAt: row.end.endedAt, sourceLocator: row.end.locator })
        return null
      }
      if (!reserveWorkflowRequest(db, host, now)) return null
      row.status = 'judging'; row.attempts++; saveAssessment(db, row)
      return row
    }).immediate()
    if (!selected) return false
    const generation = workflowSettings(db, host).generation
    const owns = () => { const row = readAssessment(db, selected.end.id); return row?.status === 'judging' && row.attempts === selected.attempts }
    try {
      const result = await judge(selected.end, incidentCandidates(db, host))
      db.transaction(() => {
        if (!owns()) return
        if (!workflowMayRun(db, host, generation)) { selected.status = 'pending'; saveAssessment(db, selected); return }
        if (!inspectionCurrent(db, selected.end)) {
          selected.status = 'excluded'; selected.error = 'Operator inspection became stale during classification'; saveAssessment(db, selected); return
        }
        selected.verdict = result.verdict; delete selected.error
        if (result.ask) selected.ask = result.ask; else delete selected.ask
        const positive = result.verdict === 'environment' || result.verdict === 'workflow'
        // An avoidable question settles the end even when the verdict stays unknown.
        selected.status = result.verdict === 'unknown' && selected.attempts < 3 && !isAvoidableAsk(result.ask) ? 'pending' : 'assessed'
        selected.nextAt = now + 5 * 60000
        if (positive || isAvoidableAsk(result.ask)) {
          const existing = result.existingId ? readIncident(db, host, result.existingId) : null
          if (existing) {
            selected.incidentId = existing.id
            if (!refreshStaleInspection(db, existing, selected.end, now)) recurOnSignal(db, existing, selected, now)
          } else {
            if (!mayCreateWorkflowSignal(db, host)) {
              // A full triage queue is not a safety failure: retry later, keep the circuit closed.
              selected.status = 'pending'; selected.error = 'Open signal cap reached; signal creation deferred until the owner triages'
              selected.nextAt = now + Math.min(6 * 3600000, 30 * 60000 * 2 ** Math.min(selected.attempts - 1, 4))
              saveAssessment(db, selected); return
            }
            const incident: WorkflowIncident = { id: randomUUID(), host, kind: positive ? result.verdict as 'environment' | 'workflow' : 'workflow',
              sourceId: selected.end.id, summary: selected.end.evidence.slice(-6000), conversationId: randomUUID(), status: 'signal',
              createdAt: now, updatedAt: now, ...(isAvoidableAsk(result.ask) ? { ask: result.ask } : {}) }
            saveIncident(db, incident); selected.incidentId = incident.id
          }
        }
        saveAssessment(db, selected)
      }).immediate()
    } catch (error) {
      db.transaction(() => {
        if (!owns()) return
        if (!workflowMayRun(db, host, generation)) { selected.status = 'pending'; saveAssessment(db, selected); return }
        recordWorkflowFailure(db, host, error, now)
        selected.status = 'pending'
        selected.error = `Assessment failed (${assessmentFailureCause(error)}); retained for retry, not a no-incident verdict.`
        selected.nextAt = now + Math.min(6 * 3600000, 30000 * 2 ** Math.min(selected.attempts, 10))
        saveAssessment(db, selected)
      })()
    }
    return true
  }

  /** Enough to tell a provider outage from our own bug, never raw provider text:
   * sanitized Jev messages, judge validation, SQLite codes and internal JS errors. */
  function assessmentFailureCause(error: unknown): string {
    if (!(error instanceof Error)) return 'unknown error'
    if (/^(Jev |Invalid )/.test(error.message)) return error.message.slice(0, 200)
    const code = (error as { code?: unknown }).code
    if (error.name === 'SqliteError') return `SQLite ${typeof code === 'string' ? code : 'error'}`
    if (['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError'].includes(error.name)) return `${error.name}: ${error.message.slice(0, 160)}`
    return error.name
  }

  /** A same-cause end on an open signal is a recurrence, not a new item. Other
   * linked statuses (legacy repairs) only get the assessment's link. */
  function recurOnSignal(db: IncidentDatabase, incident: WorkflowIncident, assessment: IncidentAssessment, now: number): void {
    if (incident.status !== 'signal' || incident.sourceId === assessment.end.id) return
    const recurrences = (incident.recurrences ?? []).filter(r => r.endId !== assessment.end.id)
    recurrences.push({ endId: assessment.end.id, endedAt: assessment.end.endedAt })
    incident.recurrences = recurrences.slice(-MAX_RECURRENCES)
    if (!incident.ask && isAvoidableAsk(assessment.ask)) incident.ask = assessment.ask
    incident.updatedAt = now
    saveIncident(db, incident)
  }

  /** A new explicit same-cause inspection can replace an obsolete observation of a
   * legacy attention item, never an accepted repair or a still-current blocked
   * incident. It becomes a signal: sensor mode starts no repair. */
  function refreshStaleInspection(db: IncidentDatabase, incident: WorkflowIncident, end: IncidentEnd, now: number): boolean {
    if (end.source !== 'operator-task' || !end.inspectionTaskId || incident.status !== 'attention') return false
    const prior = readAssessment(db, incident.sourceId)?.end
    if (prior?.source !== 'operator-task' || prior.inspectionTaskId !== end.inspectionTaskId || inspectionCurrent(db, prior)) return false
    if (db.prepare('SELECT 1 FROM chat_turns WHERE conversation_id=? AND completed_at IS NULL LIMIT 1').get(incident.conversationId)
      || pendingChatMessages(incident.conversationId).length) return false
    incident.sourceId = end.id
    incident.summary = end.evidence.slice(-6000)
    incident.status = 'signal'
    incident.updatedAt = now
    delete incident.error
    delete incident.resolution
    saveIncident(db, incident)
    return true
  }

  return { assessNextIncident, assessmentFailureCause }
}
