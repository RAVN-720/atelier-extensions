import { instructionWriteReason } from '../src/instruction-policy'
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CalibrationResult, PromptScoreHost, PromptScoreRun, PromptScoreWrite } from '../src/contracts'
import type { Corpus } from '../src/prompt-corpus'
import type { PointerChecks } from '../src/prompt-scorer'

type Db = Database.Database
const enabled = () => process.env.ATELIER_PROMPT_SCORE !== 'off'

/** Avoid native serialize's external ArrayBuffer, which Electron's V8 sandbox rejects. */
export function snapshotMemoryDb(db: Db): Buffer {
  const directory = mkdtempSync(join(tmpdir(), 'atelier-prompt-score-snapshot-'))
  try {
    const path = join(directory, 'snapshot.sqlite')
    db.prepare('VACUUM INTO ?').run(path)
    return readFileSync(path)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export function migratedMemoryDb(): Db {
  const db = new Database(':memory:')
  db.exec(`CREATE TABLE owner_state (id TEXT PRIMARY KEY, body TEXT NOT NULL);

    CREATE TABLE IF NOT EXISTS prompt_score_runs (
      id TEXT PRIMARY KEY, trigger TEXT NOT NULL, scorer_version TEXT NOT NULL, date TEXT NOT NULL,
      scores_json TEXT NOT NULL, findings_json TEXT NOT NULL, units_json TEXT, global_hashes_json TEXT NOT NULL DEFAULT '{}',
      rules_lost INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prompt_score_runs_finished ON prompt_score_runs(finished_at);
    CREATE INDEX IF NOT EXISTS idx_prompt_score_runs_date ON prompt_score_runs(date, finished_at);
    CREATE TABLE IF NOT EXISTS prompt_judgements (
      question_kind TEXT NOT NULL, key_hash TEXT NOT NULL, verdict TEXT NOT NULL, scorer_version TEXT NOT NULL, judged_at INTEGER NOT NULL,
      PRIMARY KEY (question_kind, key_hash, scorer_version)
    );
  `)
  return db
}

function readState<T>(db: Db, id: string): T | null {
  const row = db.prepare('SELECT body FROM owner_state WHERE id=?').get(id) as { body: string } | undefined
  return row ? JSON.parse(row.body) : null
}

function writeState(db: Db, id: string, body: unknown): void {
  db.prepare('INSERT INTO owner_state (id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(id, JSON.stringify(body))
}

export const latestCalibration = (db: Db) => readState<CalibrationResult>(db, 'prompt-score:calibration')

interface Row {
  id: string; trigger: string; scorer_version: string; date: string; scores_json: string; findings_json: string; global_hashes_json: string
  rules_lost: number; partial: number; requests: number; started_at: number; finished_at: number
}
const COLUMNS = 'id, trigger, scorer_version, date, scores_json, findings_json, global_hashes_json, rules_lost, partial, requests, started_at, finished_at'
const toRun = (row: Row, withFindings = true): PromptScoreRun => ({
  id: row.id, trigger: row.trigger, scorerVersion: row.scorer_version, date: row.date,
  scores: JSON.parse(row.scores_json), findings: withFindings ? JSON.parse(row.findings_json) : [], globalHashes: JSON.parse(row.global_hashes_json),
  rulesLost: row.rules_lost, partial: !!row.partial, requests: row.requests, startedAt: row.started_at, finishedAt: row.finished_at
})

export function latestPromptScoreRun(db: Database.Database, before = Number.MAX_SAFE_INTEGER): PromptScoreRun | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM prompt_score_runs WHERE finished_at<? ORDER BY finished_at DESC, rowid DESC LIMIT 1`).get(before) as Row | undefined
  return row ? toRun(row) : null
}
export function getPromptScoreRun(db: Database.Database, id: string): PromptScoreRun | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM prompt_score_runs WHERE id=?`).get(id) as Row | undefined
  return row ? toRun(row) : null
}
/** Each trigger reason and the time its latest change was seen; a reason is due once it is DEBOUNCE_MS old. */
export const PROMPT_SCORE_PENDING_KEY = 'prompt-score:pending'
export type PendingTriggers = Record<string, number>

export function markPromptScorePending(db: Database.Database, reason: string, at: number): void {
  const row = db.prepare('SELECT body FROM owner_state WHERE id=?').get(PROMPT_SCORE_PENDING_KEY) as { body: string } | undefined
  const pending: PendingTriggers = row ? JSON.parse(row.body) : {}
  pending[reason] = Math.max(pending[reason] ?? 0, at)
  db.prepare('INSERT INTO owner_state (id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(PROMPT_SCORE_PENDING_KEY, JSON.stringify(pending))
}

export function notePromptInstructionWrite(db: Database.Database, path: string, input: unknown, now = Date.now()): boolean {
  if (!enabled()) return false
  const reason = instructionWriteReason(path, input)
  if (!reason) return false
  markPromptScorePending(db, reason, now)
  return true
}

function writeScoreRun(db: Db, run: PromptScoreWrite): void {
  db.transaction(() => {
    db.prepare(`INSERT INTO prompt_score_runs (id, trigger, scorer_version, date, scores_json, findings_json, units_json, global_hashes_json, rules_lost, partial, requests, started_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      run.id, run.trigger, run.scorerVersion, run.date, JSON.stringify(run.scores), JSON.stringify(run.findings),
      run.unitsJson, JSON.stringify(run.globalHashes), run.rulesLost, run.partial ? 1 : 0, run.requests, run.startedAt, run.finishedAt
    )
    db.prepare(`UPDATE prompt_score_runs SET units_json=NULL WHERE units_json IS NOT NULL AND id NOT IN
      (SELECT id FROM prompt_score_runs ORDER BY finished_at DESC, rowid DESC LIMIT ?)`).run(run.keepUnitsRuns)
  })()
}

export function fixtureHost(database: () => Db, fixtures: {
  corpus(db: Db): Promise<Corpus>; pointers: PointerChecks; quotaBlocked(): boolean
}): PromptScoreHost<Db> {
  return {
    database,
    ownerTimeZone: 'Asia/Singapore',
    ownerDateOf: now => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore' }).format(now),
    enabled,
    defaultDecide: () => null,
    decide: async () => { throw new Error('No default judge in this fixture') },
    confirmAllowed: () => process.env.ATELIER_PROMPT_CONFIRM !== 'off' && !fixtures.quotaBlocked(),
    confirm: async () => { throw new Error('No default confirmation in this fixture') },
    corpus: fixtures.corpus,
    pointers: async () => fixtures.pointers,
    readState,
    writeState,
    getRun: getPromptScoreRun,
    latestRun: latestPromptScoreRun,
    previousUnits(db: Db, runId: string) {
      const row = db.prepare('SELECT units_json FROM prompt_score_runs WHERE id=?').get(runId) as { units_json: string | null } | undefined
      return row?.units_json ?? null
    },
    ranDaily: (db: Db, day: string) => !!db.prepare("SELECT 1 FROM prompt_score_runs WHERE date=? AND (',' || trigger || ',') LIKE '%,daily,%'").get(day),
    writeRun: writeScoreRun,
    getVerdict(db: Db, kind: string, key: string, version: string) {
      const row = db.prepare('SELECT verdict FROM prompt_judgements WHERE question_kind=? AND key_hash=? AND scorer_version=?').get(kind, key, version) as { verdict: string } | undefined
      return row?.verdict
    },
    putVerdict(db: Db, kind: string, key: string, version: string, verdict: string, at: number) {
      db.prepare('INSERT OR REPLACE INTO prompt_judgements (question_kind, key_hash, verdict, scorer_version, judged_at) VALUES (?, ?, ?, ?, ?)').run(kind, key, verdict, version, at)
    },
    enqueue: markPromptScorePending,
    pendingKey: PROMPT_SCORE_PENDING_KEY,
    bundleCommit: () => null,
    sourceRepo: async () => null,
    touchesCorpus: path => path === 'src/main/agent-instructions.ts'
  }
}
