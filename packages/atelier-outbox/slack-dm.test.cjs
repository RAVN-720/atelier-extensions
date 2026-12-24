'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createHash } = require('node:crypto')
const { createAccounts } = require('./accounts.cjs')
const { createSlackDM } = require('./slack-dm.cjs')

const north={teamId:'TNORTH',userId:'UNORTH',workspace:'north-notes.slack.com',token:'north'}
const south={teamId:'TSOUTH',userId:'USOUTH',workspace:'south-notes.slack.com',token:'south'}
const at=1700000060000
const channel='D12345678'
const projectId='example'
const stamp=n=>'1700000000.'+String(n).padStart(6,'0')
function draft(account,n=1,{manual=false,thread=false}={}) {
  const ts=stamp(n)
  const key=(manual?'slack-review-':'slack-dm-')+createHash('sha256').update([account.teamId,account.userId,channel,ts].join(':')).digest('hex')
  const target='https://'+account.workspace+'/archives/'+channel+'/p'+ts.replace('.','')+
    (thread?'?thread_ts='+stamp(0)+'&cid='+channel:'')
  const origin={project:'Example',projectId,task:'Example',taskId:'task',conversationId:'chat',
    intakeProposal:{packageId:'atelier-slack-triage',key,target}}
  return {origin,projectId,service:'Slack',key,target,recipient:'Sample',title:'Update',category:'received',
    body:'收到，謝謝！',risk:'low',attachments:[],workspace:account.workspace}
}
function fixture() {
  const store=new Map(),writes=[],calls=[]
  const secrets={write:async()=>assert.fail('Values stay in the vault'),read:async k=>store.get(k),remove:k=>{store.delete(k)}}
  // Grants named after the account; the values are the tokens Slack sees.
  const vault={north:north.token,south:south.token}
  const credentials={describe:k=>vault[k]?{id:k,name:k}:null,release(){},
    read:async k=>{if(!vault[k])throw Error('請重新選擇保管庫項目。');return vault[k]}}
  const db=new DatabaseSync(':memory:')
  const accounts=createAccounts({db,secrets,credentials})
  let modify=()=>{},scopes='im:history,chat:write'
  const fetch=async (url,options)=>{
    assert.equal(options.redirect,'error')
    const method=url.split('/').at(-1)
    assert.equal(url,'https://slack.com/api/'+method)
    const account=[north,south].find(a=>'Bearer '+a.token===options.headers.Authorization)
    assert.ok(account)
    const {workspace,userId,teamId}=account
    const data={ok:true}
    calls.push({method,workspace})
    if (method==='auth.test') Object.assign(data,{url:'https://'+workspace+'/',team_id:teamId,user_id:userId})
    else if(method==='chat.postMessage') {
      const body=JSON.parse(options.body)
      const ts=stamp(writes.length+500)
      const message={type:'message',channel:body.channel,user:userId,team:teamId,text:body.text,ts,thread_ts:body.thread_ts}
      writes.push({body,workspace,message})
      Object.assign(data,{channel:body.channel,ts,message:{...message}})
    } else {
      const args=Object.fromEntries(new URLSearchParams(options.body))
      assert.equal(args.channel,channel)
      assert.ok(['conversations.history','conversations.replies'].includes(method))
      const posted=writes.find(w=>w.workspace===workspace && w.message.ts===args.oldest)
      if (posted) assert.equal(args.latest,posted.message.ts)
      const message={type:'message',channel,team_id:teamId,user:'UOTHER',text:'Updated',ts:args.oldest,
        ...(args.ts && args.ts!==args.oldest?{thread_ts:args.ts}:{})}
      Object.assign(data,{messages:posted?[{...posted.message}]:[message]})
    }
    modify(method,data)
    return Response.json(data,{headers:{'x-oauth-scopes':scopes}})
  }
  const client=createSlackDM({accounts,fetch})
  const connect=(account,item=draft(account))=>client.connect({projectId,workspace:account.workspace,credential:account.token},[item.origin.intakeProposal])
  const dispatch=async (account,fields={},options={})=>{
    const item={...draft(account,1,options),...fields}
    const connectionId=await client.bind(item.projectId,item.origin.intakeProposal)
    return client.dispatch({...item,connectionId},()=>{})
  }
  return {client,connect,dispatch,fetch,secrets,store,vault,credentials,db,writes,calls,change:f=>{modify=f},scope:s=>{scopes=s}}
}

test('same channel and timestamp in two workspaces require their own authorized identity',async()=>{
  const f=fixture()
  await assert.rejects(f.connect({...north,token:south.token}))
  await assert.rejects(f.connect(north,draft({...north,userId:'UWRONG'})))
  await assert.rejects(f.connect(north,draft({...north,teamId:'TWRONG'})))
  f.scope('im:history')
  await assert.rejects(f.connect(north))
  f.scope('chat:write')
  await assert.rejects(f.connect(north))
  f.scope('im:history,chat:write')
  await f.connect(north)
  await assert.rejects(f.dispatch(south))
  await assert.rejects(f.dispatch(north,{projectId:'different'}))
  assert.equal(f.writes.length,0)
  await f.connect(south)
  const result=await f.dispatch(south)
  assert.match(result.receipt,/^https:\/\/south-notes\.slack\.com\/archives\/D12345678\//)
  await f.dispatch(north,{}, {thread:true})
  assert.deepEqual(f.writes.map(w=>w.workspace),[south.workspace,north.workspace])
  assert.equal(f.writes[0].body.thread_ts,undefined)
  assert.equal(f.writes[1].body.thread_ts,stamp(0))
  assert.equal(f.writes[1].body.channel,channel)
  assert.equal(f.writes[1].body.mrkdwn,false)
})

for (const [reason,inject] of Object.entries({
  identity:(m,r)=>{if(m==='auth.test')r.user_id='UOTHER'},
  team:(m,r)=>{if(m==='auth.test')r.team_id='TWRONG'},
  bot:(m,r)=>{if(m==='auth.test')r.bot_id='BDEMO'},
  switched:(m,r)=>{if(m==='auth.test')r.url='https://'+south.workspace},
  redirected:(m,r)=>{if(m==='conversations.history')r.channel='DOTHER'},
  mismatch:(m,r)=>{if(m==='conversations.replies')r.team='TOTHER'},
  scope:(m,r)=>{if(m==='conversations.replies')r.messages[0].team_id='TOTHER'},
  channel:(m,r)=>{if(m==='conversations.history')r.messages[0].channel='DOTHER'},
  edited:(m,r)=>{if(m==='conversations.history')r.messages[0].edited={ts:stamp(2)}},
  changed:(m,r)=>{if(m==='conversations.history')r.messages[0].text='Changed'},
  answered:(m,r)=>{if(m==='conversations.history')r.messages.unshift({...r.messages[0],user:north.userId,ts:stamp(2)})},
  followup:(m,r)=>{if(m==='conversations.replies')r.messages.push({...r.messages[0],thread_ts:stamp(1),ts:stamp(2)})},
  missing:(m,r)=>{if(m==='conversations.replies')r.messages=[]},
  paginated:(m,r)=>{if(m==='conversations.replies')r.response_metadata={next_cursor:'more'}},
  partial:(m,r)=>{if(m==='conversations.history')r.has_more=true},
  ambiguous:(m,r)=>{if(m==='conversations.replies')r.messages[0].user=north.userId},
  sensitive:(m,r)=>{if(r.messages)r.messages[0].text='Please approve my time off'}
})) test('blocks an automatic write before delivery on '+reason,async()=>{
  const f=fixture()
  await f.connect(north)
  f.change(inject)
  await assert.rejects(f.dispatch(north,{automatic:true,eligible:true}))
  assert.equal(f.writes.length,0)
})

test('sensitive acknowledgement can be manually released, but never automatically approved', async()=>{
  const f=fixture()
  await f.connect(north)
  f.change((m,r)=>{if(r.messages && !f.writes.length)r.messages[0].text='Please approve my time off'})
  await assert.rejects(f.dispatch(north,{automatic:true,eligible:true},{manual:true}))
  assert.equal(f.writes.length,0)
  await f.dispatch(north,{body:'Take care!'},{manual:true})
  assert.equal(f.writes.length,1)
})

test('a connection replacement during reads fails before POST', async()=>{
  const f=fixture()
  await f.connect(north)
  f.change(m=>{if(m==='conversations.history') f.db.exec("UPDATE outbox_accounts SET data=json_set(data,'$.id','replaced')")})
  await assert.rejects(f.dispatch(north))
  assert.equal(f.writes.length,0)
})

test('a vault value replaced after approval, before or during the reads, is never used to send', async()=>{
  const f=fixture()
  await f.connect(north)
  const item=draft(north), connectionId=await f.client.bind(projectId,item.origin.intakeProposal)
  f.vault.north=south.token
  await assert.rejects(f.client.dispatch({...item,connectionId},()=>assert.fail('claimed')))
  assert.deepEqual(f.calls.map(c=>c.workspace),[north.workspace])
  f.vault.north=north.token
  f.change(m=>{if(m==='conversations.history') delete f.vault.north})
  await assert.rejects(f.client.dispatch({...item,connectionId},()=>assert.fail('claimed')))
  assert.equal(f.writes.length,0)
})

test('a saved token keeps its scheduled approvals until its account picks a vault item', async()=>{
  const f=fixture()
  const name='slack.'+createHash('sha256').update(JSON.stringify([projectId,north.workspace])).digest('hex')
  f.store.set(name,{...north,projectId,id:'approved-before'})
  await f.dispatch(north)
  assert.equal(f.writes.length,1)
  await assert.rejects(f.client.connect({projectId,workspace:north.workspace,credential:'south'},[draft(north).origin.intakeProposal]))
  assert.equal(f.store.size,1)
  await f.connect(north)
  assert.equal(f.store.size,0)
  await assert.rejects(f.client.dispatch({...draft(north),connectionId:'approved-before'},()=>assert.fail('claimed')))
  assert.equal(f.writes.length,1)
})

test('a wrong post envelope, conflicting message or uncertain receipt never retries',async()=>{
  for (const failure of ['envelope','message','read','lost']) {
    const f=fixture()
    await f.connect(north)
    f.change((m,r)=>{
      if(m==='chat.postMessage'){
        if(failure==='lost') throw Error('ambiguous')
        if(failure==='envelope') r.team_id='TOTHER'
        if(failure==='message') r.message.channel='DOTHER'
      }
      if(m==='conversations.history' && f.writes.length && failure==='read') r.messages[0].text='Changed'
    })
    await assert.rejects(f.dispatch(north))
    assert.equal(f.writes.length,1)
  }
})

for (const thread of [false,true]) test('recover a Slack '+(thread?'thread':'DM')+' receipt by timestamp after a failed read without posting again',async()=>{
  const f=fixture()
  await f.connect(north)
  const item=draft(north,1,{thread})
  item.body='A < B & C'
  item.connectionId=await f.client.bind(projectId,item.origin.intakeProposal)
  let checkpoint
  f.change((method,data)=>{
    if (data.messages && f.writes.length) {
      assert.deepEqual(checkpoint,{id:stamp(500)})
      throw Error('read interrupted')
    }
  })
  await assert.rejects(f.client.dispatch(item,()=>{},value=>{ checkpoint=value }),/read interrupted/)
  const before=f.calls.length
  f.change((method,data)=>{
    if (data.messages) data.messages.unshift({...data.messages[0],ts:stamp(501),user:'UOTHER',text:'Later'})
  })
  assert.deepEqual(await f.client.verifyReceipt(item,checkpoint),{
    receipt:'https://'+north.workspace+'/archives/'+channel+'/p'+stamp(500).replace('.','')+
      (thread?'?thread_ts='+stamp(0)+'&cid='+channel:'')
  })
  assert.deepEqual(f.calls.slice(before).map(c=>c.method),['auth.test',thread?'conversations.replies':'conversations.history'])
  assert.equal(f.writes.length,1)
})

test('receipt recovery rejects mismatched sender, message, thread, proof and replaced account',async()=>{
  const f=fixture()
  await f.connect(north)
  const item=draft(north,1,{thread:true})
  item.connectionId=await f.client.bind(projectId,item.origin.intakeProposal)
  let checkpoint
  await f.client.dispatch(item,()=>{},value=>{ checkpoint=value })
  const verify=()=>f.client.verifyReceipt(item,checkpoint)
  for (const bad of [{user:'UOTHER'},{text:'Changed'},{thread_ts:stamp(2)},{channel:'DOTHER'},
    {ts:stamp(502)},{team:'TOTHER'},{edited:{ts:stamp(502)}}]) {
    f.change((method,data)=>{if (data.messages) Object.assign(data.messages[0],bad)})
    await assert.rejects(verify())
  }
  f.change(()=>{})
  await assert.rejects(f.client.verifyReceipt(item,{id:stamp(1)}))
  await assert.rejects(f.client.verifyReceipt({...item,origin:draft(north,2).origin},checkpoint))
  const calls=f.calls.length
  f.vault.north=south.token
  await assert.rejects(verify())
  assert.equal(f.calls.length,calls)
  f.vault.north=north.token
  f.change((method,data)=>{if (data.messages) f.db.exec("UPDATE outbox_accounts SET data=json_set(data,'$.id','replaced')")})
  await assert.rejects(verify())
  assert.equal(f.writes.length,1)
})

test('a malformed post cannot leave a checkpoint for recovery',async()=>{
  const f=fixture()
  await f.connect(north)
  const item=draft(north)
  item.connectionId=await f.client.bind(projectId,item.origin.intakeProposal)
  f.change((method,data)=>{if (method==='chat.postMessage') data.message.user='UOTHER'})
  let checkpoint
  await assert.rejects(f.client.dispatch(item,()=>{},value=>{ checkpoint=value }))
  assert.equal(checkpoint,undefined)
  assert.equal(f.writes.length,1)
})

test('workspace routes manual and automatic DM deliveries directly, forbids mixed approval, preserves channel delivery',async t=>{
  const f=fixture()
  t.mock.timers.enable({apis:['Date','setInterval'],now:at})
  t.mock.method(globalThis,'fetch',f.fetch)
  let person=false,origin
  const commands={},clean=[],wakes=[]
  const context={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:fn=>clean.push(fn),
    commands:{ValidationError:Error,register:(name,handler)=>commands[name]=handler},
    workspace:{openStore:()=>new DatabaseSync(':memory:'),fromOwnView:()=>person,currentTask:()=>origin,
      verify:o=>assert.equal(o.projectId,projectId),secrets:f.secrets,credentials:f.credentials,intake:{projects:()=>[{id:projectId,name:'Example',workflows:[]}],tracked:()=>true,current:()=>true},resume:async(o,content)=>wakes.push({o,content})}
  }
  t.after(()=>clean.reverse().forEach(fn=>fn()))
  require('./index.cjs').activate(context)
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  const propose=async data=>{
    origin=data.origin
    person=false
    const item=await call('agent.propose',data)
    person=true
    return item
  }
  const connect=account=>call('connect',{service:'Slack',projectId,workspace:account.workspace,credential:account.token})
  const learn=enabled=>call('learning',{projectId,workspace:north.workspace,enabled})
  const idle=()=>new Promise(resolve=>setImmediate(resolve))
  const send=async (...items)=>{await call('decide',{action:'send',items});await idle()}
  const first=await propose(draft(north))
  const other=await propose(draft(south))
  assert.equal(first.mode,'direct')
  await assert.rejects(send(first))
  person=false
  await assert.rejects(connect(north))
  await assert.rejects(learn(true))
  person=true
  await connect(north)
  await connect(south)
  const connections=await call('connections')
  assert.deepEqual(connections.connections.map(c=>[c.workspace,c.userId,c.credential.name]),
    [[north.workspace,north.userId,'north'],[south.workspace,south.userId,'south']])
  assert.doesNotMatch(JSON.stringify(connections),/"token"/)
  await assert.rejects(send(first,other),/分開核准/)
  assert.equal(f.writes.length,0)
  await learn(true)
  await send(first)
  await send(await propose(draft(north,2)))
  await send(await propose(draft(north,3)))
  assert.equal(f.writes.length,3)
  const next=await propose(draft(north,4))
  assert.equal(next.automatic,true)
  assert.equal(next.sendAt,at+60000)
  t.mock.timers.tick(59999)
  await idle()
  assert.equal(f.writes.length,3)
  t.mock.timers.tick(1)
  await idle()
  assert.equal(f.writes.length,4)
  assert.equal((await call('list')).items.find(x=>x.id===next.id).state,'sent')
  assert.equal((await propose(draft(south,5))).automatic,false)
  const manual=await propose(draft(north,6,{manual:true}))
  assert.equal(manual.eligible,false)
  await send(manual)
  await send(other)
  assert.deepEqual(f.writes.map(w=>w.workspace),Array(5).fill(north.workspace).concat(south.workspace))
  assert.equal(wakes.length,0)
  const chat=draft(north,7)
  chat.target=chat.origin.intakeProposal.target=chat.target.replace('/D','/C')
  chat.key=chat.origin.intakeProposal.key='slack-reply-'+'b'.repeat(64)
  const channelReply=await propose(chat)
  assert.equal(channelReply.mode,'agent')
  await send(channelReply)
  assert.equal(wakes.length,1)
  assert.match(wakes[0].content,/Never send a Slack DM/)
})

test('automatic DM checks earlier adjacent messages before sending',async()=>{
  const f=fixture()
  await f.connect(north)
  f.change((method,data)=>{
    if(method==='conversations.history' && data.messages[0].ts<stamp(1))data.messages[0].text='Payment approved?'
  })
  await assert.rejects(f.dispatch(north,{automatic:true,eligible:true}))
  assert.equal(f.writes.length,0)
})

test('an approval without a connected account uses the Slack item the DM reader shared when it received the DM',async t=>{
  const f=fixture(),tokens=[]
  t.mock.method(globalThis,'fetch',(url,options)=>{ tokens.push(options.headers.Authorization); return f.fetch(url,options) })
  const reader={id:'atelier-slack-triage',name:'Slack 同步'}
  let shared=[{id:'south',name:'SOUTH_TOKEN',sharedBy:reader},{id:'north',name:'NORTH_TOKEN',sharedBy:reader},{id:'other',name:'OTHER_TOKEN',sharedBy:{id:'atelier-notes',name:'Notes'}}]
  f.vault.other='not-a-slack-token'
  f.credentials.list=()=>shared.map(item=>({...item,scope:'global',projectId:null,projectName:null,available:true}))
  f.credentials.describe=k=>shared.find(item=>item.id===k) ?? null
  let origin
  const commands={},clean=[]
  const context={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:fn=>clean.push(fn),
    commands:{ValidationError:class extends Error{constructor(message,code){super(message);this.code=code}},register:(name,handler)=>commands[name]=handler},
    workspace:{openStore:()=>new DatabaseSync(':memory:'),fromOwnView:()=>!!origin.person,currentTask:()=>origin,
      verify:()=>{},secrets:f.secrets,credentials:f.credentials,intake:{projects:()=>[{id:projectId,name:'Example',workflows:[]}],tracked:()=>true,current:()=>true},resume:async()=>{}}
  }
  t.after(()=>clean.reverse().forEach(fn=>fn()))
  require('./index.cjs').activate(context)
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  const propose=async data=>{ origin=data.origin; const item=await call('agent.propose',data); origin={...origin,person:true}; return item }
  const send=items=>call('decide',{action:'send',items})
  const idle=()=>new Promise(resolve=>setImmediate(resolve))

  // Only the reader's Slack items are tried; another package's item never reaches Slack.
  const first=await propose(draft(north))
  await send([first])
  await idle()
  assert.equal(f.writes.length,1)
  assert.deepEqual(f.calls.filter(c=>c.method==='auth.test').map(c=>c.workspace).slice(0,2),[south.workspace,north.workspace])
  assert.ok(!tokens.includes('Bearer not-a-slack-token'))
  const {connections}=await call('connections')
  assert.deepEqual(connections.map(c=>[c.workspace,c.userId,c.credential.name,c.credential.sharedBy.name]),[[north.workspace,north.userId,'NORTH_TOKEN','Slack 同步']])
  // Once connected it binds directly.
  const before=f.calls.length
  await send([await propose(draft(north,2))])
  await idle()
  assert.equal(f.writes.length,2)
  assert.ok(f.calls.slice(before).every(c=>c.workspace===north.workspace))

  // Nobody shared the recipient's account: the page is told where to fix it.
  shared=shared.filter(item=>item.id!=='south')
  const southDraft=await propose(draft(south,3))
  await assert.rejects(send([southDraft]),error=>error.code==='slack_account_missing' && /直接送出設定/.test(error.message))
  // The recipient's shared account cannot send: say so instead of asking for another account.
  shared.push({id:'south',name:'SOUTH_TOKEN',sharedBy:reader})
  f.scope('im:history')
  await assert.rejects(send([southDraft]),/chat:write/)
  f.scope('im:history,chat:write')
  await send([southDraft])
  await idle()
  assert.equal(f.writes.at(-1).workspace,south.workspace)
})

function intakeQueue(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const retired = new Set(), sent = []
  const options = {
    db, now: () => at,
    intake: { tracked: () => true, current: ({key}) => !retired.has(key) },
    dispatch: async (item,claim) => {
      claim()
      sent.push(item.body)
      return { receipt: draft(north, 30).target }
    }
  }
  const queue = require('./queue.cjs').createQueue(options)
  const propose = (n, body, {account = north, legacy, thread, parent, recipient} = {}) => {
    const d = draft(account, n, {thread})
    if (!legacy) d.origin.intakeProposal.recipient = recipient || account.teamId + ':' + account.userId
    return queue.propose({...d.origin, ...parent}, {...d, body}, 'connected')
  }
  const send = item => queue.decide({action:'send', items:[{...item,connectionId:'connected'}]})
  return {queue, propose, send, sent, retired, restart: () => require('./queue.cjs').createQueue({
    ...options, dmAccounts: () => [{projectId, teamId:north.teamId, userId:north.userId, workspace:north.workspace}]
  })}
}

test('a later verified DM advances one pending reply and never accepts an older click or retry', async t => {
  const {queue, propose, send, sent} = intakeQueue(t)
  const initial = propose(1, 'First answer', {legacy:true})
  const second = propose(2, 'Combined answer')
  assert.equal(second.id, initial.id)
  assert.equal(second.revision, initial.revision + 1)
  assert.equal(second.target, draft(north,2).target)
  assert.equal(queue.proof(second.id).key, draft(north,2).key)
  assert.equal(second.body, 'Combined answer')
  assert.equal(second.eligible, false)
  assert.equal(second.automatic, false)
  assert.throws(() => send(initial))
  const third = propose(3, 'Answer covering three')
  assert.equal(third.body, 'Answer covering three')
  assert.deepEqual(propose(2, 'Old wording'), third)
  assert.deepEqual(propose(3, 'Answer covering three'), third)
  assert.equal(queue.list().items.length, 1)
  send(third)
  await queue.tick()
  assert.deepEqual(sent, ['Answer covering three'])
  assert.equal(propose(12, 'Late delivery from before the answer').state, 'sent')
  assert.equal(propose(1, 'Late retry').state, 'sent')
  assert.equal(propose(31, 'New question').state, 'pending')
})

test('a saved edit is preserved across new sources, which invalidate stale revision tokens', t => {
  const {queue,propose} = intakeQueue(t)
  const initial = propose(1,'Initial')
  const edited = queue.save({...initial, body:'Personal wording'})
  const request = queue.feedback({...edited, feedback:'Shorter'})
  const latest = propose(2,'New suggestion')
  assert.equal(latest.body, edited.body)
  assert.equal(latest.target, draft(north,2).target)
  assert.deepEqual(propose(2,'New suggestion'), latest)
  assert.throws(() => queue.revise(request.origin, {...request,body:'Stale feedback'}))
  const next = propose(3, '收到，謝謝！')
  assert.equal(next.body, edited.body)
  assert.equal(next.risk, 'review')
  assert.equal(next.state, 'pending')
  assert.equal(next.eligible, false)
  assert.throws(() => queue.save({...edited,body:'Stale edit'}))
})

test('DM consolidation isolates real threads, workspace, recipient, task and project', t => {
  const {queue,propose} = intakeQueue(t)
  const first = propose(1,'Top level')
  const thread = propose(2,'Thread', {thread:true})
  assert.notEqual(thread.id, first.id)
  assert.equal(propose(3,'Thread update', {thread:true}).id,thread.id)
  assert.throws(() => propose(4,'Forged', {recipient:'TNORTH:UOTHER'}))
  propose(4,'Other recipient',{account:{...north,userId:'UOTHER'}})
  propose(5,'Other workspace',{account:south})
  propose(6,'Other task',{parent:{taskId:'second'}})
  propose(7,'Other project',{parent:{projectId:'other'}})
  assert.equal(propose(8,'Latest top level').id,first.id)
  assert.equal(queue.list().items.filter(i=>i.state==='pending').length,6)
})

test('a verified DM send retires pending older sources and a late reply never hides a newer question', async t => {
  const {queue,propose,send,sent,restart} = intakeQueue(t)
  const old = propose(1,'Old', {legacy:true})
  const latest = propose(2,'Reply', {legacy:true})
  const after = propose(31,'Later question', {legacy:true})
  send(latest)
  await queue.tick()
  assert.deepEqual(sent,['Reply'])
  // The connected account is known on upgrade, without needing another message or a token.
  const list = restart().list().items
  assert.equal(list.find(i=>i.id===old.id).state,'superseded')
  assert.equal(list.find(i=>i.id===latest.id).state,'sent')
  assert.equal(list.find(i=>i.id===after.id).state,'pending')
})

test('new pending reply never inherits an earlier approval and invalidated sources stay withdrawn', async t => {
  const {queue,propose,send,sent,retired} = intakeQueue(t)
  const first = propose(1,'Old')
  send(first)
  const next = propose(2,'Revised')
  await queue.tick()
  assert.deepEqual(sent,[])
  assert.equal(next.state,'pending')
  assert.deepEqual(propose(2,'Revised'),next)
  assert.equal(queue.list().items.find(i=>i.id===first.id).state,'superseded')
  retired.add(draft(north,2).key)
  assert.equal(queue.list().items.find(i=>i.id===next.id).state,'superseded')
  assert.throws(() => propose(2,'Replay'))
})

test('an answer outside Outbox never carries an invalidated edit over to a new question', t => {
  const {queue,propose,retired} = intakeQueue(t)
  const old = queue.save({...propose(1,'Old'),body:'Personal edit'})
  retired.add(draft(north,1).key)
  // No list refresh between the external reply and the next question.
  const next = propose(2,'New answer')
  assert.notEqual(old.id,next.id)
  assert.equal(next.body,'New answer')
  const previous = queue.list().items.find(item => item.id === old.id)
  assert.equal(previous.state,'superseded')
  assert.equal(previous.body,'Personal edit')
})

test('a verified send settles incoming drafts that arrived while the receipt was being checked', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let later
  const queue = require('./queue.cjs').createQueue({
    db, now: () => at, intake:{tracked:()=>true,current:()=>true},
    dispatch: async (item,claim) => {
      claim()
      later = propose(2)
      return {receipt:draft(north,3).target}
    }
  })
  function propose(n) {
    const d = draft(north,n)
    d.origin.intakeProposal.recipient = north.teamId + ':' + north.userId
    return queue.propose(d.origin,d,'connected')
  }
  const first = propose(1)
  queue.decide({action:'send',items:[{...first,connectionId:'connected'}]})
  await queue.tick()
  const rows = queue.list().items
  assert.equal(rows.find(item => item.id === first.id).state,'sent')
  assert.equal(rows.find(item => item.id === later.id).state,'superseded')
  assert.equal(propose(4).state,'pending')
})
