import { DatabaseSync } from 'node:sqlite'
import { isAbsolute, join, resolve } from 'node:path'

function normalized(value, home) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null
  const expanded = value.startsWith('~/') ? join(home, value.slice(2)) : value
  return isAbsolute(expanded) ? resolve(expanded) : null
}

/** Run only in the cleanup child. No ownership row or historical output crosses IPC. */
export function buildWorktreeOwnersManifest({ database, home, source, excludedRoots }, dataDir, now = Date.now()) {
  const stableCheckout = normalized(source, home)
  if (!stableCheckout) throw new Error('Stable checkout unavailable')
  if (!isAbsolute(database) || !isAbsolute(home)) throw new Error('Absolute ownership paths required')
  const sql = new DatabaseSync(database, { readOnly: true, enableDoubleQuotedStringLiterals: false })
  try {
    // One committed snapshot: legacy validation, visits and outputs cannot disagree.
    sql.exec('BEGIN')
    const repoRows = sql.prepare(`SELECT directory AS path FROM projects WHERE directory IS NOT NULL
      UNION SELECT path FROM project_resources WHERE kind='repo'`).all()
    const repositories = [...new Set([...repoRows.map(row => normalized(row.path, home)), stableCheckout]
      .filter(path => path !== null))].sort()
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
        const path = normalized(value, home)
        if (!path) continue
        const active = !['done', 'canceled'].includes(row.status) || activeTasks.has(row.task_id)
        const at = row.completed_at ?? row.updated_at
        const finished = Number.isFinite(at) && at >= 0
        const current = owned.get(path) ?? { path, state: 'finished', finishedAt: null, taskIds: new Set() }
        if (active || !finished) current.state = 'active'
        if (finished) current.finishedAt = Math.max(current.finishedAt ?? 0, at)
        current.taskIds.add(row.task_id)
        owned.set(path, current)
      }
    }
    const extraExcludedRoots = [...new Set((Array.isArray(excludedRoots) ? excludedRoots : [])
      .map(path => normalized(path, home)).filter(path => path !== null))].sort()
    return { version: 1, generatedAt: now, home, dataDir: resolve(dataDir), stableCheckout, repositories,
      ...(extraExcludedRoots.length ? { extraExcludedRoots } : {}),
      owned: [...owned.values()].map(owner => ({ ...owner, taskIds: [...owner.taskIds] })).sort((a, b) => a.path.localeCompare(b.path)) }
  } finally { sql.close() }
}
