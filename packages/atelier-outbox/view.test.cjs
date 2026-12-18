const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {JSDOM}=require('jsdom')

async function waitFor(read){
  for(let i=0; i<120; i++){
    const result=read()
    if(result)return result
    await new Promise(resolve=>setTimeout(resolve,15))
  }
  assert.fail('Expected UI did not appear')
}

test('scope checks to group, keep inline changes, confirm exact revisions and schedule',async t=>{
  const dom=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const $=selector=>w.document.querySelector(selector)
  const all=selector=>[...w.document.querySelectorAll(selector)]
  const items=['Cloud','Cloud','Leaf'].map((project,id)=>({
    projectId:project,project,id:String(id),task:'Sample',taskId:'task'+id,
    revision:1,service:'Desk',recipient:'Example',target:'Case '+id,title:'Review '+id,
    body:'Hello',attachments:[],mode:id===1?'direct':'agent',state:'pending'
  }))
  const decisions=[]
  w.atelierView={
    onState(cb){cb({active:true});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:structuredClone(items),timeZone:'Asia/Taipei'}
      if(path==='atelier-outbox.save') {
        const row=items[input.id]
        assert.equal(row.revision,input.revision)
        row.revision++
        row.body=input.body
        return {...row}
      }
      if(path==='atelier-outbox.decide'){
        decisions.push(JSON.parse(JSON.stringify(input)))
        return {items:[]}
      }
      if(path==='atelier-outbox.connections') return {projects:[{id:'a',name:'Cloud',github:true,asana:false}]}
      assert.fail('Unexpected procedure')
    }
  }
  w.eval(readFileSync(__dirname+'/dist/view.js','utf8'))
  await waitFor(()=>$('textarea'))
  assert.equal(all('.group-title').length,2)
  const box=$('textarea')
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,'value').set.call(box,'Changed')
  box.dispatchEvent(new w.Event('input',{bubbles:true}))
  box.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  await waitFor(()=>items[0].revision===2)
  $('.group-title input').click()
  await waitFor(()=>all('.row input:checked').length===2)
  all('.modes button')[1].click()
  await waitFor(()=>all('.group-title').length===3)
  assert.equal(all('.row input:checked').length,2)
  all('.row button')[1].click()
  await waitFor(()=>$('textarea').value==='Hello')
  assert.equal($('input[type=file]'),null)
  $('.actions .primary').click()
  await waitFor(()=>$('dialog'))
  assert.equal(decisions.length,0)
  assert.ok($('dialog').textContent.includes('Changed'))
  $('dialog footer .primary').click()
  await waitFor(()=>decisions.length)
  assert.equal(decisions[0].action,'schedule')
  assert.ok(decisions[0].sendAt>Date.now())
  assert.deepEqual(decisions[0].items,[{id:'0',revision:2},{id:'1',revision:1}])
  await waitFor(()=>!$('dialog'))
  $('.top .icon-btn').click()
  await waitFor(()=>$('input[type=password]'))
  assert.equal($('input[type=password]').value,'')
  $('.connections button').click()
  await waitFor(()=>$('.connections button.danger'))
})

test('private drafts display category and opt-in progress across refresh; cancellation is explicit', async t=>{
  const dom=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const $=sel=>w.document.querySelector(sel)
  const button=text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===text)
  const rule={projectId:'p',workspace:'example.slack.com',enabled:false,streaks:{availability:0,thanks:0,received:0}}
  const item={projectId:'p',project:'Sample',taskId:'task',task:'Inbox',id:'1',revision:1,service:'Slack',recipient:'A',title:'Update',
    workspace:rule.workspace,category:'availability',eligible:true,mode:'agent',state:'pending',body:'Hello',attachments:[]}
  let notify
  const decisions=[]
  w.atelierView={
    onState(cb){notify=cb;cb({active:true});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({learning:[rule],items:[item],timeZone:'Asia/Taipei'})
      if(path==='atelier-outbox.learning'){
        assert.deepEqual(JSON.parse(JSON.stringify(input)),{projectId:'p',workspace:rule.workspace,enabled:true})
        rule.enabled=true
        return structuredClone(rule)
      }
      if(path==='atelier-outbox.decide'){decisions.push(input.action);return {items:[]}}
      assert.fail('Unexpected call')
    }
  }
  w.eval(readFileSync(__dirname+'/dist/view.js','utf8'))
  await waitFor(()=>button('核准規則'))
  assert.match($('.dm-state').textContent,/行程與出勤/)
  button('核准規則').click()
  await waitFor(()=>$('.learning .primary'))
  assert.equal(rule.enabled,false)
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
  await waitFor(()=>button('已排程 1'))
  button('已排程 1').click()
  ;(await waitFor(()=>button('取消自動送出'))).click()
  await waitFor(()=>$('dialog footer .primary'))
  assert.deepEqual(decisions,[])
  $('dialog footer .primary').click()
  await waitFor(()=>decisions.length)
  assert.deepEqual(decisions,['cancel'])
})

test('same display names cannot hide different workspaces or reuse a credential field',async t=>{
  const dom=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const $=sel=>w.document.querySelector(sel)
  const all=sel=>[...w.document.querySelectorAll(sel)]
  const change=(el,value)=>{el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}))}
  const items=['east','west'].map(id=>({id,projectId:id,project:'Ops',taskId:id,task:'Inbox',workspace:id+'.slack.com',
    category:'received',revision:1,service:'Slack',recipient:'Example',title:'Receipt',body:'Hello',attachments:[],mode:'direct',state:'pending'}))
  const calls=[]
  w.atelierView={
    onState(cb){cb({active:true});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items,timeZone:'UTC'})
      if(path==='atelier-outbox.connections')return {projects:items.map(({id,project})=>({id,name:project})),slack:items.map(({projectId,workspace})=>({projectId,workspace}))}
      if(path==='atelier-outbox.connect'){calls.push(JSON.parse(JSON.stringify(input)));return {}}
      assert.fail('Unexpected procedure')
    }
  }
  w.eval(readFileSync(__dirname+'/dist/view.js','utf8'))
  await waitFor(()=>$('.rail input[type=checkbox]'))
  assert.deepEqual(all('.row .domain').map(el=>el.textContent),['east.slack.com','west.slack.com'])
  $('.rail input[type=checkbox]').click()
  await waitFor(()=>$('.bar [role=alert]'))
  assert.ok(all('.actions button').every(b=>b.disabled))
  all('.row input')[1].click()
  await waitFor(()=>!$('.actions button').disabled)
  assert.equal($('.bar .domain').textContent,'east.slack.com')
  $('.top .icon-btn').click()
  await waitFor(()=>$('.connections select'))
  change(all('.connections select')[1],'Slack')
  await waitFor(()=>all('.connections select')[2]?.value==='east.slack.com')
  $('input[type=password]').value='first'
  change($('.connections select'),'west')
  await waitFor(()=>all('.connections select')[2]?.value==='west.slack.com')
  assert.equal($('input[type=password]').value,'')
  $('input[type=password]').value='second'
  $('.connections .primary').click()
  await waitFor(()=>calls.length)
  assert.deepEqual(calls,[{projectId:'west',service:'Slack',workspace:'west.slack.com',token:'second'}])
})

test('review a bound plan, remove a follow-up and confirm only what remains', async t=>{
  const dom=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const $=sel=>w.document.querySelector(sel)
  const button=text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===text)
  const plan={projectId:'p',project:'Sample',taskId:'t',task:'Inbox',id:'1',revision:1,service:'Google Slides',
    recipient:'Example',title:'Plan',state:'pending',body:'Thank you',attachments:[],mode:'agent',
    actions:[{title:'First',body:'Remove example'},{title:'Second',body:'Keep example'}]}
  w.atelierView={
    onState(cb){cb({active:true});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return structuredClone({items:[plan],timeZone:'Asia/Taipei'})
      if(path==='atelier-outbox.save'){
        plan.revision++
        plan.actions=input.actions
        return structuredClone(plan)
      }
      assert.fail('Unexpected procedure')
    }
  }
  w.eval(readFileSync(__dirname+'/dist/view.js','utf8'))
  ;(await waitFor(()=>button('移除操作'))).click()
  await waitFor(()=>plan.actions.length===1)
  await waitFor(()=>$('[aria-label="修改意見"]'))
  $('.row input').click()
  ;(await waitFor(()=>{const b=button('核准並執行');return b&&!b.disabled&&b})).click()
  const dialog=await waitFor(()=>$('dialog'))
  assert.match(dialog.textContent,/Keep example/)
  assert.doesNotMatch(dialog.textContent,/Remove example/)
})
