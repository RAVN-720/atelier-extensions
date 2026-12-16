import fs from 'node:fs'
import { join } from 'node:path'
import type { DiskCleanupHost, DiskSample } from './host'

interface Pending {
  at: number
  before: number
  worktrees: number
  other: number
}

// The CLI can outlive its parent. Its history is written under the cleanup lock
// before exit, even if the parent never received stdout. Only read on recovery.
function recoveredBytes(root: string, start: number, end: number) {
  let bytes = 0
  for (const file of ['history.1.jsonl', 'history.jsonl']) {
    const path = join(root, 'artifact-retention', file)
    let lines: string[]
    try {
      const stat = fs.lstatSync(path)
      // The writer rotates at 2 MiB plus the last record.
      if (!stat.isFile() || stat.size > 4 * 1024 ** 2) continue
      lines = fs.readFileSync(path, 'utf8').split('\n')
    } catch { continue }
    for (const line of lines) {
      if (!line) continue
      try {
        const row = JSON.parse(line)
        const at = Date.parse(row.at)
        if (row.domain === 'worktree-caches' && row.source === 'disk-check' && at >= start && at <= end &&
            Number.isSafeInteger(row.freedBytes) && row.freedBytes > 0) bytes += row.freedBytes
      } catch { /* A torn history line is not evidence. */ }
    }
  }
  return bytes
}

// Keep the pre-prune sample on the open run. A restart can see both the saved
// summary and its history line, or just one of them. Never add the two together.
export function pruneAccounting(host: DiskCleanupHost, sample: DiskSample, starting: boolean,
  onWriteFailure: (error: unknown) => void) {
  const sql = host.db
  const row = sql().prepare(`SELECT id,pending_prune,latest_used_percent FROM disk_cleanup_runs
    WHERE kind='task' AND status='open'`).get() as { id: string; pending_prune: string | null; latest_used_percent: number | null } | undefined
  if (!row || (!starting && !row.pending_prune)) return
  const { id } = row
  let previous = row.pending_prune
  const recovering = !!previous
  const pending: Pending = previous ? JSON.parse(previous) : {
    at: sample.at, before: sample.availableBytes, worktrees: 0, other: 0
  }
  function save() {
    const value = JSON.stringify(pending)
    try {
      if (sql().prepare(`UPDATE disk_cleanup_runs SET pending_prune=?
        WHERE id=? AND status='open' AND pending_prune IS ?`).run(value, id, previous).changes) previous = value
    } catch (error) {
      // Keep the in-memory totals even when the initial write hits SQLITE_FULL.
      onWriteFailure(error)
    }
  }
  if (!recovering) save()
  return {
    recovering,
    previousUsage: row.latest_used_percent,
    record(domain: 'worktrees' | 'other', bytes: number) {
      if (!bytes) return
      pending[domain] += bytes
      save()
    },
    settle(after: DiskSample) {
      const history = recovering ? recoveredBytes(host.dataPath(), pending.at, after.at) : 0
      // Cap the deduction if the chat also freed space during recovery.
      const reported = pending.other + Math.max(history, pending.worktrees)
      const gain = Math.min(reported, Math.max(0, after.availableBytes - pending.before))
      // Consume the checkpoint and adjust the same task in one conditional write.
      return sql().prepare(`UPDATE disk_cleanup_runs SET pending_prune=NULL,
        baseline_available_bytes=COALESCE(baseline_available_bytes,available_bytes)+?,
        latest_at=?,latest_available_bytes=?,latest_used_percent=?
        WHERE id=? AND status='open' AND pending_prune IS ?`)
        .run(gain, after.at, after.availableBytes, after.usedPercent, id, previous).changes === 1
    }
  }
}
