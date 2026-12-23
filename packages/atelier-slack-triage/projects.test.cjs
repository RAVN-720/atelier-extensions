'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { open } = require('./test-host.cjs')

const direct = { channel: '*', projectId: 'first', days: 1, auto: true, enabled: true, unified: true }
const channel = { channel: 'C100001', projectId: 'first', enabled: true }
const week = 7 * 86400000 + 1
const projects = (f, from = 0) => f.delivered().slice(from).map(([, project]) => project)
const finish = (f, projectId) => {
  for (const task of f.tasks) if (task.projectId === projectId) task.status = 'done'
}

test('mentions and private messages change project together; open threads stay with their task until it ends', async (t) => {
  const f = open(t)
  const slot = await f.connect('alpha')
  const route = (input) => f.commands.route(input)
  await route({ ...direct, slot })
  await route({ ...direct, slot, channel: 'dm' })
  const root = f.say('alpha', 'C200002', '<@UALPHA> please check the draft')
  const older = f.say('alpha', 'C200003', 'We talked here', { user: 'UALPHA' })
  await f.read()
  assert.deepEqual(projects(f), ['first'])
  f.watched.push({ projectId: 'first', taskId: 'task-1', url: 'https://alpha.slack.com/archives/C200004/p1779999000000000' })

  // Not read yet when the project changes: neither lost nor sent to both.
  const reply = { thread_ts: root.ts }
  f.say('alpha', 'C200002', 'Any news?', reply)
  f.say('alpha', 'C200005', '<@UALPHA> another topic')
  await route({ ...direct, slot, channel: 'dm', projectId: 'second' })
  let row = await f.connection(slot)
  assert.deepEqual(row.routes.map((r) => [r.channel, r.projectId]), [['*', 'second'], ['dm', 'second']])
  assert.equal(row.pinnedProjectId, 'second')
  f.say('alpha', 'C200003', 'A reply where I took part', { thread_ts: older.ts })
  f.say('alpha', 'C200004', 'A reply in a watched thread', { thread_ts: '1779999000.000000' })
  f.say('alpha', 'D400004', 'Are you around?')
  await f.read()
  await f.read()
  assert.deepEqual(projects(f, 1).sort(), ['first', 'first', 'second', 'second', 'second'])
  assert.deepEqual(f.tasks.map((x) => x.projectId), ['first', 'second', 'second', 'second'])
  assert.equal(f.notes.length, 0)
  assert.deepEqual([...f.grants].sort(), ['first', 'second'])
  f.restart()
  await f.read()
  assert.equal(f.delivered().length, 6)

  // The task ended: the thread goes on in the project now and outdates what waits in the old one.
  finish(f, 'first')
  f.watched.length = 0
  f.say('alpha', 'C200002', 'One more thing', reply)
  f.say('alpha', 'C200004', 'Nobody watches this any more', { thread_ts: '1779999000.000000' })
  await f.read()
  await f.read()
  assert.deepEqual(projects(f, 6), ['second'])
  assert.deepEqual(f.invalid.filter((x) => x.key.endsWith(':moved')).map((x) => x.projectId), ['first'])
  assert(f.grants.has('first'))
  await f.read(week)
  await f.commands.list()
  assert.deepEqual([...f.grants], ['second'])
  row = await f.connection(slot)
  assert.equal(row.routes.some((r) => r.previous), false)
  assert.deepEqual([row.sync.error, f.delivered().length], [null, 7])
  f.restart()
  assert.equal((await f.connection(slot)).conflict, undefined)

  // Back to the first project, with the second one's work still open.
  await route({ ...direct, slot, projectId: 'first' })
  f.say('alpha', 'C200002', 'Still there?', reply)
  f.say('alpha', 'C200006', '<@UALPHA> yet another topic')
  await f.read()
  await f.read()
  assert.deepEqual(projects(f, 7).sort(), ['first', 'second'])
})

test('a delivery whose answer was lost is retried in the same project', async (t) => {
  const f = open(t)
  const slot = await f.connect('alpha')
  const row = { ...direct, slot, channel: 'dm' }
  await f.commands.route(row)
  f.say('alpha', 'D400001', 'Are you around?')
  f.lost = true
  await f.read(200000)
  assert.equal(f.lost, false)
  await f.commands.route({ ...row, projectId: 'second' })
  await f.read()
  await f.read()
  assert.deepEqual(projects(f), ['first'])
  assert.equal(f.tasks.length, 1)
})

test('every message people post in a routed channel opens or follows up a task in its project', async (t) => {
  const f = open(t)
  const slot = await f.connect('alpha')
  const route = (input) => f.commands.route({ ...channel, slot, ...input })
  f.say('alpha', 'C100001', 'Said before the channel was routed', { ts: ((f.time - 60000) / 1000).toFixed(6) })
  await route({})
  const root = f.say('alpha', 'C100001', 'The export fails')
  f.say('alpha', 'C100001', 'Deploy finished', { bot_id: 'B1', user: undefined })
  f.say('alpha', 'C100002', 'A channel nobody routed')
  await f.read()
  await f.read()
  assert.deepEqual(projects(f), ['first'])
  const [task] = f.tasks
  assert.equal(task.projectId, 'first')
  assert.match(f.routed.at(-1).content, /routes to this project/)
  assert.equal(f.routed.at(-1).proposalCommand, 'atelier-outbox.agent.propose')

  // A reply joins the task that has its thread; the owner's own reply outdates waiting drafts.
  f.say('alpha', 'C100001', 'Also for CSV', { thread_ts: root.ts })
  await f.read()
  f.say('alpha', 'C100001', 'Looking into it', { thread_ts: root.ts, user: 'UALPHA' })
  await f.read()
  assert.equal(f.tasks.length, 1)
  assert.deepEqual(projects(f), ['first', 'first'])
  assert(f.invalid.some((x) => x.key.endsWith(':self') && x.scope.endsWith(root.ts.replace('.', ''))))
  // Answered before it went: a reply followed by the owner's own goes nowhere.
  f.say('alpha', 'C100001', 'And for XLSX?', { thread_ts: root.ts })
  f.say('alpha', 'C100001', 'Yes, both', { thread_ts: root.ts, user: 'UALPHA' })
  await f.read()
  await f.read()
  assert.deepEqual(projects(f), ['first', 'first'])

  // A new project: open work stays, new messages go to the new one.
  await route({ projectId: 'second' })
  assert.deepEqual((await f.connection(slot)).routes[0].previous, [{ projectId: 'first' }])
  f.say('alpha', 'C100001', 'Please also export the dates', { thread_ts: root.ts })
  f.say('alpha', 'C100001', 'The print button fails')
  await f.read()
  await f.read()
  assert.deepEqual(projects(f, 2), ['first', 'second'])
  assert.deepEqual(f.tasks.map((x) => x.projectId), ['first', 'second'])

  // The first project's work is done and its access over; the thread goes on in the new project.
  finish(f, 'first')
  await f.read(week)
  await f.commands.list()
  assert.deepEqual([...f.grants], ['second'])
  f.say('alpha', 'C100001', 'It fails again', { thread_ts: root.ts })
  await f.read()
  await f.read()
  assert.deepEqual(projects(f, 4), ['second'])

  // Paused: nothing more arrives.
  await route({ projectId: 'second', enabled: false })
  f.say('alpha', 'C100001', 'Anyone?')
  await assert.rejects(f.read(), /啟用接收/)
  assert.equal(f.delivered().length, 5)
})

test('two connections share a project, and its access ends with the last one that needs it', async (t) => {
  const f = open(t)
  const route = (input) => f.commands.route(input)
  const [a, b] = [await f.connect('alpha'), await f.connect('beta')]
  await assert.rejects(f.connect('alpha'), /已經連線/)
  await route({ ...direct, slot: a })
  await route({ ...direct, slot: b })
  await route({ ...channel, slot: a })
  // The same channel and time in both workspaces.
  for (const to of ['alpha', 'beta']) f.say(to, 'C200002', '<@U' + to.toUpperCase() + '> please check', { ts: '1780000005.000000' })
  await f.read()
  assert.deepEqual(projects(f), ['first', 'first'])
  assert.equal(f.tasks.length, 2)
  f.restart()
  assert.deepEqual((await f.commands.list()).connections.map((c) => c.conflict), [undefined, undefined])
  await route({ ...direct, slot: a, enabled: false })
  await route({ ...channel, slot: a, enabled: false })
  assert(f.grants.has('first'))
  await route({ ...direct, slot: a })
  await route({ ...direct, slot: b, projectId: 'second' })
  // The second connection left, with its task still open there.
  await f.commands.disconnect({ slot: a })
  assert.deepEqual([...f.grants].sort(), ['first', 'second'])
  await f.commands.disconnect({ slot: b })
  assert.deepEqual([...f.grants], [])
})

test('a shared workspace can route direct messages separately without leaking a tagged DM to mentions', async t => {
  const f = open(t)
  const slot = await f.connect('alpha')
  await f.commands.route({ ...direct, slot, independent: true })
  await f.commands.route({ ...direct, slot, channel: 'dm', independent: true, projectId: 'second' })
  f.say('alpha', 'D200001', '<@UALPHA> direct')
  f.say('alpha', 'C200002', '<@UALPHA> group', { mpim: true })
  f.say('alpha', 'C200003', '<@UALPHA> public')
  await f.read()
  assert.deepEqual(projects(f).sort(), ['first', 'second', 'second'])
  f.restart()
  assert.deepEqual((await f.connection(slot)).routes.map(r => r.projectId), ['first', 'second'])
})
