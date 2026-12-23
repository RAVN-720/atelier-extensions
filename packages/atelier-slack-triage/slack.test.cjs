'use strict'

const {test}=require('node:test')
const assert=require('node:assert/strict')
const {DatabaseSync}=require('node:sqlite')
const {identify,createSlack}=require('./slack.cjs')

const channel='C123', teamId='T123', userId='U123', now=1730000000000
const root='1729999888.100001', reply='1729999889.100002', old='1700000000.100000'
const message=(ts,extra={})=>({type:'message',ts,user:'U234',text:'Sample',...extra})
const ok=data=>Response.json({ok:true,...data})

function fixture(t, handler, options={}) {
  let clock=now
  const db=new DatabaseSync(':memory:')
  const calls=[], messages=[], sockets=[], agents=[]
  class Socket {
    constructor() { this.sent=[]; sockets.push(this) }
    send(data) { this.sent.push(JSON.parse(data)) }
    emit(envelope) { return this.onmessage({data:JSON.stringify(envelope)}) }
    close() { this.closed=true; this.onclose?.() }
  }
  function open(extra={}) {
    const client=createSlack({db,teamId,userId,channels:[channel],userToken:'user-key',
      now:()=>clock,onMessage:m=>messages.push(m),WebSocket:Socket,
      async fetch(url,opts) {
        const method=url.split('/').at(-1)
        assert.equal(opts.redirect,'error')
        assert.equal(opts.headers.Authorization,'Bearer '+(method==='apps.connections.open'?'app-key':'user-key'))
        const fields=Object.fromEntries(new URLSearchParams(opts.body))
        calls.push({method,fields})
        if(method==='apps.connections.open') return ok({url:'wss://sample.slack.com/link/?ticket=fixture'})
        return handler(method,fields)
      },...options,...extra})
    agents.push(client)
    return client
  }
  t.after(()=>{agents.forEach(a=>a.stop());db.close()})
  const client=open()
  return {client,calls,messages,sockets,open,advance:ms=>{clock+=ms}}
}

test('auth requires a user, matches the workspace URL and hides fetch errors',async()=>{
  const data={user_id:userId,team_id:teamId,url:'https://example.slack.com/'}
  assert.deepEqual(await identify('user-key',()=>ok(data)),{teamId,userId,url:data.url})
  await assert.rejects(identify('user-key',()=>ok({...data,bot_id:'B123'})),/invalid_identity/)
  await assert.rejects(identify('user-key',()=>ok({...data,url:'https://example.slack.com.evil.example/'})),/invalid_identity/)
  await assert.rejects(identify('user-key',()=>{throw Error('secret')}),/^Error: sync_failed$/)
})

test('pages recent roots and explicitly tracked old replies with separate checkpoints',async t=>{
  const f=fixture(t,(method,{cursor,ts,oldest})=>{
    if(oldest===String(now/1000)+'.000000') return ok({messages:[]})
    if(method==='conversations.history') return cursor?ok({messages:[]}):ok({
      messages:[message(root)],has_more:true,response_metadata:{next_cursor:'history-page'}
    })
    if(ts===old) return cursor?ok({messages:[message(reply,{thread_ts:old,user:userId,files:[{id:'F1',title:'Table'}]})]}):
      ok({messages:[message(old,{bot_id:'B123'})],response_metadata:{next_cursor:'thread-page'}})
    return ok({messages:[message(root)]})
  })
  f.client.track('C999',old)
  f.client.track(channel,old)
  await Promise.all([f.client.poll(),f.client.poll()])
  assert.equal(f.calls.length,5)
  assert.equal(f.calls[0].fields.oldest,String(now/1000-30*86400)+'.000000')
  assert.equal(f.calls[1].fields.cursor,'history-page')
  assert.ok(f.calls.every(c=>c.fields.channel===channel))
  assert.equal(f.messages.find(m=>m.ts===old).bot,true)
  const m=f.messages.find(m=>m.ts===reply)
  assert.equal(m.self,true)
  assert.deepEqual(m.files,[{id:'F1',name:'Table'}])
  assert.equal(f.client.status().lastSync,now)
  assert.equal(f.client.status().gap,true)
  f.client.stop()
  f.advance(310000)
  await f.open().poll()
  assert.equal(f.calls.length,8)
  assert.ok(f.calls.slice(5).every(c=>c.fields.oldest===String(now/1000)+'.000000'))
})

test('persists limits and page across restart and cannot skip a failed callback',async t=>{
  let blocked=true, fail=true
  const f=fixture(t,(method,{cursor})=>{
    if(!cursor) return ok({messages:[],response_metadata:{next_cursor:'next'}})
    if(blocked) return new Response('',{status:429,headers:{'Retry-After':'123'}})
    return ok({messages:[message(root,{user:''})]})
  },{onMessage(){if(fail) throw Error('private')}})
  await f.client.poll()
  assert.equal(f.client.status().error,'ratelimited')
  assert.equal(f.client.status().retryAt,now+123000)
  f.client.stop()
  const client=f.open()
  f.advance(122000)
  await client.poll()
  assert.equal(f.calls.length,2)
  f.advance(1000)
  blocked=false
  await client.poll()
  assert.equal(client.status().error,'sync_failed')
  assert.equal(client.status().lastSync,null)
  fail=false
  f.advance(60000)
  await client.poll()
  assert.equal(client.status().error,null)
  assert.equal(client.status().lastSync,now+183000)
  assert.ok(f.calls.slice(1).every(c=>c.fields.cursor==='next' && c.fields.latest==='1730000000.000000'))
})

test('missing pagination evidence and membership failures keep gaps visible',async t=>{
  const f=fixture(t,()=>ok({messages:[],has_more:true}))
  await f.client.poll()
  assert.equal(f.client.status().error,'pagination_gap')
  const g=fixture(t,()=>Response.json({ok:false,error:'not_in_channel'}))
  await g.client.poll()
  assert.equal(g.client.status().error,'not_in_channel')
  assert.equal(g.client.status().gap,true)
})

test('socket filters workspaces and channels, normalizes changes, acknowledges only durable events and reconnects',async t=>{
  let commit
  const f=fixture(t,()=>ok({messages:[]}),{appToken:'app-key',async onMessage(m) {
    if(m.eventId==='E4') throw Error('secret')
    f.messages.push(m)
    if(m.eventId==='E1') await new Promise(resolve=>{commit=resolve})
  }})
  f.client.start()
  await f.client.poll()
  const ws=f.sockets[0]
  await ws.emit({type:'hello'})
  assert.equal(f.client.status().connected,true)
  const send=(id,event,team_id=teamId)=>ws.emit({type:'events_api',envelope_id:id,
    payload:{team_id,event_id:id,event:{type:'message',channel,...event}}})
  await send('other-team',message(root),'T234')
  await send('other-channel',message(root,{channel:'C234'}))
  assert.equal(f.messages.length,0)
  const edited=send('E1',{subtype:'message_changed',message:message(reply,{thread_ts:root,edited:{ts:'1729999891.900000'}})})
  assert.equal(ws.sent.length,2)
  commit()
  await edited
  assert.equal(f.messages[0].editedTs,'1729999891.900000')
  assert.equal(ws.sent.at(-1).envelope_id,'E1')
  await send('E2',{subtype:'message_deleted',deleted_ts:reply,previous_message:message(reply,{thread_ts:root})})
  assert.equal(f.messages[1].threadTs,root)
  assert.equal(f.messages[1].deleted,true)
  assert.equal(f.messages[1].text,'')
  await send('E4',message(root))
  assert.equal(ws.sent.length,4)
  assert.equal(f.client.status().error,'event_failed')
  assert.equal(f.client.status().connected,false)
  await new Promise(resolve=>setTimeout(resolve,1100))
  assert.equal(f.sockets.length,2)
  f.client.stop()
  assert.equal(f.sockets[1].closed,true)
})

test('stopping aborts in-flight pages before callbacks or writes',async t=>{
  let finish
  const f=fixture(t,()=>new Promise(resolve=>{finish=resolve}))
  const pending=f.client.poll()
  f.client.stop()
  finish(ok({messages:[message(root)]}))
  await pending
  assert.equal(f.messages.length,0)
  assert.equal(f.client.status().lastSync,null)
})

test('per-channel cutoffs and manual full reread supersede incremental checkpoints',async t=>{
  const f=fixture(t,(method,{ts,cursor})=>{
    if(method==='conversations.history') return ok({messages:[]})
    if(cursor) return ok({messages:[message(reply,{thread_ts:ts})]})
    return ok({messages:[message(ts)],response_metadata:{next_cursor:'another'}})
  },{channels:[channel,'C234'],daysByChannel:{C234:7}})
  f.client.track(channel,root)
  await f.client.poll()
  assert.equal(f.calls.find(c=>c.fields.channel==='C234').fields.oldest,secondAgo(7))
  function secondAgo(days){return (now/1000-days*86400).toFixed(6)}
  assert.ok(f.messages.every(m=>!m.manual))
  f.client.track(channel,old)
  await f.client.syncThread(channel,root)
  assert.equal(f.calls[4].fields.ts,root)
  assert.equal(f.calls[4].fields.oldest,'0.000000')
  assert.equal(f.messages.filter(m=>m.manual).length,2)
  assert.ok(f.messages.filter(m=>m.manual).every(m=>m.threadTs===root))
  await assert.rejects(f.client.syncThread('C999',old),/invalid_thread/)
})

test('redeliveries are acked without repeating a durable event after a restart',async t=>{
  const f=fixture(t,()=>ok({messages:[]}),{appToken:'app-key'})
  const event={type:'events_api',envelope_id:'first',payload:{team_id:teamId,event_id:'sample-event',event:{channel,...message(root)}}}
  f.client.start()
  await f.client.poll()
  const first=f.sockets[0]
  first.send=()=>{throw Error('lost connection')}
  await first.emit(event)
  assert.equal(f.client.status().connected,false)
  f.client.stop()
  const second=f.open()
  second.start()
  await second.poll()
  const ws=f.sockets[1]
  await ws.emit({...event,envelope_id:'second'})
  assert.deepEqual(ws.sent,[{envelope_id:'second'}])
  assert.equal(f.messages.filter(m=>m.eventId).length,1)
  await ws.emit({...event,envelope_id:'third',payload:{...event.payload,event_id:'other',event:{channel,...message(root,{subtype:'message_replied'})}}})
  assert.equal(ws.sent.length,2)
  assert.equal(f.messages.filter(m=>m.eventId).length,1)
})

test('oldest due channels are checked first when one cycle cannot process all channels',async t=>{
  const channels=Array.from({length:26},(_,i)=>'C'+String(i+100))
  const f=fixture(t,()=>ok({messages:[]}),{channels})
  await f.client.poll()
  assert.equal(f.calls.length,20)
  f.advance(61000)
  await f.client.poll()
  assert.equal(new Set(f.calls.map(c=>c.fields.channel)).size,26)
})

test('app events for another person in a shared workspace fall back to user-token polling', async t => {
  const f = fixture(t, () => ok({ messages: [] }), { appToken: 'app-key', sharedWorkspace: () => true })
  f.client.start()
  await f.client.poll()
  const socket = f.sockets[0]
  await socket.emit({ type: 'hello' })
  const emit = (id, authorizations) => socket.emit({ type: 'events_api', envelope_id: id,
    payload: { team_id: teamId, event_id: id, event: { channel, ...message(root) }, authorizations } })
  await emit('other', [{ user_id: 'U444' }])
  await emit('unknown')
  await emit('mine', [{ user_id: userId, team_id: teamId }])
  assert.deepEqual(f.messages.map(message => message.eventId), ['mine'])
  assert.equal(socket.sent.length, 3)
})
