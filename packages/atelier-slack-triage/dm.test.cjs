'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')
const { open } = require('./test-host.cjs')

const account = { teamId: 'TDEMO', userId: 'UDEMO', url: 'https://example.slack.com/' }
const ok = (data) => Response.json({ ok: true, ...data })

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
      intake: {
        projects: () => [{ id: 'p', workflows: [] }],
        authorize: (...args) => grants.push(args),
        route: () => assert.fail('No message arrives'),
        watched: () => [],
      },
    },
  })
  t.after(() => dispose())
  const slot = 'primary'
  const route = { slot, channel: 'dm', auto: true, enabled: true, days: 1, projectId: 'p' }
  const list = async () => (await commands.list()).connections[0]
  for (const patch of [{ days: 2 }, { workflowId: 'other' }])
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

test('one unreadable private conversation is skipped by id; only a missing scope asks for scopes', async (t) => {
  const f = open(t)
  const slot = await f.connect('alpha')
  await f.commands.route({ slot, channel: 'dm', projectId: 'first', days: 1, enabled: true })
  // Group DMs have C ids; a closed conversation still listed answers channel_not_found.
  f.conversations = { im: ['D400001', 'D400002'], mpim: ['C500001'] }
  f.failing = { D400002: 'channel_not_found' }
  f.say('alpha', 'D400001', 'Hi')
  await f.read()
  await f.read()
  let { sync } = await f.connection(slot)
  assert.equal(sync.error, null)
  assert.deepEqual(sync.dm.history, [null, null])
  assert.deepEqual(sync.dm.skipped, ['D400002'])
  assert.equal(f.routed.length, 1)

  f.failing.mpim = 'missing_scope'
  await f.read()
  ;({ sync } = await f.connection(slot))
  assert.deepEqual(sync.dm.history, [null, 'missing_scope'])
  assert.match(sync.error, /缺少權限.*mpim:history/)
})
