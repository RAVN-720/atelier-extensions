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
