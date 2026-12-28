'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

const accounts = {
  alpha: { teamId: 'TALPHA', userId: 'UALPHA', url: 'https://alpha.slack.com/', userToken: 'alpha' },
  beta: { teamId: 'TBETA', userId: 'UBETA', url: 'https://beta.slack.com/', userToken: 'beta' },
  gamma: { teamId: 'TGAMMA', userId: 'UGAMMA', url: 'https://gamma.slack.com/', userToken: 'gamma' },
}
const direct = { channel: '*', auto: true, enabled: true, days: 1, projectId: 'first' }
const tick = () => new Promise((resolve) => setImmediate(resolve))

function fixture(t, initial = {}, legacy, notifications) {
  const db = new DatabaseSync(':memory:')
  if (legacy) {
    db.exec('CREATE TABLE routes(channel TEXT PRIMARY KEY,data TEXT NOT NULL)')
    db.prepare('INSERT INTO routes VALUES(?,?)').run(legacy.channel, JSON.stringify(legacy))
    if (legacy.binding) {
      const { projectId, ...pin } = legacy.binding
      db.exec('CREATE TABLE slot_guard(id INTEGER PRIMARY KEY,data TEXT NOT NULL)')
      db.prepare('INSERT INTO slot_guard VALUES(1,?)').run(JSON.stringify(pin))
    }
  }
  const commands = {},
    tasks = [],
    notices = [],
    reads = [],
    grants = [],
    released = [],
    secrets = { ...initial },
    // Grants named after the account; the values are the tokens Slack sees.
    vault = { alpha: 'alpha', beta: 'beta', gamma: 'gamma', alpha2: 'alpha', linear: 'linear-key' }
  let dispose
  const f = { db, commands, tasks, notices, reads, grants, released, secrets, vault, time: 1780000000000, results: () => [] }
  t.mock.method(Date, 'now', () => f.time)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = new URL(url)
    if (address.hostname === 'api.linear.app') {
      const viewer = f.linear[init.headers.authorization]
      return Response.json({
        data: { viewer: { id: viewer, active: true, organization: { id: 'org' } }, teams: { nodes: [{ id: 'team' }] } },
      })
    }
    const token = init.headers.Authorization.slice(7)
    const account = (f.accounts || accounts)[token]
    if (!account) return Response.json({ ok: false, error: 'invalid_auth' })
    const method = address.pathname.split('/').at(-1)
    const query = address.searchParams.get('query')
    reads.push({ method, token, query })
    assert.equal(address.origin, 'https://slack.com')
    const ok = (data) => Response.json({ ok: true, ...data })
    if (method === 'auth.test')
      return ok({ team_id: account.teamId, user_id: account.userId, url: account.url })
    if (method === 'conversations.list' && f.channels) return ok(f.channels(token, address.searchParams))
    if (method === 'apps.connections.open') return ok({ url: 'wss://events.slack.com/link' })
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
        notifications,
        fromOwnView: () => true,
        openStore: () => db,
        secrets: {
          read: async (k) => secrets[k],
          write: async (k, v) => {
            assert.equal(typeof v, 'object')
            secrets[k] = v
          },
          remove: (k) => {
            delete secrets[k]
          },
        },
        credentials: {
          describe: (k) => (vault[k] ? { id: k, name: k.toUpperCase(), projectName: null, available: true } : null),
          read: async (k) => {
            if (!vault[k]) throw Object.assign(new Error('gone'), { code: 'credential_not_found' })
            return vault[k]
          },
          release: (k) => released.push(k),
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
  f.add = async (credential) => (await commands.connect({ credential })).id
  f.get = async (id) => (await commands.list()).connections.find((c) => c.id === id)
  t.after(() => dispose())
  return f
}

test('connections with the same channel and message IDs share no tasks, grants, drafts or tokens', async (t) => {
  const f = fixture(t)
  const { route, sync, list } = f.commands
  assert.deepEqual(await list(), { connections: [] })
  const ids = []
  for (const name of ['alpha', 'beta', 'gamma']) ids.push(await f.add(name))
  const projects = ['first', 'second', 'third']
  for (const [i, slot] of ids.entries()) {
    await route({ ...direct, slot, projectId: projects[i] })
    await route({ ...direct, slot, projectId: projects[i], channel: 'dm' })
    await sync({ slot })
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
  for (const slot of ids) await sync({ slot })
  // Another search covers the same messages.
  f.time += 60000
  for (const slot of ids) await sync({ slot })
  await tick()
  const { connections } = await list()
  assert.deepEqual(connections.map((c) => c.id), ids)
  for (const [i, name] of ['alpha', 'beta', 'gamma'].entries()) {
    const c = connections[i]
    assert.equal('items' in c, false)
    assert.deepEqual(c.projects.map((p) => p.id), projects)
    assert.equal(c.credentials.user.name, name.toUpperCase())
    assert.deepEqual(Object.keys(c.credentials), ['user', 'app', 'dm'])
    assert.equal(c.credentials.dm, null)
    // A mention and a private message each, in the connection's own project and workspace.
    const own = f.notices.filter((n) => n.projectId === projects[i])
    assert.equal(own.length, 2)
    assert(own.every((n) => new URL(n.target).hostname === new URL(accounts[name].url).hostname))
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM ' + ids[i] + '_slack_notifications').get().n, 2)
  }
  // Nothing goes through the old intake any more: no task submissions and no separate wake-ups.
  assert.equal(f.tasks.length, 0)
  assert.equal(f.notices.length, 6)
  assert.equal(new Set(f.notices.map((n) => n.key)).size, 6)
  // Neither a value nor a vault item reaches the store or the secrets beyond its grant id.
  assert.deepEqual(f.secrets, {})
  assert.deepEqual(
    f.db.prepare('SELECT data FROM connections').all().map((r) => JSON.parse(r.data)),
    ['alpha', 'beta', 'gamma'].map((user) => ({ items: { user } })),
  )
  assert.equal(f.commands.decide, undefined)
  f.restart()
  const reopened = await f.commands.list()
  assert.deepEqual(reopened.connections.map((c) => c.id), ids)
  await tick()
  for (const slot of ids) await f.commands.sync({ slot })
  await tick()
  assert.equal(f.notices.length, 6)
  const second = { ...direct, slot: ids[1], projectId: 'second' }
  await f.commands.route({ ...second, channel: 'dm', enabled: false })
  await f.commands.route({ ...second, enabled: false })
  assert.deepEqual(f.grants.at(-1), ['second', false])
  assert(!f.grants.some(([p, state]) => p === 'first' && !state))
})

test('pin team, owner and domain. Unknown connections and raced changes fail closed', async (t) => {
  const f = fixture(t)
  const { connect, route } = f.commands
  await assert.rejects(connect({ credential: 'alpha', slot: 'other' }))
  const racing = await Promise.allSettled([f.add('alpha'), f.add('beta')])
  assert.deepEqual(
    racing.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  const slot = racing[0].value
  f.accounts = {
    ...accounts,
    sameHost: { ...accounts.beta, url: accounts.alpha.url },
    sameTeam: { ...accounts.beta, teamId: accounts.alpha.teamId },
    otherUser: { ...accounts.alpha, userId: 'UTHIRD' },
  }
  for (const token of ['sameHost', 'sameTeam', 'otherUser']) f.vault[token] = token
  for (const token of ['sameHost', 'sameTeam', 'alpha2']) await assert.rejects(f.add(token), /已經連線/)
  await assert.rejects(f.add('missing'), /已刪除/)
  assert.deepEqual(f.released, ['sameHost', 'sameTeam', 'alpha2', 'missing'])
  assert.equal((await f.commands.list()).connections.length, 1)
  const present = f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 's%_cases' AND name<>'secondary_cases'").all()
  assert.deepEqual(present.map((r) => r.name), [slot + '_cases'])
  for (const field of ['user', 'dm']) await assert.rejects(connect({ slot, field, credential: 'otherUser' }), /原本的/)
  await assert.rejects(connect({ slot, field: 'app', credential: 'beta' }), /即時接收/)
  await assert.rejects(connect({ slot, field: 'user', credential: null }))
  const beta = await f.add('beta')
  await connect({ slot, field: 'dm', credential: 'alpha2' })
  await route({ ...direct, slot })
  await assert.rejects(route({ ...direct, slot: beta, projectId: 'missing' }))
  await assert.rejects(route({ ...direct, slot, projectId: 'missing' }))
  assert.equal((await f.get(slot)).pinnedProjectId, 'first')
  assert.equal(f.grants.length, 1)
})

test('the two slots of version 1.5 become connections and move to the vault one token at a time', async (t) => {
  const who = { id: 'person', org: 'org' }
  const f = fixture(
    t,
    {
      connection: { ...accounts.alpha, linearToken: 'linear-key', who },
      'dm-connection': accounts.alpha,
      'secondary-dm-connection': accounts.beta,
    },
    { ...direct, autoSince: 1, since: 1, unified: false, binding: { teamId: 'TALPHA', userId: 'UALPHA', host: 'alpha.slack.com', projectId: 'first' } },
  )
  f.linear = { 'linear-key': 'person', stranger: 'someone' }
  const { connect, list } = f.commands
  const [first, second] = (await list()).connections
  assert.deepEqual([first.id, second.id], ['primary', 'secondary'])
  // The Linear key moved to another package: it is neither shown nor read.
  assert.deepEqual(first.credentials, { user: { saved: true }, app: null, dm: { saved: true } })
  assert.deepEqual(second.credentials, { user: null, app: null, dm: { saved: true } })
  // A mention route of the old intake waits until a person enables it again.
  assert.deepEqual([first.routes[0].enabled, first.routes[0].held], [false, true])
  assert.match(first.sync.error || '', /./)
  await assert.rejects(f.commands.sync({ slot: 'primary' }))
  assert(!f.reads.some((r) => r.method === 'search.messages'))
  // The update alone changes no saved token, so the earlier version could still run.
  assert.deepEqual(Object.keys(f.secrets), ['connection', 'dm-connection', 'secondary-dm-connection'])

  await assert.rejects(connect({ slot: 'primary', credential: 'beta' }))
  assert.equal(f.secrets.connection.userToken, 'alpha')
  await assert.rejects(connect({ slot: 'primary', field: 'linear', credential: 'linear' }))
  await connect({ slot: 'primary', credential: 'alpha' })
  // Without a Slack token left in it, the saved record goes, with the old Linear key.
  assert.deepEqual(Object.keys(f.secrets), ['dm-connection', 'secondary-dm-connection'])
  await connect({ slot: 'primary', field: 'dm', credential: null })
  assert.deepEqual(Object.keys(f.secrets), ['secondary-dm-connection'])
  await connect({ slot: 'secondary', credential: 'beta' })
  await connect({ slot: 'secondary', field: 'dm', credential: 'beta' })
  assert.deepEqual(f.secrets, {})
  const third = await f.add('gamma')
  f.restart()
  const { connections } = await f.commands.list()
  assert.deepEqual(connections.map((c) => c.id), ['primary', 'secondary', third])
  assert.deepEqual(connections.map((c) => c.credentials.user.name), ['ALPHA', 'BETA', 'GAMMA'])
  assert.deepEqual([connections[0].routes[0].enabled, connections[0].routes[0].projectId], [false, 'first'])
  // Enabling it again keeps its project and starts a fresh window.
  await f.commands.route({ ...direct, slot: 'primary' })
  const [again] = (await f.get('primary')).routes
  assert.deepEqual([again.enabled, again.held, again.projectId], [true, undefined, 'first'])
  const stored = JSON.parse(f.db.prepare("SELECT data FROM routes WHERE channel='*'").get().data)
  assert.deepEqual([stored.unified, stored.autoSince], [true, f.time])
})

test('a replaced value applies at the next round; another account or a deleted item stops only that connection', async (t) => {
  const f = fixture(t)
  const { sync, connect, route } = f.commands
  const [a, b] = [await f.add('alpha'), await f.add('beta')]
  await route({ ...direct, slot: a })
  await route({ ...direct, slot: b, projectId: 'second' })
  await tick()
  f.accounts = { ...accounts, rotated: accounts.alpha }
  f.vault.alpha = 'rotated'
  f.time += 61000
  await sync({ slot: a })
  assert.equal(f.reads.filter((r) => r.method === 'search.messages').at(-1).token, 'rotated')

  delete f.vault.alpha
  f.time += 61000
  f.reads.length = 0
  await assert.rejects(sync({ slot: a }), /已刪除/)
  assert.deepEqual(f.reads, [])
  let row = await f.get(a)
  assert.deepEqual([row.blocked, row.credentials.user, row.sync.error], [false, { missing: true }, '保管庫項目已刪除，請重新選擇。'])
  assert.equal((await f.get(b)).sync.error, null)

  f.vault.alpha = 'beta'
  f.time += 61000
  await sync({ slot: a }).catch(() => {})
  assert.deepEqual([...new Set(f.reads.map((r) => r.method))], ['auth.test'])
  row = await f.get(a)
  assert.equal(row.blocked, true)
  assert.match(row.sync.error, /另一個 Slack 帳號/)
  await assert.rejects(sync({ slot: a }))
  await assert.rejects(connect({ slot: a, credential: 'beta' }))
  await connect({ slot: a, credential: 'alpha2' })
  assert.deepEqual(f.released, ['alpha'])
  f.time += 61000
  await sync({ slot: a })
  row = await f.get(a)
  assert.deepEqual([row.blocked, row.sync.error, row.routes[0].enabled], [false, null, true])
})

test('live events use their own item, and a Linear key is no longer taken', async (t) => {
  const f = fixture(t)
  const opened = []
  const original = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor(url) {
      opened.push(url)
    }
    close() {}
  }
  t.after(() => {
    globalThis.WebSocket = original
  })
  f.accounts = { ...accounts, events: accounts.alpha }
  f.vault.events = 'events'
  const slot = await f.add('alpha')
  await f.commands.connect({ slot, field: 'app', credential: 'events' })
  await assert.rejects(f.commands.connect({ slot, field: 'linear', credential: 'linear' }))
  await f.commands.route({ ...direct, slot })
  for (let i = 0; i < 20 && !opened.length; i++) await tick()
  assert.deepEqual(opened, ['wss://events.slack.com/link'])
  assert.equal(f.reads.find((r) => r.method === 'apps.connections.open').token, 'events')
  // Linear fields of an earlier view are not kept.
  await f.commands.route({ ...direct, slot, channel: 'C888888', teamKey: 'CASE', rules: '+bug' })
  const saved = JSON.parse(f.db.prepare('SELECT data FROM ' + slot + "_routes WHERE channel='C888888'").get().data)
  assert.deepEqual([saved.teamKey, saved.rules, saved.unified], ['', '', true])
})

test('removing a connection revokes its projects and vault items and leaves the others alone', async (t) => {
  const f = fixture(t, { connection: accounts.alpha })
  await f.commands.list()
  const beta = await f.add('beta')
  await f.commands.connect({ slot: beta, field: 'dm', credential: 'beta' })
  await f.commands.route({ ...direct, slot: 'primary' })
  await f.commands.route({ ...direct, slot: beta, projectId: 'second' })
  await f.commands.connect({ slot: beta, field: 'dm', credential: null })
  assert.deepEqual(f.released, [])
  await f.commands.disconnect({ slot: beta })
  assert.deepEqual(f.released, ['beta'])
  assert.deepEqual(f.grants.at(-1), ['second', false])
  assert.deepEqual((await f.commands.list()).connections.map((c) => c.id), ['primary'])
  await f.commands.route({ ...direct, slot: 'primary', channel: 'C888888', projectId: 'second' })
  await f.commands.disconnect({ slot: 'primary' })
  assert.deepEqual(f.secrets, {})
  f.restart()
  assert.deepEqual(await f.commands.list(), { connections: [] })
  assert.deepEqual((await f.get(await f.add('alpha'))).routes, [])
})

test('legacy conflicting identities stay frozen without a read or a changed record, until one is removed', async (t) => {
  const f = fixture(t, { connection: accounts.alpha, 'dm-connection': accounts.beta, 'secondary-connection': accounts.beta }, direct)
  const { connections } = await f.commands.list()
  assert.deepEqual(connections.map((c) => [c.conflict, c.routes]), [[true, []], [true, []]])
  for (const op of ['sync', 'route', 'connect'])
    await assert.rejects(f.commands[op]({ ...direct, slot: 'primary', credential: 'alpha' }), /衝突/)
  assert.deepEqual(f.reads, [])
  assert.deepEqual(JSON.parse(f.db.prepare('SELECT data FROM routes').get().data), direct)
  await f.commands.disconnect({ slot: 'primary' })
  const [left] = (await f.commands.list()).connections
  assert.deepEqual([left.id, left.blocked, left.connection.teamId], ['secondary', false, 'TBETA'])
})

test('unbound legacy route waits for explicit re-enablement and drops older mentions', async (t) => {
  const f = fixture(t, { connection: accounts.alpha }, { ...direct, autoSince: 1, since: 1 })
  const data = await f.get('primary')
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
  await f.commands.route({ ...direct, slot: 'primary' })
  await f.commands.sync({ slot: 'primary' })
  assert.equal(f.notices.length, 0)
})

test('a token switched to another identity stops discovery before transmitting any search', async (t) => {
  const f = fixture(t)
  const slot = await f.add('alpha')
  f.accounts = { alpha: accounts.beta }
  await assert.rejects(f.commands.route({ ...direct, slot }))
  await tick()
  assert.equal((await f.get(slot)).blocked, true)
  assert(f.reads.every((r) => r.method === 'auth.test'))
  assert.equal(f.tasks.length, 0)
})

test('cross-workspace results from search are rejected for mention and DM routes', async (t) => {
  const f = fixture(t)
  const slot = await f.add('alpha')
  await f.commands.route({ ...direct, slot })
  await f.commands.route({ ...direct, slot, channel: 'dm' })
  await f.commands.sync({ slot })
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
  await f.commands.sync({ slot })
  const data = await f.get(slot)
  assert.equal(f.notices.length, 0)
  assert(data.sync.error)
  assert(data.sync.dm.error)
  assert.equal(f.tasks.length, 0)
})

test('unified connections discover recent participation without backfill and route untagged replies to their own projects', async (t) => {
  const f = fixture(t)
  const { route, sync } = f.commands
  const [a, b] = [await f.add('alpha'), await f.add('beta')]
  const ts = ((f.time - 20000) / 1000).toFixed(6)
  const channel = { id: 'C123456' }
  f.results = (token, query) => {
    const self = token === 'alpha' ? 'UALPHA' : 'UBETA'
    if (token === 'alpha' && query === 'from:me') return [{ user: self, ts, channel, text: 'context' }]
    if (token === 'beta' && query === '<@UBETA>') return [{ user: 'UOTHER', ts, channel, text: query }]
    return []
  }
  await route({ ...direct, slot: a, unified: true })
  await route({ ...direct, slot: b, projectId: 'second', unified: true })
  await tick()
  assert.equal(f.notices.length, 0)
  f.time += 301000
  f.replies = [
    { type: 'message', user: 'UOTHER', ts: ((f.time - 1000) / 1000).toFixed(6), thread_ts: ts, text: 'new' },
  ]
  await sync({ slot: a })
  await sync({ slot: b })
  assert.equal(f.notices.length, 0)
  // Allow the new replies to settle.
  f.time += 120000
  await sync({ slot: a })
  await sync({ slot: b })
  assert.deepEqual(
    f.notices.map((n) => n.projectId),
    ['first', 'second'],
  )
  assert.equal(f.tasks.length, 0)
})

test('group tags need the switch, start when it is turned on, and stop with it', async (t) => {
  const f = fixture(t)
  const { route, sync } = f.commands
  const slot = await f.add('alpha')
  const text = '<@SWEB> can someone look?'
  const said = []
  const say = () => said.push({ user: 'UOTHER', ts: ((f.time - 1000) / 1000).toFixed(6), channel: { id: 'C123456' }, text })
  f.groups = [{ id: 'SWEB', users: ['UALPHA'], date_delete: 0 }]
  f.results = (_, query) => (query === '<@SWEB>' ? said : [])
  await route({ ...direct, slot, unified: true })
  await tick()
  f.time += 61000
  say()
  await sync({ slot })
  assert.equal(f.reads.some((r) => r.method === 'usergroups.list'), false)

  f.time += 61000
  await route({ ...direct, slot, unified: true, groups: true })
  await sync({ slot })
  assert.equal(f.notices.length, 0)
  f.time += 61000
  say()
  await sync({ slot })
  f.time += 120000
  await sync({ slot })
  assert.equal(f.notices.length, 1)
  const [saved] = (await f.get(slot)).routes
  assert.deepEqual([saved.groups, 'groupsSince' in saved], [true, false])

  await route({ ...direct, slot, unified: true, groups: false })
  f.time += 61000
  say()
  await sync({ slot })
  assert.equal(f.notices.length, 1)
})

test('two members in one workspace keep separate channel lists, events, projects and tokens across a restart', async t => {
  const f = fixture(t)
  f.accounts = { ...accounts, other: { ...accounts.alpha, userId: 'UOTHER' } }
  f.vault.other = 'other'
  const first = await f.add('alpha')
  const next = await f.add('other')
  f.channels = (token, params) => {
    assert.equal(params.get('team_id'), 'TALPHA')
    assert.equal(params.get('types'), 'private_channel')
    return { channels: [{ id: 'CABC123', name: token }, { id: 'G000003', is_mpim: true },
      { id: 'C000009', context_team_id: 'TBETA' }], response_metadata: { next_cursor: 'more' } }
  }
  for (const [slot, name] of [[first, 'alpha'], [next, 'other']]) {
    assert.deepEqual(await f.commands.channels({ slot, privateChannels: true }),
      { options: [{ id: 'CABC123', name }], cursor: 'more' })
    await f.commands.route({ ...direct, slot, independent: true })
    await f.commands.route({ ...direct, slot, channel: 'dm', projectId: 'second', independent: true })
  }
  await tick()
  f.restart()
  const rows = (await f.commands.list()).connections
  assert.deepEqual(rows.map(r => [r.blocked, r.connection.userId]), [[false, 'UALPHA'], [false, 'UOTHER']])
  for (const row of rows) assert.deepEqual(row.routes.map(r => r.projectId), ['first', 'second'])
  const ts = ((f.time + 1000) / 1000).toFixed(6)
  f.time += 80000
  f.results = (token, q) => q === 'is:dm' ? [] : [
    { ts, user: 'UAUTHOR', type: 'message', channel: { id: 'C123456' }, team_id: 'TALPHA', text: '<@UALPHA> <@UOTHER> review' },
  ]
  for (const slot of [first, next]) await f.commands.sync({ slot })
  f.time += 60000
  for (const slot of [first, next]) await f.commands.sync({ slot })
  assert.deepEqual(f.notices.map(n => n.recipient).sort(), ['TALPHA:UALPHA', 'TALPHA:UOTHER'])
  assert.equal(new Set(f.notices.map(n => n.key)).size, 2)
  await f.commands.disconnect({ slot: first })
  assert.equal((await f.get(next)).connection.userId, 'UOTHER')
  assert.deepEqual(f.released, ['alpha'])
})

test('a channel can be removed and added again without overriding another active rule', async t => {
  const f = fixture(t)
  const slot = await f.add('alpha')
  const input = { ...direct, slot, channel: 'CABC123', create: true }
  await f.commands.route(input)
  await assert.rejects(f.commands.route({ ...input, projectId: 'second' }), /已有同步規則/)
  await f.commands.route({ ...input, create: false, remove: true, enabled: false })
  assert.deepEqual((await f.get(slot)).routes, [])
  await f.commands.route({ ...input, projectId: 'second' })
  assert.equal((await f.get(slot)).routes[0].projectId, 'second')
})

test('one credential loss across DM and mention checks opens the affected account, including after restart', async t => {
  const posts = []
  const f = fixture(t, {}, undefined, { post: item => posts.push(item) })
  const slot = await f.add('alpha')
  await f.commands.route({ ...direct, slot })
  await f.commands.route({ ...direct, channel: 'dm', slot })
  const read = async () => {
    f.time += 120000
    if (f.vault.alpha === 'alpha') await f.commands.sync({ slot })
    else await assert.rejects(f.commands.sync({ slot }), /權杖|刪除/)
    await tick()
  }
  f.results = () => [{
    ts: ((f.time - 30000) / 1000).toFixed(6), type: 'message', user: 'UOTHER',
    channel: { id: 'C111111' }, text: '<@UALPHA> Can you review this?'
  }]
  await read()
  await read()
  assert.ok(f.notices.length > 0)
  assert.deepEqual(posts, [])
  f.vault.alpha = 'revoked'
  await read()
  await read()
  f.restart()
  await f.commands.list()
  await read()
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].target, { kind: 'view', viewId: 'example.connection', params: { connectionId: slot } })
  assert.equal(posts[0].kind, 'reconnect')
  assert.match(posts[0].title, /alpha.slack.com/)
  assert.match(posts[0].body, /使用者權杖/)
  assert.doesNotMatch(JSON.stringify(posts), /revoked/)
  f.vault.alpha = 'alpha'
  await read()
  delete f.vault.alpha
  await read()
  assert.equal(posts.length, 2)
  assert.notEqual(posts[0].key, posts[1].key)
})
