import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'

function normalized(value, home) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null
  const expanded = value.startsWith('~/') ? join(home, value.slice(2)) : value
  return isAbsolute(expanded) ? resolve(expanded) : null
}

// Keep optional evidence atomic. A partial set could omit an active co-owner.
export function normalizeRuns({ runs, runsStatus, generatedAt }, home, disabled = false) {
  const invalid = { runs: null, runsStatus: /** @type {const} */ ('invalid') }
  if (disabled || runsStatus === 'disabled') return { runs: null, runsStatus: /** @type {const} */ ('disabled') }
  if (runs == null && (runsStatus === 'absent' || runsStatus === undefined && runs === undefined)) {
    return { runs: null, runsStatus: /** @type {const} */ ('absent') }
  }
  const time = value => Number.isFinite(value) && value >= 0
  if (!runs || (runsStatus !== undefined && runsStatus !== 'ok') ||
      typeof runs.complete !== 'boolean' || (runs.complete ? runs.from !== null : !time(runs.from)) ||
      !time(runs.marginMs) || runs.marginMs > 120000 ||
      !runs.tasks || typeof runs.tasks !== 'object' || Array.isArray(runs.tasks) ||
      !Array.isArray(runs.windows) || runs.windows.length > 20000) return invalid
  const tasks = Object.create(null)
  for (const [id, task] of Object.entries(runs.tasks)) {
    if (!id.trim() || !task || !['active', 'finished'].includes(task.state) ||
        !(task.state === 'active' && task.finishedAt === null || time(task.finishedAt) &&
          (task.state === 'active' || task.finishedAt <= generatedAt)) ||
        !Array.isArray(task.repositories) || !task.repositories.length) return invalid
    const repositories = task.repositories.map(path => normalized(path, home))
    if (repositories.includes(null)) return invalid
    tasks[id] = { state: task.state, finishedAt: task.finishedAt, repositories }
  }
  if (!runs.windows.every(w => w && typeof w.taskId === 'string' && Object.hasOwn(tasks, w.taskId) &&
      time(w.startedAt) && (w.endedAt === null || time(w.endedAt) && w.endedAt >= w.startedAt))) return invalid
  return { runs: { ...runs, tasks }, runsStatus: /** @type {const} */ ('ok') }
}

/** Normalize coordinator paths using this host's home before folding co-ownership. */
export function manifestFromOwners(owners, settings) {
  // Validate contributors before aliases are combined. Dropping even a single
  // malformed active row could make a co-owned worktree appear finished.
  const { home, dataDir, generatedAt } = settings
  const timestamp = value => Number.isFinite(value) && value >= 0
  const absolute = value => typeof value === 'string' && isAbsolute(value) && !value.includes('\0')
  const portable = value => normalized(value, home) !== null
  if (!absolute(home) || !absolute(dataDir) || owners?.version !== 1 ||
      !timestamp(owners.generatedAt) || owners.generatedAt !== generatedAt ||
      !Array.isArray(owners.repositories) || !owners.repositories.every(portable) ||
      !Array.isArray(owners.owned) || !owners.owned.every(row =>
        row && portable(row.path) && ['active', 'finished'].includes(row.state) &&
        (row.state === 'active' && row.finishedAt === null || timestamp(row.finishedAt) && row.finishedAt <= generatedAt) &&
        Array.isArray(row.taskIds) && row.taskIds.length && row.taskIds.every(id => typeof id === 'string' && id.trim()))) {
    throw new Error('Invalid coordinator ownership snapshot')
  }
  return foldOwners(owners, settings)
}

function foldOwners(owners, { home, source, dataDir, excludedRoots, generatedAt }) {
  const stableCheckout = normalized(source, home)
  if (!stableCheckout) throw new Error('Stable checkout unavailable')
  if (!isAbsolute(home)) throw new Error('Absolute ownership paths required')
  const repositories = [...new Set([...owners.repositories.map(path => normalized(path, home)), stableCheckout]
    .filter(path => path !== null))].sort()
  const owned = new Map()
  for (const owner of owners.owned) {
    const path = normalized(owner.path, home)
    if (!path) continue
    const current = owned.get(path) ?? { path, state: 'finished', finishedAt: null, taskIds: new Set(), activeTaskIds: new Set() }
    if (owner.state === 'active') current.state = 'active'
    if (Number.isFinite(owner.finishedAt)) current.finishedAt = Math.max(current.finishedAt ?? owner.finishedAt, owner.finishedAt)
    for (const taskId of owner.taskIds) current.taskIds.add(taskId)
    // Folding keeps each binding's own state. A finished task bound to the
    // same path as an open one is not reported as open. A row that already
    // carries its open subset keeps it; an older row names only its tasks.
    if (owner.state === 'active') for (const taskId of owner.activeTaskIds ?? owner.taskIds) current.activeTaskIds.add(taskId)
    owned.set(path, current)
  }
  const extraExcludedRoots = [...new Set((Array.isArray(excludedRoots) ? excludedRoots : [])
    .map(path => normalized(path, home)).filter(path => path !== null))].sort()
  return { version: /** @type {const} */ (1), generatedAt, home, dataDir: resolve(dataDir), stableCheckout, repositories,
    ...normalizeRuns(owners, home),
    ...(extraExcludedRoots.length ? { extraExcludedRoots } : {}),
    owned: [...owned.values()].map(({ activeTaskIds, ...owner }) => ({ ...owner, taskIds: [...owner.taskIds],
      ...(owner.state === 'active' ? { activeTaskIds: [...activeTaskIds] } : {}) })).sort((a, b) => a.path.localeCompare(b.path)) }
}

/** Legacy cores request this read-only snapshot in the standalone cleanup child. */
export function buildWorktreeOwnersManifest({ database, home, source, excludedRoots }, dataDir, now = Date.now()) {
  const stableCheckout = normalized(source, home)
  if (!stableCheckout) throw new Error('Stable checkout unavailable')
  if (!isAbsolute(database) || !isAbsolute(home)) throw new Error('Absolute ownership paths required')
  // Loading this module in Electron must not require its unavailable node:sqlite builtin.
  const { DatabaseSync } = createRequire(join(process.cwd(), 'package.json'))('node:sqlite')
  const sql = new DatabaseSync(database, { readOnly: true, enableDoubleQuotedStringLiterals: false })
  try {
    // One committed snapshot: legacy validation, visits and outputs cannot disagree.
    sql.exec('BEGIN')
    const repoRows = sql.prepare(`SELECT directory AS path FROM projects WHERE directory IS NOT NULL
      UNION SELECT path FROM project_resources WHERE kind='repo'`).all()
    const repositories = repoRows.map(row => row.path)
    if (sql.prepare(`SELECT 1 FROM task_stage_records r JOIN tasks t ON t.id=r.task_id
      WHERE r.output IS NOT NULL AND NOT json_valid(r.output) LIMIT 1`).get()) {
      throw new Error('Invalid legacy worktree ownership record')
    }
    // Read visits once, rather than a correlated visit lookup for each historical output.
    const activeTasks = new Set(sql.prepare(`SELECT DISTINCT task_id FROM task_node_visits WHERE status='active'`).all().map(row => row.task_id))
    const rows = sql.prepare(`SELECT r.task_id, json_extract(r.output,'$.worktreePath') AS w,
      json_extract(r.output,'$.repositoryPath') AS p, t.status, t.completed_at, t.updated_at
      FROM task_stage_records r JOIN tasks t ON t.id=r.task_id WHERE json_valid(r.output)`).iterate()
    const owned = new Map()
    for (const row of rows) {
      for (const value of [row.w, row.p]) {
        if (typeof value !== 'string') continue
        const path = value
        const active = !['done', 'canceled'].includes(row.status) || activeTasks.has(row.task_id)
        const at = row.completed_at ?? row.updated_at
        const finished = Number.isFinite(at) && at >= 0
        const key = path + '\0' + row.task_id
        const current = owned.get(key) ?? { path, state: 'finished', finishedAt: null, taskIds: [row.task_id] }
        if (active || !finished) current.state = 'active'
        if (finished) current.finishedAt = Math.max(current.finishedAt ?? 0, at)
        owned.set(key, current)
      }
    }
    // One row per task and path: the fold records which bound tasks are open.
    return foldOwners({ repositories, owned: [...owned.values()] },
    { home, source, dataDir, excludedRoots, generatedAt: now })
  } finally { sql.close() }
}
