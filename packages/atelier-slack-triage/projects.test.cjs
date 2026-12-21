'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { open } = require('./test-host.cjs')

const direct = { channel: '*', projectId: 'first', days: 1, auto: true, enabled: true, unified: true }
const channel = { channel: 'C100001', projectId: 'first', days: 30, auto: true, enabled: true }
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
  assert.deepEqual([row.sync.error, row.items.length], [null, 7])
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
  for (const unified of [true, false]) {
    const before = f.delivered().length
    const row = { ...direct, slot, unified, channel: 'dm' }
    await f.commands.route({ ...row, enabled: true })
    f.say('alpha', 'D40000' + Number(unified), 'Are you around?')
    f.lost = true
    await f.read(100000)
    assert.equal((await f.connection(slot)).items.length, Number(!unified))
    await f.commands.route({ ...row, projectId: 'second' })
    await f.read()
    await f.read()
    assert.equal(f.lost, false)
    assert.deepEqual(projects(f, before), ['first'])
    assert.equal((await f.connection(slot)).items.length, 1 + Number(!unified))
    await f.commands.route({ ...row, enabled: false })
  }
})

test('a channel changes project: written work ends where it began, waiting reports and new ones go to the new project', async (t) => {
  const f = open(t)
  const slot = await f.connect('alpha')
  await f.commands.connect({ slot, field: 'linear', credential: 'linear' })
  const row = { ...channel, slot, teamKey: 'CASE' }
  const items = async () => Object.fromEntries((await f.connection(slot)).items.map((x) => [x.title, x]))
  await f.commands.route(row)
  const root = f.say('alpha', 'C100001', 'The export fails')
  await f.read()
  await f.read()
  assert.deepEqual(projects(f), ['first'])
  f.say('alpha', 'C100001', 'Something odd about colours')
  f.say('alpha', 'C100001', 'The import fails')
  await f.read(70000)
  f.lost = true
  await f.read(100000)
  let now = await items()
  assert.deepEqual([now['The import fails'].state, now['Something odd about colours'].state], ['processing', 'new'])

  await f.commands.route({ ...row, projectId: 'second' })
  now = await items()
  assert.deepEqual(
    ['The export fails', 'The import fails', 'Something odd about colours'].map((k) => now[k].projectId),
    ['first', 'first', 'second'],
  )
  assert.deepEqual((await f.connection(slot)).routes[0].previous, [{ projectId: 'first', teamKey: 'CASE' }])
  f.say('alpha', 'C100001', 'Please also export the dates', { thread_ts: root.ts })
  f.say('alpha', 'C100001', 'CASE-7 fails for large files too')
  f.say('alpha', 'C100001', 'The print button fails')
  for (let i = 0; i < 4; i++) await f.read()
  now = await items()
  const named = now['CASE-7 fails for large files too']
  assert.deepEqual([named.projectId, named.state], ['first', 'review'])
  await f.commands.decide({ slot, id: named.id, revision: named.revision, action: 'merge', ticket: 'CASE-7' })
  await f.read()
  now = await items()
  assert.deepEqual(
    Object.values(now).filter((x) => x.taskId).map((x) => [x.title, x.projectId, x.state, x.ticket]).sort(),
    [
      ['CASE-7 fails for large files too', 'first', 'linked', 'CASE-7'],
      ['Please also export the dates', 'first', 'linked', 'CASE-7'],
      ['The export fails', 'first', 'linked', 'CASE-7'],
      ['The import fails', 'first', 'linked', 'CASE-8'],
      ['The print button fails', 'second', 'linked', 'CASE-9'],
    ],
  )
  assert.equal(f.tasks.length, 3)
  const waiting = now['Something odd about colours']
  await f.commands.decide({ slot, id: waiting.id, revision: waiting.revision, action: 'create' })
  await f.read()
  assert.equal(f.tasks.at(-1).projectId, 'second')

  // The first project's work is done and its access over. The same ticket opens a task in the second.
  finish(f, 'first')
  await f.read()
  await f.read(week)
  await f.commands.list()
  assert.deepEqual([...f.grants], ['second'])
  const total = f.tasks.length
  f.say('alpha', 'C100001', 'CASE-7 fails again, please check')
  for (let i = 0; i < 3; i++) await f.read()
  now = await items()
  const again = now['CASE-7 fails again, please check']
  assert.equal(again.projectId, 'second')
  await f.commands.decide({ slot, id: again.id, revision: again.revision, action: 'merge', ticket: 'CASE-7' })
  await f.read()
  assert.deepEqual([f.tasks.length, f.tasks.at(-1).projectId], [total + 1, 'second'])
  assert.equal((await items())['CASE-7 fails again, please check'].state, 'linked')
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
  assert.deepEqual((await f.commands.list()).connections.map((c) => [c.conflict, c.items.length]), [[undefined, 1], [undefined, 1]])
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
