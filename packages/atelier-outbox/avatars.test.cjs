const {test}=require('node:test')
const assert=require('node:assert/strict')
const {DatabaseSync}=require('node:sqlite')
const {createAvatars,sameName}=require('./avatars.cjs')
const {personOf}=require('./threads.cjs')

const HOUR=3600000
const png=n=>Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47]),Buffer.from('photo'+n)])
const data=n=>'data:image/png;base64,'+png(n).toString('base64')
const host='sample-team.slack.com'
const link='https://'+host+'/archives/C0SAMPLE1/p1766200000000100'
const slackItem=(patch={})=>({id:'1',projectId:'p',project:'P',taskId:'t',task:'T',service:'Slack',recipient:'Mei Chen',target:link,
  title:'Reply',context:'Hi',body:'Hello',state:'pending',createdAt:1,attachments:[],...patch})

function setup(t,routes,patch={}){
  const db=new DatabaseSync(':memory:')
  const calls=[]
  const state={now:1_800_000_000_000,closed:false}
  t.after(()=>{if(!state.closed)db.close()})
  const avatars=createAvatars({db,now:()=>state.now,isClosed:()=>state.closed,
    slackAccount:async(projectId,workspace)=>projectId==='p'&&workspace===host?{token:'slack-secret',teamId:'T1',userId:'U0ME'}:null,
    directAccount:async(projectId,service)=>projectId==='p'?{token:service+'-secret'}:null,
    fetch:async(url,init={})=>{
      const params=init.body?Object.fromEntries(new URLSearchParams(init.body)):undefined
      calls.push({url,params,auth:init.headers?.Authorization,method:init.method||'GET',redirect:init.redirect})
      const route=Object.keys(routes).filter(key=>url.startsWith(key)).sort((a,b)=>b.length-a.length)[0]
      if(!route)throw Error('Unexpected request '+url)
      const value=await routes[route](params,url)
      if(Buffer.isBuffer(value))return new Response(value)
      if(value instanceof Response)return value
      return Response.json(value)
    },...patch})
  // The background pass is finished when an answer is no longer pending.
  async function settle(items,core){
    avatars.list(items,core)
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,2))
      const result=avatars.list(items,core)
      if(!result.pending)return result
    }
    assert.fail('Avatars never settled')
  }
  return {avatars,calls,state,settle,db}
}
const users={U0MEI:{real_name:'Mei Chen',profile:{image_72:'https://avatars.slack-edge.com/mei_72.png'}},
  U0ME:{real_name:'Sample Owner',profile:{image_72:'https://avatars.slack-edge.com/me_72.png'}},
  U0OTHER:{real_name:'Someone Else',profile:{image_72:'https://avatars.slack-edge.com/other_72.png'}}}
const slackRoutes=(author='U0MEI')=>({
  'https://slack.com/api/conversations.replies':()=>({ok:true,messages:[{ts:'1766200000.000100',user:author}]}),
  'https://slack.com/api/users.info':({user})=>({ok:true,user:users[user]}),
  'https://avatars.slack-edge.com/mei_72.png':()=>png(1),
  'https://avatars.slack-edge.com/me_72.png':()=>png(2),
  'https://avatars.slack-edge.com/other_72.png':()=>png(3)
})

test('names decide who a photo may stand for; channels and addresses are nobody',()=>{
  assert.equal(personOf('Mei Chen（#sales）'),'Mei Chen')
  assert.equal(personOf('@mei'),'mei')
  for(const place of ['#sales','產品頻道','sample-org/app #7','','https://example.com',undefined,'7'])assert.equal(personOf(place),'')
  assert.ok(sameName('mei-chen','Mei Chen'))
  assert.ok(sameName('Mei','Mei Chen'))
  assert.ok(sameName('陳小美','陳小美 Mei'))
  assert.ok(!sameName('Mei Chen','Mei Lin'))
  assert.ok(!sameName('','Mei'))
})

test('the first answer is immediate and empty; the photos follow from the cache',async t=>{
  let release
  const held=new Promise(resolve=>{release=resolve})
  const routes=slackRoutes()
  const replies=routes['https://slack.com/api/conversations.replies']
  routes['https://slack.com/api/conversations.replies']=async()=>{await held;return replies()}
  const {avatars,calls,settle}=setup(t,routes)
  const items=[slackItem(),slackItem({id:'2',state:'sent',sentAt:5})]
  assert.deepEqual(avatars.list(items),{people:{},images:{},pending:true})
  release()
  const result=await settle(items)
  assert.deepEqual(result.people,{'x:1':{who:'slack:T1:U0MEI'},'x:2':{who:'slack:T1:U0MEI',me:'slack:T1:U0ME'}})
  assert.deepEqual(result.images,{'slack:T1:U0MEI':data(1),'slack:T1:U0ME':data(2)})
  const count=calls.length
  avatars.list(items)
  await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(calls.length,count)
  // Only read methods, and the image host never receives a token.
  for(const call of calls){
    assert.equal(call.redirect,'error')
    if(call.url.startsWith('https://slack.com/'))assert.match(call.url,/\/(conversations\.replies|users\.info)$/)
    else assert.equal(call.auth,undefined)
  }
  assert.equal(calls.filter(call=>call.url.includes('mei_72')).length,1)
})

test('a channel message by someone else shows no photo; the other side of a DM needs no matching name',async t=>{
  const {settle}=setup(t,slackRoutes('U0OTHER'))
  assert.deepEqual(await settle([slackItem()]),{people:{},images:{},pending:false})
  const dm=await settle([slackItem({id:'3',target:'https://'+host+'/archives/D0SAMPLE1/p1766200000000100'})])
  assert.deepEqual(dm.people,{'x:3':{who:'slack:T1:U0OTHER'}})
})

test('GitHub and Asana photos come from the linked comment and the task’s people',async t=>{
  const {settle,calls}=setup(t,{
    'https://api.github.com/repos/sample-org/app/pulls/comments/5':()=>({user:{id:11,login:'mei-chen',avatar_url:'https://avatars.githubusercontent.com/u/11?v=4'}}),
    'https://api.github.com/user':()=>({id:12,login:'owner',avatar_url:'https://avatars.githubusercontent.com/u/12?v=4'}),
    'https://avatars.githubusercontent.com/u/11':()=>png(4),
    'https://avatars.githubusercontent.com/u/12':()=>png(5),
    'https://app.asana.com/api/1.0/tasks/3':()=>({data:{followers:[{gid:'21',name:'Mei Chen',photo:{image_60x60:'https://images.example.com/21.png'}},
      {gid:'22',name:'Sam Wu',photo:null}],assignee:{gid:'21',name:'Mei Chen',photo:{image_60x60:'https://images.example.com/21.png'}},created_by:null}}),
    'https://images.example.com/21.png':()=>png(6)
  })
  const github=slackItem({service:'GitHub',target:'https://github.com/sample-org/app/pull/7#discussion_r5'})
  const asana={service:'Asana',target:'https://app.asana.com/0/1/3'}
  const core=[{id:'c1',action:'github.comment',target:'https://github.com/sample-org/app/pull/7',projectId:'p',project:'P',task:'T',taskId:'t',
    body:'Done',state:'sent',createdAt:1,sentAt:2}]
  const result=await settle([github,slackItem({id:'2',...asana}),slackItem({id:'3',...asana,recipient:'Sam Wu'})],core)
  assert.deepEqual(result.people,{'x:1':{who:'github:11'},'x:2':{who:'asana:21'},'c:c1':{me:'github:12'}})
  assert.deepEqual(Object.values(result.images).sort(),[data(4),data(5),data(6)].sort())
  assert.ok(calls.every(call=>call.method==='GET'))
  assert.ok(calls.some(call=>call.url==='https://avatars.githubusercontent.com/u/11?v=4&s=72'))
})

test('an old photo stays while it refreshes, and stays when the refresh fails',async t=>{
  const routes=slackRoutes()
  const {avatars,settle,state,calls}=setup(t,routes)
  const items=[slackItem()]
  await settle(items)
  state.now+=25*HOUR
  routes['https://avatars.slack-edge.com/mei_72.png']=()=>png(9)
  const stale=avatars.list(items)
  assert.equal(stale.pending,true)
  assert.equal(stale.images['slack:T1:U0MEI'],data(1))
  assert.equal((await settle(items)).images['slack:T1:U0MEI'],data(9))
  state.now+=25*HOUR
  routes['https://slack.com/api/conversations.replies']=()=>({ok:false,error:'ratelimited'})
  assert.equal((await settle(items)).images['slack:T1:U0MEI'],data(9))
  // A failure waits an hour before the next attempt.
  const count=calls.length
  state.now+=HOUR/2
  assert.equal(avatars.list(items).pending,false)
  state.now+=HOUR
  assert.equal(avatars.list(items).pending,true)
  await settle(items)
  assert.ok(calls.length>count)
})

test('without permission, a connection or a real image the initial stays; a new connection looks again',async t=>{
  const routes=slackRoutes()
  routes['https://slack.com/api/users.info']=()=>({ok:false,error:'missing_scope'})
  routes['https://slack.com/api/users.profile.get']=()=>({ok:false,error:'missing_scope'})
  const {avatars,settle,db}=setup(t,routes)
  const items=[slackItem(),slackItem({id:'2',projectId:'unconnected'}),slackItem({id:'3',service:'Google Slides',target:'https://docs.google.com/presentation/d/x/edit'})]
  assert.deepEqual(await settle(items),{people:{},images:{},pending:false})
  routes['https://slack.com/api/users.profile.get']=()=>({ok:true,profile:{real_name:'Mei Chen',image_72:'https://avatars.slack-edge.com/mei_72.png'}})
  avatars.reset('p')
  assert.equal(avatars.list(items).pending,true)
  assert.equal((await settle(items)).images['slack:T1:U0MEI'],data(1))
  db.exec('DELETE FROM outbox_avatars')
  avatars.reset('p')
  routes['https://avatars.slack-edge.com/mei_72.png']=()=>new Response('<svg onload="x"/>',{headers:{'content-type':'image/png'}})
  assert.deepEqual((await settle(items)).images,{})
})

test('photo addresses stay on public https hosts, within the size limit',async t=>{
  const seen=[]
  for(const url of ['http://avatars.slack-edge.com/a.png','https://127.0.0.1/a.png','https://localhost/a.png','https://host.internal/a.png','https://avatars.slack-edge.com:8443/a.png']){
    const {settle,calls}=setup(t,{...slackRoutes(),'https://slack.com/api/users.info':()=>({ok:true,user:{real_name:'Mei Chen',profile:{image_72:url}}})})
    assert.deepEqual((await settle([slackItem()])).images,{})
    seen.push(...calls.filter(call=>!call.url.startsWith('https://slack.com/')))
  }
  assert.deepEqual(seen,[])
  const big=setup(t,{...slackRoutes(),'https://avatars.slack-edge.com/mei_72.png':()=>Buffer.concat([png(1),Buffer.alloc(300*1024)])})
  assert.deepEqual((await big.settle([slackItem()])).images,{})
})

test('a store closed during a lookup is left alone',async t=>{
  let release
  const held=new Promise(resolve=>{release=resolve})
  const routes={...slackRoutes(),'https://slack.com/api/conversations.replies':async()=>{await held;return {ok:true,messages:[]}}}
  const {avatars,state,db}=setup(t,routes)
  avatars.list([slackItem()])
  state.closed=true
  db.close()
  release()
  await new Promise(resolve=>setTimeout(resolve,20))
})
