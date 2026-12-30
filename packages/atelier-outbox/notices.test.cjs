'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createQueue } = require('./queue.cjs')
const { createAccounts } = require('./accounts.cjs')
const { reconnect } = require('./reconnect.cjs')
const origin = { task:'Edit',taskId:'task',project:'Linden',projectId:'project',conversationId:'chat' }
const proposal = { key:'case-4',title:'Hours',body:'Open at noon.',service:'Desk',target:'case 4',recipient:'Kai' }

test('new approvals only, stable across replays, restart, and another host', async t => {
  const db = new DatabaseSync(':memory:')
  const second = new DatabaseSync(':memory:')
  t.after(() => { db.close(); second.close() })
  const old = createQueue({db})
  old.propose(origin,proposal)
  const posts = [], notifications = {post:notice => posts.push(notice)}
  const queue = createQueue({db,notifications})
  queue.propose(origin,proposal)
  queue.list()
  await queue.tick()
  assert.equal(posts.length,0)

  const draft = {...proposal,key:'case-5',target:'case 5'}
  const created = queue.propose(origin,draft)
  queue.propose(origin,draft)
  queue.propose(origin,{...draft,body:'Updated time.'})
  createQueue({db,notifications}).propose(origin,{...draft,body:'Updated time.'})
  assert.equal(posts.length,1)
  assert.deepEqual(posts[0],{memberId:'member_admin', kind:'approval', key:posts[0].key, awaits:true,
    title:'Desk · 傳給 Kai 的草稿待核准',body:draft.body,
    target:{kind:'view',viewId:'atelier-outbox.panel',params:{draftId:created.id}}})
  createQueue({db:second,notifications}).propose(origin,draft)
  assert.equal(posts[1].key,posts[0].key)

  const {id, token} = queue.feedback({id:created.id,revision:2,feedback:'Shorter'})
  queue.revise(origin,{id,token,body:'Noon.'})
  assert.equal(posts.length,3)
  assert.notEqual(posts[2].key,posts[0].key)
  assert.equal(posts[2].body,'Noon.')
})

test('rate limit uses the existing tick and drops a handled draft', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let at = 100
  const attempts = []
  const queue = createQueue({db,now:()=>at,notifications:{post(notice) {
    attempts.push(notice)
    throw Object.assign(new Error(),{code:'rate_limited'})
  }}})
  const draft = queue.propose(origin,proposal)
  at += 59999
  await queue.tick()
  assert.equal(attempts.length,1)
  at++
  await queue.tick()
  assert.deepEqual(attempts,[attempts[0],attempts[0]])
  queue.dismiss(draft)
  at += 60000
  await queue.tick()
  assert.equal(attempts.length,2)
})

test('only a connected account losing its grant needs sign-in, once across projects and restart', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const records = new Map(), posts = []
  const secrets = {read:k=>records.get(k),write:(k,v)=>records.set(k,v),remove:k=>records.delete(k)}
  const workspace = {secrets,notifications:{post:notice=>posts.push(notice)}}
  let code = 'oauth_reauth'
  const oauth = { async accessToken(){
    if (code) throw Object.assign(new Error(),{code})
    return {token:'private-sample'}
  }}
  const start = () => createAccounts({db,secrets,oauth,notices:reconnect({workspace},'atelier-outbox.panel')})
  const account = {oauth:'github',credential:'fictional-grant',userId:'19'}
  const accounts = start()
  for (const name of ['first','second']) db.prepare('INSERT INTO outbox_accounts VALUES(?,?)').run(name,JSON.stringify({...account,id:name}))
  await assert.rejects(accounts.read('first'))
  code = null
  await accounts.read('first')
  code = 'oauth_offline'
  await assert.rejects(accounts.read('first'))
  assert.equal(posts.length,0)
  code = 'oauth_reauth'
  await assert.rejects(accounts.read('first'))
  await assert.rejects(start().read('second'))
  assert.equal(posts.length,1)
  assert.equal(posts[0].kind,'reconnect')
  assert.deepEqual(posts[0].target,{kind:'view',viewId:'atelier-outbox.panel',params:{connectionId:accounts.connectionId(account)}})
  assert.doesNotMatch(JSON.stringify(posts),/private-sample|fictional-grant/)
})

test('workspace posts only for its own proposals and leaves task approval forms to core',async t=>{
  const calls = {}, dispose = [], posts = []
  const workspace = {
    openStore:()=>new DatabaseSync(':memory:'), fromOwnView:()=>true, currentTask:()=>origin,
    notifications:{post:v=>posts.push(v)},
    taskOutbox:{
      draft:()=>({id:'invite',state:'pending'}),
      list:()=>[{...origin,id:'core',revision:'initial',action:'github.comment',state:'pending',
        target:'https://github.com/paper-sample/notebook/pull/1',body:'Ready.'}]
    }
  }
  require('./index.cjs').activate({id:'atelier-outbox',workspace,timeZone:()=> 'UTC',
    features:{register(){}},onDispose:f=>dispose.push(f),
    commands:{ValidationError:Error,register:(k,f)=>calls[k]=f}})
  t.after(()=>dispose.reverse().forEach(f=>f()))
  const propose = calls['atelier-outbox.agent.propose']
  await propose({action:'calendar.invite',title:'Meet'})
  await calls['atelier-outbox.count']()
  await calls['atelier-outbox.list']()
  assert.deepEqual(posts,[])
  const local = await propose(proposal)
  await propose(proposal)
  assert.deepEqual(posts.map(p=>p.target.params),[{draftId:local.id}])
})

test('badge and queue see one new service approval, ignoring history, unrelated fields and replays', async t => {
  let now = 3000
  t.mock.method(Date, 'now', () => now)
  const posts = [], stored = new Map()
  const workspace = {
    notifications:{post:item=>posts.push(item)},
    secrets:{read:key=>stored.get(key),write:(key,value)=>stored.set(key,value)}
  }
  const { reviewNotices } = require('./service-notices.cjs')
  const { observe } = reviewNotices(workspace)
  const old = { id:'old',createdAt:2000,project:'Harbor',packageId:'atelier-slack-triage',
    request:{operation:'chat.postMessage',body:{text:'Open at noon.',metadata:'private'}} }
  await observe([old])
  const fresh = {...old,id:'new',createdAt:++now}
  await Promise.all([observe([old,fresh]),observe([fresh])])
  await reviewNotices(workspace).observe([old,fresh])
  await reviewNotices({...workspace,notifications:undefined}).observe([fresh])
  assert.equal(posts.length,1)
  assert.equal(posts[0].kind,'operation')
  assert.equal(posts[0].awaits,true)
  assert.equal(posts[0].body,'Open at noon.')
  assert.deepEqual(posts[0].target.params,{packageId:fresh.packageId,requestId:'new'})
  assert.doesNotMatch(JSON.stringify([...stored]),/private|Open at noon/)
})

test('draft retry survives restart with the original key and shares a record with service approvals', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let at = 1000, limited = true, reads = 0
  const stored = new Map(), attempts = []
  const secrets = {
    async read(key) { reads++; return structuredClone(stored.get(key)) },
    async write(key, value) {
      await new Promise(resolve => setImmediate(resolve))
      stored.set(key, structuredClone(value))
    }
  }
  const start = () => createQueue({db,secrets,now:()=>at,notifications:{post(notice) {
    attempts.push(notice)
    if (limited && notice.kind === 'approval') throw Object.assign(new Error(),{code:'rate_limited'})
  }}})
  const queue = start()
  const draft = queue.propose(origin, proposal)
  await queue.reviews.flush()
  const record = 'inbox-service-approvals-v1'
  assert.deepEqual([...stored.keys()],[record])
  assert.deepEqual(stored.get(record).drafts,{[draft.id]:{revision:1,due:61000}})
  assert.doesNotMatch(JSON.stringify([...stored]),/Open at noon|case-4|Kai/)

  const reopened = start()
  const old = {id:'before',createdAt:100,project:'Linden',packageId:'atelier-slack-triage',
    request:{operation:'chat.postMessage',body:{text:'Hours'}}}
  await reopened.reviews.observe([old])
  at++
  const fresh = {...old,id:'after',createdAt:at}
  const read = reopened.reviews.observe([fresh])
  const dismissed = reopened.propose(origin,{...proposal,key:'case-5'})
  const replaced = reopened.propose(origin,{...proposal,key:'case-6'})
  const duplicate = reopened.reviews.observe([fresh])
  await Promise.all([read,duplicate,reopened.reviews.flush()])
  assert.equal(attempts.filter(p=>p.kind==='operation').length,1)
  assert.equal(stored.get(record).since,1000)
  assert.equal(Object.keys(stored.get(record).drafts).length,3)
  reopened.dismiss(dismissed)
  reopened.save({...replaced,body:'Later.'})

  const retry = start()
  at = 60999
  await retry.tick()
  const initialReads = reads
  await retry.tick()
  assert.equal(reads,initialReads)
  assert.equal(attempts.length,4)
  at = 61000
  await retry.tick()
  assert.deepEqual(attempts.at(-1),attempts[0])
  assert.equal(stored.get(record).drafts[draft.id].due,121000)
  limited = false
  at = 121000
  const resumed = start()
  await Promise.all([resumed.tick(),resumed.tick(),resumed.reviews.observe([fresh])])
  assert.deepEqual(attempts.slice(4),[attempts[0],attempts[0]])
  assert.deepEqual(stored.get(record).drafts,{})
  assert.deepEqual(stored.get(record).seen,{'atelier-slack-triage:after':1001})
  await start().tick()
  assert.equal(attempts.length,6)
})

test('a failed private record read or write cannot block a proposal or erase service history', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const legacy = {since:12,seen:{'atelier-slack-triage:old':32}}
  let reads = 0, writes = 0, saved
  const secrets = {
    async read() { if (!reads++) throw new Error('unavailable'); return structuredClone(legacy) },
    async write(key,value) { if (!writes++) throw new Error('unavailable'); saved = value }
  }
  const queue = createQueue({db,secrets,now:()=>100,notifications:{post() {
    throw Object.assign(new Error(),{code:'rate_limited'})
  }}})
  const draft = queue.propose(origin,proposal)
  await queue.reviews.flush()
  await queue.tick()
  await queue.tick()
  assert.deepEqual(saved,{...legacy,drafts:{[draft.id]:{revision:1,due:60100}}})
})

test('an already running coordinator preserves reviews and deferrals written by the next host', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let record, at = 100
  const secrets = {
    read:()=>structuredClone(record),
    write:(key,value)=>{ record = structuredClone(value) }
  }
  const start = () => createQueue({db,secrets,now:()=>at,notifications:{post(notice) {
    if (notice.kind === 'approval') throw Object.assign(new Error(),{code:'rate_limited'})
  }}})
  const first = start(), second = start()
  await first.tick()
  await second.reviews.observe([])
  const other = second.propose(origin,proposal)
  await second.reviews.flush()
  at++
  const mine = first.propose(origin,{...proposal,key:'case-8'})
  await first.reviews.flush()
  await second.reviews.observe([{id:'op',createdAt:at,project:'Linden',packageId:'atelier-slack-triage',
    request:{operation:'chat.postMessage',body:{text:'Hours'}}}])
  assert.deepEqual(record.drafts,{[mine.id]:{revision:1,due:60101},[other.id]:{revision:1,due:60100}})
  assert.deepEqual(record.seen,{'atelier-slack-triage:op':101})
})

test('a draft notice settles once the draft is decided, replaced or dismissed, and not before', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const posts = [], settled = []
  let refuse = false
  const notifications = {post:notice=>posts.push(notice),settle(input) {
    if (refuse) throw Object.assign(new Error(),{code:'admin_only'})
    settled.push(input)
  }}
  const queue = createQueue({db,notifications,now:()=>1000})
  const notice = index => ({memberId:'member_admin',kind:'approval',key:posts[index].key})
  const make = key => queue.propose(origin,{...proposal,key,target:key})

  // Reading, editing and the task's own rewrite leave the same draft waiting.
  let draft = queue.save({...make('a'),body:'Edited.'})
  draft = queue.propose(origin,{...proposal,key:'a',target:'a',body:'Rewritten.'})
  assert.equal(draft.notice,undefined)
  assert.equal(queue.list().items[0].notice,undefined)
  const {token} = queue.feedback({...draft,feedback:'Shorter'})
  assert.deepEqual(settled,[])
  // The requested rewrite posts its own notice and ends the first one.
  draft = queue.revise(origin,{id:draft.id,token,body:'Noon.'})
  assert.equal(draft.notice,undefined)
  assert.equal(posts.length,2)
  assert.deepEqual(settled,[notice(0)])
  draft = queue.save({...draft,body:'Noon!'})
  queue.decide({items:[draft],action:'schedule',sendAt:9000})
  assert.deepEqual(settled,[notice(0),notice(1)])

  // Refused in a member's call, settled by the next delivery check.
  refuse = true
  queue.dismiss(make('b'))
  assert.equal(settled.length,2)
  refuse = false
  await queue.tick()
  await queue.tick()
  assert.deepEqual(settled.slice(2),[notice(2)])

  // A failed decision changes nothing.
  const waiting = make('c')
  assert.throws(() => queue.decide({items:[waiting,{id:waiting.id,revision:9}],action:'send'}))
  assert.equal(settled.length,3)
  createQueue({db,notifications:{post(){}}}).dismiss(waiting)
})

test('a service operation settles when decided, or once it has expired unread', async t => {
  let now = 1000, refuse = false
  t.mock.method(Date,'now',() => now)
  const settled = [], stored = new Map()
  const workspace = {
    notifications:{post(){},settle(input) { if (refuse) throw new Error(); settled.push(input.kind+' '+input.key) }},
    secrets:{read:key=>stored.get(key),write:(key,value)=>stored.set(key,value)}
  }
  const { observe } = require('./service-notices.cjs').reviewNotices(workspace)
  const row = {id:'op',createdAt:++now,project:'Harbor',packageId:'atelier-slack-triage',request:{operation:'chat.postMessage',body:{text:'Hours'}}}
  await observe([])
  now++
  await observe([{...row,createdAt:now}])
  // The provider is still starting after a restart.
  await observe([])
  assert.deepEqual(settled,[])
  now += 86400000
  refuse = true
  await observe([])
  refuse = false
  await observe([])
  await observe([])
  assert.deepEqual(settled,['operation atelier-slack-triage:op'])
  assert.deepEqual(stored.get('inbox-service-approvals-v1').seen,{})

  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  createQueue({db,...workspace}).reviewed('atelier-slack-triage:next')
  assert.equal(settled.at(-1),'operation atelier-slack-triage:next')
})
