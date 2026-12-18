const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('../index.cjs')

const taskId = 'task'
const generated = { what: 'Review', kind: 'decision', reason: 'Feedback', rule: 'Ask for a review', layer: 'step_goal', evidence: ['gate:a'] }
const result = JSON.stringify({ items: [generated, { ...generated, what: 'Other' }, { ...generated, evidence: ['fake'] }] })
function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec("CREATE TABLE tasks (id TEXT PRIMARY KEY, status TEXT); INSERT INTO tasks VALUES ('task','done'), ('other','done'), ('open','in_progress')")
  const signals = [{ id: 'gate:a', kind: 'gate', text: 'A'.repeat(400), nodeId: null, nodeName: null, source: { recordId: 'private-record' } }]
  const host = {
    database: () => ({ exec: sql => db.exec(sql), prepare: sql => db.prepare(sql), transaction(fn) {
      db.exec('BEGIN')
      try { fn(); db.exec('COMMIT') } catch (error) { db.exec('ROLLBACK'); throw error }
    } }),
    ValidationError: Error, now: () => 123, signals: id => ({ task: { id, title: 'Task' }, project: { id: 'project' }, signals }),
    language: () => 'en', changed() {}, isBlocked: e => e.blocked, takeDaily: () => true, returnDaily() {},
    runModel: async () => result, startChat: async () => {}
  }
  let feature
  activate({ features: { register(id, implementation) { assert.equal(id, 'reflect'); feature = implementation } } })
  const restart = () => feature.createReflectService(host)
  return { host, restart, service: restart(), db, signals }
}

test('only completed tasks with signals use the model, concurrent requests and restart sweep do not duplicate', async t => {
  const { host, service, restart, signals } = setup(t)
  let calls = 0
  host.runModel = async ({ prompt }) => {
    calls++
    assert.doesNotMatch(prompt, /private-record/)
    assert.match(prompt, /gate:a/)
    return result
  }
  assert.equal(service.get({ taskId: 'open' }).state, 'none')
  assert.throws(() => service.generate({ taskId: 'open', requestId: '1' }))
  const [view] = await Promise.all([service.onTaskDone(taskId), service.generate({ taskId, requestId: '2' })])
  assert.equal(view.state, 'ready')
  assert.equal(view.items.length, 2)
  assert.equal(view.items[0].selected, false)
  assert.equal(view.items[0].evidence[0].text.length, 300)
  assert.deepEqual(await restart().onTaskDone(taskId), view)
  signals.length = 0
  assert.equal((await service.onTaskDone('other')).state, 'empty')
  assert.equal(calls, 1)
})
test('sweep resumes interrupted work, malformed output and daily or upstream limits allow explicit retries', async t => {
  const { host, service, db } = setup(t)
  db.exec("INSERT INTO reflect_runs(task_id,state,revision) VALUES('task','running','1')")
  let returned = 0
  host.returnDaily = () => returned++
  host.takeDaily = () => false
  const run = requestId => service.generate({ taskId, requestId })
  assert.equal((await service.onTaskDone(taskId)).state, 'deferred')
  host.takeDaily = () => true
  host.runModel = async () => { throw { blocked: true } }
  assert.equal((await run('1')).state, 'deferred')
  assert.equal((await run('1')).state, 'deferred')
  assert.equal(returned, 1)
  host.runModel = async () => 'bad'
  assert.equal((await run('2')).state, 'failed')
  host.runModel = async () => result
  assert.equal((await run('3')).state, 'ready')
})
test('only chosen rows reach the chat, retries after failed acceptance reuse its ID, accepted rows freeze', async t => {
  const { host, service, restart } = setup(t)
  const view = await service.onTaskDone(taskId)
  const itemId = view.items[0].id
  const input = { taskId, itemId, selected: true, layer: 'project_rules' }
  assert.throws(() => service.update({ ...input, taskId: 'other' }))
  assert.notEqual(service.update(input).revision, view.revision)
  const send = { taskId, requestId: '3', items: [{ itemId, layer: input.layer }] }
  const chats = []
  host.startChat = async chat => { chats.push(chat); if (chats.length === 1) throw new Error() }
  await assert.rejects(service.apply(send))
  assert.equal(service.get({ taskId }).items[0].sentAt, null)
  const back = restart()
  const [accepted] = await Promise.all([back.apply(send), back.apply(send)])
  assert.equal(accepted.conversationId, chats[0].conversationId)
  assert.equal(chats[1].projectId, 'project')
  assert.equal(chats[1].conversationId, chats[0].conversationId)
  assert.match(chats[1].content, /project_rules/)
  assert.doesNotMatch(chats[1].content, /Other/)
  assert.equal(accepted.items[0].sentAt, 123)
  assert.throws(() => back.update(input))
  assert.deepEqual(await restart().apply(send), accepted)
  assert.equal(chats.length, 2)
  const items = [{ itemId: view.items[1].id, layer: 'none' }]
  await assert.rejects(back.apply({ ...send, items }))
  assert.equal((await back.apply({ ...send, requestId: '4', items })).state, 'applied')
})

test('slow manual reviews acknowledge running and finish once in the background', { timeout: 4000 }, async t => {
  const { host, service } = setup(t)
  const events = []
  host.changed = id => events.push(service.get({ taskId: id }).state)
  let finish
  let calls = 0
  host.runModel = async input => {
    calls++
    assert.equal(input.taskId, taskId)
    return new Promise(resolve => { finish = resolve })
  }
  const manual = id => service.generate({ taskId, requestId: id })
  const first = manual('slow')
  const second = manual('same-task')
  const sweep = service.onTaskDone(taskId)
  const active = await first
  assert.equal(active.state, 'running')
  assert.deepEqual(await second, active)
  assert.deepEqual(events, ['running'])
  finish(result)
  const settled = await sweep
  assert.equal(settled.state, 'ready')
  assert.deepEqual(await manual('slow'), settled)
  assert.deepEqual(events, ['running', 'ready'])
  assert.equal(calls, 1)
})

test('a review interrupted outside the sweep window can be retried and missing accounts do not cost a daily run', async t => {
  const { db, restart, host } = setup(t)
  db.exec("INSERT INTO reflect_runs(task_id,state,revision) VALUES('task','running','stale')")
  let returned = 0
  host.returnDaily = () => returned++
  host.runModel = async () => { throw { code: 'model_unavailable' } }
  const recovered = restart()
  const interrupted = recovered.get({ taskId })
  assert.equal(interrupted.state, 'failed')
  assert.notEqual(interrupted.revision, 'stale')
  const deferred = await recovered.generate({ taskId, requestId: 'retry' })
  assert.equal(deferred.state, 'deferred')
  assert.match(deferred.error, /設定 → 帳號/)
  assert.equal(returned, 1)
  host.runModel = async () => result
  assert.equal((await recovered.generate({ taskId, requestId: 'connected' })).state, 'ready')
})
