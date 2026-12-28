'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { open } = require('./test-host.cjs')
const { matches } = require('./skip-rules.cjs')

async function fixture(t, channel = 'C100001') {
  const f = open(t)
  const slot = await f.connect('alpha')
  await f.commands.route({ slot, channel: channel.startsWith('D') ? 'dm' : '*', projectId: 'first', days: 1, enabled: true })
  f.say('alpha', channel, '<@UALPHA> hello')
  await f.read()
  const source = { projectId: 'first', taskId: 'task-1', target: f.routed[0].target }
  const request = (input) => f.commands.skipRules(input)
  const [choices] = await request({ op: 'options', sources: [source] })
  return { f, source, request, choices, slot }
}

test('sender comes from the exact routed event, independent of the Outbox reader or draft text', async t => {
  const { f, source, request, choices, slot } = await fixture(t)
  assert.deepEqual(choices.map(x => x.kind), ['sender', 'channel', 'channelSender'])
  assert.equal(choices[0].subject, 'TALPHA:UOTHER')
  const bad = [{ projectId: 'second' }, { taskId: 'task-2' }, { target: source.target + '?bad' }]
  assert.deepEqual(await request({ op: 'options', sources: bad.map(x => ({ ...source, ...x })) }), [[], [], []])
  await assert.rejects(request({ op: 'add', source, kind: 'sender', subject: 'TALPHA:UALPHA' }))
  f.fromOwnView = false
  await assert.rejects(request({ op: 'add', source, ...choices[0] }))
  f.fromOwnView = true
  f.db.exec('DELETE FROM ' + slot + '_slack_messages')
  assert.deepEqual(await request({ op: 'options', sources: [source] }), [[choices[1]]])
  await assert.rejects(request({ op: 'add', source, ...choices[0] }))
})

for (const [kind, expected] of [['sender', ['C100001']], ['channel', ['C100002']], ['channelSender', ['C100001', 'C100002']]]) {
  test(kind + ' persists after restart, stays in its project and team, and can be removed', async t => {
    const { f, source, request, choices } = await fixture(t)
    const input = { op: 'add', source, ...choices.find(x => x.kind === kind) }
    const { id, created } = await request(input)
    assert.equal(created, true)
    assert.deepEqual(await request(input), { id, created: false })
    f.restart()
    const [rule] = await request({ op: 'list' })
    assert.equal(rule.project, 'first')
    assert.equal(rule.id, id)
    const [stored] = JSON.parse(f.db.prepare('SELECT data FROM connections').get().data).skipRules
    assert.equal(matches([stored], 'second', 'TALPHA', 'C100001', 'UOTHER'), false)
    assert.equal(matches([stored], 'first', 'TBETA', 'C100001', 'UOTHER'), false)
    f.say('alpha', 'C100001', '<@UALPHA> next')
    f.say('alpha', 'C100001', '<@UALPHA> next', { user: 'UTHIRD' })
    f.say('alpha', 'C100002', '<@UALPHA> next')
    await f.read()
    assert.deepEqual(f.routed.slice(1).map(x => x.target.split('/')[4]).sort(), expected)
    if (expected.includes('C100001')) assert.match(f.routed.find((x,i) => i && x.target.includes('C100001')).content, /from UTHIRD/)
    await request({ op: 'remove', id })
    assert.deepEqual(await request({ op: 'list' }), [])
    f.say('alpha', 'C100001', '<@UALPHA> once more')
    await f.read()
    assert.equal(f.routed.length, expected.length + 2)
  })
}

test('a DM batch takes its latest author and skips only matching members of the next batch', async t => {
  const { f, source, request, choices } = await fixture(t, 'D400001')
  await request({ op: 'add', source, ...choices[0] })
  const keep = f.say('alpha', 'D400001', 'Hello', { user: 'UKEEP' })
  f.say('alpha', 'D400001', 'Skipped latest')
  await f.read()
  assert.equal(f.routed.length, 2)
  assert.match(f.routed[1].content, /has 1 new message from UKEEP/)
  assert.ok(f.routed[1].target.endsWith('p' + keep.ts.replace('.', '')))
})
