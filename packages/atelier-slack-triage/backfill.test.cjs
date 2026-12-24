'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { open } = require('./test-host.cjs')
const { unansweredWindow } = require('./dm.cjs')

const dm = { channel: 'dm', projectId: 'first', days: 1, enabled: true }
const at = (ms) => (ms / 1000).toFixed(6)
/** Where each delivery points: channel and message, plus the thread for replies. */
const targets = (f) => f.routed.map((x) => x.target.replace('https://alpha.slack.com/archives/', ''))

test('private messages still waiting for an answer when collection starts are delivered once; answered ones are not', async (t) => {
  const f = open(t)
  const slot = await f.connect('alpha')
  // Before enabling: an answered conversation, an unanswered one, a thread with an unanswered reply,
  // and an unanswered message older than the window.
  const start = f.time
  f.said.push(
    { to: 'alpha', channel: 'D400001', text: 'Lunch?', user: 'UOTHER', ts: at(start - 50000) },
    { to: 'alpha', channel: 'D400001', text: 'Sure', user: 'UALPHA', ts: at(start - 40000) },
    { to: 'alpha', channel: 'D400002', text: 'Sent you the file', user: 'UALPHA', ts: at(start - 30000) },
    { to: 'alpha', channel: 'D400002', text: 'Can you review it?', user: 'UOTHER', ts: at(start - 20000) },
    { to: 'alpha', channel: 'D400002', text: 'Today if possible', user: 'UOTHER', ts: at(start - 10000) },
    { to: 'alpha', channel: 'D400003', text: 'Plan for Friday', user: 'UOTHER', ts: at(start - 60000) },
    { to: 'alpha', channel: 'D400003', text: 'Looks fine', user: 'UALPHA', ts: at(start - 55000), thread_ts: at(start - 60000) },
    { to: 'alpha', channel: 'D400003', text: 'One more change', user: 'UOTHER', ts: at(start - 5000), thread_ts: at(start - 60000) },
    { to: 'alpha', channel: 'D400007', text: 'Ready?', user: 'UOTHER', ts: at(start - 50000) },
    { to: 'alpha', channel: 'D400007', text: 'Yes', user: 'UALPHA', bot_id: 'BAPP', ts: at(start - 40000) },
    { to: 'alpha', channel: 'D400004', text: 'Old question', user: 'UOTHER', ts: at(start - unansweredWindow - 60000) },
  )
  f.time += 60000
  await f.commands.route({ ...dm, slot })
  await f.read()
  // One delivery per conversation, pointing at its latest unanswered message and naming the first.
  assert.deepEqual(targets(f).sort(), [
    'D400002/p' + at(start - 10000).replace('.', ''),
    'D400003/p' + at(start - 5000).replace('.', '') + '?thread_ts=' + at(start - 60000) + '&cid=D400003',
  ].sort())
  const two = f.routed.find((x) => x.target.includes('D400002'))
  assert.match(two.content, /Slack DM https:\/\/alpha\.slack\.com\/archives\/D400002 has 2 new messages from UOTHER/)
  assert.match(two.content, new RegExp('ts ' + at(start - 20000) + ' to ' + at(start - 10000)))

  // A restart looks back no more; a new message still arrives.
  f.restart()
  await f.read()
  assert.equal(f.routed.length, 2)
  f.say('alpha', 'D400001', 'Tomorrow then?')
  await f.read()
  assert.equal(f.routed.length, 3)

  // Looking back again sends nothing twice.
  f.db.exec('DELETE FROM dm_backfill')
  f.restart()
  await f.read()
  assert.equal(f.routed.length, 3)
})

test('a private-message route enabled before the upgrade looks back once', async (t) => {
  const f = open(t)
  const slot = await f.connect('alpha')
  const enabled = f.time
  await f.commands.route({ ...dm, slot })
  await f.read()
  assert.equal(f.routed.length, 0)
  // What version 1.6 left behind: messages from just before enabling that it never read, and no look-back record.
  f.said.push(
    { to: 'alpha', channel: 'D400005', text: 'Are you free at 10?', user: 'UOTHER', ts: at(enabled - 20000) },
    { to: 'alpha', channel: 'D400006', text: 'Thanks!', user: 'UOTHER', ts: at(enabled - 30000) },
    { to: 'alpha', channel: 'D400006', text: 'Any time', user: 'UALPHA', ts: at(enabled + 1000) },
  )
  f.db.exec('DROP TABLE dm_backfill')
  f.restart()
  await f.read()
  assert.deepEqual(targets(f), ['D400005/p' + at(enabled - 20000).replace('.', '')])
  f.restart()
  await f.read()
  assert.equal(f.routed.length, 1)
})
