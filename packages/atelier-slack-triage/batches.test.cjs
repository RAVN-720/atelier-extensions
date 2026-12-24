'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { open } = require('./test-host.cjs')

const direct = { channel: '*', projectId: 'first', days: 1, enabled: true }
const dm = { ...direct, channel: 'dm' }
const host = 'https://alpha.slack.com/archives/'
const link = (channel, m) => host + channel + '/p' + m.ts.replace('.', '')
const dmKey = (channel, m) =>
  'slack-dm-' + createHash('sha256').update(['TALPHA', 'UALPHA', channel, m.ts].join(':')).digest('hex')

async function connected(t, ...routes) {
  const f = open(t)
  const slot = await f.connect('alpha')
  for (const route of routes) await f.commands.route({ ...route, slot })
  return { f, slot }
}

test('a burst of private messages opens one task with one wake; later ones and thread replies follow it up', async (t) => {
  const { f } = await connected(t, dm)
  const burst = Array.from({ length: 12 }, (_, i) => f.say('alpha', 'D400001', 'Message ' + i))
  await f.read()
  assert.equal(f.routed.length, 1)
  const [first] = f.routed
  assert.equal(first.target, link('D400001', burst[11]))
  assert.equal(first.scope, link('D400001', burst[11]))
  assert.equal(first.key, dmKey('D400001', burst[11]))
  assert.match(first.content, /^Slack DM https:\/\/alpha\.slack\.com\/archives\/D400001 has 12 new messages from UOTHER/)
  assert(first.content.includes('ts ' + burst[0].ts + ' to ' + burst[11].ts))
  assert(first.content.includes('first ' + link('D400001', burst[0])))
  assert.equal(first.content.includes('Message'), false)
  assert.deepEqual(f.tasks.map((x) => x.taskId), ['task-1'])

  // Read again: nothing new.
  await f.read()
  assert.equal(f.routed.length, 1)

  // Top-level messages and explicit replies follow up the same task with separate targets.
  const top = f.say('alpha', 'D400001', 'One more thing')
  const reply = f.say('alpha', 'D400001', 'About this one', { thread_ts: burst[3].ts })
  await f.read()
  assert.equal(f.routed.length, 3)
  assert.equal(f.routed[1].target, link('D400001', top))
  assert.equal(f.routed[2].target, link('D400001', reply) + '?thread_ts=' + burst[3].ts + '&cid=D400001')
  assert.match(f.routed[1].content, /has 1 new message/)
  assert.match(f.routed[1].content, /latest source key and target/)
  f.say('alpha', 'D400001', 'And this', { thread_ts: burst[3].ts })
  await f.read()
  assert.deepEqual(f.routed.map((x) => x.taskId), [undefined, 'task-1', 'task-1', 'task-1'])
  assert.equal(f.tasks.length, 1)
})

test('DM bursts wait ten seconds after the latest message, then use its target', async (t) => {
  const { f } = await connected(t, dm)
  f.say('alpha', 'D400002', 'Hi')
  await f.read(5000)
  const latest = f.say('alpha', 'D400002', 'Are you there?')
  await f.read(10500)
  assert.equal(f.routed.length, 0)
  await f.read(600)
  assert.equal(f.routed.length, 1)
  assert.equal(f.routed[0].target, link('D400002', latest))
  assert.match(f.routed[0].content, /has 2 new messages/)
})

test('waiting messages survive a restart and go once', async (t) => {
  const { f } = await connected(t, dm)
  f.say('alpha', 'D400003', 'Hi')
  await f.read(5000)
  f.restart()
  await f.read()
  f.restart()
  await f.read()
  assert.equal(f.routed.length, 1)
})

test('the owner answering drops what waits; answering later outdates the delivered draft', async (t) => {
  const { f } = await connected(t, dm)
  f.say('alpha', 'D400004', 'Question one')
  f.say('alpha', 'D400004', 'Question two')
  f.say('alpha', 'D400004', 'Both done', { user: 'UALPHA' })
  await f.read()
  await f.read()
  assert.equal(f.routed.length, 0)

  f.say('alpha', 'D400004', 'Another question')
  await f.read()
  assert.equal(f.routed.length, 1)
  f.say('alpha', 'D400004', 'Answered', { user: 'UALPHA' })
  await f.read()
  assert(f.invalid.some((x) => x.scope === f.routed[0].scope && x.key.includes(':self')))
  assert.equal(f.routed.length, 1)
})

test('a channel thread is one unit: its mention and replies go together, later replies follow up', async (t) => {
  const { f } = await connected(t, direct)
  const root = f.say('alpha', 'C200001', '<@UALPHA> can you check?')
  f.say('alpha', 'C200001', 'More detail', { thread_ts: root.ts })
  await f.read()
  await f.read()
  const scope = link('C200001', root)
  assert(f.routed.length >= 1 && f.routed.every((x) => x.scope === scope))
  assert.equal(f.tasks.length, 1)
  const before = f.routed.length
  f.say('alpha', 'C200001', 'Any update?', { thread_ts: root.ts })
  f.say('alpha', 'C200001', 'Please', { thread_ts: root.ts })
  await f.read()
  await f.read()
  assert.equal(f.routed.length, before + 1)
  assert.equal(f.routed.at(-1).scope, scope)
  assert.match(f.routed.at(-1).content, /^Slack thread https:\/\/alpha\.slack\.com\/archives\/C200001\/p\d+ in channel C200001 has 2 new messages/)
  assert.equal(f.tasks.length, 1)

  // Another top-level message is another thread.
  f.say('alpha', 'C200001', '<@UALPHA> a different topic')
  await f.read()
  await f.read()
  assert.equal(f.tasks.length, 2)
})

test('a group DM with a C id is one conversation, including a thread reply that mentions the owner', async (t) => {
  const { f } = await connected(t, direct, dm)
  const root = f.say('alpha', 'C500001', 'Lunch plans?', { mpim: true })
  await f.read()
  assert.equal(f.routed.length, 1)
  assert.equal(f.routed[0].target, link('C500001', root))
  assert.match(f.routed[0].content, /^Slack group DM https:\/\/alpha\.slack\.com\/archives\/C500001 has 1 new message/)
  const reply = f.say('alpha', 'C500001', '<@UALPHA> are you in?', { mpim: true, thread_ts: root.ts })
  await f.read()
  await f.read()
  assert.equal(f.routed.length, 2)
  assert.equal(f.routed[1].target, link('C500001', reply) + '?thread_ts=' + root.ts + '&cid=C500001')
  assert.equal(f.routed[1].taskId, 'task-1')
  assert.equal(f.tasks.length, 1)
  // A channel with a C id stays out of private messages.
  f.say('alpha', 'C500002', 'Public chatter')
  await f.read()
  assert.equal(f.routed.length, 2)
})

test('messages version 1.7 delivered one by one are not sent again; what follows joins the newest open task', async (t) => {
  const { f, slot } = await connected(t, dm)
  // Version 1.7 opened a task per message; the newest of them is done, the one before it is open.
  const old = ['Hi', 'Quick question', 'Thanks'].map((text) => f.say('alpha', 'D400009', text))
  const write = f.db.prepare('INSERT INTO ' + slot + '_slack_notifications VALUES(?,?,?,?,?)')
  old.forEach((m, i) => {
    const key = dmKey('D400009', m)
    const taskId = 'task-' + (i + 1)
    const at = Math.floor(Number(m.ts) * 1000)
    f.tasks.push({ taskId, projectId: 'first', status: i === 2 ? 'done' : 'in_progress', scope: link('D400009', m) })
    write.run('TALPHA:UALPHA', 'first', key, taskId, JSON.stringify({
      id: key, unified: true, kind: 'dm', routeKey: 'dm', channel: 'D400009', projectId: 'first', taskId,
      title: 'Slack 私訊', url: link('D400009', m), createdAt: at, updatedAt: at, revision: 1, state: 'linked', text: '', reply: '',
    }))
  })
  f.restart()
  await f.read()
  await f.read()
  assert.equal(f.routed.length, 0)

  f.say('alpha', 'D400009', 'Following up')
  f.say('alpha', 'D400009', 'Any news?')
  await f.read()
  assert.equal(f.routed.length, 1)
  assert.equal(f.routed[0].taskId, 'task-2')
  assert.equal(f.tasks.length, 3)
})

test('a continuous DM burst reaches its task after thirty seconds even with a recent message', async t => {
  const { f } = await connected(t, dm)
  for (let i = 0; i < 5; i++) {
    f.say('alpha', 'D400010', 'More')
    await f.read(6000)
  }
  assert.equal(f.routed.length, 0)
  await f.read(1100)
  assert.equal(f.routed.length, 1)
  assert.match(f.routed[0].content, /has 5 new messages/)
})
