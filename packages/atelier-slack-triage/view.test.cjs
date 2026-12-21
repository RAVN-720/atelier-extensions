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

async function mount(t,ready='article'){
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
  const grant=(id,name)=>({id,name,scope:'global',projectName:null,available:true})
  const first={id:'one',credentials:{user:grant('g1','NORTH_TOKEN'),app:null,linear:{saved:true},dm:null},projects:[{id:'p',name:'Store',workflows:[{id:'flow',name:'Review'}]}],connection:{teamId:'T12345678',userId:'U111111',url:'https://example.slack.com/'},
    routes:[{channel:item.channel,projectId:'p',enabled:true,workflowId:'',owner:'',auto:false,days:30,teamKey:'CASE',rules:''}],
    sync:{connected:true},items:[item]}
  const second={teamId:'T222222',userId:'U222222',url:'https://sample.slack.com/'}
  first.dmConnection=first.connection
  const studio={id:'two',credentials:{user:{missing:true},app:null,linear:null,dm:null},connection:second,dmConnection:second,projects:[{id:'p2',name:'Studio',workflows:[]}],
    routes:[{...first.routes[0],projectId:'p2'}],sync:{connected:true},items:[{...item,projectId:'p2',title:'Studio request'}]}
  const data={connections:[first,studio]}
  const calls=[]
  let state,revision=0
  const refresh=(taskId)=>state({active:true,revision:++revision,params:{taskId}})
  const server={read:()=>structuredClone(data)}
  const picks=[]
  w.atelierView={
    async requestHost(kind,{title}){assert.equal(kind,'pick-credential');picks.push(title);return server.pick?.()??null},
    onState(cb){state=cb;refresh();return ()=>{}},
    async call(path,args){
      const method=path.replace('atelier-slack-triage.','')
      calls.push([method,JSON.parse(JSON.stringify(args))])
      return method==='list'?server.read():server.write?.(method,args)||{ok:true}
    }
  }
  w.eval(view)
  await waitFor(()=>$(ready))
  return {w,$,button,change,fields,item,data,first,studio,server,refresh,calls,picks,grant}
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
    slot:'one',action:'merge',ticket:'CASE-15',id:'one',revision:1,title:'Arrival review',text:item.text
  })
})

test('stale decisions require re-reading and task history is read-only and isolated',async t=>{
  const {$,button,change,fields,item,server,refresh,calls}=await mount(t)
  change(fields('任務標題'),'Draft')
  item.revision++
  item.text='Updated report'
  refresh()
  await waitFor(()=>button('載入最新內容'))
  assert.equal(button('另開新票').disabled,true)
  button('載入最新內容').click()
  await waitFor(()=>fields('任務標題').value===item.title)
  item.taskId='t'
  server.read=()=>structuredClone({connections:[],items:[item,{...item,id:'two',taskId:'u',text:'other task'}]})
  refresh('t')
  await waitFor(()=>$('[data-part=slack-history] h3'))
  assert.equal($('button'),null)
  assert.match($('.history').textContent,/Updated report/)
  assert.doesNotMatch($('.history').textContent,/other task/)
  assert.deepEqual(calls.at(-1),['list',{taskId:'t'}])
  refresh('unrelated')
  await waitFor(()=>!$('#root').childElementCount)
})

const token=($,title)=>[...$('.settings').querySelectorAll('.token')].find(row=>row.textContent.startsWith(title))
const press=(row,text)=>[...row.querySelectorAll('button')].find(b=>b.textContent===text).click()

test('each token names its vault item; the picker replaces it, an optional one can go, and only configured threads import',async t=>{
  const {$,button,fields,change,calls,server,picks,first,grant,refresh}=await mount(t)
  button('設定').click()
  await waitFor(()=>$('.settings'))
  assert.equal($('input[type=password]'),null)
  assert.match(token($,'Slack 使用者權杖').textContent,/NORTH_TOKEN · 全域/)
  assert.doesNotMatch(token($,'Slack 使用者權杖').textContent,/移除/)
  assert.match(token($,'Linear API 金鑰').textContent,/先前儲存的權杖.*移除.*更換/)
  assert.match(token($,'私訊專用權杖').textContent,/沿用 Slack 使用者權杖/)
  press(token($,'即時接收權杖'),'選擇')
  await new Promise(r=>setTimeout(r,20))
  assert.equal(calls.some(([m])=>m==='connect'),false)
  server.pick=()=>grant('g2','EVENTS')
  press(token($,'即時接收權杖'),'選擇')
  await waitFor(()=>calls.some(([m])=>m==='connect'))
  assert.deepEqual(calls.find(([m])=>m==='connect')[1],{slot:'one',field:'app',credential:'g2'})
  assert.deepEqual(picks,Array(2).fill('選擇即時接收權杖（Socket Mode）'))
  await new Promise(r=>setTimeout(r,20))
  press(token($,'Linear API 金鑰'),'移除')
  await waitFor(()=>calls.filter(([m])=>m==='connect').length===2)
  assert.deepEqual(calls.filter(([m])=>m==='connect')[1][1],{slot:'one',field:'linear',credential:null})
  await new Promise(r=>setTimeout(r,20))
  const link=fields('Slack 訊息連結')
  change(link,'https://example.slack.com/archives/C00000000/p1700000000000000')
  assert.equal(button('補讀討論串').disabled,true)
  change(link,'https://example.slack.com/archives/C12345678/p1700000000000000?thread_ts=1699999999.222222')
  await waitFor(()=>!button('補讀討論串').disabled)
  button('補讀討論串').click()
  assert.deepEqual(calls.find(([m])=>m==='sync')[1],{slot:'one',channel:'C12345678',threadTs:'1699999999.222222'})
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

test('private inbox takes its own vault item and requires explicit project selection',async t=>{
  const {button,change,fields,calls,first,refresh,$,server,grant}=await mount(t)
  button('設定').click()
  await waitFor(()=>$('.settings'))
  assert.ok(button('啟用私訊擬稿').disabled)
  server.pick=()=>grant('g3','PRIVATE')
  press(token($,'私訊專用權杖'),'選擇')
  await waitFor(()=>calls.some(([m])=>m==='connect'))
  assert.deepEqual(calls.find(([m])=>m==='connect')[1],{slot:'one',field:'dm',credential:'g3'})
  assert.ok(button('啟用私訊擬稿').disabled)
  change(fields('私訊任務專案'),'p')
  await waitFor(()=>!button('啟用私訊擬稿').disabled)
  button('啟用私訊擬稿').click()
  const row=await waitFor(()=>calls.find(([m])=>m==='route')?.[1])
  assert.deepEqual(row,{slot:'one',channel:'dm',unified:true,projectId:'p',workflowId:'',owner:'',auto:true,days:1,teamKey:'',rules:'',enabled:true})
  first.routes.push(row)
  refresh()
  await waitFor(()=>button('暫停私訊擬稿'))
  assert.equal($('.route').textContent.includes('dm'),false)
  first.projects.push({id:'p3',name:'Third',workflows:[]})
  refresh()
  await waitFor(()=>fields('私訊任務專案').options.length===3)
  assert.equal(button('更換專案'),undefined)
  change(fields('私訊任務專案'),'p3')
  ;(await waitFor(()=>button('更換專案'))).click()
  const moved=await waitFor(()=>calls.filter(([m])=>m==='route')[1]?.[1])
  assert.deepEqual([moved.channel,moved.projectId,moved.enabled],['dm','p3',true])
})

test('workspace selector isolates inbox decisions, drafts, target links and connections',async t=>{
  const {button,change,fields,calls,studio,refresh,$,server,grant}=await mount(t)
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
  assert.equal(decision.slot,'two')
  assert.equal(decision.title,'Second draft')
  button('設定').click()
  await waitFor(()=>$('.settings'))
  assert.match(token($,'Slack 使用者權杖').textContent,/保管庫項目已刪除/)
  change(fields('私訊任務專案'),'p2')
  slots[0].click()
  await waitFor(()=>slots[0].getAttribute('aria-pressed')==='true')
  assert.equal(fields('私訊任務專案').value,'')
  assert.match(token($,'Slack 使用者權杖').textContent,/NORTH_TOKEN/)
  assert.ok(!fields('私訊任務專案').textContent.includes('Studio'))
  slots[1].click()
  await waitFor(()=>slots[1].getAttribute('aria-pressed')==='true')
  server.pick=()=>grant('g4','STUDIO_TOKEN')
  press(token($,'Slack 使用者權杖'),'更換')
  const connect=await waitFor(()=>calls.find(([m])=>m==='connect')?.[1])
  assert.deepEqual(connect,{slot:'two',field:'user',credential:'g4'})
  await waitFor(()=>calls.at(-1)[0]==='list')
  await new Promise(r=>setTimeout(r,20))
  const link=fields('Slack 訊息連結')
  change(link,'https://example.slack.com/archives/C12345678/p1700000000000000')
  assert.ok(button('補讀討論串').disabled)
  change(link,'https://sample.slack.com/archives/C12345678/p1700000000000000')
  await waitFor(()=>!button('補讀討論串').disabled)
  button('補讀討論串').click()
  const sync=await waitFor(()=>calls.find(([m])=>m==='sync')?.[1])
  assert.deepEqual(sync,{slot:'two',channel:'C12345678',threadTs:'1700000000.000000'})
  studio.pinnedProjectId='p2'
  refresh()
  await waitFor(()=>fields('私訊任務專案').value==='p2')
  button('設定所有直接標註').click()
  await waitFor(()=>fields('專案'))
  assert.equal(fields('專案').disabled,false)
  assert.equal(fields('專案').value,'p2')
  button('儲存頻道設定').click()
  const route=await waitFor(()=>calls.find(([m])=>m==='route')?.[1])
  assert.equal(route.projectId,'p2')
  assert.equal(route.slot,'two')
  assert.equal(route.channel,'*')
  assert.equal(route.groups,true)
  await waitFor(()=>!fields('專案'))
  button('啟用私訊擬稿').click()
  const dm=await waitFor(()=>calls.find(([m,r])=>m==='route'&&r.channel==='dm')?.[1])
  assert.equal(dm.slot,'two')
  assert.equal(dm.projectId,'p2')
})

test('late writes and stale lists stay isolated from the other inbox',async t=>{
  const {button,change,fields,server,refresh,data,studio,$,calls}=await mount(t)
  let release,fail
  server.read=()=>new Promise(resolve=>{release=resolve})
  server.write=()=>new Promise((resolve,reject)=>{fail=reject})
  refresh()
  $('button[aria-label="同步 Slack"]').click()
  await waitFor(()=>fail)
  assert.equal(calls.at(-1)[1].slot,'one')
  button('sample.slack.com').click()
  await waitFor(()=>fields('任務標題')?.value==='Studio request')
  const title=fields('任務標題')
  change(title,'Second draft')
  server.read=()=>structuredClone(data)
  server.write=null
  fail(new Error('First workspace failed'))
  await new Promise(resolve=>setTimeout(resolve,10))
  const old=structuredClone(data)
  old.connections[1].connection={...old.connections[1].connection,userId:'USTALE'}
  release(old)
  await waitFor(()=>calls.filter(([m])=>m==='list').length>=3)
  await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(fields('任務標題'),title)
  assert.equal(title.value,'Second draft')
  assert.equal($('[role=alert]'),null)
  assert.equal($('[data-part=loading-skeleton]'),null)
  $('button[aria-label="同步 Slack"]').click()
  await waitFor(()=>calls.some(([m,r])=>m==='sync'&&r.slot==='two'))
  studio.blocked=true
  studio.sync.error='帳號衝突'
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

test('any number of connections: one is added from the vault, a stopped one takes a new token, and one is removed',async t=>{
  const {$,button,calls,data,first,studio,server,refresh,grant,w}=await mount(t)
  server.pick=()=>grant('g5','EXTRA')
  server.write=method=>{
    if(method!=='connect')return {ok:true}
    data.connections.push({...studio,id:'three',connection:{teamId:'T333333',userId:'U333333',url:'https://third.slack.com/'},items:[],routes:[]})
    return {id:'three'}
  }
  button('新增連線').click()
  await waitFor(()=>$('.settings')&&button('third.slack.com')?.getAttribute('aria-pressed')==='true')
  assert.deepEqual(calls.find(([m])=>m==='connect')[1],{credential:'g5'})
  assert.equal($('[data-part=slack-workspaces]').children.length,3)

  studio.blocked=true
  server.write=null
  refresh()
  button('sample.slack.com').click()
  await waitFor(()=>button('sample.slack.com').textContent.includes('請重新選擇權杖'))
  assert.ok(button('補讀討論串').disabled)
  press(token($,'Slack 使用者權杖'),'更換')
  await waitFor(()=>calls.filter(([m])=>m==='connect').length===2)
  assert.equal(calls.filter(([m])=>m==='connect')[1][1].slot,'two')
  studio.conflict=true
  refresh()
  await waitFor(()=>!$('.token'))
  server.write=()=>{data.connections=[];return {ok:true}}
  button('移除連線').click()
  ;(await waitFor(()=>button('確認移除'))).click()
  await waitFor(()=>calls.some(([m])=>m==='disconnect'))
  assert.deepEqual(calls.find(([m])=>m==='disconnect')[1],{slot:'two'})
  await waitFor(()=>!$('header'))
  assert.equal(w.document.body.textContent.trim(),'Slack 回饋新增連線')
  server.write=()=>{throw new Error('這個 Slack 工作區已經連線。')}
  button('新增連線').click()
  await waitFor(()=>$('[role=alert]')?.textContent.includes('已經連線'))
})

test('a channel takes another project, and reports of the earlier one keep its settings or stay readable',async t=>{
  const {$,button,change,fields,calls,first,refresh,item}=await mount(t)
  first.projects.push({id:'p3',name:'Third',workflows:[]})
  refresh()
  button('設定').click()
  ;(await waitFor(()=>button('C12345678'))).click()
  await waitFor(()=>fields('專案'))
  assert.doesNotMatch($('.settings').textContent,/留在原專案/)
  change(fields('專案'),'p3')
  await waitFor(()=>$('.settings').textContent.includes('進行中的工作留在原專案'))
  button('儲存頻道設定').click()
  const saved=await waitFor(()=>calls.find(([m])=>m==='route')?.[1])
  assert.deepEqual([saved.channel,saved.projectId,saved.workflowId],['C12345678','p3',''])

  Object.assign(first.routes[0],{projectId:'p3',teamKey:'',previous:[{projectId:'p',teamKey:'CASE'}]})
  refresh()
  button('回報清單').click()
  await waitFor(()=>button('另開新票')&&!button('另開新票').disabled)
  delete first.routes[0].previous
  item.state='done'
  refresh()
  await waitFor(()=>button('已完成1')).then(tab=>tab.click())
  await waitFor(()=>$('article h3'))
  assert.equal($('article footer'),null)
  assert.equal($('article [role=alert]'),null)
})
