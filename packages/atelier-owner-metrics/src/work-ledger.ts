
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'

export function createWorkLedger(host: OwnerMetricsHost, modules: {  }) {
const { getDb } = host["__db"]
const { runCodex } = host["__codex"]
const { helperCallDir } = host["__helper_call"]
const { smallDecision } = host["__model_resolver"]
const { runSmallTask } = host["__helper_route"]
const { REWORK_VISIT_SQL } = host["__work_rework"]
const { lastJsonValue } = host["___shared_model_json"]


/**
 * The work ledger: one row per task, scored once from its title and notes,
 * credited when the task is delivered and discounted by rework. It is a
 * reconciler over `tasks` run on the owners sweep, not a hook at the places
 * that write a task's status.
 */

interface WorkAssessment { dimensions: { effort: number; uncertainty: number; scope: number; verification: number }; reason: string; model: string }


const WORK_LEDGER_PROMPT = 'Assess the work a task needs on four dimensions, each an integer 0–2: effort = amount of work; uncertainty = unknowns/research; scope = affected systems/people; verification = cost of proving it works. Judge the task as written, not how it went. Return exactly one JSON object: {"dimensions":{"effort":0,"uncertainty":0,"scope":0,"verification":0},"reason":"one short sentence"}.'


const DIMENSIONS = ['effort', 'uncertainty', 'scope', 'verification'] as const

const MAX_ATTEMPTS = 5

const BATCH = 2

const BACKOFF_MS = 10 * 60_000

const TEXT_LIMIT = 2000

const ASSESS_TIMEOUT_MS = 180_000


const clamp = (n: number) => Math.max(0, Math.min(2, Math.round(n)))


function pointsOf(a: WorkAssessment): number {
  return 1 + DIMENSIONS.reduce((sum, key) => sum + clamp(a.dimensions[key]), 0)
}


function creditOf(points: number, reworkRounds: number, reopens: number): number {
  return points / (1 + 0.5 * (reworkRounds + reopens))
}


function parseWorkAssessment(text: string, model = smallDecision('intake').model!): WorkAssessment | null {
  const value = lastJsonValue(text, '{')
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>).dimensions : null
  if (!raw || typeof raw !== 'object') return null
  const dims = raw as Record<string, unknown>
  if (!DIMENSIONS.every(key => typeof dims[key] === 'number' && Number.isFinite(dims[key]))) return null
  const reason = (value as Record<string, unknown>).reason
  return {
    dimensions: { effort: clamp(dims.effort as number), uncertainty: clamp(dims.uncertainty as number), scope: clamp(dims.scope as number), verification: clamp(dims.verification as number) },
    reason: typeof reason === 'string' ? reason.trim().slice(0, 500) : '',
    model
  }
}


/** Rework rounds of a task: its visits that are rework (`REWORK_VISIT_SQL`). */
function reworkRoundsOf(taskId: string): number {
  const row = getDb().$client.prepare(`SELECT COUNT(*) AS n FROM task_node_visits v WHERE v.task_id = ? AND ${REWORK_VISIT_SQL}`).get(taskId) as { n: number }
  return row.n
}


type Assess = (taskText: string) => Promise<WorkAssessment>


/** The task's project, whose account rule picks the helper account (core's legacy-account-scope taskProjectId). */
function taskProjectId(taskId: string): string | null {
  const task = getDb().$client.prepare('SELECT project_id AS projectId FROM tasks WHERE id = ?').get(taskId) as { projectId: string | null } | undefined
  return task?.projectId ?? null
}

async function assessWithCodex(taskId: string, taskText: string): Promise<WorkAssessment> {
  const result = await runSmallTask('intake', {
    usage: { purpose: 'work-ledger', sourceId: taskId },
    projectId: taskProjectId(taskId),
    prompt: `${WORK_LEDGER_PROMPT}\n\nTask:\n${taskText}`,
    cwd: helperCallDir(),
    textOnly: true,
    includeMcp: false,
    readOnly: true,
    // A hung call would hold the single-flight slot and stop all scoring.
    timeoutMs: ASSESS_TIMEOUT_MS
  })
  const parsed = parseWorkAssessment(result.reply, result.model)
  if (!parsed) throw new Error('work ledger: assessment reply was not valid JSON')
  return parsed
}


function ensureUnits(now: number): void {
  const db = getDb().$client
  const meta = db.prepare("SELECT value FROM efficiency_meta WHERE key='installed_at'").get() as { value: string } | undefined
  const installedAt = meta ? Number(meta.value) : now
  db.prepare(`INSERT OR IGNORE INTO work_units (task_id, origin, status, created_at, updated_at)
    SELECT id, CASE WHEN created_at < ? THEN 'backfill' ELSE 'live' END, 'open', ?, ? FROM tasks`).run(installedAt, now, now)
}


interface Joined { taskId: string; points: number; reopens: number; completedAt: number | null }


function applyCredits(now: number): void {
  const db = getDb().$client
  const select = (where: string) => db.prepare(`SELECT w.task_id AS taskId, w.points, w.reopens, t.completed_at AS completedAt
    FROM work_units w JOIN tasks t ON t.id = w.task_id WHERE ${where}`).all() as Joined[]
  const credit = (row: Joined, reopens: number) => {
    const rework = reworkRoundsOf(row.taskId)
    db.prepare(`UPDATE work_units SET status='credited', credited_points=?, credited_at=?, completed_at_seen=?, rework_rounds=?, reopens=?, updated_at=? WHERE task_id=?`)
      .run(creditOf(row.points, rework, reopens), row.completedAt ?? now, row.completedAt, rework, reopens, now, row.taskId)
  }
  db.transaction(() => {
    // Canceled work earns nothing; it needs no score for that.
    for (const row of select("t.status = 'canceled' AND w.status <> 'canceled'")) {
      db.prepare("UPDATE work_units SET status='canceled', credited_points=0, credited_at=?, updated_at=? WHERE task_id=?").run(row.completedAt ?? now, now, row.taskId)
    }
    for (const row of select("t.status <> 'canceled' AND w.status = 'canceled'")) {
      db.prepare("UPDATE work_units SET status='open', credited_points=NULL, credited_at=NULL, updated_at=? WHERE task_id=?").run(now, row.taskId)
    }
    // A credited task that left done, or was completed again, was reopened.
    for (const row of select("w.status = 'credited' AND w.points IS NOT NULL AND (t.status <> 'done' OR t.completed_at IS NOT w.completed_at_seen)")) {
      const status = (db.prepare('SELECT status FROM tasks WHERE id=?').get(row.taskId) as { status: string }).status
      if (status === 'done') credit(row, row.reopens + 1)
      else db.prepare("UPDATE work_units SET status='open', credited_points=NULL, credited_at=NULL, reopens=?, updated_at=? WHERE task_id=?").run(row.reopens + 1, now, row.taskId)
    }
    for (const row of select("w.status = 'open' AND w.points IS NOT NULL AND t.status = 'done'")) credit(row, row.reopens)
  })()
}


let assessing: Promise<void> | null = null


async function assessBatch(now: number, assess: Assess | undefined): Promise<void> {
  const db = getDb().$client
  const rows = db.prepare(`SELECT w.task_id AS taskId, w.assess_attempts AS attempts, t.title, t.notes
    FROM work_units w JOIN tasks t ON t.id = w.task_id
    WHERE w.points IS NULL AND w.status <> 'canceled' AND w.assess_attempts < ? AND (w.next_assess_at IS NULL OR w.next_assess_at <= ?)
    ORDER BY t.created_at DESC LIMIT ?`).all(MAX_ATTEMPTS, now, BATCH) as Array<{ taskId: string; attempts: number; title: string; notes: string | null }>
  for (const row of rows) {
    const text = `${row.title}\n\n${(row.notes ?? '').slice(0, TEXT_LIMIT)}`
    try {
      const a = await (assess ? assess(text) : assessWithCodex(row.taskId, text))
      if (!host.isCurrent()) return
      // The score is frozen on first success.
      db.prepare('UPDATE work_units SET points=?, assessment=?, assessed_at=?, updated_at=? WHERE task_id=? AND points IS NULL')
        .run(pointsOf(a), JSON.stringify({...a,policyIdentity:host.policyIdentity}), now, now, row.taskId)
    } catch (error) {
      if (!host.isCurrent()) return
      const attempts = row.attempts + 1
      db.prepare('UPDATE work_units SET assess_attempts=?, next_assess_at=?, updated_at=? WHERE task_id=?')
        .run(attempts, now + BACKOFF_MS * attempts, now, row.taskId)
      console.error(`[work-ledger] assessing ${row.taskId} failed:`, error instanceof Error ? error.message : error)
    }
  }
  // A task delivered before it was scored is credited as soon as it is.
  if (rows.length) applyCredits(now)
}


/**
 * One ledger pass: add rows for new tasks, settle credits, and start scoring
 * up to two unscored tasks in the background (single-flight). Resolves
 * without waiting for the scoring.
 */
async function reconcileWorkLedger(now: number, deps: { assess?: Assess } = {}): Promise<void> {
  ensureUnits(now)
  applyCredits(now)
  if (assessing) return
  const release=host.tryBegin(getDb().$client,'work-ledger');if(!release)return
  assessing = assessBatch(now, deps.assess)
    .catch(error => console.error('[work-ledger] assessment failed:', error))
    .finally(() => { assessing = null; release() })
}
return { WORK_LEDGER_PROMPT, pointsOf, creditOf, parseWorkAssessment, reworkRoundsOf, reconcileWorkLedger }
}
