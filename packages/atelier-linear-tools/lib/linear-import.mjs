/**
 * Pure helpers for the Linear → Atelier importer (`scripts/linear-import.mjs`).
 *
 * Kept free of I/O so the selection rules, the routing message and the safety
 * guard can be tested without a Linear token or a running daemon.
 */

/** Linear state types that mean the issue is finished; never imported. */
export const CLOSED_STATUS_TYPES = ['completed', 'canceled', 'duplicate']

export const LINEAR_SOURCE = 'linear'

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

/**
 * Resolve the assignee an import is scoped to. The identity check is by id and
 * email, never by display name: two people can share a name, and a renamed
 * account would silently change what an automated re-run imports.
 */
export function resolveAssignee(users, email) {
  const wanted = normalizeEmail(email)
  if (!wanted) throw new Error('An assignee email is required')
  const matches = (users ?? []).filter((user) => normalizeEmail(user?.email) === wanted)
  if (matches.length === 0) throw new Error(`No Linear user has the email ${email}`)
  if (matches.length > 1) throw new Error(`More than one Linear user has the email ${email}`)
  const user = matches[0]
  if (typeof user.id !== 'string' || !user.id) throw new Error(`Linear user ${email} has no id`)
  return { id: user.id, email: normalizeEmail(user.email), name: user.name ?? null }
}

/**
 * Split a snapshot into the issues this import should act on and the ones it
 * deliberately leaves alone, each with the reason. A skip is a decision worth
 * reading later, so callers get it instead of a filtered array.
 */
export function selectImportableIssues(issues, options) {
  const assigneeId = options?.assignee?.id
  const assigneeEmail = normalizeEmail(options?.assignee?.email)
  if (!assigneeId || !assigneeEmail) throw new Error('A resolved assignee (id + email) is required')
  const closed = new Set(options?.closedStatusTypes ?? CLOSED_STATUS_TYPES)
  const linked = new Set(options?.linkedExternalIds ?? [])
  const seen = new Set()
  const selected = []
  const skipped = []
  for (const issue of issues ?? []) {
    if (typeof issue?.uuid !== 'string' || !issue.uuid) {
      skipped.push({ issue, reason: 'missing_uuid' })
      continue
    }
    if (issue.assigneeId !== assigneeId) {
      skipped.push({ issue, reason: 'assignee_id_mismatch' })
      continue
    }
    // The snapshot carries the email the id was resolved from; requiring both
    // means a snapshot built against a different account cannot be replayed
    // into this import by accident.
    if (issue.assigneeEmail !== undefined && normalizeEmail(issue.assigneeEmail) !== assigneeEmail) {
      skipped.push({ issue, reason: 'assignee_email_mismatch' })
      continue
    }
    if (options?.pauseInventory && /inventory|庫存|補貨|採購單|供應管理|FBA\s*shipment/i.test([issue.project, issue.title, issue.description].filter(Boolean).join('\n'))) {
      skipped.push({ issue, reason: 'inventory_paused_by_user' })
      continue
    }
    // Opt-in label: an unattended run imports only what a human marked for it.
    if (options?.requireLabel && !(issue.labels ?? []).some((label) => normalizeLabel(label) === normalizeLabel(options.requireLabel))) {
      skipped.push({ issue, reason: 'missing_required_label' })
      continue
    }
    if (closed.has(issue.statusType)) {
      skipped.push({ issue, reason: `closed:${issue.statusType}` })
      continue
    }
    if (!['backlog', 'unstarted', 'started', 'triage'].includes(issue.statusType)) {
      skipped.push({ issue, reason: 'unknown_status' })
      continue
    }
    if (seen.has(issue.uuid)) {
      skipped.push({ issue, reason: 'duplicate_snapshot_uuid' })
      continue
    }
    seen.add(issue.uuid)
    if (linked.has(issue.uuid)) {
      skipped.push({ issue, reason: 'already_linked' })
      continue
    }
    selected.push(issue)
  }
  selected.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
  return { selected, skipped }
}

function normalizeLabel(label) {
  return String(label ?? '').trim().toLowerCase()
}

function priorityLabel(priority) {
  if (priority && typeof priority === 'object') return priority.name ?? String(priority.value ?? '')
  return priority == null ? '' : String(priority)
}

/**
 * The text Spark classifies, plus the title and notes the task branch should
 * use. The message leads with the product context because the router only sees
 * this string and the project/workflow catalogue — an issue body alone does not
 * say which product it belongs to. Notes hold only the issue description: the
 * task links the issue and stage prompts add a Tracker line from that link.
 */
export function buildRoutingMessage(issue, options = {}) {
  if (issue.reportSource !== undefined && !['gleap', 'slack_customer', 'slack_bm'].includes(issue.reportSource)) throw new Error('Unsupported reportSource; use verified Gleap or Slack customer/BM provenance')
  const { workspace, product } = options
  const team = issue.team ?? options.team
  // The daemon decides from this text whether an import is held, so no part of it has a default.
  if (!workspace || !product || !team) throw new Error('A routing message needs the Linear workspace, team and product')
  const identifier = issue.id ?? '(no identifier)'
  const description = (issue.description ?? '').trim()
  const labels = Array.isArray(issue.labels) ? issue.labels.filter(Boolean) : []
  const facts = [
    `Linear workspace: ${workspace} / team: ${team}`,
    `Issue: ${identifier} — ${issue.title ?? ''}`.trim(),
    `Linear issue UUID: ${issue.uuid}`,
    `URL: ${issue.url ?? ''}`,
    `Status: ${issue.status ?? ''} (${issue.statusType ?? ''})`,
    `Priority: ${priorityLabel(issue.priority) || 'None'}`,
    `Linear project: ${issue.project ?? '(none)'}`,
    labels.length ? `Labels: ${labels.join(', ')}` : null,
    issue.dueDate ? `Due: ${issue.dueDate}` : null,
    `Assignee: ${issue.assignee ?? ''} <${issue.assigneeEmail ?? ''}>`
  ].filter(Boolean)
  const body = description || '(Linear issue has no description; open the URL for context.)'
  const content = [
    `這是 ${product} 產品在 Linear（workspace ${workspace}、team ${team}）上指派給我的 issue，匯入 Atelier 以便推進。`,
    '',
    ...facts,
    '',
    '描述 / 驗收條件：',
    body
  ].join('\n')
  return {
    title: `${identifier} ${issue.title ?? ''}`.trim(),
    notes: description,
    content
  }
}

/**
 * Confirm a routing decision landed where this import is allowed to write.
 * An import that quietly files one product's issues into another project is worse than
 * one that stops, so the caller is expected to abort on a violation.
 */
export function checkRoutingGuard(result, guard = {}) {
  const projects = guard.allowedProjectIds ?? []
  const workflows = guard.allowedWorkflowIds ?? []
  const projectId = result?.projectId ?? null
  if (projects.length > 0 && !projects.includes(projectId)) {
    return { ok: false, reason: `project ${projectId ?? 'null'} is not in the allowed set` }
  }
  const workflowId = result?.kind === 'task' ? result.workflowId ?? null : null
  if (workflowId && workflows.length > 0 && !workflows.includes(workflowId)) {
    return { ok: false, reason: `workflow ${workflowId} is not in the allowed set` }
  }
  return { ok: true, reason: null }
}

/** The link row an import records for one routed issue. */
export function linkRecordFor(issue, result, extra = {}) {
  const outcome = result?.kind === 'task' ? 'task' : result?.kind === 'chat' ? 'chat' : 'skipped'
  return {
    source: LINEAR_SOURCE,
    externalId: issue.uuid,
    ...(issue.reportSource !== undefined ? { reportSource: issue.reportSource } : {}),
    externalKey: issue.id ?? null,
    url: issue.url ?? null,
    title: issue.title ?? null,
    outcome,
    taskId: outcome === 'task' ? result.task?.id ?? null : null,
    conversationId: outcome === 'chat' ? result.conversationId ?? null : null,
    projectId: result?.projectId ?? null,
    workflowId: outcome === 'task' ? result.workflowId ?? null : null,
    detail: {
      routedBy: 'chat.routeInitial',
      ...(issue.reportSource ? { reportSource: issue.reportSource } : {}),
      model: result?.model ?? null,
      statusAtImport: issue.status ?? null,
      team: issue.team ?? null,
      linearProject: issue.project ?? null,
      ...extra
    }
  }
}

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const trace = new RegExp('\\[trace\\]\\(<?https://smith\\.langchain\\.com/(o/' + uuid + '/projects/p/' + uuid + '/r/' + uuid + ')(?=[?#>)]|$)', 'gi')

// Neither the signature (a recurring symptom) nor text similarity identifies an event.
// Only links in generated reports carrying an exact organization, project and run do.
export function evalRuns(issue) {
  if (!/^\[online-eval\]\s/.test(issue.title) || !/^online-eval signature: sig-[a-f0-9]{12}\s*$/m.test(issue.description)
    || issue.reportSource || !issue.team || !issue.assigneeId || !issue.uuid || !issue.id) return new Set()
  return new Set([...issue.description.matchAll(trace)].map(match => match[1].toLowerCase()))
}

export function sameScope(left, right) {
  if (left.team !== right.team || left.project !== right.project || left.assigneeId !== right.assigneeId) return false
  const workspace = issue => {
    const match = /^https:\/\/linear\.app\/([\w-]+)\/issue\/([\w-]+)(?:\/|$)/.exec(issue.url)
    return match && match[2] === issue.id ? match[1] : null
  }
  return workspace(left) && workspace(left) === workspace(right)
}
