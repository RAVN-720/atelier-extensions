import type Database from 'better-sqlite3'
import type { UserBuiltinMetric, UserDayReport, UserDeduction } from '@atelier-shared/contracts/owners'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'
import type { OwnerMetricsEnv } from './env'

export function createUserEngagement(host: OwnerMetricsHost, modules: { 'atelier-owner-scoreboard': ReturnType<typeof import('./atelier-owner-scoreboard').createAtelierOwnerScoreboard> }, env: OwnerMetricsEnv) {
const { dayStart, dayEnd, ownerDateOf, shiftDate } = modules["atelier-owner-scoreboard"]


const H = 3_600_000
/** Core's PRIMARY_ADMIN_MEMBER_ID (src/shared/members.ts): the user, the host's primary admin. */
const PRIMARY_ADMIN_MEMBER_ID = 'member_admin'

const USER_SCORE_RULES = {
  version: 1,
  quietHours: { startHour: 23, endHour: 8 },
  sessionGapMs: 30 * 60_000,
  frequency: { target: 3, pointsPerMissing: 10, cap: 30 },
  effort: { target: 10, pointsPerMissing: 2, cap: 20 },
  timeliness: { slowMs: 4 * H, slowPoints: 3, verySlowMs: 15 * H, verySlowPoints: 6, staleMs: 15 * H, stalePoints: 5, staleMaxItems: 5, cap: 30 },
  mood: { annoyed: 5, upset: 10, cap: 30, value: { positive: 100, neutral: 70, annoyed: 30, upset: 0 } },
  remindAfterMs: 2 * H
} as const

// Shared here to keep pending-count and classifier eligibility identical without a module cycle.
const USER_MOOD_LIMITS = {
  batch: 10, requestsPerPass: 3, requestsPerDay: 40, passEveryMs: 10 * 60_000,
  backoffMs: 30 * 60_000, maxAttempts: 3, textChars: 1500, contextChars: 400, lookbackMs: 36 * H
} as const

type UserMood = keyof typeof USER_SCORE_RULES.mood.value | 'not_user'

interface UserText {
  source: 'message' | 'work_session' | 'form'; sourceId: string; occurredAt: number
  text: string; replyingTo: string | null; selfOwner: boolean; ref: NonNullable<UserDeduction['ref']>
}

interface UserAction { key: string; at: number; ref: NonNullable<UserDeduction['ref']> }

interface UserWait {
  key: string; title: string; start: number; end: number | null; activeWaitMs: number
  taskId?: string; conversationId?: string; interactionId?: string; visitId?: string
}


/** All quiet-hour consumers use these helpers, including notices and wake thresholds. */
function activeWaitMs(start: number, end: number): number {
  if (end <= start) return 0
  const first = ownerDateOf(start), last = ownerDateOf(end)
  const overlap = (date: string) => {
    const midnight = dayStart(date)
    return Math.max(0, Math.min(end, midnight + USER_SCORE_RULES.quietHours.startHour * H) - Math.max(start, midnight + USER_SCORE_RULES.quietHours.endHour * H))
  }
  if (first === last) return overlap(first)
  // Calendar days between the endpoints are complete waking windows. This
  // stays constant-time even for a long-abandoned item.
  const middleDays = Math.max(0, Math.round((Date.parse(last) - Date.parse(first)) / (24 * H)) - 1)
  return overlap(first) + overlap(last) + middleDays * (USER_SCORE_RULES.quietHours.startHour - USER_SCORE_RULES.quietHours.endHour) * H
}

function isQuietHour(at: number): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: env.timeZone(), hour: '2-digit', hourCycle: 'h23' }).format(at))
  return hour >= USER_SCORE_RULES.quietHours.startHour || hour < USER_SCORE_RULES.quietHours.endHour
}

function nextWakingStart(at: number): number {
  if (!isQuietHour(at)) return at
  const date = ownerDateOf(at), morning = dayStart(date) + USER_SCORE_RULES.quietHours.endHour * H
  return at < morning ? morning : dayStart(shiftDate(date, 1)) + USER_SCORE_RULES.quietHours.endHour * H
}

function userOwnerConversationIds(db: Database.Database): string[] {
  return (db.prepare(`SELECT conversation_id AS id FROM owners WHERE scope='user'
    UNION SELECT p.conversation_id FROM owner_past_conversations p JOIN owners o ON o.id=p.owner_id WHERE o.scope='user'
    UNION SELECT r.conversation_id FROM owner_runs r JOIN owners o ON o.id=r.owner_id WHERE o.scope='user'`).all() as { id: string }[]).map(row => row.id)
}

function userOwnerTaskIds(db: Database.Database): string[] {
  return (db.prepare(`SELECT t.task_id AS id FROM owner_loop_tasks t JOIN owners o ON o.id=t.owner_id WHERE o.scope='user' AND t.source='dispatch'`).all() as { id: string }[]).map(row => row.id)
}

function ownScope(db: Database.Database) {
  const conversations = new Set(userOwnerConversationIds(db)), tasks = new Set(userOwnerTaskIds(db))
  return (task: string | null, conversation: string | null) => !!((task && tasks.has(task)) || (conversation && conversations.has(conversation)))
}

interface FormRow { id: string; taskId: string | null; conversationId: string | null; title: string; response: string | null; occurredAt: number; login: number }

function answeredForms(db: Database.Database, from: number, to: number): FormRow[] {
  return db.prepare(`SELECT a.id, COALESCE(a.task_id,c.task_id) AS taskId, a.conversation_id AS conversationId, a.title, a.response, a.answered_at AS occurredAt,
    (a.website_login IS NOT NULL OR a.secret_request IS NOT NULL) AS login FROM agent_interactions a LEFT JOIN conversations c ON c.id=a.conversation_id
    WHERE a.status='answered' AND a.answered_by IS NULL AND a.answered_at>=? AND a.answered_at<?`).all(from, to) as FormRow[]
}

function formText(response: string | null): string {
  try {
    const value: unknown = JSON.parse(response ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
    return Object.values(value).filter((part): part is string => typeof part === 'string' && part.length >= 4).join('\n').slice(0, 1500)
  } catch { return '' }
}

function references(taskId: string | null, conversationId: string | null): NonNullable<UserDeduction['ref']> {
  return { ...(taskId ? { taskId } : {}), ...(conversationId ? { conversationId } : {}) }
}

/** Read-only measurement. Do not reuse SYSTEM_CONVERSATION_IDS_SQL: the user speaks in owner dialogues. */
function userTexts(db: Database.Database, from: number, to: number): UserText[] {
  const self = ownScope(db)
  const chats = db.prepare(`SELECT m.id, m.conversation_id AS conversationId, c.task_id AS taskId, m.content AS text, m.created_at AS occurredAt,
    (SELECT a.content FROM messages a WHERE a.conversation_id=m.conversation_id AND a.role='assistant' AND a.created_at<m.created_at ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS replyingTo
    FROM messages m JOIN conversations c ON c.id=m.conversation_id
    WHERE m.created_at>=? AND m.created_at<? AND m.role='user' AND m.author_owner_id IS NULL AND c.chip_source_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM chat_turns t WHERE t.user_message_id=m.id AND t.internal=1)
      AND m.conversation_id NOT IN (SELECT conversation_id FROM collaboration_observer_chat WHERE conversation_id IS NOT NULL
        UNION SELECT conversation_id FROM collaboration_observer_runs WHERE conversation_id IS NOT NULL
        UNION SELECT conversation_id FROM workflow_incidents WHERE conversation_id IS NOT NULL)`)
    .all(from, to) as { id: string; conversationId: string; taskId: string | null; text: string; occurredAt: number; replyingTo: string | null }[]
  const result: UserText[] = chats.map(row => ({ source: 'message', sourceId: row.id, text: row.text, occurredAt: row.occurredAt, replyingTo: row.replyingTo,
    selfOwner: self(row.taskId, row.conversationId), ref: { ...references(row.taskId, row.conversationId), messageId: row.id } }))
  const work = db.prepare(`SELECT m.id,m.visit_id AS visitId,v.task_id AS taskId,m.content AS text,m.created_at AS occurredAt
    FROM work_session_messages m LEFT JOIN task_node_visits v ON v.id=m.visit_id
    WHERE m.created_at>=? AND m.created_at<? AND m.author_owner_id IS NULL`).all(from, to) as { id: string; visitId: string; taskId: string | null; text: string; occurredAt: number }[]
  for (const row of work) result.push({ source: 'work_session', sourceId: row.id, text: row.text, occurredAt: row.occurredAt, replyingTo: null,
    selfOwner: self(row.taskId, null), ref: { ...references(row.taskId, null), visitId: row.visitId, messageId: row.id } })
  for (const row of answeredForms(db, from, to)) {
    // Sign-in responses may contain credentials: they count as effort but never leave the daemon.
    const text = row.login ? '' : formText(row.response)
    if (text) result.push({ source: 'form', sourceId: row.id, text, occurredAt: row.occurredAt, replyingTo: row.title,
      selfOwner: self(row.taskId, row.conversationId), ref: { ...references(row.taskId, row.conversationId), interactionId: row.id } })
  }
  return result.sort((a, b) => a.occurredAt - b.occurredAt || a.sourceId.localeCompare(b.sourceId))
}

function notUserKeys(db: Database.Database, from: number, to: number): Set<string> {
  return new Set((db.prepare("SELECT source,source_id FROM user_message_moods WHERE occurred_at>=? AND occurred_at<? AND mood='not_user'").all(from, to) as { source: string; source_id: string }[]).map(row => `${row.source}:${row.source_id}`))
}

/** The user's actions that day. `others` (the personal score) leaves out their own
 * owner's scope; `all` (attention on the owner KPI) keeps it. */
function userActions(db: Database.Database, date: string, scope: 'others' | 'all' = 'others'): UserAction[] {
  const from = dayStart(date), to = dayEnd(date), own = ownScope(db), notUser = notUserKeys(db, from, to)
  const self = scope === 'all' ? () => false : own
  const actions = userTexts(db, from, to).filter(text => text.source !== 'form' && (scope === 'all' || !text.selfOwner) && !notUser.has(`${text.source}:${text.sourceId}`))
    .map(text => ({ key: `${text.source}:${text.sourceId}`, at: text.occurredAt, ref: text.ref }))
  for (const row of answeredForms(db, from, to)) if (!self(row.taskId, row.conversationId) && !notUser.has(`form:${row.id}`)) {
    actions.push({ key: `form:${row.id}`, at: row.occurredAt, ref: { ...references(row.taskId, row.conversationId), interactionId: row.id } })
  }
  // Only the user's own decisions; another member's are theirs (null = before multi-user, the user).
  const stages = db.prepare(`SELECT id,task_id AS taskId,visit_id AS visitId,completed_at AS at FROM task_stage_records WHERE decided_by='human'
    AND (decided_by_member_id IS NULL OR decided_by_member_id='${PRIMARY_ADMIN_MEMBER_ID}') AND completed_at>=? AND completed_at<?`)
    .all(from, to) as { id: string; taskId: string; visitId: string | null; at: number }[]
  for (const row of stages) if (!self(row.taskId, null)) actions.push({ key: `decision:${row.id}`, at: row.at, ref: { taskId: row.taskId, ...(row.visitId ? { visitId: row.visitId } : {}) } })
  return actions.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))
}

/** When the user acted or had Atelier open that day, ascending. */
function userActivityTimes(db: Database.Database, date: string, scope: 'others' | 'all' = 'others'): number[] {
  return [...userActions(db, date, scope).map(row => row.at), ...(db.prepare('SELECT at FROM user_presence WHERE at>=? AND at<?').all(dayStart(date), dayEnd(date)) as { at: number }[]).map(row => row.at)].sort((a, b) => a - b)
}

function userSessions(db: Database.Database, date: string): number {
  const times = userActivityTimes(db, date)
  return times.reduce((n, at, index) => n + (index === 0 || at - times[index - 1] >= USER_SCORE_RULES.sessionGapMs ? 1 : 0), 0)
}

interface WaitRow extends Omit<UserWait, 'activeWaitMs'> { status: string; stoppedAt: number | null; taskStatus?: string }

function waitRows(db: Database.Database, until: number): WaitRow[] {
  const self = ownScope(db)
  const forms = db.prepare(`SELECT 'form:'||a.id AS key,a.title,a.created_at AS start,a.answered_at AS end,a.status,a.updated_at AS stoppedAt,
    COALESCE(a.task_id,c.task_id) AS taskId,a.conversation_id AS conversationId,a.id AS interactionId
    FROM agent_interactions a LEFT JOIN conversations c ON c.id=a.conversation_id WHERE a.created_at<? AND NOT (a.status='answered' AND a.answered_by IS NOT NULL)`).all(until) as WaitRow[]
  const stages = db.prepare(`SELECT 'stage:'||v.id AS key, t.title, v.arrived_at AS start,
    (SELECT MIN(r.completed_at) FROM task_stage_records r WHERE r.visit_id=v.id AND r.decided_by='human') AS end,
    v.status, v.completed_at AS stoppedAt,v.task_id AS taskId,v.id AS visitId,t.status AS taskStatus
    FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id JOIN tasks t ON t.id=v.task_id
    WHERE n.assignee_type='human' AND v.arrived_at<?
      AND NOT EXISTS (SELECT 1 FROM task_stage_assignees a WHERE a.task_id=v.task_id AND a.node_id=v.node_id AND a.member_id!='${PRIMARY_ADMIN_MEMBER_ID}')`).all(until) as WaitRow[]
  return [...forms, ...stages].filter(row => !self(row.taskId ?? null, row.conversationId ?? null)).sort((a, b) => a.start - b.start || a.key.localeCompare(b.key))
}

function asWait(row: WaitRow, until: number): UserWait {
  return { key: row.key, title: row.title, start: row.start, end: row.end, activeWaitMs: activeWaitMs(row.start, until),
    ...(row.taskId ? { taskId: row.taskId } : {}), ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(row.interactionId ? { interactionId: row.interactionId } : {}), ...(row.visitId ? { visitId: row.visitId } : {}) }
}

function userWaits(db: Database.Database, date: string): { resolved: UserWait[]; stale: UserWait[] } {
  const from = dayStart(date), to = dayEnd(date), rows = waitRows(db, to)
  const resolved = rows.filter(row => row.end !== null && row.end >= from && row.end < to && (row.interactionId ? row.status === 'answered' : true)).map(row => asWait(row, row.end!))
  const stale = rows.filter(row => (row.end === null || row.end >= to)
    && (row.interactionId ? row.status !== 'cancelled' || (row.stoppedAt ?? 0) >= to : row.status === 'active' || (row.stoppedAt ?? 0) >= to))
    .map(row => asWait(row, to)).filter(row => row.activeWaitMs >= USER_SCORE_RULES.timeliness.staleMs).slice(0, USER_SCORE_RULES.timeliness.staleMaxItems)
  return { resolved, stale }
}

function openUserWaits(db: Database.Database, now: number): UserWait[] {
  return waitRows(db, now + 1).filter(row => row.end === null && (row.interactionId ? row.status === 'pending' : row.status === 'active' && row.taskStatus === 'in_progress')).map(row => asWait(row, now))
}

function userDayReport(db: Database.Database, date: string, now: number): UserDayReport {
  const final = now >= dayEnd(date), sessions = userSessions(db, date), actions = userActions(db, date).length
  const waits = userWaits(db, date), resolved = waits.resolved.filter(row => row.end! <= now), deductions: UserDeduction[] = []
  const add = (row: UserDeduction, cap: number, kinds: UserDeduction['kind'][] = [row.kind]) => {
    const used = deductions.filter(item => kinds.includes(item.kind)).reduce((n, item) => n + item.points, 0)
    const total = deductions.reduce((n, item) => n + item.points, 0)
    deductions.push({ ...row, points: Math.max(0, Math.min(row.points, cap - used, 100 - total)) })
  }
  if (sessions < USER_SCORE_RULES.frequency.target) add({ kind: 'frequency', points: (USER_SCORE_RULES.frequency.target - sessions) * USER_SCORE_RULES.frequency.pointsPerMissing, label: `${final ? '今天' : '目前'}只用了 ${sessions} 次（目標 3 次）`, at: null }, USER_SCORE_RULES.frequency.cap)
  if (actions < USER_SCORE_RULES.effort.target) add({ kind: 'effort', points: (USER_SCORE_RULES.effort.target - actions) * USER_SCORE_RULES.effort.pointsPerMissing, label: `${final ? '今天' : '目前'}投入 ${actions} 次（目標 10 次）`, at: null }, USER_SCORE_RULES.effort.cap)
  const waitRef = (row: UserWait) => ({ ...references(row.taskId ?? null, row.conversationId ?? null), ...(row.interactionId ? { interactionId: row.interactionId } : {}), ...(row.visitId ? { visitId: row.visitId } : {}) })
  for (const row of resolved) {
    const points = row.activeWaitMs > USER_SCORE_RULES.timeliness.verySlowMs ? USER_SCORE_RULES.timeliness.verySlowPoints : row.activeWaitMs > USER_SCORE_RULES.timeliness.slowMs ? USER_SCORE_RULES.timeliness.slowPoints : 0
    if (points) add({ kind: 'slow', points, label: `${row.title}：等了 ${Math.round(row.activeWaitMs / H * 10) / 10} 小時才處理`, at: row.end, ref: waitRef(row) }, USER_SCORE_RULES.timeliness.cap, ['slow', 'stale'])
  }
  // An unfinished day must never be penalised for hours that have not happened.
  if (final) for (const row of waits.stale) add({ kind: 'stale', points: USER_SCORE_RULES.timeliness.stalePoints, label: `${row.title}：當天結束仍未處理`, at: dayEnd(date), ref: waitRef(row) }, USER_SCORE_RULES.timeliness.cap, ['slow', 'stale'])
  const texts = userTexts(db, dayStart(date), Math.min(dayEnd(date), now + 1)), textMap = new Map(texts.map(text => [`${text.source}:${text.sourceId}`, text]))
  const moods = db.prepare('SELECT source,source_id,mood,occurred_at,attempts FROM user_message_moods WHERE occurred_at>=? AND occurred_at<?').all(dayStart(date), Math.min(dayEnd(date), now + 1)) as { source: string; source_id: string; mood: UserMood | null; occurred_at: number; attempts: number }[]
  const classified = moods.filter(row => row.mood && row.mood !== 'not_user' && textMap.has(`${row.source}:${row.source_id}`))
  for (const row of classified.sort((a, b) => a.occurred_at - b.occurred_at || a.source_id.localeCompare(b.source_id))) {
    if (row.mood !== 'annoyed' && row.mood !== 'upset') continue
    const text = textMap.get(`${row.source}:${row.source_id}`)!
    add({ kind: 'mood', points: USER_SCORE_RULES.mood[row.mood], label: `${row.mood === 'annoyed' ? '回覆帶有不滿' : '回覆明顯不開心'}：${text.text.slice(0, 40)}`, at: row.occurred_at, ref: text.ref }, USER_SCORE_RULES.mood.cap)
  }
  const durations = resolved.map(row => row.activeWaitMs / H).sort((a, b) => a - b), middle = Math.floor(durations.length / 2)
  const responseHours = durations.length ? Math.round((durations.length % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2) * 100) / 100 : null
  const done = new Set(moods.filter(row => row.mood !== null || row.attempts >= USER_MOOD_LIMITS.maxAttempts).map(row => `${row.source}:${row.source_id}`))
  const active = db.prepare("SELECT created_at AS createdAt FROM owners WHERE scope='user' AND status='active' LIMIT 1").get() as { createdAt: number } | undefined
  const pendingFrom = active ? Math.max(active.createdAt, now - USER_MOOD_LIMITS.lookbackMs) : Infinity
  return { date, final, score: Math.max(0, 100 - deductions.reduce((n, row) => n + row.points, 0)), sessions, actions, responseHours,
    mood: classified.length ? Math.round(classified.reduce((n, row) => n + USER_SCORE_RULES.mood.value[row.mood as keyof typeof USER_SCORE_RULES.mood.value], 0) / classified.length * 100) / 100 : null,
    moodPending: texts.filter(text => text.occurredAt >= pendingFrom && !done.has(`${text.source}:${text.sourceId}`)).length, deductions, rulesVersion: USER_SCORE_RULES.version }
}

function computeUserMetric(db: Database.Database, key: UserBuiltinMetric, date: string): number | null {
  const report = userDayReport(db, date, dayEnd(date))
  return { user_score: report.score, user_sessions: report.sessions, user_actions: report.actions, user_response_hours: report.responseHours, user_mood: report.mood }[key]
}
return { USER_SCORE_RULES, USER_MOOD_LIMITS, activeWaitMs, isQuietHour, nextWakingStart, userOwnerConversationIds, userOwnerTaskIds, userTexts, userActions, userActivityTimes, userSessions, userWaits, openUserWaits, userDayReport, computeUserMetric }
}
