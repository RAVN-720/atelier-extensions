import { createHash } from 'node:crypto'
import { linkRecordFor } from './linear-import.mjs'

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const trace = new RegExp('\\[trace\\]\\(<?https://smith\\.langchain\\.com/(o/' + uuid + '/projects/p/' + uuid + '/r/' + uuid + ')(?=[?#>)]|$)', 'gi')
const kind = 'linear-eval-evidence'

// Neither the signature (a recurring symptom) nor text similarity identifies an event.
// Only links in generated reports carrying an exact organization, project and run do.
export function evalRuns(issue) {
  if (!/^\[online-eval\]\s/.test(issue.title) || !/^online-eval signature: sig-[a-f0-9]{12}\s*$/m.test(issue.description)
    || issue.reportSource || !issue.team || !issue.assigneeId || !issue.uuid || !issue.id) return new Set()
  return new Set([...issue.description.matchAll(trace)].map(match => match[1].toLowerCase()))
}

function sameScope(left, right) {
  if (left.team !== right.team || left.project !== right.project || left.assigneeId !== right.assigneeId) return false
  const workspace = issue => {
    const match = /^https:\/\/linear\.app\/([\w-]+)\/issue\/([\w-]+)(?:\/|$)/.exec(issue.url)
    return match && match[2] === issue.id ? match[1] : null
  }
  return workspace(left) && workspace(left) === workspace(right)
}

async function openOwner(getTask, taskId, projectId, allowedWorkflows) {
  const seen = new Set()
  while (taskId && !seen.has(taskId)) {
    seen.add(taskId)
    const task = await getTask(taskId)
    if (!task || task.id !== taskId || task.projectId !== projectId) return null
    if (task.status === 'canceled') {
      taskId = task.closure?.followUpTaskId
      continue
    }
    if (!['in_progress', 'backlog'].includes(task.status) || task.closure || !task.workflowId
      || (allowedWorkflows.length && !allowedWorkflows.includes(task.workflowId))) return null
    return task
  }
  return null
}

/** Look up a single delivery, including the surviving task after a recorded consolidation. */
export async function findEvalOwner(issue, { issues, links, guard, dependencies, getTask }) {
  const runs = evalRuns(issue)
  if (!runs.size || guard.allowedProjectIds.length !== 1) return null
  const [projectId] = guard.allowedProjectIds
  const incoming = dependencies.find(row => row.externalId === issue.uuid)
  if (!incoming || incoming.blockerExternalIds.length || dependencies.some(row => row.blockerExternalIds.includes(issue.uuid))) return null

  const owners = new Map()
  for (const other of issues) {
    if (other.uuid === issue.uuid || !sameScope(issue, other)) continue
    const link = links.get(other.uuid)
    if (!link || link.projectId !== projectId || link.externalKey !== other.id) continue
    const taskId = link.outcome === 'task' ? link.taskId : link.detail?.kind === kind ? link.detail.ownerTaskId : null
    if (!taskId) continue
    const overlap = [...evalRuns(other)].filter(run => runs.has(run))
    if (!overlap.length) continue
    const owner = await openOwner(getTask, taskId, projectId, guard.allowedWorkflowIds)
    if (!owner) continue
    if (!owners.has(owner.id)) owners.set(owner.id, { owner, sources: [] })
    owners.get(owner.id).sources.push({ externalId: other.uuid, externalKey: other.id, overlap })
    if (owners.size > 1) return null
  }
  return owners.values().next().value ?? null
}

/**
 * Write and verify the handoff before claiming the issue. A deterministic page key makes
 * a lost acknowledgement retryable. Keep the primary tracker, writeback and acceptance
 * independent: a shared trace proves neither a shared cause nor a passing second check.
 */
export async function attachEvalEvidence(issue, match, call) {
  const { owner, sources } = match
  const key = 'linear-eval-' + createHash('sha256').update(issue.uuid).digest('hex').slice(0, 32)
  const target = { taskId: owner.id, key }
  const markdown = [
    '## ' + issue.id + ' ' + issue.title, issue.url, '',
    '同一筆執行紀錄有多項評測結果。請逐項確認根因和驗收結果，並保留其他案例。此頁不會自動關閉原始工單。',
    '', issue.description
  ].join('\n')
  const { pages } = await call('taskPage.list', { taskId: owner.id })
  if (!pages.some(page => page.key === key)) {
    const result = await call('taskPage.put', { ...target, title: issue.id + ' 評測與驗收', kind: 'doc', markdown })
    if (!result?.ok) throw new Error('Could not save the evaluation handoff for ' + issue.id)
  }
  const page = await call('taskPage.get', target)
  if (page?.markdown !== markdown) throw new Error('Could not verify the evaluation handoff for ' + issue.id)
  const live = await call('task.get', { id: owner.id })
  if (live?.id !== owner.id || live.projectId !== owner.projectId || live.workflowId !== owner.workflowId
    || !['in_progress', 'backlog'].includes(live.status) || live.closure) throw new Error('Evaluation owner changed during import: ' + issue.id)
  const record = linkRecordFor(issue, { kind: 'skipped', projectId: owner.projectId }, {
    kind, routedBy: 'shared-evaluation-run', ownerTaskId: owner.id, pageKey: key, sources
  })
  const { link } = await call('external.recordLink', { ...record, ifAbsent: true })
  if (link?.externalId !== issue.uuid || link.detail?.kind !== kind || link.detail.ownerTaskId !== owner.id
    || link.detail.pageKey !== key) throw new Error('Issue acquired another owner: ' + issue.id)
  return link
}
