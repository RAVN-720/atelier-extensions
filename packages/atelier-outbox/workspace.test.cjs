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
