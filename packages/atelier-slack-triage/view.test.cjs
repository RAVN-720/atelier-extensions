const test=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {JSDOM}=require('jsdom')
const view=readFileSync(__dirname+'/dist/view.js','utf8')

async function waitFor(read){
  for(let i=0;i<120;i++){
    const value=read()
    if(value)return value
    await new Promise(r=>setTimeout(r,10))
  }
  assert.fail('Expected view did not appear')
}

async function mount(t){
  const dom=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true})
  const w=dom.window
  t.after(()=>w.close())
  const $=sel=>w.document.querySelector(sel)
  const button=text=>[...w.document.querySelectorAll('button')].find(node=>node.textContent.includes(text))
  const fields=label=>[...w.document.querySelectorAll('label')].find(node=>node.textContent.startsWith(label))?.querySelector('input,select,textarea')
  const change=(node,value)=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value)
    node.dispatchEvent(new w.Event(node.nodeName==='SELECT'?'change':'input',{bubbles:true}))
  }
  const item={id:'one',channel:'C12345678',revision:1,title:'Shipping report',text:'<script>sample</script>',projectId:'p',
    createdAt:1000,state:'review',candidates:[{taskId:'t',ticket:'CASE-15',title:'Shipping review'}]}
  const data={projects:[{id:'p',name:'Store',workflows:[{id:'flow',name:'Review'}]}],connection:{teamId:'T12345678',userId:'U111111',url:'https://example.slack.com/'},
    routes:[{channel:item.channel,projectId:'p',enabled:true,workflowId:'',owner:'',auto:false,days:30,teamKey:'CASE',rules:''}],
    sync:{connected:true},items:[item]}
  const second={teamId:'T222222',userId:'U222222',url:'https://sample.slack.com/'}
  data.secondary={connection:second,dmConnection:second,projects:[{id:'p2',name:'Studio',workflows:[]}],
    routes:[{...data.routes[0],projectId:'p2'}],sync:{connected:true},items:[{...item,projectId:'p2',title:'Studio request'}]}
  const calls=[]
  let state,revision=0
  const refresh=(taskId)=>state({active:true,revision:++revision,params:{taskId}})
  const server={read:()=>structuredClone(data)}
  w.atelierView={
    onState(cb){state=cb;refresh();return ()=>{}},
    async call(path,args){
      const method=path.replace('atelier-slack-triage.','')
      calls.push([method,JSON.parse(JSON.stringify(args))])
      return method==='list'?server.read():server.write?.(method,args)||{ok:true}
    }
  }
  w.eval(view)
  await waitFor(()=>$('article'))
  return {w,$,button,change,fields,item,data,server,refresh,calls}
}

test('retains edits during refresh and binds an explicit merge to the selected ticket and revision',async t=>{
  const {$,button,change,fields,item,server,refresh,calls,data}=await mount(t)
  assert.equal($('article script'),null)
  const title=fields('任務標題')
  change(title,'Arrival review')
  let resolve
  server.read=()=>new Promise(r=>{resolve=r})
  refresh()
  assert.equal(fields('任務標題'),title)
  assert.equal($('[data-part=loading-skeleton]'),null)
  resolve(structuredClone(data))
  server.read=()=>structuredClone(data)
  await new Promise(r=>setTimeout(r,10))
  assert.equal(title.value,'Arrival review')
  button('Shipping review').click()
  await waitFor(()=>!button('合併並追加').disabled)
  button('合併並追加').click()
  await waitFor(()=>calls.some(([m])=>m==='decide'))
  assert.deepEqual(calls.find(([m])=>m==='decide')[1],{
    slot:'primary',action:'merge',ticket:'CASE-15',id:'one',revision:1,title:'Arrival review',text:item.text
  })
})

test('stale decisions require re-reading and task history is read-only and isolated',async t=>{
  const {$,button,change,fields,item,data,refresh,calls}=await mount(t)
  change(fields('任務標題'),'Draft')
  item.revision++
  item.text='Updated report'
  refresh()
  await waitFor(()=>button('載入最新內容'))
  assert.equal(button('另開新票').disabled,true)
  button('載入最新內容').click()
  await waitFor(()=>fields('任務標題').value===item.title)
  item.taskId='t'
  data.items.push({...item,id:'two',taskId:'u',text:'other task'})
  refresh('t')
  await waitFor(()=>$('[data-part=slack-history] h3'))
  assert.equal($('button'),null)
  assert.match($('.history').textContent,/Updated report/)
  assert.doesNotMatch($('.history').textContent,/other task/)
  assert.deepEqual(calls.at(-1),['list',{taskId:'t'}])
  refresh('unrelated')
  await waitFor(()=>!$('#root').childElementCount)
})

test('connection uses private fields, clears them on submission and accepts only configured thread links',async t=>{
  const {w,$,button,fields,change,calls}=await mount(t)
  button('設定').click()
  const secret=await waitFor(()=>fields('Slack 使用者權杖'))
  assert.equal(secret.type,'password')
  change(secret,'sample-value')
  button('驗證並儲存連線').click()
  assert.equal(secret.value,'')
  await waitFor(()=>calls.filter(([m])=>m==='list').length>1)
  assert.doesNotMatch(w.document.body.textContent,/sample-value/)
  const link=fields('Slack 訊息連結')
  change(link,'https://example.slack.com/archives/C00000000/p1700000000000000')
  assert.equal(button('補讀討論串').disabled,true)
  change(link,'https://example.slack.com/archives/C12345678/p1700000000000000?thread_ts=1699999999.222222')
  await waitFor(()=>!button('補讀討論串').disabled)
  button('補讀討論串').click()
  assert.deepEqual(calls.find(([m])=>m==='sync')[1],{slot:'primary',channel:'C12345678',threadTs:'1699999999.222222'})
  button('新增頻道').click()
  await waitFor(()=>fields('專案'))
  change(fields('專案'),'p')
  change(fields('Slack 頻道 ID'),'C87654321')
  await waitFor(()=>!button('儲存頻道設定').disabled)
  button('儲存頻道設定').click()
  const route=calls.find(([m])=>m==='route')[1]
  assert.equal(route.auto,false)
  assert.equal(route.days,30)
  assert.equal(route.projectId,'p')
  assert.equal(route.channel,'C87654321')
})

test('private inbox has an isolated connection and requires explicit project selection',async t=>{
  const {button,change,fields,calls,data,refresh,$}=await mount(t)
  button('設定').click()
  const secret=await waitFor(()=>fields('私訊專用 Slack 使用者權杖'))
  assert.equal(secret.type,'password')
  assert.ok(button('啟用私訊擬稿').disabled)
  change(secret,'sample-dm')
  button('驗證私訊連線').click()
  await waitFor(()=>calls.some(([m])=>m==='connect'))
  assert.equal(secret.value,'')
  assert.deepEqual(calls.find(([m])=>m==='connect')[1],{slot:'primary',dmUserToken:'sample-dm'})
  data.dmConnection=data.connection
  refresh()
  await waitFor(()=>button('更新私訊連線'))
  assert.ok(button('啟用私訊擬稿').disabled)
  change(fields('私訊任務專案'),'p')
  await waitFor(()=>!button('啟用私訊擬稿').disabled)
  button('啟用私訊擬稿').click()
  const row=await waitFor(()=>calls.find(([m])=>m==='route')?.[1])
  assert.deepEqual(row,{slot:'primary',channel:'dm',unified:true,projectId:'p',workflowId:'',owner:'',auto:true,days:1,teamKey:'',rules:'',enabled:true})
  data.routes.push(row)
  refresh()
  await waitFor(()=>button('暫停私訊擬稿'))
  assert.ok(fields('私訊任務專案').disabled)
  assert.equal($('.route').textContent.includes('dm'),false)
})

test('workspace selector isolates inbox decisions, drafts, target links and secret inputs',async t=>{
  const {button,change,fields,calls,data,refresh,$}=await mount(t)
  const slots=$('[data-part=slack-workspaces]').querySelectorAll('button')
  assert.match(slots[0].textContent,/example.slack.com.*T12345678.*U111111/)
  assert.match(slots[1].textContent,/sample.slack.com.*T222222.*U222222/)
  change(fields('任務標題'),'First draft')
  slots[1].click()
  await waitFor(()=>fields('任務標題')?.value==='Studio request')
  change(fields('任務標題'),'Second draft')
  slots[0].click()
  await waitFor(()=>fields('任務標題')?.value==='First draft')
  slots[1].click()
  await waitFor(()=>fields('任務標題')?.value==='Second draft')
  button('另開新票').click()
  const decision=await waitFor(()=>calls.find(([m])=>m==='decide')?.[1])
  assert.equal(decision.slot,'secondary')
  assert.equal(decision.title,'Second draft')
  button('設定').click()
  await waitFor(()=>fields('Slack 使用者權杖'))
  change(fields('Slack 使用者權杖'),'example-data')
  change(fields('私訊專用 Slack 使用者權杖'),'other-data')
  change(fields('私訊任務專案'),'p2')
  slots[0].click()
  await waitFor(()=>slots[0].getAttribute('aria-pressed')==='true')
  for(const name of ['Slack 使用者權杖','私訊專用 Slack 使用者權杖','私訊任務專案'])assert.equal(fields(name).value,'')
  assert.ok(!fields('私訊任務專案').textContent.includes('Studio'))
  slots[1].click()
  await waitFor(()=>slots[1].getAttribute('aria-pressed')==='true')
  assert.equal(fields('Slack 使用者權杖').value,'')
  change(fields('Slack 使用者權杖'),'fictional')
  button('驗證並儲存連線').click()
  await waitFor(()=>calls.at(-1)[0]==='list')
  assert.deepEqual(calls.find(([m])=>m==='connect')[1],{slot:'secondary',userToken:'fictional'})
  const link=fields('Slack 訊息連結')
  change(link,'https://example.slack.com/archives/C12345678/p1700000000000000')
  assert.ok(button('補讀討論串').disabled)
  change(link,'https://sample.slack.com/archives/C12345678/p1700000000000000')
  await waitFor(()=>!button('補讀討論串').disabled)
  button('補讀討論串').click()
  const sync=await waitFor(()=>calls.find(([m])=>m==='sync')?.[1])
  assert.deepEqual(sync,{slot:'secondary',channel:'C12345678',threadTs:'1700000000.000000'})
  data.secondary.pinnedProjectId='p2'
  refresh()
  await waitFor(()=>fields('私訊任務專案').disabled)
  assert.equal(fields('私訊任務專案').value,'p2')
  button('設定所有直接標註').click()
  await waitFor(()=>fields('專案'))
  assert.ok(fields('專案').disabled)
  assert.equal(fields('專案').value,'p2')
  button('儲存頻道設定').click()
  const route=await waitFor(()=>calls.find(([m])=>m==='route')?.[1])
  assert.equal(route.projectId,'p2')
  assert.equal(route.slot,'secondary')
  assert.equal(route.channel,'*')
  assert.equal(route.groups,true)
  await waitFor(()=>!fields('專案'))
  button('啟用私訊擬稿').click()
  const dm=await waitFor(()=>calls.find(([m,r])=>m==='route'&&r.channel==='dm')?.[1])
  assert.equal(dm.slot,'secondary')
  assert.equal(dm.projectId,'p2')
})

test('late writes and stale lists stay isolated from the other inbox',async t=>{
  const {button,change,fields,server,refresh,data,$,calls}=await mount(t)
  let release,fail
  server.read=()=>new Promise(resolve=>{release=resolve})
  server.write=()=>new Promise((resolve,reject)=>{fail=reject})
  refresh()
  $('button[aria-label="同步 Slack"]').click()
  await waitFor(()=>fail)
  assert.equal(calls.at(-1)[1].slot,'primary')
  button('sample.slack.com').click()
  await waitFor(()=>fields('任務標題')?.value==='Studio request')
  const title=fields('任務標題')
  change(title,'Second draft')
  server.read=()=>structuredClone(data)
  server.write=null
  fail(new Error('First workspace failed'))
  await new Promise(resolve=>setTimeout(resolve,10))
  const old=structuredClone(data)
  old.secondary.connection={...old.secondary.connection,userId:'USTALE'}
  release(old)
  await waitFor(()=>calls.filter(([m])=>m==='list').length>=3)
  await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(fields('任務標題'),title)
  assert.equal(title.value,'Second draft')
  assert.equal($('[role=alert]'),null)
  assert.equal($('[data-part=loading-skeleton]'),null)
  $('button[aria-label="同步 Slack"]').click()
  await waitFor(()=>calls.some(([m,r])=>m==='sync'&&r.slot==='secondary'))
  data.secondary.blocked=true
  data.secondary.sync.error='帳號衝突'
  refresh()
  await waitFor(()=>$('[role=alert]'))
  assert.ok(button('另開新票').disabled)
  assert.ok($('button[aria-label="同步 Slack"]').disabled)
})

test('an older approval response cannot clear an edit made after switching away and back',async t=>{
  const {server,change,fields,button,$}=await mount(t)
  let resolve
  server.write=()=>new Promise(done=>{resolve=done})
  change(fields('任務標題'),'Submitted')
  button('另開新票').click()
  await waitFor(()=>resolve)
  button('sample.slack.com').click()
  await waitFor(()=>fields('任務標題')?.value==='Studio request')
  button('example.slack.com').click()
  await waitFor(()=>fields('任務標題')?.value==='Submitted')
  change(fields('任務標題'),'Later edit')
  resolve({ok:true})
  await new Promise(done=>setTimeout(done,20))
  assert.equal(fields('任務標題').value,'Later edit')
  assert.equal($('[role=alert]'),null)
})
