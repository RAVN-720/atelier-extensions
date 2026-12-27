import {beforeEach as beforeMetrics} from 'vitest'
import {metrics, registerOwnerMetrics} from './extension'
beforeMetrics(registerOwnerMetrics)
// @vitest-environment node
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrateOwnerAuthorColumns } from '@atelier-main/db/owners'
const { dayStart, dayEnd } = metrics['atelier-owner-scoreboard']
const { activeWaitMs, isQuietHour, nextWakingStart, userTexts, userActions, userActivityTimes, userSessions, userWaits, openUserWaits, userDayReport, computeUserMetric, userOwnerConversationIds } = metrics['user-engagement']

const D = '2026-11-01', H = 3_600_000, at = (hour: number, date = D) => dayStart(date) + hour * H
let db: Database.Database, seq: number
function conversation(id: string, taskId: string | null = null) { db.prepare('INSERT INTO conversations (id,title,task_id,created_at,updated_at) VALUES (?,?,?,0,0)').run(id,id,taskId) }
function owner(id = 'coach', scope = 'user') {
  conversation(id)
  db.prepare("INSERT INTO owners (id,handle,name,conversation_id,scope,created_at,updated_at) VALUES (?,?,?,?,?,0,0)").run(id,id,id,id,scope)
}
function message(conv: string, time = at(12), text = '請幫我處理', author: string | null = null) {
  const id = `m${++seq}`
  db.prepare("INSERT INTO messages (id,conversation_id,role,content,created_at,author_owner_id) VALUES (?,?,'user',?,?,?)").run(id,conv,text,time,author)
  return id
}
function task(id: string) { db.prepare("INSERT INTO tasks (id,title,status,created_at,updated_at) VALUES (?,?,'in_progress',0,0)").run(id,id) }
function form(start: number, end: number | null = null, patch: { status?: string; task?: string; conv?: string; response?: string; updated?: number; login?: boolean } = {}) {
  const id = `f${++seq}`
  db.prepare(`INSERT INTO agent_interactions (id,request_key,scope_kind,scope_id,scope_version,title,html,status,response,task_id,conversation_id,created_at,updated_at,answered_at,website_login)
    VALUES (?,?,'workflow-stage','s','v',?,'',?,?,?,?,?,?,?,?)`).run(id,id,id,patch.status ?? (end === null ? 'pending' : 'answered'),patch.response ?? '{"answer":"請處理這件事"}',patch.task ?? null,patch.conv ?? null,start,patch.updated ?? end ?? start,end,patch.login ? '{}' : null)
  return id
}
function stage(taskId: string, start: number, end: number | null, human = true) {
  const id = `v${++seq}`
  db.prepare("INSERT OR IGNORE INTO workflows (id,name,created_at,updated_at) VALUES ('w','w',0,0)").run()
  db.prepare("INSERT INTO workflow_nodes (id,workflow_id,name,assignee_type,created_at,updated_at) VALUES (?,'w','Review',?,0,0)").run(id,human ? 'human' : 'codex')
  db.prepare('INSERT INTO task_node_visits (id,task_id,node_id,status,arrived_at,created_at,completed_at) VALUES (?,?,?,?,?,?,?)').run(id,taskId,id,end === null ? 'active' : 'done',start,start,end)
  if (end !== null) db.prepare("INSERT INTO task_stage_records (id,task_id,node_id,visit_id,status,decided_by,created_at,completed_at) VALUES (?,?,?,?,'done','human',?,?)").run(`r${id}`,taskId,id,id,start,end)
  return id
}
function mood(id: string, value: string, time = at(12), source = 'message', attempts = 0) {
  db.prepare('INSERT INTO user_message_moods (source,source_id,occurred_at,mood,attempts) VALUES (?,?,?,?,?)').run(source,id,time,value,attempts)
}
beforeEach(() => { seq = 0; db = migratedMemoryDb() })
afterEach(() => db.close())

it('streams the exact wake prefix without assistant replies, login text or retained cursors', () => {
  conversation('chat')
  const long = 'a'.repeat(79) + '🌱'.repeat(12500)
  message('chat', at(9), long)
  message('chat', at(10), 'a\0b' + long)
  message('chat', dayEnd(D), 'after range')
  task('t')
  const visit = stage('t', at(9), null)
  db.prepare('INSERT INTO work_session_messages (id,visit_id,content,created_at) VALUES (?,?,?,?)').run('work', visit, long, at(11))
  const response = JSON.stringify({ a: 'one', b: 'body', c: long })
  form(at(9), at(11), { response })
  for (const key of ['website_login', 'secret_request']) {
    const id = form(at(9), at(11), { response })
    db.prepare(`UPDATE agent_interactions SET ${key}='{}' WHERE id=?`).run(id)
  }
  const from = dayStart(D), to = dayEnd(D)
  const expected = userTexts(db, from, to).map(({ source, sourceId, text, ref }) => ({
    source, sourceId, text: text.slice(0, 80),
    ...(ref.conversationId ? { ref: { conversationId: ref.conversationId } } : {})
  }))
  expect(expected).toHaveLength(4)
  const read = () => metrics['user-engagement'].moodSnippets(db, from, to)
  const rows = [...read()]
  expect(rows).toHaveLength(expected.length)
  expect(rows).toEqual(expect.arrayContaining(expected))
  for (const _ of read()) break
  db.prepare('UPDATE messages SET content=content').run()
})

describe('waking time', () => {
  it('counts waking overlap, quiet hours, midnight and multiple days from one rule', () => {
    expect(activeWaitMs(at(9),at(12))).toBe(3 * H)
    expect(activeWaitMs(at(22.5),at(8.5,'2026-11-02'))).toBe(H)
    expect(activeWaitMs(at(23),at(8,'2026-11-02'))).toBe(0)
    expect(activeWaitMs(at(0),at(0,'2026-11-04'))).toBe(45 * H)
    expect(activeWaitMs(at(10),at(9))).toBe(0)
    expect(isQuietHour(at(23))).toBe(true); expect(isQuietHour(at(7.99))).toBe(true)
    expect(isQuietHour(at(8))).toBe(false); expect(isQuietHour(at(22.99))).toBe(false)
    expect(nextWakingStart(at(23.1))).toBe(at(8,'2026-11-02'))
    expect(nextWakingStart(at(1))).toBe(at(8)); expect(nextWakingStart(at(9))).toBe(at(9))
  })
})
describe('User texts and actions', () => {
  it('indexes the actual text reader internal-prompt lookup instead of scanning all turns per message', () => {
    db.exec('DROP INDEX IF EXISTS idx_chat_turns_internal_message')
    // Capture the production query so this plan check cannot drift to a cheaper proxy query.
    const prepared = vi.spyOn(db, 'prepare')
    userTexts(db,dayStart(D),dayEnd(D))
    const query = prepared.mock.calls.map(([sql]) => sql).find(sql => sql.includes('FROM messages m JOIN conversations'))
    prepared.mockRestore()
    expect(query).toBeDefined()
    const plan = () => (db.prepare(`EXPLAIN QUERY PLAN ${query!}`).all(dayStart(D),dayEnd(D)) as { detail: string }[]).map(row => row.detail)
    expect(plan().some(detail => /^SCAN t(?:\s|$)/.test(detail))).toBe(true)
    migrateOwnerAuthorColumns(db)
    expect(plan().some(detail => detail.startsWith('SEARCH t USING') && detail.includes('idx_chat_turns_internal_message'))).toBe(true)
    expect(plan().some(detail => /^SCAN t(?:\s|$)/.test(detail))).toBe(false)
  })
  it('guards the internal-message index until both columns exist and can rerun safely', () => {
    const early = new Database(':memory:')
    try {
      expect(() => migrateOwnerAuthorColumns(early)).not.toThrow()
      early.exec('CREATE TABLE chat_turns (id TEXT); ALTER TABLE chat_turns ADD COLUMN internal INTEGER')
      expect(() => migrateOwnerAuthorColumns(early)).not.toThrow()
      const index = () => early.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_chat_turns_internal_message'").get()
      expect(index()).toBeUndefined()
      early.exec('ALTER TABLE chat_turns ADD COLUMN user_message_id TEXT')
      migrateOwnerAuthorColumns(early)
      expect(index()).toEqual({ sql: 'CREATE INDEX idx_chat_turns_internal_message ON chat_turns(user_message_id) WHERE internal=1' })
      expect(() => migrateOwnerAuthorColumns(early)).not.toThrow()
    } finally { early.close() }
  })
  it('includes the user in ordinary and owner chats, work sessions and forms, excluding automated sources', () => {
    owner(); owner('loop','loop'); conversation('chat'); conversation('atelier'); conversation('chip'); conversation('observer'); conversation('run'); conversation('incident')
    db.prepare("INSERT INTO owner_conversations VALUES ('atelier',0,NULL)").run()
    db.prepare("UPDATE conversations SET chip_source_id='source' WHERE id='chip'").run()
    db.prepare("INSERT INTO collaboration_observer_chat (id,conversation_id) VALUES (1,'observer')").run()
    db.prepare("INSERT INTO collaboration_observer_runs (id, day_key, conversation_id, summary, body) VALUES ('run','day','run','','{}')").run()
    db.prepare("INSERT INTO workflow_incidents VALUES ('i','h','incident','done',0,'{}')").run()
    const plain = message('chat'), mention = message('chat',at(12),'@coach'), loop = message('loop'), atelier = message('atelier'), own = message('coach')
    const internal = message('chat')
    db.prepare("INSERT INTO chat_turns (id,conversation_id,runtime,user_message_id,draft_message_id,started_at,internal) VALUES ('t','chat','codex',?,'draft',0,1)").run(internal)
    for (const id of ['chip','observer','run','incident']) message(id)
    message('chat',at(12),'owner text','coach')
    task('t'); const visit = stage('t',at(9),null)
    db.prepare('INSERT INTO work_session_messages (id,visit_id,content,created_at) VALUES (?,?,?,?)').run('work',visit,'回覆工作',at(12))
    db.prepare('INSERT INTO work_session_messages (id,visit_id,content,created_at,author_owner_id) VALUES (?,?,?,?,?)').run('bot',visit,'自動',at(12),'coach')
    const answer = form(at(9),at(12)), short = form(at(9),at(12),{ response: '{"answer":"1"}' }), login = form(at(9),at(12),{ login: true, response: '{"password":"secret"}' })
    const texts = userTexts(db,dayStart(D),dayEnd(D))
    expect(texts.map(t => t.sourceId).sort()).toEqual([plain,mention,loop,atelier,own,'work',answer].sort())
    expect(texts.find(t => t.sourceId === own)?.selfOwner).toBe(true)
    expect(texts.find(t => t.sourceId === answer)?.replyingTo).toBe(answer)
    const actions = userActions(db,D).map(row => row.key)
    expect(actions).toContain(`form:${short}`); expect(actions).toContain(`form:${login}`)
    expect(actions).not.toContain(`message:${own}`)
  })
  it('excludes personal-owner current, past and run chats and dispatched tasks even after archiving', () => {
    owner(); task('own'); task('linked'); task('normal')
    db.prepare("INSERT INTO owner_loop_tasks VALUES ('coach','own','dispatch',0),('coach','linked','link',0)").run()
    for (const id of ['past','run']) conversation(id)
    db.prepare("INSERT INTO owner_past_conversations VALUES ('coach','past',0,'retired')").run()
    db.prepare("INSERT INTO owner_runs (id,owner_id,conversation_id,kind,title,status,started_at) VALUES ('run','coach','run','review','Run','done',0)").run()
    conversation('own-task','own'); conversation('linked-task','linked')
    const ownMessages = ['coach','past','run','own-task'].map(c => message(c))
    const linked = message('linked-task'); const ownVisit = stage('own',at(8),at(16)), normalVisit = stage('normal',at(8),at(16))
    db.prepare('INSERT INTO work_session_messages (id,visit_id,content,created_at) VALUES (?,?,?,?)').run('own-work',ownVisit,'自己的工作',at(16))
    const ownForms = [form(at(8),at(16),{ task: 'own' }), form(at(8),at(16),{ conv: 'past' }), form(at(8),at(16),{ conv: 'own-task' })]
    db.prepare("UPDATE owners SET status='archived'").run()
    expect(userOwnerConversationIds(db).sort()).toEqual(['coach','past','run'])
    expect(userActions(db,D).map(a => a.key).sort()).toEqual([`message:${linked}`,`decision:rv${normalVisit.slice(1)}`].sort())
    // Attention on the owner KPI keeps them: they are still the user's time in Atelier.
    expect(userActions(db,D,'all').map(a => a.key)).toEqual(expect.arrayContaining([...ownMessages.map(m => `message:${m}`), ...ownForms.map(f => `form:${f}`), `decision:rv${ownVisit.slice(1)}`]))
    expect(userTexts(db,dayStart(D),dayEnd(D)).filter(t => ownMessages.includes(t.sourceId))).toHaveLength(4)
    expect(userWaits(db,D).resolved.map(w => w.visitId)).toEqual([normalVisit])
  })
  it('not_user removes effort, while failed classification and human decisions still count', () => {
    conversation('c'); task('t')
    const bot = message('c'), human = message('c'); mood(bot,'not_user')
    db.prepare("INSERT INTO user_message_moods (source,source_id,occurred_at,attempts) VALUES ('message',?,?,3)").run(human,at(12))
    stage('t',at(8),at(12))
    expect(userActions(db,D)).toHaveLength(2)
  })
  it('uses the previous assistant message only as context and tolerates malformed form responses', () => {
    conversation('c')
    db.prepare("INSERT INTO messages (id,conversation_id,role,content,created_at,author_owner_id) VALUES ('assistant','c','assistant','先前內容',?,NULL)").run(at(11))
    message('c'); form(at(9),at(12),{ response: '{broken' }); form(at(9),at(12),{ response: 'null' })
    expect(userTexts(db,dayStart(D),dayEnd(D))).toMatchObject([{ replyingTo: '先前內容' }])
    expect(userActions(db,D)).toHaveLength(3)
  })
})
describe('sessions', () => {
  it.each([[29,1],[30,2],[31,2]])('starts a new session for a %i minute gap: %i sessions', (gap, count) => {
    conversation('c'); message('c',at(9)); message('c',at(9) + gap * 60_000)
    expect(userSessions(db,D)).toBe(count)
  })
  it('counts presence without messages, merging surfaces and excluding other days', () => {
    db.prepare("INSERT INTO user_presence (surface,at) VALUES ('phone',?),('desktop',?),('phone',?),('phone',?)").run(at(9),at(9),at(10),at(0,'2026-11-02'))
    expect(userSessions(db,D)).toBe(2)
  })
})
describe('waits and daily score', () => {
  it('excludes agent answers from user text, action, mood, response time and waits', () => {
    for (const end of [at(12), at(12, '2026-11-02')]) {
      const id = form(at(8, '2026-10-31'), end)
      db.prepare("UPDATE agent_interactions SET answered_by='agent', answer_reason='已確認' WHERE id=?").run(id)
      mood(id, 'upset', end, 'form')
    }
    expect(userTexts(db, dayStart(D), dayEnd(D))).toEqual([])
    expect(userActions(db, D)).toEqual([])
    expect(userWaits(db, D)).toEqual({ resolved: [], stale: [] })
    expect(openUserWaits(db, at(22))).toEqual([])
    const report = userDayReport(db, D, dayEnd(D))
    expect(report).toMatchObject({ responseHours: null, mood: null, moodPending: 0, actions: 0, sessions: 0 })
    expect(report.deductions.filter(row => ['slow', 'stale', 'mood'].includes(row.kind))).toEqual([])
  })

  it('counts fast answers in the median, excludes future ones and preserves complete wait details', () => {
    form(at(8), at(9)); form(at(8), at(11)); form(at(8), at(15)); form(at(8), at(20))
    const report = userDayReport(db, D, at(15))
    expect(report.responseHours).toBe(3)
    expect(report.deductions.filter(row => row.kind === 'slow')).toHaveLength(1)
    const rows = userWaits(db, D).resolved
    expect(rows).toHaveLength(4)
    expect(rows.every(row => !('penalty' in row))).toBe(true)
  })
  it('handles slow/very slow boundaries, quiet hours and human stages', () => {
    task('t'); form(at(8),at(12)); form(at(8),at(12) + 1); form(at(8,'2026-10-31'),at(8)); form(at(8,'2026-10-31'),at(8) + 1)
    stage('t',at(22.5,'2026-10-31'),at(8.5))
    const report = userDayReport(db,D,dayEnd(D))
    // Exactly 15 waking hours still takes the >4h penalty; only >15h takes six.
    expect(report.deductions.filter(d => d.kind === 'slow').map(d => d.points).sort()).toEqual([3,3,6])
    expect(report.responseHours).toBe(4)
    expect(report.deductions.every(d => /[\u3400-\u9fff]/.test(d.label))).toBe(true)
  })
  it('ignores cancelled forms, preserves historical stale waits until cancellation and limits oldest five', () => {
    const cancelled = form(at(8,'2026-10-31'),null,{ status: 'cancelled', updated: at(9) })
    for (let i = 0; i < 7; i++) form(at(8) + i)
    const historical = form(at(8,'2026-10-31'),null,{ status: 'cancelled', updated: at(1,'2026-11-02') })
    const stale = userWaits(db,D).stale
    expect(stale.map(w => w.interactionId)).not.toContain(cancelled)
    // Only the first form has reached 15 hours; the others are one millisecond short.
    expect(stale).toHaveLength(2); expect(stale[0].interactionId).toBe(historical)
    for (let i = 0; i < 7; i++) form(at(8,'2026-10-31') + i)
    expect(userWaits(db,D).stale).toHaveLength(5)
    expect(openUserWaits(db,at(22)).every(w => w.interactionId !== cancelled && w.interactionId !== historical)).toBe(true)
  })
  it('does not charge future end-of-day waits in a provisional score', () => {
    form(at(8,'2026-10-31'))
    const today = userDayReport(db,D,at(12)), final = userDayReport(db,D,dayEnd(D))
    expect(today.final).toBe(false); expect(today.deductions.some(d => d.kind === 'stale')).toBe(false)
    expect(today.deductions[0].label).toContain('目前')
    expect(final.final).toBe(true); expect(final.deductions.find(d => d.kind === 'stale')?.points).toBe(5)
  })
  it('caps mood and timeliness, keeps every deduction, and reconciles at a zero score', () => {
    owner(); conversation('c')
    for (let i = 0; i < 8; i++) form(at(8,'2026-10-30'),at(9),{ task: undefined })
    // Owner dialogue influences mood but cannot inflate effort/frequency.
    for (let i = 0; i < 5; i++) mood(message('coach',at(12),`我很不開心 ${i}`),'upset')
    const report = userDayReport(db,D,dayEnd(D))
    expect(report.deductions.filter(d => d.kind === 'slow')).toHaveLength(8)
    expect(report.deductions.filter(d => d.kind === 'slow').reduce((n,d) => n+d.points,0)).toBe(30)
    expect(report.deductions.filter(d => d.kind === 'mood')).toHaveLength(5)
    expect(report.deductions.filter(d => d.kind === 'mood').reduce((n,d) => n+d.points,0)).toBeLessThanOrEqual(30)
    expect(report.deductions.reduce((n,d) => n+d.points,0)).toBe(100-report.score)
    db.prepare("DELETE FROM agent_interactions").run()
    for (let i = 0; i < 5; i++) form(at(8,'2026-10-30'))
    const zero = userDayReport(db,D,dayEnd(D))
    expect(zero.score).toBe(0); expect(zero.deductions.reduce((n,d) => n+d.points,0)).toBe(100)
  })
  it('lists annoyed/upset links and computes mean mood, while pending excludes exhausted or ineligible texts', () => {
    owner(); db.prepare("UPDATE owners SET created_at=?").run(at(10)); conversation('c')
    message('c',at(9)); const annoyed = message('c',at(11)), upset = message('c',at(12)), pending = message('c',at(13)), exhausted = message('c',at(14))
    mood(annoyed,'annoyed',at(11)); mood(upset,'upset',at(12))
    db.prepare("INSERT INTO user_message_moods (source,source_id,occurred_at,attempts) VALUES ('message',?,?,3)").run(exhausted,at(14))
    const report = userDayReport(db,D,at(15))
    expect(report.mood).toBe(15); expect(report.moodPending).toBe(1)
    expect(report.deductions.filter(d => d.kind === 'mood')).toMatchObject([{ points: 5,at: at(11),ref: { messageId: annoyed,conversationId: 'c' } },{ points: 10,at: at(12),ref: { messageId: upset } }])
    mood(pending,'not_user',at(13)); expect(userDayReport(db,D,at(15)).moodPending).toBe(0)
    expect(userDayReport(db,D,at(15,'2026-11-04')).moodPending).toBe(0)
  })
  it('folds positive and neutral entries without creating deductions or reusing a previous day', () => {
    conversation('report')
    for (const value of ['upset', 'not_user', 'neutral', 'positive']) mood(message('report'),value)
    mood('missing-source', 'annoyed')
    const report = userDayReport(db,D,at(15))
    expect(report.mood).toBe(56.67)
    expect(report.deductions.filter(row => row.kind === 'mood').map(row => row.points)).toEqual([10])
    expect(userDayReport(db,D,at(10)).mood).toBeNull()
    expect(userDayReport(db,D,at(15))).toEqual(report)
  })
  it('samples scalar metrics without reading report labels or unrelated histories', () => {
    owner(); conversation('sample')
    for (let i = 0; i < 8; i++) {
      mood(message('sample', at(10), 'fixture'), i % 2 ? 'annoyed' : 'upset')
      form(at(8, '2026-10-30'), i % 2 ? at(9) : null)
    }
    const report = userDayReport(db, D, dayEnd(D))
    const prepare = vi.spyOn(db, 'prepare')
    try {
      expect(computeUserMetric(db, 'user_score', D)).toBe(report.score)
      expect(computeUserMetric(db, 'user_mood', D)).toBe(report.mood)
      expect(prepare.mock.calls.some(([sql]) => sql.includes('substr(m.content'))).toBe(false)
      prepare.mockClear()
      expect(computeUserMetric(db, 'user_response_hours', D)).toBe(report.responseHours)
      expect(prepare.mock.calls.some(([sql]) => sql.includes('user_message_moods'))).toBe(false)
      prepare.mockClear()
      expect(computeUserMetric(db, 'user_actions', D)).toBe(report.actions)
      expect(prepare.mock.calls.some(([sql]) => sql.includes('user_presence'))).toBe(false)
      expect(computeUserMetric(db, 'user_sessions', D)).toBe(report.sessions)
    } finally { prepare.mockRestore() }
  })
  it('returns the five metrics, with null mood and response time on an empty day', () => {
    expect(computeUserMetric(db,'user_score',D)).toBe(50)
    expect(computeUserMetric(db,'user_sessions',D)).toBe(0); expect(computeUserMetric(db,'user_actions',D)).toBe(0)
    expect(computeUserMetric(db,'user_response_hours',D)).toBeNull(); expect(computeUserMetric(db,'user_mood',D)).toBeNull()
  })
})

it('preserves UTF-16 labels and full classifier text when only a report preview is needed', () => {
  conversation('wide')
  const body = '🪁'.repeat(40) + 'Tail'
  const id = message('wide', at(12), body)
  mood(id, 'annoyed')
  const report = userDayReport(db, D, dayEnd(D))
  expect(report.deductions.find(row => row.kind === 'mood')?.label).toBe('回覆帶有不滿：' + body.slice(0, 40))
  expect(userTexts(db, dayStart(D), dayEnd(D))[0].text).toBe(body)
})

it('streams mixed activity and counts a resolved wait exactly on the day boundary', () => {
  conversation('stream')
  message('stream', at(9.25))
  db.prepare("INSERT INTO user_presence (surface,at) VALUES ('phone',?),('desktop',?),('phone',?)").run(at(10),at(9),at(9.5))
  form(at(8, '2026-10-31'), at(0))
  form(at(8, '2026-10-31'), at(0) - 1)
  expect(userWaits(db, D).resolved).toHaveLength(1)
  const report = userDayReport(db,D,dayEnd(D))
  expect(report.sessions).toBe(3)
  expect(report.actions).toBe(2)
})

it('applies form limits after field filtering and before retaining a report label', () => {
  const body = 'a'.repeat(39) + '🗂'.repeat(30000)
  const response = JSON.stringify({ short: 'abc', number: 9, nested: ['hidden'], first: body, extra: 'later' })
  const id = form(at(9), at(10), { response })
  form(at(9), at(10), { response, login: true })
  form(at(9), at(10), { response: JSON.stringify({ first: 'a'.repeat(1499), second: 'last' }) })
  mood(id, 'annoyed', at(10), 'form')
  const texts = userTexts(db, dayStart(D), dayEnd(D))
  expect(texts.map(row => row.text)).toEqual([body.slice(0, 1500), 'a'.repeat(1499) + '\n'])
  expect(userDayReport(db, D, dayEnd(D)).deductions.find(row => row.kind === 'mood')?.label)
    .toBe('回覆帶有不滿：' + body.slice(0, 40))
})


it('merges unordered action times and ordered presence without retaining action refs in daily counts', () => {
  conversation('chat')
  for (const h of [12, 9, 10, 10, 9.25, 17]) message('chat', at(h))
  const presence = [at(9), at(9.5), at(10.5), at(14)]
  for (const when of presence) db.prepare("INSERT INTO user_presence (surface,at) VALUES ('phone',?)").run(when)
  const expected = [...userActions(db, D).map(a => a.at), ...presence].sort((a, b) => a - b)
  expect(userActivityTimes(db, D)).toEqual(expected)
  expect(userSessions(db, D)).toBe(expected.filter((t, i) => !i || t - expected[i - 1] >= H / 2).length)
  expect(userDayReport(db, D, dayEnd(D)).actions).toBe(6)
  expect(userActivityTimes(db, '2026-11-02')).toEqual([])
})

it('orders stale candidates across both cursors and retains all resolved rows', () => {
  task('mixed')
  const start = at(0, '2026-10-31')
  const stageId = stage('mixed', start - H, null)
  const tied = Array.from({ length: 14 }, () => form(start))
  const resolved = Array.from({ length: 12 }, () => form(start, at(18)))
  const waits = userWaits(db, D)
  expect(waits.stale.map(row => row.key)).toEqual(['stage:' + stageId, ...tied.map(id => 'form:' + id).sort((a, b) => a.localeCompare(b)).slice(0, 4)])
  expect(waits.resolved.map(row => row.interactionId)).toEqual(resolved.sort((a, b) => a.localeCompare(b)))
})
