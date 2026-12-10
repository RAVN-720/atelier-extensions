import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '../engine.mjs'

export const WORKSPACE = '10'
export const PROJECT = '100'
export const OTHER_PROJECT = '101'
export const SECTIONS = { todo: '201', doing: '202', review: '203' }
export const USERS = { ray: '900', mina: '901', other: '902' }
const sectionNames = { [SECTIONS.todo]: 'To do', [SECTIONS.doing]: 'Doing', [SECTIONS.review]: 'Review' }
const userNames = { [USERS.ray]: 'Ray', [USERS.mina]: 'Mina', [USERS.other]: 'Kai' }

/** An open task assigned to `assignee`, in `section` of the main project unless overridden. */
export function asanaTask(gid, assignee, section, overrides = {}) {
  return {
    gid, name: `Task ${gid}`, notes: `Notes ${gid}`, completed: false, created_at: `2026-01-${gid.padStart(2, '0').slice(-2)}T00:00:00Z`,
    workspace: { gid: WORKSPACE }, assignee: assignee ? { gid: assignee, name: userNames[assignee] ?? null } : null,
    permalink_url: `https://app.asana.com/0/${PROJECT}/${gid}`, parent: null,
    memberships: [{ project: { gid: PROJECT }, section: { gid: section, name: sectionNames[section] ?? null } }], ...overrides
  }
}

/**
 * Asana behind `network`: OAuth endpoints, the read paths the sync uses and
 * completing a task. `fail(method, path)` may answer an HTTP status to inject.
 * A token belongs to `me` as of its issue; `access` may limit a person's
 * account (by user gid) to some projects, as Asana does.
 */
export function fakeAsana() {
  const world = {
    me: { gid: USERS.ray, name: 'Ray', email: 'ray@example.org', workspaces: [{ gid: WORKSPACE, name: 'Work' }] },
    tasks: new Map(), dependencies: new Map(), valid: new Set(['legacy-token']), issued: 0, puts: [], revoked: [],
    tokenRequests: [], requests: [], fail: () => undefined, owners: new Map(), access: new Map()
  }
  const answer = (body, status = 200) => Response.json(body, { status })
  const issue = () => `access-${++world.issued}`
  world.network = async (target, init = {}) => {
    const url = new URL(target)
    const method = init.method ?? 'GET'
    if (url.pathname === '/-/oauth_token') {
      const form = new URLSearchParams(init.body)
      world.tokenRequests.push(Object.fromEntries(form))
      const injected = world.fail('POST', url.pathname, form)
      if (injected) return answer({ error: 'invalid_grant' }, injected)
      const accessToken = issue()
      world.valid.add(accessToken)
      world.owners.set(accessToken, structuredClone(world.me))
      if (form.get('grant_type') === 'authorization_code') {
        if (form.get('code') !== 'good-code' || !form.get('code_verifier')) return answer({ error: 'invalid_grant' }, 400)
        const { gid, name, email } = world.me
        return answer({ access_token: accessToken, refresh_token: 'refresh-1', expires_in: 3600, data: { gid, name, email } })
      }
      return answer({ access_token: accessToken, expires_in: 3600 })
    }
    if (url.pathname === '/-/oauth_revoke') { world.revoked.push(new URLSearchParams(init.body).get('token')); return answer({}) }
    const path = url.pathname.replace('/api/1.0', '')
    world.requests.push({ method, path, query: Object.fromEntries(url.searchParams) })
    const token = init.headers?.authorization?.replace('Bearer ', '')
    if (!world.valid.has(token)) return answer({ errors: [] }, 401)
    const me = world.owners.get(token) ?? world.me
    const sees = world.access.get(me.gid)
    const injected = world.fail(method, path, url.searchParams)
    if (injected) return answer({ errors: [] }, injected)
    const seen = task => sees ? { ...task, memberships: task.memberships.filter(row => sees.has(row.project.gid)) } : task
    const visible = task => !task.hidden && (!sees || seen(task).memberships.length > 0)
    const query = url.searchParams
    if (path === '/users/me') return answer({ data: me })
    if (path === '/tasks') {
      const rows = [...world.tasks.values()].filter(task => visible(task) && !task.completed && (query.get('project')
        ? seen(task).memberships.some(row => row.project.gid === query.get('project'))
        : task.workspace.gid === query.get('workspace') && task.assignee?.gid === query.get('assignee')))
      return answer({ data: rows.map(row => structuredClone(seen(row))), next_page: null })
    }
    const dependencies = path.match(/^\/tasks\/(\d+)\/dependencies$/)
    if (dependencies) {
      const rows = (world.dependencies.get(dependencies[1]) ?? []).map(gid => world.tasks.get(gid) ?? asanaTask(gid, null, SECTIONS.todo))
      return answer({ data: rows.map(row => ({ gid: row.gid, name: row.name, completed: row.completed, workspace: row.workspace })), next_page: null })
    }
    const one = path.match(/^\/tasks\/(\d+)$/)
    if (one) {
      const task = world.tasks.get(one[1])
      if (!task || !visible(task)) return answer({ errors: [] }, 404)
      if (method === 'PUT') {
        const { data } = JSON.parse(init.body)
        world.puts.push({ gid: task.gid, data })
        Object.assign(task, data)
      }
      return answer({ data: structuredClone(seen(task)) })
    }
    if (path === '/projects') return answer({ data: [{ gid: PROJECT, name: 'Course Ops' }, { gid: OTHER_PROJECT, name: 'Marketing' }], next_page: null })
    if (path === '/users') return answer({ data: Object.entries(userNames).map(([gid, name]) => ({ gid, name, email: `${name.toLowerCase()}@example.org` })), next_page: null })
    if (path === `/projects/${PROJECT}/sections`) return answer({ data: Object.entries(sectionNames).map(([gid, name]) => ({ gid, name })), next_page: null })
    return answer({ errors: [] }, 404)
  }
  world.add = (...tasks) => { for (const task of tasks) world.tasks.set(task.gid, task) }
  return world
}

const stage = (assigneeType) => ({
  status: 'active', appliesToAllProjects: false, projectIds: ['atelier-a', 'atelier-b'],
  nodes: [{ id: 's', kind: 'start' }, { id: 'a', kind: 'stage', assigneeType }, { id: 'e', kind: 'end' }],
  edges: [{ fromNodeId: 's', toNodeId: 'a' }, { fromNodeId: 'a', toNodeId: 'e' }]
})

/**
 * The daemon procedures the sync calls. `chat.routeInitial` creates the task
 * and its link the way the core router does; `pick(input)` plays Jev when a
 * rule allows several workflows, `autoRoute(input)` plays `task.createRouted`'s
 * choice among all workflows (null for none), and `beforeRoute` / `afterRoute`
 * inject failures. Both record their input in `routes`.
 */
export function fakeAtelier() {
  const atelier = {
    capabilities: { workflowOnlyRouting: 1, trackerAsanaRelations: 1, trackerAutoRoute: 1 },
    workflows: new Map([
      ['wf-a', { id: 'wf-a', name: 'Course build', ...stage('codex') }],
      ['wf-b1', { id: 'wf-b1', name: 'Quick fix', ...stage('claude') }],
      ['wf-b2', { id: 'wf-b2', name: 'Full review', ...stage('codex') }],
      ['wf-human', { id: 'wf-human', name: 'Manual', ...stage('human') }]
    ]),
    links: new Map(), tasks: new Map(), routes: [], calls: [], dependencySyncs: [], parentSyncs: [],
    pick: input => input.allowedWorkflowIds.at(-1), autoRoute: () => 'wf-human', beforeRoute: () => {}, afterRoute: () => {}
  }
  let next = 0
  function createTask(input, projectId, workflowId) {
    const task = { id: `task-${++next}`, projectId, workflowId, status: 'in_progress', title: input.title }
    atelier.tasks.set(task.id, task)
    const { source, externalId } = input.externalSource
    atelier.links.set(externalId, { source, externalId, outcome: 'task', taskId: task.id, projectId })
    return task
  }
  atelier.call = async (path, input) => {
    atelier.calls.push(path)
    switch (path) {
      case 'external.capabilities': return atelier.capabilities
      case 'external.links': {
        const rows = [...atelier.links.values()].filter(link => link.source === input.source)
        return input.externalIds ? rows.filter(link => input.externalIds.includes(link.externalId)) : rows
      }
      case 'external.syncDependencies': atelier.dependencySyncs.push(input); return { unresolvedCount: 0 }
      case 'external.syncParents': atelier.parentSyncs.push(input); return { unresolved: 0, conflicts: 0 }
      case 'workflowReplacement.resolve': return input.ids
      case 'workflow.get': return atelier.workflows.get(input.id) ?? null
      case 'workflow.list': return [...atelier.workflows.values()]
      case 'project.list': return [{ id: 'atelier-a', name: 'Course', status: 'active' }, { id: 'atelier-b', name: 'Ops', status: 'active' },
        { id: 'atelier-old', name: 'Old', status: 'closed' }]
      case 'task.get': return atelier.tasks.get(input.id) ?? null
      case 'chat.routeInitial': {
        atelier.routes.push(input)
        atelier.beforeRoute(input)
        const workflowId = input.allowedWorkflowIds.length === 1 ? input.allowedWorkflowIds[0] : atelier.pick(input)
        const task = createTask(input, input.allowedProjectIds[0], workflowId)
        atelier.afterRoute(input)
        return { kind: 'task', task: { id: task.id }, workflowId }
      }
      case 'task.createRouted': {
        atelier.routes.push(input)
        atelier.beforeRoute(input)
        const task = createTask(input, input.projectId, atelier.autoRoute(input))
        atelier.afterRoute(input)
        return { task: { ...task }, routing: task.workflowId ? 'routed' : 'unrouted' }
      }
      default: throw new Error(`Unexpected daemon call ${path}`)
    }
  }
  atelier.taskFor = externalId => atelier.tasks.get(atelier.links.get(externalId)?.taskId)
  return atelier
}

/** The host's encrypted store, in memory. */
export function fakeSecrets() {
  const values = new Map()
  return {
    values,
    async read(key) { return values.has(key) ? structuredClone(values.get(key)) : null },
    async write(key, value) { values.set(key, structuredClone(value)) },
    remove(key) { values.delete(key) }
  }
}

/** A fresh installation in a temporary directory; `connect()` links Ray's account through OAuth. */
export async function installation(t, options = {}) {
  const dir = options.dir ?? await mkdtemp(join(tmpdir(), 'asana-sync-'))
  if (!options.dir) t.after(() => rm(dir, { recursive: true, force: true }))
  const asana = options.asana ?? fakeAsana()
  const atelier = options.atelier ?? fakeAtelier()
  const secrets = options.secrets === undefined ? fakeSecrets() : options.secrets
  const clock = options.clock ?? { now: Date.parse('2026-12-10T00:00:00Z') }
  const engine = createEngine({ dir, secrets, call: atelier.call, network: asana.network, now: () => clock.now,
    legacyToken: options.legacyToken ?? (() => 'legacy-token') })
  async function connect() {
    await engine.saveApp({ clientId: 'client1234', clientSecret: 'secret-value-1', scopeMode: 'scoped' })
    await engine.startConnect({})
    const view = await engine.finishConnect({ code: 'good-code' })
    return view.accounts.at(-1).id
  }
  return { dir, asana, atelier, secrets, clock, engine, connect }
}

/** Rule A: Ray, every status, one workflow, import only. */
export const ruleA = accountId => ({ name: 'Ray 全部', enabled: true, accountId, workspaceGid: WORKSPACE, projectGid: PROJECT,
  assigneeGids: [USERS.ray], statusMode: 'all', sectionGids: [], atelierProjectId: 'atelier-a', workflowIds: ['wf-a'], writeback: false })

/** Rule B: Ray or Mina AND Doing or Review, two workflows Jev chooses from, writeback on. */
export const ruleB = accountId => ({ name: 'Course Ops', enabled: true, accountId, workspaceGid: WORKSPACE, projectGid: PROJECT,
  assigneeGids: [USERS.ray, USERS.mina], statusMode: 'sections', sectionGids: [SECTIONS.doing, SECTIONS.review],
  atelierProjectId: 'atelier-b', workflowIds: ['wf-b1', 'wf-b2'], writeback: true })
