'use strict'

// Shared by tests only; package.json does not publish it.
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

const account = (name) => ({ teamId: 'T' + name, userId: 'U' + name, url: `https://${name.toLowerCase()}.slack.com/` })
const accounts = { alpha: account('ALPHA'), beta: account('BETA') }
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

/** A command as a person gives it: again when the background work is just running. */
const patient = (command) => async (input) => {
  for (;;)
    try {
      return await command(input)
    } catch (e) {
      if (!e.message.startsWith('正在核對工作')) throw e
      await settle()
    }
}

/** The package on a host that keeps grants, tasks and event keys per project, as Atelier does. */
function open(t, { db = new DatabaseSync(':memory:'), secrets = {}, granted = [], tasks = [], events = [] } = {}) {
  const commands = {},
    grants = new Set(granted),
    receipts = new Map(events),
    f = { db, secrets, grants, tasks, commands, time: 1780000000000, said: [], notes: [], invalid: [], watched: [], linear: [] }
  let dispose
  const access = (id) => {
    if (!grants.has(id)) throw new Error('no grant for ' + id)
  }
  const find = (projectId, taskId) => {
    access(projectId)
    const task = tasks.find((x) => x.taskId === taskId && x.projectId === projectId)
    if (!task) throw new Error('no such task')
    return task
  }
  const create = (projectId, input) => {
    const task = { taskId: 'task-' + (tasks.length + 1), projectId, status: 'in_progress', title: input.title }
    tasks.push(task)
    return task
  }
  const once = (kind, { projectId, key }, make) => {
    access(projectId)
    const id = [kind, projectId, key].join('|')
    const known = receipts.has(id)
    if (!known) receipts.set(id, make())
    const result = { ...receipts.get(id), ...(known && { action: 'duplicate' }) }
    if (f.lost) {
      f.lost = false
      throw new Error('response lost')
    }
    return result
  }
  const intake = {
    projects: () => ['first', 'second', 'third'].map((id) => ({ id, name: id, workflows: [] })),
    authorize: (id, on) => (on ? grants.add(id) : grants.delete(id)),
    status: ({ projectId, taskId }) => find(projectId, taskId),
    search: ({ projectId }) => access(projectId) || [],
    lookup({ projectId, externalId }) {
      access(projectId)
      const task = tasks.find((x) => x.issue === externalId)
      if (task && task.projectId !== projectId) throw new Error('bound to another project')
      return task || null
    },
    watched({ projectId }) {
      access(projectId)
      return f.watched.filter((x) => x.projectId === projectId).map((x) => x.url)
    },
    invalidate: (input) => access(input.projectId) || f.invalid.push(input),
    route: async (input) =>
      once('event', input, () => {
        const { projectId, scope } = input
        const watch = f.watched.find((x) => x.projectId === projectId && x.url === scope)
        const owner = watch || tasks.find((x) => x.projectId === projectId && x.scope === scope && x.status === 'in_progress')
        const { taskId } = owner || Object.assign(create(projectId, input), { scope })
        return { taskId, action: owner ? 'followup' : 'created' }
      }),
    submit: async (input) =>
      once('submit', input, () => {
        const { projectId, taskId, external } = input
        const known = taskId ? find(projectId, taskId) : external && intake.lookup({ projectId, ...external })
        const task = known || create(projectId, input)
        if (external) task.issue = external.externalId
        return { taskId: task.taskId, action: known ? 'followup' : 'created' }
      }),
    notify: async (input) => find(input.projectId, input.taskId) && f.notes.push(input),
  }
  t.mock.method(Date, 'now', () => f.time)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = new URL(url)
    if (address.hostname === 'api.linear.app') return Response.json({ data: linear(f, JSON.parse(init.body)) })
    const token = init.headers.Authorization.slice(7)
    const { teamId: team_id, userId: user_id, url: home } = accounts[token]
    const method = address.pathname.split('/').at(-1)
    const input = new URLSearchParams(init.body || address.search)
    const mine = f.said.filter((m) => m.to === token)
    const ok = (data) => Response.json({ ok: true, ...data })
    if (method === 'auth.test') return ok({ team_id, user_id, url: home })
    if (method === 'conversations.list') return ok({ channels: [] })
    if (method === 'search.messages') {
      const query = input.get('query')
      const matches = mine.filter((m) =>
        query === 'is:dm' ? m.channel[0] === 'D' : query === 'from:me' ? m.user === user_id : m.text.includes(query),
      )
      return ok({ messages: { matches: matches.map((m) => ({ ...m, type: 'message', channel: { id: m.channel } })) } })
    }
    const root = method === 'conversations.replies' && input.get('ts')
    const messages = mine.filter(
      (m) => m.channel === input.get('channel') && m.ts >= input.get('oldest') && (!root || (m.thread_ts || m.ts) === root),
    )
    return ok({ messages: messages.map((m) => ({ ...m, type: 'message' })).reverse() })
  })
  const launch = () =>
    activate({
      id: 'example',
      onDispose: (fn) => (dispose = fn),
      commands: { ValidationError: Error, register: (name, fn) => (commands[name.split('.')[1]] = patient(fn)) },
      workspace: {
        fromOwnView: () => true,
        openStore: () => new Proxy(db, { get: (o, k) => (k === 'close' ? () => {} : o[k].bind?.(o) ?? o[k]) }),
        secrets: {
          read: async (k) => secrets[k],
          write: async (k, v) => (secrets[k] = v),
          remove: (k) => delete secrets[k],
        },
        credentials: { describe: (id) => ({ id, name: id }), read: async (id) => (id === 'linear' ? 'key' : id), release() {} },
        intake,
      },
    })
  launch()
  t.after(() => dispose())
  f.restart = () => {
    dispose()
    launch()
  }
  /** A message from someone else a second from now, unless told otherwise. */
  f.say = (to, channel, text, more = {}) => {
    const ts = ((f.time + 1000 + f.said.length) / 1000).toFixed(6)
    f.said.push({ to, channel, text, user: 'UOTHER', ts, ...more })
    return f.said.at(-1)
  }
  /** Time passes and every connection reads and works through what is there. */
  f.read = async (ms = 400000) => {
    await settle()
    f.time += ms
    for (const { id } of (await commands.list()).connections) await commands.sync({ slot: id })
    await settle()
  }
  f.connect = async (credential) => (await commands.connect({ credential })).id
  f.connection = async (id) => (await commands.list()).connections.find((c) => c.id === id)
  /** Each delivered item once, as kind, project and key. */
  f.delivered = () => [...receipts.keys()].map((id) => id.split('|'))
  return f
}

function linear(f, { query, variables: { input, id, key } }) {
  const issues = f.linear.filter((x) => x.identifier)
  const comments = f.linear.filter((x) => x.body)
  if (query.includes('viewer { id active'))
    return { viewer: { id: 'person', active: true, organization: { id: 'org' } } }
  if (query.includes('teams(')) return { teams: { nodes: [{ id: 'team' }] }, viewer: { id: 'person' } }
  if (query.includes('issueCreate(')) {
    const identifier = 'CASE-' + (issues.length + 7)
    f.linear.push({
      ...input,
      identifier,
      assignee: { id: 'person' },
      team: { key: 'CASE' },
      url: 'https://linear.app/example/issue/' + identifier,
      attachments: { nodes: [] },
    })
    return { issueCreate: { success: true, issue: input } }
  }
  if (query.includes('commentCreate(')) {
    f.linear.push({ ...input, issue: { id: input.issueId } })
    return { commentCreate: { success: true, comment: input } }
  }
  if (query.includes('comment(')) return { comment: comments.find((x) => x.id === id) }
  if (query.includes('comments('))
    return { issue: { comments: { nodes: comments.filter((x) => x.issueId === id), pageInfo: {} } } }
  if (query.includes('issue(')) return { issue: issues.find((x) => x.identifier === id) }
  return { issues: { nodes: key ? [] : issues.filter((x) => x.id === id) } }
}

module.exports = { open }
