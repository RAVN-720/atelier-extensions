const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const dir=require('node:os').tmpdir()
const path=require('node:path')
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
      taskOutbox:{list:()=>[],messages:()=>({items:[message],pending:true}),names(refs){asked.push(refs);return {names:{},pending:false}}}}
  })
  const result=await commands['atelier-outbox.list']()
  assert.deepEqual([result.messages,result.namesPending],[[message],true])
  assert.deepEqual(asked,[[{projectId:'project',workspace:'sample-team.slack.com',ids:['U0SAMPLE1','C0SAMPLE1','C0SAMPLE2']}]])
  assert.equal(await commands['atelier-outbox.count'](),0)
  person=false
  await assert.rejects(commands['atelier-outbox.count']())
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
