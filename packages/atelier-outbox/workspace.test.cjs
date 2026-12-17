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

test('only the workspace view opts in; automatic wakes require fresh Slack evidence and a one-time claim', async t=>{
  t.mock.timers.enable({apis:['Date','setInterval'],now:1700000060000})
  const commands={},clean=[],calls=[]
  let person=false
  const origin={task:'Example',taskId:'task',project:'Notes',projectId:'notes',conversationId:'chat'}
  const scope={projectId:'notes',workspace:'blue-notes.slack.com',enabled:true}
  const ctx={
    id:'atelier-outbox',features:{register(){}},timeZone:()=> 'UTC',onDispose:f=>clean.push(f),
    commands:{ValidationError:Error,register:(k,f)=>commands[k]=f},
    workspace:{openStore:()=>new (require('node:sqlite').DatabaseSync)(':memory:'),fromOwnView:()=>person,currentTask:()=>origin,
      verify:o=>assert.equal(o.taskId,origin.taskId),resume:async(o,content)=>calls.push({o,content})}
  }
  t.after(()=>clean.reverse().forEach(f=>f()))
  require('./index.cjs').activate(ctx)
  const call=(k,v)=>commands['atelier-outbox.'+k](v)
  const propose=n=>{
    const key='slack-dm-'+n.toString(16).padStart(64,'0')
    const target='https://blue-notes.slack.com/archives/D12345678/p170000000000000'+n
    origin.intakeProposal={packageId:'atelier-slack-triage',key,target}
    return call('agent.propose',{key,target,title:'Example',body:'收到，謝謝！',service:'Slack',
      recipient:'Sample',category:'received',risk:'low'})
  }
  const items=await Promise.all([1,2,3].map(propose))
  await assert.rejects(call('learning',scope))
  person=true
  assert.equal((await call('list')).learning[0].enabled,false)
  assert.equal((await call('learning',scope)).enabled,true)
  for (const item of items) {
    await call('decide',{action:'send',items:[item]})
    await new Promise(resolve=>setImmediate(resolve))
  }
  assert.equal(calls.length,3)
  assert.match(calls[0].content,/A person approved/)
  assert.match(calls[0].content,/freshly read both the DM and the original thread/)
  assert.doesNotMatch(calls[0].content,/requests for leave|approved automatically/)
  person=false
  const next=await propose(4)
  assert.equal(next.automatic,true)
  await assert.rejects(call('learning',{...scope,enabled:false}))
  t.mock.timers.tick(59999)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,3)
  t.mock.timers.tick(1)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,4)
  const wake=calls.at(-1).content
  assert.match(wake,/approved automatically/)
  assert.match(wake,/freshly read both the DM and the original thread/)
  assert.match(wake,/already answered/)
  assert.match(wake,/requests for leave, permissions or approvals/)
  assert.ok(!wake.includes(next.target) && !wake.includes(next.body))
  const auth=JSON.parse(wake.match(/claim '([^']+)'/)[1])
  assert.equal((await call('agent.claim',auth)).automatic,true)
  await assert.rejects(call('agent.claim',auth))
  await call('agent.report',{...auth,reason:'Newer reply'})
  person=true
  assert.equal((await call('list')).learning[0].streaks.received,0)
})
