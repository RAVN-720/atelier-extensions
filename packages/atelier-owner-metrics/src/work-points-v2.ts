import { intakePolicy, ledgerPages, ledgerPlan, createSettlement, createEvidence, deliveryRows, pointsPolicy } from './owner-kpi'
import type Database from 'better-sqlite3'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { OwnerMetricsHost } from '@atelier-main/owner-metrics-host'
import type { OwnerMetricsEnv } from './index'

export function createWorkPointsV2(host: OwnerMetricsHost, modules: {  }, env: OwnerMetricsEnv) {
const { getDb } = host["__db"]
const { runCodex } = host["__codex"]
const { helperCallDir } = host["__helper_call"]
const { smallDecision } = host["__model_resolver"]
const { runSmallTask } = host["__helper_route"]
const { OWNER_TASK_IDS_SQL } = host["__system_conversations"]
const { lastJsonValue } = host["___shared_model_json"]


/**
 * Work points v2: one row per delivered task, judged once after delivery from
 * what actually shipped (diff, tests, verification, release evidence) against
 * versioned anchors on a Fibonacci scale. Only live work is credited: a code
 * task once its release tail succeeded or git shows its commit on the default
 * branch, any other task once it is done. Credit is attributed again on every
 * settle (attributeWorkPoints), so a reopen or cancel moves it. The
 * v1 ledger keeps its intake estimate for routing; v2 stores
 * that estimate beside the judgment. A reconciler on the owners sweep.
 * Docs: docs/efficiency.md, docs/atelier-owner.md.
 */

const FIBONACCI = Array.from({ length: 8 }, (_, i) => pointsPolicy().point_scale(i))


interface WorkPointAnchor { readonly points: number; readonly taskId: string; readonly title: string; readonly evidence: string }
interface WorkPointAnchors { readonly version: string; readonly anchors: ReadonlyArray<WorkPointAnchor> }

/** Delivered tasks the judge compares with. Changing them is a new version. A host supplies its own
 * through its profile (`workPointAnchors`); these examples apply when it supplies none. */
const DEFAULT_WORK_POINT_ANCHORS: WorkPointAnchors = {
  version: 'anchors-example-1',
  anchors: [
    { points: 1, taskId: 'example-anchor-1', title: 'README: fix a wrong command in the setup section',
      evidence: 'copy fix: one line of docs reworded, no behavior change and nothing to verify beyond reading it (1 file, +1/-1)' },
    { points: 8, taskId: 'example-anchor-8', title: 'Example project: run database migrations after merge (new workflow stage)',
      evidence: 'one bounded capability in one product: a new stage in the project workflow running an idempotent migration script (with ~40 tests against a local database), plus a small change in the existing workflow engine so the stage fits its deploy checks; the diff is large mostly because of tests (15 files, ~1.6k lines, ~60% tests); two design review rounds and a read-only dry run' },
    { points: 21, taskId: 'example-anchor-21', title: 'Task monitors: subscribe to task states and background scripts, wake the chosen session',
      evidence: 'a new subsystem other features build on: a new monitor service with its own schema, contracts, API handlers, server wiring and runtime changes, cutting across storage, API and runtime (11 files, ~800 lines incl. 200 lines of tests), verified running on the released build. A smaller diff than the 8 anchor, but far wider scope and risk' }
  ]
}

const isAnchor = (value: unknown): value is WorkPointAnchor => {
  const a = value as Record<string, unknown> | null
  return !!a && typeof a === 'object' && (FIBONACCI as readonly number[]).includes(a.points as number)
    && typeof a.taskId === 'string' && typeof a.title === 'string' && !!a.title && typeof a.evidence === 'string' && !!a.evidence
}

/** The profile's anchors when they are complete, else the examples. Read on each use. */
function workPointAnchors(): WorkPointAnchors {
  const value = env.profile().workPointAnchors as Partial<WorkPointAnchors> | undefined
  return value && typeof value.version === 'string' && value.version && Array.isArray(value.anchors) && value.anchors.length && value.anchors.every(isAnchor)
    ? { version: value.version, anchors: value.anchors } : DEFAULT_WORK_POINT_ANCHORS
}

const workPointsVersion = () => `v2/${workPointAnchors().version}/${host.policyIdentity}`


const WORK_POINT_RULES = {
  /** Tasks delivered this long before v2 was installed are backfilled. */
  backfillMs: pointsPolicy().point_rule(0),
  batch: pointsPolicy().point_rule(1), maxAttempts: pointsPolicy().point_rule(2), backoffMs: pointsPolicy().point_rule(3), timeoutMs: pointsPolicy().point_rule(4),
  /** Re-judge this many credited tasks once a day; the drift is reported, never applied. */
  checksPerDay: pointsPolicy().point_rule(5), checkEveryMs: pointsPolicy().point_rule(6), driftWindowMs: pointsPolicy().point_rule(7),
  /** After maxAttempts the row is `failed` (shown on the KPI view) and tried again this often. */
  failedRetryMs: pointsPolicy().point_rule(8),
  /** An unverified code task is looked up on its default branch this often, for this long after it was done. */
  mainlineEveryMs: pointsPolicy().point_rule(9), mainlineWindowMs: pointsPolicy().point_rule(10), mainlineBatch: pointsPolicy().point_rule(11)
} as const


const evidenceLimit = pointsPolicy().evidence_limit
// Exact tags for stage_evidence. Do not pass task or stage bodies to Wasm.
const stageTags = ['deployed', 'deployed_needs_uat', 'merged_no_deployment', 'merged_no_deployment_needs_uat', 'merged', 'merged_needs_uat']



type WorkPointState = 'pending' | 'failed' | 'credited' | 'covered' | 'unverified' | 'waiting' | 'excluded'

type WorkOrigin = 'user' | 'owner' | 'atelier'


const workPointsPrompt = () => `Judge how much work a delivered task actually took, from its evidence, on the Fibonacci scale ${FIBONACCI.join(', ')}. Compare with these anchors, real delivered tasks:
${workPointAnchors().anchors.map(a => `- ${a.points}: "${a.title}": ${a.evidence}`).join('\n')}
Size is scope and risk, not line count: how many layers or systems the change cuts across, whether it adds a capability other work builds on, and how hard it was to get right and verify. Use the diff to see that scope; its line count is secondary, and tests, generated fixtures, snapshots and lockfiles add little. Design reviews, rework rounds and long stage write-ups do not make the work bigger. Judge what was delivered, not what was asked or how long it took. Judge the whole delivery, including the work of any child tasks it carries: their own points are subtracted afterwards, so do not shrink the size for them. Return exactly one JSON object: {"points":5,"anchor":8,"reason":"one short sentence"} where anchor is the nearest anchor's points.`


interface DiffEvidence { files: number; insertions: number; deletions: number; testFiles: number; areas: string[]; commits: string[] }

interface WorkEvidence {
  title: string
  request: string
  kind: 'code' | 'delivered'
  diff: DiffEvidence | null
  stages: Array<{ name: string; summary: string }>
  tests: string[]
  verification: string | null
  closure: string | null
  children: Array<{ title: string; status: string; points: number | null }>
}

interface WorkJudgment { points: number; anchor: number | null; reason: string; model: string }


type Judge = (prompt: string, taskId: string) => Promise<WorkJudgment>

/** Raw `git log --numstat --format=@%H` output, or null when no checkout resolves the range. */
type Diff = (repos: string[], base: string, head: string) => Promise<string | null>

/** Whether a commit is on the default branch of any of the checkouts. */
type OnMain = (repos: string[], sha: string) => Promise<boolean>

interface WorkPointDeps { judge?: Judge; diff?: Diff; onMain?: OnMain }


/** Nearest scale point on a log scale: 4 snaps to 3 or 5, 30 to 34. */
function pointRank(value: number): number {
  const v = Math.max(1, value), low = pointsPolicy().point_lower(v)
  const high = FIBONACCI[low + 1]
  return high && Math.abs(Math.log(high / v)) < Math.abs(Math.log(FIBONACCI[low] / v)) ? low + 1 : low
}
const snapPoints = (value: number) => FIBONACCI[pointRank(value)]

function parseWorkJudgment(text: string, model = smallDecision('points').model!): WorkJudgment | null {
  const value = lastJsonValue(text, '{')
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.points !== 'number' || !Number.isFinite(raw.points)) return null
  return {
    points: snapPoints(raw.points),
    anchor: typeof raw.anchor === 'number' && Number.isFinite(raw.anchor) ? snapPoints(raw.anchor) : null,
    reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 500) : '',
    model
  }
}


/** Scale steps between two point values (5 vs 8 is one step). */
const pointSteps = (a: number, b: number) => Math.abs(pointRank(a) - pointRank(b))


interface StageRow { name: string | null; role: string | null; status: string; output: string | null; completedAt: number | null }

interface Live { kind: 'release' | 'delivered'; at: number; key: string; base: string | null; head: string | null; repos: string[]; onMain?: boolean }


const str = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null

function parse(output: string | null): Record<string, unknown> {
  try { const value: unknown = JSON.parse(output ?? 'null'); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} } catch { return {} }
}


type Delivery = { id: string; completed_at: number | null; directory: string | null }
type Highlights = Pick<WorkEvidence, 'stages' | 'tests' | 'verification'>

function highlight(notes: Highlights, name: string | null, out: Record<string, unknown>) {
  const summary = clip(out.summary ?? out.reason ?? out.decision ?? out.condition, 0)
  if (summary) {
    notes.stages.push({ name: name ?? 'stage', summary })
    if (notes.stages.length > evidenceLimit(3)) notes.stages.shift()
  }
  if (Array.isArray(out.tests)) for (const test of out.tests) {
    const text = clip(typeof test === 'string' ? test : JSON.stringify(test), 1)
    if (text) {
      notes.tests.push(text)
      if (notes.tests.length > evidenceLimit(4)) notes.tests.shift()
    }
  }
  const v = out.deploymentVerification
  if (v) notes.verification = clip(typeof v === 'string' ? v : JSON.stringify(v), 0)
}

/** Keep only repository names, the current delivery and (when judging) the prompt tail.
 * Close the synchronous iterator before callers run git or write to the database. */
function codeDelivery(db: Database.Database, task: Delivery, notes?: Highlights) {
  const rows = db.prepare(deliveryRows()).iterate(Number(!!notes), task.id) as Iterable<StageRow>
  const paths = new Set<string>(), worktrees = new Set<string>()
  const policy = pointsPolicy()
  let state = 0, latest = NaN, head: string | null = null, base: string | null = null
  for (const row of rows) {
    const out = parse(row.output)
    if (notes && row.status === 'done') highlight(notes, row.name, out)
    const path = str(out.repositoryPath)
    if (path) paths.add(path)
    const commit = str(out.commitSha)
    const sha = commit ?? str(out.mergedCommitSha) ?? str(out.pushedCommitSha)
    const from = commit && str(out.baseSha)
    if (from) {
      base ??= from
      const worktree = str(out.worktreePath)
      if (worktree) worktrees.add(worktree)
    }
    const flags = policy.stage_evidence(stageTags.indexOf(str(out.condition) ?? ''), stageTags.indexOf(str(out.decision) ?? ''))
    state = policy.delivery_stage(state, !!sha, !!from, sha !== head, !!row.role?.endsWith('deployment'),
      row.status === 'done' && row.completedAt !== null, !!(flags & 1), !!(flags & 2))
    if (state & 16) { head = sha; latest = NaN } // new delivery
    if (state & 32) latest = Number.isNaN(latest) ? row.completedAt! : Math.max(latest, row.completedAt!)
  }
  if (!head) return null
  for (const path of worktrees) paths.add(path)
  if (task.directory) paths.add(task.directory)
  return { head, base, repos: [...paths], state, latest }
}

function liveEvidence(db: Database.Database, task: Delivery, mainline: string | null = null, notes?: Highlights): Live | null {
  const code = codeDelivery(db, task, notes)
  if (!code) return task.completed_at === null ? null : { kind: 'delivered', at: task.completed_at, key: `delivered:${task.completed_at}`, base: null, head: null, repos: [] }
  const policy = pointsPolicy()
  const verified = policy.delivery_time(code.state, code.latest, false, NaN)
  const onMain = Number.isNaN(verified)
  const at = onMain ? policy.delivery_time(code.state, code.latest, mainline === code.head, task.completed_at ?? NaN) : verified
  return Number.isNaN(at) ? null : { kind: 'release', key: `code:${code.head}`, base: code.base, head: code.head,
    repos: code.repos, at, ...(onMain ? { onMain: true } : {}) }
}

const DEFAULT_BRANCHES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']

/** `git merge-base --is-ancestor` against the first default-branch ref each checkout has. No fetch: a later pass sees later fetches. */
async function gitOnMain(repos: string[], sha: string): Promise<boolean> {
  const git = (repo: string, args: string[]) => new Promise<boolean>(resolve => execFile('git', ['-C', repo, ...args],
    { timeout: 15_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, error => resolve(!error)))
  for (const repo of repos.filter(path => existsSync(path))) {
    for (const ref of DEFAULT_BRANCHES) {
      if (!await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) continue
      if (await git(repo, ['merge-base', '--is-ancestor', sha, ref])) return true
      break
    }
  }
  return false
}


/**
 * Look up recently done, unverified code tasks on their default branch, a few
 * at a time and again every six hours, and record the commit once it is
 * there. Returns whether any row was verified (the caller settles it).
 */
async function checkMainline(db: Database.Database, now: number, onMain: OnMain): Promise<boolean> {
  const rows = db.prepare(`SELECT t.id, t.completed_at, p.directory FROM work_points_v2 w JOIN tasks t ON t.id = w.task_id LEFT JOIN projects p ON p.id = t.project_id
    WHERE w.state = 'unverified' AND w.mainline_sha IS NULL AND t.completed_at >= ? AND (w.mainline_checked_at IS NULL OR w.mainline_checked_at <= ?)
    ORDER BY w.mainline_checked_at IS NOT NULL, w.mainline_checked_at LIMIT ?`)
    .all(now - WORK_POINT_RULES.mainlineWindowMs, now - WORK_POINT_RULES.mainlineEveryMs, WORK_POINT_RULES.mainlineBatch) as Delivery[]
  let found = false
  for (const task of rows) {
    const code = codeDelivery(db, task)
    const sha = code && await onMain(code.repos, code.head) ? code.head : null
    if (!host.isCurrent()) return found
    // Mark the row changed so the next settle picks it up.
    db.prepare('UPDATE work_points_v2 SET mainline_sha=?, mainline_checked_at=?, updated_at=CASE WHEN ? IS NULL THEN updated_at ELSE 0 END WHERE task_id=?').run(sha, now, sha, task.id)
    found ||= sha !== null
  }
  return found
}


const ORIGIN_SQL = `CASE WHEN t.id IN (SELECT task_id FROM (${OWNER_TASK_IDS_SQL})) THEN 'owner'
  WHEN t.child_kind = 'follow_up' OR t.id IN (SELECT created_task_id FROM task_follow_up_links) THEN 'atelier' ELSE 'user' END`


interface TaskRow {
  id: string; status: string; created_at: number; completed_at: number | null; project_id: string | null; parent_task_id: string | null
  complexity: string | null; directory: string | null; v1: number | null; judged_key: string | null; points: number | null; state: WorkPointState | null
  evidence_key: string | null; mainline_sha: string | null
}


function installedAt(db: Database.Database, now: number): number {
  db.prepare("INSERT OR IGNORE INTO efficiency_meta (key, value) VALUES ('work_points_v2_installed_at', ?)").run(String(now))
  return Number((db.prepare("SELECT value FROM efficiency_meta WHERE key='work_points_v2_installed_at'").get() as { value: string }).value)
}


/**
 * Settle every row whose task changed since its row did: new done tasks get
 * a row (backfilled for 28 days before install), a reopened or deleted task
 * stops counting, and a task delivered again with a different commit is judged
 * again. Credit is then attributed again across all rows.
 */
function syncWorkPoints(db: Database.Database, now: number): void {
  const horizon = installedAt(db, now) - WORK_POINT_RULES.backfillMs
  // Writes change eligibility. Finish the compact identity snapshot first, then
  // read each task's potentially large complexity payload inside the transaction.
  const eligible = db.prepare(`SELECT t.id, ${ORIGIN_SQL} AS origin
    FROM tasks t LEFT JOIN work_points_v2 w ON w.task_id = t.id
    WHERE (w.task_id IS NULL AND t.status = 'done' AND t.completed_at >= ?) OR (w.task_id IS NOT NULL AND t.updated_at >= w.updated_at)`)
  const detail = db.prepare(`SELECT t.id, t.status, t.created_at, t.completed_at, t.project_id, t.parent_task_id, t.complexity, p.directory,
      u.points AS v1, w.judged_key, w.points, w.state, w.evidence_key, w.mainline_sha
    FROM tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN work_units u ON u.task_id = t.id LEFT JOIN work_points_v2 w ON w.task_id = t.id
    WHERE t.id=?`)
  const upsert = db.prepare(`INSERT INTO work_points_v2 (task_id, version, state, estimate, live_kind, live_at, evidence_key, requested_at, origin_kind, project_id, parent_task_id, attempts, created_at, updated_at)
    VALUES (@id, @version, @state, @estimate, @liveKind, @liveAt, @key, @requestedAt, @origin, @projectId, @parentId, 0, @now, @now)
    ON CONFLICT(task_id) DO UPDATE SET state=@state, estimate=@estimate, live_kind=@liveKind, live_at=@liveAt, evidence_key=@key, origin_kind=@origin,
      project_id=@projectId, parent_task_id=@parentId, attempts=CASE WHEN evidence_key IS @key THEN attempts ELSE 0 END,
      next_assess_at=CASE WHEN evidence_key IS @key THEN next_assess_at ELSE NULL END,
      mainline_sha=CASE WHEN @state = 'unverified' THEN NULL ELSE mainline_sha END,
      mainline_checked_at=CASE WHEN @state = 'unverified' AND mainline_sha IS NOT NULL THEN NULL ELSE mainline_checked_at END,
      credited_points=CASE WHEN state IN ('pending', 'failed', 'credited', 'covered') THEN credited_points END, updated_at=@now`)
  db.transaction(() => {
    const deleted = db.prepare("UPDATE work_points_v2 SET state='excluded', updated_at=? WHERE state <> 'excluded' AND task_id NOT IN (SELECT id FROM tasks)").run(now).changes
    const rows = eligible.all(horizon) as Array<{ id: string; origin: WorkOrigin }>
    for (const { id, origin } of rows) {
      const task = detail.get(id) as TaskRow
      const live = task.status === 'done' ? liveEvidence(db, task, task.mainline_sha) : null
      const state: WorkPointState = (['excluded', 'waiting', 'unverified', 'credited', 'failed', 'pending'] as const)[
        pointsPolicy().delivery_state(task.status === 'canceled', task.status === 'done', !!live,
          !!live && task.points !== null && task.judged_key === live.key,
          !!live && task.state === 'failed' && task.evidence_key === live.key)]
      upsert.run({ id: task.id, version: workPointsVersion(), state, estimate: JSON.stringify({ v1Points: task.v1, complexity: task.complexity }),
        liveKind: live?.kind ?? null, liveAt: live?.at ?? null, key: live?.key ?? null, requestedAt: task.created_at, origin,
        projectId: task.project_id, parentId: task.parent_task_id, now })
      // An unverified row with a recorded commit was redelivered with a new head:
      // the upsert clears the commit so checkMainline looks the new one up next pass.
    }
    if (deleted || rows.length) attributeWorkPoints(db, now)
  })()
}


/**
 * Whether the deliveries that went live in [from, to] are settled, so a daily
 * sample is not frozen while their points are still coming. Brings the rows up
 * to date first. A pending judgment, or an unverified task not yet looked up on
 * its default branch, waits; a failed judgment does not.
 */
function workPointsSettled(db: Database.Database, from: number, to: number, now: number): boolean {
  syncWorkPoints(db, now)
  return !db.prepare(`SELECT 1 FROM work_points_v2 w JOIN tasks t ON t.id = w.task_id
    WHERE (w.state = 'pending' AND w.live_at >= ? AND w.live_at <= ?) OR (w.state = 'unverified' AND w.mainline_checked_at IS NULL AND t.completed_at >= ? AND t.completed_at <= ?) LIMIT 1`)
    .get(from, to, from, to)
}


/**
 * Whether deliveries in [from, to] may still gain credit: a failed judgment,
 * retried daily, or an unverified code task still looked up on its default
 * branch. A sample over such a window is provisional and measured again
 * whenever credit changes (workPointsChangedAt).
 */
function workPointsRecoverable(db: Database.Database, from: number, to: number, now: number): boolean {
  return !!db.prepare(`SELECT 1 FROM work_points_v2 w JOIN tasks t ON t.id = w.task_id
    WHERE (w.state = 'failed' AND w.live_at >= ? AND w.live_at <= ?) OR (w.state = 'unverified' AND t.completed_at >= ? AND t.completed_at <= ? AND t.completed_at >= ?) LIMIT 1`)
    .get(from, to, from, to, now - WORK_POINT_RULES.mainlineWindowMs)
}


/** When any task's credit last changed. */
const workPointsChangedAt = (db: Database.Database) =>
  Number((db.prepare("SELECT value FROM efficiency_meta WHERE key='work_points_v2_changed_at'").get() as { value: string } | undefined)?.value ?? 0)


interface AttributionRow {
  id: string; state: WorkPointState; points: number | null; key: string | null; judgedKey: string | null; liveAt: number | null
  commits: string | null; coveredBy: string | null; credited: number | null
}


const LIVE_STATES: readonly WorkPointState[] = ['pending', 'failed', 'credited', 'covered']


/**
 * Who gets the credit, recomputed from scratch over every row so a reopen,
 * cancel or late duplicate moves it. Tasks that delivered the same head, or
 * the same set of work commits under different merge heads, are one delivery:
 * the row already credited for it keeps it, else the deepest task (a child
 * before its parent), else the first live; the others are covered. A task
 * Deliveries are then settled in one order: deeper tasks first, then fewer
 * commits, then earlier live. Each is credited its points minus, for every
 * delivery settled before it, that one's credit when it is a descendant or its
 * commits are all among this one's, else the shared share of that credit
 * (shared commits / its commits).
 * Records when any credit changed (work_points_v2_changed_at), so provisional
 * samples are measured again.
 */
function attributeWorkPoints(db: Database.Database, now: number): void {
  const input = db.prepare(`SELECT task_id AS id, state, points, evidence_key AS key, judged_key AS judgedKey, live_at AS liveAt, commits, covered_by AS coveredBy,
    credited_points AS credited FROM work_points_v2 ORDER BY task_id`)
  // Keep one previous cover ID per live delivery. Inactive rows need
  // a slot only when a repair is due. Preserve mixed write order and
  // close both read cursors before the first write.
  const pending: Array<string | null | { id: string; state: WorkPointState }> = []
  let changed = false
  const live: string[] = [], keyIds: number[] = []
  const ledger = createSettlement()
  // JS string order is part of the tie-break. Only numeric ranks cross into Rust.
  const ids = new Map<string, number>(), keys = new Map<string, number>(), commits = new Map<string, number>()
  const rank = (map: Map<string, number>, value: string) => {
    const existing = map.get(value)
    if (existing !== undefined) return existing
    const index = map.size
    map.set(value, index)
    return index
  }
  for (const row of input.iterate() as Iterable<AttributionRow>) {
    const state = LIVE_STATES.indexOf(row.state)
    const previous = row.credited ?? NaN
    if (state >= 0) {
      const id = rank(ids, row.id)
      live.push(row.id)
      keyIds.push(rank(keys, row.key ?? ''))
      ledger.delivery(id, row.liveAt ?? 0, row.points ?? NaN, !!row.key?.startsWith('code:'),
        state, row.points !== null && row.judgedKey === row.key, row.coveredBy === null && row.credited !== null, previous)
      if (row.commits) for (const sha of JSON.parse(row.commits) as string[]) ledger.commit(id, rank(commits, sha))
      pending.push(row.coveredBy)
    } else {
      const action = ledger.inactive_update(previous, row.coveredBy !== null)
      if (action & 1) pending.push({ id: row.id, state: row.state })
      changed ||= !!(action & 2)
    }
  }
  commits.clear()
  if (live.length) {
    const keyOrder = new Uint32Array(keys.size)
    let order = 0
    for (const key of [...keys.keys()].sort()) keyOrder[keys.get(key)!] = order++
    keys.clear()
    order = 0
    for (const task of [...live].sort()) {
      const id = ids.get(task)!
      ledger.delivery_order(id, order++, keyOrder[keyIds[id]])
    }
    const parents = db.prepare('SELECT id, parent_task_id AS parent FROM tasks WHERE parent_task_id IS NOT NULL')
    for (const task of parents.iterate() as Iterable<{ id: string; parent: string }>) {
      if (task.parent) ledger.parent(rank(ids, task.id), rank(ids, task.parent))
    }
    ledger.settle()
  }
  const write = db.prepare('UPDATE work_points_v2 SET state=?, covered_by=?, credited_points=? WHERE task_id=?')
  let id = 0
  for (const before of pending) {
    if (before !== null && typeof before === 'object') {
      write.run(before.state, null, 0, before.id)
      continue
    }
    const primary = ledger.primary(id)
    const coveredBy = primary === id ? null : live[primary]
    const action = ledger.delivery_update(id, coveredBy === before)
    if (action & 1) write.run(LIVE_STATES[action >>> 2], coveredBy, ledger.credit(id), live[id])
    changed ||= !!(action & 2)
    id++
  }
  if (changed) db.prepare("INSERT INTO efficiency_meta (key, value) VALUES ('work_points_v2_changed_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(now))
}


// A shortened V8 string may otherwise pin a full stage or task until
// the repository diff and the subsequent judgment both finish.
const clip = (value: unknown, field: number) => {
  if (typeof value !== 'string') return ''
  const text = value.trim().slice(0, evidenceLimit(field))
  return text.length === value.length ? text : Buffer.from(text, 'utf16le').toString('utf16le')
}


/** Commits between base and head on the first-parent line, merges skipped, so
 * a merged-in main never counts. Tries each candidate checkout in turn. */
async function gitDiff(repos: string[], base: string, head: string): Promise<string | null> {
  for (const repo of repos.filter(path => existsSync(path))) {
    const out = await new Promise<string | null>(resolve => execFile('git', ['-C', repo, 'log', '--first-parent', '--no-merges', '--numstat', '--format=@%H', `${base}..${head}`],
      { encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout) => resolve(error ? null : stdout)))
    if (out !== null) return out
  }
  return null
}


const TEST_FILE = /(\.test\.|\.spec\.|(^|\/)tests?\/|(^|\/)test_|__tests__)/

/** Diff totals over every commit in the range. */
function parseNumstat(out: string): DiffEvidence {
  const { numstat, numstat_finish: finish, numstat_read: read } = createEvidence()
  const seen = new Set<string>(), ids = new Map<string, number>(), names: string[] = [], commits: string[] = []
  // Slice strings can pin the entire git output while the remote judge runs.
  // Only detach values returned to the caller. UTF-16 preserves every code unit.
  const detach = (text: string) => Buffer.from(text, 'utf16le').toString('utf16le')
  // RegExp.lastMatch can also retain the full input, including through
  // a matching path substring. Scan separators and test detached paths.
  for (let offset = 0; offset < out.length;) {
    const newline = out.indexOf('\n', offset)
    const line = out.slice(offset, newline < 0 ? out.length : newline)
    offset = newline < 0 ? out.length : newline + 1
    if (line.startsWith('@')) { commits.push(detach(line.slice(1).trim())); continue }
    const [added, deleted, path] = line.split('\t', 3)
    if (!path) continue
    const fresh = !seen.has(path)
    if (fresh) seen.add(path)
    const area = path.split('/', path.startsWith('src/') ? 2 : 1).join('/')
    if (!ids.has(area)) { ids.set(area, names.length); names.push(area) }
    numstat(ids.get(area)!, fresh, fresh && TEST_FILE.test(detach(path)), added === '-', Number(added), Number(deleted))
  }
  finish()
  const areas: string[] = []
  for (let i = 4; read(i); i++) areas.push(detach(names[read(i) - 1]))
  return { files: read(0), insertions: read(1), deletions: read(2), testFiles: read(3), areas, commits }
}


function evidenceText(e: WorkEvidence): string {
  const diff = e.diff ? `${e.diff.files} files, +${e.diff.insertions}/-${e.diff.deletions}, ${e.diff.testFiles} test files, ${e.diff.commits.length} commits; areas: ${e.diff.areas.join(', ') || 'none'}`
    : e.kind === 'code' ? 'unavailable (judge from the stage summaries)' : 'none (not a code task)'
  return [`Task: ${e.title}`, `Request: ${e.request || '(none)'}`, `Delivered as: ${e.kind === 'code' ? 'code, released' : 'non-code, done'}`, `Diff: ${diff}`,
    `Tests reported: ${e.tests.length ? e.tests.join(' | ') : 'none'}`, `Release verification: ${e.verification ?? 'none'}`,
    `Stages:\n${e.stages.map(s => `- ${s.name}: ${s.summary}`).join('\n') || '- none'}`, `Closure: ${e.closure ?? 'none'}`,
    `Child tasks (their points are subtracted from this delivery): ${e.children.length ? e.children.map(c => `${c.title} [${c.status}, ${c.points ?? 0} points]`).join('; ') : 'none'}`].join('\n')
}


/** The evidence for the task's current delivery, its key and the commits it delivered (null for a non-code task). */
function evidenceSnapshot(db: Database.Database, taskId: string) {
  const task = db.prepare(`SELECT t.id, t.title, t.notes, t.completed_at, t.closure, p.directory, w.mainline_sha FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN work_points_v2 w ON w.task_id = t.id WHERE t.id = ?`)
    .get(taskId) as { id: string; title: string; notes: string | null; completed_at: number | null; closure: string | null; directory: string | null; mainline_sha: string | null }
  const notes: Highlights = { stages: [], tests: [], verification: null }
  const live = liveEvidence(db, task, task.mainline_sha, notes)
  return { title: task.title, request: clip(task.notes, 2), live, notes,
    closure: task.closure ? clip(parse(task.closure).summary, 0) || null : null }
}

async function collectEvidence(db: Database.Database, taskId: string, diffOf: Diff): Promise<{ evidence: WorkEvidence; key: string | null; commits: string[] | null }> {
  const { title, request, closure, live, notes } = evidenceSnapshot(db, taskId)
  let diff: DiffEvidence | null = null
  if (live?.base && live.head) {
    const out = await diffOf(live.repos, live.base, live.head)
    if (out !== null) diff = parseNumstat(out)
  }
  const rows = db.prepare(`SELECT t.title, t.status, w.credited_points AS points FROM tasks t LEFT JOIN work_points_v2 w ON w.task_id = t.id
    WHERE t.parent_task_id = ? ORDER BY t.created_at`).iterate(taskId) as Iterable<WorkEvidence['children'][number]>
  const children: WorkEvidence['children'] = []
  const limit = evidenceLimit(5)
  for (const child of rows) {
    children.push(child)
    if (children.length === limit) break
  }
  const evidence: WorkEvidence = {
    title, request,
    kind: live?.kind === 'release' ? 'code' : 'delivered',
    diff,
    ...notes,
    verification: live?.onMain ? 'the release stage did not succeed; git shows the commit on the default branch' : notes.verification,
    closure, children
  }
  const commits = live?.head ? diff?.commits.length ? diff.commits : [live.head] : null
  return { evidence, key: live?.key ?? null, commits }
}


/** The task's project, whose account rule picks the helper account (core's legacy-account-scope taskProjectId). */
function taskProjectId(taskId: string): string | null {
  const task = getDb().$client.prepare('SELECT project_id AS projectId FROM tasks WHERE id = ?').get(taskId) as { projectId: string | null } | undefined
  return task?.projectId ?? null
}

async function judgeWithCodex(prompt: string, taskId: string): Promise<WorkJudgment> {
  const result = await runSmallTask('points', {
    usage: { purpose: 'work-points-v2', sourceId: taskId },
    projectId: taskProjectId(taskId),
    prompt,
    cwd: helperCallDir(),
    textOnly: true,
    includeMcp: false,
    readOnly: true,
    // A hung call would hold the single-flight slot and stop all judging.
    timeoutMs: WORK_POINT_RULES.timeoutMs
  })
  const parsed = parseWorkJudgment(result.reply, result.model)
  if (!parsed) throw new Error('work points: judgment reply was not valid JSON')
  return parsed
}


const judgePrompt = (evidence: WorkEvidence) => `${workPointsPrompt()}\n\nEvidence:\n${evidenceText(evidence)}`


/** The task's current delivery key while it is done, read again from the database. */
function currentKey(db: Database.Database, taskId: string): string | null {
  const task = db.prepare(`SELECT t.id, t.status, t.completed_at, p.directory, w.mainline_sha FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN work_points_v2 w ON w.task_id = t.id WHERE t.id = ?`).get(taskId) as (Delivery & { status: string; mainline_sha: string | null }) | undefined
  return task?.status === 'done' ? liveEvidence(db, task, task.mainline_sha)?.key ?? null : null
}


async function judgeBatch(db: Database.Database, now: number, deps: WorkPointDeps): Promise<void> {
  if(!host.isCurrent())return
  const judge = deps.judge ?? judgeWithCodex, diffOf = deps.diff ?? gitDiff
  // A parent waits for its pending children, so its evidence shows what they are credited.
  const rows = db.prepare(`SELECT w.task_id AS taskId, w.attempts, w.evidence_key AS key FROM work_points_v2 w
    WHERE w.state IN ('pending', 'failed') AND (w.next_assess_at IS NULL OR w.next_assess_at <= ?)
      AND NOT EXISTS (SELECT 1 FROM work_points_v2 c WHERE c.parent_task_id = w.task_id AND c.state = 'pending')
    ORDER BY w.state = 'failed', w.live_at DESC LIMIT ?`).all(now, WORK_POINT_RULES.batch) as Array<{ taskId: string; attempts: number; key: string }>
  for (const row of rows) {
    if(!host.isCurrent())return
    try {
      const { evidence, key, commits } = await collectEvidence(db, row.taskId, diffOf)
      if (!host.isCurrent()) return
      if (key !== row.key) continue
      const judgment = await judge(judgePrompt(evidence), row.taskId)
      if (!host.isCurrent()) return
      db.transaction(() => {
        // The judgment counts only while the task is still done with the delivery it saw.
        if (currentKey(db, row.taskId) !== row.key) return
        const result = db.prepare(`UPDATE work_points_v2 SET version=?, points=?, assessment=?, evidence=?, commits=?, judged_key=evidence_key, state='credited', credited_points=NULL, assessed_at=?, updated_at=?
          WHERE task_id=? AND state IN ('pending', 'failed') AND evidence_key IS ?`).run(workPointsVersion(), judgment.points, JSON.stringify(judgment), JSON.stringify(evidence),
          commits && JSON.stringify(commits), now, now, row.taskId, row.key)
        if (result.changes) attributeWorkPoints(db, now)
      })()
    } catch (error) {
      if (!host.isCurrent()) return
      const attempts = row.attempts + 1, failed = pointsPolicy().delivery_failed(attempts)
      db.prepare(`UPDATE work_points_v2 SET attempts=?, state=?, next_assess_at=?, updated_at=? WHERE task_id=? AND state IN ('pending', 'failed') AND evidence_key IS ?`)
        .run(attempts, failed ? 'failed' : 'pending', now + pointsPolicy().delivery_retry(attempts), now, row.taskId, row.key)
      console.error(`[work-points] judging ${row.taskId} failed:`, error instanceof Error ? error.message : error)
    }
  }
}


/** Once a day, judge a few credited tasks again from the evidence they were
 * judged on. The credit never changes; the drift is reported. */
async function consistencyCheck(db: Database.Database, now: number, deps: WorkPointDeps): Promise<void> {
  if(!host.isCurrent())return
  const last = Number((db.prepare("SELECT value FROM efficiency_meta WHERE key='work_points_v2_checked_at'").get() as { value: string } | undefined)?.value ?? 0)
  if (now - last < WORK_POINT_RULES.checkEveryMs) return
  // Waits out the judging backlog; a failed judgment, retried daily, does not hold it.
  if (db.prepare("SELECT 1 FROM work_points_v2 WHERE state='pending' LIMIT 1").get()) return
  db.prepare("INSERT INTO efficiency_meta (key, value) VALUES ('work_points_v2_checked_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(now))
  const rows = db.prepare(`SELECT w.task_id AS taskId, w.points, w.evidence FROM work_points_v2 w WHERE w.state='credited' AND w.version=? AND w.evidence IS NOT NULL
    ORDER BY (SELECT MAX(c.checked_at) FROM work_points_v2_checks c WHERE c.task_id = w.task_id) IS NOT NULL, (SELECT MAX(c.checked_at) FROM work_points_v2_checks c WHERE c.task_id = w.task_id), w.assessed_at
    LIMIT ?`).all(workPointsVersion(), WORK_POINT_RULES.checksPerDay) as Array<{ taskId: string; points: number; evidence: string }>
  for (const row of rows) {
    if(!host.isCurrent())return
    try {
      const again = await (deps.judge ?? judgeWithCodex)(judgePrompt(JSON.parse(row.evidence) as WorkEvidence), row.taskId)
      if (!host.isCurrent()) return
      db.prepare('INSERT INTO work_points_v2_checks (task_id, version, points, rejudged, checked_at) VALUES (?, ?, ?, ?, ?)').run(row.taskId, workPointsVersion(), row.points, again.points, now)
    } catch (error) {
      console.error(`[work-points] re-judging ${row.taskId} failed:`, error instanceof Error ? error.message : error)
    }
  }
}


interface WorkPointsDrift { checks: number; same: number; withinOneStep: number; meanSteps: number | null }


/** Re-judge agreement over the last 30 days at the current version. */
function workPointsDrift(db: Database.Database, now: number): WorkPointsDrift {
  const rows = db.prepare('SELECT points, rejudged FROM work_points_v2_checks WHERE version=? AND checked_at>=?')
    .iterate(workPointsVersion(), now - WORK_POINT_RULES.driftWindowMs) as Iterable<{ points: number; rejudged: number }>
  const { point_check: check, point_drift: read } = createEvidence()
  for (const row of rows) check(pointRank(row.points), pointRank(row.rejudged))
  return { checks: read(0), same: read(1), withinOneStep: read(2), meanSteps: read(0) ? read(3) : null }
}


let judging: Promise<void> | null = null


/**
 * One v2 pass: settle rows for changed tasks, then in the background
 * (single-flight) look unverified code tasks up on their default branch,
 * judge up to three live tasks (a failed one again once a day) and run the
 * daily consistency check.
 * Resolves without waiting for the judging.
 */
async function reconcileWorkPoints(now: number, deps: WorkPointDeps = {}): Promise<void> {
  const db = getDb().$client
  syncWorkPoints(db, now)
  if (judging) return
  const release=host.tryBegin(db,'points');if(!release)return
  judging = checkMainline(db, now, deps.onMain ?? gitOnMain).then(found => { host.assertCurrent(); if (found) syncWorkPoints(db, now) })
    .then(() => judgeBatch(db, now, deps)).then(() => consistencyCheck(db, now, deps))
    .catch(error => console.error('[work-points] judging failed:', error))
    .finally(() => { judging = null; release() })
}


/** Test hook: the background pass, awaited. */
const workPointsIdle = () => judging ?? Promise.resolve()
return { FIBONACCI, get WORK_POINT_ANCHORS() { return workPointAnchors() }, get WORK_POINTS_VERSION() { return workPointsVersion() }, WORK_POINT_RULES, get WORK_POINTS_PROMPT() { return workPointsPrompt() }, snapPoints, parseWorkJudgment, pointSteps, liveEvidence, syncWorkPoints, workPointsSettled, workPointsRecoverable, workPointsChangedAt, attributeWorkPoints, parseNumstat, judgePrompt, workPointsDrift, reconcileWorkPoints, workPointsIdle }
}

export function createWorkLedger(host: OwnerMetricsHost) {
  const { getDb } = host["__db"]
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

  const plan = ledgerPlan()
  const { WORK_LEDGER_PROMPT, MAX_ATTEMPTS, BATCH, TEXT_LIMIT, ASSESS_TIMEOUT_MS } = plan
  const DIMENSIONS = ['effort', 'uncertainty', 'scope', 'verification'] as const
  const clamp = (x: number) => intakePolicy().dimension(x)
  const creditOf = (points: number, rework: number, reopens: number) => intakePolicy().intake_credit(points, rework, reopens)

  const pointsOf = ({ dimensions: d }: WorkAssessment) => intakePolicy().intake_points(d.effort, d.uncertainty, d.scope, d.verification)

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
    const task = getDb().$client.prepare(plan.sql.project).get(taskId) as { projectId: string | null } | undefined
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
    const meta = db.prepare(plan.sql.installed).get() as { value: string } | undefined
    const installedAt = meta ? Number(meta.value) : now
    db.prepare(plan.sql.ensure).run(installedAt, now, now)
  }

  enum Action { Keep, Cancel, Restore, Reopen, Credit, Recredit }
  interface Joined {
    taskId: string; points: number | null; reopens: number; completedAt: number | null
    current: string; previous: string; changed: number
  }

  function applyCredits(now: number): void {
    const db = getDb().$client
    // Finish each read before writing to its table. A task's key never changes,
    // and the transaction keeps successive pages on a single snapshot.
    const cancel = db.prepare(plan.sql.cancel)
    const open = db.prepare(plan.sql.open)
    const credit = db.prepare(plan.sql.credit)
    db.transaction(() => {
      for (const rows of ledgerPages<Joined>(db, plan.sql.page, plan.sql.next, 'taskId')) {
        for (const row of rows) {
          const { taskId, current, previous, points, completedAt } = row
          const action = intakePolicy().ledger_action(current === 'canceled', current === 'done', previous === 'canceled',
            previous === 'credited', points !== null, !!row.changed)
          const reopens = row.reopens + Number(action === Action.Reopen || action === Action.Recredit)
          if (action === Action.Cancel) cancel.run(completedAt ?? now, now, taskId)
          else if (action === Action.Restore || action === Action.Reopen) open.run(reopens, now, taskId)
          else if (action === Action.Credit || action === Action.Recredit) {
            const rework = reworkRoundsOf(taskId)
            credit.run(creditOf(points!, rework, reopens), completedAt ?? now, completedAt, rework, reopens, now, taskId)
          }
        }
      }
    })()
  }

  let assessing: Promise<void> | null = null

  async function assessBatch(now: number, assess: Assess | undefined): Promise<void> {
    const db = getDb().$client
    const rows = db.prepare(plan.sql.assessment).all(MAX_ATTEMPTS, now, BATCH) as Array<{ taskId: string; attempts: number; title: string; notes: string | null }>
    for (const row of rows) {
      const text = `${row.title}\n\n${(row.notes ?? '').slice(0, TEXT_LIMIT)}`
      try {
        const a = await (assess ? assess(text) : assessWithCodex(row.taskId, text))
        if (!host.isCurrent()) return
        // The score is frozen on first success.
        db.prepare(plan.sql.freeze)
          .run(pointsOf(a), JSON.stringify({...a,policyIdentity:host.policyIdentity}), now, now, row.taskId)
      } catch (error) {
        if (!host.isCurrent()) return
        const attempts = row.attempts + 1
        db.prepare(plan.sql.retry)
          .run(attempts, intakePolicy().next_attempt(now, attempts), now, row.taskId)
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
    const release = host.tryBegin(getDb().$client, 'work-ledger')
    if (!release) return
    assessing = assessBatch(now, deps.assess)
      .catch(error => console.error('[work-ledger] assessment failed:', error))
      .finally(() => { assessing = null; release() })
  }
  return { WORK_LEDGER_PROMPT, pointsOf, creditOf, parseWorkAssessment, reworkRoundsOf, reconcileWorkLedger }
}
