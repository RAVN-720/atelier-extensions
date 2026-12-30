const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {JSDOM}=require('jsdom')

async function waitFor(read){
  for(let i=0; i<160; i++){
    const result=read()
    if(result)return result
    await new Promise(resolve=>setTimeout(resolve,15))
  }
  assert.fail('Expected UI did not appear')
}

function mount(t,bridge,view={script:'dist/view.js'},width=1024){
  const dom=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true})
  const w=dom.window
  w.CSS ??= {escape:value=>String(value),supports:()=>false}
  t.after(()=>w.close())
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  w.atelierView={onState(cb){cb({active:true});return ()=>{}},emit(){},...bridge}
  w.innerWidth=width
  w.eval(readFileSync(__dirname+'/'+view.script,'utf8'))
  const $=selector=>w.document.querySelector(selector)
  const all=selector=>[...w.document.querySelectorAll(selector)]
  const button=text=>all('button').find(b=>b.textContent===text)
  const type=(box,value)=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box),'value').set.call(box,value)
    box.dispatchEvent(new w.Event('input',{bubbles:true}))
  }
  return {w,$,all,button,type}
}

const thread='https://sample-team.slack.com/archives/C0SAMPLE1/p1766200000000100'

test('drafts for one conversation share a row; edits autosave and a batch confirms exact revisions',async t=>{
  const items=[0,1].map(id=>({projectId:'cloud',project:'Cloud',id:String(id),task:'Sample',taskId:'task',
    revision:1,service:'Slack',recipient:'Example',target:thread,title:'Reply '+id,context:'When is the release?',
    body:'Hello '+id,attachments:[],mode:'agent',state:'pending',createdAt:1000+id}))
  items.push({projectId:'leaf',project:'Leaf',id:'2',task:'Other',taskId:'other',revision:1,service:'Desk',recipient:'Desk',
    target:'Case 2',title:'Case',body:'Hi',attachments:[],mode:'agent',state:'pending',createdAt:900})
  const decisions=[]
  const {$,all,button,type,w}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:structuredClone(items),timeZone:'Asia/Taipei'}
      if(path==='atelier-outbox.save'){
        const row=items[input.id]
        assert.equal(row.revision,input.revision)
        row.revision++
        row.body=input.body
        return {...row}
      }
      if(path==='atelier-outbox.decide'){decisions.push(JSON.parse(JSON.stringify(input)));return {items:[]}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  await waitFor(()=>all('.thread-row').length===2)
  assert.deepEqual(all('.group-title strong').map(el=>el.textContent),['Cloud','Leaf'])
  assert.equal($('.thread-row .count').textContent,'2')
  assert.match($('.thread .agent-notes').textContent,/When is the release\?/)
  assert.equal(all('.thread textarea.body').length,2)
  const box=$('.thread textarea.body')
  type(box,'Changed')
  box.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  await waitFor(()=>items[0].revision===2)
  all('.thread-row input[type=checkbox]')[0].click()
  ;(await waitFor(()=>button('依建議時間排程'))).click()
  const dialog=await waitFor(()=>$('dialog'))
  assert.equal(decisions.length,0)
  assert.match(dialog.textContent,/Changed/)
  assert.match(dialog.textContent,/Hello 1/)
  $('dialog footer .primary').click()
  await waitFor(()=>decisions.length)
  assert.equal(decisions.length,1)
  assert.equal(decisions[0].action,'schedule')
  assert.ok(decisions[0].sendAt>Date.now())
  assert.deepEqual(decisions[0].items,[{id:'0',revision:2},{id:'1',revision:1}])
})

test('a task draft is approved through its approval form with edited text and a chosen time; its task opens from the pill',async t=>{
  const proposed=Date.now()+5*3600000
  const base={taskId:'task-c',task:'Preview check',projectId:'cloud',project:'Cloud',sendAt:null,state:'pending',sentAt:null,url:null,reason:null,reschedulable:false}
  const core=[{...base,id:'c1',revision:'d:pending:0:0',action:'github.comment',target:'https://github.com/sample-org/app/pull/7',
    body:'Looks good',proposedAt:null,createdAt:Date.now()-60000},
  {...base,id:'c2',revision:'e:pending:0:0',action:'slack.post',target:thread,body:'Reminder later',proposedAt:proposed,createdAt:Date.now()-30000}]
  const decided=[],opened=[]
  const {$,all,button,type}=mount(t,{
    emit(kind,id){opened.push([kind,id])},
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],core:structuredClone(core),timeZone:'Asia/Taipei'}
      if(path==='atelier-outbox.taskDecide'){decided.push(JSON.parse(JSON.stringify(input)));return null}
      assert.fail('Unexpected procedure '+path)
    }
  })
  await waitFor(()=>all('.thread-row').length===2)
  assert.equal($('.thread-row strong').textContent,'回覆 Slack 討論串')
  $('.task-pill').click()
  assert.deepEqual(opened,[['openTask','task-c']])
  assert.match($('.split-send .btn').textContent,/^核准，.*送出$/)
  $('.split-arrow').click()
  const menu=await waitFor(()=>$('.send-menu'))
  assert.match(menu.querySelector('[aria-checked=true]').textContent,/Agent 建議/)
  all('.send-menu [role=menuitemradio]').find(b=>b.textContent.includes('明天 09:00')).click()
  await waitFor(()=>decided.length)
  assert.equal(decided[0].id,'c2')
  assert.equal(decided[0].revision,'e:pending:0:0')
  assert.equal(decided[0].action,'approve')
  assert.ok(decided[0].sendAt>Date.now())
  all('.thread-row > button, .thread-row button[aria-current]').at(-1).click()
  const box=await waitFor(()=>{const b=$('.thread textarea.body');return b&&b.value==='Looks good'&&b})
  type(box,'Looks good, merging')
  await waitFor(()=>{const b=button('核准並送出');return b&&!b.disabled})
  button('核准並送出').click()
  await waitFor(()=>decided.length===2)
  assert.deepEqual(decided[1],{id:'c1',revision:'d:pending:0:0',action:'approve',sendAt:null,body:'Looks good, merging'})
})

function asanaDraft(t,changes=[{}]){
  const core=changes.map((change,i)=>({id:'c'+(i+1),revision:'d:pending:0:0',taskId:'t',task:'Docs',projectId:'p',project:'P',action:'asana.comment',
    target:'https://app.asana.com/0/1/2',body:'<body>Done <strong>today</strong></body>',proposedAt:null,sendAt:null,state:'pending',
    createdAt:100+i,sentAt:null,url:null,reason:null,reschedulable:false,...change}))
  const decided=[]
  const ui=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],core:structuredClone(core),timeZone:'UTC'}
      if(path==='atelier-outbox.taskDecide'){decided.push(JSON.parse(JSON.stringify(input)));core.length=0;return null}
      assert.fail('Unexpected procedure '+path)
    }
  })
  return {...ui,decided}
}

test('an Asana comment edits as text and approves escaped HTML with its link intact',async t=>{
  const link='<a href="https://example.org/guide">Guide</a>'
  const {$,button,type,decided}=asanaDraft(t,[{body:'<body>'+link+' is ready</body>'}])
  const box=await waitFor(()=>$('.thread textarea.body'))
  assert.equal(box.value,'Guide is ready')
  assert.equal(box.readOnly,false)
  type(box,'Guide is ready & <reviewed>')
  button('核准並送出').click()
  await waitFor(()=>decided.length)
  assert.deepEqual(decided,[{id:'c1',revision:'d:pending:0:0',action:'approve',sendAt:null,
    body:'<body>'+link+' is ready &amp; &lt;reviewed&gt;</body>'}])
})

test('a scheduled batch previews Asana description edits and leaves the untouched comment intact',async t=>{
  const {$,button,type,all,decided}=asanaDraft(t,[{action:'asana.description'}, {body:'<body><em>Already checked</em></body>'}])
  await waitFor(()=>all('.thread textarea.body').length===2)
  type($('.thread textarea.body'),'Finished today')
  $('.rail input[type=checkbox]').click()
  ;(await waitFor(()=>button('依建議時間排程'))).click()
  const dialog=await waitFor(()=>$('dialog'))
  assert.match(dialog.textContent,/Finished today/)
  assert.match(dialog.textContent,/Already checked/)
  assert.doesNotMatch(dialog.textContent,/<strong>|<body>/)
  assert.equal(decided.length,0)
  $('dialog footer .primary').click()
  await waitFor(()=>decided.length===2)
  assert.ok(decided.every(d=>d.action==='approve'&&d.sendAt>Date.now()))
  assert.equal(decided.find(d=>d.id==='c1').body,'<body>Finished <strong>today</strong></body>')
  assert.equal(Object.hasOwn(decided.find(d=>d.id==='c2'),'body'),false)
})

test('clearing an Asana draft cannot approve a body containing just tags',async t=>{
  const {$,button,type,decided}=asanaDraft(t)
  const box=await waitFor(()=>$('.thread textarea.body'))
  type(box,'  \n ')
  await waitFor(()=>button('核准並送出').disabled)
  assert.ok($('.split-arrow').disabled)
  assert.equal(box.value.trim(),'')
  $('.rail input[type=checkbox]').click()
  ;(await waitFor(()=>button('立即送出'))).click()
  const confirm=await waitFor(()=>$('dialog footer .primary'))
  assert.ok(confirm.disabled)
  confirm.click()
  assert.equal(decided.length,0)
})

test('sent comments and non-message Asana actions stay outside the text editor',async t=>{
  const {$,all}=asanaDraft(t,[{state:'sent',sentAt:200},{action:'asana.complete',body:null},{action:'asana.assign',body:null}])
  await waitFor(()=>all('.thread .draft').length===2)
  assert.equal($('.thread .msg.mine p').textContent,'Done today')
  assert.equal($('.thread textarea.body'),null)
})

test('feedback returns a task draft without approving local text edits',async t=>{
  const {$,button,type,decided}=asanaDraft(t)
  const box=await waitFor(()=>$('.thread textarea.body'))
  assert.equal(box.value,'Done today')
  type(box,'Partial edit')
  button('請 Agent 修改').click()
  type($('[aria-label="給 Agent 的修改意見"]'),'Shorter')
  ;(await waitFor(()=>{const b=button('送出意見');return b&&!b.disabled&&b})).click()
  await waitFor(()=>decided.length)
  assert.deepEqual(decided,[{id:'c1',revision:'d:pending:0:0',action:'revise',feedback:'Shorter'}])
  await waitFor(()=>$('.empty'))
})

test('sending during a pending save uses the revision returned for the last edit',async t=>{
  const item={projectId:'p',project:'Sample',taskId:'t',task:'Docs',id:'1',revision:1,service:'Asana',recipient:'Example',
    target:'https://app.asana.com/0/1/2',title:'Reply',body:'First draft',attachments:[],mode:'direct',state:'pending',createdAt:1}
  const decided=[]
  let finish
  const {$,button,type,w}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items:[item],timeZone:'UTC'})
      if(path==='atelier-outbox.save'){
        assert.equal(input.body,'Final draft')
        await new Promise(resolve=>{finish=resolve})
        return {...item,body:input.body,revision:2}
      }
      if(path==='atelier-outbox.decide'){decided.push(JSON.parse(JSON.stringify(input)));return {items:[]}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const box=await waitFor(()=>$('.thread textarea.body'))
  type(box,'Final draft')
  box.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  await waitFor(()=>finish)
  button('核准並送出').click()
  await waitFor(()=>button('核准並送出').disabled||decided.length)
  assert.equal(decided.length,0)
  finish()
  await waitFor(()=>decided.length)
  assert.deepEqual(decided,[{action:'send',items:[{id:'1',revision:2}]}])
})

for (const field of ['body','request']) test('a batch never approves a replacement '+field+' that arrived during review',async t=>{
  const item={projectId:'p',project:'Sample',taskId:'t',task:'Docs',id:'1',revision:1,service:'Asana',recipient:'Example',
    target:'https://app.asana.com/0/1/2',title:'Reply',body:'Reviewed draft',request:'Reviewed instruction',attachments:[],mode:'direct',state:'pending',createdAt:1}
  const decided=[]
  let notify
  const {$,button}=mount(t,{
    onState(cb){notify=cb;cb({active:true,revision:1});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items:[item],timeZone:'UTC'})
      if(path==='atelier-outbox.decide'){decided.push(input);return {items:[]}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  ;(await waitFor(()=>$('.rail input[type=checkbox]'))).click()
  ;(await waitFor(()=>button('立即送出'))).click()
  const dialog=await waitFor(()=>$('dialog'))
  assert.match(dialog.textContent,/Reviewed draft/)
  assert.match(dialog.textContent,/Reviewed instruction/)
  item[field]='Replacement draft'
  item.revision++
  notify({active:true,revision:2})
  await waitFor(()=>$(field==='body'?'.thread textarea.body':'[data-part=request] textarea').value===item[field])
  assert.doesNotMatch(dialog.textContent,/Replacement draft/)
  $('dialog footer .primary').click()
  await waitFor(()=>$('dialog [role=alert]')||decided.length)
  assert.equal(decided.length,0)
})

test('an older host without task drafts shows the package queue alone',async t=>{
  const {all,$}=mount(t,{
    async call(path){
      if(path==='atelier-outbox.list')return {items:[{projectId:'p',project:'P',id:'1',task:'T',taskId:'t',revision:1,service:'Desk',recipient:'Desk',
        target:'Case',title:'Case',body:'Hi',attachments:[],mode:'agent',state:'pending',createdAt:1}],timeZone:'UTC'}
      assert.fail('Unexpected procedure '+path)
    }
  })
  await waitFor(()=>all('.thread-row').length===1)
  assert.equal($('.task-pill span').textContent,'T')
})

test('private drafts display category and opt-in progress across refresh; automatic sends cancel from 已排程', async t=>{
  const rule={projectId:'p',workspace:'example.slack.com',enabled:false,streaks:{availability:0,thanks:0,received:0}}
  const item={projectId:'p',project:'Sample',taskId:'task',task:'Inbox',id:'1',revision:1,service:'Slack',recipient:'A',title:'Update',
    target:'https://example.slack.com/archives/D0SAMPLE/p1766200000000100',
    workspace:rule.workspace,category:'availability',eligible:true,mode:'agent',state:'pending',body:'Hello',attachments:[],createdAt:1}
  let notify
  const decisions=[]
  const {$,button,all}=mount(t,{
    onState(cb){notify=cb;cb({active:true});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({learning:[rule],items:[item],timeZone:'Asia/Taipei'})
      if(path==='atelier-outbox.learning'){
        assert.deepEqual(JSON.parse(JSON.stringify(input)),{projectId:'p',workspace:rule.workspace,enabled:true})
        rule.enabled=true
        return structuredClone(rule)
      }
      if(path==='atelier-outbox.decide'){decisions.push(input.action);return {items:[]}}
      assert.fail('Unexpected call '+path)
    }
  })
  await waitFor(()=>button('核准規則'))
  assert.match($('.dm-state').textContent,/行程與出勤/)
  button('核准規則').click()
  await waitFor(()=>$('.learning .primary'))
  $('.learning .primary').click()
  await waitFor(()=>button('關閉並清除次數'))
  const panel=$('.learning')
  rule.streaks.availability=2
  notify({active:true,revision:2})
  await waitFor(()=>panel.textContent.includes('2 / 3'))
  assert.equal($('.learning'),panel)
  $('dialog .icon-btn').click()
  await waitFor(()=>!$('dialog'))
  item.state='scheduled';item.automatic=true;item.sendAt=Date.now()+60000;item.revision++
  notify({active:true,revision:3})
  ;(await waitFor(()=>all('[role=tab]').find(b=>b.textContent==='已排程1'))).click()
  ;(await waitFor(()=>button('取消自動送出'))).click()
  await waitFor(()=>decisions.length)
  assert.deepEqual(decisions,['cancel'])
})

test('a batch across Slack workspaces decides each workspace separately',async t=>{
  const items=['east','west'].map((id,i)=>({id,projectId:'p',project:'Ops',taskId:id,task:'Inbox',workspace:id+'.slack.com',
    category:'received',revision:1,service:'Slack',recipient:'Example '+id,title:'Receipt',target:'https://'+id+'.slack.com/archives/D0'+i+'/p1766200000000100',
    body:'Hello',attachments:[],mode:'direct',state:'pending',createdAt:i}))
  const decisions=[]
  const {$,button}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items,timeZone:'UTC'})
      if(path==='atelier-outbox.decide'){decisions.push(JSON.parse(JSON.stringify(input)));return {items:[]}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  await waitFor(()=>$('.rail input[type=checkbox]'))
  $('.rail input[type=checkbox]').click()
  ;(await waitFor(()=>$('.bar') && button('立即送出'))).click()
  await waitFor(()=>$('dialog footer .primary'))
  $('dialog footer .primary').click()
  await waitFor(()=>decisions.length===2)
  assert.deepEqual(decisions.map(d=>d.items.map(i=>i.id)).sort(),[['east'],['west']])
  assert.ok(decisions.every(d=>d.action==='send'))
})

test('connections list each account with its project and vault item; a new one names project, service and item',async t=>{
  const saved={projectId:'west',service:'Slack',workspace:'west.slack.com',userId:'UWEST',saved:true}
  const state={projects:[{id:'east',name:'East'},{id:'west',name:'West'}],
    workspaces:[{projectId:'east',workspace:'east.slack.com'},{projectId:'west',workspace:'west.slack.com'}],
    connections:[{projectId:'east',service:'GitHub',credential:{id:'g1',name:'EAST_TOKEN',projectName:null}},saved]}
  const calls=[],titles=[]
  let picked={id:'g2',name:'PICKED'}
  const {$,all,button,w}=mount(t,{
    async requestHost(kind,{title}){assert.equal(kind,'pick-credential');titles.push(title);return picked},
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],timeZone:'UTC'}
      if(path==='atelier-outbox.connections')return structuredClone(state)
      if(path==='atelier-outbox.connect'){calls.push(JSON.parse(JSON.stringify(input)));return {}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const change=async(label,value)=>{
    const box=()=>all('.connections label').find(l=>l.textContent.startsWith(label))?.querySelector('select')
    const el=await waitFor(()=>{const b=box();return b&&!b.disabled&&b})
    el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}))
  }
  const idle=()=>waitFor(()=>button('更換')&&!button('更換').disabled)
  ;(await waitFor(()=>$('.top [aria-label="直接送出設定"]'))).click()
  const rows=await waitFor(()=>all('.connections section').length===3&&all('.connections section'))
  assert.match(rows[0].textContent,/East · GitHub.*EAST_TOKEN · 全域/)
  assert.match(rows[1].textContent,/West · Slack.*west\.slack\.com · UWEST.*先前儲存的權杖/)
  assert.equal($('.connections input'),null)
  rows[1].querySelector('.btn').click()
  await waitFor(()=>calls.length===1)
  await idle()
  assert.ok(button('選擇保管庫項目').disabled)
  await change('專案','east')
  await waitFor(()=>all('.connections option').some(o=>o.textContent==='Asana'))
  assert.equal(all('.connections option').some(o=>o.textContent==='GitHub'),false)
  await change('服務','Slack')
  await change('Slack 工作區','east.slack.com')
  await waitFor(()=>!button('選擇保管庫項目').disabled)
  picked=null
  button('選擇保管庫項目').click()
  await new Promise(r=>setTimeout(r,20))
  assert.equal(calls.length,1)
  picked={id:'g3',name:'NEXT'}
  button('選擇保管庫項目').click()
  await waitFor(()=>calls.length===2)
  await idle()
  button('移除連線').click()
  ;(await waitFor(()=>button('確認移除'))).click()
  await waitFor(()=>calls.length===3)
  assert.deepEqual(calls,[
    {projectId:'west',service:'Slack',workspace:'west.slack.com',credential:'g2'},
    {projectId:'east',service:'Slack',workspace:'east.slack.com',credential:'g3'},
    {projectId:'east',service:'GitHub',credential:null}])
  assert.equal(titles[0],'選擇 Slack 權杖')
})

test('a failed decision looks like an error, stays until closed, and opens 直接送出設定 when the DM has no account',async t=>{
  const items=[{id:'east',projectId:'p',project:'Ops',taskId:'east',task:'Inbox',workspace:'east.slack.com',category:'received',revision:1,service:'Slack',
    recipient:'Example',title:'Receipt',target:'https://east.slack.com/archives/D01/p1766200000000100',body:'Hello',attachments:[],mode:'direct',state:'pending',createdAt:1}]
  let refusal=Object.assign(new Error('找不到能回覆這則私訊的 Slack 帳號，請在「直接送出設定」連接收到私訊的帳號。'),{code:'slack_account_missing'})
  const {$,button}=mount(t,{
    async call(path){
      if(path==='atelier-outbox.list')return structuredClone({items,timeZone:'UTC'})
      if(path==='atelier-outbox.decide')throw refusal
      if(path==='atelier-outbox.connections')return {projects:[{id:'p',name:'Ops'}],workspaces:[],connections:[{projectId:'p',service:'Slack',workspace:'east.slack.com',userId:'UEAST',
        credential:{id:'s1',name:'EAST_TOKEN',projectName:null,sharedBy:{id:'atelier-slack-triage',name:'Slack 同步'}}}]}
      assert.fail('Unexpected procedure '+path)
    }
  })
  await waitFor(()=>{const b=button('核准並送出');return b&&!b.disabled})
  button('核准並送出').click()
  const toast=await waitFor(()=>$('.toast[data-tone=bad]'))
  assert.equal(toast.getAttribute('role'),'alert')
  assert.match(toast.textContent,/直接送出設定/)
  await new Promise(r=>setTimeout(r,2800))
  assert.ok($('.toast[data-tone=bad]'))
  ;[...toast.querySelectorAll('button')].find(b=>b.textContent==='直接送出設定').click()
  assert.match((await waitFor(()=>$('.connections section'))).textContent,/EAST_TOKEN · 全域 · 來自 Slack 同步/)
  await waitFor(()=>!$('.toast'))
  // Other failures are errors too, without the shortcut.
  $('dialog [aria-label="關閉"]').click()
  await waitFor(()=>!$('dialog'))
  refusal=new Error('訊息已變更，請重新確認。')
  await waitFor(()=>{const b=button('核准並送出');return b&&!b.disabled})
  button('核准並送出').click()
  const plain=await waitFor(()=>$('.toast[data-tone=bad]'))
  assert.equal([...plain.querySelectorAll('button')].some(b=>b.textContent==='直接送出設定'),false)
})

test('review a bound plan, remove a follow-up and confirm only what remains', async t=>{
  const plan={projectId:'p',project:'Sample',taskId:'t',task:'Inbox',id:'1',revision:1,service:'Google Slides',
    recipient:'Example',title:'Plan',target:'https://docs.google.com/presentation/d/file/edit?disco=abc',state:'pending',body:'Thank you',attachments:[],mode:'agent',
    actions:[{title:'First',body:'Remove example'},{title:'Second',body:'Keep example'}],createdAt:1}
  const {$,button}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items:[plan],timeZone:'Asia/Taipei'})
      if(path==='atelier-outbox.save'){
        plan.revision++
        plan.actions=input.actions
        return structuredClone(plan)
      }
      assert.fail('Unexpected procedure '+path)
    }
  })
  ;(await waitFor(()=>button('移除操作'))).click()
  await waitFor(()=>plan.actions.length===1)
  $('.thread-row input').click()
  ;(await waitFor(()=>{const b=$('.bar') && button('立即送出');return b&&!b.disabled&&b})).click()
  const dialog=await waitFor(()=>$('dialog'))
  assert.match(dialog.textContent,/Keep example/)
  assert.doesNotMatch(dialog.textContent,/Remove example/)
})

test('Slack mentions and the channel show names; an edit still sends ids; a passed proposal sends at once',async t=>{
  const core=[{id:'c1',revision:'r',taskId:'t',task:'Plan',projectId:'p',project:'P',action:'slack.post',target:thread,
    body:'Hi <@U0SAMPLE1>, please check',proposedAt:Date.now()-60000,sendAt:null,state:'pending',createdAt:Date.now()-120000,sentAt:null,url:null,reason:null,reschedulable:false}]
  const decided=[]
  let reads=0
  const {$,button,type}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list'){
        const ready=reads++>0
        return {items:[],core:structuredClone(core),names:ready?{'sample-team.slack.com/U0SAMPLE1':'miya','sample-team.slack.com/C0SAMPLE1':'team-eng'}:{},namesPending:!ready}
      }
      if(path==='atelier-outbox.taskDecide'){decided.push(JSON.parse(JSON.stringify(input)));return null}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const box=await waitFor(()=>$('.thread textarea.body'))
  assert.equal(box.value,'Hi <@U0SAMPLE1>, please check')
  await waitFor(()=>box.value==='Hi @miya, please check')
  assert.equal($('.mentions .mention').textContent,'@miya')
  assert.match($('.thread-row').textContent,/#team-eng.*Hi @miya/)
  assert.match($('.draft-head').textContent,/建議時間 .* 已過/)
  type(box,'Hi @miya, please pay')
  await waitFor(()=>box.value==='Hi @miya, please pay')
  button('核准並送出').click()
  await waitFor(()=>decided.length)
  assert.deepEqual(decided[0],{id:'c1',revision:'r',action:'approve',sendAt:null,body:'Hi <@U0SAMPLE1>, please pay'})
})

test('正在處理中 shows who wrote, what the agent is doing, and opens the task',async t=>{
  const opened=[]
  const url='https://sample-team.slack.com/archives/C0SAMPLE1/p1766200300000100?thread_ts=1766200000.000100&cid=C0SAMPLE1'
  const {$,all,button}=mount(t,{
    emit(name,value){opened.push([name,value])},
    async call(path){
      if(path!=='atelier-outbox.list')assert.fail('Unexpected procedure '+path)
      return {items:[],core:[],timeZone:'Asia/Taipei',names:{'sample-team.slack.com/U0000000002':'mina','sample-team.slack.com/C0SAMPLE1':'supply'},
        messages:[{id:'m',projectId:'p',project:'Shop',workspace:'sample-team.slack.com',author:'U0000000002',text:'Can we skip the transfer order?',postedAt:1766200300000,url,
          tasks:[{id:'t1',title:'Transfer flow',state:'working',step:'Development',detail:null},{id:'t2',title:'Reply to Mina',state:'replying',step:null,detail:null}]}]}
    }
  })
  await waitFor(()=>$('.inbox-tabs'))
  const tab=all('[role=tab]').find(b=>b.textContent.startsWith('正在處理中'))
  assert.equal(tab.querySelector('small').textContent,'1')
  tab.click()
  await waitFor(()=>all('.thread-row').length===1)
  assert.match($('.thread-row').textContent,/mina.*#supply.*Can we skip.*Agent 正在回覆/)
  assert.equal($('.thread-row input'),null)
  assert.match($('.thread blockquote').textContent,/mina.*Can we skip the transfer order\?/)
  assert.deepEqual(all('.work-task strong').map(el=>el.textContent),['Reply to Mina','Transfer flow'])
  assert.match(all('.work-task')[1].textContent,/Agent 正在處理.*Development/)
  all('.work-task')[1].click()
  assert.deepEqual(opened,[['openTask','t1']])
})

test('略過 under 正在處理中: one row, several rows, and 復原 reopens them',async t=>{
  const url=n=>'https://sample-team.slack.com/archives/C0SAMPLE'+n+'/p176620030000010'+n
  const message=(n,tasks)=>({id:'m'+n,projectId:'p',project:'Shop',workspace:'sample-team.slack.com',author:'U000000000'+n,text:'haha '+n,postedAt:1766200300000+n,url:url(n),tasks})
  const open=new Set(['t1','t2','t3','t4'])
  const all3=[message(1,[{id:'t1',title:'Chat one',state:'idle',step:null,detail:null}]),
    message(2,[{id:'t2',title:'Chat two',state:'queued',step:null,detail:null}]),
    message(3,[{id:'t3',title:'Chat three',state:'working',step:'Dev',detail:null},{id:'t4',title:'Chat four',state:'idle',step:null,detail:null}])]
  const calls=[]
  const ui=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],core:[],timeZone:'UTC',canSkip:true,names:{},messages:structuredClone(all3.filter(m=>m.tasks.some(x=>open.has(x.id))))}
      if(path==='atelier-outbox.conversation')throw new Error('目前無法讀取 Slack 對話，請再試一次。')
      calls.push([path,JSON.parse(JSON.stringify(input))])
      if(path==='atelier-outbox.taskSkip'){
        input.taskIds.forEach(id=>open.delete(id))
        // A workflow task's cancellation stands.
        return {skipped:input.taskIds.map(id=>({id,undo:id!=='t3'})),failed:[]}
      }
      if(path==='atelier-outbox.taskRestore'){input.taskIds.forEach(id=>open.add(id));return {restored:input.taskIds}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const {$,all,button}=ui
  await waitFor(()=>$('.inbox-tabs'))
  all('[role=tab]').find(b=>b.textContent.startsWith('正在處理中')).click()
  await waitFor(()=>all('.thread-row').length===3)
  // One row, from its own control: it leaves the list, nothing is sent, and 復原 brings it back.
  const row=all('.thread-row').find(r=>r.textContent.includes('haha 1'))
  row.querySelector('.row-skip').click()
  await waitFor(()=>all('.thread-row').length===2)
  assert.deepEqual(calls,[['atelier-outbox.taskSkip',{taskIds:['t1']}]])
  const toast=await waitFor(()=>$('.toast'))
  assert.match(toast.textContent,/^已略過/)
  ;(await waitFor(()=>{const b=button('復原');return b&&!b.disabled&&b})).click()
  await waitFor(()=>all('.thread-row').length===3)
  assert.deepEqual(calls.at(-1),['atelier-outbox.taskRestore',{taskIds:['t1']}])
  await waitFor(()=>$('.toast')?.textContent==='已復原'||$('.toast')?.textContent.startsWith('已復原'))
  // Several rows through the selection bar; every task of a conversation closes.
  all('.thread-row').filter(r=>!r.textContent.includes('haha 1')).forEach(r=>r.querySelector('input[type=checkbox]').click())
  ;(await waitFor(()=>{const b=$('.bar .actions .primary');return b&&!b.disabled&&b})).click()
  await waitFor(()=>all('.thread-row').length===1)
  const [path,input]=calls.at(-1)
  assert.equal(path,'atelier-outbox.taskSkip')
  assert.deepEqual([...input.taskIds].sort(),['t2','t3','t4'])
  await waitFor(()=>$('.toast')?.textContent.startsWith('已略過 2 串'))
  ;(await waitFor(()=>{const b=button('復原');return b&&!b.disabled&&b})).click()
  await waitFor(()=>calls.at(-1)[0]==='atelier-outbox.taskRestore')
  assert.deepEqual([...calls.at(-1)[1].taskIds].sort(),['t2','t4'])
  // The detail pane has the same control.
  await waitFor(()=>all('.thread-row').length===3)
  assert.ok(all('.thread header button').some(b=>b.textContent==='略過'))
})

const views=require('./package.json').contributes.views
const memberPage=views.find(v=>v.id==='atelier-outbox.voice')
const memberMethods=['voiceProjects','voice','voiceSave','voiceManage'].map(name=>'atelier-outbox.'+name)

test('only the standalone settings page is offered to members',()=>{
  assert.deepEqual(views.filter(v=>v.audience!==undefined),[memberPage])
  assert.equal(memberPage.slot,'settings.page')
  assert.equal(memberPage.audience,'members')
  assert.equal(memberPage.title,'代寫語氣')
  assert.equal(memberPage.titles.en,'Writing style')
  assert.deepEqual(memberPage.procedures,memberMethods)
  assert.equal(memberPage.hostRequests,undefined)
  assert.equal(memberPage.badge,undefined)
  const panel=views.find(v=>v.id==='atelier-outbox.panel')
  assert.ok(panel.procedures.includes('atelier-outbox.voiceLearn'))
  assert.notEqual(memberPage.script,panel.script)
  assert.doesNotMatch(readFileSync(__dirname+'/'+memberPage.script,'utf8'),/voiceLearn|inbox-preview-v2|thread-row/)
})

for(const locale of ['zh-TW','en']){
  const en=locale==='en'
  test('member empty state in '+locale,async t=>{
    const calls=[]
    const {$}=mount(t,{
      onState(cb){cb({locale});return ()=>{}},
      async call(path){calls.push(path);return []}
    },memberPage)
    assert.equal((await waitFor(()=>$('.voice p'))).textContent,en
      ? 'Once you work on a project task, you can set your writing style here.'
      : '參與專案的任務後，就能在這裡設定語氣。')
    assert.equal($('button'),null)
    assert.deepEqual(calls,['atelier-outbox.voiceProjects'])
  })

  for(const width of [320,392]) test('standalone guide reopens, creates and saves in '+locale+' at '+width,async t=>{
    const db=new (require('node:sqlite').DatabaseSync)(':memory:')
    t.after(()=>db.close())
    const projects=[{id:'leaf',name:'Leaf Studio '.repeat(8)}]
    const ws={person:()=>({memberId:'member_juno',name:'Juno Vale',primary:false}),personProjects:()=>projects}
    const voice=require('./voice.cjs').createVoice({db,ws})
    const scope={projectId:'leaf'}
    const cached=voice.save({...scope,revision:0,text:'Previous guide'})
    const live=voice.save({...scope,revision:1,text:'Current guide'})
    const held=Promise.withResolvers(),catalog=Promise.withResolvers()
    const calls=[],saved=[],tracked=[]
    const learning={id:'old',taskId:'private-task',status:'ready',text:'Private suggestion'}
    const {w,$,button,type}=mount(t,{
      onState(cb){cb({active:true,locale});return ()=>{}},
      async readConfirmed(key){
        if(key==='voiceProjects')return projects
        assert.equal(key.join('/'),'voice/leaf/default')
        return {...cached,learning}
      },
      async saveConfirmed(key,value){saved.push([key,value])},
      trackRead(promise,key){tracked.push(key);return promise},
      async call(path,args){
        calls.push(path)
        if(path==='atelier-outbox.voiceProjects')return catalog.promise
        if(path==='atelier-outbox.voice')return held.promise
        if(path==='atelier-outbox.voiceSave')return voice.save(args)
        if(path==='atelier-outbox.voiceManage')return voice.manage(args)
        throw Error('Unexpected call')
      }
    },memberPage,width)
    const checkPage=()=>{
      assert.equal($('.voice-top h2').textContent,en?'Writing style':'代寫語氣')
      assert.equal($('.voice-result,.voice-back,.voice-top .icon-btn,.thread-row'),null)
      assert.doesNotMatch($('#root').innerHTML,/返回訊息匣|學習|Private suggestion|private-task|inbox|learn from/i)
    }
    const editor=await waitFor(()=>$('.voice-paper .prompt-editor'))
    assert.equal(editor.textContent,'Previous guide')
    assert.equal($('.voice-project'),null)
    checkPage()
    catalog.resolve(projects)
    held.resolve({...live,learning})
    await waitFor(()=>editor.textContent==='Current guide')
    assert.equal($('.voice-paper .prompt-editor'),editor)
    assert.deepEqual(tracked,['voiceProjects','voice'])
    assert.ok($('.voice-project').textContent.includes('Leaf Studio'))
    assert.deepEqual(JSON.parse(JSON.stringify(saved.find(([key])=>key==='voiceProjects')[1])),[{id:'leaf'}])
    assert.equal(saved.find(([key])=>key[0]==='voice')[1].learning,null)
    checkPage()
    button(en?'New style':'新增語氣').click()
    type(await waitFor(()=>$('dialog input')),'Updates')
    type($('dialog textarea'),'Weekly updates')
    ;(await waitFor(()=>!$('dialog footer .primary').disabled&&$('dialog footer .primary'))).click()
    const box=await waitFor(()=>$('.voice-paper[data-empty=true] .prompt-editor'))
    checkPage()
    const block=box.querySelector('p')
    w.getSelection().setBaseAndExtent(block,0,block,0)
    box.dispatchEvent(new w.InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:'Start with dates.'}))
    box.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
    ;(await waitFor(()=>button(en?'Apply':'套用'))).click()
    await waitFor(()=>$('.voice-title [role=status]').textContent===(en?'Applied':'已套用'))
    const guideId=voice.get(scope).guides[0].guideId
    assert.equal(voice.get({...scope,guideId}).applied,'Start with dates.')
    assert.deepEqual(new Set(calls),new Set(memberMethods))
    checkPage()
  })
}

test('revoking a member project drops the cached guide and ignores a late read',async t=>{
  const live=Promise.withResolvers(),catalog=Promise.withResolvers()
  const cached={projectId:'leaf',guideId:'default',revision:2,text:'Saved guide',comments:[],applied:'',name:'預設語氣',
    guides:[{guideId:'default',name:'預設語氣',active:false}]}
  const saved=[]
  const {$}=mount(t,{
    async readConfirmed(key){return key==='voiceProjects'?[{id:'leaf',name:'Former project'}]:cached},
    async saveConfirmed(key,value){saved.push([key,value])},
    async call(path){return path==='atelier-outbox.voiceProjects'?catalog.promise:live.promise}
  },memberPage,320)
  await waitFor(()=>$('.prompt-editor'))
  assert.doesNotMatch($('#root').textContent,/Former project/)
  catalog.resolve([])
  await waitFor(()=>$('.voice > p'))
  live.resolve(cached)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal($('.prompt-editor'),null)
  assert.deepEqual(JSON.parse(JSON.stringify(saved)),[['voiceProjects',[]]])
})

test('the member page waits until it is in front and a refused read keeps the text',async t=>{
  let state,refuse=false
  const listeners=new Set(),calls=[]
  const guide={projectId:'leaf',guideId:'default',revision:2,text:'Saved guide',comments:[],applied:'',name:'預設語氣',learning:null,
    guides:[{guideId:'default',name:'預設語氣',active:false}]}
  const {$,window:w}=mount(t,{
    onState(cb){listeners.add(cb);if(state)cb(state);return ()=>listeners.delete(cb)},
    async call(path){
      calls.push(path)
      if(refuse)throw Object.assign(new Error('Try later'),{definitive:true})
      return path==='atelier-outbox.voiceProjects'?[{id:'leaf',name:'Leaf'}]:guide
    }
  },memberPage,392)
  await waitFor(()=>$('.voice'))
  assert.deepEqual(calls,[])
  assert.equal($('[role=alert]'),null)
  const show=active=>{state={active};listeners.forEach(cb=>cb(state))}
  show(true)
  await waitFor(()=>$('.prompt-editor'))
  const count=calls.length
  show(false)
  w.document.dispatchEvent(new w.Event('visibilitychange'))
  assert.equal(calls.length,count)
  refuse=true
  show(true)
  await waitFor(()=>$('[role=alert]'))
  assert.match($('.prompt-editor').textContent,/Saved guide/)
})

function voiceScreen(t,{locale='zh-TW',...bridge}={}) {
  const profile={projectId:'leaf',revision:1,text:'Start here.',comments:[],applied:'',learning:null,
    guideId:'default',name:'預設語氣',when:'',appliedName:'',appliedWhen:'',guides:[{guideId:'default',name:'預設語氣',when:'',active:false}]}
  const writes=[]
  let refresh
  const ui=mount(t,{
    ...bridge,
    onState(cb){cb({active:true,locale});return ()=>{}},
    async call(path,args){
      if(path==='atelier-outbox.list')return {items:[],core:[],timeZone:'UTC'}
      if(path==='atelier-outbox.voiceProjects')return [{id:'leaf',name:'Leaf'}]
      assert.equal(args.projectId,'leaf')
      if(path==='atelier-outbox.voice')return refresh ? refresh() : structuredClone(profile)
      assert.equal(args.revision,profile.revision)
      if(path==='atelier-outbox.voiceLearn'){
        profile.learning={id:'one',status:'pending',taskId:'task'}
      }else{
        assert.equal(path,'atelier-outbox.voiceSave')
        writes.push(args)
        profile.text=args.text
        profile.comments=args.comments
        profile.revision++
        if(args.apply){profile.applied=args.text;profile.appliedName=profile.name;profile.guides[0].active=true}
        if(args.discardLearning){assert.equal(args.discardLearning,profile.learning.id);profile.learning=null}
      }
      return structuredClone(profile)
    }
  })
  return {...ui,profile,writes,refresh:fn=>{refresh=fn;ui.w.document.dispatchEvent(new ui.w.Event('visibilitychange'))}}
}

test('voice guide saves a selected comment, then applies only the text and reopens it',async t=>{
  const {button,$,w,type,profile}=voiceScreen(t)
  ;(await waitFor(()=>button('代寫語氣'))).click()
  const editor=await waitFor(()=>$('.voice-paper [contenteditable]'))
  const node=editor.querySelector('p').firstChild
  w.getSelection().setBaseAndExtent(node,0,node,5)
  w.document.dispatchEvent(new w.Event('selectionchange'))
  ;(await waitFor(()=>button('加註解'))).click()
  const note=await waitFor(()=>$('.voice-compose textarea'))
  type(note,'Change the greeting')
  ;(await waitFor(()=>!button('加入註解').disabled&&button('加入註解'))).click()
  await waitFor(()=>profile.comments.length)
  assert.equal(profile.comments[0].quote,'Start')
  assert.equal(profile.applied,'')
  button('套用').click()
  await waitFor(()=>profile.applied)
  assert.equal(profile.applied,'Start here.')
  $('button[aria-label="返回訊息匣"]').click()
  ;(await waitFor(()=>button('代寫語氣'))).click()
  assert.equal((await waitFor(()=>$('.voice-notes section p'))).textContent,'Change the greeting')
  assert.equal($('.voice-title [role=status]').textContent,'已套用')
})

test('the English voice controls apply the guide without claiming a project-wide change',async t=>{
  const {button,$}=voiceScreen(t,{locale:'en'})
  ;(await waitFor(()=>button('Writing style'))).click()
  ;(await waitFor(()=>button('Apply'))).click()
  await waitFor(()=>$('.voice-title [role=status]').textContent==='Applied')
})

test('the last confirmed guide shows while the current one loads, then updates in place',async t=>{
  const projects=[{id:'leaf',name:'Leaf'}]
  const reads=[],saved=[]
  const {button,$,profile,refresh}=voiceScreen(t,{
    async readConfirmed(key){
      reads.push(key)
      if(key==='voiceProjects')return projects
      if(key[0]==='voice')return {...profile,text:'Previous guide'}
    },
    async saveConfirmed(key,value){saved.push([key,value])}
  })
  let release
  refresh(()=>new Promise(resolve=>{release=resolve}))
  ;(await waitFor(()=>button('代寫語氣'))).click()
  await waitFor(()=>release)
  assert.ok(reads.includes('voiceProjects'))
  assert.equal((await waitFor(()=>$('.voice-paper .prompt-editor'))).textContent,'Previous guide')
  release(structuredClone(profile))
  await waitFor(()=>$('.voice-paper .prompt-editor').textContent===profile.text)
  assert.ok(saved.some(([key])=>key==='voiceProjects'))
  assert.equal(saved.find(([key])=>key[0]==='voice')[0].join('/'),'voice/leaf/default')
})

test('learning waits for confirmation, keeps the guide through refresh failures and reviews a separate suggestion',async t=>{
  const {button,$,profile,refresh,writes}=voiceScreen(t)
  ;(await waitFor(()=>button('代寫語氣'))).click()
  ;(await waitFor(()=>button('從對話學習'))).click()
  assert.equal(profile.learning,null)
  ;(await waitFor(()=>button('開始學習'))).click()
  const editor=await waitFor(()=>$('.voice-result')&&$('.prompt-editor'))
  let failed=false
  refresh(()=>{failed=true;return Promise.reject(Error('Retry'))})
  await waitFor(()=>failed)
  assert.equal($('[role=alert]'),null)
  assert.equal($('.prompt-editor'),editor)
  assert.equal(editor.textContent,'Start here.')
  profile.learning={id:'one',status:'ready',text:'New suggestion',sources:[{channel:'Notion',count:4}]}
  refresh(()=>structuredClone(profile))
  ;(await waitFor(()=>button('查看學習結果'))).click()
  assert.match((await waitFor(()=>$('dialog'))).textContent,/Notion 4 則/)
  assert.equal(writes.length,0)
  button('取代草稿').click()
  await waitFor(()=>editor.textContent==='New suggestion')
  assert.equal(profile.applied,'')
  assert.equal(profile.learning,null)
  button('套用').click()
  await waitFor(()=>profile.applied==='New suggestion')
})

test('a new voice keeps its own conditions, text and comments across delayed switches and reopens',async t=>{
  const db=new (require('node:sqlite').DatabaseSync)(':memory:')
  t.after(()=>db.close())
  const projects=()=>[{id:'p',name:'Leaf'}]
  const voice=require('./voice.cjs').createVoice({db,ws:{intake:{projects}}})
  const scope={projectId:'p'}
  voice.save({...scope,revision:0,text:'Default',comments:[],apply:true})
  let unblock
  const {button,$,w,all,type}=mount(t,{async call(path,args){
    if(path==='atelier-outbox.list')return {items:[],core:[],timeZone:'UTC'}
    if(path==='atelier-outbox.voiceProjects')return projects()
    if(path==='atelier-outbox.voice')return voice.get(args)
    if(path==='atelier-outbox.voiceManage')return voice.manage(args)
    assert.equal(path,'atelier-outbox.voiceSave')
    if(args.comments?.length && !unblock)await new Promise(resolve=>{unblock=resolve})
    return voice.save(args)
  }})
  ;(await waitFor(()=>button('代寫語氣'))).click()
  ;(await waitFor(()=>button('新增語氣'))).click()
  type(await waitFor(()=>$('dialog input')),'Updates')
  assert.equal(button('建立語氣').disabled,true)
  type($('dialog textarea'),'Send progress to the manager')
  ;(await waitFor(()=>!button('建立語氣').disabled&&button('建立語氣'))).click()
  const editor=await waitFor(()=>$('.voice-paper[data-empty=true] .prompt-editor'))
  assert.equal($('.voice-when').textContent,'何時使用Send progress to the manager')
  assert.equal(voice.instructions(scope).instructions,'Default')
  const block=editor.querySelector('p')
  w.getSelection().setBaseAndExtent(block,0,block,0)
  editor.dispatchEvent(new w.InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:'Report risks first.'}))
  editor.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  ;(await waitFor(()=>button('套用'))).click()
  await waitFor(()=>voice.instructions(scope).instructions.includes('Send progress'))
  const node=editor.querySelector('p').firstChild
  w.getSelection().setBaseAndExtent(node,0,node,6)
  w.document.dispatchEvent(new w.Event('selectionchange'))
  ;(await waitFor(()=>button('加註解'))).click()
  type(await waitFor(()=>$('.voice-compose textarea')),'Clarify the date')
  ;(await waitFor(()=>!button('加入註解').disabled&&button('加入註解'))).click()
  await waitFor(()=>unblock)
  all('.voice-links button')[1].click()
  assert.equal($('.prompt-editor'),editor)
  unblock()
  await waitFor(()=>$('.prompt-editor').textContent==='Default')
  assert.equal($('.voice-notes section'),null)
  all('.voice-links button')[0].click()
  await waitFor(()=>$('.prompt-editor').textContent==='Report risks first.')
  assert.equal($('.voice-notes section p').textContent,'Clarify the date')
  assert.equal(voice.get(scope).text,'Default')
})

test('a calendar invite joins its DM reply in one thread and is approved as written',async t=>{
  const dm='https://sample-team.slack.com/archives/D0SAMPLE1/p1766200000000100'
  const items=[{projectId:'p',project:'P',id:'1',task:'Sample DM',taskId:'t',revision:1,service:'Slack',recipient:'Kai',target:dm,
    title:'Meeting time',body:'Sounds good, sending an invite.',attachments:[],mode:'agent',state:'pending',createdAt:1000}]
  const core=[{id:'c1',revision:'d:pending:0:0',taskId:'t',task:'Sample DM',projectId:'p',project:'P',action:'calendar.invite',
    target:'https://calendar.google.com/calendar/r',body:'',proposedAt:null,sendAt:null,state:'pending',createdAt:1001,sentAt:null,url:null,reason:null,
    reschedulable:false,conversation:dm,invite:{title:'Mei / Kai 1-1',start:'2027-01-13T14:00:00',end:'2027-01-13T15:00:00',timeZone:'Asia/Taipei',
      when:'2027/1/13（三）14:00–15:00',attendees:['kai@example.org'],recurrence:['RRULE:FREQ=MONTHLY;BYDAY=2WE'],
      repeat:['每月第 2 個週三（RRULE:FREQ=MONTHLY;BYDAY=2WE）'],location:null,meet:true,account:null,note:'Kai offered 2pm or 3pm'}}]
  const decided=[]
  const {$,all,button}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:structuredClone(items),core:structuredClone(core),timeZone:'Asia/Taipei'}
      if(path==='atelier-outbox.taskDecide'){decided.push(JSON.parse(JSON.stringify(input)));core.length=0;return null}
      assert.fail('Unexpected procedure '+path)
    }
  })
  await waitFor(()=>$('[data-part="invite"]'))
  assert.equal(all('.thread-row').length,1)
  assert.equal($('.thread-row .count').textContent,'2')
  const invite=$('[data-part="invite"]').textContent
  for(const part of ['Mei / Kai 1-1','2027/1/13（三）14:00–15:00','Asia/Taipei','每月第 2 個週三','kai@example.org','附會議連結'])assert.ok(invite.includes(part),part)
  assert.match($('[data-part="invite-note"]').textContent,/Kai offered 2pm or 3pm/)
  assert.ok(all('h3').some(h=>h.textContent==='✦ 日曆邀請'))
  button('核准並寄出邀請').click()
  await waitFor(()=>decided.length)
  assert.deepEqual(decided,[{id:'c1',revision:'d:pending:0:0',action:'approve',sendAt:null}])
})

const dmTarget='https://north-notes.slack.com/archives/D0SAMPLE1/p1766300400000100'
const dmItem=()=>({id:'dm',projectId:'p',project:'Ops',taskId:'task',task:'Inbox',workspace:'north-notes.slack.com',category:'thanks',revision:1,service:'Slack',
  recipient:'Slack 私訊',title:'回覆私訊',target:dmTarget,body:'好喔謝謝你～有需要會跟你說 :pray:',attachments:[],mode:'direct',state:'pending',createdAt:1})
const talk={kind:'dm',workspace:'north-notes.slack.com',channel:'D0SAMPLE1',target:'1766300400.000100',root:'1766300400.000100',threaded:false,owner:'UOWNER1',
  peers:['UMIYA01'],people:{UMIYA01:'Miya'},earlier:false,messages:[
    {ts:'1766300000.000100',user:'UOWNER1',bot:null,text:'我週五會晚到',files:[],mine:true,edited:false,replies:0},
    {ts:'1766300200.000100',user:'UMIYA01',bot:null,text:'沒問題，*議程* 在 <https://example.org/agenda|這裡>，<@UKEN001> 會處理',files:['agenda.pdf'],mine:false,edited:false,replies:0},
    {ts:'1766300400.000100',user:'UMIYA01',bot:null,text:'有問題再跟我說',files:[],mine:false,edited:false,replies:0},
    {ts:'1766300600.000100',user:'UMIYA01',bot:null,text:'對了還有一件事',files:[],mine:false,edited:false,replies:0}]}

test('a DM draft shows the conversation it answers and names the person; the owner’s and the answered messages are marked',async t=>{
  const reads=[]
  const {$,all}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items:[dmItem()],timeZone:'UTC',names:{'north-notes.slack.com/UKEN001':'Ken'}})
      if(path==='atelier-outbox.conversation'){reads.push(JSON.parse(JSON.stringify(input)));return structuredClone(talk)}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const shown=await waitFor(()=>all('.conversation [data-part=conversation-message]').length===4&&all('.conversation [data-part=conversation-message]'))
  assert.deepEqual(reads[0],{origin:'outbox',id:'dm'})
  assert.equal($('.thread header h2').textContent,'回覆 Miya')
  assert.equal($('.thread-row strong').textContent,'回覆 Miya')
  assert.match($('.thread header').textContent,/Slack 私訊/)
  assert.deepEqual(shown.map(m=>m.querySelector('strong').textContent),['我','Miya','Miya','Miya'])
  assert.equal(shown[0].dataset.mine,'true')
  assert.equal(shown[2].dataset.target,'true')
  assert.match(shown[2].textContent,/回覆這則/)
  assert.match($('.conversation').textContent,/之後的訊息/)
  // Slack text reads as text: bold, the link's label, the mention's name, the file.
  assert.equal(shown[1].querySelector('p strong').textContent,'議程')
  assert.equal(shown[1].querySelector('p a').getAttribute('href'),'https://example.org/agenda')
  assert.equal(shown[1].querySelector('.mention').textContent,'@Ken')
  assert.match(shown[1].textContent,/agenda\.pdf/)
  // The conversation sits above the draft.
  assert.ok($('.conversation').compareDocumentPosition($('.draft'))&4)
})

test('a failed read keeps the draft and retries; without a readable account it points to 直接送出設定',async t=>{
  let failure=new Error('目前無法讀取 Slack 對話，請再試一次。')
  const {$,all,button}=mount(t,{
    async call(path){
      if(path==='atelier-outbox.list')return structuredClone({items:[dmItem()],timeZone:'UTC'})
      if(path==='atelier-outbox.conversation'){if(failure)throw failure;return structuredClone(talk)}
      if(path==='atelier-outbox.connections')return {projects:[],workspaces:[],connections:[]}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const alert=await waitFor(()=>$('[data-part=conversation-error]'))
  assert.equal(alert.getAttribute('role'),'alert')
  assert.equal($('.thread textarea.body').value,'好喔謝謝你～有需要會跟你說 :pray:')
  assert.equal($('.thread header h2').textContent,'回覆私訊')
  failure=null
  ;[...alert.querySelectorAll('button')].find(b=>b.textContent==='重試').click()
  await waitFor(()=>all('[data-part=conversation-message]').length===4)
  assert.ok(!$('[data-part=conversation-error]'))
  assert.equal($('.thread textarea.body').value,'好喔謝謝你～有需要會跟你說 :pray:')
})

test('a DM no account can read says so once, with 直接送出設定',async t=>{
  const {$,button}=mount(t,{
    async call(path){
      if(path==='atelier-outbox.list')return structuredClone({items:[dmItem()],timeZone:'UTC'})
      if(path==='atelier-outbox.conversation')throw Object.assign(new Error('沒有能讀取這段對話的 Slack 帳號。'),{code:'slack_account_missing'})
      if(path==='atelier-outbox.connections')return {projects:[],workspaces:[],connections:[]}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const note=await waitFor(()=>$('[data-part=conversation-missing]'))
  assert.match(note.textContent,/沒有能讀取這段對話的 Slack 帳號/)
  assert.ok($('.thread textarea.body'))
  ;[...note.querySelectorAll('button')].find(b=>b.textContent==='直接送出設定').click()
  await waitFor(()=>$('dialog[aria-label=直接送出設定]'))
})

test('a narrow page shows the list or the open thread, with a way back',async t=>{
  const {$,all}=mount(t,{
    async call(path){
      if(path==='atelier-outbox.list')return structuredClone({items:[dmItem()],timeZone:'UTC'})
      if(path==='atelier-outbox.conversation')return structuredClone(talk)
      assert.fail('Unexpected procedure '+path)
    }
  })
  await waitFor(()=>all('.thread-row').length===1)
  assert.equal($('main').dataset.pane,'list')
  $('.thread-row button').click()
  await waitFor(()=>$('main').dataset.pane==='detail')
  $('.thread-back').click()
  await waitFor(()=>$('main').dataset.pane==='list')
})

test('a shared GitHub account is chosen without the vault picker',async t=>{
  const connected=[]
  const {$,all,button}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],timeZone:'UTC'}
      if(path==='atelier-outbox.connections')return {projects:[{id:'p',name:'Ops'}],workspaces:[],github:[{id:'grant',name:'GitHub',account:'mei'}],
        connections:connected.length?[{projectId:'p',service:'GitHub',account:'mei',credential:{id:'grant',name:'GitHub',scope:'global',sharedBy:{id:'atelier-github-pr',name:'GitHub'}}}]:[]}
      if(path==='atelier-outbox.connect'){connected.push(JSON.parse(JSON.stringify(input)));return {ok:true}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  ;(await waitFor(()=>$('button[aria-label=直接送出設定]'))).click()
  const pick=async(index,value)=>{
    const select=await waitFor(()=>all('dialog select')[index]&&!all('dialog select')[index].disabled&&all('dialog select')[index])
    select.value=value;select.dispatchEvent(new select.ownerDocument.defaultView.Event('change',{bubbles:true}))
  }
  await pick(0,'p');await pick(1,'GitHub')
  ;(await waitFor(()=>button('使用 mei'))).click()
  await waitFor(()=>$('section[aria-label="Ops · GitHub"]'))
  assert.deepEqual(connected,[{projectId:'p',service:'GitHub',credential:'grant'}])
  assert.match($('section[aria-label="Ops · GitHub"]').textContent,/mei · 來自 GitHub/)
})

test('phone editor returns to the same draft and keeps multiline feedback separate from delivery',async t=>{
  const item={projectId:'cloud',project:'Cloud',id:'1',task:'Sample',taskId:'task',revision:1,
    service:'Desk',recipient:'Example',target:'Case',title:'Reply',body:'Hello',attachments:[],mode:'agent',state:'pending',createdAt:1}
  const expanded=[],actions=[]
  const {$,button,type,w}=mount(t,{
    onState(cb){cb({active:true,params:{mode:'mobile'}});return ()=>{}},
    async setExpanded(value){
      expanded.push(value)
      if(value)w.document.activeElement.blur()
    },
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[{...item}],timeZone:'UTC'}
      if(path==='atelier-outbox.save'){item.body=input.body;item.revision++;return {...item}}
      actions.push(input)
    }
  })
  w.HTMLDialogElement.prototype.close=function(){this.open=false}
  type(await waitFor(()=>$('input[type=search]')),'Hello')
  $('.thread-row button[aria-current]').click()
  const body=await waitFor(()=>$('main[data-pane=detail] .draft .body'))
  for(const [trigger,value] of [[body,'Edited\nreply'],[button('請 Agent 修改'),'Keep it short\nThanks']]){
    trigger.click()
    const field=await waitFor(()=>$('dialog[open] textarea:focus'))
    assert.equal(w.document.activeElement,field)
    assert.ok($('dialog').textContent.includes(item.recipient))
    type(field,value)
    await new Promise(resolve=>w.requestAnimationFrame(resolve))
    assert.equal($('dialog textarea'),field)
    button('完成').click()
    await waitFor(()=>!$('dialog'))
    assert.deepEqual(actions,[])
  }
  assert.equal(item.body,'Edited\nreply')
  assert.ok($('.feedback .phone-preview').textContent.includes('Keep it short\nThanks'))
  assert.deepEqual(expanded,[true,false,true,false])
  body.click()
  assert.equal((await waitFor(()=>$('dialog textarea'))).value,item.body)
  $('dialog').dispatchEvent(new w.Event('cancel',{cancelable:true}))
  await waitFor(()=>!$('dialog'))
  assert.deepEqual(actions,[])
})

test('synced conversations use their source, leave skip to Slack and open completed work without a draft',async t=>{
  const opened=[],calls=[]
  const sample={projectId:'p',project:'Shop',author:'Casey',workspace:'Policy',text:'Check availability',postedAt:1766200300000}
  const make=(id,service,url,props={})=>({...sample,id,service,url,tasks:[{id,title:'Check '+id,state:'queued'}],...props})
  const messages=[
    make('a','Asana','https://app.asana.com/1/4/project/1/task/7'),
    make('b','GitHub','https://github.com/Sample-Org/App/pull/7',{author:'',text:'',workspace:'Sample-Org/App #7'}),
    make('c','Notion','https://app.notion.com/p/'+'a'.repeat(32),{completed:true}),
    make('d','Slack',thread,{workspace:'sample-team.slack.com',author:'U0SAMPLE1'})
  ]
  const {$,all,button}=mount(t,{
    emit(name,value){opened.push([name,value])},
    async call(path,args){
      if(path==='atelier-outbox.list')return {items:[],core:[],timeZone:'UTC',canSkip:true,names:{},messages}
      calls.push([path,args])
    }
  })
  await waitFor(()=>$('.inbox-tabs'))
  const tab=name=>all('[role=tab]').find(b=>b.textContent.startsWith(name))
  tab('正在處理中').click()
  await waitFor(()=>all('.thread-row').length===3)
  assert.equal(all('.thread-row input').length,1)
  assert.equal(all('.row-skip').length,1)
  button('Asana').click()
  await waitFor(()=>all('.thread-row').length===1)
  assert.match($('.thread-row').textContent,/Casey.*Policy.*Check availability.*等待中/)
  assert.equal($('.thread .open-thread').href,messages[0].url)
  assert.equal($('.thread-skip'),null)
  assert.equal($('.rail input[type=checkbox]'),null)
  $('.work-task').click()
  assert.deepEqual(opened,[['openTask','a']])
  button('GitHub').click()
  await waitFor(()=>$('.thread h2')?.textContent==='Check b')
  assert.equal($('.thread blockquote'),null)
  tab('已完成').click()
  ;(await waitFor(()=>button('Notion'))).click()
  await waitFor(()=>$('.thread .open-thread')?.href===messages[2].url)
  assert.match($('.work-task').textContent,/已完成.*Check c/)
  assert.equal($('.msg.mine'),null)
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[["atelier-outbox.conversation",{origin:"message",id:messages[1].url,projectId:"p"}]])
})

test('ignore confirms the chosen scope for the active message, keeps tasks and drafts, and can be removed from an empty list',async t=>{
  let ignored=false,active
  const writes=[]
  const sample={projectId:'p',project:'Shop',author:'Casey',workspace:'Review',text:'Please check',postedAt:1766200300000,
    service:'Asana',url:'https://app.asana.com/1/4/project/1/task/7',tasks:[{id:'a',title:'Checklist',state:'queued'}]}
  const messages=[{...sample,id:'m1'},{...sample,id:'m2',postedAt:sample.postedAt+1}]
  const options=[{kind:'thread',label:'這個任務 · Checklist',subject:sample.url},
    {kind:'category',label:'這類訊息 · 閒聊',subject:'閒聊'},{kind:'category',label:'這類訊息 · 提醒',subject:'提醒'}]
  const draft={projectId:'p',project:'Shop',id:'r1',task:'Request',taskId:'other',revision:1,service:'Asana',recipient:'Casey',
    target:'https://app.asana.com/0/1/9',title:'Reply',body:'Done',attachments:[],mode:'agent',state:'pending',createdAt:1000}
  const {$,all,button}=mount(t,{
    onState(cb){active=cb;cb({active:true,params:{mode:'mobile'}});return ()=>{}},
    async call(path,args){
      if(path==='atelier-outbox.list')return {items:[draft],core:[],timeZone:'UTC',canSkip:true,canIgnore:true,names:{},messages:ignored?[]:messages}
      if(path==='atelier-outbox.ignoreOptions'){assert.equal(args.messageId,'m2');return options}
      if(path==='atelier-outbox.ignored')return ignored?[{...options[1],project:'Shop',service:'Asana',id:'i'}]:[]
      writes.push([path,JSON.parse(JSON.stringify(args))])
      if(path==='atelier-outbox.ignore'){ignored=true;return}
      if(path==='atelier-outbox.unignore'){ignored=false;return}
      assert.fail(path)
    }
  })
  await waitFor(()=>$('.inbox-tabs'))
  assert.equal($('.row-ignore'),null)
  const tab=name=>all('[role=tab]').find(b=>b.textContent.startsWith(name))
  tab('正在處理中').click()
  ;(await waitFor(()=>$('.row-ignore'))).click()
  await waitFor(()=>all('dialog input[type=radio]').length===3)
  assert.match($('dialog').textContent,/Shop.*Asana.*Casey.*Checklist.*既有任務會繼續執行.*草稿會保留/)
  assert.equal(button('確認忽略').disabled,true)
  all('dialog input[type=radio]')[2].click()
  button('取消').click()
  await waitFor(()=>!$('dialog'))
  assert.deepEqual(writes,[])
  $('.thread-row button').click()
  ;(await waitFor(()=>$('.thread-ignore'))).click()
  await waitFor(()=>all('dialog input[type=radio]').length===3)
  all('dialog input[type=radio]')[1].click()
  active({active:true,revision:2,params:{mode:'mobile'}})
  ;(await waitFor(()=>!button('確認忽略').disabled&&button('確認忽略'))).click()
  await waitFor(()=>!$('dialog')&&!$('.thread-row'))
  assert.deepEqual(writes,[['atelier-outbox.ignore',{messageId:'m2',kind:'category',subject:'閒聊'}]])
  assert.equal(tab('需要我處理').querySelector('small').textContent,'1')
  button('忽略規則').click()
  await waitFor(()=>button('取消忽略'))
  assert.match($('dialog').textContent,/恢復同步新訊息.*Shop.*Asana.*閒聊/)
  button('取消忽略').click()
  await waitFor(()=>$('dialog')?.textContent.includes('目前沒有忽略規則。'))
  assert.deepEqual(writes[1],['atelier-outbox.unignore',{id:'i'}])
})

const mentionScope='a'.repeat(64)
const samplePull='https://github.com/sample-org/app/pull/7'

function mentionDraft(t,platform,lookup,{mobile=false}={}){
  const draft={projectId:'cloud',project:'Cloud',taskId:'t',task:'Plan',id:'d',revision:'v1',state:'pending',createdAt:1,
    mentionPlatform:platform,action:platform==='slack'?'slack.post':platform+'.comment',body:platform==='asana'?'<body>OK</body>':'OK',
    target:platform==='slack'?thread:platform==='asana'?'https://app.asana.com/0/1/2':samplePull}
  const requests=[],decisions=[]
  const ui=mount(t,{
    onState(cb){cb({active:true,params:mobile?{mode:'mobile'}:{}});return ()=>{}},
    async setExpanded(){},
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],core:[{...draft}]}
      if(path==='atelier-outbox.mentions'){requests.push(JSON.parse(JSON.stringify(input)));return lookup(input.query)}
      if(path==='atelier-outbox.taskDecide'){decisions.push(JSON.parse(JSON.stringify(input)));return null}
      if(path==='atelier-outbox.conversation')return null
      assert.fail('Unexpected procedure '+path)
    }
  })
  ui.w.HTMLDialogElement.prototype.close=function(){this.open=false}
  const key=(field,key)=>field.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
  return {...ui,requests,decisions,key}
}

test('GitHub suggestions ignore emails, code and IME composition, discard late results and restore the caret',async t=>{
  let finish
  const {$,all,w,type,key,requests,button,decisions}=mentionDraft(t,'github',query=>query===''?
    new Promise(resolve=>{finish=resolve}):{people:[{id:'fin',label:'@fin'},{id:'finch',label:'@finch',detail:'S. Finch',scope:mentionScope}]})
  const field=await waitFor(()=>$('.thread textarea.body'))
  field.focus()
  for(const value of ['user@example','/path/@file','\\@sample','`code @sample','```\n@sample']){
    type(field,value)
    await new Promise(resolve=>setTimeout(resolve,10))
    assert.equal($('.mention-menu'),null)
  }
  field.dispatchEvent(new w.CompositionEvent('compositionstart',{bubbles:true}))
  type(field,'OK。@')
  await new Promise(resolve=>setTimeout(resolve,220))
  assert.equal(requests.length,0)
  field.dispatchEvent(new w.CompositionEvent('compositionend',{bubbles:true}))
  await waitFor(()=>finish)
  assert.deepEqual(requests[0],{origin:'core',id:'d',revision:'v1',query:''})
  type(field,'OK。@fin')
  await waitFor(()=>all('.mention-menu [role=option]').length===2)
  finish({people:[{id:'stale',label:'@stale'}]})
  await new Promise(resolve=>setTimeout(resolve,10))
  assert.doesNotMatch($('.mention-menu').textContent,/stale/)
  assert.equal(key(field,'ArrowDown'),false)
  await waitFor(()=>$('.mention-menu [aria-selected=true]')?.textContent.includes('Finch'))
  assert.equal(field.getAttribute('aria-activedescendant'),$('.mention-menu [aria-selected=true]').id)
  assert.equal(key(field,'Enter'),false)
  await waitFor(()=>$('.mention[data-platform=github]'))
  assert.equal(field.value,'OK。@finch ')
  assert.equal(field.selectionStart,field.value.length)
  assert.equal($('.mention-menu'),null)
  assert.equal(decisions.length,0)
  type(field,field.value+'please check')
  button('核准並送出').click()
  await waitFor(()=>decisions.length)
  assert.equal(decisions[0].mentionScope,mentionScope)
  assert.equal(decisions[0].body,'OK。@finch please check')
})

test('Asana retains the selected identity among duplicate names when a chip is deleted and text moves',async t=>{
  const {w,$,all,type,key,button,decisions}=mentionDraft(t,'asana',()=>({people:['101','102'].map(id=>({label:'@June',id,detail:id,scope:mentionScope}))}))
  const field=await waitFor(()=>$('.thread textarea.body'))
  field.focus()
  for(const i of [0,1]){
    type(field,field.value+' @Jun')
    await waitFor(()=>all('.mention-menu [role=option]').length===2)
    all('.mention-menu [role=option]')[i].click()
    await waitFor(()=>all('.mentions .mention').length===i+1)
  }
  assert.equal(w.document.activeElement,field)
  field.setSelectionRange(3,3)
  key(field,'Delete')
  await waitFor(()=>all('.mentions .mention').length===1)
  type(field,'📌\n'+field.value)
  await waitFor(()=>$('.mentions .mention')?.textContent==='@June')
  $('.rail input[type=checkbox]').click()
  ;(await waitFor(()=>button('依建議時間排程'))).click()
  await waitFor(()=>$('dialog .mention[data-platform=asana]'))
  $('dialog footer .primary').click()
  await waitFor(()=>decisions.length)
  assert.match(decisions[0].body,/data-asana-gid="102"/)
  assert.doesNotMatch(decisions[0].body,/101/)
})

test('phone Slack editor dismisses only the people menu and keeps the selected chip for review',async t=>{
  const {$,type,key,button,decisions}=mentionDraft(t,'slack',()=>({people:[{id:'U12345678',label:'@Pine',scope:mentionScope}]}),{mobile:true})
  ;(await waitFor(()=>$('.thread-row button[aria-current]'))).click()
  ;(await waitFor(()=>$('.phone-preview.body'))).click()
  const field=await waitFor(()=>$('dialog textarea:focus'))
  type(field,'OK @')
  await waitFor(()=>$('dialog [role=option]'))
  assert.equal(key(field,'Escape'),false)
  await waitFor(()=>!$('.mention-menu'))
  assert.equal($('dialog textarea'),field)
  type(field,'OK @pi')
  ;(await waitFor(()=>$('dialog [role=option]'))).click()
  await waitFor(()=>$('dialog .mention'))
  button('完成編輯').click()
  await waitFor(()=>!$('dialog'))
  assert.equal($('.phone-preview .mention').textContent,'@Pine')
  assert.equal(decisions.length,0)
  button('核准並送出').click()
  await waitFor(()=>decisions.length)
  assert.equal(decisions[0].body,'OK <@U12345678> ')
})

test('a direct draft retains chips through autosave and rejects a batch if only the person changed',async t=>{
  const item={projectId:'p',project:'Sample',taskId:'t',task:'Docs',id:'1',revision:1,service:'Asana',recipient:'Example',
    target:'https://app.asana.com/0/1/2',title:'Reply',body:'Hi',attachments:[],mode:'direct',state:'pending',createdAt:1}
  const decisions=[]
  let notify,refresh
  const {$,button,type,w}=mount(t,{
    onState(cb){notify=cb;cb({active:true,revision:1});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items:[item],timeZone:'UTC'})
      if(path==='atelier-outbox.mentions'){
        assert.equal(input.origin,'outbox')
        if(input.revision===2)await new Promise(resolve=>{refresh=resolve})
        return {people:[{id:'123',label:'@Cam',scope:mentionScope}]}
      }
      if(path==='atelier-outbox.save'){
        item.revision++
        item.body=input.body
        item.mentions=structuredClone(input.mentions)
        return structuredClone(item)
      }
      if(path==='atelier-outbox.decide'){decisions.push(input);return {items:[]}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  const field=await waitFor(()=>$('.thread textarea.body'))
  field.focus()
  type(field,'Hi @c')
  const option=await waitFor(()=>$('.mention-menu [role=option]'))
  await waitFor(()=>refresh)
  assert.equal($('.mention-menu [role=option]'),option)
  assert.equal(option.getAttribute('aria-disabled'),'true')
  assert.equal($('.mention-menu [aria-busy=true]'),null)
  refresh()
  await waitFor(()=>option.getAttribute('aria-disabled')==='false')
  option.click()
  await waitFor(()=>$('.mentions .mention'))
  field.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  await waitFor(()=>item.revision===3)
  assert.deepEqual(item.mentions,[{start:3,end:7,id:'123',label:'@Cam',scope:mentionScope}])
  $('.rail input[type=checkbox]').click()
  ;(await waitFor(()=>button('立即送出'))).click()
  await waitFor(()=>$('dialog .mention'))
  item.mentions[0].id='456'
  item.revision++
  notify({active:true,revision:2})
  await new Promise(resolve=>setTimeout(resolve,250))
  $('dialog footer .primary').click()
  await waitFor(()=>$('dialog [role=alert]')||decisions.length)
  assert.equal(decisions.length,0)
})

test('a sent DM and a settled event leave working, while failed intake remains actionable',async t=>{
  const message=(id,url,state)=>({id,url,workspace:talk.workspace,projectId:'p',project:'Ops',postedAt:1766300200000,
    author:'UPEER01',text:'Question',tasks:[{id:'task',title:'Inbox',state:'idle'}],...state})
  const items=[{...dmItem(),state:'sent',sentAt:1766300500000}]
  const messages=[message('before',dmTarget.replace('0400','0200')),message('done',thread,{completed:true}),
    message('failed',thread.replace('SAMPLE1','SAMPLE2'),{attention:true,tasks:[{id:'failed',title:'Review',state:'person',detail:'Retry limit reached'}]})]
  const {$,all}=mount(t,{async call(path){
    if(path==='atelier-outbox.list')return structuredClone({items,messages,timeZone:'UTC'})
    if(path==='atelier-outbox.conversation')return structuredClone(talk)
    assert.fail('Unexpected call '+path)
  }})
  const tab=name=>all('[role=tab]').find(b=>b.textContent.startsWith(name))
  await waitFor(()=>tab('需處理'))
  assert.match(tab('正在處理中').textContent,/0$/)
  assert.match(tab('已完成').textContent,/2$/)
  tab('需處理').click()
  await waitFor(()=>$('.work-task')?.textContent.includes('Retry limit reached'))
  assert.equal(all('.thread-row').length,1)
})

test('service requests share the pending list but never enter a batch', async t => {
  const decisions = []
  const items = ['conversations.replies', 'team.info'].map((operation, i) => ({
    packageId: 'atelier-slack-triage', id: String(i), taskId: 'task', project: 'Example',
    task: 'Inspect a thread', account: 'Example account', createdAt: Date.now() - i,
    request: { operation, query: { channel: 'C0SAMPLE1' } }
  }))
  const { $, all, button } = mount(t, {
    async call(path, input) {
      if (path === 'atelier-outbox.list') return { items: [], requests: { items: structuredClone(items), failed: [] } }
      assert.equal(path, 'atelier-outbox.reviewService')
      decisions.push(JSON.parse(JSON.stringify(input)))
      items.shift()
      return { state: input.approve ? 'completed' : 'rejected' }
    }
  })
  await waitFor(() => all('.thread-row').length === 2)
  assert.equal($('input[type=checkbox]'), null)
  assert.match($('.service-request pre').textContent, /C0SAMPLE1/)
  assert.match($('.service-request').textContent, /Example account/)
  button('拒絕').click()
  await waitFor(() => all('.thread-row').length === 1 && !button('執行一次').disabled)
  assert.equal($('.service-request h2').textContent, 'team.info')
  button('執行一次').click()
  await waitFor(() => !$('.service-request'))
  assert.deepEqual(decisions, [
    { packageId: 'atelier-slack-triage', id: '0', approve: false },
    { packageId: 'atelier-slack-triage', id: '1', approve: true }
  ])
})

test('Discord connections show shared project grants and submit only a selected handle',async t=>{
  const calls=[]
  const {$,all,button,w}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],timeZone:'UTC'}
      if(path==='atelier-outbox.connections')return {projects:[{id:'p',name:'Paper'}],workspaces:[],connections:[],discord:[
        {id:'one',name:'UPDATES',projectId:'p',projectName:'Paper'},
        {id:'two',name:'OTHER',projectId:'b',projectName:'Books'}]}
      if(path==='atelier-outbox.connect'){calls.push(JSON.parse(JSON.stringify(input)));return {}}
      assert.fail('Unexpected procedure '+path)
    }
  })
  ;(await waitFor(()=>$('.top [aria-label="直接送出設定"]'))).click()
  const select=async(index,value)=>{
    const element=await waitFor(()=>all('.connections select')[index]?.querySelector('option') && all('.connections select')[index])
    element.value=value
    element.dispatchEvent(new w.Event('change',{bubbles:true}))
  }
  await select(0,'p')
  await waitFor(()=>all('.connections option').some(o=>o.textContent==='Discord Bot'))
  await select(1,'Discord Webhook')
  const submit=await waitFor(()=>button('使用 UPDATES · Paper'))
  assert.ok(!$('.connections').textContent.includes('OTHER'))
  submit.click()
  await waitFor(()=>calls.length===1)
  assert.deepEqual(calls,[{projectId:'p',service:'Discord Webhook',credential:'one'}])
})

test('phone restores only confirmed previews and reconciles them in place before allowing decisions', async t => {
  const store = {}
  const storage = {
    onState(cb) { cb({active:true,params:{mode:'mobile'}}); return ()=>{} },
    async getDrafts() { return store },
    async setDrafts(change) { Object.assign(store,change) }
  }
  const item = {projectId:'sample',project:'Sample',id:'a',task:'Review',taskId:'a',revision:1,service:'Desk',
    recipient:'Desk',target:'Case A',title:'Saved row',body:'Hello',request:'private instruction',attachments:[],mode:'agent',state:'pending',createdAt:1}
  const first = mount(t,{...storage,async call(){return {items:[item],requests:{items:[{packageId:'test',id:'r',project:'Sample',
    task:'Check',request:{operation:'Check',payload:'must not persist'}}],failed:[]}}}})
  await waitFor(()=>Object.keys(store).length)
  assert.doesNotMatch(JSON.stringify(store),/must not persist|private instruction/)
  first.w.close()
  let resolve
  const {w,$} = mount(t,{...storage,call(){return new Promise(done=>{resolve=done})}})
  const row = await waitFor(()=>$('.thread-row'))
  await waitFor(()=>resolve)
  assert.match(w.document.body.textContent,/Saved row/)
  assert.equal($('.thread textarea'),null)
  assert.equal($('[role=alert]'),null)
  resolve({items:[{...item,title:'Current row',revision:2}]})
  await waitFor(()=>w.document.body.textContent.includes('Current row'))
  assert.equal($('.thread-row'),row)
  assert.doesNotMatch(w.document.body.textContent,/Saved row/)
})

test('a failed refresh keeps rows, only a sustained delay shows the quiet retry, and recovery clears it', async t => {
  let refresh, revision = 0, attempts = 0, deadline
  const {w,$} = mount(t,{
    onState(cb) {
      refresh = () => cb({active:true,revision:++revision,params:{mode:'mobile'}})
      refresh()
      return ()=>{}
    },
    async call() {
      attempts++
      if (attempts === 2 || attempts === 3) throw Error('Unavailable')
      return {items:[],requests:{items:[{packageId:'test',id:'one',project:'Example',task:'Review',request:{operation:'Review'}}],failed:[]}}
    }
  })
  const row = await waitFor(()=>$('.thread-row'))
  const timer = w.setTimeout.bind(w)
  w.setTimeout = (fn,ms,...args) => {
    if (ms === 20000) deadline = fn
    return timer(fn,ms,...args)
  }
  refresh()
  await waitFor(()=>attempts===2)
  refresh()
  await waitFor(()=>attempts===3)
  assert.equal($('[role=alert], [data-part=sync-hint]'),null)
  assert.equal($('.thread-row'),row)
  deadline()
  const retry = await waitFor(()=>$('[data-part=sync-hint]'))
  retry.click()
  await waitFor(()=>attempts===4 && !$('[data-part=sync-hint]'))
  assert.equal($('.thread-row'),row)
})

for(const origin of ['core','outbox'])test('auto-skip uses only provider scopes and the reviewed '+origin+' draft',async t=>{
  const writes=[]
  let refresh
  const draft={projectId:'p',project:'Shop',id:'d1',task:'Check',taskId:'task',revision:origin==='core'?'rev':1,
    service:'Slack',action:'slack.post',recipient:'Desk',target:thread,title:'Reply',body:'Done',attachments:[],mode:'agent',state:'pending',createdAt:1000}
  const {w,$,all,button}=mount(t,{
    onState(cb){refresh=cb;cb({active:true,params:{mode:'mobile'}});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:[],canIgnore:true,[origin==='core'?'core':'items']:[structuredClone(draft)]}
      if(path==='atelier-outbox.conversation')throw Error('Offline')
      writes.push([path,JSON.parse(JSON.stringify(input))])
    }
  })
  ;(await waitFor(()=>$(".thread-row button"))).click()
  await waitFor(()=>button('略過'))
  assert.equal($('.split-skip'),null)
  assert.ok(button('忽略規則'))
  draft.skipOptions=[{kind:'sender',subject:'u',label:'Casey'},{kind:'channel',subject:'c',label:'#news'},
    {kind:'sender-channel',subject:'both',label:'Casey 在 #news'}]
  refresh({active:true,revision:2,params:{mode:'mobile'}})
  const arrow=await waitFor(()=>$('.split-skip .split-arrow'))
  arrow.click()
  await waitFor(()=>$('.skip-menu'))
  assert.deepEqual(all('.skip-menu button').map(b=>b.textContent),draft.skipOptions.map(o=>o.label))
  w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
  await waitFor(()=>!$('.skip-menu'))
  assert.equal(w.document.activeElement,arrow)
  assert.deepEqual(writes,[])
  arrow.click()
  ;(await waitFor(()=>button('Casey 在 #news'))).click()
  await waitFor(()=>writes.length)
  const decision={id:'d1',revision:draft.revision,skipRule:{kind:'sender-channel',subject:'both'}}
  assert.deepEqual(writes,[origin==='core'?['atelier-outbox.taskDecide',{...decision,action:'dismiss'}]:['atelier-outbox.dismiss',decision]])
  ;(await waitFor(()=>!button('略過')?.disabled && button('略過'))).click()
  await waitFor(()=>writes.length===2)
  assert.deepEqual(writes[1][1],{id:draft.id,revision:draft.revision,...(origin==='core'?{action:'dismiss'}:{})})
})

test('editing a draft keeps the provider menu when the save response is a bare queue row',async t=>{
  let saved=false
  const draft={projectId:'p',project:'Shop',id:'r1',task:'Request',taskId:'other',revision:1,service:'Asana',recipient:'Casey',
    target:'https://app.asana.com/0/1/9',title:'Reply',body:'Done',attachments:[],mode:'agent',state:'pending',createdAt:1000}
  const {w,$,type}=mount(t,{
    async call(path,args){
      if(path==='atelier-outbox.list')return {items:[{...draft,skipOptions:[{kind:'task',subject:'9',label:'Checklist'}]}]}
      if(path==='atelier-outbox.save'){saved=true;return {...draft,revision:2,body:args.body}}
      assert.fail(path)
    }
  })
  const box=await waitFor(()=>$('.thread textarea.body'))
  const arrow=$('.split-skip .split-arrow')
  type(box,'Changed')
  box.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  await waitFor(()=>saved)
  arrow.click()
  await waitFor(()=>$('.skip-menu button')?.textContent==='Checklist')
})

test('GitHub originals are separate from notes and drafts, with matched receipts shown only once', async t=>{
  const target='https://github.com/example/notes/pull/9'
  const draft={...dmItem(),id:'next',service:'GitHub',target,recipient:'Reviewer',context:'Internal follow-up',body:'Proposed reply'}
  const sent={...draft,id:'first',state:'sent',receipt:target+'#issuecomment-1',body:'Old wording'}
  const messages=['Published reply','Current comment'].map((text,i)=>({
    id:'issuecomment-'+(i+1),url:target+'#issuecomment-'+(i+1),user:i?'Reviewer':'Writer',
    text,ts:'1766200300.000000',mine:!i,edited:!i
  }))
  const {$,all}=mount(t,{async call(path,input){
    if(path==='atelier-outbox.list')return structuredClone({items:[sent,draft],timeZone:'UTC'})
    if(path==='atelier-outbox.conversation')return {kind:'github',messages}
    assert.fail(path)
  }})
  await waitFor(()=>all('.conversation .msg').length===2)
  assert.deepEqual(all('.conversation .msg p').map(el=>el.textContent),messages.map(m=>m.text))
  assert.equal($('.agent-notes h3').textContent,'Agent 補充')
  assert.equal($('.agent-notes p').textContent,draft.context)
  assert.equal(all('.agent-notes p').length,1)
  assert.doesNotMatch($('.timeline').textContent,/Internal follow-up|Old wording/)
  assert.doesNotMatch($('.thread-row').textContent,/Internal follow-up/)
  assert.equal($('.deliveries'),null)
  assert.equal($('.draft textarea.body').value,draft.body)
})

test('a matched GitHub reply with an instruction shows the reply once and keeps the instruction retry',async t=>{
  const target='https://github.com/example/notes/pull/9'
  const draft={...dmItem(),id:'next',service:'GitHub',target,recipient:'Reviewer',body:'Proposed reply'}
  const sent={...draft,id:'first',state:'sent',receipt:target+'#issuecomment-1',body:'Old wording',
    request:'Check source',requestState:'failed',requestReason:'Offline'}
  const messages=[{id:'issuecomment-1',url:target+'#issuecomment-1',user:'Writer',text:'Published reply',ts:'1766200300.000000',mine:true,edited:true}]
  const calls=[]
  const {$,all}=mount(t,{async call(path,input){
    if(path==='atelier-outbox.list')return structuredClone({items:[sent,draft],timeZone:'UTC'})
    if(path==='atelier-outbox.conversation')return {kind:'github',messages}
    if(path==='atelier-outbox.retryRequest'){calls.push(input.id);Object.assign(sent,{requestState:'pending',requestReason:''});return sent}
    assert.fail(path)
  }})
  await waitFor(()=>all('.conversation .msg').length===1&&$('.deliveries [data-part=retry-request]'))
  assert.equal($('.conversation .msg p').textContent,'Published reply')
  assert.doesNotMatch($('.deliveries').textContent,/Old wording|已送出並核對|Sent and verified/)
  assert.equal($('.deliveries [data-part=request] p').textContent,'Check source')
  $('.deliveries [data-part=retry-request]').click()
  await waitFor(()=>!$('[data-part=retry-request]'))
  assert.deepEqual(calls,['first'])
})

test('Slack keeps every earlier reply visible even before the most recent outgoing message',async t=>{
  const messages=Array.from({length:18},(_,i)=>({...talk.messages[0],ts:'1766300400.'+String(100000+i),text:'Post '+i,mine:i===14}))
  const {all}=mount(t,{async call(path){
    if(path==='atelier-outbox.list')return structuredClone({items:[dmItem()],timeZone:'UTC'})
    if(path==='atelier-outbox.conversation')return {...talk,threaded:true,root:messages[0].ts,target:messages.at(-1).ts,messages}
    assert.fail(path)
  }})
  await waitFor(()=>all('.conversation .msg').length===18)
  assert.deepEqual(all('.conversation .msg p').map(el=>el.textContent),messages.map(m=>m.text))
})

test('a phone keeps the same thread through a new question, a delayed original and its draft',async t=>{
  const root='1766300000.000100', next='1766300400.000100'
  const link=ts=>'https://north-notes.slack.com/archives/C0SAMPLE1/p'+ts.replace('.','')+'?thread_ts='+root
  const first={...dmItem(),id:'first',recipient:'Sample channel',target:link(root),title:'Original topic',body:'Previous answer',context:'Old research',mode:'agent'}
  const second={...first,id:'second',target:link(next),title:'New topic',body:'New answer',createdAt:1766300500000,context:'New research'}
  const message={id:'question',projectId:first.projectId,project:first.project,workspace:'north-notes.slack.com',
    author:'U0000000002',postedAt:1766300400000,text:'What about the other plan?',url:link(next),
    tasks:[{id:'review',title:'Review plan',state:'replying'}]}
  const state=revision=>({active:true,revision,params:{mode:'mobile'}})
  let refresh,phase=0,release
  const held=new Promise(resolve=>{release=resolve})
  const {$,all}=mount(t,{
    onState(cb){refresh=cb;cb(state(0));return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({
        items:phase===2?[first,second]:[first],messages:phase?[message]:[],
        names:{'north-notes.slack.com/U0000000002':'Kai'},timeZone:'UTC'})
      if(path==='atelier-outbox.conversation'){
        await held
        return {...talk,kind:'channel',threaded:true,root,target:input.id==='first'?root:next,
          messages:[{...talk.messages[0],ts:root},{...talk.messages[2],ts:next,text:message.text}]}
      }
      assert.fail(path)
    }
  })
  await waitFor(()=>$('.thread-row [aria-current]'))
  $('.thread-row [aria-current]').click()
  const detail=await waitFor(()=>$('.thread'))
  phase=1;refresh(state(1))
  await waitFor(()=>$('.thread .working')&&$('.thread .earlier-drafts'))
  assert.equal($('.thread'),detail)
  assert.match($('.thread .timeline').textContent,/Kai.*What about the other plan/)
  assert.match($('.thread .working').textContent,/Agent 正在回覆/)
  assert.equal($('.earlier-drafts').open,false)
  assert.equal($('.thread > .draft'),null)
  assert.equal($('.thread .agent-notes'),null)
  assert.equal($('.thread .open-thread').href,link(next))
  phase=2;refresh(state(2))
  await waitFor(()=>$('.thread > .draft .phone-preview')?.textContent.trim()==='New answer'&&$('.thread .agent-notes')&&$('.thread-row .count'))
  assert.equal($('.thread'),detail)
  assert.equal((await waitFor(()=>$('.thread-row .count'))).textContent,'1')
  assert.equal($('.thread h2').textContent,'New topic')
  assert.match($('.thread .agent-notes').textContent,/New research/)
  assert.doesNotMatch($('.thread .agent-notes').textContent,/Old research/)
  release()
  await waitFor(()=>$('.conversation [data-target]'))
  assert.equal($('.conversation details').open,false)
  assert.equal($('.conversation [data-target] p').textContent,message.text)
  assert.equal($('.timeline blockquote'),null)
  assert.equal(all('.thread-row').length,1)
})

test('switching threads before blur saves the instruction on its original draft',async t=>{
  const items=[0,1].map(i=>({id:String(i),projectId:'p',taskId:'t',task:'Docs',project:'Example',
    revision:1,service:'Desk',recipient:'Desk',target:'Case '+i,title:'Reply '+i,body:'Text '+i,
    attachments:[],mode:'agent',state:'pending',createdAt:100-i}))
  const {$,all,type}=mount(t,{
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:structuredClone(items)}
      if(path==='atelier-outbox.save'){
        const row=items[input.id]
        return {...Object.assign(row,{request:input.request,revision:row.revision+1})}
      }
      assert.fail(path)
    }
  })
  ;(await waitFor(()=>$('[data-part=add-request]'))).click()
  type(await waitFor(()=>$('[data-part=request] textarea')),'Review the copy')
  all('.thread-row button[aria-current]').at(-1).click()
  await waitFor(()=>$('.thread textarea.body')?.value==='Text 1')
  await waitFor(()=>items[0].request==='Review the copy')
  assert.equal(items[1].request,undefined)
  assert.ok($('[data-part=add-request]'))
})

for (const locale of ['zh-TW','en']) test('a reviewer can add, retry, remove and approve instructions without a reply in '+locale,async t=>{
  const row={projectId:'p',project:'Sample',taskId:'t',task:'Docs',id:'1',revision:1,service:'Desk',recipient:'Example',
    target:'Case 1',title:'Reply',body:'',attachments:[],mode:'agent',state:'pending',createdAt:1}
  const saves=[],decisions=[]
  const {$,w,type}=mount(t,{
    onState(cb){cb({active:true,locale});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items:[row]})
      if(path==='atelier-outbox.save'){
        saves.push(input)
        if(saves.length===1)throw Error('Offline')
        Object.assign(row,{request:input.request,revision:row.revision+1})
        return {...row}
      }
      if(path==='atelier-outbox.decide'){decisions.push(input);return {items:[]}}
      assert.fail(path)
    }
  })
  const send=()=>$('.split-send button')
  const add=()=> $('[data-part=add-request]')
  const field=()=> $('[data-part=request] textarea')
  const blur=()=>field().dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  await waitFor(add)
  assert.ok(send().disabled)
  add().click()
  await waitFor(field)
  const task='Tell the editor'
  type(field(),task)
  blur()
  await waitFor(()=>$('.draft [role=alert]'))
  assert.equal(field().value,task)
  assert.equal(saves[0].request,task)
  $('.draft [role=alert] button').click()
  await waitFor(()=>row.request===task && !$('.draft [role=alert]'))
  $('[data-part=request] button').click()
  await waitFor(()=>add()&&row.request==='')
  assert.ok(send().disabled)
  add().click()
  await waitFor(field)
  type(field(),'   ')
  assert.ok(send().disabled)
  type(field(),task)
  await waitFor(()=>!send().disabled)
  assert.ok($('[data-part=request]').textContent.includes(row.task))
  assert.match($('[data-part=request] small').textContent,locale==='en'?/without replying/:/不回覆原串/)
  assert.equal(send().textContent,locale==='en'?'Approve and pass to task':'核准並交給任務')
  assert.equal(decisions.length,0)
  send().click()
  await waitFor(()=>decisions.length)
  assert.equal(decisions[0].items[0].revision,row.revision)
  assert.deepEqual([row.body,row.request],['',task])
})

test('the completed thread offers a retry only for the failed instruction, without sending the reply again',async t=>{
  const items=['pending','done','failed'].map((requestState,i)=>({
    projectId:'p',project:'Sample',taskId:'t',task:'Docs',id:String(i),revision:3,service:'Desk',recipient:'Example',
    target:'Case 1',title:'Reply',body:'',attachments:[],mode:'agent',state:'sent',createdAt:1,sentAt:2,
    request:'Instruction '+i,requestState,requestReason:requestState==='failed'?'Offline':''
  }))
  const calls=[]
  const {$,all}=mount(t,{async call(path,input){
    if(path==='atelier-outbox.list')return structuredClone({items})
    calls.push([path,input.id])
    items[2].requestState='done'
    items[2].requestReason=''
    return items[2]
  }})
  ;(await waitFor(()=>all('[role=tab]')[3])).click()
  await waitFor(()=>$('[data-part=retry-request]'))
  assert.equal(all('.deliveries [data-part=request]').length,3)
  assert.equal(all('[data-part=retry-request]').length,1)
  $('[data-part=retry-request]').click()
  await waitFor(()=>!$('[data-part=retry-request]'))
  assert.deepEqual(calls,[['atelier-outbox.retryRequest','2']])
})

test('a phone notice focuses the exact draft once and can switch to an affected connection',async t=>{
  const items=['first','second','third'].map((id,index)=>({id,revision:1,projectId:'p',taskId:id,project:'Linden',
    task:'Hours',title:id,service:'Desk',recipient:'Kai',target:index?'office':'studio',body:id,attachments:[],
    mode:'agent',state:index?'scheduled':'pending',createdAt:200+index,sendAt:Date.now()+60000}))
  const state={active:true,params:{mode:'mobile',draftId:'third'}}
  const listeners=new Set()
  const {w,$}=mount(t,{
    onState(cb){listeners.add(cb);cb(state);return ()=>listeners.delete(cb)},
    async call(method){
      if(method==='atelier-outbox.list')return {items,timeZone:'UTC'}
      if(method==='atelier-outbox.connections')return {projects:[{id:'p',name:'Linden'}],workspaces:[],connections:[
        {projectId:'p',service:'GitHub',connectionId:'other'},{projectId:'q',service:'GitHub',connectionId:'account'}]}
      assert.fail(method)
    }
  })
  await waitFor(()=>w.document.activeElement?.id==='draft-third')
  assert.equal($('main').dataset.pane,'detail')
  assert.equal($('.draft').id,'draft-second')
  $('.thread-back').click()
  await waitFor(()=>$('main').dataset.pane==='list')
  for(const cb of listeners)cb({...state,revision:1})
  await new Promise(r=>setTimeout(r,180))
  assert.equal($('main').dataset.pane,'list')
  state.params={mode:'mobile',connectionId:'account'}
  for(const cb of listeners)cb(state)
  await waitFor(()=>w.document.activeElement?.getAttribute('aria-label')==='q · GitHub')
})

test('a phone service notice opens the named pending request without deciding it', async t => {
  const packageId = 'atelier-slack-triage'
  const items = ['first','second'].map(id => ({
    packageId, id, project:'Harbor', task:'Reply', account:'Sample', request:{operation:id}
  }))
  const { $ } = mount(t, {
    onState(cb) { cb({active:true, params:{mode:'mobile',packageId,requestId:'second'}}); return () => {} },
    async call(path) {
      assert.equal(path,'atelier-outbox.list')
      return {items:[], requests:{items,failed:[]}}
    }
  })
  await waitFor(() => $('.service-request h2')?.textContent === 'second')
})
