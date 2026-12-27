'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {DatabaseSync} = require('node:sqlite')
const {createAccounts} = require('./accounts.cjs')
const {createDirect} = require('./direct.cjs')
const {createQueue} = require('./queue.cjs')
const {fromOutbox,groupThreads} = require('./threads.cjs')

const [guild,channel,hook,parent,bot,id] = Array.from({length:6}, (_,i)=>String(i+1).repeat(18))
const target = 'https://discord.com/channels/' + guild + '/' + channel
const token = 'https://discord.com/api/webhooks/' + hook + '/' + 'x'.repeat(40)
const botToken = ['u'.repeat(24),'t'.repeat(6),'r'.repeat(30)].join('.')
const origin = {projectId:'paper',project:'Paper',taskId:'one',task:'Example',conversationId:'example'}
const announcement = {key:'status',title:'Status',recipient:'Updates',body:'@everyone Service restored',target,mode:'direct',service:'Discord'}
const reply = {...announcement,key:'discord:' + [guild,channel,parent].join(':'),target:target + '/' + parent}
const wake = {...origin,intakeProposal:{packageId:'atelier-discord',key:reply.key,target:reply.target}}
const destination = {type:1,id:hook,guild_id:guild,channel_id:channel}
const posted = {id,channel_id:channel,content:announcement.body,webhook_id:hook}
const receipt = target + '/' + id

function fixture(t,responses=[]) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const calls = [], vault = {updates:token,replies:botToken}
  const accounts = createAccounts({db,secrets:{
    remove:name=>assert.match(name,/^[a-z0-9._-]+$/), read:async()=>null
  },credentials:{
    describe:key=>({id:key,projectId:'paper',sharedBy:{id:'atelier-discord'}}),
    read:async key=>vault[key]
  }})
  const direct = createDirect({accounts,fetch:async(url,init)=>{
    calls.push({url,...init,body:init.body && JSON.parse(init.body)})
    const response=responses.shift()
    if(response instanceof Error)throw response
    return {ok:!!response,json:async()=>response}
  }})
  let now=10, current=true
  const queue=createQueue({db,now:()=>now,validate:direct.validate,dispatch:direct.dispatch,verifyReceipt:direct.verifyReceipt,
    intake:{current:q=>current && q.key===reply.key && q.target===reply.target && q.projectId===origin.projectId}})
  const connect = async()=> {
    await direct.connect({service:'Discord Webhook',projectId:origin.projectId,credential:'updates'})
    await direct.connect({service:'Discord Bot',projectId:origin.projectId,credential:'replies'})
  }
  return {queue,direct,connect,calls,vault,advance:()=>{now=100},expire:()=>{current=false}}
}

test('only the reviewed revision posts at its due time, with no pings or credential in its receipt',async t=>{
  const {queue,direct,calls,connect,advance}=fixture(t,[destination,posted,posted])
  const item=queue.propose(origin,announcement)
  await assert.rejects(direct.bind([item]),{code:'account_missing'})
  await connect()
  const refs=await direct.bind([item])
  const next=queue.save({...item,body:announcement.body})
  assert.throws(()=>queue.decide({items:refs,action:'send'}))
  queue.decide({items:await direct.bind([next]),action:'schedule',sendAt:100})
  await queue.tick()
  assert.equal(calls.length,0)
  advance()
  await queue.tick()
  await queue.tick()
  assert.deepEqual(calls.map(r=>r.method),['GET','POST','GET'])
  assert.deepEqual(calls.map(r=>r.url),[token,token+'?wait=true',token+'/messages/'+id])
  assert.ok(calls.every(r=>r.redirect==='manual' && !r.headers.Authorization))
  assert.deepEqual(calls[1].body,{content:announcement.body,flags:4,allowed_mentions:{parse:[],replied_user:false}})
  const result=queue.list().items[0]
  assert.equal(result.state,'sent')
  assert.equal(result.receipt,receipt)
  assert.ok(!JSON.stringify(result).includes(token))
})

test('bot replies bind the host wake, destination, original and readback author',async t=>{
  const {queue,direct,calls,connect}=fixture(t,[
    {bot:true,id:bot},{id:channel,guild_id:guild},{id:parent,channel_id:channel},
    {id,channel_id:channel},{id,channel_id:channel,author:{id:bot},content:reply.body,message_reference:{channel_id:channel,message_id:parent}}
  ])
  await connect()
  for(const bad of [announcement,{...reply,key:'other'},{...reply,mode:'agent'},{...reply,target:target+'/'+id}])
    assert.throws(()=>queue.propose(wake,bad))
  const item=queue.propose(wake,reply)
  queue.decide({items:await direct.bind([item]),action:'send'})
  await queue.tick()
  assert.equal(queue.list().items[0].receipt,receipt)
  assert.ok(calls.every(r=>r.headers.Authorization==='Bot '+botToken))
  assert.equal(calls.filter(r=>r.method==='POST').length,1)
  assert.deepEqual(calls[3].body.message_reference,{guild_id:guild,channel_id:channel,message_id:parent,fail_if_not_exists:true})
  assert.equal(calls[3].body.allowed_mentions.replied_user,false)
  const threads=groupThreads([fromOutbox(item),fromOutbox({...item,id:'next',target})])
  assert.equal(threads.length,2)
  assert.equal(threads[0].source,'discord')
})

test('invalid targets, wrong project, changed credentials, moved webhook and stale intake fail closed',async t=>{
  const {queue,direct,connect,calls,vault,expire}=fixture(t,[{...destination,channel_id:parent}])
  await connect()
  for(const change of [{target:token},{target:target+'?test'},{target:target+'/'},{body:token},{body:'x'.repeat(2001)}])
    assert.throws(()=>queue.propose(origin,{...announcement,...change}))
  await assert.rejects(direct.connect({service:'Discord Bot',projectId:'other',credential:'replies'}))
  await assert.rejects(direct.connect({service:'Discord Webhook',projectId:'paper',credential:'replies'}))
  const item=queue.propose(origin,announcement)
  const [ref]=await direct.bind([item])
  vault.updates=token+'a'
  await assert.rejects(direct.dispatch({...item,...ref}))
  vault.updates=token
  await assert.rejects(direct.dispatch({...item,...ref}))
  assert.deepEqual(calls.map(r=>r.method),['GET'])
  expire()
  assert.throws(()=>queue.propose(wake,reply))
})

test('interrupted readback rechecks the original message without posting again',async t=>{
  const {queue,direct,connect,calls}=fixture(t,[destination,posted,new Error(token),destination,posted,destination,{...posted,content:'altered'}])
  await connect()
  const item=queue.propose(origin,announcement)
  const ready={...item,...(await direct.bind([item]))[0]}
  let proof
  await assert.rejects(direct.dispatch(ready,()=>{},r=>{proof=r}),error=>!error.message.includes(token))
  assert.deepEqual(proof,{id,url:receipt})
  assert.deepEqual(await direct.verifyReceipt(ready,proof),{receipt})
  await assert.rejects(direct.verifyReceipt(ready,proof))
  assert.equal(calls.filter(r=>r.method==='POST').length,1)
})

test('versioned project webhook retains its URL for delivery and receipt',async t=>{
  const {queue,direct,connect,calls,vault}=fixture(t,[destination,posted,posted])
  vault.updates=token.replace('/api/', '/api/v10/')
  await connect()
  const item=queue.propose(origin,announcement)
  queue.decide({items:await direct.bind([item]),action:'send'})
  await queue.tick()
  assert.deepEqual(calls.map(r=>r.url),[vault.updates,vault.updates+'?wait=true',vault.updates+'/messages/'+id])
  assert.equal(queue.list().items[0].receipt,receipt)
})
