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
  const open = () =>
    createNotifications({
      ...account,
      db,
      intake,
      route: () => ({ enabled: true, projectId: 'project', autoSince: since }),
    })
  return { db, routed, invalid, watches, open, intake }
}

test('a mention in a reply tracks later messages across restart and retries without copying content', async (t) => {
  const { routed, invalid, open } = setup(t)
  const reader = open()
  assert.equal(await reader.deliver(message), false)
  await reader.deliver({ ...message, text: '<@UME>' })
  const next = open()
  await next.deliver({ ...message, ts: reply })
  await next.deliver({ ...message, ts: reply })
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
  await assert.rejects(reader.deliver({ ...message, ts: reply }), /offline/)
  await reader.deliver({ ...message, ts: reply })
  await reader.deliver({ ...message, channel: 'C456', subscribed: true })
  assert.equal(routed.length, 2)
})

test('all DM search results and group history route separately; duplicate search and history share a key', async (t) => {
  const { db, intake, routed, invalid, open } = setup(t)
  const notifications = open()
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
            matches: [dm, { ...dm, ts: reply }, { ...dm, ts: '1780000003.000003', user: 'UME' }].map((m) => ({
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
  assert.equal(routed.length, 3)
  assert.equal(routed.filter((e) => e.key.startsWith('slack-dm-')).length, 2)
  assert.equal(routed.filter((e) => e.key.includes('G111')).length, 1)
  assert.deepEqual(notifications.threads(), [])
})
