'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {DatabaseSync} = require('node:sqlite')
const {createAccounts} = require('./accounts.cjs')
const {createDirect} = require('./direct.cjs')
const providers = new Map()
require('./index.cjs').activate({ features:{register:(key, provider) => providers.set(key,provider.execute)} })

const item = {
  id:'draft-one', revision:1, projectId:'notes', project:'Paper Notes', mode:'direct',
  service:'GitHub', target:'https://github.com/code/project/pull/6', body:'Ready <tag> & done'
}
const pr = 'https://api.github.com/repos/code/project'
const api = 'https://app.asana.com/api/1.0'
const place = { projectId:item.projectId, service:item.service, credential:'vault-one' }
const savedName = 'github.' + require('node:crypto').createHash('sha256').update(item.projectId).digest('hex')
function fixture(responses) {
  const secrets = new Map(), vault = {'vault-one':'dummy','vault-two':'other'}
  const calls = [], released = []
  let paused = () => {}
  const db = new DatabaseSync(':memory:')
  const accounts = createAccounts({db,
    secrets:{read:async k=>secrets.get(k),write:async()=>assert.fail('Values stay in the vault'),remove:k=>{secrets.delete(k)}},
    credentials:{
      describe:k=>vault[k] ? {id:k,name:k} : null,
      read:async k=>{if(!vault[k])throw Object.assign(Error('請重新選擇保管庫項目。'),{code:'credential_not_granted'});return vault[k]},
      release:k=>released.push(k)
    }
  })
  const direct = createDirect({
    github:providers.get('github-outbox'), asana:providers.get('asana-outbox'), accounts,
    fetch:async (url,init)=>{
      assert.equal(init.redirect,'manual')
      calls.push([url,init.method,init.body && JSON.parse(init.body),init.headers.Authorization])
      const json=responses.shift()
      paused()
      if (json instanceof Error) throw json
      return {ok:!!json,json:async()=>json}
    }
  })
  return {direct,accounts,secrets,vault,released,db,calls,during:fn=>{paused=fn}}
}
async function approve(direct,draft) {
  await direct.connect({...place,projectId:draft.projectId,service:draft.service})
  const [ref] = await direct.bind([draft])
  return {...draft,...ref}
}

test('GitHub checks PR, posts a single comment and reads the resulting ID',async()=>{
  const {direct,calls}=fixture([{number:6},{id:12},{id:12,issue_url:pr+'/issues/6',body:item.body}])
  const result=await direct.dispatch(await approve(direct,item))
  assert.equal(result.receipt,item.target+'#issuecomment-12')
  assert.deepEqual(calls,[
    [pr+'/pulls/6','GET',undefined,'Bearer dummy'],
    [pr+'/issues/6/comments','POST',{body:item.body},'Bearer dummy'],
    [pr+'/issues/comments/12','GET',undefined,'Bearer dummy']
  ])
})

test('GitHub review replies match the parent and cannot be confirmed by different text',async()=>{
  const parent={id:7,pull_request_url:pr+'/pulls/6'}
  const {direct,calls}=fixture([parent,{id:8},parent,{...parent,id:8,in_reply_to_id:7,body:'changed'}])
  const ready=await approve(direct,{...item,target:item.target+'#discussion_r7'})
  await assert.rejects(direct.dispatch(ready))
  assert.deepEqual(calls.filter(c=>c[1]==='POST'),[[pr+'/pulls/6/comments/7/replies','POST',{body:item.body},'Bearer dummy']])
})

test('Asana input remains plain text through rich text encoding and verification',async()=>{
  const html_text='<body>Ready &lt;tag&gt; &amp; done</body>'
  const {direct,calls}=fixture([{data:{gid:'42'}},{data:{gid:'42',target:{gid:'11'},resource_subtype:'comment_added',html_text}}])
  const target='https://app.asana.com/0/0/11'
  const ready=await approve(direct,{...item,service:'Asana',target})
  assert.equal((await direct.dispatch(ready)).receipt,target+'/42')
  assert.deepEqual(calls[0],[api+'/tasks/11/stories','POST',{data:{html_text}},'Bearer dummy'])
  assert.ok(calls[1][0].startsWith(api+'/stories/42?'))
})

test('targets, account changes, missing credentials and project mismatch fail before writing',async()=>{
  const {direct,calls}=fixture([])
  for(const target of ['https://github.com/code/../pull/6',item.target+'?secret=1','https://github.com.example/code/project/pull/6'])
    assert.throws(()=>direct.validate({...item,target}))
  assert.throws(()=>direct.validate({...item,attachments:[{}]}))
  await assert.rejects(direct.bind([item]))
  const ready=await approve(direct,item)
  await assert.rejects(direct.dispatch({...ready,projectId:'other'}))
  await assert.rejects(direct.connect({...place,credential:'gone'}),/重新選擇/)
  await direct.connect({...place,credential:null})
  await assert.rejects(direct.dispatch(ready))
  assert.deepEqual(calls,[])
})

test('each project sends with its own vault item, and the store never holds a value',async()=>{
  const read=[{number:6},{id:12},{id:12,issue_url:pr+'/issues/6',body:item.body}]
  const {direct,calls,db,released}=fixture([...read,...structuredClone(read)])
  const other={...item,projectId:'studio'}
  await direct.connect({...place,projectId:'studio',credential:'vault-two'})
  await direct.connect(place)
  const refs=await direct.bind([item,other])
  await direct.dispatch({...item,...refs[0]})
  await direct.dispatch({...other,...refs[1]})
  assert.deepEqual(calls.filter(c=>c[1]==='POST').map(c=>c[3]),['Bearer dummy','Bearer other'])
  const stored=JSON.stringify([db.prepare('SELECT * FROM outbox_accounts').all(),refs])
  assert.doesNotMatch(stored,/dummy|"other"/)
  await direct.connect({...place,credential:'vault-two'})
  await direct.connect({...place,projectId:'studio',credential:null})
  assert.deepEqual(released,['vault-one'])
  await direct.connect({...place,credential:null})
  assert.deepEqual(released,['vault-one','vault-two'])
})

for (const [change,apply] of Object.entries({
  'a replaced value':f=>{f.vault['vault-one']='rotated'},
  'a deleted item':f=>{delete f.vault['vault-one']},
  'another item':f=>f.direct.connect({...place,credential:'vault-two'}),
  'the same item picked again':f=>f.direct.connect(place),
})) test('an approval is refused after '+change+', also between the check and the write',async()=>{
  const before=fixture([]), ready=await approve(before.direct,item)
  await apply(before)
  await assert.rejects(before.direct.dispatch(ready))
  assert.deepEqual(before.calls,[])
  const during=fixture([{number:6},{id:12}]), next=await approve(during.direct,item)
  during.during(()=>apply(during))
  await assert.rejects(during.direct.dispatch(next))
  assert.deepEqual(during.calls.map(c=>c[1]),['GET'])
})

test('a token saved before the vault keeps its approvals until an item is picked for it',async()=>{
  const {direct,secrets,calls}=fixture([{number:6},{id:12},{id:12,issue_url:pr+'/issues/6',body:item.body}])
  secrets.set(savedName,{token:'saved',id:'approved-before'})
  assert.deepEqual(await direct.bind([item]),[{id:item.id,revision:1,connectionId:'approved-before'}])
  await direct.dispatch({...item,connectionId:'approved-before'})
  assert.equal(calls[1][3],'Bearer saved')
  await assert.rejects(direct.connect({...place,credential:'gone'}))
  assert.equal(secrets.size,1)
  await direct.connect(place)
  assert.equal(secrets.size,0)
  await assert.rejects(direct.dispatch({...item,connectionId:'approved-before'}))
  assert.equal(calls.length,3)
})

test('a failed read does not replay a write',async()=>{
  const {direct,calls}=fixture([{number:6},{id:12},null])
  await assert.rejects(direct.dispatch(await approve(direct,item)))
  assert.equal(calls.length,3)
  assert.equal(calls.filter(c=>c[1]==='POST').length,1)
})

for (const {draft, preflight, created, saved, confirmed} of [
  {draft:item, preflight:[{number:6}], created:{id:12}, saved:{id:'12',url:item.target+'#issuecomment-12'},
    confirmed:{id:12,issue_url:pr+'/issues/6',body:item.body}},
  {draft:{...item,service:'Asana',target:'https://app.asana.com/1/5/project/9/task/11/f/?view=full'},
    preflight:[], created:{data:{gid:'42'}}, saved:{id:'42',url:'https://app.asana.com/0/0/11/42'},
    confirmed:{data:{gid:'42',target:{gid:'11'},resource_subtype:'comment_added',html_text:'<body>Ready &lt;tag&gt; &amp; done</body>'}}}
]) test(draft.service+' recovers a lost read from the saved receipt without repeating the write',async()=>{
  const {direct,calls,vault}=fixture([...preflight,created,Error('network'),confirmed])
  const ready=await approve(direct,draft)
  const events=[]
  await assert.rejects(direct.dispatch(ready,()=>events.push(['claim',calls.length]),
    receipt=>events.push(['saved',calls.length,receipt])),/network/)
  assert.deepEqual(events,[['claim',preflight.length],['saved',preflight.length+1,saved]])
  assert.deepEqual(await direct.verifyReceipt(ready,saved),{receipt:saved.url})
  assert.deepEqual(calls.map(c=>c[1]),[...preflight.map(()=>'GET'),'POST','GET','GET'])
  assert.deepEqual(calls.at(-1),calls.at(-2))
  const count=calls.length
  for (const bad of [null,undefined,{...saved,id:'../12'},{...saved,url:saved.url+'?other=1'}])
    await assert.rejects(direct.verifyReceipt(ready,bad))
  vault['vault-one']='changed'
  await assert.rejects(direct.verifyReceipt(ready,saved),/連線已變更/)
  assert.equal(calls.length,count)
})

test('a failed claim blocks the post and a lost post response saves no receipt',async()=>{
  const {direct,calls}=fixture([{number:6},{number:6},Error('network')])
  const ready=await approve(direct,item)
  await assert.rejects(direct.dispatch(ready,()=>{throw Error('stale')},assert.fail),/stale/)
  assert.deepEqual(calls.map(c=>c[1]),['GET'])
  await assert.rejects(direct.dispatch(ready,undefined,assert.fail),/network/)
  assert.deepEqual(calls.map(c=>c[1]),['GET','GET','POST'])
})

test('verification requires the approved thread and text and cannot call a write method',async()=>{
  const parent={id:7,pull_request_url:pr+'/pulls/6'}
  const comment={...parent,id:8,in_reply_to_id:7,body:item.body}
  const {direct,calls}=fixture([parent,{...comment,in_reply_to_id:9},parent,{...comment,body:'changed'},parent,comment])
  const ready=await approve(direct,{...item,target:item.target+'#discussion_r7'})
  const saved={id:'8',url:item.target+'#discussion_r8'}
  await assert.rejects(direct.verifyReceipt(ready,saved))
  await assert.rejects(direct.verifyReceipt(ready,saved))
  assert.deepEqual(await direct.verifyReceipt(ready,saved),{receipt:saved.url})
  assert.ok(calls.every(c=>c[1]==='GET'))
  const blocked=createDirect({
    accounts:{read:async()=>({id:ready.connectionId,token:'dummy'})},
    github:({request})=>request('/comments','POST',{}),fetch:async()=>calls.push(['unexpected','POST'])
  })
  await assert.rejects(blocked.verifyReceipt(ready,saved))
  assert.equal(calls.length,6)
})

test('a post without a valid receipt does not checkpoint or confirm delivery',async()=>{
  const {direct,calls}=fixture([{number:6},{id:'not-a-number'}])
  const approved=await approve(direct,item)
  let checkpoints=0
  await assert.rejects(direct.dispatch(approved,undefined,()=>checkpoints++))
  assert.equal(checkpoints,0)
  assert.deepEqual(calls.map(c=>c[1]),['GET','POST'])
})

test('a definitive GitHub 401 renews the token under one claim and one checkpoint',async()=>{
  const events=[]
  let token='old', user=9
  const direct=createDirect({
    github:providers.get('github-outbox'),
    accounts:{read:async(_,rejected)=>{
      if(rejected==='old') token='renewed'
      return {id:'approved',userId:'9',oauth:'github',token}
    }},
    fetch:async(url,init)=>{
      if(url.endsWith('/user')) return {ok:true,json:async()=>({id:user})}
      if(init.method==='POST'){
        events.push('post')
        if(token==='old') return {status:401,ok:false}
        return {ok:true,json:async()=>({id:12})}
      }
      if(url.endsWith('/pulls/6')) return {ok:true,json:async()=>({number:6})}
      events.push('read')
      return {ok:true,json:async()=>({id:12,issue_url:pr+'/issues/6',body:item.body})}
    }
  })
  const saved={id:'12',url:item.target+'#issuecomment-12'}
  await direct.dispatch({...item,connectionId:'approved'},()=>events.push('claim'),r=>events.push(r))
  assert.deepEqual(events,['claim','post','post',saved,'read'])
  user=17
  await assert.rejects(direct.verifyReceipt({...item,connectionId:'approved'},saved),/連線已變更/)
  assert.deepEqual(events,['claim','post','post',saved,'read'])
})

test('an owner name may contain an underscore, as enterprise-managed users have',async()=>{
  const target='https://github.com/ray_corp/project/pull/6', root='https://api.github.com/repos/ray_corp/project'
  const {direct,calls}=fixture([{number:6},{id:12},{id:12,issue_url:root+'/issues/6',body:item.body}])
  const result=await direct.dispatch(await approve(direct,{...item,target}))
  assert.equal(result.receipt,target+'#issuecomment-12')
  assert.equal(calls[0][0],root+'/pulls/6')
})

test('Asana suggestions bind the project, task, account and person before a native comment is sent',async()=>{
  const target='https://app.asana.com/0/0/11', service='Asana'
  const draft={...item,service,target}
  const {direct,calls}=fixture([
    {data:{gid:'11',workspace:{gid:'12'}}},{data:[{gid:'13',name:'Sky'}]},
    {data:{gid:'42'}},{data:{gid:'42',target:{gid:'11'},resource_subtype:'comment_added',
      html_text:'<body>Hi <a data-asana-gid="13">Sky</a> &amp; co</body>'}}
  ])
  await direct.connect({...place,service})
  const {people:[person]}=await direct.mentions(draft,'Sky')
  const edited={...draft,body:'Hi @Sky & co',mentions:[{...person,start:3,end:7}]}
  await assert.rejects(direct.bind([{...edited,mentions:[{...edited.mentions[0],id:'14'}]}]))
  await assert.rejects(direct.bind([{...edited,target:'https://app.asana.com/0/0/21'}]))
  const [ref]=await direct.bind([edited])
  await direct.dispatch({...edited,...ref})
  assert.equal(calls[2][2].data.html_text,'<body>Hi <a data-asana-gid="13" data-asana-type="user">@Sky</a> &amp; co</body>')
  await direct.connect({...place,service,credential:'vault-two'})
  await assert.rejects(direct.bind([edited]),/發送帳號/)
})

test('GitHub history uses the project connection without a write or an implicit grant',async()=>{
  const {direct,calls}=fixture([{id:42},[{id:9,user:{id:42,login:'Writer'},body:'Full reply',created_at:'2026-11-02T12:00:00Z'}],[],[]])
  await assert.rejects(direct.githubConversation(item.projectId,item.target),e=>e.code==='account_missing')
  await direct.connect(place)
  const talk=await direct.githubConversation(item.projectId,item.target)
  assert.equal(talk.messages[0].text,'Full reply')
  assert.equal(talk.messages[0].mine,true)
  assert.equal(calls.length,4)
  assert.ok(calls.every(([,method,,auth])=>method==='GET' && auth==='Bearer dummy'))
})
