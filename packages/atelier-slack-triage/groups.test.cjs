'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createGroupMentions } = require('./groups.cjs')
const { createNotifications } = require('./notifications.cjs')

const start = 1780000000000
const account = { teamId: 'TABC', userId: 'UME', url: 'https://example.slack.com', userToken: 'fixture' }
const at = (seconds) => (start / 1000 + seconds).toFixed(6)
const message = (id, seconds, patch = {}) => ({
  channel: { id: 'G123', is_private: true },
  user: 'UOTHER',
  text: `<@${id}> is staging down?`,
  ts: at(seconds),
  ...patch,
})

function setup(t) {
  const db = new DatabaseSync(':memory:')
  const world = { time: start + 100000, groups: [], messages: {}, queries: [], lists: 0, listError: null, routed: [] }
  const fetch = async (url, init) => {
    const u = new URL(url)
    if (u.pathname.endsWith('/usergroups.list')) {
      world.lists++
      assert.equal(new URLSearchParams(init.body).get('include_users'), 'true')
      return Response.json(world.listError ? { ok: false, error: world.listError } : { ok: true, usergroups: world.groups })
    }
    const query = u.searchParams.get('query')
    world.queries.push(query)
    return Response.json({ ok: true, messages: { matches: world.messages[query] || [], paging: { page: 1, pages: 1 } } })
  }
  const notify = createNotifications({
    ...account,
    db,
    intake: { route: (data) => (world.routed.push(data), { taskId: 'task', action: 'created' }), invalidate() {} },
    route: () => ({ enabled: true, projectId: 'project', autoSince: start }),
    groups: () => reader.ids(),
  })
  const reader = createGroupMentions({ ...account, db, fetch, since: start, now: () => world.time, onMessage: notify.deliver })
  t.after(() => {
    reader.stop()
    notify.stop()
    db.close()
  })
  return { world, reader, notify }
}
const group = (id, users = ['UME', 'UOTHER'], patch = {}) => ({ id, team_id: 'TABC', users, date_delete: 0, ...patch })

test('a tag on a group I belong to opens work once; other, deleted and earlier ones do not', async (t) => {
  const { world, reader, notify } = setup(t)
  world.groups = [group('SMINE'), group('SOTHER', ['UOTHER']), group('SGONE', undefined, { date_delete: 5 })]
  world.messages = {
    '<@SMINE>': [
      message('SMINE', 20),
      message('SMINE', 10, { user: 'UME' }),
      message('SMINEX', 9),
      message('SMINE', -60),
    ].reverse(),
  }
  await reader.poll()
  await reader.poll()
  await notify.flush()
  assert.deepEqual([...new Set(world.queries)], ['<@SMINE>'])
  assert.equal(world.routed.length, 1)
  assert.match(world.routed[0].content, /tag a user group/)
  assert.equal(world.routed[0].content.includes('staging'), false)
  assert.equal(reader.status().error, null)
})

test('a live event with the subteam form counts, and naming me directly is a direct mention', async (t) => {
  const { world, reader, notify } = setup(t)
  world.groups = [group('SMINE')]
  await reader.poll()
  const event = { teamId: 'TABC', channel: 'C1', user: 'UOTHER', ts: at(30) }
  await notify.deliver({ ...event, text: '<!subteam^SMINE|@web> hello' })
  await notify.deliver({ ...event, ts: at(31), text: '<!subteam^SMINE> <@UME> hello' })
  await notify.deliver({ ...event, ts: at(32), text: '<!subteam^SOTHER> hello' })
  await notify.flush()
  assert.deepEqual(
    world.routed.map((r) => /tag a user group/.test(r.content)),
    [true, false],
  )
})

test('groups take turns, membership follows Slack, and a missing permission is reported', async (t) => {
  const { world, reader, notify } = setup(t)
  world.groups = ['SA', 'SB', 'SC'].map((id) => group(id))
  await reader.poll(2)
  await reader.poll(2)
  assert.deepEqual(world.queries, ['<@SA>', '<@SB>', '<@SC>', '<@SA>'])
  assert.equal(world.lists, 1)

  world.groups = [group('SB')]
  world.time += 3600000
  await reader.poll()
  assert.deepEqual(reader.ids(), ['SB'])

  world.time += 3600000
  world.listError = 'missing_scope'
  world.messages = { '<@SB>': [message('SB', 7300)] }
  await reader.poll()
  assert.equal(reader.status().error, 'missing_scope')
  await notify.flush()
  assert.equal(world.routed.length, 1)
})
