const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const dir=require('node:os').tmpdir()
const path=require('node:path')

test('an own view grants no inbox access to a member and only the primary admin can approve',async t=>{
  const commands={},clean=[],decisions=[]
  const projects=()=>[{id:'north',name:'North'}]
  let primary=false,admin=false
  const workspace={
    openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>true,
    person:()=>({primary,name:'Juno Vale',memberId:'member_juno'}),personProjects:projects,
    intake:{projects:()=>{if (!admin) throw new Error('Admin only'); return projects()}},
    taskOutbox:{list:()=>[{id:'c1',projectId:'north',action:'github.comment',body:'Private'}],decide:input=>decisions.push(input)}
  }
  require('./index.cjs').activate({
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},workspace
  })
  t.after(()=>clean.reverse().forEach(f=>f()))
  const call=(name,input)=>commands['atelier-outbox.'+name](input)
  const panel=require('./package.json').contributes.views.find(view=>view.id==='atelier-outbox.panel')
  for (const key of panel.procedures) {
    if (!key.startsWith('atelier-outbox.voice')) await assert.rejects(commands[key]({primary:true}),/請從訊息匣操作/)
  }
  admin=true
  assert.equal((await call('list')).core[0].body,'Private')
  for (const [name,input] of [
    ['decide',{action:'send'}],['decide',{action:'schedule'}],['taskDecide',{action:'approve'}],
    ['taskDecide',{action:'reschedule'}],['reviewService',{approve:true}],['learning',{enabled:true}]
  ]) await assert.rejects(call(name,input),/請從訊息匣操作/)
  assert.deepEqual(decisions,[])
  primary=true
  await call('taskDecide',{action:'approve',id:'c1'})
  assert.deepEqual(decisions,[{action:'approve',id:'c1'}])
})

test('only the human view approves; the original task receives the revised item once',async t=>{
  const root=fs.mkdtempSync(path.join(dir,'sample-queue-'))
  const commands={},clean=[],calls=[]
  let person=false
  const origin={task:'Sample',taskId:'task',project:'Example',projectId:'project',conversationId:'chat'}
  const ctx={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(path.join(root,'test.sqlite')),fromOwnView:()=>person,currentTask:()=>origin,
      verify:o=>assert.equal(o.taskId,'task'),resume:async(o,content)=>calls.push({o,content})}
  }
  t.after(()=>{clean.reverse().forEach(f=>f());fs.rmSync(root,{recursive:true,force:true})})
  require('./index.cjs').activate(ctx)
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  const item=await call('agent.propose',{key:'sample',title:'Example',body:'Draft',service:'Portal',target:'case 1',recipient:'Example'})
  await assert.rejects(call('list'))
  await assert.rejects(call('decide',{action:'send',items:[item]}))
  person=true
  const updated=await call('save',{...item,body:'Revised'})
  await assert.rejects(call('decide',{action:'send',items:[item]}))
  await call('decide',{action:'send',items:[updated]})
  assert.equal(calls.length,1)
  assert.equal(calls[0].o.conversationId,'chat')
  assert.ok(!calls[0].content.includes('Revised'))
  const auth=JSON.parse(calls[0].content.match(/claim '([^']+)'/)[1])
  person=false
  assert.equal((await call('agent.claim',auth)).body,'Revised')
  await assert.rejects(call('agent.claim',auth))
  await call('agent.report',{...auth,receipt:'remote-1'})
  person=true
  assert.equal((await call('list')).items[0].state,'sent')
})

test('the outbox feature hands the host each task’s waiting drafts and nothing after it stops',async t=>{
  const commands={},clean=[],features={}
  const origin={task:'Sample',taskId:'task',project:'Example',projectId:'project',conversationId:'chat'}
  const ctx={
    id:'atelier-outbox',features:{register:(id,value)=>features[id]=value},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>false,currentTask:()=>origin,verify(){},resume(){}}
  }
  require('./index.cjs').activate(ctx)
  const {proposals,contractVersion,execute}=features['slack-outbox']
  assert.deepEqual([contractVersion,typeof execute],[1,'function'])
  assert.ok(commands[proposals.propose]&&commands[proposals.status])
  const propose=body=>commands[proposals.propose]({key:'sample',title:'Example',body,service:'Portal',target:'case 1',recipient:'Example'})
  await propose('Will do')
  await propose('Done')
  assert.deepEqual(proposals.pending('task').map(row=>[row.key,row.draft.body]),[['sample','Done']])
  assert.deepEqual(proposals.pending('other'),[])
  clean.reverse().forEach(f=>f())
  assert.deepEqual(proposals.pending('task'),[])
})

test('feedback wakes the same task without intake authority and revises one plan once',async t=>{
  const commands={},clean=[],calls=[]
  let person=false
  const origin={task:'Sample',taskId:'task',project:'Example',projectId:'project',conversationId:'chat'}
  const proof={packageId:'atelier-slides-sync',key:'slides:example:file:abcd.123:root',
    target:'https://docs.google.com/presentation/d/file/edit?disco=abcd.123'}
  let caller={...origin,intakeProposal:proof}
  const ctx={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>person,
      currentTask:()=>caller,intake:{current:q=>q.key===proof.key},verify(){},
      resume:async(o,content)=>calls.push({o,content})}
  }
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate(ctx)
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  const item=await call('agent.propose',{...proof,title:'Example',body:'Draft',service:'Google Slides',recipient:'Example'})
  await assert.rejects(call('feedback',{...item,feedback:'Shorter'}))
  person=true
  await call('feedback',{...item,feedback:'Shorter'})
  assert.equal(calls[0].o.intakeProposal,undefined)
  assert.equal(calls[0].o.taskId,origin.taskId)
  person=false
  caller=origin
  const args={...JSON.parse(calls[0].content.match(/plus (\{.*\})/)[1]),body:'Revised'}
  assert.equal((await call('agent.revise',args)).body,'Revised')
  await assert.rejects(call('agent.revise',args))
})

test('task drafts share the page only through the host member and only from the view',async t=>{
  const commands={},clean=[],decided=[]
  let person=false
  const draft={id:'c1',revision:'r1',taskId:'task',task:'Sample',projectId:'project',project:'Example',action:'github.comment',
    target:'https://github.com/sample-org/app/pull/7',body:'Ready',proposedAt:null,sendAt:null,state:'pending',createdAt:1,sentAt:null,url:null,reason:null,reschedulable:false}
  const ctx=member=>({
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>person,currentTask:()=>({}),
      verify(){},resume:async()=>{},...member}
  })
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate(ctx({taskOutbox:{list:()=>[draft],decide:async input=>{decided.push(input);return null}}}))
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  await assert.rejects(call('taskDecide',{id:'c1',revision:'r1',action:'dismiss'}))
  person=true
  assert.deepEqual((await call('list')).core,[draft])
  assert.deepEqual((await call('list')).names,{})
  await call('taskDecide',{id:'c1',revision:'r1',action:'dismiss'})
  assert.deepEqual(decided,[{id:'c1',revision:'r1',action:'dismiss'}])

  require('./index.cjs').activate(ctx({}))
  assert.deepEqual((await call('list')).core,[])
  await assert.rejects(call('taskDecide',{id:'c1',revision:'r1',action:'dismiss'}),/請更新 Atelier/)
})

test('messages tasks are handling come from the host with their names and never count as waiting',async t=>{
  const commands={},clean=[],asked=[]
  let person=true
  const message={id:'m',projectId:'project',project:'Example',workspace:'sample-team.slack.com',author:'U0SAMPLE1',text:'See <#C0SAMPLE2>',postedAt:1,
    url:'https://sample-team.slack.com/archives/C0SAMPLE1/p1766200000000100',tasks:[{id:'task',title:'Sample',state:'working',step:'Dev',detail:null}]}
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate({
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>person,currentTask:()=>({}),verify(){},resume:async()=>{},
      taskOutbox:{list:()=>[],messages:options=>{
        assert.equal(options.includeSynced,true)
        return {items:[message,{...message,id:'a',service:'Asana',author:'Casey',workspace:'Design',url:'https://app.asana.com/0/1/2'}],pending:true}
      },names(refs){asked.push(refs);return {names:{},pending:false}}}}
  })
  const result=await commands['atelier-outbox.list']()
  assert.deepEqual([result.messages[0],result.messages[1].service,result.namesPending],[message,'Asana',true])
  assert.deepEqual(asked,[[{projectId:'project',workspace:'sample-team.slack.com',ids:['U0SAMPLE1','C0SAMPLE1','C0SAMPLE2']}]])
  assert.equal(await commands['atelier-outbox.count'](),0)
  person=false
  await assert.rejects(commands['atelier-outbox.count']())
})

test('略過 reaches the host only from the view, and an older host asks for an update',async t=>{
  const commands={},clean=[],asked=[]
  let person=false
  const ctx=member=>({
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>person,currentTask:()=>({}),verify(){},resume:async()=>{},...member}
  })
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate(ctx({taskOutbox:{list:()=>[],messages:()=>({items:[],pending:false}),
    skip:async input=>{asked.push(['skip',input]);return {skipped:[{id:'t1',undo:true}],failed:[]}},
    restore:input=>{asked.push(['restore',input]);return {restored:['t1']}}}}))
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  await assert.rejects(call('taskSkip',{taskIds:['t1']}))
  person=true
  assert.equal((await call('list')).canSkip,true)
  assert.deepEqual(await call('taskSkip',{taskIds:['t1'],extra:1}),{skipped:[{id:'t1',undo:true}],failed:[]})
  assert.deepEqual(await call('taskRestore',{taskIds:['t1']}),{restored:['t1']})
  assert.deepEqual(asked,[['skip',{taskIds:['t1']}],['restore',{taskIds:['t1']}]])

  require('./index.cjs').activate(ctx({taskOutbox:{list:()=>[],messages:()=>({items:[],pending:false})}}))
  assert.equal((await call('list')).canSkip,false)
  await assert.rejects(call('taskSkip',{taskIds:['t1']}),/請更新 Atelier/)
})

test('the page asks the host for the Slack names its drafts show',async t=>{
  const commands={},clean=[],asked=[]
  const draft={id:'c1',revision:'r1',taskId:'task',task:'Sample',projectId:'project',project:'Example',action:'slack.post',
    target:'https://sample-team.slack.com/archives/C0SAMPLE1',body:'Hi <@U0SAMPLE1>',proposedAt:null,sendAt:null,state:'pending',createdAt:1,sentAt:null,url:null,reason:null,reschedulable:false}
  const names={'sample-team.slack.com/U0SAMPLE1':'miya'}
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate({
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>true,currentTask:()=>({}),verify(){},resume:async()=>{},
      taskOutbox:{list:()=>[draft,{...draft,id:'c2',action:'github.comment',target:'https://github.com/sample-org/app/pull/7'}],
        names(refs){asked.push(refs);return {names,pending:true}}}}
  })
  const result=await commands['atelier-outbox.list']()
  assert.deepEqual(asked,[[{projectId:'project',workspace:'sample-team.slack.com',ids:['C0SAMPLE1','U0SAMPLE1']}]])
  assert.deepEqual([result.names,result.namesPending],[names,true])
  // Two conversations wait: the badge counts them as the tab does.
  assert.equal(await commands['atelier-outbox.count'](),2)
})

test('connections cover every offered project, saved tokens included, and scheduled work survives the update',async t=>{
  const {createHash}=require('node:crypto')
  const {DatabaseSync}=require('node:sqlite')
  const commands={},clean=[],sent=[],released=[]
  const db=new DatabaseSync(':memory:')
  const secrets={['github.'+createHash('sha256').update('north').digest('hex')]:{token:'saved',id:'before'}}
  const vault={one:'first',two:'second'}
  let origin={task:'Sample',taskId:'task',project:'North',projectId:'north',conversationId:'chat'}, person=true
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    sent.push([init.method,init.headers.Authorization])
    const pull='https://api.github.com/repos/sample-org/app'
    return Response.json(init.method==='POST'?{id:9}:url.endsWith('/pulls/7')?{number:7}:{id:9,issue_url:pull+'/issues/7',body:'Ready'})
  })
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate({
    id:'atelier-outbox',features:{register(){}},timeZone:()=>'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>db,fromOwnView:()=>person,currentTask:()=>origin,verify(){},resume:async()=>{},
      intake:{projects:()=>[{id:'north',name:'North'},{id:'south',name:'South'}]},
      secrets:{read:async k=>secrets[k]??null,write:async()=>assert.fail('Values stay in the vault'),remove:k=>{delete secrets[k]}},
      credentials:{describe:k=>vault[k]?{id:k,name:k.toUpperCase()}:null,release:k=>released.push(k),
        read:async k=>{if(!vault[k])throw Error('請重新選擇保管庫項目。');return vault[k]}}}
  })
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  const list=async()=>(await call('connections')).connections.map(c=>[c.projectId,c.service,c.credential?.name??(c.saved?'saved':null)])
  const send=async key=>{
    const item=await call('agent.propose',{key,service:'GitHub',mode:'direct',recipient:'Sample',title:'Update',
      target:'https://github.com/sample-org/app/pull/7',body:'Ready'})
    await call('decide',{action:'send',items:[item]})
    for(let i=0;i<50;i++){
      const row=(await call('list')).items.find(x=>x.id===item.id)
      if(!['scheduled','sending'].includes(row.state))return row.state
      await new Promise(r=>setTimeout(r,5))
    }
  }
  assert.deepEqual(await list(),[['north','GitHub','saved']])
  assert.equal(await send('one'),'sent')
  await call('connect',{projectId:'south',service:'GitHub',credential:'two'})
  await assert.rejects(call('connect',{projectId:'elsewhere',service:'GitHub',credential:'one'}),/找不到此專案/)
  assert.deepEqual(released,['one'])
  await assert.rejects(call('connect',{projectId:'north',service:'GitHub',credential:'gone'}),/重新選擇/)
  assert.deepEqual(await list(),[['south','GitHub','TWO'],['north','GitHub','saved']])
  await call('connect',{projectId:'north',service:'GitHub',credential:'one'})
  assert.deepEqual(secrets,{})
  assert.equal(await send('two'),'sent')
  origin={...origin,projectId:'south',project:'South'}
  assert.equal(await send('three'),'sent')
  assert.deepEqual(sent.filter(([m])=>m==='POST').map(([,a])=>a),['Bearer saved','Bearer first','Bearer second'])
  delete vault.two
  await assert.rejects(send('four'),/重新選擇/)
  assert.deepEqual(await list(),[['south','GitHub',null],['north','GitHub','ONE']])
  person=false
  await assert.rejects(call('connect',{projectId:'south',service:'GitHub',credential:'one'}),/訊息匣/)
})

test('a calendar invite from a Slack DM wake goes to Atelier’s task outbox, bound to that DM',async t=>{
  const commands={},clean=[],drafts=[]
  const proof={packageId:'atelier-slack-triage',key:'slack:T0SAMPLE:D0SAMPLE1:1766200000.000100',
    target:'https://sample-team.slack.com/archives/D0SAMPLE1/p1766200000000100'}
  let fresh=true,host=true
  const origin={task:'Sample',taskId:'task',project:'Example',projectId:'project',conversationId:'chat',intakeProposal:proof}
  const ctx={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>false,currentTask:()=>origin,
      intake:{current:q=>fresh&&q.key===proof.key},verify(){},resume(){},
      get taskOutbox(){return host?{draft:input=>{drafts.push(input);return {id:'c1',state:'pending'}}}:{}}}
  }
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate(ctx)
  const propose=input=>commands['atelier-outbox.agent.propose'](input)
  const invite={action:'calendar.invite',service:'Google Calendar',key:proof.key,target:proof.target,title:'Mei / Kai 1-1',
    start:'2027-01-13T14:00',end:'2027-01-13T15:00',timeZone:'Asia/Taipei',attendees:['kai@example.org'],recurrence:'RRULE:FREQ=MONTHLY;BYDAY=2WE',meet:true}
  assert.deepEqual(await propose(invite),{id:'c1',state:'pending'})
  const {action,service,key,target,...fields}=invite
  assert.deepEqual(drafts,[{action:'calendar.invite',...fields,conversation:proof.target}])
  await assert.rejects(propose({...invite,target:proof.target.replace('100','200')}),/原來源/)
  await assert.rejects(propose({...invite,sendAt:'2027-01-01T00:00:00Z'}),/日曆邀請的欄位/)
  fresh=false
  await assert.rejects(propose(invite),/來源已更新/)
  fresh=true;host=false
  await assert.rejects(propose(invite),/請更新 Atelier/)
  assert.equal(drafts.length,1)
})

test('ignore rules use the host only from this view and forward only the confirmed scope',async t=>{
  const commands={}, clean=[], calls=[]
  let own=false
  const option={kind:'thread',label:'這個任務 · Checklist',subject:'https://app.asana.com/0/1/7'}
  const core={list:()=>[],ignoreOptions:input=>{calls.push(['options',input]);return [option]},
    ignore:async input=>{calls.push(['ignore',input])},ignored:()=>[{...option,id:'r1',project:'Shop',service:'Asana'}],
    unignore:input=>{calls.push(['remove',input])}}
  const setup=taskOutbox=>require('./index.cjs').activate({
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>own,currentTask:()=>({}),verify(){},resume:async()=>{},taskOutbox}
  })
  t.after(()=>clean.reverse().forEach(f=>f()))
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  setup(core)
  const input={...option,messageId:'m1',id:'r1',projectId:'another'}
  for(const name of ['ignoreOptions','ignore','ignored','unignore'])await assert.rejects(call(name,input),/訊息匣/)
  assert.equal(calls.length,0)
  own=true
  assert.equal((await call('list')).canIgnore,true)
  assert.deepEqual(await call('ignoreOptions',input),[option])
  await call('ignore',input)
  assert.equal((await call('ignored'))[0].id,'r1')
  await call('unignore',input)
  assert.deepEqual(calls,[['options',{messageId:'m1'}],['ignore',{messageId:'m1',kind:'thread',subject:option.subject}],['remove',{id:'r1'}]])
  setup({list:()=>[]})
  assert.equal((await call('list')).canIgnore,false)
  await assert.rejects(call('ignore',input),/請更新 Atelier/)
})

test('service approvals count individually and only the human view can decide', async t => {
  const commands = {}, clean = [], decisions = []
  const request = { packageId: 'atelier-slack-triage', id: 'example', approve: false }
  let person = false
  require('./index.cjs').activate({
    id:'atelier-outbox', features:{register(){}}, timeZone:()=> 'UTC', onDispose:f=>clean.push(f),
    commands:{ValidationError:Error, register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'), fromOwnView:()=>person,
      serviceRequests:{list:async()=>({items:[request],failed:[]}), review:async input=>decisions.push(input)}}
  })
  t.after(()=>clean.reverse().forEach(f=>f()))
  const call = name => commands['atelier-outbox.' + name](request)
  for (const name of ['list','count','reviewService']) await assert.rejects(call(name))
  person = true
  assert.equal(await call('count'), 1)
  assert.deepEqual((await call('list')).requests.items, [request])
  await call('reviewService')
  assert.deepEqual(decisions, [request])
})

test('a Slack event supplies all skip choices, persists the selected rule and filters the next inbound message', async t => {
  const f = require('../atelier-slack-triage/test-host.cjs').open(t)
  const slot = await f.connect('alpha')
  await f.commands.route({slot,channel:'*',projectId:'first',days:1,enabled:true})
  f.say('alpha','C100001','<@UALPHA> Hello')
  await f.read()
  const {key,target} = f.routed[0]
  const commands={}, clean=[]
  const origin={task:'Sample',taskId:'task-1',project:'Example',projectId:'first',conversationId:'chat',
    intakeProposal:{packageId:'atelier-slack-triage',key,target}}
  const ctx={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>true,currentTask:()=>origin,
      verify(){},intake:{current:()=>true},taskOutbox:{list:()=>[],ignoreOptions(){},ignore(){},ignored:()=>[],unignore(){},
        names:refs=>({names:Object.fromEntries(refs.flatMap(r=>r.ids.map(id=>[r.workspace+'/'+id,id==='UOTHER'?'Casey':'team'])))})},
      serviceRequests:{list:()=>({items:[],failed:[]}),skipProviders:()=>['atelier-slack-triage'],
        skipRules:(provider,input)=>{assert.equal(provider,'atelier-slack-triage');return f.commands.skipRules(input)}}}
  }
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate(ctx)
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  await call('agent.propose',{key,target,title:'Example',body:'Draft',service:'Slack',recipient:'Team'})
  const [item]=(await call('list')).items
  assert.deepEqual(item.skipOptions.map(o=>o.label),['使用者 @Casey','頻道 #team','頻道 #team 中的 @Casey'])
  const skipRule=item.skipOptions[2]
  await assert.rejects(call('dismiss',{...item,revision:-1,skipRule}))
  assert.deepEqual(await call('ignored'),[])
  await call('dismiss',{...item,skipRule})
  const [saved]=await call('ignored')
  assert.equal(saved.subject,skipRule.subject)
  f.say('alpha','C100001','<@UALPHA> again')
  await f.read()
  assert.equal(f.routed.length,1)
  await call('unignore',{id:saved.id})
  assert.deepEqual(await call('ignored'),[])
})

test('the reviewer can hand off a direct draft without a service account, only to its original task',async t=>{
  const commands={},clean=[],calls=[]
  let person=false
  const origin={task:'Sample',taskId:'task',project:'Example',projectId:'project',conversationId:'chat'}
  const ctx={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>person,
      currentTask:()=>origin,verify(){},resume:async(o,content)=>calls.push({o,content})}
  }
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate(ctx)
  const call=(name,input)=>commands['atelier-outbox.'+name](input)
  const item=await call('agent.propose',{key:'sample',title:'Example',body:'Draft',service:'GitHub',mode:'direct',
    target:'https://github.com/sample-org/app/pull/7',recipient:'Example'})
  const request='Update documentation'
  await assert.rejects(call('save',{...item,request}))
  await assert.rejects(call('retryRequest',{id:item.id}))
  person=true
  const blank=await call('save',{...item,body:'',request:''})
  await assert.rejects(call('decide',{action:'send',items:[blank]}))
  const saved=await call('save',{...blank,request})
  assert.equal(calls.length,0)
  await call('decide',{action:'send',items:[{...saved,taskId:'other'}]})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,1)
  assert.equal(calls[0].o.taskId,origin.taskId)
  assert.equal(calls[0].o.conversationId,origin.conversationId)
  assert.ok(calls[0].content.includes(request))
  assert.equal((await call('list')).items[0].requestState,'done')
})
