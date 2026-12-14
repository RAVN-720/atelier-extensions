'use strict'

const fields = [
  'workspace.gid', 'name', 'assignee.name', 'completed', 'start_on', 'due_on',
  'memberships.project.gid', 'memberships.section.name', 'parent.memberships.project.gid',
  'custom_fields.name', 'custom_fields.number_value', 'custom_fields.display_value'
].join(',')

async function listTasks(source, token, network) {
  const url = new URL(`https://app.asana.com/api/1.0/projects/${source.gid}/tasks`)
  url.searchParams.set('limit', '100')
  url.searchParams.set('opt_fields', fields)
  if (!source.sprint) url.searchParams.set('completed_since', 'now')
  const seen = new Set()
  const tasks = []
  while (true) {
    const response = await network(url.href, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${token}` }
    })
    if (!response.ok) throw new Error(`Asana GET returned HTTP ${response.status}`)
    const page = await response.json()
    if (!Array.isArray(page?.data)) throw new Error('Invalid Asana task list')
    tasks.push(...page.data)
    if (page.next_page == null) return tasks
    // Follow only the cursor, never a URL from the response.
    const offset = page.next_page.offset
    if (typeof offset !== 'string' || !offset || seen.has(offset)) throw new Error('Invalid Asana cursor')
    seen.add(offset)
    url.searchParams.set('offset', offset)
  }
}

// Numeric fields and size labels such as "XS（1）" are separate estimates.
function effort(task, key) {
  const field = task.custom_fields?.find(item => item.name?.trim().toLowerCase() === key)
  if (Number.isFinite(field?.number_value)) return field.number_value
  const value = field?.display_value?.normalize('NFKC').trim()
  const match = value?.match(/^(\d+(?:\.\d+)?)$|\(\s*(\d+(?:\.\d+)?)\s*\)$/)
  return match ? Number(match[1] ?? match[2]) : null
}

const validId = id => typeof id === 'string' && /^\d+$/.test(id)

async function loadTimeline(config, token, network = fetch) {
  const { workspace, sprints, projects = [], people = [] } = config
  if (!token) throw new Error('Missing Asana credential')
  if (!validId(workspace) || ![...sprints, ...projects].every(item => validId(item.gid)) || !people.every(validId)) {
    throw new Error('Invalid Asana identifier')
  }
  const ordered = [...sprints].sort((a, b) => a.start.localeCompare(b.start))
  const sources = new Map()
  for (const { gid } of ordered) sources.set(gid, { gid, sprint: true })
  for (const { gid, lookupOnly } of projects) {
    if (!lookupOnly && !sources.has(gid)) sources.set(gid, { gid, sprint: false })
  }

  // Keep source order stable even when the API returns pages out of order.
  const queue = [...sources.values()]
  async function worker() {
    while (queue.length) {
      const source = queue.shift()
      source.tasks = await listTasks(source, token, network)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))

  // Asana includes individually scheduled subtasks in the project lists.
  // Do not assign a parent's sprint, dates or effort to its other children.
  const records = new Map()
  for (const source of sources.values()) {
    for (const task of source.tasks) {
      if (task.workspace?.gid !== workspace || !validId(task.gid)) throw new Error('Invalid Asana task scope')
      if (!source.sprint && task.completed) continue
      if (people.length && task.assignee && !people.includes(task.assignee.gid)) continue
      if (!records.has(task.gid)) records.set(task.gid, { task, memberships: new Map() })
      const { memberships } = records.get(task.gid)
      for (const entry of task.memberships ?? []) memberships.set(entry.project.gid, entry.section?.name ?? '')
      if (!memberships.has(source.gid)) memberships.set(source.gid, '')
    }
  }

  const tasks = []
  for (const { task, memberships } of records.values()) {
    const sprintIds = ordered.filter(s => memberships.has(s.gid)).map(s => s.gid)
    const parentProjects = new Set(task.parent?.memberships?.map(item => item.project.gid))
    const project = projects.find(p => memberships.has(p.gid)) ?? projects.find(p => parentProjects.has(p.gid))
    const primary = sprintIds.at(-1) ?? projects.find(p => memberships.has(p.gid))?.gid
    tasks.push({
      gid: task.gid, name: task.name, parentGid: task.parent?.gid ?? null,
      assignee: task.assignee ? { gid: task.assignee.gid, name: task.assignee.name } : null,
      start: task.start_on ?? null, due: task.due_on ?? null, completed: task.completed,
      sprints: sprintIds, section: memberships.get(primary) ?? '', team: project?.team ?? '',
      cost: effort(task, 'cost'), estimate: effort(task, 'estimate'),
      url: `https://app.asana.com/1/${workspace}/project/${primary}/task/${task.gid}`
    })
  }
  return { sprints: ordered, tasks }
}

module.exports = { loadTimeline }
