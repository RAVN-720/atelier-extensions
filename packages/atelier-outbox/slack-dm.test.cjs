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
