import type { RoutineDatabase, RoutineHost } from './host'
import type { Routine, RoutineDraft, RoutineStatus } from './contracts/routines'
import type { StoredRun } from './routine-rules'

/** DB-only routine persistence. Nothing here broadcasts. */

interface RoutineRow { id: string; title: string; status: RoutineStatus; body_json: string; source_chat_id: string | null; author: string; created_at: number; updated_at: number }
type Body = Omit<RoutineDraft, 'title' | 'status' | 'sourceChatId'>

/** The author column only ever held the user's former name or `agent`, so anything but `agent` reads as the user. */
const storedAuthor = (author: string): Routine['author'] => author === 'agent' ? 'agent' : 'user'

function toRoutine(row: RoutineRow): Routine {
  const body = JSON.parse(row.body_json) as Body
  return {
    id: row.id, title: row.title, status: row.status, repeat: body.repeat, startMinute: body.startMinute, startDate: body.startDate,
    rules: body.rules, steps: body.steps, progression: body.progression, remind: body.remind,
    sourceChatId: row.source_chat_id, author: storedAuthor(row.author), createdAt: row.created_at, updatedAt: row.updated_at
  }
}

interface RunRow { date: string; checked_json: string; step_done_at_json: string; skipped_json: string; started_at: number | null; finished_at: number | null; energy: number | null }
const toRun = (row: RunRow): StoredRun => ({
  checked: JSON.parse(row.checked_json), stepDoneAt: JSON.parse(row.step_done_at_json), skipped: JSON.parse(row.skipped_json),
  startedAt: row.started_at, finishedAt: row.finished_at, energy: row.energy
})

/** Additive and idempotent: authors stored under the user's former name become `user`; returns the rows moved. */
export function migrateRoutineAuthors(db: RoutineDatabase): number {
  return Number(db.prepare('UPDATE routines SET author = ? WHERE author <> ? AND author <> ?').run('user', 'user', 'agent').changes)
}

export function createRoutineStore(db: RoutineHost['database']) {
  function readRoutine(id: string): Routine | null {
    const row = db().prepare('SELECT * FROM routines WHERE id = ?').get(id) as RoutineRow | undefined
    return row ? toRoutine(row) : null
  }

  function listRoutines(filter: { status?: RoutineStatus; chatId?: string } = {}): Routine[] {
    const rows = db().prepare(`SELECT * FROM routines WHERE (? IS NULL OR status = ?) AND (? IS NULL OR source_chat_id = ?) ORDER BY created_at, id`)
      .all(filter.status ?? null, filter.status ?? null, filter.chatId ?? null, filter.chatId ?? null) as RoutineRow[]
    return rows.map(toRoutine)
  }

  /** Inserts or replaces a routine; `createdAt` and `author` of an existing one stay unless given. */
  function writeRoutine(routine: Routine): Routine {
    const { id, title, status, sourceChatId, author, createdAt, updatedAt, ...rest } = routine
    const body: Body = { repeat: rest.repeat, startMinute: rest.startMinute, startDate: rest.startDate, rules: rest.rules, steps: rest.steps, progression: rest.progression, remind: rest.remind }
    db().prepare(`INSERT INTO routines (id, title, status, body_json, source_chat_id, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, status = excluded.status, body_json = excluded.body_json,
        source_chat_id = excluded.source_chat_id, author = excluded.author, updated_at = excluded.updated_at`)
      .run(id, title, status, JSON.stringify(body), sourceChatId, author, createdAt, updatedAt)
    return readRoutine(id)!
  }

  function setRoutineStatus(id: string, status: RoutineStatus, now: number): Routine | null {
    db().prepare('UPDATE routines SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id)
    return readRoutine(id)
  }

  function readRun(routineId: string, date: string): StoredRun | null {
    const row = db().prepare('SELECT * FROM routine_runs WHERE routine_id = ? AND date = ?').get(routineId, date) as RunRow | undefined
    return row ? toRun(row) : null
  }

  /** Runs of a routine on or before `date`, newest first, at most `limit`. */
  function listRuns(routineId: string, through: string, limit: number): Map<string, StoredRun> {
    const rows = db().prepare('SELECT * FROM routine_runs WHERE routine_id = ? AND date <= ? ORDER BY date DESC LIMIT ?').all(routineId, through, limit) as RunRow[]
    return new Map(rows.map(row => [row.date, toRun(row)]))
  }

  function writeRun(routineId: string, date: string, run: StoredRun, now: number): void {
    const values = [JSON.stringify(run.checked), JSON.stringify(run.stepDoneAt), JSON.stringify(run.skipped), run.startedAt, run.finishedAt, run.energy, now]
    db().prepare(`INSERT INTO routine_runs (routine_id, date, checked_json, step_done_at_json, skipped_json, started_at, finished_at, energy, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(routine_id, date) DO UPDATE SET checked_json = excluded.checked_json, step_done_at_json = excluded.step_done_at_json,
        skipped_json = excluded.skipped_json, started_at = excluded.started_at, finished_at = excluded.finished_at, energy = excluded.energy, updated_at = excluded.updated_at`)
      .run(routineId, date, ...values)
  }

  /** Claims the desktop reminder of a routine on a date; false when it was already sent. */
  function claimDesktopReminder(routineId: string, date: string, now: number): boolean {
    return db().prepare('INSERT OR IGNORE INTO routine_reminders (routine_id, date, desktop_sent_at) VALUES (?, ?, ?)').run(routineId, date, now).changes > 0
  }

  return { readRoutine, listRoutines, writeRoutine, setRoutineStatus, readRun, listRuns, writeRun, claimDesktopReminder }
}
