import { gid, matchesRule, ownerOf } from './rules.mjs'

export const SOURCE = 'asana'
const maxBlockers = 20
const routeContentLimit = 8000
export const scopeFields = 'gid,workspace.gid,assignee.gid,assignee.name,completed,created_at,name,permalink_url,memberships.project.gid,memberships.section.gid,memberships.section.name'
const relationFields = 'gid,workspace.gid,completed,name,parent,parent.name'
const taskFields = `${relationFields},assignee.gid,created_at,notes,permalink_url,due_on,due_at,memberships.project.gid,memberships.section.gid`

export class InvalidTask extends Error {}
class TooManyBlockers extends InvalidTask {}

/** A rule-level stop; `failure` names the cause for the settings page. */
export class RuleStopped extends Error {
  constructor(failure, cause) {
    super(`Asana rule stopped (${failure})`)
    this.failure = failure
    if (Number.isInteger(cause?.status)) this.status = cause.status
  }
}

export const unavailable = error => [403, 404, 410].includes(error?.status)

// Keep the imported fields editable through the workspace client's limits.
export function shorten(text, maxLength) {
  if (text.length <= maxLength) return text
  return text.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

function localDueDate(task) {
  if (task.due_on != null) {
    const day = task.due_on
    const date = new Date(day)
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day) throw new InvalidTask()
    return day
  }
  if (task.due_at == null) return null
  const time = new Date(task.due_at)
  if (typeof task.due_at !== 'string' || !Number.isFinite(+time)) throw new InvalidTask()
  // Atelier deadlines are local calendar days. Keep the precise instant in notes.
  return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(time)
}

export function taskUrl(task) {
  return typeof task.permalink_url === 'string' && task.permalink_url.startsWith('https://app.asana.com/')
    ? task.permalink_url : `https://app.asana.com/0/0/${task.gid}`
}

export function routeInput(task, rule) {
  if (typeof task.name !== 'string' || (task.notes != null && typeof task.notes !== 'string')) throw new InvalidTask()
  const name = task.name.trim() || `Asana ${task.gid}`
  const title = shorten(name, 500)
  const notes = [title !== name && name, task.notes, task.due_at && `Asana 截止時間：${task.due_at}`].filter(Boolean).join('\n\n')
  const dueDate = localDueDate(task)
  return {
    content: shorten([name, task.notes].filter(Boolean).join('\n\n'), routeContentLimit),
    title, notes: shorten(notes, 100_000), ...(dueDate ? { dueDate } : {}),
    allowedProjectIds: [rule.atelierProjectId], allowedWorkflowIds: [...rule.workflowIds], workflowOnly: true,
    externalSource: { source: SOURCE, externalId: task.gid, externalKey: task.gid, title: name, url: taskUrl(task) }
  }
}

/**
 * The rule's workflows, after replacements, must be active, apply to its
 * project and open on a Codex or Claude step so the import starts work
 * without a person. Returns the workflow ids routing may answer with.
 */
export async function eligibleWorkflows(call, rule) {
  if (!Array.isArray(rule.workflowIds) || !rule.workflowIds.length) throw new RuleStopped('workflow')
  const resolved = await call('workflowReplacement.resolve', { ids: rule.workflowIds, projectId: rule.atelierProjectId })
  if (!Array.isArray(resolved) || !resolved.length) throw new RuleStopped('workflow')
  for (const id of resolved) {
    if (!agentWorkflowFor(await call('workflow.get', { id }), rule.atelierProjectId)) throw new RuleStopped('workflow')
  }
  return new Set(resolved)
}

export function agentWorkflowFor(workflow, projectId) {
  if (!workflow?.id || workflow.status !== 'active' || !(workflow.appliesToAllProjects || workflow.projectIds?.includes(projectId))) return false
  const nodes = workflow.nodes ?? [], edges = workflow.edges ?? []
  const start = nodes.find(node => node.kind === 'start')
  const first = edges.filter(edge => edge.fromNodeId === start?.id).map(edge => nodes.find(node => node.id === edge.toNodeId))
  return first.length > 0 && first.every(node => node?.kind === 'stage' && ['codex', 'claude'].includes(node.assigneeType))
}

function issueState(task, workspaceGid) {
  if (!gid(task?.gid) || task.workspace?.gid !== workspaceGid || typeof task.completed !== 'boolean') {
    throw new InvalidTask('Unverified Asana dependency identity or state')
  }
  return { externalId: task.gid, completed: task.completed,
    ...(typeof task.name === 'string' && task.name.trim() ? { title: shorten(task.name.trim(), 500) } : {}) }
}

async function readRelations(asana, task, workspaceGid) {
  const state = issueState(task, workspaceGid)
  if (task.parent !== null && (!gid(task.parent?.gid) || task.parent.gid === task.gid)) {
    throw new InvalidTask('Missing or invalid Asana parent')
  }
  // This endpoint supplies complete, paginated prerequisites including unassigned and completed ones.
  const blockers = await asana.list(`/tasks/${task.gid}/dependencies`, { opt_fields: 'gid,workspace.gid,name,completed' })
  const states = blockers.map(blocker => issueState(blocker, workspaceGid))
  const blockerExternalIds = [...new Set(states.map(row => row.externalId))]
  if (blockerExternalIds.length > maxBlockers) throw new TooManyBlockers()
  if (blockerExternalIds.includes(task.gid)) throw new InvalidTask('Asana task depends on itself')
  const parent = { externalId: task.gid, parentExternalId: task.parent?.gid ?? null }
  if (task.parent) {
    parent.parentUrl = `https://app.asana.com/0/0/${task.parent.gid}`
    if (typeof task.parent.name === 'string' && task.parent.name.trim()) parent.parentTitle = shorten(task.parent.name.trim(), 500)
  }
  return { dependency: { externalId: task.gid, blockerExternalIds },
    states: [state, ...states], parent }
}

async function syncBlockers(call, snapshots) {
  const states = new Map()
  for (const { states: observed } of snapshots) {
    for (const state of observed) {
      if (states.has(state.externalId) && states.get(state.externalId).completed !== state.completed) {
        throw new Error('An Asana dependency changed during the read; retry')
      }
      states.set(state.externalId, state)
    }
  }
  const result = await call('external.syncDependencies', { source: SOURCE,
    dependencies: snapshots.map(row => row.dependency), externalStates: [...states.values()] })
  return result.unresolvedCount
}

/** Open tasks a rule's account can see in the rule's scope; the workspace-wide legacy scope reads per assignee. */
export async function readRuleTasks(asana, rule) {
  const query = { completed_since: 'now', opt_fields: scopeFields }
  const tasks = rule.projectGid
    ? await asana.list('/tasks', { ...query, project: rule.projectGid })
    : (await Promise.all(rule.assigneeGids.map(assignee => asana.list('/tasks', { ...query, workspace: rule.workspaceGid, assignee })))).flat()
  return new Map(tasks.filter(task => gid(task?.gid)).map(task => [task.gid, task]))
}

/**
 * The task as each rule's account sees it, for `ownerOf`: rules on the reading
 * rule's account use the given, freshest copy; other accounts' rules use the
 * copy their own read returned.
 */
export const copiesFor = (fetched, reader) => (other, task) => {
  const read = fetched.get(other.id)
  if (!read) return null
  return other.accountId === reader.accountId ? task : read.get(task.gid)
}

export const linkMatches = (link, projectId) => link?.outcome === 'task' && typeof link.taskId === 'string' && link.taskId && link.projectId === projectId

/**
 * Imports the open tasks a rule owns. The ownership record is written before
 * routing and confirmed after, so a crash, restart or lost response is settled
 * from the Atelier link on the next run and never imports the task twice.
 */
export async function importRule({ rule, rules, intake, fetched, asana, call, store, links, counts }) {
  const allowed = await eligibleWorkflows(call, rule)
  const copyOf = copiesFor(fetched, rule)
  const { ownership } = await store.read()
  // Only an explicit task ignore suppresses assignments, including promotion to writeback ownership.
  const ignored = task => intake?.ignored?.({ projectId: rule.atelierProjectId, url: taskUrl(task), text: '' })
  // Someone else's task that a comment brought in becomes this rule's once it is assigned here.
  const assigned = [...fetched.get(rule.id).values()].filter(task => ownership[task.gid]?.mention && !ownership[task.gid].pending
    && matchesRule(task, rule) && ownerOf(task, rules, copyOf, rule.accountId)?.rule.id === rule.id && linkMatches(links.get(task.gid), rule.atelierProjectId) && !ignored(task))
  if (assigned.length) await store.update(state => {
    for (const task of assigned) {
      const { mention, ...entry } = state.ownership[task.gid] ?? {}
      if (mention) state.ownership[task.gid] = { ...entry, accountId: rule.accountId, ruleId: rule.id }
    }
  })
  const candidates = [...fetched.get(rule.id).values()]
    .filter(task => matchesRule(task, rule) && !links.has(task.gid) && !ownership[task.gid] && !ignored(task))
    .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.gid.localeCompare(b.gid))
  counts.eligible = candidates.length
  const parents = []
  for (const candidate of candidates) {
    const owner = ownerOf(candidate, rules, copyOf, rule.accountId)
    if (owner?.rule.id !== rule.id) { counts[owner?.deferred ? 'deferred' : 'claimedByHigher']++; continue }
    if (counts.imported >= rule.limit) break
    let task
    try {
      task = await asana.get(`/tasks/${candidate.gid}`, { opt_fields: taskFields })
      if (task?.gid !== candidate.gid) throw new Error('Asana returned a different task')
      const current = ownerOf(task, rules, copyOf, rule.accountId)
      if (current?.rule.id !== rule.id) { counts.scopeChanged++; continue }
      const input = routeInput(task, rule)
      const snapshot = await readRelations(asana, task, rule.workspaceGid)
      // Pre-stage blockers: routing admits a runnable workflow as soon as the task exists.
      counts.unresolvedBlockers = await syncBlockers(call, [snapshot])
      const claimed = await store.update(state => {
        if (state.ownership[task.gid]) return false
        state.ownership[task.gid] = { accountId: rule.accountId, ruleId: rule.id, workspaceGid: rule.workspaceGid,
          atelierProjectId: rule.atelierProjectId, pending: true, startedAt: Date.now() }
        return true
      })
      if (!claimed) { counts.alreadyLinked++; continue }
      await routeOwned({ task, rule, input, allowed, call, store })
      counts.imported++
      parents.push(snapshot.parent)
    } catch (error) {
      if (error instanceof RuleStopped) throw error
      if (unavailable(error)) { counts.unavailable++; continue }
      if (error instanceof InvalidTask) { counts.failed++; if (error instanceof TooManyBlockers) counts.overBlockerLimit++; continue }
      throw error
    }
  }
  return parents
}

export async function routeOwned({ task, rule, input, allowed, call, store }) {
  const readLink = async () => (await call('external.links', { source: SOURCE, externalIds: [task.gid] })).find(link => link.externalId === task.gid)
  let routed, routeError
  try {
    routed = await call('chat.routeInitial', input)
  } catch (error) {
    routeError = error
  }
  let link
  try {
    link = await readLink()
  } catch (error) {
    // Unknown outcome: the pending record stays and the next run settles it from the link.
    throw new RuleStopped('atelier', error)
  }
  const verified = linkMatches(link, rule.atelierProjectId)
    && (routeError || (routed?.kind === 'task' && routed.task?.id === link.taskId && allowed.has(routed.workflowId)))
  await store.update(state => {
    const entry = state.ownership[task.gid]
    if (!entry?.pending) return
    if (verified) {
      state.ownership[task.gid] = { accountId: entry.accountId, ruleId: entry.ruleId, workspaceGid: entry.workspaceGid,
        atelierProjectId: entry.atelierProjectId, taskId: link.taskId, ...(entry.mention ? { mention: true } : {}) }
    } else delete state.ownership[task.gid]
  })
  // A lost response whose task did land is a success; anything else stops this rule for the round.
  if (verified) return
  if (routeError?.code === 'jev_extension_unavailable') throw new RuleStopped('jev', routeError)
  throw new RuleStopped(routeError ? 'routing' : 'verify', routeError)
}

/** Settles ownership a crash left pending: kept when Atelier holds the link, dropped otherwise. */
export async function settlePending(store, links) {
  return store.update(state => {
    let settled = 0
    for (const [taskGid, entry] of Object.entries(state.ownership)) {
      if (!entry.pending) continue
      const link = links.get(taskGid)
      if (linkMatches(link, entry.atelierProjectId)) {
        state.ownership[taskGid] = { accountId: entry.accountId, ruleId: entry.ruleId, workspaceGid: entry.workspaceGid,
          atelierProjectId: entry.atelierProjectId, taskId: link.taskId, ...(entry.mention ? { mention: true } : {}) }
      } else delete state.ownership[taskGid]
      settled++
    }
    return settled
  })
}

/**
 * Refreshes blockers and parents for the tasks an account's rules imported,
 * including completed or reassigned ones. A read that fails never becomes an
 * empty snapshot, which would remove the task's prior edges.
 */
export async function refreshRelations({ asana, call, entries, counts }) {
  const snapshots = [], parents = []
  for (const [taskGid, entry] of entries) {
    try {
      const task = await asana.get(`/tasks/${taskGid}`, { opt_fields: relationFields })
      if (task?.gid !== taskGid) throw new Error('Asana returned a different linked task')
      const snapshot = await readRelations(asana, task, entry.workspaceGid)
      snapshots.push(snapshot)
      parents.push({ projectId: entry.atelierProjectId, parent: snapshot.parent })
    } catch (error) {
      if (!unavailable(error) && !(error instanceof InvalidTask)) throw error
      counts.relationsUnavailable++
      if (error instanceof TooManyBlockers) counts.overBlockerLimit++
    }
  }
  for (let offset = 0; offset < snapshots.length; offset += 1000) {
    counts.unresolvedBlockers = await syncBlockers(call, snapshots.slice(offset, offset + 1000))
  }
  counts.relationsRead += snapshots.length
  return parents
}

/** Recounts blockers after binding, then links parents and children imported in either order. */
export async function syncParents(call, parents, counts) {
  if (counts.imported > 0) counts.unresolvedBlockers = await syncBlockers(call, [])
  const byProject = new Map()
  for (const { projectId, parent } of parents) byProject.set(projectId, [...(byProject.get(projectId) ?? []), parent])
  for (const [projectId, rows] of byProject) {
    for (let offset = 0; offset < rows.length; offset += 1000) {
      const result = await call('external.syncParents', { source: SOURCE, projectId, parents: rows.slice(offset, offset + 1000) })
      counts.parentConflicts += result.conflicts
      counts.unresolvedParents += result.unresolved
    }
  }
}
