import fs, { existsSync, statfsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { ArtifactPruneSummary, DiskCleanupHost, DiskCleanupChatWait, DiskCleanupRecord, DiskCleanupStatus, DiskSample, DiskCleanupOutcome } from './host'
import { wasm } from './accounting-wasm.json'
import storage from './storage.sql?raw'

export type { ArtifactPruneSummary, DiskCleanupHost } from './host'

interface DiskPolicy {
  memory: WebAssembly.Memory
  failed_chat_sql(): number
  failed_chat_size(): number
  artifact_valid(freed: number, domainsObject: boolean): number
  artifact_count(deleted: number, rows: number): number
  simulation_valid(percent: number): number
  available_bytes(blocks: number, size: number, total: number, percent: number): number
  warn(a: bigint, b: bigint, c: bigint, d: bigint): number
  recent(now: number, at: number): number
  poll(): number
  settle_grace(): number
  ready_to_settle(workflow: boolean, chats: number, turns: number, running: boolean, completed: number, at: number): number
  after_prune(recovering: boolean, busy: boolean, freed: boolean, remoteDone: boolean, elapsed: number): number
  interval(): number
  outcome(total: number, freed: number, below: boolean): number
  threshold(): number
  cooldown(): number
  escalation(): number
  meaningful(total: number): number
  total(blocks: number, available: number, size: number): number
  usage(blocks: number, available: number): number
  pressure(usage: number, available: number, hasLine: boolean, line: number): number
  below(usage: number, available: number, hasLine: boolean, line: number): number
  max_tasks_per_day(): number
  day_start(now: number): number
  episode(at: number, usage: number, below: number, started: number, finished: number, previous: number, freed: boolean,
    nothing: boolean, notified: number, warned: number, capped: number, capReported: number): number
  recovered(worktrees: boolean, diskCheck: boolean, start: number, end: number, at: number, bytes: number): number
  deduction(before: number, after: number, worktrees: number, other: number, history: number): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const createPolicy = () => new WebAssembly.Instance(compiled).exports as unknown as DiskPolicy
const policy = createPolicy()
const failedChatSql = Buffer.from(policy.memory.buffer, policy.failed_chat_sql(), policy.failed_chat_size()).toString()
function errorChannel() {
  let warnings: DiskPolicy | undefined
  return (message: string) => {
    const digest = createHash('sha256').update(message, 'utf16le').digest()
    warnings ??= createPolicy()
    return !!warnings.warn(digest.readBigInt64LE(0), digest.readBigInt64LE(8), digest.readBigInt64LE(16), digest.readBigInt64LE(24))
  }
}

export const DISK_CLEANUP_THRESHOLD_PERCENT = policy.threshold()
export const DISK_POLL_MS = policy.poll()
export const PRUNE_INTERVAL_MS = policy.interval()
export const SETTLE_GRACE_MS = policy.settle_grace()
export const COOLDOWN_MS = policy.cooldown()
export const ESCALATION_POINTS = policy.escalation()
export const MAX_TASKS_PER_DAY = policy.max_tasks_per_day()
export const SKILL_PATH = '~/.codex/skills/disk-space-recovery/SKILL.md'
export const meaningfulFreedBytes = (total: number) => policy.meaningful(total)

export interface DiskCleanupDeps {
  prune: () => Promise<ArtifactPruneSummary | null>
  statfs: (path: string) => { blocks: number; bavail: number; bsize: number }
  path: () => string
  now: () => number
  createTask: (input: { title: string; notes: string }) => string
  close: (taskId: string, summary: string) => void
  notify: (record: DiskCleanupRecord, title: string, message: string) => void
  log: (message: string, detail?: unknown) => void
}
interface State {
  enabled: number; last_sample_at: number | null; last_path: string | null; last_total_bytes: number | null
  last_available_bytes: number | null; last_used_percent: number | null; last_simulated: number | null; last_below_at: number | null
}
interface Run {
  rowid: number; id: string; kind: 'task' | 'notice'; task_id: string | null; triggered_at: number; path: string
  total_bytes: number; available_bytes: number; used_percent: number; baseline_available_bytes: number | null
  latest_used_percent: number | null; status: 'open' | 'closed'; outcome: DiskCleanupOutcome | null
  finished_at: number | null; freed_bytes: number | null; final_used_percent: number | null; simulated: number; chat_failed?: number; chat_wait: string | null; pending_prune: string | null
}
const record = (r: Run): DiskCleanupRecord => ({ id: r.id, kind: r.kind, taskId: r.task_id, triggeredAt: r.triggered_at,
  usedPercent: r.used_percent, availableBytes: r.available_bytes, totalBytes: r.total_bytes, status: r.status,
  outcome: r.outcome, finishedAt: r.finished_at, freedBytes: r.freed_bytes, finalUsedPercent: r.final_used_percent,
  chatWait: r.kind === 'task' && r.status === 'open' && r.chat_wait ? JSON.parse(r.chat_wait) as DiskCleanupChatWait : null,
  chatFailed: !!r.chat_failed, simulated: !!r.simulated })
const gb = (bytes: number) => (bytes / 1e9).toFixed(1)
const time = (at: number) => new Date(at).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
const titleFor = (sample: DiskSample) => `磁碟清理：使用率 ${Math.round(sample.usedPercent)}%`
const reading = (s: DiskSample) => `最新量測：${time(s.at)} 使用率 ${Math.round(s.usedPercent)}%，可用 ${gb(s.availableBytes)} GB。`
function notesFor(s: DiskSample, line: number | undefined, pruned?: ArtifactPruneSummary | null, platform = process.platform): string {
  const measurement = `Atelier 偵測到這台主機的資料磁碟使用率達 ${Math.round(s.usedPercent)}%（${line == null ? '門檻 90%' : `可用空間低於警戒線 ${gb(line)} GB`}）${s.simulated ? '（模擬量測，用於驗證）' : ''}。
量測時間 ${time(s.at)}：Atelier 資料夾所在磁碟（${s.path}）總容量 ${gb(s.totalBytes)} GB，可用 ${gb(s.availableBytes)} GB。`
  if (platform === 'win32') {
    const retention = s.simulated ? '模擬量測未執行自動清理。' : pruned
      ? `本輪自動清理回報釋出 ${(pruned.freedBytes / 1024 ** 3).toFixed(1)} GiB。` : ''
    return `${measurement}

這是 Windows 主機，請依序處理。
1. 先花最多 15 分鐘做唯讀盤點。量各磁碟根目錄與使用者資料夾第一層、Atelier 工作資料夾的 jobs、host、host-data、subscription-lanes 與記錄檔、桌面 App 的 updates、pagefile.sys、hiberfil.sys、Windows Update 與 WinSxS 的大小。列出最近 7 天增加最多的類別，對照記憶體警告時段與分頁檔大小。查不到的資料請說明原因。
2. 使用者開啟自動清理時已授權直接清理確認可重建且沒有程式在使用的資料。不確定就跳過。不要結束別人的程序，也不要改分頁檔、休眠或系統設定。
3. 原始碼、未提交的工作、對話與帳號資料、憑證、瀏覽器設定檔、Simulator 資料和備份一律不動。工作目錄、jobs 與 host 版本只量大小，這些由 Atelier 自己管理，請不要手動刪除。
4. 請用繁體中文向使用者回報清理前後的可用 GiB、釋出 GiB、各類別大小與成長來源、清掉的類別、各未清項目與原因。需要使用者決定的項目請編號列出。只列類別與大小，不列私人檔名。

${retention}對話結束 10 分鐘後，Atelier 會自己量測結果並關閉這個任務。

${reading(s)}`
  }
  const skippedExtensions = [['artifact-retention', '建置產物清理'], ['worktree-caches', '工作目錄快取清理'], ['agent-outputs', '代理輸出封存']]
    .filter(([key]) => pruned?.skipped[key] === 'extension-unavailable').map(([, label]) => label)
  let retention = ''
  if (s.simulated) retention = '模擬量測未執行自動清理。'
  else if (pruned) retention = skippedExtensions.length
    ? `本輪自動保留作業回報釋出 ${gb(pruned.freedBytes)} GB。${skippedExtensions.join('、')}擴充未啟用，已略過。`
    : `Atelier 已先自動清理舊的 daemon 發布版本、TestFlight 建置、CI 工作目錄，已結束任務工作目錄裡可重建的依賴與快取，已結束、閒置且已完整推送的整個工作目錄${pruned.failures?.['agent-outputs'] ? '' : '，以及已結束且超過 14 天的代理輸出檔（先封存到 B2）'}，釋出 ${gb(pruned.freedBytes)} GB。`
  return `${measurement}

請依 ${SKILL_PATH} 處理：先手動執行既有的 task-cache-recycler，看它的報告；仍不足再做有範圍的診斷，只清確認可重建、而且沒有在使用的資料。

${retention}這些由 Atelier 自己管理，請不要手動刪除。${pruned?.failures?.['agent-outputs'] ? '\n代理輸出封存失敗，來源檔仍保留；請查看封存報告並修復封存流程。' : ''}

使用者開啟自動清理時已授權：確認可重建且未使用的資料可以直接清，不必先問。原始碼、未提交的工作、對話與帳號資料、憑證、Simulator 資料和備份一律不動。

不要等使用者回覆；不確定的項目跳過，列在最後的報告。最後用繁體中文回報：各大類的大小、實際清掉哪些類別、清理前後的 df 可用空間、沒處理的項目與原因。對話結束 10 分鐘後，Atelier 會自己量測結果並關閉這個任務。

${reading(s)}`
}
const runChild = promisify(execFile)
export function combinePruneSummaries(...summaries: Array<ArtifactPruneSummary | null>): ArtifactPruneSummary | null {
  const available = summaries.filter((summary): summary is ArtifactPruneSummary => summary !== null)
  if (!available.length) return null
  return available.reduce((total, summary) => ({ freedBytes: total.freedBytes + summary.freedBytes, deleted: total.deleted + summary.deleted, skipped: { ...total.skipped, ...summary.skipped },
    ...(total.failures || summary.failures ? { failures: { ...total.failures, ...summary.failures } } : {}) }), { freedBytes: 0, deleted: 0, skipped: {} })
}

export function sampleDisk(deps: Pick<DiskCleanupDeps, 'statfs' | 'path' | 'now'>, simulateUsedPercent?: number): DiskSample {
  validateSimulation(simulateUsedPercent)
  const path = deps.path(), { blocks, bavail, bsize } = deps.statfs(path)
  const totalBytes = [blocks, bavail, bsize].every(Number.isFinite) ? policy.total(blocks, bavail, bsize) : NaN
  if (!Number.isFinite(totalBytes)) throw new Error('Invalid disk capacity sample')
  return { at: deps.now(), path, totalBytes,
    availableBytes: policy.available_bytes(bavail, bsize, totalBytes, simulateUsedPercent ?? NaN),
    usedPercent: simulateUsedPercent ?? policy.usage(blocks, bavail), ...(simulateUsedPercent == null ? {} : { simulated: true }) }
}
function validateSimulation(value?: number): void {
  if (value !== undefined && (typeof value !== 'number' || !policy.simulation_valid(value))) throw new TypeError('模擬使用率必須介於 0 到 100。')
}
function noticeText(r: Pick<Run, 'outcome' | 'used_percent' | 'available_bytes' | 'chat_wait'>): { title: string; message: string } {
  if (r.outcome === 'waiting_account') {
    const wait = r.chat_wait ? JSON.parse(r.chat_wait) as DiskCleanupChatWait : null
    return { title: '磁碟清理在等可用帳號', message: `清理對話正在等待可用額度，等 ${wait?.accounts.join('、') || '帳號'} 有額度後會自動繼續${wait?.resumeAt != null ? `（約 ${time(wait.resumeAt)}）` : ''}。` }
  }
  return r.outcome === 'cap' ? { title: '磁碟清理已達今日上限', message: `24 小時內已開 4 次清理任務，使用率仍 ${Math.round(r.used_percent)}%。暫停自動清理，請查看最近一次的清理結果。` }
    : { title: '磁碟清理沒有釋出空間', message: `使用率 ${Math.round(r.used_percent)}%，剩 ${gb(r.available_bytes)} GB。上次清理找不到可安全刪除的資料，暫不再自動開清理任務；冷卻 6 小時後，磁碟回到清理門檻以下再升高、或使用率再升高 3 個百分點時會再試。` }
}
function measured(run: Run, sample: DiskSample, below: boolean) {
  const base = run.baseline_available_bytes ?? run.available_bytes, freed = sample.availableBytes - base
  const outcome = (['freed', 'below_threshold', 'nothing_freed'] as const)[policy.outcome(sample.totalBytes, freed, below)]
  const summary = outcome === 'freed'
    ? `清理完成：可用空間 ${gb(base)} GB → ${gb(sample.availableBytes)} GB（釋出 ${gb(freed)} GB），使用率 ${Math.round(100 - base / run.total_bytes * 100)}% → ${Math.round(sample.usedPercent)}%。`
    : outcome === 'below_threshold'
      ? `清理結束：使用率 ${Math.round(run.used_percent)}% → ${Math.round(sample.usedPercent)}%，已回到清理門檻以下（可用 ${gb(run.available_bytes)} GB → ${gb(sample.availableBytes)} GB）。清理對話開始後的變化 ${freed >= 0 ? '+' : ''}${gb(freed)} GB。`
      : `清理結束，但沒有釋出明顯空間（${freed >= 0 ? '+' : ''}${gb(freed)} GB）。使用率 ${Math.round(sample.usedPercent)}%。`
  return { freed, outcome, summary }
}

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
    let data: Buffer
    try {
      const stat = fs.lstatSync(path)
      // The writer rotates at 2 MiB plus the last record.
      if (!stat.isFile() || stat.size > 4 * 1024 ** 2) continue
      data = fs.readFileSync(path)
    } catch { continue }
    // Decode just the current record, even for a large history of tiny rows.
    for (let pos = 0; pos < data.length;) {
      while (pos < data.length && data[pos] === 10) pos++
      if (pos === data.length) break
      const next = data.indexOf(10, pos)
      const line = data.toString('utf8', pos, next < 0 ? data.length : next)
      pos = next < 0 ? data.length : next + 1
      try {
        const row = JSON.parse(line)
        if (typeof row.freedBytes !== 'number') continue
        bytes += policy.recovered(row.domain === 'worktree-caches', row.source === 'disk-check',
          start, end, Date.parse(row.at), row.freedBytes)
      } catch { /* A torn history line is not evidence. */ }
    }
  }
  return bytes
}

function retentionGain(host: DiskCleanupHost, pending: Pending, sample: DiskSample, recovering: boolean): number {
  const history = recovering ? recoveredBytes(host.dataPath(), pending.at, sample.at) : 0
  return policy.deduction(pending.before, sample.availableBytes, pending.worktrees, pending.other, history)
}

// Keep the pre-prune sample on the open run. A restart can see both the saved
// summary and its history line, or just one of them. Never add the two together.
function pruneAccounting(host: DiskCleanupHost, sample: DiskSample, starting: boolean,
  onWriteFailure: (error: unknown) => void) {
  const sql = host.db
  const row = sql().prepare(`SELECT id,task_id,pending_prune,latest_used_percent FROM disk_cleanup_runs
    WHERE kind='task' AND status='open'`).get() as { id: string; task_id: string; pending_prune: string | null; latest_used_percent: number | null } | undefined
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
    taskId: row.task_id,
    previousUsage: row.latest_used_percent,
    record(domain: 'worktrees' | 'other', bytes: number) {
      if (!bytes) return
      pending[domain] += bytes
      save()
    },
    settle(after: DiskSample) {
      const gain = retentionGain(host, pending, after, recovering)
      // Consume the checkpoint and adjust the same task in one conditional write.
      return sql().prepare(`UPDATE disk_cleanup_runs SET pending_prune=NULL,
        baseline_available_bytes=COALESCE(baseline_available_bytes,available_bytes)+?,
        latest_at=?,latest_available_bytes=?,latest_used_percent=?
        WHERE id=? AND status='open' AND pending_prune IS ?`)
        .run(gain, after.at, after.availableBytes, after.usedPercent, id, previous).changes === 1
    }
  }
}

function diskFull(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'SQLITE_FULL' || code === 'ENOSPC'
}

function pressureThrottle(host: DiskCleanupHost, deps: DiskCleanupDeps) {
  const dir = join(host.dataPath(), 'artifact-retention')
  const marker = join(dir, 'disk-pressure-prune.json')
  let lastStartedAt: number | undefined
  let consecutiveErrors = 0
  let warned = false
  const recent = (at: number, time?: number) => typeof time === 'number' && !!policy.recent(at, time)
  return {
    due(at: number) {
      if (recent(at, lastStartedAt)) return false
      try { return !recent(at, JSON.parse(fs.readFileSync(marker, 'utf8')).finishedAt) }
      catch { return true }
    },
    failed(start: number) {
      if (++consecutiveErrors >= 2) lastStartedAt = start
    },
    finished(start: number, summary: ArtifactPruneSummary) {
      if (summary.failures?.['worktree-caches'] === 'no-report') return this.failed(start)
      consecutiveErrors = 0
      const skipped = summary.skipped['worktree-caches']
      if (skipped === 'cleanup-busy' || skipped === 'refs-unavailable' || skipped === 'extension-unavailable'
        || summary.failures?.['worktree-caches'] === 'stopped') return
      const temp = marker + '.' + randomUUID() + '.tmp'
      try {
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(temp, JSON.stringify({ finishedAt: deps.now() }), { mode: 0o600, flag: 'wx' })
        fs.renameSync(temp, marker)
        lastStartedAt = undefined
      } catch (error) {
        try { fs.unlinkSync(temp) } catch { /* Temp file was never created. */ }
        lastStartedAt = start
        if (!warned) { warned = true; deps.log('pressure marker unavailable', (error as NodeJS.ErrnoException).code) }
      }
    }
  }
}

/** The host provides its existing task operations and current SQLite connection. */
export function createDiskCleanupService(host: DiskCleanupHost, platform = process.platform) {
  return createService(host, undefined, platform)
}

interface Installation { disposed: boolean; stops: Set<() => void> }
function createService(host: DiskCleanupHost, installation?: Installation, platform = process.platform) {
  const sql = host.db
  // Hosts without the warning line keep the original 90% usage threshold.
  const taskLine = (sample: DiskSample) => host.taskFreeBytes?.(sample.totalBytes)
  const belowTaskLine = (sample: DiskSample) => {
    const line = taskLine(sample)
    return !!policy.below(sample.usedPercent, sample.availableBytes, line != null, line ?? 0)
  }
  const state = () => sql().prepare('SELECT * FROM disk_cleanup_state WHERE id=1').get() as State
  const latestTask = () => sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE kind='task' ORDER BY rowid DESC LIMIT 1").get() as Run | undefined
  async function pruneBeforeCleanup(
    prune = () => host.pruneWorktrees(),
    saveOther = (_bytes: number) => {},
    active = () => true
  ): Promise<ArtifactPruneSummary | null> {
    // Launch both independent children on the same poll. Only the archive waits.
    const [artifacts, worktrees] = await Promise.all([
      pruneArtifactRoots().then(result => { saveOther(result?.freedBytes ?? 0); return result }),
      prune()
    ])
    const outputs = active() ? await host.archiveAgentOutputs().catch(() => ({
      freedBytes: 0, deleted: 0, skipped: {}, failures: { 'agent-outputs': 'archive-failed' }
    })) : null
    saveOther(outputs?.freedBytes ?? 0)
    const combined = combinePruneSummaries(artifacts, worktrees, outputs)
    // An archive result cannot prove that the worktree child returned a report.
    if (!worktrees && combined) combined.failures = { ...combined.failures, 'worktree-caches': 'no-report' }
    return combined
  }

  const firstPruneError = errorChannel()
  async function pruneArtifactRoots(): Promise<ArtifactPruneSummary | null> {
    try {
      const repo = host.sourceRepository()
      const repositoryOptional = !repo && !!host.artifactRetentionRepositoryOptional
      if (!repositoryOptional && platform === 'win32' && !repo) {
        return { freedBytes: 0, deleted: 0, skipped: { 'artifact-retention': 'data-path-missing' } }
      }
      if (!repositoryOptional && (!repo || !existsSync(join(repo, 'scripts/artifact-retention.mjs')))) throw new Error('Artifact retention script unavailable')
      // Without a checkout the host substitutes its bundled retention CLI for this script name; no repo means no live commit.
      const liveCommit = repo ? host.bundleCommit() : null
      const args = repo ? [join(repo, 'scripts/artifact-retention.mjs'), '--json', '--data', host.dataPath(), '--repo', repo]
        : ['scripts/artifact-retention.mjs', '--json', '--data', host.dataPath()]
      const { stdout } = await (host.runChild ?? runChild)(process.execPath, [...args, ...(liveCommit ? ['--live-commit', liveCommit] : [])], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20 * 60_000, maxBuffer: 16 * 1024 ** 2
      })
      const output = stdout.trim()
      const report = JSON.parse(output.slice(output.lastIndexOf('\n') + 1)) as {
        freedBytes: number; domains: Record<string, { status: string; reason?: string; deleted: unknown[] }>
      }
      if (typeof report.freedBytes !== 'number' || !policy.artifact_valid(report.freedBytes, !!report.domains && typeof report.domains === 'object' && !Array.isArray(report.domains))) throw new Error('Invalid artifact retention report')
      const summary: ArtifactPruneSummary = { freedBytes: report.freedBytes, deleted: 0, skipped: {} }
      for (const [domain, result] of Object.entries(report.domains)) {
        summary.deleted = policy.artifact_count(summary.deleted, Array.isArray(result.deleted) ? result.deleted.length : -1)
        if (summary.deleted < 0) throw new Error('Invalid artifact retention report')
        if (result.status === 'skipped') summary.skipped[domain] = result.reason ?? 'unknown'
      }
      return summary
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (firstPruneError(message)) console.warn('[disk-cleanup]', 'artifact prune failed', message)
      return null
    }
  }
  function recordSample(sample: DiskSample): void {
    sql().prepare(`UPDATE disk_cleanup_state SET last_sample_at=?,last_path=?,last_total_bytes=?,last_available_bytes=?,last_used_percent=?,last_simulated=?,last_below_at=CASE WHEN ?=1 THEN ? ELSE last_below_at END WHERE id=1`)
      .run(sample.at, sample.path, sample.totalBytes, sample.availableBytes, sample.usedPercent, Number(!!sample.simulated), Number(belowTaskLine(sample)), sample.at)
  }
  const defaults: DiskCleanupDeps = {
    statfs: statfsSync, path: host.dataPath, now: Date.now, createTask: host.createTask, prune: () => host.pruneWorktrees(),
    close: host.closeTask, notify: host.notify,
    log: (message, detail) => console.info('[disk-cleanup]', message, detail ?? '')
  }
  function taskChats(taskId: string): Array<{ id: string; rail_state: string | null }> {
    return sql().prepare('SELECT id,rail_state FROM conversations WHERE task_id=? AND task_record_id IS NULL').all(taskId) as Array<{ id: string; rail_state: string | null }>
  }
  /** A cleared rail item is presentation only; the latest durable outcome still guards completion. */
  function latestTurnState(conversationId: string): { interrupted_at: number | null; failed: number } | undefined {
    return sql().prepare(`SELECT t.interrupted_at, EXISTS(SELECT 1 FROM token_usage_events u WHERE u.source='chat' AND u.ref_id=t.draft_message_id AND u.status='failed') AS failed
      FROM chat_turns t WHERE t.conversation_id=? ORDER BY t.started_at DESC,t.rowid DESC LIMIT 1`).get(conversationId) as { interrupted_at: number | null; failed: number } | undefined
  }
  function getDiskCleanupStatus(): DiskCleanupStatus {
    const s = state()
    const rows = sql().prepare('SELECT * FROM disk_cleanup_runs ORDER BY rowid DESC LIMIT 20').all() as Run[]
    return { ...(platform === 'win32' ? { available: true } : {}), enabled: !!s.enabled, thresholdPercent: DISK_CLEANUP_THRESHOLD_PERCENT,
      lastSample: s.last_sample_at == null ? null : { at: s.last_sample_at, path: s.last_path!, totalBytes: s.last_total_bytes!, availableBytes: s.last_available_bytes!, usedPercent: s.last_used_percent!, ...(s.last_simulated ? { simulated: true } : {}) },
      records: rows.map(r => record({ ...r, chat_failed: Number(r.status === 'open' && !!r.task_id && !!sql().prepare(failedChatSql).get(r.task_id)) })) }
  }
  function saveDiskCleanupSettings(input: { enabled: boolean }): DiskCleanupStatus {
    if (!input || typeof input.enabled !== 'boolean' || Object.keys(input).some(key => key !== 'enabled')) throw new TypeError('自動清理開關必須是布林值。')
    sql().prepare('UPDATE disk_cleanup_state SET enabled=?,enabled_changed_at=? WHERE id=1').run(Number(input.enabled), Date.now())
    console.info('[disk-cleanup]', `enabled=${input.enabled}`)
    return getDiskCleanupStatus()
  }
  function diskCleanupAttention(): { key: string; version: string; taskId: string | null; title: string; message: string } | null {
    const s = state()
    if (!s.enabled) return null
    const last = latestTask()
    if (!last) return null
    const notice = sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE kind='notice' AND rowid>? ORDER BY rowid DESC LIMIT 1").get(last.rowid) as Run | undefined
    if (notice?.outcome === 'waiting_account' && (last.status !== 'open' || !last.chat_wait)) return null
    if (!notice || (s.last_below_at != null && s.last_below_at >= notice.triggered_at)) return null
    return { key: `disk-cleanup:${notice.id}`, version: 'v1', taskId: notice.task_id,
      ...noticeText(notice.outcome === 'waiting_account' ? { ...notice, chat_wait: last.chat_wait } : notice) }
  }
  // The worker can sample before the first-turn sync arrives. Undo only the
  // provisional changes at or after dispatch. Retention credits are applied
  // separately by pruneAccounting and must survive this correction.
  function freezeRemoteBaseline(run: Run, startedAt: number): void {
    sql().transaction(() => {
      const delta = sql().prepare(`SELECT SUM(delta_bytes) FROM disk_cleanup_baseline_changes
        WHERE run_id=? AND sampled_at>=?`).pluck().get(run.id, startedAt) as number | null
      if (delta) {
        run.baseline_available_bytes = (run.baseline_available_bytes ?? run.available_bytes) - delta
        sql().prepare("UPDATE disk_cleanup_runs SET baseline_available_bytes=? WHERE id=? AND status='open'")
          .run(run.baseline_available_bytes, run.id)
      }
      sql().prepare('DELETE FROM disk_cleanup_baseline_changes WHERE run_id=?').run(run.id)
    })()
  }
  function advanceBaseline(run: Run, sample: DiskSample): void {
    const delta = sample.availableBytes - (run.baseline_available_bytes ?? run.available_bytes)
    if (delta && host.remoteChatStartedAt) {
      sql().prepare('INSERT INTO disk_cleanup_baseline_changes(run_id,sampled_at,delta_bytes) VALUES(?,?,?)')
        .run(run.id, sample.at, delta)
    }
    sql().prepare('UPDATE disk_cleanup_runs SET baseline_available_bytes=? WHERE id=?').run(sample.availableBytes, run.id)
  }
  // A dispatch can arrive while retention is awaiting a child. Save this
  // reading before yielding, even when the child never returns.
  function checkpointBeforePrune(sample: DiskSample): void {
    if (!host.remoteChatStartedAt) return
    const run = sql().prepare("SELECT * FROM disk_cleanup_runs WHERE kind='task' AND status='open'").get() as Run | undefined
    if (!run?.task_id || host.remoteChatStartedAt(run.task_id) !== undefined) return
    const task = host.readTask(run.task_id)
    if (!task || task.status === 'done' || task.status === 'canceled') return
    // On restart this reading can already include retained bytes. Settlement
    // adds the full deduction later, so exclude that portion from this delta.
    const prior = run.pending_prune ? retentionGain(host, JSON.parse(run.pending_prune), sample, true) : 0
    advanceBaseline(run, { ...sample, availableBytes: sample.availableBytes - prior })
  }
  function flushRemoteClosures(): void {
    const report = host.reportRemoteClosure
    if (!report) return
    const pending = sql().prepare(`SELECT r.* FROM disk_cleanup_pending_closures p
      JOIN disk_cleanup_runs r ON r.id=p.run_id ORDER BY r.rowid`).all() as Run[]
    for (const run of pending) {
      if (!report(record(run))) break
      sql().prepare('DELETE FROM disk_cleanup_pending_closures WHERE run_id=?').run(run.id)
    }
  }
  function finish(run: Run, sample: DiskSample, outcome: DiskCleanupOutcome, report = false): void {
    sql().prepare('DELETE FROM disk_cleanup_baseline_changes WHERE run_id=?').run(run.id)
    const closed = sql().prepare(`UPDATE disk_cleanup_runs SET status='closed',outcome=?,finished_at=?,final_available_bytes=?,final_used_percent=?,freed_bytes=? WHERE id=? AND status='open'`)
      .run(outcome, sample.at, sample.availableBytes, sample.usedPercent, measured(run, sample, belowTaskLine(sample)).freed, run.id)
    if (closed.changes && report && host.reportRemoteClosure) {
      sql().prepare('INSERT INTO disk_cleanup_pending_closures(run_id) VALUES(?)').run(run.id)
    }
  }
  function insertRun(kind: 'task' | 'notice', taskId: string | null, sample: DiskSample, outcome: DiskCleanupOutcome | null): Run {
    const id = randomUUID()
    sql().prepare(`INSERT INTO disk_cleanup_runs(id,kind,task_id,triggered_at,path,total_bytes,available_bytes,used_percent,baseline_available_bytes,latest_at,latest_available_bytes,latest_used_percent,status,outcome,finished_at,simulated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, kind, taskId, sample.at, sample.path, sample.totalBytes, sample.availableBytes, sample.usedPercent,
      sample.availableBytes, sample.at, sample.availableBytes, sample.usedPercent, kind === 'task' ? 'open' : 'closed', outcome, kind === 'notice' ? sample.at : null, Number(!!sample.simulated))
    return sql().prepare('SELECT rowid,* FROM disk_cleanup_runs WHERE id=?').get(id) as Run
  }
  let generation = 0
  /** Synchronous database decisions plus a shared guard; the partial index guards other processes too. */
  function createDiskCleanupMonitor(overrides: Partial<DiskCleanupDeps> = {}) {
    const deps = { ...defaults, ...overrides }
    const throttle = pressureThrottle(host, deps)
    const startedIn = generation
    const active = () => !installation?.disposed && startedIn === generation && !!state().enabled
    let running = false
    let lastOtherStart: number | undefined
    let worktree: Promise<ArtifactPruneSummary | null> | undefined
    let retry: ((at: number) => Promise<void>) | undefined
    const due = (sample: DiskSample) => {
      const line = host.pressureFreeBytes?.(sample.totalBytes)
      return !sample.simulated && !!policy.pressure(sample.usedPercent, sample.availableBytes, line != null, line ?? 0) && throttle.due(sample.at)
    }
    async function pressurePass(at: number, accounting: ReturnType<typeof pruneAccounting>) {
      async function attempt(start: number) {
        try {
          const result = await deps.prune()
          if (result) {
            accounting?.record('worktrees', result.freedBytes)
            if (active()) throttle.finished(start, result)
          } else throttle.failed(start)
          return result
        } catch (error) {
          throttle.failed(start)
          deps.log('worktree prune failed', error instanceof Error ? error.message : String(error))
          return null
        }
      }
      function worktrees(start: number) {
        worktree = attempt(start).finally(() => { worktree = undefined })
        return worktree
      }
      // A slow archive can span any number of polls. Retain only the
      // totals and latest per-domain reasons, in retry order.
      let retries: ArtifactPruneSummary | null = null
      retry = async start => {
        const result = await worktrees(start)
        if (result) retries = combinePruneSummaries(retries, result)
      }
      let first: ArtifactPruneSummary | null = null
      try {
        const recent = lastOtherStart != null && at >= lastOtherStart && at - lastOtherStart < PRUNE_INTERVAL_MS
        if (overrides.prune || recent) first = await worktrees(at)
        else {
          lastOtherStart = at
          first = await pruneBeforeCleanup(() => worktrees(at), bytes => accounting?.record('other', bytes), active)
        }
      } catch (error) {
        deps.log('artifact prune failed', error instanceof Error ? error.message : String(error))
      } finally {
        retry = undefined
        if (worktree) await worktree
      }
      return combinePruneSummaries(first, retries)
    }
    const firstSampleError = errorChannel()
    const log = (decision: string, s: DiskSample, r: Run) => deps.log(JSON.stringify({ decision, usedPercent: s.usedPercent, availableBytes: s.availableBytes, runId: r.id, taskId: r.task_id }))
    return async (options: { simulateUsedPercent?: number } = {}): Promise<DiskCleanupStatus> => {
      validateSimulation(options.simulateUsedPercent)
      if (startedIn === generation && !installation?.disposed) flushRemoteClosures()
      if (!active()) return getDiskCleanupStatus()
      if (running) {
        // A slow release cleanup or B2 upload owns task decisions, never the next lock probe.
        if (retry && !worktree && options.simulateUsedPercent == null) {
          try {
            const sample = sampleDisk(deps)
            if (due(sample)) await retry(sample.at)
          } catch (error) { deps.log('pressure retry failed', error) }
        }
        return getDiskCleanupStatus()
      }
      running = true
      try {
        let sample: DiskSample
        try { sample = sampleDisk(deps, options.simulateUsedPercent) }
        catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (firstSampleError(message)) deps.log('sample failed', message)
          return getDiskCleanupStatus()
        }
        // A full database must not block the very operation that can free space.
        const starting = due(sample)
        try {
          if (starting && host.remoteChatStartedAt) sql().transaction(() => {
            recordSample(sample)
            checkpointBeforePrune(sample)
          })()
          else recordSample(sample)
        } catch (error) {
          if (!diskFull(error)) throw error
          deps.log('disk full while saving sample')
        }
        let pruned: ArtifactPruneSummary | null = null
        const accounting = sample.simulated ? undefined : pruneAccounting(host, sample, starting,
          error => deps.log('could not save retention result', (error as NodeJS.ErrnoException).code))
        if (starting) {
          const before = sample
          pruned = await pressurePass(before.at, accounting)
          if (!active()) return getDiskCleanupStatus()
          if (pruned) deps.log(pruned.failures && Object.keys(pruned.failures).length ? 'artifact prune failed' : 'artifact prune', JSON.stringify(pruned))
          // Completion can arrive while even a zero-byte pass is in flight.
          const remoteDone = !!accounting && !!host.reportRemoteClosure && host.readTask(accounting.taskId)?.status === 'done'
          const action = policy.after_prune(!!accounting?.recovering, pruned?.skipped['worktree-caches'] === 'cleanup-busy',
            !!pruned?.freedBytes, remoteDone, deps.now() - before.at)
          if (action === 0) return getDiskCleanupStatus()
          if (action === 2) {
            try { sample = sampleDisk(deps) }
            catch (error) {
              deps.log('sample after artifact prune failed', error instanceof Error ? error.message : String(error))
              return getDiskCleanupStatus()
            }
            recordSample(sample)
          }
        }
        if (accounting && !accounting.settle(sample)) return getDiskCleanupStatus()
        const open = sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE status='open' AND kind='task'").get() as Run | undefined
        if (open) {
          if (open.pending_prune) return getDiskCleanupStatus()
          const remoteStart = host.remoteChatStartedAt?.(open.task_id!)
          if (remoteStart !== undefined) freezeRemoteBaseline(open, remoteStart)
          const task = host.readTask(open.task_id!)
          if (!task || task.status === 'canceled') {
            sql().transaction(() => finish(open, sample, task ? 'canceled' : 'deleted'))()
            log(task ? 'canceled' : 'deleted', sample, open)
          } else {
            const chats = taskChats(task.id)
            const turns = sql().prepare(`SELECT COUNT(*) AS count, SUM(t.completed_at IS NULL) AS running, MAX(t.completed_at) AS completed
              FROM chat_turns t JOIN conversations c ON c.id=t.conversation_id WHERE c.task_id=? AND c.task_record_id IS NULL`)
              .get(task.id) as { count: number; running: number; completed: number | null }
            const settled = policy.ready_to_settle(!!task.workflowId, chats.length, turns.count, !!turns.running, turns.completed ?? NaN, sample.at)
              && chats.every(chat => {
                const latest = latestTurnState(chat.id)
                return !['running', 'awaiting_user', 'failed'].includes(chat.rail_state ?? '') && !host.hasPendingChatMessages(chat.id)
                  && !latest?.failed && !latest?.interrupted_at
                  && !sql().prepare("SELECT 1 FROM agent_interactions WHERE scope_id=? AND status='pending'").get(chat.id)
              })
              && !sql().prepare("SELECT 1 FROM agent_interactions WHERE (task_id=? OR scope_id=?) AND status='pending'").get(task.id, task.id)
            if (task.status === 'done' || settled) {
              const result = measured(open, sample, belowTaskLine(sample))
              try { if (task.status !== 'done') deps.close(task.id, result.summary) }
              catch (error) { deps.log('close failed', error instanceof Error ? error.message : String(error)); return getDiskCleanupStatus() }
              sql().transaction(() => finish(open, sample, result.outcome, task.status === 'done'))()
              flushRemoteClosures()
              log(result.outcome, sample, open)
            } else {
              let updated = false, waitChanged = false, waitCleared = false, notice: Run | undefined
              sql().transaction(() => {
                const current = sql().prepare('SELECT chat_wait FROM disk_cleanup_runs WHERE id=?').get(open.id) as Pick<Run, 'chat_wait'>
                const wait = host.chatQuotaWait?.(task.id)
                if (wait !== undefined) {
                  const stored = wait === null ? null : JSON.stringify(wait)
                  if (stored !== current.chat_wait) {
                    sql().prepare('UPDATE disk_cleanup_runs SET chat_wait=? WHERE id=?').run(stored, open.id)
                    waitChanged = true
                    waitCleared = wait === null
                    if (!current.chat_wait && wait !== null) {
                      notice = insertRun('notice', task.id, sample, 'waiting_account')
                      sql().prepare('UPDATE disk_cleanup_runs SET chat_wait=? WHERE id=?').run(stored, notice.id)
                      notice.chat_wait = stored
                    }
                  }
                }
                // Keep the latest pre-execution reading; never credit space freed before dispatch.
                if (!turns.count && remoteStart === undefined) advanceBaseline(open, sample)
                sql().prepare('UPDATE disk_cleanup_runs SET latest_at=?,latest_available_bytes=?,latest_used_percent=? WHERE id=?').run(sample.at, sample.availableBytes, sample.usedPercent, open.id)
                if (Math.round(sample.usedPercent) !== Math.round(accounting?.previousUsage ?? open.latest_used_percent ?? open.used_percent)) {
                  const notes = task.notes ?? '', prefix = '最新量測：'
                  const start = notes.lastIndexOf('\n' + prefix) + 1
                  const end = notes.indexOf('\n', start)
                  const next = start || notes.startsWith(prefix)
                    ? notes.slice(0, start) + reading(sample) + (end < 0 ? '' : notes.slice(end))
                    : notes + '\n' + reading(sample)
                  host.updateTask(task.id, { title: titleFor(sample), notes: next, updatedAt: sample.at })
                  updated = true
                }
              })()
              if (updated || waitChanged) host.taskUpdated(task.id)
              if (updated) log('updated', sample, open)
              if (notice) { const text = noticeText(notice); deps.notify(record(notice), text.title, text.message); log('waiting_account', sample, notice) }
              else if (waitCleared) log('account_available', sample, open)
              return getDiskCleanupStatus()
            }
          }
        }
        if (belowTaskLine(sample)) return getDiskCleanupStatus()
        // An immediate transaction serializes the decision and insertion across connections.
        let created: Run | undefined, notice: Run | undefined
        try { sql().transaction(() => {
          const s = state()
          if (!s.enabled) return
          if (sql().prepare("SELECT 1 FROM disk_cleanup_runs WHERE status='open'").get()) return
          // User follow-ups reopen a finished task while preserving its immutable closure.
          // Keep that user-owned work intact and count it toward the one-open-task limit.
          if (sql().prepare("SELECT 1 FROM disk_cleanup_runs r JOIN tasks t ON t.id=r.task_id WHERE r.kind='task' AND t.status NOT IN ('done','canceled')").get()) return
          const last = latestTask()
          // Read the latest relevant timestamp and existence flags without bringing
          // notice payloads or their pending prune reports into the agent.
          const flags = sql().prepare(`SELECT
            (SELECT triggered_at FROM disk_cleanup_runs WHERE kind='notice' AND outcome!='waiting_account'
              AND rowid > @prior ORDER BY rowid DESC LIMIT 1) AS notified,
            EXISTS(SELECT 1 FROM disk_cleanup_runs WHERE kind='notice' AND outcome='nothing_freed' AND rowid > @prior) AS warned,
            EXISTS(SELECT 1 FROM disk_cleanup_runs WHERE kind='notice' AND outcome='cap' AND rowid > @prior) AS capReported,
            EXISTS(SELECT 1 FROM disk_cleanup_runs WHERE kind='task' AND triggered_at > @since LIMIT 1 OFFSET @offset) AS capped`)
            .get({ prior: last?.rowid ?? null, since: policy.day_start(sample.at), offset: MAX_TASKS_PER_DAY - 1 }) as
              { notified: number | null; warned: number; capReported: number; capped: number }
          const finished = last?.finished_at ?? sample.at
          const action = policy.episode(sample.at, sample.usedPercent, s.last_below_at ?? NaN, last?.triggered_at ?? NaN,
            finished, last?.final_used_percent ?? last?.used_percent ?? NaN, last?.outcome === 'freed',
            last?.outcome === 'nothing_freed', flags.notified ?? finished, flags.warned, flags.capped, flags.capReported)
          if (action !== 1) {
            if (last && (action === 2 || action === 3)) {
              notice = insertRun('notice', last.task_id, sample, action === 2 ? 'nothing_freed' : 'cap')
            }
            return
          }
          const taskId = deps.createTask({ title: titleFor(sample), notes: notesFor(sample, taskLine(sample), pruned, platform) })
          created = insertRun('task', taskId, sample, null)
        }).immediate() } catch (error) {
          if ((error as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE' || !(error instanceof Error)
            || !error.message.includes('disk_cleanup_runs.kind') || !sql().prepare("SELECT 1 FROM disk_cleanup_runs WHERE kind='task' AND status='open'").get()) throw error
          return getDiskCleanupStatus()
        }
        if (created) { host.scheduleTask(created.task_id!, titleFor(sample)); host.taskUpdated(created.task_id!); log('opened', sample, created) }
        if (notice) { const text = noticeText(notice); deps.notify(record(notice), text.title, text.message); log(notice.outcome!, sample, notice) }
        return getDiskCleanupStatus()
      } catch (error) {
        if (!diskFull(error)) throw error
        deps.log('disk full while saving cleanup state')
        return getDiskCleanupStatus()
      } finally { running = false }
    }
  }
  let monitor: ReturnType<typeof createDiskCleanupMonitor> | undefined
  let timer: NodeJS.Timeout | undefined
  function runDiskCleanupCheck(options: { simulateUsedPercent?: number } = {}): Promise<DiskCleanupStatus> {
    validateSimulation(options.simulateUsedPercent)
    monitor ??= createDiskCleanupMonitor()
    return monitor(options)
  }
  function startDiskCleanupMonitor(): () => void {
    if (installation?.disposed) return stopDiskCleanupMonitor
    if (!timer) {
      const run = () => { void runDiskCleanupCheck().catch(error => console.warn('[disk-cleanup]', error instanceof Error ? error.message : 'Monitor failed')) }
      timer = setInterval(run, DISK_POLL_MS)
      timer.unref()
      installation?.stops.add(stopDiskCleanupMonitor)
      run()
    }
    return stopDiskCleanupMonitor
  }
  function stopDiskCleanupMonitor(): void {
    installation?.stops.delete(stopDiskCleanupMonitor)
    generation++
    monitor = undefined
    clearInterval(timer)
    timer = undefined
  }

  return { reportsRemoteClosures: !!host.reportRemoteClosure, status: getDiskCleanupStatus, saveSettings: saveDiskCleanupSettings, attention: diskCleanupAttention,
    check: runDiskCleanupCheck, start: startDiskCleanupMonitor, stop: stopDiskCleanupMonitor,
    createMonitor: createDiskCleanupMonitor, pruneBeforeCleanup, pruneArtifactRoots }
}

export function migrateDiskCleanup(sqlite: ReturnType<DiskCleanupHost['db']>): void {
  sqlite.exec(storage)
  const columns = new Set(sqlite.prepare("SELECT name FROM pragma_table_info('disk_cleanup_runs')").pluck().all())
  if (!columns.has('pending_prune')) sqlite.exec('ALTER TABLE disk_cleanup_runs ADD COLUMN pending_prune TEXT')
  if (!columns.has('chat_wait')) sqlite.exec('ALTER TABLE disk_cleanup_runs ADD COLUMN chat_wait TEXT')
}

export function activate(context: { features: { register(id: string, implementation: object): void }; onDispose(dispose: () => void): void }): void {
  const installation: Installation = { disposed: false, stops: new Set() }
  context.features.register('disk-cleanup', {
    createService: (host: DiskCleanupHost) => createService(host, installation),
    migrate: migrateDiskCleanup
  })
  context.onDispose(() => {
    installation.disposed = true
    for (const stop of installation.stops) stop()
    installation.stops.clear()
  })
}
