'use strict'
// Shared by tests only; package.json does not publish it. A simulated GitHub and an Atelier host. Fictional accounts.
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

const people = {
  mei: { id: 1001, login: 'mei', type: 'User' },
  kai: { id: 1002, login: 'kai-lin', type: 'User' },
  bot: { id: 1003, login: 'harbor-ci[bot]', type: 'Bot' },
}
const start = Date.parse('2026-03-02T08:00:00Z')

/** Repositories, pull requests and their comments, served as api.github.com does. */
function createGitHub() {
  const g = {
    repos: new Map(), tokens: new Map([['pat-mei', people.mei], ['pat-kai', people.kai]]), calls: [], now: start, serial: 5000,
    fail: () => null, headers: {}, perPage: 100, installed: null, graphql: null, before: async () => {},
  }
  const iso = () => new Date(Math.floor(g.now / 1000) * 1000).toISOString().replace('.000Z', 'Z')
  g.repo = (id, name, more = {}) => {
    const repo = { id, name, private: true, pulls: new Map(), comments: [], reviewComments: [], ...more }
    g.repos.set(id, repo)
    return repo
  }
  g.pull = (repo, number, user, more = {}) => {
    const pr = { number, title: 'Change ' + number, state: 'open', user, requested_reviewers: [], updated_at: iso(), html_url: `https://github.com/${repo.name}/pull/${number}`, reviews: [], events: [], ...more }
    repo.pulls.set(number, pr)
    return pr
  }
  const stamp = (user, body) => ({ id: ++g.serial, user, body, created_at: iso(), updated_at: iso() })
  g.comment = (repo, number, user, body, path = 'pull') => {
    const pr = repo.pulls.get(number)
    if (pr) pr.updated_at = iso()
    const c = { ...stamp(user, body), html_url: `https://github.com/${repo.name}/${path}/${number}#issuecomment-${g.serial}` }
    repo.comments.push(c)
    return c
  }
  g.inline = (repo, number, user, body, root) => {
    repo.pulls.get(number).updated_at = iso()
    const c = { ...stamp(user, body), pull_request_url: `https://api.github.com/repos/${repo.name}/pulls/${number}`, path: 'src/dock.ts', ...(root && { in_reply_to_id: root }), html_url: `https://github.com/${repo.name}/pull/${number}#discussion_r${g.serial}` }
    repo.reviewComments.push(c)
    return c
  }
  g.review = (repo, number, user, state, body = '') => {
    const pr = repo.pulls.get(number)
    pr.updated_at = iso()
    const { id } = stamp()
    const r = { id, user, state, body, ...(state !== 'PENDING' && { submitted_at: iso() }), html_url: `${pr.html_url}#pullrequestreview-${id}` }
    pr.reviews.push(r)
    pr.requested_reviewers = pr.requested_reviewers.filter((x) => x.id !== user.id)
    return r
  }
  g.ask = (repo, number, reviewer, by) => {
    const pr = repo.pulls.get(number)
    pr.updated_at = iso()
    pr.requested_reviewers.push(reviewer)
    pr.events.push({ id: ++g.serial, event: 'review_requested', created_at: iso(), actor: by, review_requester: by, requested_reviewer: reviewer })
  }
  g.edit = (comment, body) => Object.assign(comment, { body, updated_at: iso() })

  g.fetch = async (address, init = {}) => {
    const url = new URL(address)
    assert.equal(url.origin, 'https://api.github.com')
    assert.equal(init.redirect, 'manual')
    const path = url.pathname, q = url.searchParams
    const token = init.headers.Authorization.replace(/^Bearer /, '')
    g.calls.push(path + url.search)
    await g.before(path, q)
    const reply = (data, status = 200, headers = {}) =>
      new Response(status === 304 ? null : JSON.stringify(data), { status, headers: { ...g.headers, ...headers } })
    const failure = g.fail(path, q, token)
    if (failure) return reply({ message: failure.message ?? 'refused' }, failure.status, failure.headers)
    const who = g.tokens.get(token)
    if (!who) return reply({ message: 'Bad credentials' }, 401)
    const listed = (rows, wrap = (x) => x) => {
      const size = Math.min(Number(q.get('per_page') || 30), g.perPage), page = Number(q.get('page') || 1)
      const items = rows.slice((page - 1) * size, page * size)
      const link = (n, rel) => {
        const next = new URL(url)
        next.searchParams.set('page', n)
        return `<${next}>; rel="${rel}"`
      }
      const last = Math.max(1, Math.ceil(rows.length / size))
      const etag = '"' + require('node:crypto').createHash('sha1').update(token + JSON.stringify(items)).digest('hex') + '"'
      if (init.headers['If-None-Match'] === etag) return reply(null, 304)
      return reply(wrap(items), 200, { etag, ...(page < last && { link: [link(page + 1, 'next'), link(last, 'last')].join(', ') }) })
    }
    if (path === '/user') return reply(who)
    const shown = [...g.repos.values()].filter((r) => !r.hidden).map((r) => ({ id: r.id, full_name: r.name, private: r.private }))
    if (path === '/user/repos') return token.startsWith('ghu') ? reply({}, 500) : listed(shown)
    if (path === '/user/installations') return token.startsWith('ghu') ? listed(g.installed ?? [{ id: 7 }], (installations) => ({ installations })) : reply({ message: 'not an app' }, 403)
    if (/^\/user\/installations\/\d+\/repositories$/.test(path)) return listed(shown, (repositories) => ({ repositories }))
    if (path === '/graphql') return reply(g.graphql(JSON.parse(init.body)))
    const match = /^\/repos\/([^/]+\/[^/]+)\/(.+)$/.exec(path)
    const repo = match && [...g.repos.values()].find((r) => !r.hidden && r.name.toLowerCase() === match[1].toLowerCase())
    if (!repo) return [...g.repos.values()].some((r) => match && r.formerly === match[1]) ? reply({}, 301, { location: 'https://api.github.com/repositories/1' }) : reply({ message: 'Not Found' }, 404)
    const recent = (rows) => {
      const sign = q.get('direction') === 'asc' ? 1 : -1
      return rows.filter((r) => !q.get('since') || r.updated_at >= q.get('since').replace(/\.\d+Z/, 'Z'))
        .sort((a, b) => sign * (a.updated_at.localeCompare(b.updated_at) || a.id - b.id))
    }
    const bare = ({ reviews, events, files, ...pr }) => pr
    if (match[2] === 'issues/comments') return listed(recent(repo.comments))
    if (match[2] === 'pulls/comments') return listed(recent(repo.reviewComments))
    if (match[2] === 'pulls') return listed(recent([...repo.pulls.values()]).map(bare))
    const [, number, rest] = /^(?:pulls|issues)\/(\d+)(?:\/(\w+))?$/.exec(match[2]) ?? []
    const pr = repo.pulls.get(Number(number))
    if (!pr) return reply({ message: 'Not Found' }, 404)
    return rest ? listed(pr[rest] ?? []) : reply(bare(pr))
  }
  return g
}

/** The package on a host that keeps grants, tasks and event keys as Atelier does. */
function install(t, { github = createGitHub(), db = new DatabaseSync(':memory:') } = {}) {
  const h = { github, db, commands: {}, registered: {}, view: true, released: [], routed: [], invalid: [], tasks: [], access: new Set(), broker: new Map(), items: new Map(), tokens: 0, rejectTitle: null, failRoute: 0 }
  t.mock.method(globalThis, 'fetch', (address, init) => github.fetch(address, init))
  t.mock.method(Date, 'now', () => github.now)
  const deny = (code) => Object.assign(new Error(code), { code })
  const events = new Map()
  const item = (id, more) => h.items.set(id, { id, name: id.toUpperCase(), scope: 'global', projectId: null, projectName: null, available: true, value: '', ...more })
  item('vault-mei', { value: 'pat-mei' })
  item('vault-kai', { value: 'pat-kai' })
  /** The person finishes 連接 GitHub: the same account always gives the same handle. */
  h.authorize = (person = people.mei) => {
    const id = 'oauth-' + person.login
    item(id, { value: JSON.stringify({ type: 'atelier_oauth', provider: 'github', account: person.login, scopes: [] }) })
    h.broker.set(id, { person, status: 'ok', token: null })
    return id
  }
  const connectionOf = (id) => {
    const c = h.items.has(id) && h.broker.get(id)
    return c ? { id, provider: c.provider ?? 'github', account: c.person.login, scopes: [], status: c.status, missingScopes: [], installUrl: 'https://github.com/apps/atelier-sample/installations/new' } : null
  }
  const projects = [{ id: 'one', name: 'Harbor', workflows: [{ id: 'flow', name: 'Review' }] }, { id: 'two', name: 'Studio', workflows: [] }]
  const allowed = (projectId) => assert.ok(h.access.has(projectId), 'project is not authorized')
  h.current = { projectId: 'one' }
  let dispose
  const launch = () => {
    activate({
      id: 'atelier-github-pr',
      onDispose: (fn) => (dispose = fn),
      pullRequests: { registerStatusProvider: (id, fn) => (h.registered['status:' + id] = fn) },
      features: { register: (id, fn) => (h.registered['feature:' + id] = fn) },
      deployments: { helpers: {}, registerVerifier: (id, fn) => (h.registered['verifier:' + id] = fn) },
      publication: { registerProvider: (id, fn) => (h.registered['publication:' + id] = fn) },
      commands: { ValidationError: Error, register: (name, fn) => (h.commands[name.replace('atelier-github-pr.', '')] = fn) },
      workspace: {
        fromOwnView: () => h.view,
        currentTask: () => h.current,
        openStore: () => new Proxy(db, { get: (o, k) => (k === 'close' ? () => {} : (o[k].bind?.(o) ?? o[k])) }),
        credentials: {
          describe: (id) => {
            if (!h.items.has(id)) return null
            const { value, ...rest } = h.items.get(id)
            return rest
          },
          read: async (id) => {
            if (!h.items.has(id)) throw deny('credential_not_granted')
            return h.items.get(id).value
          },
          release: (id) => h.released.push(id),
        },
        oauth: {
          connection: connectionOf,
          accessToken: async (id, options) => {
            const c = h.broker.get(id)
            if (!c || !h.items.has(id)) throw deny('credential_not_granted')
            if (c.status !== 'ok') throw deny('oauth_reauth')
            if (!c.token || options?.fresh) {
              github.tokens.delete(c.token)
              c.token = 'ghu-' + ++h.tokens
              github.tokens.set(c.token, c.person)
            }
            return { token: c.token, expiresAt: github.now + 8 * 3_600_000, provider: 'github', account: c.person.login, scopes: [] }
          },
        },
        intake: {
          projects: () => projects,
          authorize: (id, on) => (on ? h.access.add(id) : h.access.delete(id)),
          status({ projectId, taskId }) {
            allowed(projectId)
            const task = h.tasks.find((x) => x.taskId === taskId && x.projectId === projectId)
            if (!task) throw new Error('no such task')
            return task
          },
          invalidate(input) {
            allowed(input.projectId)
            h.invalid.push(input)
          },
          async route(input) {
            allowed(input.projectId)
            await h.beforeRoute?.(input)
            if (h.failRoute > 0 && h.failRoute--) throw new Error('host stopped')
            if (h.rejectTitle && input.title.includes(h.rejectTitle)) throw new Error('looks like a secret')
            const seen = events.get(input.key)
            if (seen) return { taskId: seen, action: 'duplicate' }
            let task = input.taskId && h.tasks.find((x) => x.taskId === input.taskId)
            const action = task ? 'followup' : 'created'
            if (!task) h.tasks.push((task = { taskId: 'task-' + (h.tasks.length + 1), projectId: input.projectId, status: 'in_progress' }))
            events.set(input.key, task.taskId)
            h.routed.push({ ...input, routedTo: task.taskId })
            if (h.loseReply) {
              h.loseReply = false
              throw new Error('reply lost')
            }
            return { taskId: task.taskId, action }
          },
        },
      },
    })
  }
  launch()
  t.after(() => dispose())
  h.restart = () => (dispose(), launch())
  h.list = async () => (await h.commands.list()).connections
  h.settle = async () => {
    for (let i = 0; i < 2000; i++) {
      await new Promise((r) => setImmediate(r))
      if (!(await h.list()).some((c) => c.busy)) return
    }
    assert.fail('sync did not settle')
  }
  /** Time passes and every enabled connection reads once. */
  h.read = async (ms = 300_000) => {
    github.now += ms
    for (const { id } of await h.list()) await h.commands.sync({ id })
    await h.settle()
  }
  h.connect = async (credential = 'vault-mei', id) => (await h.commands.connect({ credential, ...(id && { id }) })).id
  h.configure = async (id, change = {}) => {
    const { projectId, workflowId, enabled, all, repositories, triggers, bots } = (await h.list()).find((c) => c.id === id)
    await h.commands.configure({ id, projectId: projectId ?? 'one', workflowId, enabled, all, repositories, triggers, bots, ...change })
    await h.settle()
  }
  /** Connected and syncing to project one from this moment. */
  h.enabled = async (change = {}, credential) => {
    const id = await h.connect(credential)
    await h.configure(id, { enabled: true, ...change })
    github.now += 60_000
    return id
  }
  h.keys = () => h.routed.map((e) => e.key)
  return h
}

module.exports = { install, createGitHub, people, start }
