'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

const accounts = {
  alpha: { teamId: 'TALPHA', userId: 'UALPHA', url: 'https://alpha.slack.com/', userToken: 'alpha' },
  beta: { teamId: 'TBETA', userId: 'UBETA', url: 'https://beta.slack.com/', userToken: 'beta' },
}
const direct = { channel: '*', auto: true, enabled: true, days: 1, projectId: 'first' }
const secondary = { ...direct, slot: 'secondary', projectId: 'second' }
const tick = () => new Promise((resolve) => setImmediate(resolve))

function fixture(t, initial = {}, legacy) {
  const db = new DatabaseSync(':memory:')
  if (legacy) {
    db.exec('CREATE TABLE routes(channel TEXT PRIMARY KEY,data TEXT NOT NULL)')
    db.prepare('INSERT INTO routes VALUES(?,?)').run(legacy.channel, JSON.stringify(legacy))
  }
  const commands = {},
    tasks = [],
    notices = [],
    reads = [],
    grants = [],
    secrets = { ...initial }
  let dispose
  const f = { db, commands, tasks, notices, reads, grants, secrets, time: 1780000000000, results: () => [] }
  t.mock.method(Date, 'now', () => f.time)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = new URL(url)
    const token = init.headers.Authorization.slice(7)
    const account = (f.accounts || accounts)[token]
    const method = address.pathname.split('/').at(-1)
    const query = address.searchParams.get('query')
    reads.push({ method, token, query })
    assert.equal(address.origin, 'https://slack.com')
    const ok = (data) => Response.json({ ok: true, ...data })
    if (method === 'auth.test')
      return ok({ team_id: account.teamId, user_id: account.userId, url: account.url })
    if (method === 'search.messages') return ok({ messages: { matches: f.results(token, query) } })
    if (method === 'conversations.history') return ok({ messages: f.results(token, 'is:dm') })
    if (method === 'conversations.replies' && f.replies) return ok({ messages: f.replies })
    if (method === 'usergroups.list' && f.groups) return ok({ usergroups: f.groups })
    assert.fail('Unexpected Slack procedure')
  })
  const launch = () =>
    activate({
      id: 'example',
      onDispose(fn) {
        dispose = fn
      },
      commands: {
        register(name, fn) {
          commands[name.split('.')[1]] = fn
        },
        ValidationError: Error,
      },
      workspace: {
        fromOwnView: () => true,
        openStore: () => db,
        secrets: {
          read: async (k) => secrets[k],
          write: async (k, v) => {
            secrets[k] = v
          },
        },
        intake: {
          projects: () => ['first', 'second', 'third'].map((id) => ({ id, workflows: [] })),
          authorize: (...args) => grants.push(args),
          route(input) {
            notices.push(input)
            return { taskId: input.projectId + '-owner', action: 'followup' }
          },
          submit(input) {
            tasks.push(input)
            return { taskId: input.projectId + '-' + tasks.length }
          },
          search: () => [],
          status: () => ({ status: 'in_progress' }),
          notify: (notice) => notices.push(notice),
        },
      },
    })
  launch()
  f.restart = () => {
    const close = db.close
    db.close = () => {}
    dispose()
    db.close = close
    launch()
  }
  t.after(() => dispose())
  return f
}

test('two owners can use the same channel and message IDs without sharing tasks, grants, drafts or secrets', async (t) => {
  const f = fixture(t)
  const { connect, route, sync, list, decide } = f.commands
  await connect({ userToken: 'alpha' })
  await connect({ slot: 'secondary', userToken: 'beta' })
  await connect({ dmUserToken: 'alpha' })
  await connect({ slot: 'secondary', dmUserToken: 'beta' })
  assert.equal(f.secrets['secondary-dm-connection'].teamId, 'TBETA')
  assert.deepEqual(Object.keys(f.secrets).sort(), [
    'connection',
    'dm-connection',
    'secondary-connection',
    'secondary-dm-connection',
  ])
  for (const r of [direct, secondary]) {
    await route(r)
    await route({ ...r, channel: 'dm' })
    await sync({ slot: r.slot })
    await tick()
  }
  const ts = ((f.time + 1000) / 1000).toFixed(6)
  f.time += 80000
  f.results = (token, q) => [
    {
      ts,
      user: 'UOTHER',
      type: 'message',
      channel: { id: q === 'is:dm' ? 'D123456' : 'C123456' },
      team_id: accounts[token].teamId,
      text: q === 'is:dm' ? 'Example update' : '<@' + accounts[token].userId + '> please assist',
    },
  ]
  for (const slot of ['primary', 'secondary']) await sync({ slot })
  f.time += 20000
  for (const slot of ['primary', 'secondary']) await sync({ slot })
  await tick()
  const data = await list()
  assert.equal(data.items.length, 2)
  assert.equal(data.secondary.items.length, 2)
  assert(data.items.every((r) => r.projectId === 'first' && r.url.startsWith(accounts.alpha.url)))
  assert(data.secondary.items.every((r) => r.projectId === 'second' && r.url.startsWith(accounts.beta.url)))
  assert(!data.projects.some((p) => p.id === 'second'))
  assert(!data.secondary.projects.some((p) => p.id === 'first'))
  assert.equal(f.tasks.length, 4)
  assert.equal(f.notices.length, 2)
  assert.equal(f.notices[0].proposalTarget.startsWith(accounts.alpha.url), true)
  assert.equal(f.notices[1].proposalTarget.startsWith(accounts.beta.url), true)
  assert.notEqual(f.notices[0].key, f.notices[1].key)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM cases').get().n, 1)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM secondary_cases').get().n, 1)
  const mention = data.secondary.items.find((x) => x.kind === 'mention')
  await assert.rejects(decide({ ...mention, action: 'draft' }))
  const scoped = await list({ taskId: mention.taskId })
  assert.deepEqual(scoped.items, [mention])
  assert.deepEqual(scoped.connection, {})
  assert.deepEqual(scoped.secondary.dmConnection, {})
  await assert.rejects(list({ taskId: '' }))
  f.restart()
  const reopened = await f.commands.list()
  assert.equal(reopened.items.length, 2)
  assert.equal(reopened.secondary.items.length, 2)
  await tick()
  await f.commands.sync()
  await f.commands.sync({ slot: 'secondary' })
  await tick()
  assert.equal(f.tasks.length, 4)
  assert.equal(f.notices.length, 2)
  await f.commands.route({ ...secondary, channel: 'dm', enabled: false })
  await f.commands.route({ ...secondary, enabled: false })
  assert.deepEqual(f.grants.at(-1), ['second', false])
  assert(!f.grants.some(([p, state]) => p === 'first' && !state))
  await assert.rejects(f.commands.route({ ...direct, channel: 'C888888', projectId: 'second' }))
})

test('pin team, owner, domain and direct destination. Invalid slots and raced connection changes fail closed', async (t) => {
  const f = fixture(t)
  const { connect, route, list } = f.commands
  await assert.rejects(connect({ userToken: 'alpha', slot: 'other' }))
  const racing = await Promise.allSettled([
    connect({ userToken: 'alpha' }),
    connect({ slot: 'secondary', userToken: 'alpha' }),
  ])
  assert.deepEqual(
    racing.map((row) => row.status),
    ['fulfilled', 'rejected'],
  )
  f.accounts = {
    ...accounts,
    sameHost: { ...accounts.beta, url: accounts.alpha.url },
    sameTeam: { ...accounts.beta, teamId: accounts.alpha.teamId },
    otherUser: { ...accounts.alpha, userId: 'UTHIRD' },
  }
  for (const token of ['sameHost', 'sameTeam', 'otherUser', 'alpha'])
    await assert.rejects(connect({ slot: 'secondary', userToken: token }))
  await assert.rejects(connect({ dmUserToken: 'otherUser' }))
  await assert.rejects(connect({ userToken: 'alpha', appToken: 'beta' }))
  await connect({ slot: 'secondary', userToken: 'beta' })
  await connect({ dmUserToken: 'alpha' })
  await route(direct)
  await assert.rejects(route({ ...secondary, projectId: 'first' }))
  await assert.rejects(route({ ...direct, channel: 'dm', projectId: 'third' }))
  await assert.rejects(route({ ...direct, projectId: 'third' }))
  assert.equal((await list()).pinnedProjectId, 'first')
  assert.equal(f.grants.length, 1)
})

test('legacy conflicting identities stay frozen without a read or a changed record', async (t) => {
  const f = fixture(t, { connection: accounts.alpha, 'dm-connection': accounts.beta }, direct)
  const data = await f.commands.list()
  assert.equal(data.blocked, true)
  assert.deepEqual(data.items, [])
  await assert.rejects(f.commands.sync())
  await assert.rejects(f.commands.route(direct))
  assert.deepEqual(f.reads, [])
  assert.deepEqual(JSON.parse(f.db.prepare('SELECT data FROM routes').get().data), direct)
})

test('unbound legacy route waits for explicit re-enablement and drops older mentions', async (t) => {
  const f = fixture(t, { connection: accounts.alpha }, { ...direct, autoSince: 1, since: 1 })
  const data = await f.commands.list()
  assert.equal(data.routes[0].enabled, false)
  assert.equal(f.reads.length, 0)
  f.results = () => [
    {
      channel: { id: 'D123456' },
      ts: ((f.time - 1000) / 1000).toFixed(6),
      text: '<@UALPHA>',
      user: 'UOTHER',
    },
  ]
  await f.commands.route(direct)
  await f.commands.sync()
  assert.equal((await f.commands.list()).items.length, 0)
})

test('a token switched to another identity stops discovery before transmitting any search', async (t) => {
  const f = fixture(t)
  await f.commands.connect({ userToken: 'alpha' })
  f.accounts = { alpha: accounts.beta }
  await assert.rejects(f.commands.route(direct))
  await tick()
  assert.equal((await f.commands.list()).blocked, true)
  assert(f.reads.every((r) => r.method === 'auth.test'))
  assert.equal(f.tasks.length, 0)
})

test('cross-workspace results from search are rejected for mention and DM routes', async (t) => {
  const f = fixture(t)
  await f.commands.connect({ userToken: 'alpha' })
  await f.commands.connect({ dmUserToken: 'alpha' })
  await f.commands.route(direct)
  await f.commands.route({ ...direct, channel: 'dm' })
  await f.commands.sync()
  const ts = ((f.time + 1000) / 1000).toFixed(6)
  f.time += 80000
  f.results = (_, query) => [
    {
      channel: { id: 'D123456' },
      user: 'UOTHER',
      ts,
      type: 'message',
      text: '<@UALPHA>',
      ...(query === 'is:dm'
        ? { team_id: 'TBETA' }
        : { permalink: 'https://beta.slack.com/archives/D123456/p' + ts.replace('.', '') }),
    },
  ]
  await f.commands.sync()
  const data = await f.commands.list()
  assert.equal(data.items.length, 0)
  assert(data.sync.error)
  assert(data.sync.dm.error)
  assert.equal(f.tasks.length, 0)
})

test('unified slots discover recent participation without backfill and route untagged replies to their own projects', async (t) => {
  const f = fixture(t)
  const { connect, route, sync, list } = f.commands
  await connect({ userToken: 'alpha' })
  await connect({ slot: 'secondary', userToken: 'beta' })
  const ts = ((f.time - 20000) / 1000).toFixed(6)
  const channel = { id: 'C123456' }
  f.results = (token, query) => {
    const self = token === 'alpha' ? 'UALPHA' : 'UBETA'
    if (token === 'alpha' && query === 'from:me') return [{ user: self, ts, channel, text: 'context' }]
    if (token === 'beta' && query === '<@UBETA>') return [{ user: 'UOTHER', ts, channel, text: query }]
    return []
  }
  await route({ ...direct, unified: true })
  await route({ ...secondary, unified: true })
  await tick()
  assert.equal(f.notices.length, 0)
  f.time += 301000
  f.replies = [
    { type: 'message', user: 'UOTHER', ts: ((f.time - 1000) / 1000).toFixed(6), thread_ts: ts, text: 'new' },
  ]
  await sync()
  await sync({ slot: 'secondary' })
  assert.deepEqual(
    f.notices.map((n) => n.projectId),
    ['first', 'second'],
  )
  const state = await list()
  assert.equal(state.items.length, 1)
  assert.equal(state.secondary.items.length, 1)
  assert.equal(state.secondary.items[0].taskId, 'second-owner')
  assert.equal(f.tasks.length, 0)
})

test('group tags need the switch, start when it is turned on, and stop with it', async (t) => {
  const f = fixture(t)
  const { connect, route, sync, list } = f.commands
  const text = '<@SWEB> can someone look?'
  const said = []
  const say = () => said.push({ user: 'UOTHER', ts: ((f.time - 1000) / 1000).toFixed(6), channel: { id: 'C123456' }, text })
  f.groups = [{ id: 'SWEB', users: ['UALPHA'], date_delete: 0 }]
  f.results = (_, query) => (query === '<@SWEB>' ? said : [])
  await connect({ userToken: 'alpha' })
  await route({ ...direct, unified: true })
  await tick()
  f.time += 61000
  say()
  await sync()
  assert.equal(f.reads.some((r) => r.method === 'usergroups.list'), false)

  f.time += 61000
  await route({ ...direct, unified: true, groups: true })
  await sync()
  assert.equal(f.notices.length, 0)
  f.time += 61000
  say()
  await sync()
  assert.equal(f.notices.length, 1)
  const [saved] = (await list()).routes
  assert.deepEqual([saved.groups, 'groupsSince' in saved], [true, false])

  await route({ ...direct, unified: true, groups: false })
  f.time += 61000
  say()
  await sync()
  assert.equal(f.notices.length, 1)
})
