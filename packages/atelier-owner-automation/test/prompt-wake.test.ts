import {afterEach,beforeEach,describe,expect,it} from 'vitest'
import type Database from 'better-sqlite3'
import {migratedMemoryDb} from '@atelier-test/migrated-db'
import {latestPromptScoreRun} from '@atelier-main/prompt-score-store'
import {readMoodWake, moodSummary, promptScoreWakeReason, unreadPromptScore} from '../src/owners'
const taipei = (hhmm: string, day = '2026-11-13') => new Date(`${day}T${hhmm}:00+08:00`).getTime()
let db: Database.Database
beforeEach(() => { db = migratedMemoryDb() })
afterEach(() => db.close())

describe('prompt wake policy',()=>{
  const insert = (id: string, finishedAt: number, scores: Record<string, number>, rulesLost = 0) =>
    db.prepare("INSERT INTO prompt_score_runs (id, trigger, scorer_version, date, scores_json, findings_json, rules_lost, started_at, finished_at) VALUES (?, 'daily', 'prompt-scorer-v1', '2026-11-13', ?, '[]', ?, ?, ?)")
      .run(id, JSON.stringify(scores), rulesLost, finishedAt, finishedAt)
  const full = (score: number, over: Record<string, number> = {}) => ({ duplication: 90, contradiction: 90, length: 90, clarity: 90, layering: 90, score, ...over })

  it('reads an unseen score without fetching the previous payload on an idle sweep', () => {
    insert('a', 12, full(72))
    const reads: unknown[] = []
    const legacy = { latestPromptScoreRun: () => { reads.push('legacy'); return latestPromptScoreRun(db) } }
    const host = { ...legacy, latestPromptScoreAfter: (source: Database.Database, after: number) => {
      reads.push(after)
      return after < 12 ? latestPromptScoreRun(source) : null
    } }
    expect(unreadPromptScore(host, db, 12)).toBeNull()
    expect(unreadPromptScore(host, db, 0)?.id).toBe('a')
    expect(unreadPromptScore(legacy, db, 12)).toBeNull()
    expect(unreadPromptScore(legacy, db, 0)?.id).toBe('a')
    expect(reads).toEqual([12, 0, 'legacy', 'legacy'])
    for (const cursor of [undefined, null, '7', 'x', NaN, 11.5, Infinity]) {
      const run = unreadPromptScore(host, db, cursor as number)
      expect(!!run).toBe(12 > (cursor as number))
      expect(reads.at(-1)).toBe('legacy')
    }
    expect(() => unreadPromptScore({ ...legacy, latestPromptScoreAfter() { throw new Error('invalid run') } }, db, 8)).toThrow('invalid run')
  })

  it.each([
    ['a score below 80', full(79), full(79), true],
    ['a dimension dropping 5 points', full(90), full(90, { layering: 85 }), true],
    ['a steady score of 80 or more', full(90), full(90, { layering: 86 }), false]
  ])('wakes on %s', (_name, before, after, wakes) => {
    insert('a', taipei('08:00'), before)
    insert('b', taipei('09:00'), after)
    expect(promptScoreWakeReason(latestPromptScoreRun(db)!, latestPromptScoreRun(db, taipei('09:00'))) !== null).toBe(wakes)
  })
})

it('indexes the first matching text per source while retaining the classification cursor and output order', () => {
  const rows = [
    { source: 'message', sourceId: 'same', mood: 'annoyed', occurredAt: 700, classifiedAt: 800 },
    { source: 'form', sourceId: 'same', mood: 'upset', occurredAt: 200, classifiedAt: 1200 },
    { source: 'message', sourceId: 'absent', mood: 'annoyed', occurredAt: 400, classifiedAt: 1100 }
  ]
  const summary = moodSummary(rows, (from, until) => {
    expect([from, until]).toEqual([200, 701])
    const base = { sourceId: 'same', occurredAt: 700, replyingTo: null, selfOwner: false, ref: { conversationId: 'chat' } }
    return [
      { ...base, source: 'message', text: 'first' },
      { ...base, source: 'message', text: 'second' },
      { ...base, source: 'form', text: 'form' }
    ]
  })
  expect(summary).toEqual({ urgent: true, moodAt: 1200,
    detail: 'user_mood: message:same conversation chat annoyed "first"; form:same conversation chat upset "form"; message:absent conversation - annoyed ""' })
})

it('reads adjacent windows and preserves a mood whose source timestamp moved between classifications', () => {
  const end = 9 * 24 * 3_600_000
  const text = 'x'.repeat(79) + '🙂' + 'more'
  const rows = [
    { source: 'message', sourceId: 'later', mood: 'annoyed', occurredAt: end, classifiedAt: end + 1 },
    { source: 'message', sourceId: 'earlier', mood: 'upset', occurredAt: 0, classifiedAt: end + 2 }
  ]
  const reads: number[][] = []
  const summary = moodSummary(rows, (from, until) => {
    reads.push([from, until])
    const message = { source: 'message' as const, replyingTo: null, selfOwner: false, ref: { conversationId: 'chat' } }
    return [
      { ...message, sourceId: 'later', text, occurredAt: end },
      { ...message, sourceId: 'earlier', text: 'moved', occurredAt: end / 2 }
    ].filter(t => from <= t.occurredAt && t.occurredAt < until)
  })
  expect(reads).toHaveLength(8)
  expect(reads[0][0]).toBe(0)
  expect(reads.at(-1)![1]).toBe(end + 1)
  for (let i = 1; i < reads.length; i++) expect(reads[i][0]).toBe(reads[i - 1][1])
  expect(summary).toEqual({ moodAt: end + 2, urgent: true,
    detail: `user_mood: message:later conversation chat annoyed "${text.slice(0, 80)}"; message:earlier conversation chat upset "moved"` })
})


it('consumes projected mood text synchronously with the same order and cursor as legacy reads', () => {
  const insert = db.prepare("INSERT INTO user_message_moods(source,source_id,occurred_at,mood,classified_at) VALUES (?,?,?,?,?)")
  insert.run('message', 'a', 20, 'upset', 32)
  insert.run('message', 'b', 10, 'annoyed', 31)
  insert.run('message', 'seen', 19, 'upset', 30)
  const full = ['a', 'b'].map(sourceId => ({ source: 'message' as const, sourceId, occurredAt: 20, text: sourceId.repeat(90), ref: { conversationId: 'chat' }, replyingTo: null, selfOwner: false }))
  let closed = false
  const legacy = readMoodWake({ userTexts: () => full }, db, 30)
  const host = {
    userTexts: () => { throw new Error('unexpected legacy read') },
    *moodSnippets(_db: Database.Database, from: number, until: number) {
      expect([from, until]).toEqual([10, 21])
      try {
        for (const row of full) yield { ...row, text: row.text.slice(0, 80) }
      } finally { closed = true }
    }
  }
  expect(readMoodWake(host, db, 30)).toEqual(legacy)
  expect(closed).toBe(true)
  expect(legacy?.moodAt).toBe(32)
  expect(legacy?.detail.startsWith('user_mood: message:b ')).toBe(true)
  expect(readMoodWake(host, db, 32)).toBeNull()
})
