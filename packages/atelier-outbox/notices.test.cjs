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
  assert.deepEqual(posts[0],{memberId:'member_admin', kind:'approval', key:posts[0].key,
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
  const observe = reviewNotices(workspace)
  const old = { id:'old',createdAt:2000,project:'Harbor',packageId:'atelier-slack-triage',
    request:{operation:'chat.postMessage',body:{text:'Open at noon.',metadata:'private'}} }
  await observe([old])
  const fresh = {...old,id:'new',createdAt:++now}
  await Promise.all([observe([old,fresh]),observe([fresh])])
  await reviewNotices(workspace)([old,fresh])
  await reviewNotices({...workspace,notifications:undefined})([fresh])
  assert.equal(posts.length,1)
  assert.equal(posts[0].kind,'operation')
  assert.equal(posts[0].body,'Open at noon.')
  assert.deepEqual(posts[0].target.params,{packageId:fresh.packageId,requestId:'new'})
  assert.doesNotMatch(JSON.stringify([...stored]),/private|Open at noon/)
})
