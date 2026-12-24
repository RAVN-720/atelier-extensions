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
  return { db, queue: createQueue(options), restart: () => createQueue(options), attempts, advance: ms => { at += ms } }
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
  const { queue, attempts, restart, advance } = fixture(t)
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
  advance(30)
  const approved = restart().claim(origin,{id,token})
  assert.equal(approved.body,'Approved')
  assert.equal(approved.attachments[0].dataBase64,attachment.dataBase64)
  assert.throws(() => queue.claim(origin,{id,token}))
  const status = queue.report(origin,{id,token,receipt:'remote-id'})
  assert.equal(status.state,'sent')
  assert.equal(restart().list().items[0].sentAt,130)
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

const event = (n,slides=false) => {
  const key = slides ? 'slides:user:file:comment:'+n : 'slack:TEX:UEX:CEX:1700000000.'+String(n).padStart(6,'0')
  const target = slides ? 'https://docs.google.com/presentation/d/file/edit?disco=comment' :
    'https://notes.slack.com/archives/CEX/p'+key.split(':').at(-1).replace('.','')
  const intakeProposal={key,target,packageId:slides?'atelier-slides-sync':'atelier-slack-triage'}
  return [{...origin,intakeProposal},{...draft,key,target,service:slides?'Google Slides':'Slack',
    context:'New example',risk:'low',category:'received',body:'收到，謝謝！'}]
}

test('bound plan supports feedback, selective action removal, revision checks and per-action proof',async t=>{
  const {queue,attempts}=fixture(t,{intake:{current:()=>true}})
  const [host,proposal]=event(1,true)
  const actions=[{title:'File',body:'Create example issue'},{title:'Notify',body:'Notify example task'}]
  const plan=queue.propose(host,{...proposal,actions})
  assert.equal(plan.eligible,false)
  assert.throws(()=>queue.propose(host,{...proposal,target:'other',actions}))
  const feedback=queue.feedback({...plan,feedback:'Skip notification'})
  const revised=queue.revise(origin,{...feedback,body:'Updated',actions})
  assert.throws(()=>queue.revise(origin,{...feedback,body:'Other'}))
  const final=queue.save({...revised,actions:[actions[0]],body:''})
  assert.throws(()=>queue.decide({items:[plan],action:'send'}))
  queue.decide({items:[final],action:'send'})
  await queue.tick()
  const item=queue.claim(origin,attempts[0])
  assert.deepEqual(item.actions,[actions[0]])
  assert.equal(item.sourceKey,proposal.key)
  assert.throws(()=>queue.report(origin,{...attempts[0],receipt:'ok'}))
  assert.equal(queue.report(origin,{...attempts[0],receipt:'verified',actionReceipts:['EX-1']}).state,'sent')
})

test('newer event invalidates pending, scheduled and unclaimed approvals',async t=>{
  let active=true
  const {queue,attempts}=fixture(t,{intake:{current:()=>active}})
  const plans=[1,2,3].map(n=>queue.propose(...event(n)))
  queue.decide({items:[plans[1]],action:'schedule',sendAt:1000})
  queue.decide({items:[plans[2]],action:'send'})
  await queue.tick()
  active=false
  assert.throws(()=>queue.decide({items:[plans[0]],action:'send'}))
  assert.ok(queue.list().items.every(x=>x.state==='superseded'))
  assert.throws(()=>queue.claim(origin,attempts[0]))
})

for (const slides of [true,false]) test('bound acknowledgments learn, expire and revoke by source '+slides,async t=>{
  const {queue,advance,attempts}=fixture(t,{intake:{current:()=>true}})
  advance(1700000000000)
  const create=n=>queue.propose(...event(n,slides))
  const first=create(1)
  const scope={workspace:first.learningScope,projectId:origin.projectId}
  assert.ok(scope.workspace)
  queue.learning({...scope,enabled:true})
  for(const item of [first,create(2),create(3)])queue.decide({action:'send',items:[item]})
  assert.equal(create(4).automatic,true)
  assert.equal(queue.propose(...event(5,!slides)).automatic,false)
  advance(60000)
  await queue.tick()
  const item=attempts.find(x=>x.automatic)
  assert.ok(queue.claim(origin,item).automatic)
  const next=create(6)
  queue.learning({...scope,enabled:false})
  assert.equal(queue.status(origin,next).state,'pending')
  assert.equal(queue.dismiss(queue.status(origin,next)).state,'dismissed')
})

test('legacy untracked DM receipts require review even with matching automatic text',t=>{
  const {queue,advance}=fixture(t,{intake:{tracked:()=>false,current:()=>false}})
  advance(1700000000000)
  const key='slack-dm-'+'a'.repeat(64)
  const target='https://notes.slack.com/archives/D123/p1700000000000000'
  const item=queue.propose({...origin,intakeProposal:{key,target,packageId:'atelier-slack-triage'}},
    {...draft,service:'Slack',key,target,category:'received',risk:'low',body:'Received, thanks!'},'connected')
  assert.equal(item.eligible,false)
  assert.equal(item.state,'pending')
})

test('a learned link-only task notification cannot change destination, add text or authorize issue changes',async t=>{
  const {queue,advance,attempts}=fixture(t,{intake:{current:()=>true}})
  advance(1700000000000)
  const taskId='11111111-2222-4333-8444-555555555555'
  const notify={kind:'task.notify',taskId}
  const propose=(n,action=notify,body='')=>{
    const [host,proposal]=event(n)
    return queue.propose(host,{...proposal,body,actions:[action]})
  }
  const first=propose(1)
  const scope={workspace:first.learningScope,projectId:origin.projectId}
  assert.equal(first.category,'notify')
  assert.match(first.actions[0].body,/11111111/)
  queue.learning({...scope,enabled:true})
  for(const item of [first,propose(2),propose(3)])queue.decide({action:'send',items:[item]})
  assert.equal(propose(4).automatic,true)
  assert.equal(propose(5,{...notify,taskId:'2'+taskId.slice(1)}).automatic,false)
  assert.equal(propose(6,{title:'Update',body:'Change a ticket'}).automatic,false)
  assert.equal(propose(7,notify,'Extra text').automatic,false)
  assert.throws(()=>propose(8,{...notify,body:'Change a ticket'}))
  advance(60000)
  await queue.tick()
  const item=queue.claim(origin,attempts.find(x=>x.automatic))
  assert.equal(item.actions[0].taskId,taskId)
  assert.equal(item.body,'')
})

test('a same-key proposal replaces the waiting one and needs a new approval', async t => {
  const { queue, attempts, advance } = fixture(t)
  const first = queue.propose(origin,{...draft,body:'I will fix the footer',attachments:[attachment]})
  advance(5)
  const later = {...origin,conversationId:'later'}
  const next = queue.propose(later,{...draft,body:'Fixed the footer'})
  assert.deepEqual([next.id,next.revision,next.state,next.body,next.createdAt],[first.id,2,'pending','Fixed the footer',105])
  // Omitted attachments stay; an empty list removes them.
  assert.equal(queue.file({id:next.id,fileId:next.attachments[0].id}).dataBase64,attachment.dataBase64)
  assert.deepEqual(queue.propose(later,{...draft,body:'Fixed the footer'}),next)
  assert.equal(queue.list().items.length,1)
  // The click on the version the person saw loses; nothing is sent.
  assert.throws(() => queue.decide({items:[first],action:'send'}),/重新確認/)
  await queue.tick()
  assert.equal(attempts.length,0)
  const bare = queue.propose(later,{...draft,body:'Fixed the footer',attachments:[]})
  assert.deepEqual([bare.revision,bare.attachments],[3,[]])
  queue.decide({items:[bare],action:'send'})
  await queue.tick()
  assert.equal(attempts.length,1)
  assert.equal(attempts[0].body,'Fixed the footer')
  assert.equal(attempts[0].origin.conversationId,'later')
})

test('a decided, claimed or finished proposal keeps its words', async t => {
  const { queue, attempts } = fixture(t)
  const changed = {...draft,body:'Other'}
  const refused = state => {
    const before = queue.status(origin,{id:item.id})
    assert.equal(before.state,state)
    assert.throws(() => queue.propose(origin,changed),/已核准或已處理/)
    assert.deepEqual(queue.status(origin,{id:item.id}),before)
    assert.deepEqual(queue.propose(origin,draft),before)
  }
  const item = queue.propose(origin,draft)
  const {items:[scheduled]} = queue.decide({items:[item],action:'schedule',sendAt:200})
  refused('scheduled')
  queue.decide({items:[scheduled],action:'send'})
  await queue.tick()
  refused('sending')
  const {id,token} = attempts[0]
  queue.claim(origin,{id,token})
  refused('sending')
  queue.report(origin,{id,token,reason:'Moved'})
  refused('attention')
  const two = {...origin,taskId:'two'}, three = {...origin,taskId:'three'}
  queue.dismiss(queue.propose(two,draft))
  assert.throws(() => queue.propose(two,changed),/已核准或已處理/)
  queue.decide({items:[{...queue.propose(three,{...direct}),connectionId:'acct'}],action:'send'})
  await queue.tick()
  assert.equal(queue.list().items.find(row => row.taskId === 'three').state,'sent')
  assert.throws(() => queue.propose(three,{...direct,body:'Other'}),/已核准或已處理/)
})

test('a replacement ends an open revision request, and another task cannot replace', t => {
  const { queue } = fixture(t)
  const item = queue.propose(origin,draft)
  const {token} = queue.feedback({...item,feedback:'Shorter'})
  const next = queue.propose(origin,{...draft,body:'Done'})
  assert.equal(next.reason,'')
  assert.throws(() => queue.revise(origin,{id:item.id,token,body:'Late'}))
  assert.notEqual(queue.propose({...origin,taskId:'two'},{...draft,body:'Elsewhere'}).id,item.id)
  assert.equal(queue.status(origin,item).body,'Done')
})

test('source-bound proposals keep their binding and are never replaced or listed', t => {
  const { queue } = fixture(t,{intake:{current:()=>true,tracked:()=>true}})
  const key='slack:T1:U1:C1:100.000001',target='https://example.slack.com/archives/C1/p100000001'
  const bound={...origin,intakeProposal:{packageId:'atelier-slack-triage',key,target}}
  const input={...draft,service:'Slack',key,target,body:'Looking'}
  const item=queue.propose(bound,input)
  for (const source of [bound,origin]) assert.throws(()=>queue.propose(source,{...input,body:'Done'}),/綁定原訊息/)
  assert.deepEqual(queue.status(origin,item),item)
  // An unbound draft cannot gain a binding, or become a private message, by replacement either.
  const plain=queue.propose(origin,draft)
  assert.throws(()=>queue.propose(origin,{...draft,service:'Slack',target:'https://example.slack.com/archives/D1/p1000000000000001'}),/綁定原訊息/)
  assert.deepEqual(queue.pending().map(row=>row.id),[plain.id])
})

test('pending lists what a run may refresh, per task and without file data', t => {
  const { queue } = fixture(t)
  const a = queue.propose(origin,{...draft,context:'Last reply 12',attachments:[attachment]})
  const b = queue.propose({...origin,taskId:'two',conversationId:null},draft)
  assert.deepEqual(queue.pending('one'),[{id:a.id,taskId:'one',key:'release',createdAt:100,conversationId:'c',
    draft:{service:'Notes',recipient:'Pat',title:'Changes',target:'/comments/42',context:'Last reply 12',body:'Ready',mode:'agent',attachments:['note.txt']}}])
  assert.deepEqual(queue.pending().map(row=>row.id),[a.id,b.id])
  queue.decide({items:[a],action:'schedule',sendAt:200})
  queue.dismiss(b)
  assert.deepEqual(queue.pending(),[])
})

test('a Notion comment reply keeps its source and always waits for a person',t=>{
  let current=true
  const {queue}=fixture(t,{intake:{current:()=>current,tracked:()=>true}})
  const key='notion:me:page:thread:one', target='https://app.notion.com/p/'+'a'.repeat(32)+'?d='+'b'.repeat(32)
  const host={...origin,intakeProposal:{key,target,packageId:'atelier-notion-sync'}}
  const proposal={...draft,key,target,service:'Notion',context:'New example',body:'收到，謝謝！'}
  assert.throws(()=>queue.propose(host,{...proposal,service:'Slack'}))
  assert.throws(()=>queue.propose(host,{...proposal,target:target+'c'}))
  const item=queue.propose(host,{...proposal,category:'received',risk:'low'})
  assert.equal(item.eligible,false)
  assert.equal(item.automatic,false)
  current=false
  assert.throws(()=>queue.propose({...host,intakeProposal:{...host.intakeProposal,key:key+'2'}},{...proposal,key:key+'2'}))
})

test('a restarted queue only reads a saved receipt even when verification fails twice', async t => {
  let writes=0, reads=0
  const proof={id:'81',url:'https://example.org/comments/81'}
  const {db,queue,restart,advance}=fixture(t,{
    async dispatch(value,claim,checkpoint) {
      claim()
      writes++
      checkpoint({...proof,ignored:'private'})
      throw Error('private')
    },
    async verifyReceipt(value,ref) {
      assert.equal(value.connectionId,'original')
      assert.deepEqual(ref,proof)
      if (++reads===1) throw Error('interrupted')
      return {receipt:ref.url}
    }
  })
  const item=queue.propose(origin,direct)
  queue.decide({items:[{...item,connectionId:'original'}],action:'send'})
  await queue.tick()
  assert.equal(queue.status(origin,item).state,'sending')
  assert.match(queue.status(origin,item).reason,/重新核對/)
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM outbox_delivery').all()).includes('private'))
  advance(15000)
  await Promise.all([queue.tick(),restart().tick()])
  assert.equal(reads,1)
  advance(60000)
  await restart().tick()
  assert.equal(queue.status(origin,item).state,'sent')
  assert.equal(queue.status(origin,item).receipt,proof.url)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM outbox_delivery').get().n,0)
  assert.deepEqual([writes,reads],[1,2])
})

test('an application restart during an in-flight read fences late results, with or without a receipt', async t => {
  for (const saved of [true,false]) {
    let stop, writes=0, reads=0
    const {queue,advance,restart}=fixture(t,{
      dispatch(value,claim,checkpoint) {
        claim()
        writes++
        if (saved) checkpoint({id:'7'})
        return new Promise(resolve=>{stop=()=>resolve({receipt:'late'})})
      },
      verifyReceipt(){reads++;return {receipt:'matched'}}
    })
    const item=queue.propose(origin,direct)
    queue.decide({items:[{...item,connectionId:'example'}],action:'send'})
    const waiting=queue.tick()
    advance(121000)
    await restart().tick()
    stop()
    await waiting
    assert.equal(queue.status(origin,item).state,saved?'sent':'attention')
    assert.equal(queue.status(origin,item).receipt,saved?'matched':'')
    assert.deepEqual([writes,reads],[1,saved?1:0])
  }
})

test('a receipt that cannot be verified has bounded reads and never repeats the write',async t=>{
  let sends=0, reads=0
  const {queue,advance,restart}=fixture(t,{
    dispatch(value,claim,checkpoint) {
      claim()
      sends++
      checkpoint({id:'8'})
      throw Error('secret')
    },
    verifyReceipt(){reads++;throw Error('secret')}
  })
  const item=queue.propose(origin,direct)
  queue.decide({items:[{...item,connectionId:'example'}],action:'send'})
  await queue.tick()
  for(let i=0;i<4;i++){advance(61000);await restart().tick()}
  assert.equal(queue.status(origin,item).state,'attention')
  assert.ok(!JSON.stringify(queue.list()).includes('secret'))
  assert.deepEqual([sends,reads],[1,2])
})

test('restarting before a direct write replaces the pending attempt once and fences its old callback',async t=>{
  let finish, deliveries=0, writes=0
  const {queue,advance,restart}=fixture(t,{
    dispatch(value,claim) {
      if (++deliveries===1) return new Promise(resolve=>{finish=()=>{
        assert.throws(claim)
        resolve({receipt:'late'})
      }})
      claim()
      writes++
      return {receipt:'only'}
    }
  })
  const item=queue.propose(origin,direct)
  queue.decide({items:[{...item,connectionId:'example'}],action:'send'})
  const old=queue.tick()
  advance(61000)
  await restart().tick()
  finish()
  await old
  assert.equal(writes,1)
  assert.equal(queue.status(origin,item).receipt,'only')
})

test('a failed wake can resume once before claim, never after claim, and only with the new token',async t=>{
  const {queue,attempts,advance,restart}=fixture(t)
  const item=queue.propose(origin,draft)
  queue.decide({items:[item],action:'send'})
  await queue.tick()
  const first=attempts[0]
  queue.interrupted(first.id,first.token)
  advance(29999)
  await queue.tick()
  assert.equal(attempts.length,1)
  advance(1)
  await restart().tick()
  assert.equal(attempts.length,2)
  assert.notEqual(first.token,attempts[1].token)
  assert.throws(()=>queue.claim(origin,first))
  queue.interrupted(first.id,first.token)
  queue.claim(origin,attempts[1])
  advance(61000)
  await restart().tick()
  assert.equal(attempts.length,2)
  queue.interrupted(item.id,attempts[1].token)
  assert.equal(queue.status(origin,item).state,'attention')
  queue.report(origin,{...attempts[1],receipt:'verified'})
  assert.equal(queue.status(origin,item).state,'sent')
})

test('legacy attempts, expired approvals and repeat interruptions never wake a new sender',async t=>{
  for (const scenario of ['legacy','late','second']) {
    const {queue,db,attempts,advance,restart}=fixture(t)
    const item=queue.propose(origin,draft)
    queue.decide({items:[item],action:'send'})
    await queue.tick()
    if (scenario==='legacy') db.exec('DELETE FROM outbox_delivery')
    advance(scenario==='late'?601000:61000)
    await restart().tick()
    if(scenario==='second') {
      assert.equal(attempts.length,2)
      queue.interrupted(item.id,attempts[1].token)
      advance(61000)
      await restart().tick()
    }
    assert.equal(attempts.length,scenario==='second'?2:1)
    assert.equal(queue.status(origin,item).state,scenario==='legacy'?'sending':'attention')
  }
})

test('a disposed queue preserves preflight and leaves subsequent drafts for the next instance',async t=>{
  let closed=false, preparations=0
  const writes=[]
  const {queue,advance,restart}=fixture(t,{
    isClosed:()=>closed,
    dispatch(item,claim) {
      if (++preparations===1) closed=true
      claim()
      writes.push(item.id)
      return {receipt:'ok'}
    }
  })
  const a=queue.propose(origin,direct), b=queue.propose(origin,{...direct,key:'after'})
  queue.decide({items:[a,b].map(item=>({...item,connectionId:'example'})),action:'send'})
  await queue.tick()
  assert.deepEqual(writes,[])
  assert.equal(preparations,1)
  assert.equal(queue.status(origin,b).state,'scheduled')
  closed=false
  advance(61000)
  await restart().tick()
  assert.deepEqual(writes.sort(),[a.id,b.id].sort())
})

test('a claim made after a slow preflight still has time to record the response through reload',async t=>{
  let complete
  const {queue,advance,restart}=fixture(t,{
    dispatch(item,claim,checkpoint) {
      advance(58000)
      claim()
      return new Promise(resolve=>{complete=()=>{
        checkpoint({id:'44'})
        resolve({receipt:'ok'})
      }})
    }
  })
  const item=queue.propose(origin,direct)
  queue.decide({items:[{...item,connectionId:'example'}],action:'send'})
  const first=queue.tick()
  advance(5000)
  await restart().tick()
  assert.equal(queue.status(origin,item).state,'sending')
  complete()
  await first
  assert.equal(queue.status(origin,item).state,'sent')
})
