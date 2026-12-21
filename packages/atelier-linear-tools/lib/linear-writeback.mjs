/**
 * Pure decisions for mirroring an Atelier task's progress back onto the Linear
 * issue it was imported from. The CLI (`scripts/linear-writeback.mjs`) does the
 * IO; everything here is deterministic so the rules can be tested.
 *
 * Progress only ever moves forward (queued → started → review → done), so a
 * review that sends work back to development does not flap the Linear state.
 * Stage agents retain their detailed acceptance comments. Completion adds a
 * separate short outcome using their retained, structured evidence.
 * Comments are seen by colleagues, so they never name the automation itself.
 */

const RANK = { queued: 0, started: 1, review: 2, done: 3, canceled: 3 }
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?=$|[/?#])/

/** Match the title's own-PR fields in report order, including companion repositories. */
export function pullRequestUrls(records) {
  const seen = new Map()
  function collect(value) {
    if (typeof value !== 'string') return
    const url = value.trim().match(PR_URL)?.[0]
    if (url && !seen.has(url.toLowerCase())) seen.set(url.toLowerCase(), url)
  }
  for (const record of records ?? []) {
    const output = record?.output
    if (record?.status !== 'done' || !output || typeof output !== 'object') continue
    for (const [field, value] of Object.entries(output)) {
      if (field === 'pullRequestUrl' || field === 'prUrl') collect(value)
      if (field === 'companionPullRequests' && Array.isArray(value)) {
        for (const companion of value) collect(companion?.url)
      }
    }
  }
  return [...seen.values()]
}

/**
 * Where the task is, in Linear's terms. A task held by its start time
 * (docs/task-start-time.md) has not started, even though new tasks are
 * created in_progress, until a stage has run.
 */
export function taskPhase(task, records, now = Date.now()) {
  if (task?.status === 'done') return 'done'
  if (task?.status === 'canceled') return 'canceled'
  if (pullRequestUrls(records).length > 0) return 'review'
  if ((records ?? []).length > 0) return 'started'
  if (task?.status === 'in_progress' && !(typeof task.startAt === 'number' && task.startAt > now)) return 'started'
  return 'queued'
}

/** Gleap-synced customer reports are titled "[123] …"; the user closes those themselves. */
export function isCustomerReport(title) {
  return /^\s*\[\d+\]/.test(String(title ?? ''))
}

function stateFor(states, phase) {
  const list = states ?? []
  if (phase === 'started') return list.find((s) => s.type === 'started' && !/review/i.test(s.name)) ?? null
  if (phase === 'review') return list.find((s) => s.type === 'started' && /review/i.test(s.name)) ?? null
  if (phase === 'done') return list.find((s) => s.type === 'completed') ?? null
  return null
}

// Public results use only the existing reader-facing brief. Never serialize
// internal outputs, machine paths or agent handoffs into a colleague's feed.
function publicText(value, limit = 360) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (/(?:\/Users\/|\/home\/|\/tmp\/|file:\/\/|Bearer\s|(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]|gh[pousr]_[A-Za-z0-9]{15}|sk-[A-Za-z0-9]{15}|atelier)/i.test(text)) return ''
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
}

const RESULT = { pass: '通過', fail: '未通過', not_run: '未執行', incomplete: '未完成', info: '紀錄' }
const cell = value => publicText(String(value ?? '—'), 140).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

/** Resolve one current UAT attempt for both prose and remote image read-back.
 * A later failed/rejected attempt on that node invalidates an older approval. */
export function latestAcceptanceRecord(records) {
  const all = [...(records ?? [])].sort((a, b) => (b.completedAt ?? b.createdAt ?? 0) - (a.completedAt ?? a.createdAt ?? 0))
  const isAcceptance = r => ['approved', 'needs_changes', 'rejected'].includes(r.output?.condition) && (r.output?.brief?.checks || r.output?.linearEvidence)
  const nodes = new Set(all.filter(isAcceptance).map(r => r.nodeId).filter(Boolean))
  const latest = all.find(r => isAcceptance(r) || (r.nodeId && nodes.has(r.nodeId)))
  return latest?.status === 'done' && latest.output?.condition === 'approved' && latest.output?.linearEvidence?.status === 'posted' ? latest : null
}

/** Completion is separate from the detailed UAT comment; never infer speed,
 * deployment or passing tests merely from the task's done status. */
export function completionComment({ records, customer = false, acceptanceCommentBody = '' }) {
  const done = [...(records ?? [])].filter(r => r.status === 'done' && r.output)
    .sort((a, b) => (b.completedAt ?? b.createdAt ?? 0) - (a.completedAt ?? a.createdAt ?? 0))
  const latest = done.find(r => r.output.brief)?.output.brief
  const acceptance = latestAcceptanceRecord(records)?.output
  const evidence = acceptance?.brief ?? latest
  const overview = publicText(latest?.overview?.split(/\n\s*\n/)[0])
  const summary = overview || publicText(latest?.summary)
  const lines = [summary || '工作已結束。']
  const displayedMetrics = new Set()

  // These URLs come from a read-back of this issue's acceptance comment, not
  // arbitrary local paths. UAT remains responsible for uploading its images.
  const images = [...String(acceptanceCommentBody).matchAll(/!\[[^\]\n]*\]\((https:\/\/uploads\.linear\.app\/[^\s)]+)\)/g)]
    .map(match => match[1]).filter(url => { try { const u = new URL(url); return !u.username && !u.password && u.hostname === 'uploads.linear.app' } catch { return false } })
  if (images.length) {
    for (const url of [...new Set(images)].slice(0, 2)) lines.push('', `![驗收截圖](${url})`)
  } else {
    const metrics = evidence?.metrics?.find(table => Array.isArray(table.rows) && table.rows.length)
    if (metrics) {
      lines.push('', '| 項目 | 原本 | 本次 | 結果 |', '| --- | --- | --- | --- |')
      const rows = [...metrics.rows.filter(row => ['fail', 'incomplete'].includes(row.status)), ...metrics.rows.filter(row => !['fail', 'incomplete'].includes(row.status))]
      for (const row of rows.slice(0, 5)) {
        displayedMetrics.add(row)
        lines.push(`| ${cell(row.label)} | ${cell(row.baseline)} | ${cell(row.value)} | ${RESULT[row.status] ?? '紀錄'}${row.note ? `：${cell(row.note)}` : ''} |`)
      }
      if (metrics.rows.length > 5) lines.push('其餘數據見驗收紀錄。')
    } else {
      const checks = (evidence?.checks ?? []).filter(c => publicText(c.label))
      // Keep exceptions before successes so a short result never implies all
      // checks passed when an explicit waiver or untested case remains.
      const selected = [...checks.filter(c => c.result !== 'pass'), ...checks.filter(c => c.result === 'pass')].slice(0, 5)
      if (selected.length) {
        lines.push('', ...selected.map(c => `- ${publicText(c.label, 100)}：${RESULT[c.result] ?? '紀錄'}${publicText(c.detail, 180) ? `；${publicText(c.detail, 180)}` : ''}`))
        if (checks.length > selected.length) lines.push('其餘檢查見驗收紀錄。')
      }
    }
  }
  // Screenshots do not replace recorded check exceptions.
  if (images.length || evidence?.metrics?.length) {
    const exceptions = (evidence?.checks ?? []).filter(c => c.result !== 'pass')
    for (const c of exceptions.slice(0, 3)) lines.push(`- ${publicText(c.label, 100)}：${RESULT[c.result] ?? '紀錄'}；${publicText(c.detail, 180)}`)
    if (exceptions.length > 3) lines.push(`另有 ${exceptions.length - 3} 項未通過或未執行，見驗收紀錄。`)
  }
  const metricExceptions = (evidence?.metrics ?? []).flatMap(table => table.rows ?? []).filter(row => ['fail', 'incomplete'].includes(row.status) && !displayedMetrics.has(row))
  if (metricExceptions.length) {
    for (const row of metricExceptions.slice(0, 3)) lines.push(`- ${cell(row.label)}：${RESULT[row.status]}（${cell(row.value)}）${row.note ? `；${cell(row.note)}` : ''}`)
    if (metricExceptions.length > 3) lines.push(`另有 ${metricExceptions.length - 3} 項指標未通過或未完成，見驗收紀錄。`)
  }
  const commentUrl = acceptance?.linearEvidence?.commentUrl
  if (typeof commentUrl === 'string' && /^https:\/\/linear\.app\/[^\s)]+#comment-[\w-]+$/.test(commentUrl)) lines.push('', `[驗收紀錄](${commentUrl})`)
  if (customer) lines.push('', '待回覆客戶後結案。')
  return lines.join('\n')
}

/**
 * What to do for one linked issue.
 * @returns {{ phase: string, stateId: string|null, comment: string|null }} or null when nothing changed
 */
export function planWriteback({ lastPhase, task, records, issue, acceptanceCommentBody }) {
  const phase = taskPhase(task, records)
  if (lastPhase && RANK[phase] <= RANK[lastPhase]) return null
  if (phase === 'queued') return null

  const prs = pullRequestUrls(records)
  const customer = isCustomerReport(issue?.title)
  let target = stateFor(issue?.team?.states, phase)
  // Never move an issue backwards or out of a state a human already advanced it to.
  const current = issue?.state?.type
  if (target && phase === 'started' && !['backlog', 'unstarted', 'triage'].includes(current)) target = null
  if (target && phase === 'review' && ['completed', 'canceled'].includes(current)) target = null
  if (phase === 'done' && customer) target = null

  // Colleagues read these: plain progress notes only — never the tooling,
  // host, task ids or anything else about how the work is run.
  const lines = {
    started: null,
    review: `已開 PR，進入審查：\n${prs.map((url) => `- ${url}`).join('\n')}`,
    done: completionComment({ records, customer, acceptanceCommentBody }),
    canceled: null
  }
  return { phase, stateId: target?.id ?? null, comment: lines[phase] }
}
