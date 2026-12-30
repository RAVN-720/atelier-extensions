'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

const north = {projectId:'north'}
const note = {id:'n1',quote:'開頭',note:'先問候',offset:0}
const draft = {...north,revision:0,text:'開頭先寫結論',comments:[note]}
const sample = {text:'## 對象\n對專案主管先寫結論。',sources:[{channel:'Asana',count:4},{channel:'Slack',count:8}]}
const admin = {memberId:'member_admin',name:'Noel Vale',primary:true}
const member = {memberId:'member_12345678-1234-4321-8765-123456789abc',name:'Mira "North"\nVale',primary:false}

function setup(t, options = {}) {
  const db = options.db ?? new DatabaseSync(':memory:'), commands = {}, clean = []
  const calls = [], submitted = [], grants = [], searches = []
  const ctx = {person:true,origin:{...north,taskId:'normal'}}
  const access = new Set(options.grants)
  const intake = {
    projects: options.intakeProjects ?? (() => [{id:'north',name:'North',workflows:[]},{id:'south',name:'South',workflows:[]}]),
    search({projectId,query}) {
      searches.push({projectId,query})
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
      ...(options.person && {person:options.person}),
      ...(options.personProjects && {personProjects:options.personProjects}),
      currentTask:()=>{if(ctx.person) throw new Error();return ctx.origin},
      intake,taskOutbox:{list:()=>options.history || []},
      async resume(origin,content) {
        calls.push({origin,content})
        if (options.resume) return options.resume()
      }
    }
  })
  t.after(()=>clean.reverse().forEach(fn=>fn()))
  return {db,calls,submitted,grants,searches,ctx,call:(name,input)=>commands['atelier-outbox.'+name](input)}
}

test('only the project view edits and applies, while preflight exposes only applied style and cannot enqueue',async t=>{
  const {call,ctx} = setup(t)
  assert.deepEqual(await call('voiceProjects'),[{id:'north',name:'North'},{id:'south',name:'South'}])
  await assert.rejects(call('voice',{projectId:'unknown'}),/找不到/)
  await assert.rejects(call('voiceSave',{...draft,comments:[note,note]}))
  await assert.rejects(call('voiceSave',{...draft,text:'x'.repeat(16001)}))
  const saved = await call('voiceSave',draft)
  assert.deepEqual(saved,{...draft,revision:1,applied:'',learning:null,
    guideId:'default',name:'預設語氣',when:'',appliedName:'',appliedWhen:'',
    guides:[{guideId:'default',name:'預設語氣',when:'',active:false}]})
  await assert.rejects(call('voiceSave',{...draft,apply:true}),/其他視窗/)
  const read = () => call('agent.propose',{voiceOnly:true})
  ctx.person = false
  for (const op of ['voiceProjects','voice','voiceLearn','voiceSave','voiceManage']) await assert.rejects(call(op,saved),/訊息匣/)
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

const managers = {name:'向主管報告',when:'在 Asana 回覆主管'}
const peers = {name:'團隊討論',when:'回覆專案同事'}
const ref = ({projectId,guideId,revision}) => ({projectId,guideId,revision})

test('legacy fallback retains its applied text, draft, comments and in-flight work after adding a guide',async t=>{
  const {call,ctx,db} = setup(t)
  const input = {text:'Previous draft',comments:[note],references:[]}
  const learning = {id:'first',taskId:'pending',status:'pending',startedAt:Date.now(),input}
  db.prepare('INSERT INTO outbox_voice VALUES(?,?)').run('north',JSON.stringify({...draft,revision:7,applied:'Existing',learning}))
  const original = await call('voice',north)
  assert.equal(original.guideId,'default')
  assert.equal(original.revision,7)
  assert.equal(original.learning.input,undefined)
  await call('voiceManage',{...ref(original),action:'create',...managers})
  ctx.person = false
  ctx.origin.taskId = 'pending'
  assert.deepEqual(await call('agent.voice-input',{id:'first'}),input)
  await call('agent.voice-result',{...sample,id:'first'})
  assert.deepEqual(await call('agent.propose',{voiceOnly:true}),{instructions:'Existing'})
  ctx.person = true
  const current = await call('voice',north)
  assert.equal(current.text,draft.text)
  assert.deepEqual(current.comments,[note])
  assert.equal(current.learning.text,sample.text)
  assert.equal(current.guides.length,2)
  assert.equal(current.guides[1].active,true)
})

test('guide operations guard stale revisions, protect fallback and validate conditional fields',async t=>{
  const {call} = setup(t)
  for (const action of ['up','down','delete','other']) await assert.rejects(call('voiceManage',{...draft,action}))
  for (const bad of [{name:'x'.repeat(61)},{when:'x'.repeat(501)}]) {
    await assert.rejects(call('voiceManage',{...draft,action:'create',...bad}))
  }
  const a = await call('voiceManage',{...draft,action:'create'})
  await assert.rejects(call('voiceManage',{...draft,action:'create'}),/其他視窗/)
  assert.deepEqual(a.comments,[])
  assert.equal(a.text,'')
  await assert.rejects(call('voiceLearn',a),/使用時機/)
  for (const action of ['up','down']) await assert.rejects(call('voiceManage',{...a,action}))
  for (const bad of [{name:' '},{when:' '},{text:' '},{name:'x'.repeat(61)},{when:'x'.repeat(501)}]) {
    await assert.rejects(call('voiceSave',{...a,...managers,text:'Example',...bad,apply:true}))
  }
  const b = await call('voiceManage',{...a,action:'create',...peers})
  assert.deepEqual(b.guides.map(g=>g.guideId),[b.guideId,a.guideId,'default'])
  const moved = await call('voiceManage',{...b,action:'down'})
  assert.deepEqual(moved.guides.map(g=>g.guideId),[a.guideId,b.guideId,'default'])
  await assert.rejects(call('voiceManage',{...b,action:'delete'}),/其他視窗/)
  const top = await call('voiceManage',{...moved,action:'up'})
  assert.equal(top.guides[0].guideId,top.guideId)
  const remaining = await call('voiceManage',{...top,action:'delete'})
  assert.equal(remaining.guideId,'default')
  assert.deepEqual(remaining.guides.map(g=>g.guideId),[a.guideId,'default'])
  await assert.rejects(call('voice',top))
  await assert.rejects(call('voiceSave',top))
  await assert.rejects(call('voiceLearn',top))
})

test('task chooses one published guide from a priority index, without draft contents or project overrides',async t=>{
  const {call,ctx} = setup(t)
  const read = guideId => call('agent.propose',{voiceOnly:true,...(guideId && {guideId})})
  const choices = async () => {
    const {instructions} = await read()
    assert.doesNotMatch(instructions,/開頭先寫結論|First body|Second body|Private draft|Private title|Private condition/)
    return JSON.parse(instructions.split('\n').at(-1))
  }
  const standard = await call('voiceSave',{...draft,apply:true})
  const a = await call('voiceManage',{...ref(standard),action:'create',...managers})
  await call('voiceSave',{...a,apply:true,text:'First body'})
  const b = await call('voiceManage',{...ref(standard),revision:standard.revision+1,action:'create',...peers})
  const applied = await call('voiceSave',{...b,apply:true,text:'Second body'})
  const updated = await call('voiceSave',{...applied,name:'Private title',when:'Private condition',text:'Private draft'})
  assert.equal(updated.appliedName,peers.name)
  assert.equal(updated.appliedWhen,peers.when)
  ctx.person = false
  const primary = {...peers,guideId:b.guideId}, secondary = {...managers,guideId:a.guideId}
  assert.deepEqual(await choices(),[primary,secondary])
  assert.deepEqual(await read('default'),{instructions:draft.text})
  assert.deepEqual(await read(b.guideId),{instructions:'Second body'})
  await assert.rejects(call('agent.propose',{voiceOnly:true,guideId:a.guideId,body:'Never enqueue'}))
  ctx.origin.projectId = 'south'
  await assert.rejects(read(b.guideId))
  assert.deepEqual(await read(),{instructions:''})
  ctx.origin.projectId = 'north'
  ctx.person = true
  const moved = await call('voiceManage',{...updated,action:'down'})
  ctx.person = false
  assert.deepEqual(await choices(),[secondary,primary])
  ctx.person = true
  const disabled = await call('voiceSave',{...ref(moved),disable:true})
  assert.equal(disabled.text,'Private draft')
  assert.equal(disabled.when,'Private condition')
  assert.equal(disabled.applied,'')
  assert.equal(disabled.guides[1].active,false)
  ctx.person = false
  await assert.rejects(read(b.guideId))
  assert.deepEqual(await choices(),[secondary])
  ctx.person = true
  await call('voiceManage',{...await call('voice',a),action:'delete'})
  ctx.person = false
  await assert.rejects(read(a.guideId))
  assert.deepEqual(await read(),{instructions:draft.text})
})

test('parallel learning snapshots conditions separately, shares the temporary grant and rejects deleted guide callbacks',async t=>{
  const {call,ctx,calls,grants} = setup(t)
  const a = await call('voiceManage',{...draft,action:'create',...managers})
  const b = await call('voiceManage',{...a,action:'create',...peers})
  const current = await call('voice',a)
  const [first,second] = await Promise.all([call('voiceLearn',current),call('voiceLearn',b)])
  assert.deepEqual(grants,[['north',true],['north',false]])
  assert.notEqual(first.learning.taskId,second.learning.taskId)
  await call('voiceSave',{...first,when:'new condition',comments:[note]})
  ctx.person = false
  ctx.origin = calls[0].origin
  assert.ok(calls[0].content.includes('clearly matching'))
  assert.ok(!calls[0].content.includes(managers.when))
  assert.deepEqual(await call('agent.voice-input',{id:first.learning.id}),{...managers,text:'',comments:[],references:[]})
  await assert.rejects(call('agent.voice-input',{id:second.learning.id}))
  await assert.rejects(call('agent.voice-result',{...sample,id:second.learning.id}))
  await call('agent.voice-result',{...sample,id:first.learning.id})
  ctx.person = true
  const ready = await call('voice',first)
  assert.equal(ready.when,'new condition')
  assert.deepEqual(ready.comments,[note])
  assert.equal(ready.learning.text,sample.text)
  assert.equal((await call('voice',second)).learning.status,'pending')
  await call('voiceManage',{...second,action:'delete'})
  ctx.person = false
  ctx.origin = calls[1].origin
  await assert.rejects(call('agent.voice-result',{...sample,id:second.learning.id}))
  assert.deepEqual(await call('agent.propose',{voiceOnly:true}),{instructions:''})
})

test('the primary admin and older cores read and update the same legacy row and use the same prompt',async t=>{
  const prompts = []
  for (const person of [undefined,()=>admin]) {
    const {db,call,calls} = setup(t,{person})
    db.prepare('INSERT INTO outbox_voice VALUES(?,?)').run('north',JSON.stringify({...draft,revision:5,applied:'Existing'}))
    const original = await call('voice',north)
    assert.equal(original.applied,'Existing')
    assert.deepEqual(original.comments,[note])
    const saved = await call('voiceSave',{...ref(original),text:'Updated',apply:true})
    const rows = db.prepare('SELECT project_id,profile FROM outbox_voice').all()
    assert.equal(rows.length,1)
    assert.equal(rows[0].project_id,'north')
    assert.equal(JSON.parse(rows[0].profile).applied,'Updated')
    const {learning} = await call('voiceLearn',saved)
    assert.match(learning.id,/^[a-f0-9-]{36}$/)
    prompts.push(calls[0].content.replaceAll(learning.id,'RUN'))
  }
  assert.equal(prompts[0],prompts[1])
  assert.ok(!prompts[1].includes(admin.name))
})

test('view edits and task reads isolate each person within the real project',async t=>{
  let identity = admin
  const {db,ctx,call} = setup(t,{person:()=>{
    if (!identity) throw new Error('No verified identity')
    return identity
  }})
  const read = guideId => call('agent.propose',{voiceOnly:true,guideId})
  const initial = await call('voice',north)
  const saved = await call('voiceSave',{...draft,apply:true})
  const custom = await call('voiceManage',{...ref(saved),action:'create',...managers})
  await call('voiceSave',{...custom,text:'Admin guide',apply:true})
  const original = await call('voice',north)
  identity = member
  const spoof = {...north,memberId:admin.memberId,primary:true}
  assert.deepEqual(await call('voice',spoof),initial)
  await assert.rejects(call('voice',custom))
  await assert.rejects(call('voiceManage',{...custom,action:'delete'}))
  await assert.rejects(call('voiceSave',{...custom,text:'Changed'}))
  ctx.person = false
  assert.deepEqual(await read(),{instructions:''})
  await assert.rejects(read(custom.guideId))
  await assert.rejects(call('agent.propose',{voiceOnly:true,memberId:admin.memberId}))
  ctx.person = true
  const own = await call('voiceSave',{...spoof,revision:0,text:'Brief',comments:[],apply:true})
  assert.equal(own.projectId,'north')
  assert.equal(own.revision,1)
  const personal = await call('voiceManage',{...ref(own),action:'create',...peers})
  assert.deepEqual(personal.guides.map(g=>g.name),[peers.name,initial.name])
  const key = 'north:'+member.memberId
  const row = db.prepare('SELECT profile FROM outbox_voice WHERE project_id=?').get(key)
  assert.equal(JSON.parse(row.profile).projectId,'north')
  identity = admin
  assert.deepEqual(await call('voice',north),original)
  for (const op of ['voice','voiceSave','voiceLearn','voiceManage']) {
    await assert.rejects(call(op,{...own,projectId:key,action:'create'}),/找不到此專案/)
  }
  ctx.person = false
  assert.deepEqual(await read(custom.guideId),{instructions:'Admin guide'})
  assert.deepEqual(await read('default'),{instructions:draft.text})
  identity = member
  assert.deepEqual(await read(),{instructions:'Brief'})
  ctx.origin.projectId = 'south'
  assert.deepEqual(await read(),{instructions:''})
  ctx.origin.projectId = 'north'
  identity = null
  await assert.rejects(read())
  ctx.person = true
  await assert.rejects(call('voice',north))
  await assert.rejects(call('voiceSave',original))
})

test('member access checks the current project list and identity before each operation',async t=>{
  let identity = member, projects = [{id:'north',name:'North',workflows:['Private']}]
  const intakeProjects = t.mock.fn(()=>{throw new Error('Admin only')})
  const {call,db,submitted,calls,grants,searches} = setup(t,{
    person:()=>identity, personProjects:()=>projects, intakeProjects
  })
  assert.deepEqual(await call('voiceProjects'),[{id:'north',name:'North'}])
  const spoof = {...draft,primary:true,memberId:admin.memberId}
  const saved = await call('voiceSave',spoof)
  const personal = await call('voiceManage',{...saved,action:'create',...peers})
  identity = {...member,memberId:'member_other'}
  assert.equal((await call('voice',spoof)).text,'')
  await assert.rejects(call('voice',personal))
  await assert.rejects(call('voiceSave',personal))
  await assert.rejects(call('voiceManage',{...personal,action:'delete'}))
  identity = member
  assert.deepEqual(await call('voice',personal),personal)
  const before = db.prepare('SELECT profile FROM outbox_voice').all()
  for (const projectId of ['south','north:'+admin.memberId]) {
    for (const op of ['voice','voiceSave','voiceManage']) {
      await assert.rejects(call(op,{...spoof,projectId,action:'create'}),/找不到此專案/)
    }
  }
  assert.equal(intakeProjects.mock.callCount(),0)
  await assert.rejects(call('voiceLearn',{...personal,primary:true}))
  assert.deepEqual([submitted,calls,grants,searches],[[],[],[],[]])
  projects = []
  assert.deepEqual(await call('voiceProjects'),[])
  for (const op of ['voice','voiceSave','voiceManage','voiceLearn']) {
    await assert.rejects(call(op,{...personal,action:'delete'}))
  }
  assert.deepEqual(db.prepare('SELECT profile FROM outbox_voice').all(),before)
})

test('an unavailable personal catalog or identity never falls back to the admin catalog or guide',async t=>{
  const catalog = () => [{id:'north',name:'North'}]
  for (const options of [
    {person:()=>member,personProjects:()=>{throw new Error('Unavailable')}},
    {person:()=>member,personProjects:()=>null},
    {person:()=>member,personProjects:()=>[...catalog(),...catalog()]},
    {person:()=>member,personProjects:()=>[{id:'north:other',name:'South'}]},
    {personProjects:catalog},
    {person:()=>({...member,primary:undefined}),personProjects:catalog},
    {person:()=>({...member,memberId:''}),personProjects:catalog}
  ]) {
    const {call,db} = setup(t,options)
    for (const op of ['voiceProjects','voice','voiceSave','voiceManage','voiceLearn']) {
      await assert.rejects(call(op,{...draft,action:'create'}))
    }
    assert.deepEqual(db.prepare('SELECT profile FROM outbox_voice').all(),[])
  }
})

test('losing intake access conceals pending and ready learning through reads, saves and management',async t=>{
  let allowed = true
  const catalog = () => [{id:'north',name:'North'}]
  const {call,ctx,calls,submitted} = setup(t,{
    person:()=>member,personProjects:catalog,
    intakeProjects:()=>{if (!allowed) throw new Error('Admin only'); return catalog()}
  })
  const {learning} = await call('voiceLearn',draft)
  allowed = false
  const hidden = profile => {
    assert.equal(profile.learning,null)
    for (const value of [learning.id,learning.taskId,sample.text]) assert.ok(!JSON.stringify(profile).includes(JSON.stringify(value)))
  }
  hidden(await call('voice',north))
  ctx.person = false
  ctx.origin = calls[0].origin
  await call('agent.voice-result',{id:learning.id,...sample})
  ctx.person = true
  hidden(await call('voice',north))
  await assert.rejects(call('voiceSave',{...draft,discardLearning:learning.id}))
  const saved = await call('voiceSave',draft)
  hidden(saved)
  const custom = await call('voiceManage',{...saved,action:'create',...peers})
  hidden(await call('voiceManage',{...custom,action:'delete'}))
  allowed = true
  assert.equal((await call('voice',north)).learning.text,sample.text)
  assert.equal(submitted.length,1)
})

test('overlapping learning runs bind each snapshot and result to its own task even when unassigned',async t=>{
  let identity = member
  const person = t.mock.fn(()=>identity)
  const {call,calls,ctx,submitted,searches,grants} = setup(t,{person})
  const own = await call('voiceSave',{...north,revision:0,text:'Personal draft'})
  identity = admin
  const original = await call('voiceSave',draft)
  identity = member
  const pending = call('voiceLearn',{...ref(own),memberId:admin.memberId})
  identity = admin
  const [first,second] = await Promise.all([pending,call('voiceLearn',original)])
  const {id} = first.learning, other = second.learning.id
  const nonce = id.split(':')[0]
  assert.equal(id,nonce+':'+member.memberId)
  assert.notEqual(first.learning.taskId,second.learning.taskId)
  assert.equal(first.projectId,'north')
  assert.deepEqual(grants,[['north',true],['north',false]])
  assert.deepEqual(searches,[{...north,query:nonce}])
  assert.ok(searches[0].query.length <= 256)
  assert.deepEqual(submitted.map(s=>s.key),['voice:'+nonce,'voice:'+other])
  assert.ok(submitted.every(s=>s.projectId==='north' && s.key.length<=512))
  const mine = calls.find(wake=>wake.origin.taskId===first.learning.taskId)
  const theirs = calls.find(wake=>wake.origin.taskId===second.learning.taskId)
  assert.ok(mine.content.includes(JSON.stringify(member.name)))
  assert.ok(mine.content.includes(id))
  assert.match(mine.content,/connection.*"access"/i)
  assert.ok(!theirs.content.includes(JSON.stringify(member.name)))
  ctx.person = false
  person.mock.resetCalls()
  ctx.origin = mine.origin
  assert.deepEqual(await call('agent.voice-input',{id}),{text:own.text,comments:[],references:[]})
  for (const forged of [other,nonce,other+':'+member.memberId,id+':extra']) {
    await assert.rejects(call('agent.voice-input',{id:forged}))
    await assert.rejects(call('agent.voice-result',{...sample,id:forged}))
  }
  ctx.origin = theirs.origin
  await assert.rejects(call('agent.voice-input',{id}))
  await assert.rejects(call('agent.voice-result',{...sample,id}))
  assert.deepEqual((await call('agent.voice-input',{id:other})).comments,[note])
  await call('agent.voice-result',{id:other,error:'access'})
  ctx.origin = mine.origin
  await call('agent.voice-result',{...sample,id})
  assert.equal(person.mock.callCount(),0)
  ctx.person = true
  const failed = await call('voice',north)
  assert.match(failed.learning.error,/帳號/)
  assert.equal(failed.text,draft.text)
  identity = member
  const ready = await call('voice',north)
  assert.deepEqual(ready.learning,{...first.learning,status:'ready',...sample})
  assert.equal(ready.text,own.text)
  assert.equal(ready.revision,own.revision)
})

test('an expired personal run and a failed retry leave the other person’s pending run untouched',async t=>{
  let at = Date.now(), identity = member
  t.mock.method(Date,'now',()=>at)
  const wake = Promise.withResolvers()
  const {call,ctx,calls} = setup(t,{person:()=>identity,resume:()=>{
    if (calls.length===3) return wake.promise
  }})
  const first = await call('voiceLearn',draft)
  at += 3600000
  identity = admin
  const pending = await call('voiceLearn',draft)
  ctx.person = false
  ctx.origin = calls[0].origin
  await assert.rejects(call('agent.voice-result',{...sample,id:first.learning.id}))
  ctx.person = true
  identity = member
  assert.equal((await call('voice',north)).learning.status,'failed')
  const retry = await call('voiceLearn',draft)
  identity = admin
  wake.reject(new Error('Wake interrupted'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(await call('voice',north),pending)
  identity = member
  const current = await call('voice',north)
  assert.equal(current.learning.id,retry.learning.id)
  assert.match(current.learning.error,/未回傳/)
})

test('personal learning uses the exact approved voice SQL',async t=>{
  const db = new DatabaseSync(':memory:')
  const exec = t.mock.method(db,'exec'), prepare = t.mock.method(db,'prepare')
  const {call} = setup(t,{db,person:()=>member})
  const statements = fn => fn.mock.calls.map(c=>c.arguments[0])
  assert.deepEqual(statements(exec).filter(sql=>sql.includes('outbox_voice')),[
    'CREATE TABLE IF NOT EXISTS outbox_voice (project_id TEXT PRIMARY KEY, profile TEXT NOT NULL)'
  ])
  exec.mock.resetCalls()
  prepare.mock.resetCalls()
  await call('voiceLearn',draft)
  await assert.rejects(call('voiceSave',{...draft,revision:5}))
  assert.deepEqual(new Set(statements(exec)),new Set(['BEGIN IMMEDIATE','COMMIT','ROLLBACK']))
  assert.deepEqual(new Set(statements(prepare)),new Set([
    'SELECT profile FROM outbox_voice WHERE project_id=?',
    `SELECT json_extract(payload,'$.service') AS service, json_extract(payload,'$.target') AS target
    FROM outbox_items WHERE project_id=? AND state='sent' ORDER BY created_at DESC LIMIT 200`,
    'INSERT INTO outbox_voice VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET profile=excluded.profile'
  ]))
})
