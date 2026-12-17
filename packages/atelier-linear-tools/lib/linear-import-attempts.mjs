import { createHash } from 'node:crypto'
import { mkdirSync, openSync, closeSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { evalRuns, linkRecordFor, sameScope } from './linear-import.mjs'

/** Fail closed after an uncertain request; never blindly start the issue twice. */
export function beginImportAttempt(directory, daemon, email, externalId) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(JSON.stringify([daemon, email.toLowerCase(), externalId])).digest('hex')
  const path = join(directory, key + '.json')
  let fd
  try { fd = openSync(path, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Issue ${externalId} has an unresolved import attempt. Reconcile its existing task/chat and external link before retrying; refusing duplicate work.`)
    throw error
  }
  try { writeFileSync(fd, JSON.stringify({ externalId, startedAt: new Date().toISOString(), pid: process.pid })) } finally { closeSync(fd) }
  return path
}

export function finishImportAttempt(path) {
  unlinkSync(path)
}

const kind = 'linear-eval-evidence'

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
