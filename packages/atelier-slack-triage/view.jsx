import { useState, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, CircleCheck, GitMerge, Hash, Inbox, MessagesSquare, Plus, RefreshCw, Search, Settings2, Split, X } from 'lucide-react'
import { Button, Checkbox, Input, MultilineInput, Pressable } from '../../view-ui/Controls'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const bridge = globalThis.atelierView
const call = (method, input) => bridge.call('atelier-slack-triage.' + method, input)
const labels = {new:'新問題',review:'待判斷',processing:'處理中',linked:'已關聯',ignored:'已略過',failed:'需處理',done:'已完成'}
const groups = {open:'待判斷',tracked:'追蹤中',done:'已完成',ignored:'已略過'}
const bucket = x => ['new','review','failed'].includes(x.state) ? 'open' : ['linked','processing'].includes(x.state) ? 'tracked' : x.state
const time = value => value ? new Date(value).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}) : ''
const emptyRoute = {channel:'',projectId:'',workflowId:'',owner:'',auto:false,days:30,teamKey:'',rules:'',enabled:true}
const nameOf = (projects,id) => projects.find(x=>x.id===id)?.name || id
const statusOf = x => x.reason || labels[x.state]
const keyOf = x => x.ticket || x.taskId || ''

function Credentials({connection:c,run,busy}) {
  const user=useRef(null), app=useRef(null), linear=useRef(null)
  function connect(){
    const input={userToken:user.current.value.trim()}
    if(app.current.value.trim()) input.appToken=app.current.value.trim()
    if(linear.current.value.trim()) input.linearToken=linear.current.value.trim()
    for (const ref of [user,app,linear]) ref.current.value=''
    run('connect',input)
  }
  return <section className="panel stack">
    <h3>服務連線</h3>
    {c.teamId && <div className="line positive"><CircleCheck/>{c.teamId} · {c.userId}</div>}
    {[[user,'Slack 使用者權杖',c.teamId],[app,'Slack 應用程式權杖（即時接收）',c.hasApp],[linear,'Linear API 金鑰',c.hasLinear]].map(([ref,title,saved])=>
      <label key={title}>{title}
        <Input type="password" autoComplete="new-password" spellCheck={false} placeholder={saved?'已儲存，留空保留':ref===user?'必填':'選填'} ref={ref}/>
      </label>)}
    <Button disabled={busy} onClick={connect}>驗證並儲存連線</Button>
  </section>
}

function Route({initial,projects,busy,run,close,connected}) {
  const [row,set]=useState(initial)
  const change = fields => set(prev=>({...prev,...fields}))
  const direct=row.channel==='*'
  const workflows=projects.find(x=>x.id===row.projectId)?.workflows || []
  const field = (key,title,props={}) => <label>{title}<Input value={row[key]??''} onChange={e=>change({[key]:e.target.value})} {...props}/></label>
  const flag = (key,title) => <label className="line"><Checkbox checked={row[key]} onChange={e=>change({[key]:e.target.checked})}/>{title}</label>
  const save = () => {
    const payload=Object.fromEntries(Object.keys(emptyRoute).map(k=>[k,typeof row[k]==='string'?row[k].trim():row[k]]))
    run('route',{...payload,days:Number(row.days)}, close)
  }
  return <section className="stack panel">
    <h3 className="line">{direct?'所有直接標註':initial.channel?'# '+initial.channel:'新增頻道'}<Button variant="icon" className="end" aria-label="關閉頻道設定" onClick={close}><X/></Button></h3>
    <div className="pair">
      {!direct&&<> {field('channel','Slack 頻道 ID',{readOnly:!!initial.channel})}
      {field('days','首次回補天數（1–365）',{type:'number',min:1,max:365,readOnly:!!initial.channel})}
      </>}<label>專案<select disabled={!!initial.projectId} value={row.projectId} onChange={e=>change({projectId:e.target.value,workflowId:''})}>
        <option value="">選擇專案</option>{projects.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
      </select></label>
      <label>工作流程<select value={row.workflowId} onChange={e=>change({workflowId:e.target.value})}>
        <option value="">預設</option>{workflows.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
      </select></label>
      {!direct&&<> {field('teamKey','Linear 團隊代號',{placeholder:'留空只建立 Atelier 任務'})}
      {field('owner','Linear 負責人 UUID',{placeholder:'選填'})}</>}
    </div>
    {!direct&&<> <label>分類規則<MultilineInput maxLength={4096} rows={3} value={row.rules} onChange={e=>change({rules:e.target.value})}/></label>
    <small>每行一條。完全符合的訊息會略過，在關鍵字前加 + 可標記新問題。</small>
    {flag('enabled','接收這個頻道的訊息')}
    {flag('auto','自動建立任務與追加後續工作')}
    {row.enabled&&row.auto&&<p className="attention">啟用前的舊訊息只會交由人工確認。啟用後，符合條件的新訊息可直接建立或追加工作{row.teamKey?'，並寫入 Linear':''}。不會自動傳送 Slack 訊息。</p>}
    </>}
    {direct&&<>
      {flag('enabled','自動處理所有直接標註我的新訊息')}
      <p>含可搜尋的私訊與私密頻道。任務只記錄時間和連結，同一串會追加到原任務。需 Slack 使用者權限 search:read。</p>
    </>}
    {!connected&&<p>請先連接 Slack。</p>}
    <Button variant="primary" disabled={busy||!connected||!row.projectId||!row.channel.trim()||!Number.isInteger(Number(row.days))||Number(row.days)<1||Number(row.days)>365} onClick={save}>儲存頻道設定</Button>
  </section>
}

function DirectMessages({data,run,busy}) {
  const token=useRef(null)
  const account=data.dmConnection
  const saved=data.routes.find(r=>r.channel==='dm')
  const [project,setProject]=useState('')
  const projectId=saved?.projectId||project
  const enabled=!!saved?.enabled
  const sync=data.sync.dm
  function connect(){
    const dmUserToken=token.current.value.trim()
    token.current.value=''
    if(dmUserToken)run('connect',{dmUserToken})
  }
  return <section className="stack panel" data-part="slack-dm">
    <div className="line"><h3>一對一私訊</h3>
      <small className="end">{!enabled?'未啟用':sync?.error?'需處理':sync?.lastSync?'上次同步 '+time(sync.lastSync):'等待同步'}</small>
    </div>
    <p>新私訊不必標註你。若你尚未回覆，Agent 會判斷是否需要擬稿，並把分類好的草稿放進待發送匣。</p>
    {account?.teamId&&<div className="positive">{account.url} · {account.userId}</div>}
    <label>私訊專用 Slack 使用者權杖<Input ref={token} type="password" autoComplete="new-password" spellCheck={false}
      placeholder={account?.teamId?'已儲存，重新授權時再填寫':'需 search:read 和 im:history'}/></label>
    <Button disabled={busy} onClick={connect}>驗證私訊連線</Button>
    <label>私訊任務專案<select value={projectId} disabled={!!saved} onChange={e=>setProject(e.target.value)}>
      <option value="">選擇專案</option>
      {data.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>
    <small>只處理啟用後的新訊息。任務保留時間和連結。請選擇有權查看私訊連結的專案，儲存後無法更換。</small>
    <Button variant={enabled?'secondary':'primary'} disabled={busy||!projectId||(!enabled&&!account?.teamId)}
      onClick={()=>run('route',{...emptyRoute,channel:'dm',auto:true,days:1,enabled:!enabled,projectId})}>
      {enabled?'暫停私訊擬稿':'啟用私訊擬稿'}
    </Button>
  </section>
}

function Settings({data,run,busy}) {
  const [target,select]=useState(null)
  const channels=data.routes.filter(r=>r.channel!=='dm')
  return <div className="settings">
    <div className="stack"><DirectMessages data={data} run={run} busy={busy}/><Credentials connection={data.connection} run={run} busy={busy}/><ImportThread routes={data.routes} run={run} busy={busy}/></div>
    <div className="stack">
      <section className="panel stack">
        {!data.routes.some(r=>r.channel==='*')&&<Button onClick={()=>select({...emptyRoute,channel:'*',auto:true})}>設定所有直接標註</Button>}
        <div className="line"><h3>接收頻道</h3><Button className="end" onClick={()=>select(emptyRoute)}><Plus/>新增頻道</Button></div>
        {channels.map(route=><Pressable className="line route" aria-pressed={target?.channel===route.channel} key={route.channel} onClick={()=>select(route)}>
          <Hash/>{route.channel==='*'?'所有直接標註':route.channel}<strong>{nameOf(data.projects,route.projectId)}</strong>
          <small className="end">{!route.enabled?'已暫停':route.auto?'自動處理':'人工確認'}</small>
        </Pressable>)}
        {!channels.length&&<p>尚未指定頻道</p>}
      </section>
      {target&&<Route key={target.channel} initial={target} projects={data.projects} run={run} connected={!!data.connection.teamId} busy={busy} close={()=>select(null)}/>}
    </div>
  </div>
}

function Source({item}) {
  return <div className="stack source">
    <div className="line"><Hash/>{item.channel}<small>{time(item.createdAt)}</small><span className="end">{labels[item.state]}</span></div>
    <p>{item.text}</p>
    {item.url&&<Input aria-label="Slack 討論串網址" readOnly value={item.url} onFocus={e=>e.target.select()}/>}
    {item.ticketUrl&&<Input aria-label="工單網址" readOnly value={item.ticketUrl} onFocus={e=>e.target.select()}/>}
    {item.reason&&<p className={item.state==='failed'?'attention':'hint'}>{item.reason}</p>}
    {item.reply&&<p>回覆 · {item.reply}</p>}
  </div>
}

function ImportThread({routes,run,busy}) {
  const [value,set]=useState('')
  let channel, threadTs
  try {
    const url=new URL(value.trim())
    const m=/^\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})\/?$/.exec(url.pathname)
    if(url.protocol==='https:'&&url.hostname.endsWith('.slack.com')&&m) {
      channel=m[1]
      threadTs=url.searchParams.get('thread_ts')||m[2]+'.'+m[3]
    }
  } catch { /* incomplete URL */ }
  const valid=routes.some(r=>r.enabled&&r.channel===channel)&&/^\d{10}\.\d{6}$/.test(threadTs)
  return <section className="panel stack">
    <h3>補讀舊討論串</h3>
    <label>Slack 訊息連結<Input type="url" value={value} onChange={e=>set(e.target.value)}/></label>
    {value&&!valid&&<small>請使用已啟用頻道的 Slack 訊息連結。</small>}
    <Button disabled={busy||!valid} onClick={()=>run('sync',{channel,threadTs},()=>set(''))}>補讀討論串</Button>
  </section>
}

function Detail({item,project,route,draft,change,run,busy,back}) {
  const dm=item.kind==='dm'
  const editable=!dm&&['new','review'].includes(item.state)
  const blocked = !!draft && draft.revision!==item.revision
  const values = draft||{revision:item.revision,title:item.title,text:item.text,target:''}
  const update = patch=>change({...values,...patch})
  const disabled = busy||blocked||!route?.enabled||item.deleted
  const mergeTarget=values.target.trim()
  const candidate = item.candidates?.find(c=>keyOf(c)===mergeTarget)
  const decide = action=>{
    const input={id:item.id,revision:item.revision,action}
    if(['merge','create','split'].includes(action)&&editable) {
      input.title=values.title.trim()
      input.text=values.text.trim()
    }
    if(action==='merge'){
      if(candidate?.taskId&&!candidate.ticket)input.taskId=candidate.taskId
      else if(candidate?.ticket||/^[a-z][a-z0-9]*-\d+$/i.test(mergeTarget))input.ticket=mergeTarget.toUpperCase()
      else input.taskId=mergeTarget
    }
    run('decide',input,()=>change(null))
  }
  const empty=editable&&(!values.title.trim()||!values.text.trim()||values.title.length>256||values.text.length>10000)
  return <article className="panel stack">
    <div className="line"><Button className="back" onClick={back}><ArrowLeft/>返回</Button>
      <strong>{project}</strong><small className="end">{keyOf(item)}</small>
    </div>
    {!editable&&<h3>{item.title}</h3>}
    <Source item={item}/>
    {!route?.enabled&&<p role="alert">請先在設定啟用此頻道。</p>}
    {blocked&&<div role="alert" className="stack">這則回報已更新。請確認原文後重新填寫。
      <Button onClick={()=>change(null)}>載入最新內容</Button></div>}
    {editable&&<>
      <label>任務標題<Input maxLength={256} value={values.title} onChange={e=>update({title:e.target.value})}/></label>
      <label>需求與驗收條件<MultilineInput maxLength={10000} rows={4} value={values.text} onChange={e=>update({text:e.target.value})}/></label>
      {values.text.length>10000&&<p role="alert">請將需求與驗收條件縮短至 10,000 字以內。</p>}
      <h3>{route?.teamKey?'合併至既有工單或任務':'追加至既有任務'}</h3>
      {item.candidates?.map(c=><Pressable className="candidate" disabled={c.canceled||c.status==='canceled'} key={keyOf(c)} aria-pressed={keyOf(c)===mergeTarget} onClick={()=>update({target:keyOf(c)})}>
        <GitMerge/><span><strong>{c.title}</strong><small>{keyOf(c)}{(c.canceled||c.status==='canceled')&&' · 已取消'}</small></span>
      </Pressable>)}
      <div className="line merge">
        <Input aria-label="工單編號或任務 ID" placeholder={route?.teamKey?'工單編號或任務 ID':'任務 ID'} value={values.target} onChange={e=>update({target:e.target.value})}/>
        <Button disabled={disabled||empty||!mergeTarget||candidate?.canceled||candidate?.status==='canceled'} onClick={()=>decide('merge')}><GitMerge/>合併並追加</Button>
      </div>
    </>}
    {!dm&&<footer className="line">
      {(editable||item.state==='failed')&&<Button disabled={disabled} onClick={()=>decide('ignore')}>略過</Button>}
      {['failed','ignored'].includes(item.state)&&<Button disabled={disabled} onClick={()=>decide('retry')}>重新處理</Button>}
      {(editable||['done','linked'].includes(item.state))&&<Button disabled={disabled||empty} onClick={()=>decide('split')}><Split/>拆成另一題</Button>}
      {editable&&<Button variant="primary" className="end" disabled={disabled||empty} onClick={()=>decide('create')}><Plus/>{route?.teamKey?'另開新票':'建立任務'}</Button>}
      {['done','linked'].includes(item.state)&&<Button variant="primary" className="end" disabled={disabled||(!!item.reply&&!item.reply.startsWith('無法'))} onClick={()=>decide('draft')}>請 Agent 擬稿</Button>}
    </footer>}
  </article>
}

function InboxPanel({data,run,busy,settings}) {
  const [tab,select]=useState('open'), [query,search]=useState(''), [mode,groupBy]=useState('project')
  const [id,pick]=useState(null), [drafts,setDrafts]=useState({})
  const [mobile,expand]=useState(false)
  const byProject=x=>nameOf(data.projects,x.projectId)
  const rows=data.items.filter(x=>bucket(x)===tab&&[x.title,x.text,x.ticket,x.channel,x.taskId,byProject(x)].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const sections=new Map()
  for(const x of rows){
    const key=mode==='task'?x.taskId:x.projectId
    if(!sections.has(key))sections.set(key,[])
    sections.get(key).push(x)
  }
  const cur=rows.find(x=>x.id===id)||rows[0]
  useEffect(()=>{ if(cur&&cur.id!==id)pick(cur.id) },[cur?.id,id])
  return <>
    <div className="line tabs">
      {Object.entries(groups).map(([key,name])=><Pressable key={key} aria-pressed={tab===key} onClick={()=>{select(key);expand(false)}}>
        {name}<small>{data.items.filter(x=>bucket(x)===key).length}</small></Pressable>)}
    </div>
    <main data-detail={mobile&&!!cur}>
      <aside>
        <div className="line tools"><Search/><Input type="search" placeholder="搜尋回報" aria-label="搜尋回報" value={query} onChange={e=>search(e.target.value)}/>
          <select aria-label="分組方式" value={mode} onChange={e=>groupBy(e.target.value)}><option value="project">依專案</option><option value="task">依任務</option></select>
        </div>
        <div className="queue">{Array.from(sections,([key,list])=><section key={key||'none'}>
          <div className="line group"><strong>{mode==='project'?byProject(list[0]):list[0].ticket||key||'未關聯任務'}</strong><small className="end">{list.length} 則</small></div>
          {list.map(r=><Pressable key={r.id} className="item" aria-current={cur.id===r.id} onClick={()=>{pick(r.id);expand(true)}}>
            <span className="line"><strong>{r.title}</strong><small className="end">{time(r.createdAt)}</small></span>
            <span className="line"><small>{r.kind==='dm'?'一對一私訊':r.ticket||r.candidates?.[0]?.ticket||'#'+r.channel}</small>
              <small className={r.state==='failed'?'attention':''}>{statusOf(r)}</small></span>
          </Pressable>)}
        </section>)}</div>
        {!cur&&<div className="stack empty"><Inbox/>{query?'找不到符合的回報':'目前沒有'+groups[tab]+'的回報'}
          {!data.routes.length&&<Button onClick={settings}>設定接收頻道</Button>}</div>}
      </aside>
      {cur?<Detail route={data.routes.find(r=>r.channel===(cur.routeKey||cur.channel)&&r.projectId===cur.projectId)} key={cur.id} item={cur} project={byProject(cur)} draft={drafts[cur.id]} change={v=>setDrafts(old=>({...old,[cur.id]:v}))} run={run} busy={busy} back={()=>expand(false)}/>
        :<div className="empty nothing"><MessagesSquare/></div>}
    </main>
  </>
}

// The host can recycle a frame for a different task. Reads remain scoped and
// serialized even when the host revision and the background timer change together.
function App(){
  const [scope,setScope]=useState(null)
  const [data,show]=useState(null), [warning,warn]=useState(''), [error,report]=useState('')
  const [settings,toggle]=useState(false), [busy,lock]=useState(false)
  const refresh=useRef(()=>{}), writing=useRef(false)
  useEffect(()=>{
    let active=false, reading=false, pending=false, previous, taskId, failures=0, closed=false
    const cache=new Map()
    const read=async()=>{
      if(!active||closed)return
      if(reading){pending=true;return}
      reading=true
      const key=taskId
      try{
        const value=await call('list',key?{taskId:key}:{})
        if(closed||key!==taskId)return
        failures=0;warn('')
        if(JSON.stringify(cache.get(key))!==JSON.stringify(value)){
          cache.set(key,value);show(value)
        }
      }catch{
        if(key===taskId&&!closed&&(!cache.has(key)||++failures>=2))warn('目前無法更新 Slack 回饋。')
      }finally{
        reading=false
        if(pending){pending=false;read()}
      }
    }
    refresh.current=read
    const off=bridge.onState(state=>{
      const key=state.params?.taskId||''
      const changed=taskId!==key
      const needed=changed||!active||previous!==state.revision
      if(changed){setScope(key);taskId=key;show(cache.get(key)||null);failures=0;warn('');report('')}
      active=state.active;previous=state.revision
      if(needed)read()
    })
    const timer=setInterval(read,15000)
    return ()=>{closed=true;off?.();clearInterval(timer)}
  },[])
  const run=async(method,input,after)=>{
    if(writing.current)return
    writing.current=true
    const timer=setTimeout(()=>lock(true),1000)
    try{
      await call(method,input)
      report('');after?.()
    }catch(e){
      report(method==='connect'&&!input.dmUserToken?'連線失敗，請確認權杖與權限。':e?.message||'操作未完成，請稍後再試。')
    }finally{
      clearTimeout(timer);writing.current=false;lock(false);refresh.current()
    }
  }
  const retry=warning&&<div className="line" role="alert">{warning}<Button onClick={()=>refresh.current()}>重試</Button></div>
  if(!data)return retry||(scope===''?<LoadingSkeleton label="Slack 回饋"/>:null)
  if(scope){
    const records=data.items.filter(x=>x.taskId===scope)
    if(!records.length)return retry||null
    return <div className="stack history" data-part="slack-history">{retry}
      <strong>Slack 回饋 · {records.length} 則</strong>
      {records.map(x=><section className="stack panel" key={x.id}><h3>{x.title}</h3><Source item={x}/></section>)}
    </div>
  }
  const {sync,connection}=data
  const dmConnected=!!data.dmConnection?.teamId
  return <div className="workspace" data-part="slack-triage">
    <header className="line">
      <h2>Slack 回饋</h2>
      <small className="line">{connection.teamId?<>
        <i data-live={!!sync.connected}/>{sync.connected?'即時接收':sync.lastSync?'上次同步 '+time(sync.lastSync):'等待同步'}
      </>:dmConnected?'私訊已連線':'尚未連線'}</small>
      <Button variant="icon" className="end" aria-label="同步 Slack" title="同步 Slack" disabled={busy||(!connection.teamId&&!dmConnected)||!data.routes.some(r=>r.enabled)} onClick={()=>run('sync',{})}><RefreshCw/></Button>
      <Button aria-pressed={settings} onClick={()=>toggle(!settings)}>{settings?<><Inbox/>回報清單</>:<><Settings2/>設定</>}</Button>
    </header>
    {retry}
    {(error||sync.error||(data.routes.some(r=>r.enabled)&&sync.gap)||sync.retryAt>Date.now())&&<div role="alert">
      {error&&<p>{error}</p>}
      {sync.error&&<p>{sync.error}</p>}
      {data.routes.some(r=>r.enabled)&&sync.gap&&<p>{typeof sync.gap==='string'?sync.gap:sync.lastSync&&!sync.connected?'目前以定時同步接收訊息。舊討論串如有遺漏，可在設定補讀。':'部分討論串尚未補讀。'}</p>}
      {sync.retryAt>Date.now()&&<p>下次重試 {time(sync.retryAt)}</p>}
    </div>}
    {settings?<Settings data={data} run={run} busy={busy}/>:<InboxPanel data={data} run={run} busy={busy} settings={()=>toggle(true)}/>}
  </div>
}

createRoot(document.getElementById('root')).render(<App/>)
