import type { PaceAlarm } from './contracts'
import { PACE_WINDOW_MS } from './pace'
type Facts = { prepare(sql: string): { all(...params: unknown[]): any[] } }
export function createCauseSnapshot(host: { db: Facts; timeZone: string; settingModifiedAt(file: string): number; ledgerCoverage(from: number, to: number): { coverage: number | null; scanPending: boolean; scanBacklogBytes: number; met: boolean } }) {
const db = host.db, OWNER_TIME_ZONE = host.timeZone, ledgerCoverage = host.ledgerCoverage
// The cause snapshot handed to the cost-efficiency owner when a pace alarm
// fires (docs/stage-lanes.md#pace-alarm). Facts only, from what Atelier
// already records; the owner does the judging.

const HOUR_MS = 3_600_000
const CHANGE_WINDOW_MS = 24 * HOUR_MS
const TOP = 5
const SETTINGS_FILES = ['execution-settings.json', 'quota-settings.json']
/** Headline tokens, as the efficiency report counts them: fresh input plus output. */
const headline = (alias = '') => `MAX(0, ${alias}input_tokens - ${alias}cached_input_tokens) + ${alias}output_tokens`

const clock = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: OWNER_TIME_ZONE, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
const tokens = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`

/** How far the token figures below can be trusted: the ledger's own coverage, never a guess. */
function ledgerLine(from: number, to: number): string {
  const ledger = ledgerCoverage(from, to)
  if (ledger.coverage == null) return 'Token ledger: no readings in this window; token figures below are unavailable, not zero.'
  const caveats = [ledger.scanPending && 'scan still catching up', ledger.scanBacklogBytes > 0 && `${Math.ceil(ledger.scanBacklogBytes / 1_000_000)} MB unread`].filter(Boolean)
  const partial = caveats.length || !ledger.met
  return `Token ledger: ${Math.round(ledger.coverage * 100)}% of session tokens attributed to Atelier work${caveats.length ? ` (${caveats.join(', ')})` : ''}${partial ? '; figures below are partial.' : '.'}`
}

/** Most agent stage runs executing at once in each hour of the window, sampled at every start.
 * A pause leaves its failed record without completed_at, so it ends at its last recorded moment;
 * an open waiting record is queued, not executing. Human and script stages hold no agent. */
function concurrentRuns(db: Facts, from: number, to: number): string {
  const runs = db.prepare(`SELECT start, "end" FROM (SELECT r.created_at AS start, CASE WHEN r.completed_at IS NOT NULL THEN r.completed_at
      WHEN r.status = 'running' THEN ? WHEN r.status = 'failed' THEN COALESCE(r.user_paused_at, CAST(r.output_submitted_at AS INTEGER), r.created_at) END AS "end"
    FROM task_stage_records r JOIN workflow_nodes n ON n.id = r.node_id WHERE r.created_at < ? AND n.assignee_type IN ('codex','claude')) WHERE "end" > ?`).all(to, to, from) as Array<{ start: number; end: number }>
  const hours: string[] = []
  for (let hour = from; hour < to; hour += HOUR_MS) {
    const end = Math.min(hour + HOUR_MS, to)
    const points = [hour, ...runs.filter(run => run.start >= hour && run.start < end).map(run => run.start)]
    const peak = Math.max(...points.map(at => runs.filter(run => run.start <= at && run.end > at).length))
    hours.push(`${clock(hour)} ${peak}`)
  }
  return `Concurrent stage runs (peak per hour): ${hours.join('; ')}`
}

/** Stage runs still open at the alarm, with what their sessions spent in the window. A run's
 * usage is only attributed when it ends, so these tokens are missing from the task figures.
 * A run closed after the alarm was open at it; one never closed counts only while it runs. */
function openRuns(db: Facts, from: number, to: number): string {
  // Without statistics SQLite otherwise walks all task events via the source index.
  // NOT INDEXED still allows rowid lookups for the two indexed candidate ranges.
  const runs = db.prepare(`SELECT t.title, COALESCE(n.name, r.node_id) AS node, e.started_at AS startedAt,
      (SELECT COALESCE(SUM(${headline('m.')}), 0) FROM model_requests m WHERE m.root_session_id = e.session_id AND m.at > ? AND m.at <= ?) AS tokens,
      EXISTS(SELECT 1 FROM task_node_visits v JOIN agent_interactions q ON q.scope_kind = 'workflow-stage' AND q.scope_id = r.task_id
        AND q.scope_version = v.node_id || ':' || v.arrived_at AND q.status = 'pending' WHERE v.id = r.visit_id) AS formPending
    FROM token_usage_events e NOT INDEXED JOIN task_stage_records r ON r.id = e.ref_id LEFT JOIN tasks t ON t.id = e.source_id
    LEFT JOIN workflow_nodes n ON n.id = r.node_id
    WHERE e.rowid IN (
      SELECT rowid FROM token_usage_events WHERE ended_at > ?
      UNION ALL
      SELECT rowid FROM token_usage_events WHERE source = 'task' AND ended_at IS NULL)
      AND e.source = 'task' AND e.started_at <= ?
      AND (e.ended_at > ? OR (e.ended_at IS NULL AND r.status = 'running'))
    ORDER BY tokens DESC, e.started_at, e.rowid`)
    .all(from, to, to, to, to) as Array<{ title: string | null; node: string | null; startedAt: number; tokens: number; formPending: number }>
  return `Open stage runs at alarm: ${runs.length}${runs.map(run => `; "${run.title ?? ''}" ${run.node ?? '-'} open since ${clock(run.startedAt)}, ${tokens(run.tokens)} in window${run.formPending ? ', form pending' : ''}`).join('')}`
}

function paceCauseSnapshot(alarm: PaceAlarm): string {
  const to = alarm.since, from = to - PACE_WINDOW_MS
  const lines = [`Pace alarm ${alarm.providerId} (account ${alarm.accountKey}) fired ${clock(to)} Taipei. Window ${clock(from)}–${clock(to)}.`]
  lines.push(ledgerLine(from, to))
  lines.push(concurrentRuns(db, from, to))
  lines.push(openRuns(db, from, to))

  const lanes = db.prepare(`SELECT COALESCE(lane, '-') AS lane, SUM(${headline()}) AS tokens FROM model_requests
    WHERE at > ? AND at <= ? GROUP BY lane ORDER BY tokens DESC`).all(from, to) as Array<{ lane: string; tokens: number }>
  lines.push(`Tokens by lane: ${lanes.map(row => `${row.lane} ${tokens(row.tokens)}`).join('; ') || 'none recorded'}`)

  const subagents = db.prepare(`SELECT stage_record_id AS recordId, COUNT(DISTINCT CASE WHEN depth > 0 THEN thread_id END) AS n FROM model_requests
    WHERE at > ? AND at <= ? AND stage_record_id IS NOT NULL GROUP BY stage_record_id`).all(from, to) as Array<{ recordId: string; n: number }>
  if (subagents.length) {
    const counts = subagents.map(row => row.n)
    lines.push(`Sub-agents per stage run: ${subagents.length} runs, average ${(counts.reduce((a, b) => a + b, 0) / counts.length).toFixed(1)}, max ${Math.max(...counts)}`)
  } else lines.push('Sub-agents per stage run: no stage runs recorded')

  const topTasks = db.prepare(`SELECT r.task_id AS taskId, t.title, SUM(${headline('r.')}) AS tokens,
    COALESCE(w.rework_rounds, 0) AS rework FROM model_requests r LEFT JOIN tasks t ON t.id = r.task_id LEFT JOIN work_units w ON w.task_id = r.task_id
    WHERE r.at > ? AND r.at <= ? AND r.task_id IS NOT NULL GROUP BY r.task_id ORDER BY tokens DESC LIMIT ?`).all(from, to, TOP) as Array<{ taskId: string; title: string | null; tokens: number; rework: number }>
  lines.push('Top tasks by tokens:', ...topTasks.length ? topTasks.map(row => `- ${row.taskId} "${row.title ?? ''}" ${tokens(row.tokens)}, rework rounds ${row.rework}`) : ['- none'])

  const topStages = db.prepare(`SELECT COALESCE(n.name, r.node_id) AS name, COUNT(DISTINCT r.stage_record_id) AS runs, SUM(${headline('r.')}) AS tokens
    FROM model_requests r LEFT JOIN workflow_nodes n ON n.id = r.node_id
    WHERE r.at > ? AND r.at <= ? AND r.node_id IS NOT NULL GROUP BY COALESCE(n.name, r.node_id) ORDER BY tokens DESC LIMIT ?`).all(from, to, TOP) as Array<{ name: string; runs: number; tokens: number }>
  lines.push('Top stages by tokens:', ...topStages.length ? topStages.map(row => `- ${row.name}: ${tokens(row.tokens)} over ${row.runs} runs`) : ['- none'])

  const changes = db.prepare(`SELECT occurred_at AS at, category, title FROM change_records WHERE occurred_at > ? AND occurred_at <= ? ORDER BY occurred_at`)
    .all(to - CHANGE_WINDOW_MS, to) as Array<{ at: number; category: string; title: string }>
  lines.push('Change records, last 24h:', ...changes.length ? changes.map(row => `- ${clock(row.at)} [${row.category}] ${row.title}`) : ['- none'])

  const settings = SETTINGS_FILES.flatMap(file => {
    try {
      const mtime = host.settingModifiedAt(file)
      return mtime > to - CHANGE_WINDOW_MS && mtime <= to ? [`- ${file} saved ${clock(mtime)}`] : []
    } catch { return [] }
  })
  lines.push('Settings saved, last 24h:', ...settings.length ? settings : ['- none'])
  return lines.join('\n')
}

return paceCauseSnapshot
}
