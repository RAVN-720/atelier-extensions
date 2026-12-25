import { incidentPolicy } from './assessment'
import type Database from 'better-sqlite3'
import type { IncidentEnd } from '@atelier-main/workflow-incident-types'
import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'

export function createAtelierDiscovery(capabilities: WorkflowIncidentHost) {
  const { enqueueIncidentEnd, isIncidentSession, isCircuitRecoveryTask, saveAssessment } = capabilities.store
  const { workflowSettings, isProviderRateLimit } = capabilities.policy
  const { redactIncidentText, hitsBound, redactedJson, taskContextSnapshot } = capabilities.provenance
  const { ownerTaskIdsSql: OWNER_TASK_IDS_SQL, systemConversationIdsSql: SYSTEM_CONVERSATION_IDS_SQL } = capabilities.identity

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
    const chats = db.prepare(`SELECT t.id,t.session_id,t.conversation_id,t.user_message_id,t.started_at,t.completed_at,t.interrupted_at,t.internal,c.task_id,
      t.conversation_id IN (${SYSTEM_CONVERSATION_IDS_SQL}) AS system_conversation,
      c.task_id IS NOT NULL AND c.task_id IN (${OWNER_TASK_IDS_SQL}) AS owner_task
      FROM chat_turns t JOIN conversations c ON c.id=t.conversation_id
      WHERE t.completed_at>=? AND c.session_owner LIKE ?
      AND NOT EXISTS (SELECT 1 FROM workflow_incidents i WHERE i.conversation_id=t.conversation_id)
      AND NOT EXISTS (SELECT 1 FROM workflow_incident_ends e WHERE e.id='atelier-chat:'||?||':'||t.id)
      ORDER BY t.completed_at,t.id LIMIT 32`).all(since, `${host}:%`, host) as Array<{
      id: string; session_id: string | null; conversation_id: string; user_message_id: string | null; started_at: number; completed_at: number
      interrupted_at: number | null; internal: number | null; task_id: string | null; system_conversation: number | null; owner_task: number | null
    }>
    for (const row of chats) {
      const identity = { id: `atelier-chat:${host}:${row.id}`, host, source: 'atelier-chat' as const, sessionId: row.session_id,
        turnId: row.id, endedAt: row.completed_at, locator: `chat.history conversationId=${row.conversation_id}` }
      const reason = reasons[incidentPolicy.sourceReason(isIncidentSession(db, row.session_id, row.conversation_id),
        !!row.system_conversation, !!row.owner_task, !!row.session_id && excludedSessions.includes(row.session_id))]
      if (reason) { excludeEnd(db, { ...identity, outcome: 'excluded', evidence: '', incomplete: false }, reason); continue }
      const messages = db.prepare(`SELECT id,role,created_at,substr(content,1,12000) AS content FROM messages WHERE conversation_id=? AND created_at<=?
        ORDER BY created_at DESC,rowid DESC LIMIT 30`).all(row.conversation_id, row.completed_at) as Array<{ id: string; role: string; content: string; created_at: number }>
      const current = (m: typeof messages[number]) => m.created_at >= row.started_at || m.id === row.user_message_id
      messages.reverse()
      // An automated turn's prompt is Atelier's own words; the judge must not read it as the user's request.
      const role = (m: typeof messages[number]) => row.internal && m.role === 'user' && m.id === row.user_message_id ? AUTOMATED : m.role
      const format = (rows: typeof messages) => rows.map(m => `${role(m)}: ${m.content}`).join('\n')
      const earlier = format(messages.filter(m => !current(m))), execution = format(messages.filter(current))
      // A chat-turn question still open when the turn ended: the turn stopped to ask.
      const questions = db.prepare(`SELECT request_key,substr(title,1,601) AS title,substr(description,1,3001) AS description,status FROM agent_interactions
        WHERE scope_kind='chat-turn' AND scope_id=? AND scope_version=? AND created_at<=? AND (answered_at IS NULL OR answered_at>?)
        AND NOT (status='cancelled' AND updated_at<=?) ORDER BY created_at DESC,id DESC LIMIT 3`)
        .all(row.conversation_id, row.id, row.completed_at, row.completed_at, row.completed_at) as Array<Record<string, string | null>>
      const context = questions.length && row.task_id ? taskContextSnapshot(db, row.task_id) : null
      const asked = questions.length ? redactedJson(questions) : '', task = context ? redactedJson(context.context) : ''
      const raw = `${row.internal ? `This turn was started by an ${AUTOMATED}.\n` : ''}Earlier context (reference only, not current failure):\n${earlier.slice(-8000)}\nCurrent execution (${row.started_at}..${row.completed_at}):\n${execution.slice(-24000)}`
      const evidence = redactIncidentText(raw)
        + (asked ? `\nThe turn ended waiting for the user to answer:\n${asked.slice(0, 8000)}` : '')
        + (task ? `\nTask context:\n${task.slice(0, 8000)}` : '')
      if (enqueueIncidentEnd(db, { ...identity, outcome: row.interrupted_at ? 'user-interrupted' : questions.length ? 'awaiting_user' : 'settled',
        evidence, incomplete: earlier.length > 8000 || execution.length > 24000 || messages.length === 30 || !execution
          || asked.length > 8000 || task.length > 8000 || !!context?.truncated || hitsBound(questions.flatMap(q => [q.title, q.description])) })) count++
    }
    // Snapshot just the identity and scope before inserting receipts. Load
    // one eligible stage's potentially large evidence at a time in this transaction.
    const stages = db.prepare(`SELECT r.id,r.task_id,r.session_id,r.completed_at,r.task_id IN (${OWNER_TASK_IDS_SQL}) AS owner_task
      FROM task_stage_records r JOIN tasks t ON t.id=r.task_id
      WHERE r.completed_at>=? AND NOT EXISTS (SELECT 1 FROM workflow_incident_ends e WHERE e.id='atelier-stage:'||?||':'||r.id)
      ORDER BY r.completed_at,r.id LIMIT 32`).all(since, host) as Array<{
        id: string; task_id: string; session_id: string | null; completed_at: number; owner_task: number | null
      }>
    const detail = db.prepare(`SELECT r.node_id,r.visit_id,r.status,substr(r.error,1,12001) AS error,r.error_code,
      substr(r.output,1,12001) AS output,r.input_tokens,substr(t.title,1,601) AS title,substr(n.name,1,601) AS node_name,
      substr(n.goal,1,4001) AS goal,substr(w.name,1,601) AS workflow_name
      FROM task_stage_records r JOIN tasks t ON t.id=r.task_id LEFT JOIN workflow_nodes n ON n.id=r.node_id
      LEFT JOIN workflows w ON w.id=COALESCE(n.workflow_id,t.workflow_id) WHERE r.id=?`)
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
