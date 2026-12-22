'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

const north = {projectId:'north'}
const note = {id:'n1',quote:'開頭',note:'先問候',offset:0}
const draft = {...north,revision:0,text:'開頭先寫結論',comments:[note]}
const sample = {text:'## 對象\n對專案主管先寫結論。',sources:[{channel:'Asana',count:4},{channel:'Slack',count:8}]}

function setup(t, options = {}) {
  const db = new DatabaseSync(':memory:'), commands = {}, clean = []
  const calls = [], submitted = [], grants = []
  const ctx = {person:true,origin:{...north,taskId:'normal'}}
  const access = new Set(options.grants)
  const intake = {
    projects: () => [{id:'north',name:'North',workflows:[]},{id:'south',name:'South',workflows:[]}],
    search({projectId}) {
      if (!access.has(projectId)) throw new Error('Grant required')
      return []
    },
    authorize(projectId,enabled) {
      assert.ok(ctx.person)
      grants.push([projectId,enabled])
      if (enabled) access.add(projectId)
      else access.delete(projectId)
    },
    async submit(input) {
      assert.ok(access.has(input.projectId))
      submitted.push(input)
      if (options.submit) return options.submit(input)
      return {projectId:input.projectId,taskId:'learn'+submitted.length,title:input.title,action:'created',workflowId:null}
    }
  }
  activate({
    id:'atelier-outbox', features:{register(){}}, onDispose:fn=>clean.push(fn), timeZone:()=> 'UTC',
    commands:{ValidationError:Error,register:(key,fn)=>{commands[key]=fn}},
    workspace:{
      openStore:()=>db,fromOwnView:()=>ctx.person,
      currentTask:()=>{if(ctx.person) throw new Error();return ctx.origin},
      intake,taskOutbox:{list:()=>options.history || []},
      async resume(origin,content) {
        calls.push({origin,content})
        if (options.resume) return options.resume()
      }
    }
  })
  t.after(()=>clean.reverse().forEach(fn=>fn()))
  return {db,calls,submitted,grants,ctx,call:(name,input)=>commands['atelier-outbox.'+name](input)}
}

test('only the project view edits and applies, while preflight exposes only applied style and cannot enqueue',async t=>{
  const {call,ctx} = setup(t)
  assert.deepEqual(await call('voiceProjects'),[{id:'north',name:'North'},{id:'south',name:'South'}])
  await assert.rejects(call('voice',{projectId:'unknown'}),/找不到/)
  await assert.rejects(call('voiceSave',{...draft,comments:[note,note]}))
  await assert.rejects(call('voiceSave',{...draft,text:'x'.repeat(16001)}))
  const saved = await call('voiceSave',draft)
  assert.deepEqual(saved,{...draft,revision:1,applied:'',learning:null})
  await assert.rejects(call('voiceSave',{...draft,apply:true}),/其他視窗/)
  const read = () => call('agent.propose',{voiceOnly:true})
  ctx.person = false
  for (const op of ['voiceProjects','voice','voiceLearn','voiceSave']) await assert.rejects(call(op,saved),/訊息匣/)
  assert.deepEqual(await read(),{instructions:''})
  ctx.person = true
  await call('voiceSave',{...saved,apply:true})
  await call('voiceSave',{...saved,revision:2,text:'Unpublished'})
  ctx.person = false
  ctx.origin.intakeProposal = {packageId:'example',key:'k',target:'sample'}
  assert.deepEqual(await read(),{instructions:draft.text})
  await assert.rejects(call('agent.propose',{voiceOnly:true,projectId:'south'}),/單獨/)
  ctx.origin.projectId = 'south'
  assert.deepEqual(await read(),{instructions:''})
  ctx.person = true
  assert.deepEqual((await call('list')).items,[])
  assert.equal((await call('voiceSave',{...draft,revision:3,apply:true,text:''})).applied,'')
})

test('one bounded project wake, sanitized references, draft snapshot, independent proposal and explicit adoption',async t=>{
  const sent = {...north,state:'sent',action:'slack.post',body:'Private',target:'https://sample.slack.com/archives/C00000000/p1700000000000000?token=secret'}
  const {call,ctx,grants,submitted,calls,db} = setup(t,{history:[
    sent, {...sent,projectId:'south',target:'https://other.slack.com/archives/C00000001'},
    {...sent,state:'pending',target:'https://pending.slack.com/archives/C00000002'},
    {...sent,target:'https://other.invalid/path'},{...sent,action:'asana.comment',target:'https://app.asana.com/0/10/42?token=secret'}
  ]})
  const saved = await call('voiceSave',{...draft,apply:true})
  const pending = call('voiceLearn',saved)
  await assert.rejects(call('voiceLearn',saved),/處理/)
  const {learning} = await pending
  assert.equal(learning.status,'pending')
  assert.equal(learning.taskId,'learn1')
  assert.equal(learning.input,undefined)
  assert.deepEqual(grants,[['north',true],['north',false]])
  assert.equal(submitted.length,1)
  assert.equal(calls.length,1)
  const {id} = learning
  assert.equal(calls[0].origin.taskId,learning.taskId)
  assert.ok(calls[0].content.includes(id))
  assert.match(calls[0].content,/agent\.voice-input/)
  assert.match(calls[0].content,/agent\.voice-result/)
  assert.doesNotMatch(JSON.stringify({calls,submitted}),/Private|token=secret|開頭|先問候/)
  await call('voiceSave',{...saved,text:'Manual edit'})
  ctx.person = false
  const result = () => call('agent.voice-result',{...sample,id})
  await assert.rejects(call('agent.voice-input',{id}))
  await assert.rejects(result(),/目前的任務/)
  ctx.origin = {...calls[0].origin,projectId:'south'}
  await assert.rejects(result(),/目前的任務/)
  ctx.origin = calls[0].origin
  await assert.rejects(call('agent.voice-result',{...sample,id:'wrong'}))
  assert.deepEqual(await call('agent.voice-input',{id}),{text:draft.text,comments:[note],references:['slack:sample:C00000000:1700000000.000000','asana:42']})
  for(const sources of [[{channel:'unknown',count:5}],[{channel:'Slack',count:-1}],[...sample.sources,...sample.sources]]) {
    await assert.rejects(call('agent.voice-result',{...sample,id,sources}))
  }
  assert.deepEqual(await result(),{ok:true})
  await assert.rejects(result())
  await assert.rejects(call('agent.voice-input',{id}))
  assert.ok(!db.prepare('SELECT profile FROM outbox_voice').get().profile.includes('slack:sample:'))
  ctx.person = true
  const ready = await call('voice',north)
  assert.equal(ready.revision,2)
  assert.equal(ready.applied,draft.text)
  assert.equal(ready.text,'Manual edit')
  assert.deepEqual(ready.comments,[note])
  assert.deepEqual(ready.learning,{...learning,status:'ready',...sample})
  await assert.rejects(call('voiceSave',{...ready,discardLearning:true}))
  const adopted = await call('voiceSave',{...ready,text:sample.text,comments:[],discardLearning:id})
  assert.equal(adopted.learning,null)
  assert.equal(adopted.applied,draft.text)
  assert.equal((await call('voiceSave',{...adopted,apply:true})).applied,sample.text)
})

test('discard rejects late callbacks, sparse samples fail safely, retry preserves a preexisting grant',async t=>{
  const {call,ctx,grants,calls} = setup(t,{grants:['north']})
  const first = await call('voiceLearn',draft)
  const next = await call('voiceSave',{...draft,discardLearning:first.learning.id})
  const retry = await call('voiceLearn',next)
  await assert.rejects(call('voiceSave',{...next,discardLearning:first.learning.id}),/學習結果已更新/)
  assert.deepEqual(grants,[])
  ctx.person = false
  ctx.origin = calls[0].origin
  await assert.rejects(call('agent.voice-result',{...sample,id:first.learning.id}))
  ctx.origin = calls[1].origin
  await call('agent.voice-result',{...sample,id:retry.learning.id,sources:[{channel:'Notion',count:2}]})
  ctx.person = true
  const failed = await call('voice',north)
  assert.equal(failed.learning.status,'failed')
  assert.match(failed.learning.error,/本人發言/)
  assert.equal(failed.text,draft.text)
  assert.equal(failed.learning.text,undefined)
  assert.equal((await call('voiceLearn',failed)).learning.status,'pending')
})

test('failed task creation releases access; a failed wake leaves a retryable error',async t=>{
  const fail = async () => {throw new Error('Internal detail')}
  const launch = setup(t,{submit:fail})
  const failed = await launch.call('voiceLearn',draft)
  assert.equal(launch.calls.length,0)
  assert.deepEqual(launch.grants,[['north',true],['north',false]])
  assert.match(failed.learning.error,/啟動/)
  const wake = setup(t,{resume:fail})
  await wake.call('voiceLearn',draft)
  await new Promise(resolve=>setImmediate(resolve))
  assert.match((await wake.call('voice',north)).learning.error,/未回傳/)
})

test('an abandoned run expires and cannot replace a newer proposal or the applied voice',async t=>{
  let at = Date.now()
  t.mock.method(Date,'now',()=>at)
  const {call,calls,ctx} = setup(t)
  const saved = await call('voiceSave',{...draft,apply:true})
  const first = await call('voiceLearn',saved)
  at += 3600000
  assert.equal((await call('voice',north)).learning.status,'failed')
  ctx.person = false
  ctx.origin = calls[0].origin
  await assert.rejects(call('agent.voice-input',{id:first.learning.id}))
  await assert.rejects(call('agent.voice-result',{...sample,id:first.learning.id}))
  ctx.person = true
  const next = await call('voiceLearn',saved)
  assert.notEqual(next.learning.id,first.learning.id)
  ctx.person = false
  ctx.origin = calls[1].origin
  await call('agent.voice-result',{id:next.learning.id,error:'access'})
  ctx.person = true
  const after = await call('voice',north)
  assert.match(after.learning.error,/帳號/)
  assert.equal(after.applied,draft.text)
})
