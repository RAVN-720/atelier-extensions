'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createDirectMessages } = require('./dm.cjs')
const { createTriage } = require('./triage.cjs')
const { activate } = require('./index.cjs')

const base = 1780000000000
const account = { teamId: 'TDEMO', userId: 'UDEMO', url: 'https://example.slack.com/' }
const stamp = (offset) => ((base + offset) / 1000).toFixed(6)
const msg = (offset, patch = {}) => ({
  type: 'message',
  ts: stamp(offset),
  channel: { id: 'D123456' },
  user: 'UOTHER',
  text: 'PRIVATE_BODY',
  files: [{ name: 'PRIVATE_FILE' }],
  ...patch,
})
const ok = (data) => Response.json({ ok: true, ...data })

function fixture(t, primary = account) {
  const db = new DatabaseSync(':memory:')
  const calls = [],
    drafts = [],
    tasks = [],
    routes = []
  const now = () => f.time
  const intake = {
    status: () => ({ status: 'in_progress' }),
    search: () => [],
    submit(input) {
      const task = tasks.find((row) => row.key === input.key)
      if (task) {
        assert.deepEqual(task, input)
        return { taskId: 'task' }
      }
      tasks.push(input)
      return { taskId: 'task' }
    },
    notify(input) {
      drafts.push(input)
    },
  }
  const queue = createTriage({ db, intake, routes: () => routes, identity: () => primary, now })
  const f = {
    db,
    calls,
    drafts,
    tasks,
    routes,
    queue,
    intake,
    time: base + 100000,
    results: [msg(1000)],
    history: [msg(1000)],
    replies: [],
    open(since = base) {
      const reader = createDirectMessages({
        ...account,
        userToken: 'fixture',
        db,
        intake,
        queue,
        projectId: 'demo',
        since,
        now,
        async fetch(url, options) {
          const u = new URL(url)
          const method = u.pathname.split('/').at(-1)
          const fields = Object.fromEntries(options.body ? new URLSearchParams(options.body) : u.searchParams)
          calls.push({ method, fields })
          assert.equal(u.origin, 'https://slack.com')
          assert.equal(options.redirect, 'error')
          assert.equal(options.headers.Authorization, 'Bearer fixture')
          if (f.fail === method && (!f.failChannel || f.failChannel === fields.channel)) return f.failure()
          if (method === 'search.messages') return ok({ messages: { matches: f.results } })
          if (method === 'conversations.history') return ok({ messages: f.history })
          if (method === 'conversations.replies') return ok({ messages: f.replies })
          assert.fail()
        },
      })
      t.after(() => reader.stop())
      return reader
    },
  }
  t.after(() => db.close())
  return f
}

test('search only discovers new human DMs and coalesces a burst after a quiet minute', async (t) => {
  const f = fixture(t)
  f.results.push(
    msg(80000),
    msg(-1, { channel: { id: 'DOLD' } }),
    msg(90000, { user: 'UDEMO' }),
    msg(91000, { channel: { id: 'G222' } }),
    msg(92000, { channel: { id: 'D333', is_mpim: true } }),
    msg(93000, { bot_id: 'B1' }),
    msg(94000, { app_id: 'A1' }),
    msg(95000, { user: 'USLACKBOT' }),
  )
  f.history = [msg(80000, { files: [] })]
  const reader = f.open()
  await reader.poll()
  assert.equal(f.calls[0].fields.query, 'is:dm')
  assert.equal(f.calls.length, 1)
  f.time += 40000
  await Promise.all([reader.poll(), reader.poll()])
  assert.equal(f.tasks.length, 1)
  assert.equal(f.drafts.length, 1)
  assert.equal(f.tasks[0].workflowId, null)
  assert.equal(f.tasks[0].notes, 'https://example.slack.com/archives/D123456/p1780000080000000')
  assert.equal(f.drafts[0].proposalTarget, f.tasks[0].notes)
  assert.equal(f.drafts[0].proposalCommand, 'atelier-outbox.agent.propose')
  for (const field of [f.tasks[0].notes, f.tasks[0].key, 'TDEMO', 'UDEMO', 'Never send'])
    assert(f.drafts[0].content.includes(field))
  assert.doesNotMatch(
    JSON.stringify([
      f.tasks,
      f.drafts,
      ...['dm_drafts', 'dm_heads', 'dm_sync'].map((table) => f.db.prepare('SELECT * FROM ' + table).all()),
    ]),
    /PRIVATE_|fixture/,
  )
  reader.stop()
  f.time += 60000
  await f.open().poll()
  assert.equal(f.drafts.length, 1)
})

test('unindexed top-level or threaded reply, removed message and bot never wake an agent', async (t) => {
  for (const history of [
    [msg(40000, { user: 'UDEMO' }), msg(1000)],
    [],
    [msg(1000, { bot_id: 'B1' })],
    [msg(1000, { reply_count: 1 })],
  ]) {
    const f = fixture(t)
    f.history = history
    f.replies = [msg(1000), msg(35000, { thread_ts: stamp(1000), user: 'UDEMO' })]
    const reader = f.open()
    await reader.poll()
    assert.equal(reader.status().error, null)
    assert.equal(f.tasks.length, 0)
    assert.equal(f.drafts.length, 0)
  }
})

test('thread link is recovered and verified, changing the activation window discards pending messages', async (t) => {
  const f = fixture(t)
  f.results = [
    msg(1000, {
      permalink: 'https://example.slack.com/archives/D123456/p1780000001000000?thread_ts=' + stamp(-1000),
    }),
  ]
  f.history = []
  f.replies = [msg(-1000), msg(1000, { thread_ts: stamp(-1000) })]
  const reader = f.open()
  await reader.poll()
  assert.equal(f.calls.at(-1).fields.ts, stamp(-1000))
  assert(f.tasks[0].notes.endsWith('?thread_ts=' + stamp(-1000) + '&cid=D123456'))
  f.results = f.history = [msg(99000)]
  await reader.poll()
  reader.stop()
  f.time += 70000
  await f.open(base + 100000).poll()
  assert.equal(f.drafts.length, 1)
})

test('scope failure, rate limits and incomplete history fail closed and recover across restarts', async (t) => {
  const f = fixture(t)
  f.fail = 'conversations.history'
  f.failure = () => Response.json({ ok: false, error: 'missing_scope' })
  const reader = f.open()
  await reader.poll()
  assert.equal(reader.status().error, 'missing_scope')
  assert.equal(f.tasks.length, 0)
  f.time += 60000
  f.failure = () => new Response('', { status: 429, headers: { 'retry-after': '130' } })
  await reader.poll()
  reader.stop()
  const next = f.open()
  await next.poll()
  assert.equal(next.status().retryAt, f.time + 130000)
  f.time += 130000
  f.failure = () => ok({ has_more: true, messages: f.history })
  await next.poll()
  assert.equal(next.status().error, 'invalid_response')
  assert.equal(f.tasks.length, 0)
  f.fail = null
  f.time += 60000
  await next.poll()
  assert.equal(next.status().error, null)
  assert.equal(f.drafts.length, 1)
})

test('a lost notification receipt reuses a stable task and draft key after a restart', async (t) => {
  const f = fixture(t)
  const queued = new Map()
  f.intake.notify = (input) => {
    if (queued.has(input.key)) {
      assert.deepEqual(input, queued.get(input.key))
      return
    }
    queued.set(input.key, input)
    throw Error('PRIVATE_ERROR')
  }
  const reader = f.open()
  await reader.poll()
  assert.equal(reader.status().error, 'dm_sync_failed')
  reader.stop()
  f.time += 60000
  const next = f.open()
  await next.poll()
  assert.equal(next.status().error, null)
  assert.equal(f.tasks.length, 1)
  assert.equal(queued.size, 1)
})

test('the same owner and mention route share one task, different teams never share a binding', async (t) => {
  for (const same of [true, false]) {
    const primary = same ? account : { ...account, teamId: 'TALT' }
    const f = fixture(t, primary)
    f.routes.push({ channel: '*', auto: true, enabled: true, projectId: 'demo', autoSince: base })
    f.results = f.history = [msg(1000, { text: '<@UDEMO> PRIVATE_BODY' })]
    const reader = f.open()
    await reader.poll()
    f.queue.ingest({ ...f.results[0], teamId: primary.teamId, threadTs: stamp(1000), channel: 'D123456' })
    f.time += 60000
    await f.queue.tick()
    await reader.poll()
    assert.equal(f.tasks.length, same ? 1 : 2)
    assert.equal(f.drafts.length, 1)
    assert.equal(!!f.queue.list()[0].reply, same)
    assert.doesNotMatch(JSON.stringify([f.tasks, f.drafts, f.queue.list()]), /PRIVATE_/)
  }
})

test('the DM-only credential, project grant and sync are isolated from the main connection', async (t) => {
  const db = new DatabaseSync(':memory:')
  const commands = {},
    secrets = { 'dm-connection': { ...account, userToken: 'saved' } },
    vault = { one: 'private', small: 'limited', other: 'main' },
    grants = [],
    auth = []
  let dispose
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    auth.push(options.headers.Authorization)
    if (url.endsWith('auth.test'))
      return Response.json(
        {
          ok: true,
          team_id: options.headers.Authorization === 'Bearer main' ? 'TALT' : 'TDEMO',
          user_id: account.userId,
          url: account.url,
        },
        { headers: options.headers.Authorization === 'Bearer limited' ? { 'x-oauth-scopes': 'search:read' } : {} },
      )
    assert.equal(new URL(url).searchParams.get('query'), 'is:dm')
    return ok({ messages: { matches: [] } })
  })
  activate({
    id: 'demo',
    onDispose(fn) {
      dispose = fn
    },
    commands: {
      register(name, fn) {
        commands[name.slice(5)] = fn
      },
      ValidationError: Error,
    },
    workspace: {
      fromOwnView: () => true,
      openStore: () => db,
      secrets: {
        read: async (k) => secrets[k],
        write: async () => assert.fail('Values stay in the vault'),
        remove: (k) => {
          delete secrets[k]
        },
      },
      credentials: {
        describe: (k) => ({ id: k, name: k }),
        read: async (k) => vault[k],
        release() {},
      },
      intake: { projects: () => [{ id: 'p', workflows: [] }], authorize: (...args) => grants.push(args) },
    },
  })
  t.after(() => dispose())
  const slot = 'primary'
  const route = { slot, channel: 'dm', auto: true, enabled: true, days: 1, projectId: 'p' }
  const list = async () => (await commands.list()).connections[0]
  for (const patch of [
    { teamKey: 'ABC' },
    { days: 2 },
    { workflowId: 'other' },
    { rules: 'text' },
    { auto: false },
  ])
    await assert.rejects(commands.route({ ...route, ...patch }))
  await commands.route(route)
  await commands.sync({ slot })
  assert.equal(auth.at(-1), 'Bearer saved')
  for (const credential of ['small', 'other']) await assert.rejects(commands.connect({ slot, field: 'dm', credential }))
  await assert.rejects(commands.connect({ slot, field: 'dm', credential: 'small' }), /im:history/)
  await assert.rejects(commands.connect({ slot, credential: 'other' }))
  assert.equal(secrets['dm-connection'].userToken, 'saved')
  await commands.connect({ slot, field: 'dm', credential: 'one' })
  assert.deepEqual(secrets, {})
  await commands.sync({ slot })
  assert.equal(auth.at(-1), 'Bearer private')
  const first = await list()
  assert.deepEqual(first.connection, {})
  assert.equal(first.dmConnection.teamId, account.teamId)
  assert(first.sync.dm.lastSync)
  assert.doesNotMatch(JSON.stringify(first), /private/)
  await commands.route({ ...route, enabled: false })
  await assert.rejects(commands.sync({ slot }))
  assert.deepEqual(grants, [
    ['p', true],
    ['p', false],
  ])
  // Without its own item, direct messages use the ordinary token, which then needs the same scopes.
  await assert.rejects(commands.connect({ slot, field: 'dm', credential: null }))
  await commands.connect({ slot, credential: 'small' })
  await commands.connect({ slot, field: 'dm', credential: null })
  await assert.rejects(commands.route(route), /im:history/)
  await commands.connect({ slot, credential: 'one' })
  await commands.route(route)
  assert.equal((await list()).routes[0].enabled, true)
})

test('edits and obvious conversation endings do not leave an empty task', async (t) => {
  for (const m of [msg(1000, { edited: { ts: stamp(2000) } }), msg(1000, { text: '好的，謝謝！', files: [] })]) {
    const f = fixture(t)
    f.results = f.history = [m]
    const reader = f.open()
    await reader.poll()
    assert.equal(reader.status().error, null)
    assert.equal(f.tasks.length, 0)
  }
})

test('a channel error does not prevent a different DM from being processed', async (t) => {
  const f = fixture(t)
  f.results = [msg(500, { channel: { id: 'D000000' } }), msg(1000)]
  f.fail = 'conversations.history'
  f.failChannel = 'D000000'
  f.failure = () => Response.json({ ok: false, error: 'channel_not_found' })
  const reader = f.open()
  await reader.poll()
  assert.equal(reader.status().error, 'channel_not_found')
  assert.equal(f.drafts.length, 1)
  assert(f.drafts[0].content.includes('/D123456/'))
})

test('a sensitive first message and an ordinary follow-up can receive one manual draft only', async (t) => {
  for (const patch of [
    { text: 'Can I take time off?' },
    { text: '請假半天' },
    { files: [{ name: 'PRIVATE_FILE' }] },
  ]) {
    const f = fixture(t)
    const first = msg(200, { files: [], ...patch })
    const last = msg(1000, { files: [], text: 'Will join online later' })
    f.results = f.history = [last, first]
    await f.open().poll()
    assert.equal(f.drafts.length, 1)
    assert.equal(f.drafts[0].proposalTarget, f.tasks[0].notes)
    assert.match(f.drafts[0].key, /^slack-review-[a-f0-9]{64}$/)
    assert.doesNotMatch(JSON.stringify([f.tasks, f.drafts]), /PRIVATE_FILE|time off\?|請假半天|Will join/)
  }
})
