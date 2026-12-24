'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {DatabaseSync} = require('node:sqlite')
const {setImmediate:turn} = require('node:timers/promises')

const target = 'https://github.com/harbor/ship/pull/6#discussion_r7'
const proof = {packageId:'atelier-github-pr',key:'github:41:review_comment:9',target}
const api = 'https://api.github.com'
const shared = {id:'atelier-github-pr',name:'GitHub'}
// The host with one connection (user 41, token rotates) and two vault items (users 41 and 52).
function host(t,{grants = ['grant'],caller} = {}) {
  const commands = {}, clean = [], calls = [], released = []
  const users = {'gho-1':41,'gho-2':41,'pat-mei':41,'pat-kai':52}
  const state = {token:'gho-1',link:'github',person:false,after(){},users,
    items:{grant:{sharedBy:shared},mei:{value:'pat-mei',sharedBy:null},kai:{value:'pat-kai',sharedBy:null}}}
  const known = id => id === 'grant' ? grants.includes('grant') && state.link && state.items.grant : state.items[id]
  const origin = {task:'Reply',taskId:'task',project:'Harbor',projectId:'harbor',conversationId:'chat',recordId:'turn',intakeProposal:proof}
  const missing = code => Object.assign(Error('請重新選擇保管庫項目。'),{code})
  const db = new DatabaseSync(':memory:')
  const ctx = {
    id:'atelier-outbox',features:{register(){}},timeZone:()=>'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:class extends Error{constructor(m,code){super(m);this.code=code}},register:(k,f)=>{commands[k]=f}},
    workspace:{
      openStore:()=>db,fromOwnView:()=>state.person,currentTask:()=>caller ?? origin,verify(){},resume:async()=>assert.fail('Direct replies wake no agent'),
      intake:{projects:()=>[{id:'harbor',name:'Harbor'},{id:'studio',name:'Studio'}],current:q=>q.key===proof.key && q.target===proof.target,tracked:()=>false},
      secrets:{read:async()=>null,remove(){},write:async()=>assert.fail()},
      credentials:{
        describe:id=>known(id)?{id,name:id,scope:'global',projectId:null,projectName:null,available:true,sharedBy:known(id).sharedBy}:null,
        list:()=>Object.keys(state.items).filter(known).map(id=>ctx.workspace.credentials.describe(id)),
        read:async id=>{if(id==='grant')assert.fail('A connection’s item is never read');if(!known(id))throw missing(state.code ?? 'credential_not_granted');return known(id).value},
        release:id=>released.push(id)
      },
      oauth:{
        connection:id=>id==='grant'&&known(id)?{id,provider:state.link,account:'mei',scopes:[],status:'connected',missingScopes:[],installUrl:null}:null,
        accessToken:async (id,options)=>{
          if(id!=='grant'||!known(id))throw missing('oauth_not_connected')
          // A refresh ends the old token, so only the one GitHub refused is renewed.
          if(options){assert.equal(options.fresh,true);assert.ok(options.rejected);if(options.rejected===state.token){state.token='gho-2';state.renewed=(state.renewed??0)+1}}
          return {token:state.token,provider:state.link,account:'mei',scopes:[],expiresAt:0}
        }
      }
    }
  }
  const real = globalThis.fetch
  globalThis.fetch = async (url,init) => {
    const token = init.headers.Authorization.slice(7), path = url.slice(api.length)
    assert.ok(url.startsWith(api+'/') && init.redirect === 'manual')
    calls.push([init.method,path,token])
    const refusal = state.refuse?.(init.method,path,token)
    if (refusal) return {ok:false,status:refusal,json:async()=>({message:'refused'})}
    const parent = {id:7,pull_request_url:api+'/repos/harbor/ship/pulls/6'}
    const json = path === '/graphql' ? {data:{repository:{nameWithOwner:'harbor/ship',mentionableUsers:{nodes:[{login:'kai'}]}}}}
      : path === '/user' ? {id:state.users[token],login:'any'} : init.method === 'POST' ? {id:8}
      : path.endsWith('/8') ? {...parent,id:8,in_reply_to_id:7,body:state.sentBody || 'Fixed.'} : path.endsWith('/6') ? {number:6} : parent
    const response = {ok:true,status:200,json:async()=>json}
    state.after(init.method,path)
    return response
  }
  t.after(()=>{globalThis.fetch=real;clean.reverse().forEach(f=>f())})
  require('./index.cjs').activate(ctx)
  const call = async (name,input) => {
    state.person = !name.startsWith('agent.')
    try { return await commands['atelier-outbox.'+name](input) } finally { state.person = false }
  }
  const propose = (extra) => call('agent.propose',{key:proof.key,service:'GitHub',mode:'direct',recipient:'kai',title:'Reply',target,context:'',body:'Fixed.',...extra})
  const send = item => call('decide',{action:'send',items:[item]})
  const settled = async () => { for (let i=0;i<40;i++) await turn(); return (await call('list')).items[0] }
  return {state,calls,released,call,propose,send,settled,db}
}
const posts = calls => calls.filter(([method])=>method==='POST')

test('a reply to a received comment connects the shared account, checks it before the write and posts once',async t=>{
  const h = host(t)
  await h.send(await h.propose())
  const item = await h.settled()
  assert.equal(item.state,'sent')
  assert.equal(item.receipt,'https://github.com/harbor/ship/pull/6#discussion_r8')
  assert.deepEqual(posts(h.calls),[['POST','/repos/harbor/ship/pulls/6/comments/7/replies','gho-1']])
  assert.deepEqual(h.calls[h.calls.findIndex(([m])=>m==='POST')-1],['GET','/user','gho-1'])
  const {connections} = await h.call('connections')
  assert.deepEqual(connections.map(c=>[c.projectId,c.service,c.account]),[['harbor','GitHub','mei']])
  assert.doesNotMatch(JSON.stringify(h.db.prepare('SELECT * FROM outbox_accounts').all()),/gho-/)
})

test('a token that rotates between the approval and the write keeps the approval, and the newest token writes',async t=>{
  const h = host(t), item = await h.propose()
  await h.call('decide',{action:'schedule',sendAt:Date.now()+60_000,items:[item]})
  h.state.token = 'gho-2'
  const scheduled = (await h.call('list')).items[0]
  // Rotates once more while the account is being checked.
  let once = 1
  h.state.after = (method,path) => { if (path.endsWith('/comments/7') && once) { once = 0; h.state.token = 'gho-1' } }
  await h.send(scheduled)
  assert.equal((await h.settled()).state,'sent')
  assert.deepEqual(posts(h.calls).map(c=>c[2]),['gho-1'])
})

for (const [name,change] of Object.entries({
  'the token now belongs to another user':h=>{h.state.users[h.state.token]=52},
  'the connection is removed':h=>{h.state.link=null},
  'the person picks another item':h=>h.call('connect',{projectId:'harbor',service:'GitHub',credential:'mei'}),
  'the person disconnects':h=>h.call('connect',{projectId:'harbor',service:'GitHub',credential:null}),
})) test('nothing is written when '+name+' after the approval',async t=>{
  const h = host(t), item = await h.propose()
  // Changes after the last read before the write.
  h.state.after = (method,path) => { if (path.endsWith('/comments/7')) void change(h) }
  await h.send(item)
  assert.equal((await h.settled()).state,'attention')
  assert.deepEqual(posts(h.calls),[])
})

test('a project connected to another GitHub user refuses the reply and names where to fix it',async t=>{
  const h = host(t), item = await h.propose()
  await h.call('connect',{projectId:'harbor',service:'GitHub',credential:'kai'})
  await assert.rejects(h.send(item),e=>e.code==='account_missing' && /不是收到留言的帳號/.test(e.message))
  await h.call('connect',{projectId:'harbor',service:'GitHub',credential:'mei'})
  await h.send(item)
  assert.equal((await h.settled()).state,'sent')
  assert.deepEqual(posts(h.calls).map(c=>c[2]),['pat-mei'])
})

test('without a shared account that received the comment the reply asks for one',async t=>{
  const none = host(t,{grants:[]}), item = await none.propose()
  await assert.rejects(none.send(item),e=>e.code==='account_missing' && /找不到收到這則留言/.test(e.message))
  assert.deepEqual(none.calls,[])
})

test('a removed connection is replaced by a shared item of the same user',async t=>{
  const h = host(t), item = await h.propose()
  await h.call('connect',{projectId:'harbor',service:'GitHub',credential:'grant'})
  h.state.link = null
  await assert.rejects(h.send(item),{code:'account_missing'})
  h.state.items.mei.sharedBy = shared
  await h.send(item)
  assert.equal((await h.settled()).state,'sent')
  assert.deepEqual(posts(h.calls).map(c=>c[2]),['pat-mei'])
})

test('an intake reply keeps the received comment, service and direct delivery',async t=>{
  const h = host(t)
  for (const change of [{service:'Portal'},{mode:'agent'},{key:'github:41:comment:1'},{target:'https://github.com/harbor/ship/pull/6'}])
    await assert.rejects(h.propose(change),/原 GitHub 留言/)
  assert.equal((await h.propose()).bound,true)
})

test('shared accounts are offered for any project; a failed choice keeps the share and a connection fits only GitHub',async t=>{
  const h = host(t)
  assert.deepEqual((await h.call('connections')).github.map(i=>[i.id,i.account]),[['grant','mei']])
  await assert.rejects(h.call('connect',{projectId:'studio',service:'Asana',credential:'grant'}),/保管庫裡的權杖/)
  h.state.link = 'google'
  await assert.rejects(h.call('connect',{projectId:'studio',service:'GitHub',credential:'grant'}),/不能用來送出/)
  assert.deepEqual(h.released,[])
  h.state.link = 'github'
  await h.call('connect',{projectId:'studio',service:'GitHub',credential:'grant'})
  assert.equal((await h.call('connections')).connections[0].account,'mei')
})

test('disconnecting, replacing or reconnecting never gives up an account the GitHub package shared',async t=>{
  const h = host(t)
  const connect = credential => h.call('connect',{projectId:'harbor',service:'GitHub',credential})
  await connect('grant')
  await connect('mei')
  await connect('grant')
  assert.deepEqual(h.released,['mei'])
  await connect(null)
  assert.deepEqual(h.released,['mei'])
  assert.deepEqual((await h.call('connections')).github.map(i=>i.id),['grant'])
})

test('a deleted vault item or a revoked token asks for an account',async t=>{
  for (const lose of [h=>{h.state.items.mei=undefined;h.state.code='credential_not_found'},h=>{h.state.refuse=(m,path,token)=>token==='pat-mei'&&401}]) {
    const h = host(t,{grants:[]}), item = await h.propose()
    await h.call('connect',{projectId:'harbor',service:'GitHub',credential:'mei'})
    lose(h)
    await assert.rejects(h.send(item),{code:'account_missing'})
    assert.deepEqual(posts(h.calls),[])
  }
})

test('a renamed repository is not written to; the reason is shown and the token follows no redirect',async t=>{
  const h = host(t), item = await h.propose()
  h.state.refuse = (method,path) => path.startsWith('/repos/') && 301
  await h.send(item)
  const {state,reason} = await h.settled()
  assert.equal(state,'attention')
  assert.match(reason,/儲存庫已改名或移轉/)
  assert.deepEqual(posts(h.calls),[])
  assert.equal(h.calls.filter(([,path])=>path.startsWith('/repos/')).length,1)
})

test('a redirect after the write does not claim that nothing was sent',async t=>{
  const h = host(t), item = await h.propose()
  h.state.refuse = (method,path) => method === 'GET' && path.endsWith('/comments/8') && 301
  await h.send(item)
  const {state,reason} = await h.settled()
  assert.deepEqual([state,reason],['attention','無法確認送達，請先查看原討論串。'])
  assert.equal(posts(h.calls).length,1)
  // GitHub does not carry out a write it redirects.
  const moved = host(t), other = await moved.propose()
  moved.state.refuse = method => method === 'POST' && 307
  await moved.send(other)
  assert.match((await moved.settled()).reason,/沒有送出/)
})

test('a refused connection token is replaced once, wherever GitHub refuses it, and the message goes out once',async t=>{
  const accepted = {
    'on the first check':()=>true,
    'after the approval':(m,path)=>path.startsWith('/repos/'),
    'at the write':m=>m==='POST',
    'on the read-back':(m,path)=>path.endsWith('/comments/8'),
  }
  for (const [name,ended] of Object.entries(accepted)) {
    const h = host(t), item = await h.propose()
    let over = false
    h.state.refuse = (method,path,token) => token === 'gho-1' && (over ||= ended(method,path)) && 401
    await h.send(item)
    assert.equal((await h.settled()).state,'sent',name)
    assert.equal(h.state.renewed,1,name)
    assert.equal(posts(h.calls).filter(c=>c[2]===(name==='on the read-back'?'gho-1':'gho-2')).length,1,name)
  }
})

test('two replies sharing a connection renew its refused token once',async t=>{
  const h = host(t)
  h.state.refuse = (method,path,token) => token === 'gho-1' && 401
  const connect = projectId => h.call('connect',{projectId,service:'GitHub',credential:'grant'})
  await Promise.all([connect('harbor'),connect('studio')])
  assert.equal(h.state.renewed,1)
  assert.equal((await h.call('connections')).connections.length,2)
})

test('autocomplete uses the receiving GitHub grant without adopting it before approval',async t=>{
  const h = host(t)
  const draft = await h.propose()
  const input = {origin:'outbox',id:draft.id,revision:draft.revision,query:'ka',projectId:'studio',target:'https://github.com/elsewhere/app/pull/2'}
  const {people:[person]} = await h.call('mentions',input)
  assert.equal(person.label,'@kai')
  assert.deepEqual(posts(h.calls),[['POST','/graphql','gho-1']])
  assert.deepEqual((await h.call('connections')).connections,[])
  h.state.sentBody = 'Fixed. @kai'
  const saved = await h.call('save',{...input,body:h.state.sentBody,mentions:[{...person,start:7,end:11}]})
  await assert.rejects(h.call('mentions',input),/已變更/)
  assert.equal((await h.call('list')).items[0].mentions[0].id,'kai')
  await h.send(saved)
  assert.equal((await h.settled()).state,'sent')
  assert.deepEqual(posts(h.calls).slice(1),[['POST','/repos/harbor/ship/pulls/6/comments/7/replies','gho-1']])
})
