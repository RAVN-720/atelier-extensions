'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { activate } = require('./index.cjs')
const { webhook, poll } = require('./discord.cjs')
const hook = 'https://discord.com/api/webhooks/100/' + 'example'.repeat(6)
const token = ['example','not','real'].join('.')
const metadata = { id:'100', guild_id:'10', channel_id:'11', type:1, name:'Demo' }
function setup(t, notifications) {
  const records = new Map()
  const state = { own:true, user:'20', guild:'10', origin:'p', events:[], rooms:{}, calls:[], grants:[], releases:[] }
  const commands = {}, items = { hook, bot:token, alternate:token, global:hook }
  const original = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    if (url === hook) {
      if (state.hookStatus) return new Response(null, { status: state.hookStatus })
      assert.deepEqual(options.headers,{})
      return Response.json({ ...metadata, guild_id:state.guild })
    }
    assert.equal(options.headers.Authorization, 'Bot ' + token)
    const path = new URL(url).pathname.replace('/api/v10','')
    state.calls.push(path)
    if (state.botStatus) return new Response(null, { status: state.botStatus })
    if (path === '/users/@me') return Response.json({ bot:true, id:state.user, username:'Example' })
    if (path === '/guilds/10/channels') return Response.json(['11','12','13'].map(id => ({id,type:0,guild_id:'10',name:'Room '+id})))
    if (path === '/guilds/10/threads/active') return Response.json({threads:state.threads || []})
    const room = /^\/channels\/(\d+)\/messages$/.exec(path)?.[1]
    if (!room) throw Error('unexpected request')
    if (state.limit) return new Response('',{status:429,headers:{'retry-after':'75'}})
    return Response.json(state.rooms[room] || [])
  }
  const ws = {
    notifications,
    fromOwnView:()=>state.own, currentTask:()=>({projectId:state.origin}), verify:()=>{},
    credentials:{
      describe:id=>items[id] && {id,name:id,projectId:id==='alternate'?'q':'p',projectName:'Demo',scope:id==='global'?'global':'project',available:true},
      read:async id=>items[id], release:id=>state.releases.push(id), withdrawShared:()=>{}
    },
    secrets:{
      read:async key=>structuredClone(records.get(key)),
      write:async(key,v)=>{
        records.set(key, structuredClone(v))
        if (key==='connections-v1') state.saved=records.get(key)
      }
    },
    intake:{ projects:()=>[{id:'p'}], authorize:(...args)=>state.grants.push(args),
      route:async input=>{ if (state.fail) throw Error(token); state.events.push(input); return {taskId:"task"} } }
  }
  let close
  state.mount = ()=> {
    close?.()
    activate({id:'atelier-discord',workspace:ws,commands:{ValidationError:Error,register:(key,fn)=>{commands[key]=fn}},onDispose:fn=>{close=fn}})
  }
  t.after(()=>{ close(); globalThis.fetch=original })
  state.call=(name,input)=>commands['atelier-discord.'+name](input)
  state.mount()
  return state
}
async function configured(t, notifications) {
  const s=setup(t, notifications)
  await s.call('connect',{credential:'hook'})
  await s.call('bot',{id:'10',credential:'bot'})
  await s.call('routes',{id:'10',help:'12',feedback:'13'})
  return s
}
test('project, grant and webhook checks are enforced and no secret reaches a view or persisted connection',async t=>{
  const s=setup(t)
  s.own=false
  await assert.rejects(s.call('connect',{credential:'hook'}))
  s.own=true
  await assert.rejects(s.call('connect',{credential:'global'}))
  assert.deepEqual(await s.call('connect',{credential:'hook'}),{id:'10'})
  await assert.rejects(s.call('bot',{id:'10',credential:'alternate'}))
  await s.call('bot',{id:'10',credential:'bot'})
  await assert.rejects(s.call('routes',{id:'10',help:'11'}))
  await assert.rejects(s.call('routes',{id:'10',help:'12',feedback:'12'}))
  const view=await s.call('list')
  assert.deepEqual(view.connections[0].options.map(o=>o.id),['12','13'])
  for(const secret of [hook,token]) assert.ok(!JSON.stringify([view,s.saved]).includes(secret))
  s.own=false
  await assert.rejects(s.call('list'))
  assert.equal((await s.call('agent.announcements')).destinations[0].target,'https://discord.com/channels/10/11')
  s.origin='q'
  assert.deepEqual(await s.call('agent.announcements'),{destinations:[]})
  s.origin='p';s.guild='99'
  await assert.rejects(s.call('agent.announcements'))
  await assert.rejects(webhook(hook.replace('discord.com','example.org'),new AbortController().signal))
})
const id = n => String((BigInt(Date.now()+2000-1420070400000)<<22n) + BigInt(n))
const msg = (room,id,ref) => ({id,channel_id:room,type:ref?19:0,content:'Example report',author:{id:'21',username:'Example member'},
  ...(ref && {message_reference:{message_id:ref,channel_id:room}})})
test('new messages, bot reply chains, public thread and feedback bind to their own source after restart',async t=>{
  const s=await configured(t)
  const ids=[1,2,3,4,5,6].map(id)
  const [root,bot,reply,thread,feedback,spam]=ids
  s.rooms['12']=[{...msg('12',spam),webhook_id:'678'},msg('12',reply,bot),
    {...msg('12',bot,root),author:{id:'20',bot:true}},msg('12',root),msg('12','1')]
  s.rooms['13']=[msg('13',feedback)]
  s.rooms[root]=[msg(root,thread)]
  s.threads=[{id:root,parent_id:'12',type:11,guild_id:'10'},{id:'99',parent_id:'12',type:12,guild_id:'10'}]
  await s.call('sync',{id:'10'})
  const origin='https://discord.com/channels/10/12/'+root
  assert.deepEqual(s.events.map(e=>e.scope),[origin,origin,origin,'https://discord.com/channels/10/13/'+feedback])
  assert.equal(s.events[2].target,'https://discord.com/channels/10/'+root+'/'+thread)
  assert.equal(s.events[1].key,'discord:10:12:'+reply)
  assert.equal(s.events[1].proposalCommand,'atelier-outbox.agent.propose')
  assert.match(s.events[3].content,/community feedback/)
  assert.ok(!s.calls.includes('/channels/99/messages'))
  s.mount()
  await s.call('sync',{id:'10'})
  assert.equal(s.events.length,4)
  await s.call('disconnect',{id:'10'})
  assert.deepEqual(s.grants,[['p',true],['p',false]])
  assert.deepEqual(s.releases,['bot','hook'])
  assert.deepEqual(s.saved,[])
})
test('failed delivery keeps the cursor, masks errors, retries, and stops on identity changes or rate limits',async t=>{
  const s=await configured(t)
  s.fail=true
  s.rooms['12']=[msg('12',id(9))]
  await assert.rejects(s.call('sync',{id:'10'}),e=>!e.message.includes(token))
  assert.deepEqual(s.saved[0].cursors,{})
  s.fail=false
  await s.call('sync',{id:'10'})
  assert.equal(s.events.length,1)
  s.user='22'
  await assert.rejects(s.call('sync',{id:'10'}),/Bot/)
  s.user='20';s.limit=true
  await assert.rejects(s.call('sync',{id:'10'}),/Discord/)
  const before=s.calls.length
  await assert.rejects(s.call('sync',{id:'10'}))
  assert.equal(s.calls.length,before)
})
test('empty message content cannot silently advance a cursor',async ()=>{
  const server={id:'10',projectId:'p',cursors:{},roots:{}}
  await assert.rejects(poll(server,{id:'11',start:'1'},'11',async()=>[{...msg('11',id(1)),content:''}],{},new AbortController().signal),/Intent/)
  assert.deepEqual(server.cursors,{})
})

test('rules persist across restarts and match the parent channel and exact sender of a thread reply',async t=>{
  const s=await configured(t)
  const [root,reply,next,other,elsewhere,after]=[10,11,12,13,14,15].map(id)
  s.threads=[{id:root,parent_id:'12',type:11,guild_id:'10'}]
  s.rooms[root]=[msg(root,reply)]
  await s.call('sync',{id:'10'})
  const {key,target,projectId}=s.events[0]
  const source={key,target,projectId,taskId:'task'}
  const rules=input=>s.call('skipRules',input)
  const [choices,stale]=await rules({op:'options',sources:[source,{...source,taskId:'wrong'}]})
  assert.deepEqual(choices.map(c=>c.kind),['sender','channel','channelSender'])
  assert.equal(choices[2].subject,'10:12:21')
  assert.deepEqual(stale,[])
  await assert.rejects(rules({op:'add',source,...choices[0],subject:'10:99'}))
  s.own=false
  await assert.rejects(rules({op:'add',source,...choices[0]}))
  s.own=true
  const [a,b]=await Promise.all([1,2].map(()=>rules({op:'add',source,...choices[2]})))
  assert.equal(a.id,b.id)
  assert.equal(b.created,false)
  s.mount()
  assert.equal((await rules({op:'list'})).length,1)
  s.rooms[root]=[msg(root,next),{...msg(root,other),author:{id:'22',username:'Example member'}}]
  s.rooms['13']=[msg('13',elsewhere)]
  await s.call('sync',{id:'10'})
  assert.deepEqual(s.events.slice(1).map(e=>e.target.split('/').at(-1)),[other,elsewhere])
  await rules({op:'remove',id:a.id})
  s.rooms[root]=[msg(root,after)]
  await s.call('sync',{id:'10'})
  assert.equal(s.events.length,4)
})

test('only an established bot or webhook losing access posts a notice for that server', async t => {
  const posts = []
  const s = await configured(t, { post: item => posts.push(item) })
  const sync = () => s.call('sync', { id: '10' })
  s.rooms['12'] = [msg('12', id(1))]
  await sync()
  assert.equal(s.events.length, 1)
  s.botStatus = 503
  await assert.rejects(sync())
  assert.deepEqual(posts, [])
  s.botStatus = 401
  await assert.rejects(sync())
  await assert.rejects(sync())
  s.mount()
  await assert.rejects(sync())
  assert.equal(posts.length, 1)
  assert.equal(posts[0].kind, 'reconnect')
  assert.deepEqual(posts[0].target, { kind: 'view', viewId: 'atelier-discord.connection', params: { connectionId: '10' } })
  assert.match(posts[0].body, /Bot/)
  s.hookStatus = 404
  await assert.rejects(s.call('agent.announcements'))
  await assert.rejects(s.call('agent.announcements'))
  assert.equal(posts.length, 2)
  assert.match(posts[1].body, /Webhook/)
  assert.notEqual(posts[1].key, posts[0].key)
  for (const secret of [token, hook]) assert.ok(!JSON.stringify(posts).includes(secret))
  s.botStatus = null
  await sync()
  s.botStatus = 401
  await assert.rejects(sync())
  assert.equal(posts.length, 3)
  assert.notEqual(posts[2].key, posts[0].key)
})
