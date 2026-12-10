const SOURCE = 'asana'
// task.createRouted outcomes, each counted in the summary.
const routingOutcomes = new Map([['routed', 'routed'], ['unrouted', 'unrouted'], ['failed', 'routingFailed']])
const gid = value => typeof value === 'string' && /^\d{1,200}$/.test(value)
const maxBlockers = 20
const scopeFields = 'gid,workspace.gid,assignee.gid,completed,created_at'
const relationFields = 'gid,workspace.gid,completed,name,parent,parent.name'
const taskFields = `${relationFields},assignee.gid,notes,permalink_url,due_on,due_at`

function matchesScope(task, config) {
  return gid(task?.gid) && task.workspace?.gid === config.workspaceGid && task.assignee?.gid === config.assigneeGid && task.completed === false
}

class InvalidTask extends Error {}
class TooManyBlockers extends InvalidTask {}

// Keep the imported fields editable through the workspace client's limits.
function shorten(text, maxLength) {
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

function createInput(task, { atelierProjectId }) {
  if (typeof task.name !== 'string' || (task.notes != null && typeof task.notes !== 'string')) throw new InvalidTask()
  const name = task.name.trim() || `Asana ${task.gid}`
  const title = shorten(name, 500)
  const url = task.permalink_url || `https://app.asana.com/0/0/${task.gid}`
  const notes = [title !== name && name, task.notes, task.due_at && `Asana 截止時間：${task.due_at}`].filter(Boolean).join('\n\n')
  return { projectId: atelierProjectId, title, notes: shorten(notes, 100_000), dueDate: localDueDate(task),
    externalSource: { source: SOURCE, externalId: task.gid, externalKey: task.gid, title: name, url } }
}

// The daemon picks the workflow as it does for any new task; none is a valid outcome.
async function createRoutedTask(call, task, config, input) {
  const readLink = async () => (await call('external.links', { source: SOURCE, externalIds: [task.gid] }))
    .find(link => link.externalId === task.gid)
  const inProject = row => row?.projectId === config.atelierProjectId
  let created
  try {
    // task.createRouted writes the task, its routed workflow and the external identity in one transaction.
    created = await call('task.createRouted', input)
  } catch (error) {
    // A concurrent create or lost response can already have committed this same task.
    const link = await readLink()
    if (inProject(link) && link.outcome === 'task' && link.taskId) {
      const existing = await call('task.get', { id: link.taskId })
      if (existing?.id === link.taskId && inProject(existing)) return 'alreadyLinked'
    }
    throw error
  }
  if (!created?.task?.id || !inProject(created.task) || !routingOutcomes.has(created.routing)) {
    throw new Error(`Cannot verify the Atelier task for Asana task ${task.gid}`)
  }
  const link = await readLink()
  if (!inProject(link) || link.outcome !== 'task' || link.taskId !== created.task.id) {
    throw new Error(`Cannot verify the Atelier binding for Asana task ${task.gid}`)
  }
  return created.routing
}

const unavailable = error => [403, 404, 410].includes(error?.status)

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

export async function importAssigned({ asana, call, config, dryRun = false, limit = Infinity }) {
  // A configured workflowId from older versions is ignored: the daemon routes each new task.
  if (!gid(config.workspaceGid) || !gid(config.assigneeGid) || !config.atelierProjectId) throw new Error('Incomplete Asana import scope')
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 0)) throw new Error('Invalid Asana import limit')
  const capabilities = await call('external.capabilities')
  // `daemonCapability` lets the host report which daemon update is missing without exposing other error text.
  const missing = (capability, message) => Object.assign(new Error(message), { daemonCapability: capability })
  if (capabilities?.trackerAsanaRelations !== 1) throw missing('trackerAsanaRelations', 'Atelier needs Asana relationship synchronization support')
  if (capabilities?.trackerAutoRoute !== 1) throw missing('trackerAutoRoute', 'Atelier needs automatic workflow routing for imports (external.capabilities.trackerAutoRoute); update the daemon')
  const tasks = await asana.list('/tasks', { workspace: config.workspaceGid, assignee: config.assigneeGid,
    completed_since: new Date().toISOString(), opt_fields: scopeFields })
  const candidates = new Map(tasks.filter(task => matchesScope(task, config)).map(task => [task.gid, task]))
  const sorted = [...candidates.values()].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.gid.localeCompare(b.gid))
  const links = await call('external.links', { source: SOURCE })
  const linked = new Set(links.map(link => link.externalId))
  const summary = { fetched: tasks.length, eligible: sorted.length, alreadyLinked: sorted.filter(task => linked.has(task.gid)).length,
    scopeChanged: 0, unavailable: 0, failed: 0, planned: 0, imported: 0, routed: 0, unrouted: 0, routingFailed: 0, relationsRead: 0, blockerEdges: 0, parentEdges: 0,
    relationsUnavailable: 0, overBlockerLimit: 0, parentConflicts: 0, unresolvedParents: 0 }
  function countSkipped(error, unavailableCounter) {
    if (unavailable(error)) { summary[unavailableCounter]++; return }
    if (!(error instanceof InvalidTask)) throw error
    summary.failed++
    if (error instanceof TooManyBlockers) summary.overBlockerLimit++
  }
  const parents = []
  function observed(snapshot) {
    parents.push(snapshot.parent)
    summary.relationsRead++
    summary.blockerEdges += snapshot.dependency.blockerExternalIds.length
    if (snapshot.parent.parentExternalId) summary.parentEdges++
  }

  // Existing bindings remain in scope for relationship refresh after completion or reassignment.
  // Reads that fail never become empty snapshots (an empty snapshot removes prior edges).
  const existing = []
  for (const link of links) {
    if (link.projectId !== config.atelierProjectId || link.outcome !== 'task' || !link.taskId || !gid(link.externalId)) continue
    try {
      const task = await asana.get(`/tasks/${link.externalId}`, { opt_fields: relationFields })
      if (task?.gid !== link.externalId) throw new Error('Asana returned a different linked task')
      const snapshot = await readRelations(asana, task, config.workspaceGid)
      existing.push(snapshot)
      observed(snapshot)
    } catch (error) {
      countSkipped(error, 'relationsUnavailable')
    }
  }
  if (!dryRun) {
    for (let offset = 0; offset < existing.length; offset += 1000) {
      summary.unresolvedBlockers = await syncBlockers(call, existing.slice(offset, offset + 1000))
    }
  }

  for (const candidate of sorted) {
    if (linked.has(candidate.gid)) continue
    if (summary.planned + summary.imported >= limit) break
    try {
      const task = await asana.get(`/tasks/${candidate.gid}`, { opt_fields: taskFields })
      if (task?.gid !== candidate.gid) throw new Error(`Asana returned a different task for ${candidate.gid}`)
      if (!matchesScope(task, config)) { summary.scopeChanged++; continue }
      const input = createInput(task, config)
      const snapshot = await readRelations(asana, task, config.workspaceGid)
      if (dryRun) { observed(snapshot); summary.planned++; continue }
      // Pre-stage blockers: task.createRouted immediately admits a routed workflow after binding.
      summary.unresolvedBlockers = await syncBlockers(call, [snapshot])
      const outcome = await createRoutedTask(call, task, config, input)
      if (outcome === 'alreadyLinked') summary.alreadyLinked++
      else { summary.imported++; summary[routingOutcomes.get(outcome)]++ }
      observed(snapshot)
    } catch (error) {
      countSkipped(error, 'unavailable')
    }
  }
  // Recount after binding: pre-staged blockers had no dependent task when they were first written.
  if (summary.imported > 0) summary.unresolvedBlockers = await syncBlockers(call, [])
  // Both parent and child may have been imported in this run, in either order.
  if (!dryRun) {
    for (let offset = 0; offset < parents.length; offset += 1000) {
      const result = await call('external.syncParents', { source: SOURCE, projectId: config.atelierProjectId,
        parents: parents.slice(offset, offset + 1000) })
      summary.parentConflicts += result.conflicts
      summary.unresolvedParents += result.unresolved
    }
  }
  return summary
}
