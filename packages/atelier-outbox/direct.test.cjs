'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createDirect} = require('./direct.cjs')
const providers = new Map()
require('./index.cjs').activate({ features:{register:(key, provider) => providers.set(key,provider.execute)} })

const item = {
  id:'draft-one', revision:1, projectId:'notes', project:'Paper Notes', mode:'direct',
  service:'GitHub', target:'https://github.com/code/project/pull/6', body:'Ready <tag> & done'
}
const pr = 'https://api.github.com/repos/code/project'
const api = 'https://app.asana.com/api/1.0'
const credentials = { projectId:item.projectId, service:item.service, token:'dummy' }
function fixture(responses) {
  const map = new Map()
  const calls = []
  const direct = createDirect({
    github:providers.get('github-outbox'), asana:providers.get('asana-outbox'),
    secrets:{
      read:async k=>map.get(k),
      write:async (k,v)=>{assert.match(k,/^[a-z0-9][a-z0-9._-]{0,127}$/);map.set(k,v)},
      remove:async k=>map.delete(k)
    },
    fetch:async (url,init)=>{
      assert.equal(init.redirect,'error')
      assert.equal(init.headers.Authorization,'Bearer dummy')
      calls.push([url,init.method,init.body && JSON.parse(init.body)])
      const json=responses.shift()
      return {ok:!!json,json:async()=>json}
    }
  })
  return {direct,calls}
}
async function approve(direct,draft) {
  await direct.connect({...credentials,service:draft.service})
  const [ref] = await direct.bind([draft])
  return {...draft,...ref}
}

test('GitHub checks PR, posts a single comment and reads the resulting ID',async()=>{
  const {direct,calls}=fixture([{number:6},{id:12},{id:12,issue_url:pr+'/issues/6',body:item.body}])
  const result=await direct.dispatch(await approve(direct,item))
  assert.equal(result.receipt,item.target+'#issuecomment-12')
  assert.deepEqual(calls,[
    [pr+'/pulls/6','GET',undefined],
    [pr+'/issues/6/comments','POST',{body:item.body}],
    [pr+'/issues/comments/12','GET',undefined]
  ])
})

test('GitHub review replies match the parent and cannot be confirmed by different text',async()=>{
  const parent={id:7,pull_request_url:pr+'/pulls/6'}
  const {direct,calls}=fixture([parent,{id:8},parent,{...parent,id:8,in_reply_to_id:7,body:'changed'}])
  const ready=await approve(direct,{...item,target:item.target+'#discussion_r7'})
  await assert.rejects(direct.dispatch(ready))
  assert.deepEqual(calls.filter(c=>c[1]==='POST'),[[pr+'/pulls/6/comments/7/replies','POST',{body:item.body}]])
})

test('Asana input remains plain text through rich text encoding and verification',async()=>{
  const html_text='<body>Ready &lt;tag&gt; &amp; done</body>'
  const {direct,calls}=fixture([{data:{gid:'42'}},{data:{gid:'42',target:{gid:'11'},resource_subtype:'comment_added',html_text}}])
  const target='https://app.asana.com/0/0/11'
  const ready=await approve(direct,{...item,service:'Asana',target})
  assert.equal((await direct.dispatch(ready)).receipt,target+'/42')
  assert.deepEqual(calls[0],[api+'/tasks/11/stories','POST',{data:{html_text}}])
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
  await direct.connect({...credentials,token:'rotated'})
  await assert.rejects(direct.dispatch(ready))
  assert.deepEqual(await direct.connections([item,item]),{projects:[{id:'notes',name:'Paper Notes',github:true,asana:false}]})
  await direct.connect({...credentials,token:''})
  await assert.rejects(direct.dispatch(ready))
  assert.deepEqual(calls,[])
})

test('a failed read does not replay a write',async()=>{
  const {direct,calls}=fixture([{number:6},{id:12},null])
  await assert.rejects(direct.dispatch(await approve(direct,item)))
  assert.equal(calls.length,3)
  assert.equal(calls.filter(c=>c[1]==='POST').length,1)
})
