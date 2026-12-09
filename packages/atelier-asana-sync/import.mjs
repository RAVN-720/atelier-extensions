const SOURCE = 'asana'
const gid = value => typeof value === 'string' && /^\d+$/.test(value)
const scopeFields = 'gid,workspace.gid,assignee.gid,completed,created_at'
const taskFields = `${scopeFields},name,notes,permalink_url,due_on,due_at,dependencies.gid`

function matchesScope(task, config) {
  return gid(task?.gid) && task.workspace?.gid === config.workspaceGid && task.assignee?.gid === config.assigneeGid && task.completed === false
}

async function checkAgentWorkflow(call, { workflowId, atelierProjectId }) {
  const workflow = await call('workflow.get', { id: workflowId })
  const nodes = workflow?.nodes ?? [], edges = workflow?.edges ?? []
  const start = nodes.find(node => node.kind === 'start'), end = nodes.find(node => node.kind === 'end')
  const agent = nodes.find(node => node.kind === 'stage' && ['codex', 'claude'].includes(node.assigneeType))
  const connected = (from, to) => edges.some(edge => edge.fromNodeId === from.id && edge.toNodeId === to.id && !edge.label && !edge.conditionField)
  if (workflow?.id !== workflowId || workflow.status !== 'active' || workflow.appliesToAllProjects !== false
    || workflow.projectIds?.length !== 1 || workflow.projectIds[0] !== atelierProjectId || nodes.length !== 3 || edges.length !== 2
    || !start?.id || !agent?.id || !end?.id || !connected(start, agent) || !connected(agent, end)) {
    throw new Error('Asana import requires an active project-specific workflow with one Codex or Claude step')
  }
  const resolved = await call('workflowReplacement.resolve', { ids: [workflowId], projectId: atelierProjectId })
  if (resolved.length !== 1 || resolved[0] !== workflowId) throw new Error('The configured Asana agent workflow was replaced')
}

class InvalidTask extends Error {}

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

function createInput(task, { atelierProjectId, workflowId }) {
  if (typeof task.name !== 'string' || (task.notes != null && typeof task.notes !== 'string')) throw new InvalidTask()
  const name = task.name.trim() || `Asana ${task.gid}`
  const title = shorten(name, 500)
  const url = task.permalink_url || `https://app.asana.com/0/0/${task.gid}`
  const prerequisites = (task.dependencies ?? []).filter(ref => gid(ref?.gid)).map(ref => `https://app.asana.com/0/0/${ref.gid}`)
  const notes = [title !== name && name, task.notes, task.due_at && `Asana 截止時間：${task.due_at}`,
    prerequisites.length && `Asana 前置任務\n${prerequisites.join('\n')}`].filter(Boolean).join('\n\n')
  return { projectId: atelierProjectId, workflowId, title, notes: shorten(notes, 100_000), dueDate: localDueDate(task),
    externalSource: { source: SOURCE, externalId: task.gid, externalKey: task.gid, title: name, url } }
}

async function createAgentTask(call, task, config) {
  const readLink = async () => (await call('external.links', { source: SOURCE, externalIds: [task.gid] }))
    .find(link => link.externalId === task.gid)
  const matchesWorkflow = row => row?.projectId === config.atelierProjectId && row.workflowId === config.workflowId
  const input = createInput(task, config)
  let created
  try {
    // task.create writes the task, workflow and external identity in one transaction.
    created = await call('task.create', input)
  } catch (error) {
    // A concurrent create or lost response can already have committed this same task.
    const link = await readLink()
    if (matchesWorkflow(link) && link.outcome === 'task' && link.taskId) {
      const existing = await call('task.get', { id: link.taskId })
      if (existing?.id === link.taskId && matchesWorkflow(existing)) return 'alreadyLinked'
    }
    throw error
  }
  if (!created?.id || !matchesWorkflow(created)) throw new Error(`Cannot verify the agent workflow for Asana task ${task.gid}`)
  const link = await readLink()
  if (!matchesWorkflow(link) || link.outcome !== 'task' || link.taskId !== created.id) {
    throw new Error(`Cannot verify the Atelier binding for Asana task ${task.gid}`)
  }
  return 'imported'
}

export async function importAssigned({ asana, call, config, dryRun = false, limit = Infinity }) {
  if (!gid(config.workspaceGid) || !gid(config.assigneeGid) || !config.atelierProjectId || !config.workflowId) throw new Error('Incomplete Asana import scope')
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 0)) throw new Error('Invalid Asana import limit')
  await checkAgentWorkflow(call, config)
  const tasks = await asana.list('/tasks', { workspace: config.workspaceGid, assignee: config.assigneeGid,
    completed_since: new Date().toISOString(), opt_fields: scopeFields })
  const candidates = new Map(tasks.filter(task => matchesScope(task, config)).map(task => [task.gid, task]))
  const sorted = [...candidates.values()].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.gid.localeCompare(b.gid))
  const linked = new Set()
  for (let start = 0; start < sorted.length; start += 200) {
    const links = await call('external.links', { source: SOURCE, externalIds: sorted.slice(start, start + 200).map(task => task.gid) })
    for (const link of links) linked.add(link.externalId)
  }
  const summary = { fetched: tasks.length, eligible: sorted.length, alreadyLinked: linked.size, scopeChanged: 0, unavailable: 0, failed: 0, planned: 0, imported: 0 }
  for (const candidate of sorted) {
    if (linked.has(candidate.gid)) continue
    if (summary.planned + summary.imported >= limit) break
    if (dryRun) { summary.planned++; continue }
    // Recheck assignment after pagination and earlier creations before persisting.
    let task
    try {
      task = await asana.get(`/tasks/${candidate.gid}`, { opt_fields: taskFields })
    } catch (error) {
      if (![403, 404, 410].includes(error.status)) throw error
      summary.unavailable++
      continue
    }
    if (task?.gid !== candidate.gid) throw new Error(`Asana returned a different task for ${candidate.gid}`)
    if (!matchesScope(task, config)) { summary.scopeChanged++; continue }
    try {
      const outcome = await createAgentTask(call, task, config)
      summary[outcome]++
    } catch (error) {
      if (!(error instanceof InvalidTask)) throw error
      summary.failed++
    }
  }
  return summary
}
