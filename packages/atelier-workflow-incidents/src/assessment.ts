import type Database from 'better-sqlite3'
import { sql, overhead } from './discovery-plan.json'
import template from '../rust/questions.json'
import { wasm } from './judge-wasm.json'
import { randomUUID } from 'node:crypto'
import type { createNativeScope } from './native'
import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'
import type { IncidentDatabase, WorkflowIncident, IncidentAssessment, IncidentAskClass, IncidentEnd, IncidentVerdict } from '@atelier-main/workflow-incident-types'

export type IncidentJudgement = { verdict: IncidentVerdict; existingId?: string; ask?: IncidentAskClass }

const byStatus = (query: string) => ({ pending: query.replace('{status}', 'pending'), deferred: query.replace('{status}', 'deferred') })
const backlogQuery = byStatus(sql.backlog), newestQuery = byStatus(sql.newest)

export function createIncidentAssessment(host: WorkflowIncidentHost, scope: ReturnType<typeof createNativeScope>) {
  const judgeWithHost = (end: IncidentEnd, incidents: WorkflowIncident[]) => judgeIncident(end, incidents, host.decide)
  const { nativeIncidentExclusion } = scope
  const { isAvoidableAsk, pendingChatMessages } = host
  const { inspectionCurrent } = host.provenance
  const { incidentCandidates, nextAssessment, readAssessment, readIncident, saveAssessment, saveIncident } = host.store
  const { workflowSettings, workflowMayRun, reserveWorkflowRequest, recordWorkflowFailure, mayCreateWorkflowSignal, tripWorkflowCircuit } = host.policy

  /** A signal keeps its newest recurrences only; the assessments keep the rest. */
  const MAX_RECURRENCES = 100

  const STALE = 'Stale backlog: ended more than 72h before assessment'
  const CAPPED = 'Open signal cap reached; signal creation deferred until the owner triages'
  /** Deferred ends that may become signals in one sweep. */
  const PROMOTE_BATCH = 5
  const rows = (db: IncidentDatabase, query: string, ...args: (string | number)[]): IncidentAssessment[] =>
    (db.prepare(query).all(...args) as Array<{ body: string }>).map(row => JSON.parse(row.body))
  const newest = (db: IncidentDatabase, status: 'pending' | 'deferred', host: string, now: number): IncidentAssessment | undefined =>
    rows(db, newestQuery[status], host, kernel.stale_before(now), now)[0]
  const exclude = (db: IncidentDatabase, row: IncidentAssessment, reason: string) => {
    row.status = 'excluded'; row.error = reason; saveAssessment(db, row)
  }
  const wantsSignal = (row: IncidentAssessment) =>
    kernel.attaches_signal(verdicts.indexOf(row.verdict!), isAvoidableAsk(row.ask))

  function outOfScope(db: IncidentDatabase, host: string, end: IncidentEnd): string | null {
    const config = workflowSettings(db, host)
    const exclusion = !inspectionCurrent(db, end) ? 'Operator inspection is stale; current task state changed'
      : end.source === 'codex' && !config.nativeSources ? 'Native sources are off; only work Atelier runs is judged'
        : nativeIncidentExclusion(end)
    return kernel.eligible(!!exclusion, end.endedAt, config.since, !!end.sessionId && config.excludedSessionIds.includes(end.sessionId))
      ? null : exclusion ?? 'Outside the active source scope'
  }

  function openSignal(db: IncidentDatabase, host: string, row: IncidentAssessment, now: number) {
    const incident: WorkflowIncident = { id: randomUUID(), host, kind: row.verdict === 'environment' ? 'environment' : 'workflow',
      sourceId: row.end.id, sourceEndedAt: row.end.endedAt, summary: row.end.evidence.slice(-6000), conversationId: randomUUID(), status: 'signal',
      createdAt: now, updatedAt: now, ...(isAvoidableAsk(row.ask) ? { ask: row.ask } : {}) }
    saveIncident(db, incident)
    row.status = 'assessed'; row.incidentId = incident.id; delete row.error
    saveAssessment(db, row)
  }
  function defer(db: IncidentDatabase, row: IncidentAssessment) {
    row.status = 'deferred'; row.error = CAPPED; row.nextAt = 0; saveAssessment(db, row)
  }

  /** Every sweep, before any judgement and without a request: retire ends past the
   * window, then turn already judged ends into signals while the queue has room. */
  function settleBacklog(db: IncidentDatabase, host: string, now: number) {
    db.transaction(() => {
      if (!workflowMayRun(db, host)) return
      for (const status of ['pending', 'deferred'] as const) {
        for (const row of rows(db, backlogQuery[status], host, kernel.stale_before(now))) exclude(db, row, STALE)
      }
    }).immediate()
    db.transaction(() => {
      if (!workflowMayRun(db, host)) return
      for (let n = 0; n < PROMOTE_BATCH && mayCreateWorkflowSignal(db, host); n++) {
        const row = newest(db, 'deferred', host, now)
        if (!row) return
        const reason = outOfScope(db, host, row.end)
        if (reason) exclude(db, row, reason); else openSignal(db, host, row, now)
      }
    }).immediate()
  }

  /** Claim/finalize fences separate asynchronous provider IO from DB transactions.
   * Sensor mode: a positive verdict or an avoidable question becomes (or recurs on)
   * a 'signal' for the Atelier Owner; nothing here queues a repair agent.
   * A row that has a verdict is settled from it and never judged again. */
  async function assessNextIncident(db: IncidentDatabase, host: string, now: number,
    judge: (end: IncidentEnd, incidents: WorkflowIncident[]) => Promise<IncidentJudgement> = judgeWithHost) {
    settleBacklog(db, host, now)
    const selected = db.transaction(() => {
      if (!workflowMayRun(db, host)) return null
      // Core returns the oldest due end, or null while the request window is full.
      const head = nextAssessment(db, host, now)
      if (!head) return null
      let row: IncidentAssessment | undefined = head
      if (!head.end.providerRateLimited) row = newest(db, 'pending', host, now)
      else if (head.end.endedAt < kernel.stale_before(now)) { exclude(db, head, STALE); return null }
      if (!row) return null
      const reason = outOfScope(db, host, row.end)
      if (reason) { exclude(db, row, reason); return null }
      if (row.verdict) {
        row.judgedAttempt ??= row.attempts
        if (wantsSignal(row)) defer(db, row)
        else { row.status = 'assessed'; delete row.error; saveAssessment(db, row) }
        return null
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
          exclude(db, selected, 'Operator inspection became stale during classification'); return
        }
        selected.verdict = result.verdict; selected.judgedAttempt ??= selected.attempts; delete selected.error
        if (result.ask) selected.ask = result.ask; else delete selected.ask
        selected.status = 'assessed'
        selected.nextAt = now + 5 * 60000
        if (wantsSignal(selected)) {
          const existing = result.existingId ? readIncident(db, host, result.existingId) : null
          if (!existing) {
            // A full triage queue is not a safety failure: keep the verdict and wait for room.
            if (mayCreateWorkflowSignal(db, host)) openSignal(db, host, selected, now); else defer(db, selected)
            return
          }
          selected.incidentId = existing.id
          if (!refreshStaleInspection(db, existing, selected.end, now)) recurOnSignal(db, existing, selected, now)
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
        selected.nextAt = now + kernel.retry_delay(selected.attempts)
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
    // An old end joining late is history, not news: the Owner's list must not move.
    if (assessment.end.endedAt >= kernel.stale_before(now)) incident.updatedAt = now
    saveIncident(db, incident)
  }

  /** A new explicit same-cause inspection can replace an obsolete observation of a
   * legacy attention item, never an accepted repair or a still-current blocked
   * incident. It becomes a signal: sensor mode starts no repair. */
  function refreshStaleInspection(db: IncidentDatabase, incident: WorkflowIncident, end: IncidentEnd, now: number): boolean {
    if (end.source !== 'operator-task' || !end.inspectionTaskId || incident.status !== 'attention') return false
    const prior = readAssessment(db, incident.sourceId)?.end
    if (prior?.source !== 'operator-task' || prior.inspectionTaskId !== end.inspectionTaskId || inspectionCurrent(db, prior)) return false
    if (db.prepare(sql.active).get(incident.conversationId)
      || pendingChatMessages(incident.conversationId).length) return false
    incident.sourceId = end.id
    incident.sourceEndedAt = end.endedAt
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

const ASK_CRITERIA: Record<IncidentAskClass, string> = template.ask.criteria

/** Jev rejects requests above roughly 25k of its tokens (400 max_tokens_exceeded), and
 * three such rejections latch the incident circuit. Every judgement is kept under this
 * estimate, instructions included, however many signals are open or long the evidence is. */
type JudgeKernel = {
  read_plan(used: number, upgrade: boolean, atEnd: boolean, remaining: number): number
  native_bound(index: number): number
  oversize_line(consumed: number, read: number): boolean
  chat_rows(): number
  chat_kind(at: number, started: number, prompt: boolean, automated: boolean, user: boolean): number
  chat_take(current: boolean, used: number, incoming: number): number
  chat_outcome(interrupted: boolean, waiting: boolean): number
  chat_incomplete(count: number, history: number, current: number, asked: number, task: number, clipped: boolean): number
  memory: WebAssembly.Memory
  tags(): number
  tags_len(): number
  event_action(event: number, payload: number, role: number, channel: number, item: number, status: number, failed: boolean): number
  visible_tag(tag: number): boolean
  terminal(hasIds: boolean, mismatch: boolean, excluded: boolean, at: number, since: number): number
  source_reason(recovery: boolean, system: boolean, owner: boolean, explicit: boolean): number
  native_reason(subagent: boolean, source: boolean, parent: boolean, helper: boolean): number
  proves_scope(identity: boolean, pinned: boolean, matches: boolean): boolean
  eligible(excluded: boolean, ended: number, since: number, explicit: boolean): boolean
  native_since(since: number, native: number): number
  candidate_field_chars(): number
  candidate_index(length: number, count: number): number
  classify(verdict: number, matched: boolean, uncertain: boolean, fresh: boolean, asked: boolean, validAsk: boolean): number
  weight(length: number): number
  candidate(count: number, total: number, item: number, identity: number): number
  remaining(base: number, count: number, weight: number): number
  attaches_signal(verdict: number, avoidable: boolean): boolean
  stale_before(now: number): number
  retry_delay(attempts: number): number
  request_budget(): number
  skip_units(previous: number, incoming: number, history: boolean): number
  allow_candidate(count: number, total: number, extra: number): boolean
  estimate_tokens(length: number): number
  fit_evidence(length: number, budget: number): number
}
// Wasm calls fill synchronously. Restore the previous reference even on a trap.
let active = ''
const kernel = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64')), {
  judge: {
    fill(start: number, length: number, pointer: number): void {
      const window = new Uint16Array(kernel.memory.buffer, pointer, length)
      for (let i = 0; i < length; i++) window[i] = active.charCodeAt(start + i)
    }
  }
}).exports as unknown as JudgeKernel
// Rust owns the allowlist. Unknown host tags map to an invalid index.
const tags = Buffer.from(kernel.memory.buffer, kernel.tags(), kernel.tags_len()).toString('ascii').split(' ')
export const incidentPolicy = {
  readPlan: kernel.read_plan, oversize: kernel.oversize_line,
  headerBytes: kernel.native_bound(0), maxIssues: kernel.native_bound(1),
  sourceReason: kernel.source_reason, nativeReason: kernel.native_reason,
  provesScope: kernel.proves_scope, nativeSince: kernel.native_since,
  tag: (value: unknown) => typeof value === 'string' ? tags.indexOf(value) : -1,
  action: kernel.event_action, visible: kernel.visible_tag, terminal: kernel.terminal
}
export const JUDGE_TOKEN_BUDGET = kernel.request_budget()
const CANDIDATE_FIELD_CHARS = kernel.candidate_field_chars()
// V8 sliced strings can retain the entire backing row across the decision.
const detach = (text: string) => Buffer.from(text, 'utf16le').toString('utf16le')
function withText(text: string, read: (length: number) => number): number {
  const previous = active
  active = text
  try { return read(text.length) } finally { active = previous }
}
export const estimateTokens = (text: string) => withText(text, kernel.estimate_tokens)
const clip = (text: string | undefined, chars = CANDIDATE_FIELD_CHARS) => text && text.length > chars ? `${detach(text.slice(0, chars))} …[clipped]` : text
/** Keeps the start and the end of the evidence (task context and the final outcome) within a token budget. */
function fitEvidence(evidence: string, tokens: number) {
  const keep = withText(evidence, length => kernel.fit_evidence(length, tokens))
  if (keep === evidence.length) return evidence
  const cut = (n: number) => `${evidence.slice(0, Math.floor(n / 2))}\n…[evidence clipped to fit the judge request]…\n${evidence.slice(evidence.length - Math.ceil(n / 2))}`
  return detach(cut(keep))
}

export function judgeIncident(end: IncidentEnd, incidents: WorkflowIncident[], decide: WorkflowIncidentHost['decide']) {
  try { return classifyIncident(prepareIncident(end, incidents), decide) }
  catch (error) { return Promise.reject(error) }
}

const weight = (value: object) => withText(JSON.stringify(value), kernel.weight)
function prepareIncident(end: IncidentEnd, incidents: WorkflowIncident[]) {
  // Candidates arrive most relevant first; later ones are dropped once their clipped text fills the budget.
  const candidates: Pick<WorkflowIncident, 'id' | 'sourceId'>[] = []
  const criteria: Record<string, unknown> = { ...template.existing.criteria }
  let candidateTokens = 0, units = 0
  for (const i of incidents) {
    if (!kernel.allow_candidate(candidates.length, candidateTokens, 0)) break
    if (i.host !== end.host) continue
    const item = { id: i.id, kind: i.kind, sourceId: i.sourceId, status: i.status, ask: i.ask,
      rootCause: clip(i.resolution?.rootCause), summary: clip(i.resolution?.compressedProcess ?? i.summary), error: clip(i.error) }
    const identity = { id: i.id, sourceId: i.sourceId }
    const detail = weight(item), link = weight(identity)
    candidateTokens = kernel.candidate(candidates.length, candidateTokens, detail, link)
    if (candidateTokens < 0) break
    units += detail + link
    criteria['i' + candidates.length] = item
    candidates.push(identity)
  }
  // The fixed question text and punctuation are budgeted in Rust. Only
  // serialize the dynamic fields, once each, with JS escape semantics.
  const asked = end.outcome === 'awaiting_user', operator = end.source === 'operator-task'
  const record = { ...end, evidence: '' }
  const fixed = overhead[Number(operator)][Number(asked)] + weight(record)
  record.evidence = fitEvidence(end.evidence, kernel.remaining(fixed, candidates.length, units))
  const state = { end: record, ...(operator ? { observation: template.observation } : {}), existingIncidents: candidates }
  const instructions = asked ? template.whenAsked : template.existing.instructions
  const questions = {
    verdict: { ...template.verdict, type: 'choice' as const, criteria: { ...template.verdict.criteria } },
    existing: { type: 'choice' as const, instructions, criteria },
    ...(asked ? { ask: { ...template.ask, type: 'choice' as const, criteria: { ...ASK_CRITERIA } } } : {})
  }
  return { asked, ids: candidates.map(i => i.id), payload: { state, questions } }
}

const verdicts: IncidentVerdict[] = ['environment', 'workflow', 'none', 'unknown']
async function classifyIncident({ asked, ids, payload }: ReturnType<typeof prepareIncident>, decide: WorkflowIncidentHost['decide']) {
  const answers = await decide(payload)
  const verdict = verdicts.indexOf(answers.verdict as IncidentVerdict)
  const index = verdict < 0 ? -1 : withText(String(answers.existing), length => kernel.candidate_index(length, ids.length))
  const result = kernel.classify(verdict, index >= 0,
    answers.existing === 'uncertain', answers.existing === 'new', asked, asked && Object.hasOwn(ASK_CRITERIA, answers.ask))
  if (result < 0) throw new Error(['Invalid incident verdict', 'Invalid incident match', 'Invalid ask class'][-result - 1])
  return { verdict: verdicts[result], existingId: index < 0 ? undefined : ids[index],
    ...(asked ? { ask: answers.ask as IncidentAskClass } : {}) }
}

/** Materialize a clipped UTF-16 suffix so V8 can release the full source row. */
export function appendEvidence(previous: string, incoming: string, history = false) {
  const skip = kernel.skip_units(previous.length, incoming.length, history)
  if (!skip) return { value: previous + '\n' + incoming, clipped: false }
  const tail = skip <= previous.length
    ? previous.slice(skip) + '\n' + incoming
    : incoming.slice(skip - previous.length - 1)
  return { value: Buffer.from(tail, 'utf16le').toString('utf16le'), clipped: true }
}

export function createAtelierDiscovery(capabilities: WorkflowIncidentHost) {
  const { enqueueIncidentEnd, isIncidentSession, isCircuitRecoveryTask, saveAssessment } = capabilities.store
  const { workflowSettings, isProviderRateLimit } = capabilities.policy
  const { redactIncidentText, hitsBound, redactedJson, taskContextSnapshot } = capabilities.provenance
  const { ownerTaskIdsSql: OWNER_TASK_IDS_SQL, systemConversationIdsSql: SYSTEM_CONVERSATION_IDS_SQL } = capabilities.identity

const chatsQuery = sql.chats.replace(/\{(system|owners)\}/g, (_, key) => key === 'system' ? SYSTEM_CONVERSATION_IDS_SQL : OWNER_TASK_IDS_SQL)
const stagesQuery = sql.stages.replace('{owners}', () => OWNER_TASK_IDS_SQL)

const RECOVERY = 'Incident recovery execution; recursive monitoring excluded'
const SYSTEM = 'System conversation (incident, owner or loop owner); its prompts are automated, not Atelier work for the user'
const OWNER_TASK = 'Task started by an owner; counted apart from the user\'s work'
const EXPLICIT = 'Explicitly excluded session'
const reasons = [null, RECOVERY, SYSTEM, OWNER_TASK, EXPLICIT]
const AUTOMATED = 'automated prompt (a schedule, an incident repair or the owner; not the user)'

/** Settled DB rows cover both Codex and Claude, including failures before a CLI
 * session exists. Native copies are excluded by session identity. Every selected
 * row leaves a receipt (queued or excluded), so exclusions cannot starve the batch.
 * Its package measurement identity participates in counter stamps. */
function discoverAtelierIncidentEnds(db: Database.Database, host: string, since: number) {
  return db.transaction(() => {
    let count = 0
    const excludedSessions = workflowSettings(db, host).excludedSessionIds
    const chats = db.prepare(chatsQuery).all(since, `${host}:%`, host) as Array<{
      id: string; session_id: string | null; conversation_id: string; user_message_id: string | null; started_at: number; completed_at: number
      interrupted_at: number | null; internal: number | null; task_id: string | null; system_conversation: number | null; owner_task: number | null
    }>
    // Reuse statements within this transaction only. Excluded turns need no body reads.
    let bodies: Database.Statement | undefined, historyRows: Database.Statement | undefined, openQuestions: Database.Statement | undefined
    for (const row of chats) {
      const identity = { id: `atelier-chat:${host}:${row.id}`, host, source: 'atelier-chat' as const, sessionId: row.session_id,
        turnId: row.id, endedAt: row.completed_at, locator: `chat.history conversationId=${row.conversation_id}` }
      const reason = reasons[incidentPolicy.sourceReason(isIncidentSession(db, row.session_id, row.conversation_id),
        !!row.system_conversation, !!row.owner_task, !!row.session_id && excludedSessions.includes(row.session_id))]
      if (reason) { excludeEnd(db, { ...identity, outcome: 'excluded', evidence: '', incomplete: false }, reason); continue }
      // SQLite walks newest first. Prepend only the suffix Rust admits to each
      // UTF-16 budget. The older row owns the newline joining it to the next.
      const body = bodies ??= db.prepare(sql.body).pluck()
      const messages = (historyRows ??= db.prepare(sql.messages)).iterate(row.conversation_id, row.completed_at, kernel.chat_rows()) as Iterable<{
          ordinal: string; id: string; role: string; created_at: number
        }>
      const history = { units: 0, parts: [] as string[] }, current = { units: 0, parts: [] as string[] }
      let seen = 0
      for (const message of messages) {
        seen++
        const kind = kernel.chat_kind(message.created_at, row.started_at, message.id === row.user_message_id, !!row.internal, message.role === 'user')
        const region = kind ? current : history
        // The first extra separator proves clipping even for an empty body.
        // Do not load older bodies once the region has reached its budget.
        if (!kernel.chat_take(!!kind, region.units, 1)) { region.units++; continue }
        const role = kind === 2 ? AUTOMATED : message.role
        const line = `${role}: ${body.get(message.ordinal)}${region.units ? '\n' : ''}`
        const take = kernel.chat_take(!!kind, region.units, line.length)
        if (take) region.parts.push(line.slice(-take))
        region.units += line.length
      }
      const earlier = history.parts.reverse().join(''), execution = current.parts.reverse().join('')
      // A chat-turn question still open when the turn ended: the turn stopped to ask.
      const questions = (openQuestions ??= db.prepare(sql.questions))
        .all(row.conversation_id, row.id, row.completed_at, row.completed_at, row.completed_at) as Array<Record<string, string | null>>
      const context = questions.length && row.task_id ? taskContextSnapshot(db, row.task_id) : null
      const asked = questions.length ? redactedJson(questions) : '', task = context ? redactedJson(context.context) : ''
      const raw = `${row.internal ? `This turn was started by an ${AUTOMATED}.\n` : ''}Earlier context (reference only, not current failure):\n${earlier}\nCurrent execution (${row.started_at}..${row.completed_at}):\n${execution}`
      const evidence = redactIncidentText(raw)
        + (asked ? `\nThe turn ended waiting for the user to answer:\n${asked.slice(0, 8000)}` : '')
        + (task ? `\nTask context:\n${task.slice(0, 8000)}` : '')
      const outcome = (['settled', 'awaiting_user', 'user-interrupted'] as const)[kernel.chat_outcome(!!row.interrupted_at, !!questions.length)]
      const incomplete = !!kernel.chat_incomplete(seen, history.units, current.units, asked.length, task.length,
        !!context?.truncated || hitsBound(questions.flatMap(q => [q.title, q.description])))
      if (enqueueIncidentEnd(db, { ...identity, outcome, evidence, incomplete })) count++
    }
    // Snapshot just the identity and scope before inserting receipts. Load
    // one eligible stage's potentially large evidence at a time in this transaction.
    const stages = db.prepare(stagesQuery).all(since, host) as Array<{
        id: string; task_id: string; session_id: string | null; completed_at: number; owner_task: number | null
      }>
    const detail = db.prepare(sql.detail)
    for (const stage of stages) {
      const identity = { id: `atelier-stage:${host}:${stage.id}`, host, source: 'atelier-stage' as const, sessionId: stage.session_id,
        turnId: stage.id, endedAt: stage.completed_at, locator: `task=${stage.task_id} record=${stage.id}` }
      const reason = reasons[incidentPolicy.sourceReason(isCircuitRecoveryTask(db, stage.task_id) ||
        isIncidentSession(db, stage.session_id), false, !!stage.owner_task,
        !!stage.session_id && excludedSessions.includes(stage.session_id))]
      if (reason) { excludeEnd(db, { ...identity, outcome: 'excluded', evidence: '', incomplete: false }, reason); continue }
      const row = detail.get(stage.id) as {
        node_id: string; visit_id: string | null; status: string; error: string | null; error_code: string | null
        output: string | null; input_tokens: number | null; title: string; node_name: string | null
        goal: string | null; workflow_name: string | null
      }
      // A stop to ask the user is judged too: was the question avoidable? It
      // gets the task, workflow, stage and earlier answers to decide that.
      const awaiting = row.error_code === 'awaiting_user'
      const context = awaiting ? taskContextSnapshot(db, stage.task_id, { visitId: row.visit_id, nodeId: row.node_id, recordId: stage.id }) : null
      // output is the persisted stage result metadata, NOT raw stdout/tool logs.
      const evidence = redactedJson({ task: row.title, workflow: row.workflow_name, node: row.node_name, ...(context ? {} : { goal: row.goal }),
        status: row.status, errorCode: row.error_code, error: row.error, inputTokens: row.input_tokens, ...(context ? { context: context.context } : {}), result: row.output })
      if (enqueueIncidentEnd(db, { ...identity, outcome: awaiting ? 'awaiting_user' : row.status, evidence: evidence.slice(0, 32000),
        incomplete: evidence.length > 32000 || !!context?.truncated || hitsBound([row.error, row.output, row.title, row.node_name, row.goal, row.workflow_name]),
        providerRateLimited: isProviderRateLimit(row.error) })) count++
    }
    return count
  })()
}

function excludeEnd(db: Database.Database, end: IncidentEnd, reason: string) {
  enqueueIncidentEnd(db, end)
  saveAssessment(db, { end, status: 'excluded', attempts: 0, nextAt: 0, error: reason })
}

  return discoverAtelierIncidentEnds
}
