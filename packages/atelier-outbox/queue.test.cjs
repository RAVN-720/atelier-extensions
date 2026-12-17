'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createQueue } = require('./queue.cjs')

const origin = { taskId: 'one', projectId: 'notes', task: 'Release', project: 'Paper Notes', conversationId: 'c' }
const draft = { key: 'release', service: 'Notes', title: 'Changes', target: '/comments/42', recipient: 'Pat', body: 'Ready' }
const direct = { ...draft, mode: 'direct' }
const attachment = { name: 'note.txt', mimeType: 'text/plain', dataBase64: 'aGVsbG8=' }
function fixture(t, overrides = {}) {
  let at = 100
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const attempts = []
  const options = {
    db, now: () => at,
    validate(value) { assert.equal(value.service, 'Notes') },
    dispatch: async value => {
      attempts.push(value)
      return value.token ? {pending:true} : {receipt:'remote-42'}
    },
    ...overrides
  }
  return { queue: createQueue(options), restart: () => createQueue(options), attempts, advance: ms => { at += ms } }
}

test('idempotent proposals preserve edits, file order, and owner scope', t => {
  const { queue } = fixture(t)
  const input = { ...draft, attachments:[attachment] }
  const item = queue.propose(origin, input)
  assert.equal(item.mode, 'agent')
  assert.equal(item.attachments[0].size, 5)
  assert.equal(item.attachments[0].dataBase64, undefined)
  const next = queue.save({ ...item, body:'New text', attachments:[{...attachment,name:'b.txt'}, ...item.attachments] })
  assert.deepEqual(queue.propose(origin, input), next)
  assert.throws(() => queue.propose(origin, draft))
  assert.throws(() => queue.save(item))
  assert.throws(() => queue.status({...origin, taskId:'elsewhere'}, next))
  const ref = {id:next.id, fileId:item.attachments[0].id}
  assert.equal(queue.file(ref).dataBase64,attachment.dataBase64)
  assert.throws(() => queue.save({...next,attachments:[...next.attachments,...next.attachments]}))
  queue.save({...next,attachments:[]})
  assert.throws(() => queue.file(ref))
  assert.throws(() => queue.propose(origin,{...draft,key:'new',attachments:item.attachments}))
})

test('bad sources, direct file attachments, oversized or malformed files fail closed', t => {
  const { queue } = fixture(t)
  assert.throws(() => queue.propose(origin,{...direct,service:'Other'}))
  assert.throws(() => queue.propose(origin,{...direct,attachments:[attachment]}))
  for (const attachments of [
    Array(9).fill(attachment), [{ ...attachment, dataBase64:'ab!' }], [{ ...attachment, name:'../item' }],
    [{ ...attachment, dataBase64:'A'.repeat(4194304) }, attachment]
  ]) assert.throws(() => queue.propose(origin,{...draft,attachments}))
  assert.deepEqual(queue.list(),{items:[],learning:[]})
})

test('approval is revision-bound and atomic, cancellation preserves drafts', async t => {
  const { queue, attempts, advance } = fixture(t)
  const a = { ...queue.propose(origin,direct), connectionId:'acct' }
  const b = queue.propose({...origin,taskId:'two'},draft)
  const c = queue.save({...b,body:'Updated'})
  assert.throws(() => queue.decide({items:[a,b],action:'send'}))
  assert.throws(() => queue.decide({items:[a,a],action:'send'}))
  assert.throws(() => queue.decide({items:[a],action:'schedule',sendAt:100}))
  assert.deepEqual(queue.status(origin,a),queue.propose(origin,direct))
  const {items:[x,y]} = queue.decide({items:[a,c],action:'schedule',sendAt:200})
  assert.throws(() => queue.save(y))
  await queue.tick()
  assert.equal(attempts.length,0)
  queue.decide({items:[y],action:'cancel'})
  assert.throws(() => queue.decide({items:[{...x,connectionId:'changed'}],action:'send'}))
  queue.decide({items:[{...x,connectionId:'acct'}],action:'send'})
  await Promise.all([queue.tick(),queue.tick()])
  advance(200)
  await queue.tick()
  assert.equal(attempts.length,1)
  assert.equal(queue.status(origin,a).receipt,'remote-42')
  assert.throws(() => queue.decide({items:[queue.status(origin,a)],action:'send'}))
})

test('approved agent claim survives restart once and report is bound to the task and token', async t => {
  const { queue, attempts, restart } = fixture(t)
  const item = queue.propose(origin,draft)
  const edited = queue.save({...item,body:'Approved',attachments:[attachment]})
  queue.decide({items:[edited],action:'send'})
  await Promise.all([restart().tick(),queue.tick()])
  assert.equal(attempts.length,1)
  const {id,token} = attempts[0]
  assert.ok(token.length >= 32)
  assert.ok(!JSON.stringify(queue.list()).includes(token))
  assert.throws(() => queue.report(origin,{id,token,receipt:'x'}))
  assert.throws(() => queue.claim({...origin,projectId:'two'},{id,token}))
  assert.throws(() => queue.claim(origin,{id,token:'invalid'}))
  const approved = restart().claim(origin,{id,token})
  assert.equal(approved.body,'Approved')
  assert.equal(approved.attachments[0].dataBase64,attachment.dataBase64)
  assert.throws(() => queue.claim(origin,{id,token}))
  const status = queue.report(origin,{id,token,receipt:'remote-id'})
  assert.equal(status.state,'sent')
  assert.throws(() => queue.report(origin,{id,token,receipt:'different'}))
})

test('missed schedules and unconfirmed attempts need review, never replay', async t => {
  const {queue,advance,attempts,restart} = fixture(t)
  const a=queue.propose(origin,draft)
  queue.decide({items:[a],action:'send'})
  advance(601000)
  await queue.tick()
  assert.equal(queue.status(origin,a).state,'attention')
  assert.equal(attempts.length,0)
  const b=queue.propose(origin,{...draft,key:'second'})
  queue.decide({items:[b],action:'send'})
  await queue.tick()
  advance(3600000)
  await restart().tick()
  assert.equal(queue.status(origin,b).state,'attention')
  assert.throws(() => queue.claim(origin,attempts[0]))
  assert.equal(attempts.length,1)
})

test('ambiguous provider failures suppress secrets and retain an attempt', async t => {
  let calls=0
  const {queue,restart}=fixture(t,{dispatch(){calls++;throw Error('sensitive')}})
  const a={ ...queue.propose(origin,direct), connectionId:'acct' }
  queue.decide({items:[a],action:'send'})
  await queue.tick()
  await restart().tick()
  assert.equal(calls,1)
  assert.equal(queue.status(origin,a).state,'attention')
  assert.ok(!JSON.stringify(queue.list()).includes('sensitive'))
})

test('an inline edit may clear an agent draft, but approval requires content', t => {
  const { queue } = fixture(t)
  const item = queue.propose(origin, draft)
  const blank = queue.save({ ...item, body: '' })
  assert.throws(() => queue.decide({items:[blank], action:'send'}))
  assert.equal(queue.status(origin, item).state, 'pending')
})

test('a changed thread may be reported as blocked without claiming delivery', async t => {
  const { queue, attempts } = fixture(t)
  const item = queue.propose(origin, draft)
  queue.decide({ items:[item], action:'send' })
  await queue.tick()
  const {id,token} = attempts[0]
  queue.claim(origin,{id,token})
  assert.throws(() => queue.report(origin,{id,token,receipt:' '}))
  assert.throws(() => queue.report(origin,{id,token,receipt:'remote-5',reason:'changed'}))
  const blocked = queue.report(origin,{id,token,reason:'New reply in thread'})
  assert.equal(blocked.state,'attention')
  assert.equal(blocked.receipt,'')
  assert.equal(blocked.reason,'New reply in thread')
})
