'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createNotifications } = require('./notifications.cjs')
const { createSlack } = require('./slack.cjs')
const { createDirectMessages } = require('./dm.cjs')

const since = 1780000000000
const root = '1779999999.000000'
const ts = '1780000001.000001'
const reply = '1780000002.000002'
const account = { teamId: 'TABC', userId: 'UME', url: 'https://example.slack.com', userToken: 'fixture' }
const message = { user: 'UOTHER', channel: 'C123', ts, threadTs: root, text: 'Private sample' }
const link = account.url + '/archives/C123/p1779999999000000'
const ok = (data) => Response.json({ ok: true, ...data })

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const routed = [],
    invalid = [],
    watches = []
  const intake = {
    route(data) {
      routed.push(data)
      return { taskId: 'task', action: 'created' }
    },
    invalidate(data) {
      invalid.push(data)
    },
    watched: () => watches,
  }
  const open = () => {
    const notifications = createNotifications({
      ...account,
      db,
      intake,
      route: () => ({ enabled: true, projectId: 'project', autoSince: since }),
    })
    t.after(() => notifications.stop())
    return notifications
  }
  return { db, routed, invalid, watches, open, intake }
}

test('a mention in a reply tracks later messages across restart and retries without copying content', async (t) => {
  const { routed, invalid, open } = setup(t)
  const reader = open()
  assert.equal(await reader.deliver(message), false)
  await reader.deliver({ ...message, text: '<@UME>' })
  await reader.flush()
  reader.stop()
  const next = open()
  await next.deliver({ ...message, ts: reply })
  await next.deliver({ ...message, ts: reply })
  await next.flush()
  await next.flush()
  await next.deliver({ ...message, ts: '1780000003.000003', user: 'UME' })
  await next.deliver({ ...message, ts: reply, editedTs: '1780000004.000004' })
  assert.equal(invalid.length, 2)
  assert.equal(invalid[1].scope, link)
  assert.equal(invalid[1].at, 1780000004000)
  assert.match(routed[0].content, /target,context,body/)
  assert.match(routed[0].content, /Received, thanks!/)
  assert.equal(routed.length, 2)
  assert.equal(routed[0].scope, link)
  assert.equal(routed[1].scope, link)
  assert.equal(
    routed[1].target,
    account.url + '/archives/C123/p1780000002000002?thread_ts=' + root + '&cid=C123',
  )
  assert.equal(routed[1].key, 'slack:TABC:UME:C123:' + reply)
  assert.equal(routed[1].proposalCommand, 'atelier-outbox.agent.propose')
  assert.equal(routed[1].content.includes(message.text), false)
  assert.equal(routed[1].content.includes('actions'), true)
  assert.match(routed[1].content, /^Slack thread https:\/\/example\.slack\.com\/archives\/C123\/p1779999999000000 in channel C123 has 1 new message from UOTHER/)
})

test('replies to a watched thread outside configured channels are polled; unwatch removes that subscription', async (t) => {
  const { routed, watches, open, db } = setup(t)
  const reader = open()
  watches.push(link, link.replace('example.', 'other.'))
  let calls = 0
  const client = createSlack({
    ...account,
    db,
    channels: [],
    since,
    mentions: true,
    subscriptions: reader.threads,
    onMessage: reader.deliver,
    fetch: (url, init) => {
      calls++
      assert.match(url, /conversations.replies$/)
      assert.equal(new URLSearchParams(init.body).get('oldest'), '1780000000.000000')
      return ok({ messages: [{ type: 'message', ts, thread_ts: root, user: 'UOTHER', text: 'hello' }] })
    },
  })
  await client.poll()
  client.stop()
  await reader.flush()
  assert.equal(calls, 1)
  assert.equal(routed.length, 1)
  watches.length = 0
  assert.deepEqual(reader.threads(), [])
  assert.equal(await reader.deliver({ ...message, ts: reply }), false)
})

test('self participation, subscriptions, and retries do not require a configured channel', async (t) => {
  const { routed, open, intake } = setup(t)
  const reader = open()
  await reader.deliver({ ...message, user: 'UME' })
  intake.route = (() => {
    const route = intake.route
    let fail = true
    return (data) => {
      if (fail) {
        fail = false
        throw Error('offline')
      }
      return route(data)
    }
  })()
  await reader.deliver({ ...message, ts: reply })
  await assert.rejects(reader.flush(), /offline/)
  await reader.flush()
  await reader.deliver({ ...message, channel: 'C456', subscribed: true })
  await reader.flush()
  assert.equal(routed.length, 2)
})

test('DM search results go as one batch per conversation; group history goes too; search and history share a key', async (t) => {
  const { db, intake, routed, invalid, open } = setup(t)
  const notifications = open()
  intake.messageCategory = text => text === 'OK' ? '簡短確認' : null
  const dm = { type: 'message', user: 'UOTHER', ts, text: 'OK' }
  const client = createDirectMessages({
    ...account,
    db,
    intake,
    notifications,
    since,
    projectId: 'project',
    now: () => since + 100000,
    fetch: (url, init) => {
      const req = new URL(url)
      if (req.pathname.endsWith('/conversations.list')) {
        return ok({
          channels:
            req.searchParams.get('types') === 'mpim'
              ? [{ id: 'G111', is_mpim: true }]
              : [{ id: 'D222', is_im: true }],
        })
      }
      if (req.pathname.endsWith('/search.messages'))
        return ok({
          messages: {
            // The owner's own message comes before the other two, so they wait for an answer.
            matches: [dm, { ...dm, ts: reply }, { ...dm, ts: '1780000000.500000', user: 'UME' }].map((m) => ({
              ...m,
              channel: { id: 'D222' },
            })),
          },
        })
      if (req.pathname.endsWith('/conversations.history')) return ok({ messages: [dm] })
      return ok({ messages: [] })
    },
  })
  await client.poll()
  client.stop()
  assert.equal(client.status().error, null)
  assert.deepEqual(client.status().history, [null, null])
  assert.equal(invalid.length, 1)
  assert.equal(routed.length, 2)
  const [direct] = routed.filter((e) => e.key.startsWith('slack-dm-'))
  assert.equal(direct.messageCategory, '簡短確認')
  assert.equal(direct.target, account.url + '/archives/D222/p1780000002000002')
  assert.match(direct.content, /^Slack DM https:\/\/example\.slack\.com\/archives\/D222 has 2 new messages from UOTHER/)
  assert.equal(routed.filter((e) => e.key.includes('G111')).length, 1)
  assert.deepEqual(notifications.threads(), [])
})

test('ignore each DM before batching, including rules added after collection, without saving the words', async t => {
  const { intake, open, routed, db } = setup(t)
  intake.messageCategory = text => text === 'morning' ? '閒聊' : null
  const reader = open()
  const dm = { ...message, channel: 'D123', dm: true }
  await reader.deliver({ ...dm, text: 'Please review' })
  await reader.deliver({ ...dm, ts: reply, text: 'morning' })
  intake.ignored = input => input.category === '閒聊'
  await reader.flush()
  assert.equal(routed.length, 1)
  assert.equal(routed[0].target.includes(ts.replace('.', '')), true)
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM slack_messages').all()), /morning|Please review/)
  intake.ignored = input => input.projectId === 'project' && input.url.includes('/D123/')
  await reader.deliver({ ...dm, ts: '1780000004.000001' })
  await reader.flush()
  intake.ignored = () => false
  await reader.flush()
  assert.equal(routed.length, 1)
})

test('independent DMs can start together, while a follow-up waits for its original task', async t => {
  const { open, intake } = setup(t)
  const reader = open()
  const calls = []
  const gate = Promise.withResolvers()
  const ready = Promise.withResolvers()
  intake.status = () => ({ status: 'in_progress' })
  intake.route = async input => {
    calls.push(input)
    if (calls.length === 4) ready.resolve()
    await gate.promise
    return { taskId: input.taskId || new URL(input.target).pathname.split('/')[2] }
  }
  for (let i = 1; i <= 5; i++)
    await reader.deliver({ channel: 'D00000' + i, user: 'UOTHER', dm: true, ts })
  const first = reader.flush()
  await ready.promise
  assert.equal(calls.length, 4)
  await reader.deliver({ channel: 'D000001', user: 'UOTHER', dm: true, ts: reply })
  const again = reader.flush()
  assert.equal(calls.length, 4)
  gate.resolve()
  await Promise.all([first, again])
  await reader.flush()
  assert.equal(calls.length, 6)
  assert.equal(calls.at(-1).taskId, 'D000001')
  assert.equal(calls.at(-1).target, account.url + '/archives/D000001/p1780000002000002')
})

test('an app reply while a task is being created invalidates the in-flight source', async t => {
  const { open, intake, invalid } = setup(t)
  const reader = open()
  const dm = { channel: 'D000003', dm: true }
  intake.route = async input => {
    await reader.deliver({ ...dm, ts: reply, user: 'UME', bot: true })
    assert(invalid.some(x => x.scope === input.scope && x.recipient === input.recipient))
    return { taskId: 'existing' }
  }
  await reader.deliver({ ...dm, ts, user: 'UOTHER' })
  await reader.flush()
})

test('a DM reply leaves other threads and later questions intact, including after a delayed read', async t => {
  const { open, invalid, routed } = setup(t)
  const reader = open()
  const dm = { channel: 'D000005', dm: true, user: 'UOTHER' }
  await reader.deliver({ ...dm, ts })
  await reader.deliver({ ...dm, ts: reply, threadTs: root })
  await reader.flush()
  assert.equal(routed.length, 2)
  await reader.deliver({ ...dm, ts: '1780000003.000000', user: 'UME' })
  assert(invalid.some(x => x.scope === routed[0].scope))
  assert(!invalid.some(x => x.scope === routed[1].scope))
  const earlier = await reader.deliver({ ...dm, ts: '1780000002.500000' })
  assert.equal(earlier.action, 'answered')
  await reader.deliver({ ...dm, ts: '1780000002.600000', threadTs: root })
  await reader.deliver({ ...dm, ts: '1780000004.000000' })
  await reader.deliver({ ...dm, ts: '1780000005.000000', user: 'UME', threadTs: root })
  await reader.flush()
  assert.equal(routed.length, 3)
  assert(invalid.some(x => x.scope === routed[1].scope))
  assert(!invalid.some(x => x.scope === routed[2].scope))
  assert.match(routed[2].target, /p1780000004000000$/)
})

test('a top-level DM answer does not invalidate the separate thread on a previously delivered root', async t => {
  const { open, invalid, routed } = setup(t)
  const reader = open()
  const dm = { channel: 'D000006', dm: true, user: 'UOTHER' }
  await reader.deliver({ ...dm, ts })
  await reader.flush()
  await reader.deliver({ ...dm, ts: reply, threadTs: ts })
  await reader.flush()
  assert.equal(routed[0].scope, routed[1].scope)
  await reader.deliver({ ...dm, ts: '1780000003.000000', user: 'UME' })
  assert(!invalid.some(x => x.scope === routed[1].scope))
})
