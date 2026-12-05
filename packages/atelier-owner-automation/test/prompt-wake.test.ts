import {afterEach,beforeEach,describe,expect,it} from 'vitest'
import type Database from 'better-sqlite3'
import {migratedMemoryDb} from '@atelier-test/migrated-db'
import {latestPromptScoreRun} from '@atelier-main/prompt-score-store'
import {promptScoreWakeReason} from '../src/prompt-wake'
const taipei = (hhmm: string, day = '2026-11-13') => new Date(`${day}T${hhmm}:00+08:00`).getTime()
let db: Database.Database
beforeEach(() => { db = migratedMemoryDb() })
afterEach(() => db.close())

describe('prompt wake policy',()=>{
  const insert = (id: string, finishedAt: number, scores: Record<string, number>, rulesLost = 0) =>
    db.prepare("INSERT INTO prompt_score_runs (id, trigger, scorer_version, date, scores_json, findings_json, rules_lost, started_at, finished_at) VALUES (?, 'daily', 'prompt-scorer-v1', '2026-11-13', ?, '[]', ?, ?, ?)")
      .run(id, JSON.stringify(scores), rulesLost, finishedAt, finishedAt)
  const full = (score: number, over: Record<string, number> = {}) => ({ duplication: 90, contradiction: 90, length: 90, clarity: 90, layering: 90, score, ...over })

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
