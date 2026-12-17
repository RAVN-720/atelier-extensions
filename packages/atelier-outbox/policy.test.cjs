'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createQueue } = require('./queue.cjs')

const origin = {projectId:'notes', project:'Paper Notes', taskId:'one', task:'Inbox', conversationId:'thread'}
const scope = {projectId:origin.projectId, workspace:'blue-notes.slack.com'}
const zero = {availability:0,received:0,thanks:0}
const replies = {
  availability: ['Ok, no worries.\nTake care~','好，沒問題，保重～'],
  received: ['Received, thanks!', '收到，謝謝！'],
  thanks: ["You're welcome!", '不客氣！']
}
const start = 1700000060000
const source = n => 'https://' + scope.workspace + '/archives/D12345678/p' + (1700000000000000+n)
const proposal = n => ({
  service:'Slack',key:'slack-dm-'+n.toString(16).padStart(64,'0'),target:source(n),recipient:'Sample',title:'Note',
  category:'availability',risk:'low',body:replies.availability[0]
})
function fixture(t,dispatch) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let at = start
  const attempts=[]
  const open=()=>createQueue({db,now:()=>at,dispatch:async (item,claim)=>{attempts.push(item);if (dispatch) return dispatch(item,claim);claim();return {receipt:'mock'}}})
  const queue=open()
  const propose=(n,fields={},parent=origin)=>{
    const data={...proposal(n),...fields}
    const intakeProposal={packageId:'atelier-slack-triage',key:data.key,target:data.target}
    return queue.propose({...parent,intakeProposal},data,'bound')
  }
  const rule=()=>queue.list().learning.find(r=>r.workspace===scope.workspace && r.projectId===scope.projectId)
  const enable=(enabled=true)=>queue.learning({...scope,enabled})
  const send=(...items)=>queue.decide({action:'send',items:items.map(x=>({...x,connectionId:'bound'}))})
  const train=(category='availability')=>{
    const drafts=[1,2,3].map(n=>propose(n,{category,body:replies[category][n%2]}))
    enable()
    for (const row of drafts) send(row)
    assert.equal(rule().streaks[category],3)
  }
  return {db,queue,open,attempts,propose,rule,enable,send,train,advance:ms=>{at+=ms}}
}

for (const category of Object.keys(replies)) test('opt-in and three distinct approvals enable '+category+' after a cancellable minute',async t=>{
  const {queue,open,propose,rule,send,enable,advance,attempts}=fixture(t)
  assert.throws(()=>enable())
  const draft=n=>propose(n,{category,body:replies[category][n%2]})
  send(draft(1))
  assert.deepEqual(rule(),{...scope,enabled:false,streaks:zero})
  assert.throws(()=>enable('true'))
  enable()
  for (let n=2;n<=4;n++) {
    const pending=draft(n)
    assert.equal(pending.state,'pending')
    send(pending)
    assert.throws(()=>send(pending))
    assert.equal(draft(n).id,pending.id)
    assert.equal(rule().streaks[category],n-1)
  }
  const next=draft(5)
  assert.equal(next.automatic,true)
  assert.equal(next.eligible,true)
  assert.equal(next.state,'scheduled')
  assert.equal(next.sendAt,start+60000)
  assert.deepEqual(draft(5),next)
  advance(59999)
  await open().tick()
  assert.equal(attempts.length,4)
  advance(1)
  await Promise.all([queue.tick(),open().tick()])
  assert.equal(attempts.length,5)
  const delivery=attempts.at(-1)
  assert.equal(delivery.automatic,true)
  assert.equal(delivery.body,next.body)
  assert.equal(delivery.token,null)
  assert.throws(()=>queue.claim(origin,delivery))
  assert.throws(()=>queue.report(origin,{...delivery,receipt:'example-delivery'}))
  assert.equal(draft(5).state,'sent')
  assert.equal(draft(6).automatic,true)
})

test('a different project, workspace, category or non-DM never inherits a rule', t=>{
  const {train,propose,rule}=fixture(t)
  train()
  assert.equal(propose(4,{}, {...origin,projectId:'other'}).automatic,false)
  assert.equal(propose(5,{target:source(5).replace('blue-notes','red-notes')}).automatic,false)
  assert.equal(propose(6,{category:'thanks',body:"You're welcome!"}).automatic,false)
  for (const [i,target] of [
    source(7).replace('/D','/C'),source(8).replace('/D','/G'),source(9).replace('https','http'),
    source(10)+'?redirect=example',source(11)+'#test',source(12).replace('.com','.com.example.org'),
    source(13).replace('blue-notes','name@blue-notes'),source(14)+'?thread_ts=1700000000.000001&cid=D7654321'
  ].entries()) {
    assert.throws(()=>propose(7+i,{target}))
  }
  assert.equal(propose(16,{category:'other'}).automatic,false)
  assert.equal(propose(17,{category:undefined,risk:undefined}).automatic,false)
  assert.equal(rule().streaks.availability,3)
  assert.equal(propose(18,{target:source(18)+'?thread_ts=1700000000.000001&cid=D12345678'}).automatic,true)
})

for (const [reason,fields] of Object.entries({
  changed:{body:replies.availability[0]+' '}, decision:{body:'I approve'},review:{risk:'review'},missing:{risk:undefined},

  sensitive:{context:'health data'},permission:{title:'leave approval'},commitment:{context:'commitment'},
  ambiguity:{context:'Are you available?'},private:{title:'請假申請'},
  reviewKey:{key:'slack-review-'+'a'.repeat(64)},
  expired:{target:source(-3600000000)},future:{target:source(60000001)}
})) test(reason+' requires manual approval and cancels a queued automatic reply of that category',t=>{
  const {train,queue,propose,rule,send}=fixture(t)
  train()
  const previous=propose(4)
  const row=propose(5,fields)
  assert.equal(row.state,'pending')
  assert.equal(row.eligible,false)
  assert.equal(queue.status(origin,previous).state,'pending')
  assert.deepEqual(rule().streaks,zero)
  send(row)
  assert.deepEqual(rule().streaks,zero)
})

test('same source under a new task or thread query cannot earn another sample or send twice',async t=>{
  const {train,queue,propose,rule,advance,attempts}=fixture(t)
  train()
  const scheduled=propose(4)
  const duplicate=propose(4,{target:source(4)+'?thread_ts=1700000000.000001'}, {...origin,taskId:'other'})
  assert.equal(duplicate.eligible,false)
  assert.equal(duplicate.state,'pending')
  assert.equal(queue.status(origin,scheduled).state,'pending')
  assert.deepEqual(rule().streaks,zero)
  advance(60000)
  await queue.tick()
  assert.equal(attempts.length,3)
})

test('cancellation, editing and manual scheduling never train, even after restoring the original',t=>{
  const {train,queue,propose,rule,send}=fixture(t)
  train()
  const {items:[cancelled]}=queue.decide({action:'cancel',items:[propose(4)]})
  assert.equal(cancelled.automatic,false)
  assert.deepEqual(rule().streaks,zero)
  send(cancelled)
  assert.deepEqual(rule().streaks,zero)
  send(propose(5))
  const edited=queue.save({...propose(6),body:'Manual'})
  assert.deepEqual(rule().streaks,zero)
  send(queue.save({...edited,body:proposal(6).body}))
  assert.deepEqual(rule().streaks,zero)
  send(propose(7))
  queue.decide({action:'schedule',sendAt:start+1000,items:[{...propose(8),connectionId:'bound'}]})
  assert.deepEqual(rule().streaks,zero)
})

test('disabling invalidates a direct DM before the write and requires fresh samples',async t=>{
  let disable
  const {train,queue,propose,rule,enable,advance,attempts}=fixture(t,async (item,claim)=>{
    if (item.automatic) disable()
    claim()
    return {receipt:'mock'}
  })
  train()
  const row=propose(4)
  const next=propose(5)
  disable=()=>enable(false)
  advance(60000)
  await queue.tick()
  assert.equal(attempts.length,4)
  assert.deepEqual(rule(),{...scope,enabled:false,streaks:zero})
  assert.equal(queue.status(origin,row).state,'pending')
  assert.equal(queue.status(origin,next).state,'pending')
  assert.throws(()=>queue.claim(origin,attempts.at(-1)))
  enable()
  assert.equal(propose(6).state,'pending')
})

test('a blocked delivery resets learning and stops outstanding automatic deliveries',async t=>{
  const {train,queue,propose,rule,advance,attempts}=fixture(t,async (item,claim)=>{
    if (item.automatic) throw Error('Already answered')
    claim()
    return {receipt:'mock'}
  })
  train()
  const row=propose(4)
  const next=propose(5)
  advance(60000)
  await queue.tick()
  assert.deepEqual(rule().streaks,zero)
  assert.equal(queue.status(origin,row).state,'attention')
  assert.equal(queue.status(origin,next).state,'pending')
  assert.equal(attempts.length,4)
})

test('manual-only proposals from before migration are indexed, never upgraded to an auto send',t=>{
  const {queue,db,open}=fixture(t)
  const old={...proposal(1),category:undefined,risk:undefined}
  const prior=queue.propose(origin,old)
  db.exec('DROP TABLE outbox_dm; DROP TABLE outbox_learning')
  const upgraded=open()
  assert.deepEqual(upgraded.propose(origin,old),prior)
  assert.equal(prior.eligible,false)
  assert.deepEqual(upgraded.list().learning,[{...scope,enabled:false,streaks:zero}])
})

test('a changed automatic body cannot be dispatched or claimed', async t=>{
  const {train,db,propose,advance,queue,attempts,rule}=fixture(t)
  train()
  const next=propose(4)
  db.prepare("UPDATE outbox_items SET payload=json_set(payload,'$.body','Changed') WHERE id=?").run(next.id)
  advance(60000)
  await queue.tick()
  assert.equal(attempts.length,3)
  assert.equal(queue.status(origin,next).state,'attention')
  assert.deepEqual(rule().streaks,zero)
})

test('DM drafts cannot opt into agent delivery or attach files', t=>{
  const {propose,queue}=fixture(t)
  assert.throws(()=>propose(1,{attachments:[{name:'x.txt',mimeType:'text/plain',dataBase64:'eA=='}]}))
  const row=propose(2)
  assert.equal(row.mode,'direct')
  assert.throws(()=>queue.save({...row,attachments:[{name:'x.txt',mimeType:'text/plain',dataBase64:'eA=='}]}))
  assert.throws(()=>propose(3,{key:'manual-key'}))
})

test('the age limit is rechecked before learning, waking and claiming a DM', async t=>{
  const {queue,enable,propose,rule,send,advance,attempts}=fixture(t)
  const a=propose(1)
  enable()
  advance(3540001)
  assert.equal(queue.status(origin,a).eligible,false)
  send(a)
  assert.deepEqual(rule().streaks,zero)
  const fresh=n=>propose(n,{target:source(3600000000+n)})
  for (const n of [2,3,4]) send(fresh(n))
  const oldAtWake=propose(5,{target:source(1000000)})
  const oldAtClaim=fresh(6)
  assert.equal(oldAtWake.automatic,true)
  assert.equal(oldAtClaim.automatic,true)
  advance(60000)
  await queue.tick()
  assert.equal(queue.status(origin,oldAtWake).state,'attention')
  assert.equal(queue.status(origin,oldAtClaim).state,'pending')
  assert.equal(attempts.length,4)
})

test('a delayed automatic write cannot claim stale content', async t=>{
  let delay
  const {queue,train,propose,rule,advance}=fixture(t,async (item,claim)=>{
    if (item.automatic) delay()
    claim()
    return {receipt:'mock'}
  })
  delay=()=>advance(3480001)
  train()
  const next=propose(4)
  advance(60000)
  await queue.tick()
  assert.equal(queue.status(origin,next).state,'attention')
  assert.deepEqual(rule().streaks,zero)
})

test('payload and stale keys cannot grant authority or change the bound service or target', t=>{
  const {queue,train,send}=fixture(t)
  train()
  for (const [i,change] of [null,{packageId:'other-kit'},{key:'different'},{target:source(100)}].entries()) {
    const data=proposal(10+i)
    const proof={packageId:'atelier-slack-triage',key:data.key,target:data.target}
    const parent=change ? {...origin,intakeProposal:{...proof,...change}} : origin
    const forged={...data,intakeProposal:proof,automatic:true,eligible:true}
    if (change) {
      assert.throws(()=>queue.propose(parent,forged))
      continue
    }
    const row=queue.propose(parent,forged)
    assert.equal(row.eligible,false)
    assert.equal(row.intakeProposal,undefined)
    assert.throws(()=>send(row))
    assert.deepEqual(queue.propose({...origin,intakeProposal:proof},data),row)
  }
  const dm=proposal(100)
  const channel={...dm,key:'slack-reply-'+ 'b'.repeat(64),target:dm.target.replace('/D','/C')}
  for (const input of [dm,{...dm,key:'slack-review-'+'a'.repeat(64)},channel]) {
    const parent={...origin,intakeProposal:{packageId:'atelier-slack-triage',key:input.key,target:input.target}}
    assert.throws(()=>queue.propose(parent,{...input,service:'Other'}))
    assert.throws(()=>queue.propose(parent,{...input,key:'different'}))
    assert.throws(()=>queue.propose(parent,{...input,target:input===channel?dm.target:channel.target}))
  }
})

test('one batch counts once per group; an exception only resets its own category',t=>{
  const {enable,propose,send,rule}=fixture(t)
  const thanks=n=>propose(n,{category:'thanks',body:replies.thanks[0]})
  const rows=[propose(1),propose(2),propose(3),thanks(4),thanks(5)]
  enable()
  send(...rows)
  assert.deepEqual(rule().streaks,{availability:1,received:0,thanks:1})
  const next=propose(6)
  assert.equal(next.automatic,false)
  send(next,propose(7,{risk:'review'}),thanks(8))
  assert.deepEqual(rule().streaks,{availability:0,received:0,thanks:2})
})
