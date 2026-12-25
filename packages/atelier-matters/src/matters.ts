import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MatterRow, StoreBinding } from './host'
const { MATTER_CLOSE_KEY, ATTENTION_COLUMNS, appendMatterLog, createMatterStore, lastMatterLogLine, matterTimestamp } = require('../dist/matter-store.js') as StoreBinding
const { buildMatterTimeline, matterLogMarker, parseMatterAgents, readMatterLog } = require('../dist/matter-log.js') as {
  matterLogMarker(kind: 'start'): string
  parseMatterAgents(text: string): Pick<MatterDetail, 'summary' | 'doneCondition' | 'identifiers'>
  readMatterLog(path: string): unknown[]
  buildMatterTimeline(log: unknown[], input: {
    notices: { at: number; title: string; message: string }[]
    closeQuestions: { at: number; reason: string | null }[]
    seenAt: number | null
    active: boolean
  }): MatterDetail['timeline']
}
const { matterTimeZone } = require('../dist/settings.js') as { matterTimeZone(): string }
const { MATTER_CLOSE_CHOICE, MATTER_CONTINUE_CHOICE, clampMatterRunAt, summaryState } = require('../dist/rules.js') as {
  summaryState(active: boolean, enabled: boolean, pending: boolean, notice: boolean, question: boolean): {
    attention: MatterAttention; unread: boolean; watching: boolean
  }
  MATTER_CLOSE_CHOICE: string; MATTER_CONTINUE_CHOICE: string; clampMatterRunAt(at: number, now?: number): number
}
import type { CreationReply, MatterHost } from './host'
import type { MatterAttention, MatterCreateInput, MatterCreated, MatterDetail, MatterSummary, ProjectStatus } from './contracts'

interface MonitorScheduleRow {
  id: string
  status: string
  enabled: number
  lastConversationId: string | null
  nextRunAt: number | null
  nextReason: string | null
  updatedAt: number
}

interface MatterConversationRow {
  id: string
  projectId: string | null
  railTurnId: string | null
  railState: string | null
}

interface MatterCloseInteractionRow {
  requestKey: string
  answeredBy: string | null
  status: string
  response: string | null
  projectId: string | null
}

export function createMatterService({
  database, dataDir, ValidationError, AgentInteractionValidationError, newChatVendor,
  creation, insertSchedule, updateSchedule, announceScheduleCreated, createOrGetAgentInteractionResult,
  answeredByUser, broadcast, now: clock = Date.now
}: MatterHost) {
  const store = createMatterStore({ database, dataDir })
  const { matterForSchedule, matterMonitorPrompt } = store

  /** Matters: temporary projects with a self-paced monitor (docs/matters.md). */

  const mattersDir = () => join(dataDir(), 'matters')

  const text = (value: unknown, label: string, max: number): string => {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${label} is required`)
    const trimmed = value.trim()
    if (trimmed.length > max) throw new ValidationError(`${label} exceeds ${max} characters`)
    return trimmed
  }
  const time = (value: unknown, label: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new ValidationError(`${label} must be epoch milliseconds`)
    return value
  }

  /** The persisted projection of a create command: its receipt fingerprint. */
  function createProjection(input: MatterCreateInput) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('matter.create needs an input object')
    const identifiers = input.identifiers ?? {}
    if (typeof identifiers !== 'object' || Array.isArray(identifiers) || Object.values(identifiers).some(value => typeof value !== 'string')) {
      throw new ValidationError('identifiers must map labels to text')
    }
    if (!Array.isArray(input.sources) || !input.sources.length) throw new ValidationError('A matter needs at least one source to check')
    return {
      title: text(input.title, 'title', 120),
      summary: text(input.summary, 'summary', 4000),
      identifiers: Object.fromEntries(Object.entries(identifiers).map(([label, value]) => [text(label, 'identifier label', 80), text(value, `identifier ${label}`, 400)])),
      sources: input.sources.map((source, index) => text(source, `sources[${index}]`, 1000)),
      doneCondition: text(input.doneCondition, 'doneCondition', 2000),
      firstCheckAt: time(input.firstCheckAt, 'firstCheckAt')
    }
  }
  type MatterDraft = ReturnType<typeof createProjection>

  function slugOf(title: string): string {
    return title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'matter'
  }

  /** `<dataDir>/matters/<yyyy-mm-dd>-<slug>`, suffixed when that name is taken. */
  function reserveDirectory(title: string, now: number): string {
    const base = `${matterTimestamp(now).slice(0, 10)}-${slugOf(title)}`
    mkdirSync(mattersDir(), { recursive: true })
    for (let index = 1; ; index++) {
      const directory = join(mattersDir(), index === 1 ? base : `${base}-${index}`)
      if (!existsSync(directory)) { mkdirSync(directory); return directory }
    }
  }

  /** The matter's own instruction file; the monitor reads it as its working directory's AGENTS.md. */
  function agentsFile(draft: MatterDraft, projectId: string): string {
    const identifiers = Object.entries(draft.identifiers)
    return `# Matter: ${draft.title}

  Atelier matter \`${projectId}\`: a temporary project its monitor checks on its own schedule until the user confirms it is done (docs/matters.md in the Atelier repo).

  ## What this is
  ${draft.summary}

  ## Identifiers
  ${identifiers.length ? identifiers.map(([label, value]) => `- ${label}: ${value}`).join('\n') : '- (none recorded)'}

  ## Sources to check
  ${draft.sources.map(source => `- ${source}`).join('\n')}

  ## Done condition
  ${draft.doneCondition}

  ## Rules
  - Read-only. Sending a reply, submitting a form or paying needs the user's approval of that exact action first.
  - Notify the user only on a real change (approval, closure, deadline, amount change, reply received) or when they must decide or act; a quiet run only appends to log.md.
  - Records: log.md (dated entries in ${matterTimeZone()}, newest last) and evidence/ (sanitized screenshots and exports). Secrets never go in this folder.
  `
  }

  function writeFolder(directory: string, draft: MatterDraft, projectId: string, now: number, nextCheckAt: number): void {
    writeFileSync(join(directory, 'AGENTS.md'), agentsFile(draft, projectId), { flag: 'wx' })
    // Claude loads CLAUDE.md, Codex AGENTS.md: one source, imported.
    writeFileSync(join(directory, 'CLAUDE.md'), '@AGENTS.md\n', { flag: 'wx' })
    writeFileSync(join(directory, 'log.md'), `# ${draft.title}：紀錄\n\n## ${matterTimestamp(now)} ${matterLogMarker('start')}\n- 開始追蹤。第一次檢查：${matterTimestamp(nextCheckAt)}。\n`, { flag: 'wx' })
    mkdirSync(join(directory, 'evidence'), { recursive: true })
  }

  /** The matter's monitor: its first non-workflow schedule. */
  function monitorSchedule(projectId: string) {
    const row = database().prepare(`SELECT id, enabled, status, last_conversation_id AS lastConversationId,
      next_run_at AS nextRunAt, next_reason AS nextReason, updated_at AS updatedAt
      FROM agent_schedules WHERE project_id = ? AND workflow_id IS NULL ORDER BY created_at LIMIT 1`).get(projectId)
    return (row as MonitorScheduleRow | undefined) ?? null
  }

  function requireMatter(projectId: unknown, state?: ProjectStatus): MatterRow {
    const matter = typeof projectId === 'string' ? matterForSchedule(projectId) : null
    if (!matter) throw new ValidationError('That matter does not exist')
    if (state === 'active' && matter.status !== 'active') throw new ValidationError('This matter is closed; reopen it with matter.reopen first')
    return matter
  }

  /** The matter's conversation, as its monitor schedule records it. */
  function matterConversation(projectId: string) {
    const id = monitorSchedule(projectId)?.lastConversationId
    const conversation = id ? database().prepare(`SELECT id, project_id AS projectId, rail_turn_id AS railTurnId,
      rail_state AS railState FROM conversations WHERE id = ?`).get(id) as MatterConversationRow | undefined : undefined
    if (!conversation || conversation.projectId !== projectId) throw new ValidationError('This matter has no conversation yet')
    return conversation
  }

  // Resolve the same first non-workflow schedule as monitorSchedule. Complete
  // the statement before reading any log, so slow storage holds no SQL cursor.
  const summaryQuery = `SELECT p.id AS projectId, p.name AS title, p.directory, p.status,
    p.closed_at AS closedAt, p.created_at AS createdAt, s.id AS scheduleId, s.enabled,
    s.last_conversation_id AS conversationId, s.next_run_at AS nextCheckAt, s.next_reason AS nextReason,
    ${ATTENTION_COLUMNS}
    FROM projects p LEFT JOIN agent_schedules s ON s.id = (
      SELECT id FROM agent_schedules WHERE project_id = p.id AND workflow_id IS NULL ORDER BY created_at LIMIT 1
    ) WHERE p.kind = 'matter'`
  type Projection = Omit<MatterSummary, 'attention' | 'unread' | 'lastLogLine'> & {
    enabled: number | null; closeOpen: number; noticeUnread: number; questionUnread: number
  }
  function project(row: Projection): MatterSummary {
    const { watching, attention, unread } = summaryState(row.status === 'active', row.enabled === 1,
      row.closeOpen === 1, row.noticeUnread === 1, row.questionUnread === 1)
    return {
      projectId: row.projectId, title: row.title, status: row.status, directory: row.directory,
      conversationId: row.conversationId, scheduleId: row.scheduleId,
      nextCheckAt: watching ? row.nextCheckAt : null, nextReason: watching ? row.nextReason : null,
      lastLogLine: lastMatterLogLine(row.directory), closedAt: row.closedAt, createdAt: row.createdAt,
      attention, unread
    }
  }
  function summary(matter: MatterRow): MatterSummary {
    const row = database().prepare(summaryQuery + ' AND p.id = ?').get(matter.id) as Projection | undefined
    if (!row) throw new ValidationError('That matter does not exist')
    return project(row)
  }

  const changed = (projectId: string) => broadcast('project:changed', { projectId })

  function createMatterNow(draft: MatterDraft): MatterCreated {
    const db = database(), now = clock()
    const nextCheckAt = clampMatterRunAt(draft.firstCheckAt, now)
    const projectId = randomUUID(), conversationId = randomUUID()
    const directory = reserveDirectory(draft.title, now)
    writeFolder(directory, draft, projectId, now, nextCheckAt)
    const { value } = db.prepare('SELECT max(0, coalesce(max(sort_order), 0)) AS value FROM projects').get() as { value: number }
    db.prepare(`INSERT INTO projects (id, name, icon, description, color, sort_order, directory, kind, status, created_at)
      VALUES (?, ?, 'calendar', ?, 'butter', ?, ?, 'matter', 'active', ?)`)
      .run(projectId, draft.title, draft.summary.slice(0, 600), value + 1, directory, now)
    db.prepare('INSERT INTO conversations (id, title, runtime, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(conversationId, draft.title, newChatVendor(), projectId, now, now)
    const schedule = insertSchedule({ title: `臨時事項：${draft.title}`, prompt: matterMonitorPrompt({ id: projectId, name: draft.title }),
      runAt: nextCheckAt, repeat: 'once', projectId, nextReason: 'first check' })
    db.prepare('UPDATE agent_schedules SET last_conversation_id = ? WHERE id = ?').run(conversationId, schedule.id)
    return { projectId, directory, conversationId, scheduleId: schedule.id, nextCheckAt }
  }

  function currentCreated(accepted: MatterCreated): MatterCreated | null {
    const matter = matterForSchedule(accepted.projectId)
    if (!matter) return null
    const now = summary(matter)
    return { ...accepted, nextCheckAt: now.nextCheckAt, conversationId: now.conversationId ?? accepted.conversationId }
  }

  /** Idempotent on `requestId` (docs/creation-receipts.md): a retry returns the matter it made. */
  function createMatter(input: MatterCreateInput): CreationReply<MatterCreated> {
    let draft: MatterDraft | undefined
    return creation('matter.create', input, () => (draft = createProjection(input)), () => createMatterNow(draft!), currentCreated, accepted => {
      announceScheduleCreated(accepted.scheduleId)
      changed(accepted.projectId)
    })
  }

  /** Re-arm the monitor; called by the monitor at the end of every run. */
  function scheduleNextCheck(input: { projectId: string; runAt: number; reason: string }): MatterSummary {
    const matter = requireMatter(input?.projectId, 'active')
    const reason = text(input.reason, 'reason', 500)
    const schedule = monitorSchedule(matter.id)
    if (!schedule) throw new ValidationError('This matter has no monitor schedule')
    updateSchedule({ id: schedule.id, runAt: clampMatterRunAt(time(input.runAt, 'runAt'), clock()), enabled: true, nextReason: reason })
    return summary(matter)
  }

  const closeForm = `<form><fieldset id="decision"><legend>這件事可以結案嗎？</legend>
  <label><input type="radio" name="decision" value="${MATTER_CLOSE_CHOICE}" required> 1. ${MATTER_CLOSE_CHOICE}</label>
  <label><input type="radio" name="decision" value="${MATTER_CONTINUE_CHOICE}"> 2. ${MATTER_CONTINUE_CHOICE}</label>
  </fieldset></form>`

  /** Ask the user in the matter conversation; their answer, not the agent, closes the matter. */
  function proposeClose(input: { projectId: string; reason: string }): { interactionId: string; status: string; response: unknown } {
    const matter = requireMatter(input?.projectId, 'active')
    const reason = text(input.reason, 'reason', 1000)
    const conversation = matterConversation(matter.id)
    try {
      const { row, created } = createOrGetAgentInteractionResult({
        scope: { kind: 'chat-turn', conversationId: conversation.id, turnId: conversation.railTurnId ?? '' },
        key: MATTER_CLOSE_KEY,
        title: `結案確認：${matter.name}`,
        description: reason,
        html: closeForm,
      })
      // A repeated call returns the open question; only the first one is logged.
      if (created) {
        appendMatterLog(matter.directory, row.createdAt, [`詢問使用者是否結案：${reason}`], 'close-asked')
        changed(matter.id)
      }
      return { interactionId: row.id, status: row.status, response: row.response }
    } catch (error) {
      if (error instanceof AgentInteractionValidationError) throw new ValidationError(error.message)
      throw error
    }
  }

  /** Accepted only with the user's answered close question that chose 結案. */
  function closeMatter(input: { projectId: string; interactionId: string }): MatterSummary {
    const matter = requireMatter(input?.projectId)
    if (matter.status === 'closed') return summary(matter)
    const db = database()
    const row = typeof input.interactionId === 'string'
      ? db.prepare(`SELECT i.request_key AS requestKey, i.answered_by AS answeredBy, i.status, i.response,
        c.project_id AS projectId FROM agent_interactions i LEFT JOIN conversations c ON c.id = i.conversation_id
        WHERE i.id = ?`).get(input.interactionId) as MatterCloseInteractionRow | undefined
      : undefined
    const interaction = row && { ...row, response: row.response == null ? null : JSON.parse(row.response) }
    if (!interaction || interaction.projectId !== matter.id || !interaction.requestKey.endsWith(`:${MATTER_CLOSE_KEY}`)) {
      throw new ValidationError('matter.close needs the close question from matter.proposeClose')
    }
    if (interaction.status !== 'answered' || !answeredByUser(interaction)) throw new ValidationError('The user has not answered the close question yet')
    const decision = (interaction.response as Record<string, unknown> | null)?.decision
    if (decision !== MATTER_CLOSE_CHOICE) throw new ValidationError(`The user chose ${String(decision ?? 'no answer')}; the matter stays open`)
    const now = clock()
    const schedule = monitorSchedule(matter.id)
    db.transaction(() => {
      db.prepare("UPDATE projects SET status = 'closed', closed_at = ? WHERE id = ?").run(now, matter.id)
      if (schedule?.status === 'running') {
        db.prepare('UPDATE agent_schedules SET enabled = 0, next_reason = NULL, updated_at = ? WHERE id = ?')
          .run(schedule.updatedAt, schedule.id)
      } else if (schedule) {
        db.prepare(`UPDATE agent_schedules SET enabled = 0, next_run_at = NULL, status = 'done', next_reason = NULL, updated_at = ? WHERE id = ?`)
          .run(now, schedule.id)
      }
    })
    appendMatterLog(matter.directory, now, ['使用者確認結案，停止自動監看；紀錄保留在這個資料夾。'], 'closed')
    if (schedule) broadcast('autopilot:changed', { id: schedule.id })
    changed(matter.id)
    return summary(requireMatter(matter.id))
  }

  /** A reply after closure: back to active, monitor re-armed. */
  function reopenMatter(input: { projectId: string; reason: string; runAt: number }): MatterSummary {
    const matter = requireMatter(input?.projectId)
    const reason = text(input.reason, 'reason', 500)
    const runAt = clampMatterRunAt(time(input.runAt, 'runAt'), clock())
    const db = database(), now = clock()
    db.prepare("UPDATE projects SET status = 'active', closed_at = NULL WHERE id = ?").run(matter.id)
    const schedule = monitorSchedule(matter.id)
    if (schedule) updateSchedule({ id: schedule.id, enabled: true, runAt, nextReason: reason })
    else {
      const created = insertSchedule({ title: `臨時事項：${matter.name}`, prompt: matterMonitorPrompt(matter), runAt, repeat: 'once', projectId: matter.id, nextReason: reason })
      announceScheduleCreated(created.id)
    }
    appendMatterLog(matter.directory, now, [`重新追蹤：${reason}。下次檢查：${matterTimestamp(runAt)}。`], 'reopened')
    changed(matter.id)
    return summary(requireMatter(matter.id))
  }

  /** Mark the current monitor turn as one the user must see; without it the run settles quietly. */
  function notifyMatter(input: { projectId: string; title: string; message: string }): { ok: true } {
    const matter = requireMatter(input?.projectId, 'active')
    const title = text(input.title, 'title', 80), message = text(input.message, 'message', 600)
    const conversation = matterConversation(matter.id)
    if (!conversation.railTurnId || (conversation.railState !== 'running' && conversation.railState !== 'awaiting_user')) {
      throw new ValidationError('matter.notify is only available during a run in the matter conversation')
    }
    database().prepare('INSERT INTO matter_notices (id, project_id, conversation_id, turn_id, title, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), matter.id, conversation.id, conversation.railTurnId, title, message, clock())
    changed(matter.id)
    return { ok: true }
  }

  function listMatters(input?: { status?: ProjectStatus }): MatterSummary[] {
    if (input?.status !== undefined && input.status !== 'active' && input.status !== 'closed') throw new ValidationError('status must be active or closed')
    const rows = database().prepare(`${summaryQuery} ${input?.status ? 'AND p.status = ?' : ''} ORDER BY p.created_at DESC`)
      .all(...(input?.status ? [input.status] : [])) as Projection[]
    return rows.map(project)
  }


  const readText = (directory: string | null, file: string): string => {
    if (!directory) return ''
    try { return readFileSync(join(directory, file), 'utf8') } catch { return '' }
  }

  /** One matter with its facts (from the generated AGENTS.md) and its timeline (from log.md), newest first. */
  function getMatter(input: { projectId: string }): MatterDetail {
    const matter = requireMatter(input?.projectId)
    const sql = database()
    const brief = parseMatterAgents(readText(matter.directory, 'AGENTS.md'))
    const notices = sql.prepare('SELECT created_at AS at, title, message FROM matter_notices WHERE project_id = ? ORDER BY created_at')
      .all(matter.id) as Array<{ at: number; title: string; message: string }>
    const closeQuestions = sql.prepare(`SELECT i.created_at AS at, i.description AS reason FROM agent_interactions i
      JOIN conversations c ON c.id = i.conversation_id WHERE c.project_id = ? AND i.request_key LIKE ? ORDER BY i.created_at`)
      .all(matter.id, `%:${MATTER_CLOSE_KEY}`) as Array<{ at: number; reason: string | null }>
    const timeline = buildMatterTimeline(matter.directory ? readMatterLog(join(matter.directory, 'log.md')) : [],
      { notices, closeQuestions, seenAt: matter.seenAt, active: matter.status === 'active' })
    const row = summary(matter)
    return { ...row, attention: row.attention ?? 'none', summary: brief.summary || matter.description || '', doneCondition: brief.doneCondition,
      identifiers: brief.identifiers, timeline }
  }

  /** The user opened the matter: every notice and close question so far reads as seen. */
  function markMatterSeen(input: { projectId: string }): { ok: true; seenAt: number } {
    const matter = requireMatter(input?.projectId)
    const now = clock()
    database().prepare('UPDATE projects SET seen_at = ? WHERE id = ?').run(now, matter.id)
    changed(matter.id)
    return { ok: true, seenAt: now }
  }

  return { ...store, createMatter, scheduleNextCheck, proposeClose, closeMatter, reopenMatter, notifyMatter, listMatters, getMatter, markMatterSeen, mattersDir }
}
