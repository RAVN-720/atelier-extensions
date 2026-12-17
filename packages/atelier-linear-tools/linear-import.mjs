#!/usr/bin/env node
/**
 * Import Linear issues into Atelier, once per issue, for good.
 *
 * New deliveries are routed through the daemon's `chat.routeInitial`, so Spark —
 * not this script — decides whether it becomes a workflow task or a chat, and
 * which project and workflow it lands in. The result is bound to the Linear
 * issue UUID in `external_links`, which is what makes the import re-runnable:
 * a second run reads those bindings and skips everything it already handled.
 *
 * Usage:
 *   atelier-linear-import --snapshot <file.json> --assignee-email you@example.com [options]
 *   LINEAR_API_KEY=... atelier-linear-import --assignee-email you@example.com [options]
 *
 * Options:
 *   --daemon <url>          Atelier daemon (default $ATELIER_URL or http://127.0.0.1:8787)
 *   --snapshot <file>       Issue snapshot; omit to fetch live with LINEAR_API_KEY
 *   --assignee-email <mail> Only issues assigned to this account (id + email verified)
 *   --workspace <slug>      Linear workspace named in the routing message
 *   --team <name>           Team of issues that carry none
 *   --product <name>        Product named in the routing message; import holds match on it
 *                           These four default to linear in <dataDir>/identity.json
 *   --allow-project <id>    Abort if a routing decision leaves this project (repeatable)
 *   --allow-workflow <id>   Abort if a task is filed under another workflow (repeatable)
 *   --require-label <name>  Only issues carrying this label (case-insensitive opt-in)
 *   --limit <n>             Import at most n issues this run
 *   --trace <file>          Append one JSON line per issue (default <dataDir>/linear-import-traces/linear-import-<ts>.jsonl)
 *   --policy <file>         Pause switch file, `{"pauseInventory": true}` (default <dataDir>/linear-import-policy.json)
 *   --baseline              Record every importable issue as skipped without routing it, so
 *                           only issues that appear after this run get imported
 *   --dry-run               Report the plan; route and write nothing
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { attachEvalEvidence, evalRuns, findEvalOwner } from './lib/linear-eval-delivery.mjs'
import { beginImportAttempt, finishImportAttempt } from './lib/linear-import-attempts.mjs'
import { fetchLinearDependencies, syncLinearDependencies, validateDependencySnapshot } from './lib/linear-dependencies.mjs'
import { dataDir, linearSettings } from './lib/identity.mjs'
import { callDaemon as call, linearGraphql as linear } from './lib/io.mjs'
import {
  buildRoutingMessage,
  checkRoutingGuard,
  linkRecordFor,
  LINEAR_SOURCE,
  resolveAssignee,
  selectImportableIssues
} from './lib/linear-import.mjs'

function parseArgs(argv) {
  const args = { allowProject: [], allowWorkflow: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = () => {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`)
      i += 1
      return next
    }
    if (flag === '--daemon') args.daemon = value()
    else if (flag === '--snapshot') args.snapshot = value()
    else if (flag === '--assignee-email') args.assigneeEmail = value()
    else if (flag === '--workspace') args.workspace = value()
    else if (flag === '--team') args.team = value()
    else if (flag === '--product') args.product = value()
    else if (flag === '--allow-project') args.allowProject.push(value())
    else if (flag === '--allow-workflow') args.allowWorkflow.push(value())
    else if (flag === '--require-label') args.requireLabel = value()
    else if (flag === '--limit') args.limit = Number(value())
    else if (flag === '--trace') args.trace = value()
    else if (flag === '--policy') args.policy = value()
    else if (flag === '--baseline') args.baseline = true
    else if (flag === '--dry-run') args.dryRun = true
    else if (flag === '--help' || flag === '-h') args.help = true
    else throw new Error(`Unknown option ${flag}`)
  }
  return args
}

/**
 * Live fetch, the shape an unattended run uses. The snapshot path exists
 * because an agent session can read Linear over MCP without this host ever
 * holding an API token.
 */
async function fetchLive(email) {
  const userData = await linear(
    `query($email: String!) { users(filter: { email: { eq: $email } }) { nodes { id name email } } }`,
    { email }
  )
  const assignee = resolveAssignee(userData.users.nodes, email)
  const issues = []
  let after = null
  do {
    const page = await linear(
      `query($id: ID!, $after: String) {
        issues(first: 100, after: $after, filter: { assignee: { id: { eq: $id } } }) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id identifier title description url dueDate createdAt updatedAt
            priority
            state { name type }
            team { key name }
            project { name }
            labels { nodes { name } }
            assignee { id email name }
          }
        }
      }`,
      { id: assignee.id, after }
    )
    for (const node of page.issues.nodes) {
      issues.push({
        uuid: node.id,
        id: node.identifier,
        title: node.title,
        description: node.description ?? '',
        url: node.url,
        dueDate: node.dueDate,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
        priority: node.priority,
        status: node.state?.name ?? null,
        statusType: node.state?.type ?? null,
        team: node.team?.name ?? null,
        project: node.project?.name ?? null,
        labels: node.labels?.nodes?.map((label) => label.name) ?? [],
        assignee: node.assignee?.name ?? null,
        assigneeId: node.assignee?.id ?? null,
        assigneeEmail: node.assignee?.email ?? null
      })
    }
    after = page.issues.pageInfo.hasNextPage ? page.issues.pageInfo.endCursor : null
  } while (after)
  return { assignee, issues }
}

function loadSnapshot(path, email) {
  const parsed = JSON.parse(readFileSync(resolve(path), 'utf8'))
  const issues = Array.isArray(parsed) ? parsed : parsed.issues ?? []
  const users = Array.isArray(parsed) ? [] : parsed.users ?? (parsed.assignee ? [parsed.assignee] : [])
  if (users.length === 0) {
    throw new Error('Snapshot must carry the Linear user record (users[] or assignee) so the account can be verified by id and email')
  }
  return { assignee: resolveAssignee(users, email), issues, dependencySnapshot: parsed.dependencySnapshot }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0])
    return
  }
  // Read before anything is fetched or written: a run without the product name must not reach the import hold.
  const { email, workspace, team, product } = linearSettings({ email: args.assigneeEmail, workspace: args.workspace, team: args.team, product: args.product },
    ['email', 'workspace', 'team', 'product'])
  const daemon = (args.daemon ?? process.env.ATELIER_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
  const tracePath = resolve(args.trace ?? join(dataDir(), 'linear-import-traces', `linear-import-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`))
  mkdirSync(dirname(tracePath), { recursive: true })
  const trace = (entry) => appendFileSync(tracePath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)

  const source = args.snapshot ? loadSnapshot(args.snapshot, email) : await fetchLive(email)
  const { assignee, issues } = source
  // Ask the daemon which of these it already handled, in one call, so the cost
  // of a re-run does not grow with the tracker's history.
  const linked = await call(daemon, 'external.links', { source: LINEAR_SOURCE })
  let policy = {}
  const policyPath = args.policy ? resolve(args.policy) : join(process.env.ATELIER_DATA ?? join(homedir(), 'Library/Application Support/atelier'), 'linear-import-policy.json')
  try { policy = JSON.parse(readFileSync(policyPath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const { selected, skipped } = selectImportableIssues(issues, {
    assignee,
    pauseInventory: policy.pauseInventory === true,
    requireLabel: args.requireLabel,
    linkedExternalIds: linked.map((link) => link.externalId)
  })
  const batch = Number.isFinite(args.limit) ? selected.slice(0, args.limit) : selected
  if (args.allowWorkflow.length) args.allowWorkflow = await call(daemon, 'workflowReplacement.resolve', { ids: args.allowWorkflow, ...(args.allowProject.length === 1 ? { projectId: args.allowProject[0] } : {}) })
  const guard = { allowedProjectIds: args.allowProject, allowedWorkflowIds: args.allowWorkflow }

  trace({
    event: 'run_start',
    daemon,
    snapshot: args.snapshot ?? null,
    dryRun: !!args.dryRun,
    assignee,
    guard,
    totals: { fetched: issues.length, alreadyLinked: linked.length, importable: selected.length, batch: batch.length }
  })

  // Reconcile existing task links even after reassignment or closure. The
  // import limit only caps new tasks, never refreshes of already imported work.
  const dependencyIds = args.baseline ? [] : [...new Set([
    ...linked.filter(link => link.outcome === 'task' && link.taskId).map(link => link.externalId),
    ...batch.map(issue => issue.uuid)
  ])]
  const dependencySnapshot = args.snapshot
    ? validateDependencySnapshot(source.dependencySnapshot, dependencyIds)
    : await fetchLinearDependencies(linear, dependencyIds)
  if (!args.dryRun) {
    // Persist unresolved UUID edges before routing: externalSource atomically
    // binds a created task before pickup; recordLink reconciles later blockers.
    const result = await syncLinearDependencies(call, daemon, dependencySnapshot)
    trace({ event: 'dependencies_synced', issues: dependencySnapshot.dependencies.length, result })
  }

  if (!args.dryRun) {
    // Source refreshes are independent of the new-task limit and routing filters.
    for (const issue of issues) {
      if (linked.some(link => link.externalId === issue.uuid)) await refreshLinkedSource(issue)
    }
  }
  async function refreshLinkedSource(issue) {
    await call(daemon, 'external.recordLink', {
      ...linkRecordFor(issue, { kind: 'skipped' }), ifAbsent: true
    })
  }

  const startAttempt = issue => beginImportAttempt(process.env.ATELIER_IMPORT_STATE_DIR ?? join(homedir(), 'Library/Application Support/atelier/linear-import-attempts'), daemon, assignee.email, issue.uuid)
  const links = new Map(linked.map(link => [link.externalId, link]))
  const imported = []
  let aborted = null
  for (const issue of batch) {
    const message = buildRoutingMessage(issue, { workspace, team, product })
    const readIssueLink = async () => (await call(daemon, 'external.links', {
      source: LINEAR_SOURCE, externalIds: [issue.uuid]
    })).find(link => link.externalId === issue.uuid)
    const skipLinked = async (link) => {
      await refreshLinkedSource(issue)
      trace({ event: 'already_linked', externalKey: issue.id, externalId: issue.uuid, linkId: link.id, outcome: link.outcome })
      imported.push({ externalKey: issue.id, outcome: 'already_linked' })
    }
    // The batch snapshot may predate an issue created from an existing task or
    // chat. Its reservation is authoritative even before Linear creation ends.
    if (!args.dryRun) {
      const existing = await readIssueLink()
      if (existing) {
        await skipLinked(existing)
        continue
      }
    }
    if (args.baseline && !args.dryRun) {
      // Existing work stays with whoever has it; the binding is what keeps
      // every later run from picking it up.
      await call(daemon, 'external.recordLink', { ...linkRecordFor(issue, { kind: 'skipped' }, { tracePath, skippedBy: 'baseline' }), ifAbsent: true })
      trace({ event: 'baseline', externalKey: issue.id, externalId: issue.uuid })
      imported.push({ externalKey: issue.id, outcome: 'skipped' })
      continue
    }
    const match = !args.baseline && await findEvalOwner(issue, {
      issues, links, guard, dependencies: dependencySnapshot.dependencies,
      getTask: id => call(daemon, 'task.get', { id })
    })
    if (match) {
      if (!args.dryRun) {
        const attempt = startAttempt(issue)
        try {
          const link = await attachEvalEvidence(issue, match, (path, input) => call(daemon, path, input))
          links.set(issue.uuid, link)
        } finally {
          // This path cannot dispatch work. Retrying the same page and ifAbsent link is safe.
          finishImportAttempt(attempt)
        }
      }
      const entry = { externalKey: issue.id, outcome: args.dryRun ? 'planned_evidence' : 'evidence', ownerTaskId: match.owner.id }
      trace({ event: entry.outcome, ...entry, externalId: issue.uuid })
      imported.push(entry)
      continue
    }
    if (args.dryRun) {
      trace({ event: 'planned', externalKey: issue.id, externalId: issue.uuid, title: message.title })
      imported.push({ externalKey: issue.id, outcome: 'planned' })
      continue
    }
    let result
    let attemptPath
    try {
      attemptPath = startAttempt(issue)
      result = await call(daemon, 'chat.routeInitial', {
        content: message.content,
        title: message.title,
        notes: evalRuns(issue).size
          ? message.notes + '\n\nBefore verification and closure, use the task helper pages and page-get to read every linear-eval-* page. Check each case independently and record results per source issue.'
          : message.notes,
        externalSource: {
          source: LINEAR_SOURCE, externalId: issue.uuid,
          ...(issue.reportSource ? { reportSource: issue.reportSource } : {}),
          ...(issue.id ? { externalKey: issue.id } : {}), ...(issue.url ? { url: issue.url } : {}),
          ...(typeof issue.title === 'string' ? { title: issue.title } : {})
        },
        allowedProjectIds: args.allowProject,
        allowedWorkflowIds: args.allowWorkflow
      })
    } catch (error) {
      // The daemon checks again after classification. If an outbound issue was
      // reserved while that call was pending, keep its owner and release only
      // this import's local attempt marker.
      const existing = await readIssueLink()
      if (existing) await refreshLinkedSource(issue)
      if (existing && (existing.detail?.kind === 'linear-create' || /already linked/i.test(error.message))) {
        if (attemptPath) finishImportAttempt(attemptPath)
        trace({ event: 'already_linked', externalKey: issue.id, externalId: issue.uuid, linkId: existing.id, outcome: existing.outcome })
        imported.push({ externalKey: issue.id, outcome: 'already_linked' })
        continue
      }
      // A routing failure is not a reason to keep going: the next issue would
      // hit the same broken dependency and the run would burn the whole batch.
      aborted = { externalKey: issue.id, reason: `routing failed: ${error.message}` }
      trace({ event: 'error', externalKey: issue.id, externalId: issue.uuid, message: error.message })
      break
    }
    const verdict = checkRoutingGuard(result, guard)
    if (!verdict.ok) {
      aborted = { externalKey: issue.id, reason: verdict.reason }
      trace({
        event: 'guard_violation', externalKey: issue.id, externalId: issue.uuid, reason: verdict.reason,
        routed: { kind: result.kind, projectId: result.projectId ?? null, workflowId: result.workflowId ?? null }
      })
      break
    }
    // Spark may rewrite the title it was given; the task keeps the issue's own
    // identifier and wording so it reads the same in Atelier and on Linear.
    if (result.kind === 'task' && result.task?.id && result.task.title !== message.title) {
      await call(daemon, 'task.update', { id: result.task.id, title: message.title })
    }
    const record = linkRecordFor(issue, result, { tracePath })
    const existing = await readIssueLink()
    if (existing) await refreshLinkedSource(issue)
    if (existing && (existing.outcome !== record.outcome || (existing.taskId ?? null) !== (record.taskId ?? null)
      || (existing.conversationId ?? null) !== (record.conversationId ?? null))) {
      aborted = { externalKey: issue.id, reason: 'Issue acquired a different owner during import; existing binding was preserved' }
      trace({ event: 'error', externalKey: issue.id, externalId: issue.uuid, message: aborted.reason })
      break
    }
    const link = existing
      ? { link: existing, created: false }
      : await call(daemon, 'external.recordLink', { ...record, requireUnboundOrSameOwner: true })
    links.set(issue.uuid, link.link)
    finishImportAttempt(attemptPath)
    trace({
      event: 'imported', externalKey: issue.id, externalId: issue.uuid, outcome: record.outcome,
      taskId: record.taskId, conversationId: record.conversationId,
      projectId: record.projectId, workflowId: record.workflowId, linkId: link.link.id, created: link.created
    })
    imported.push({
      externalKey: issue.id, outcome: record.outcome, taskId: record.taskId,
      conversationId: record.conversationId, projectId: record.projectId, workflowId: record.workflowId
    })
  }

  const summary = {
    daemon,
    tracePath,
    assignee,
    dryRun: !!args.dryRun,
    fetched: issues.length,
    alreadyLinked: linked.length,
    importable: selected.length,
    attempted: batch.length,
    imported: imported.length,
    remaining: selected.length - imported.length,
    skipped: skipped.reduce((counts, entry) => ({ ...counts, [entry.reason]: (counts[entry.reason] ?? 0) + 1 }), {}),
    results: imported,
    aborted
  }
  trace({ event: 'run_end', summary })
  console.log(JSON.stringify(summary, null, 2))
  if (aborted) process.exitCode = 2
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
