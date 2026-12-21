import { useState, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, GitMerge, Hash, Inbox, MessagesSquare, Plus, RefreshCw, Search, Settings2, Split, X } from 'lucide-react'
import { Button, Checkbox, Input, MultilineInput, Pressable } from '../../view-ui/Controls'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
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
// Open work stays in the project its channel used before, under that project's settings.
const channelOf = (routes,x) => routes.find(r=>r.channel===(x.routeKey||x.channel))
function routeOf(routes,x) {
  const route=channelOf(routes,x)
  if(!route||route.projectId===x.projectId)return route
  const before=route.previous?.find(p=>p.projectId===x.projectId)
  return before&&{...route,...before}
}
const keyOf = x => x.ticket || x.taskId || ''

function domainOf(url) {
  try {
    const parsed=new URL(url)
    return parsed.protocol==='https:' && /^[a-z0-9-]+[.]slack[.]com$/.test(parsed.hostname) ? parsed.hostname : ''
  } catch { return '' }
}

const accountOf = data => data.connection?.teamId ? data.connection : data.dmConnection||{}
const nameOfSlack = c => domainOf(accountOf(c).url)
function Workspaces({connections,slot,choose,add,busy,report}) {
  return <div className="line workspaces">
    <div data-part="slack-workspaces" role="group" aria-label="Slack 工作區">
      {connections.map((c,i)=>{
        const account=accountOf(c)
        return <Pressable key={c.id} aria-pressed={c.id===slot} onClick={()=>choose(c.id)}>
          <strong>{nameOfSlack(c)||'工作區 '+(i+1)}</strong>
          <small>{c.conflict?'連線衝突':c.blocked?'請重新選擇權杖':account.teamId+' · '+account.userId}</small>
        </Pressable>
      })}
    </div>
    <CredentialButton title="選擇 Slack 使用者權杖" variant={connections.length?undefined:'primary'} disabled={busy} onPick={add} onError={report}><Plus/>新增連線</CredentialButton>
  </div>
}

/** One token of a connection and the vault item it comes from. */
function Token({field,title,data,run,report,busy,fallback}) {
  const item=data.credentials[field]
  const optional=field==='dm'?data.connection.teamId:field!=='user'
  const label=!item?fallback:item.saved?'先前儲存的權杖':item.missing?'保管庫項目已刪除':credentialLabel(item)
  return <div className="line token">
    <span>{title}{label&&<strong>{label}</strong>}</span>
    {item&&optional&&<Button disabled={busy} onClick={()=>run('connect',{field,credential:null})}>移除</Button>}
    <CredentialButton title={'選擇'+title} disabled={busy||(field==='app'&&!data.connection.teamId)} onError={report}
      onPick={picked=>run('connect',{field,credential:picked.id})}>{item?'更換':'選擇'}</CredentialButton>
  </div>
}

function Connection({data,run,report,busy}) {
  const [removing,confirm]=useState(false)
  const props={data,run,report,busy}
  return <section className="panel stack">
    <h3>標註與頻道連線</h3>
    {!data.conflict&&<>
      <Token {...props} field="user" title="Slack 使用者權杖"/>
      <Token {...props} field="app" title="即時接收權杖（Socket Mode）"/>
      <Token {...props} field="linear" title="Linear API 金鑰"/>
    </>}
    <Button variant={removing?'danger':'secondary'} disabled={busy} onBlur={()=>confirm(false)} onClick={()=>removing?run('disconnect',{}):confirm(true)}>{removing?'確認移除':'移除連線'}</Button>
    {removing&&<small role="status">會停止同步，並清除這個工作區的回報與頻道設定，無法復原。已開的任務和保管庫項目會保留。</small>}
  </section>
}

const moved='之後的新訊息會進入新專案，進行中的工作留在原專案。'
function Route({initial,projects,busy,run,close,connected}) {
  const [row,set]=useState(initial)
  const change = fields => set(prev=>({...prev,...fields}))
  const direct=row.channel==='*'
  const project=projects.find(x=>x.id===row.projectId)
  const workflows=project?.workflows || []
  const field = (key,title,props={}) => <label>{title}<Input value={row[key]??''} onChange={e=>change({[key]:e.target.value})} {...props}/></label>
  const flag = (key,title) => <label className="line"><Checkbox checked={!!row[key]} onChange={e=>change({[key]:e.target.checked})}/>{title}</label>
  const save = () => {
    const payload=Object.fromEntries(Object.keys(emptyRoute).map(k=>[k,typeof row[k]==='string'?row[k].trim():row[k]]))
    run('route',{...payload,days:Number(row.days),...(direct?{unified:true,groups:!!row.groups}:{})}, close)
  }
  return <section className="stack panel">
    <h3 className="line">{direct?'所有直接標註':initial.channel?'# '+initial.channel:'新增頻道'}<Button variant="icon" className="end" aria-label="關閉頻道設定" onClick={close}><X/></Button></h3>
    <div className="pair">
      {!direct&&<> {field('channel','Slack 頻道 ID',{readOnly:!!initial.channel})}
      {field('days','首次回補天數（1–365）',{type:'number',min:1,max:365,readOnly:!!initial.channel})}
      </>}<label>專案<select value={row.projectId} onChange={e=>change({projectId:e.target.value,workflowId:''})}>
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
      {field('days','尋找近期討論串的天數（1–365）',{type:'number',min:1,max:365})}
      {flag('enabled','自動處理所有直接標註我的新訊息')}
      {flag('groups','包含標註我所在的 Slack 群組')}
      <p>含可搜尋的私訊與私密頻道。找出你近期參與、被標註和已綁定的討論串，只同步啟用後的新回覆。任務只記錄時間和連結，同一串會追加到原任務。需 search:read 和對應頻道的 history 權限。私訊與直接標註共用專案，會一起更換。</p>
    </>}
    {initial.projectId&&row.projectId!==initial.projectId&&<p>{moved}</p>}
    {!connected&&<p>請先選擇 Slack 使用者權杖。</p>}
    <Button variant="primary" disabled={busy||!connected||!row.projectId||(row.enabled&&!project)||!row.channel.trim()||!Number.isInteger(Number(row.days))||Number(row.days)<1||Number(row.days)>365} onClick={save}>儲存頻道設定</Button>
  </section>
}

function DirectMessages({data,run,report,busy}) {
  const account=data.dmConnection
  const saved=data.routes.find(r=>r.channel==='dm')
  const [project,setProject]=useState('')
  const pinned=saved?.projectId||data.pinnedProjectId
  const projectId=project||pinned||''
  const moving=!!pinned&&projectId!==pinned
  const save=(id,on)=>run('route',{...emptyRoute,channel:'dm',unified:true,auto:true,days:1,enabled:on,projectId:id},()=>setProject(''))
  const available=data.projects.some(p=>p.id===projectId)
  const enabled=!!saved?.enabled
  const sync=data.sync.dm
  return <section className="stack panel" data-part="slack-dm">
    <div className="line"><h3>一對一與群組私訊</h3>
      <small className="end">{!enabled?'未啟用':sync?.error?'需處理':sync?.lastSync?'上次同步 '+time(sync.lastSync):'等待同步'}</small>
    </div>
    <p>每則私訊都會建立或追加任務，含群組私訊。若你尚未回覆，Agent 會判斷是否需要擬稿，並把分類好的草稿放進待發送匣。</p>
    <Token data={data} run={run} report={report} busy={busy} field="dm" title="私訊專用權杖" fallback="沿用 Slack 使用者權杖"/>
    <label>私訊任務專案<select value={projectId} onChange={e=>setProject(e.target.value)}>
      <option value="">選擇專案</option>
      {data.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>
    <small>權杖需 search:read 和 im:history，完整同步另需 im:read、mpim:read 和 mpim:history。只處理啟用後的新訊息。私訊與直接標註共用專案，會一起更換。請確認專案成員都有權查看來源連結。</small>
    {moving&&<p>{moved}</p>}
    {moving&&enabled&&<Button variant="primary" disabled={busy||data.blocked||!available} onClick={()=>save(projectId,true)}>更換專案</Button>}
    <Button variant={enabled?'secondary':'primary'} disabled={busy||data.blocked||!projectId||(!enabled&&(!available||!account?.teamId))}
      onClick={()=>save(enabled?pinned:projectId,!enabled)}>
      {enabled?'暫停私訊擬稿':'啟用私訊擬稿'}
    </Button>
  </section>
}

function Settings({data,run,report,busy}) {
  const [target,select]=useState(null)
  const channels=data.routes.filter(r=>r.channel!=='dm')
  const initial=target?.channel==='*'&&data.pinnedProjectId?{...target,projectId:data.pinnedProjectId}:target
  const connection=<Connection data={data} run={run} report={report} busy={busy}/>
  if(data.conflict)return <div className="settings">{connection}</div>
  const locked=busy||data.blocked
  return <div className="settings">
    <div className="stack"><DirectMessages data={data} run={run} report={report} busy={busy}/>{connection}<ImportThread domain={domainOf(data.connection.url)} routes={channels} run={run} busy={locked}/></div>
    <div className="stack">
      <section className="panel stack">
        {!data.routes.some(r=>r.channel==='*')&&<Button onClick={()=>select({...emptyRoute,channel:'*',auto:true,groups:true})}>設定所有直接標註</Button>}
        <div className="line"><h3>接收頻道</h3><Button className="end" onClick={()=>select(emptyRoute)}><Plus/>新增頻道</Button></div>
        {channels.map(route=><Pressable className="line route" aria-pressed={target?.channel===route.channel} key={route.channel} onClick={()=>select(route)}>
          <Hash/>{route.channel==='*'?'所有直接標註':route.channel}<strong>{nameOf(data.projects,route.projectId)}</strong>
          <small className="end">{!route.enabled?'已暫停':route.auto?'自動處理':'人工確認'}</small>
        </Pressable>)}
        {!channels.length&&<p>尚未指定頻道</p>}
      </section>
      {target&&<Route key={target.channel+':'+initial.projectId} initial={initial} projects={data.projects} run={run} connected={!!data.connection.teamId} busy={locked} close={()=>select(null)}/>}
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

function ImportThread({domain,routes,run,busy}) {
  const [value,set]=useState('')
  let channel, threadTs
  try {
    const url=new URL(value.trim())
    const m=/^\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})\/?$/.exec(url.pathname)
    if(domain&&url.origin==='https://'+domain&&!url.username&&!url.password&&m) {
      channel=m[1]
      threadTs=url.searchParams.get('thread_ts')||m[2]+'.'+m[3]
    }
  } catch { /* incomplete URL */ }
  const valid=routes.some(r=>r.enabled&&r.channel===channel)&&/^\d{10}\.\d{6}$/.test(threadTs)
  return <section className="panel stack">
    <h3>補讀舊討論串</h3>
    <label>Slack 訊息連結<Input type="url" value={value} onChange={e=>set(e.target.value)}/></label>
    {value&&!valid&&<small>請使用此工作區已啟用頻道的 Slack 訊息連結。</small>}
    <Button disabled={busy||!valid} onClick={()=>run('sync',{channel,threadTs},()=>set(''))}>補讀討論串</Button>
  </section>
}

function Detail({item,project,route,paused,draft,change,run,busy,back}) {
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
    {paused&&<p role="alert">請先在設定啟用此頻道。</p>}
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
    {!dm&&!item.unified&&(route||paused)&&<footer className="line">
      {(editable||item.state==='failed')&&<Button disabled={disabled} onClick={()=>decide('ignore')}>略過</Button>}
      {['failed','ignored'].includes(item.state)&&<Button disabled={disabled} onClick={()=>decide('retry')}>重新處理</Button>}
      {(editable||['done','linked'].includes(item.state))&&<Button disabled={disabled||empty} onClick={()=>decide('split')}><Split/>拆成另一題</Button>}
      {editable&&<Button variant="primary" className="end" disabled={disabled||empty} onClick={()=>decide('create')}><Plus/>{route?.teamKey?'另開新票':'建立任務'}</Button>}
      {!item.channel?.startsWith('D')&&['done','linked'].includes(item.state)&&<Button variant="primary" className="end" disabled={disabled||(!!item.reply&&!item.reply.startsWith('無法'))} onClick={()=>decide('draft')}>請 Agent 擬稿</Button>}
    </footer>}
  </article>
}

function InboxPanel({data,run,busy,settings,drafts,changeDraft}) {
  const [tab,select]=useState('open'), [query,search]=useState(''), [mode,groupBy]=useState('project')
  const [id,pick]=useState(null)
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
      {cur?<Detail route={routeOf(data.routes,cur)} paused={!channelOf(data.routes,cur)?.enabled} key={cur.id} item={cur} project={byProject(cur)} draft={drafts[cur.id]} change={v=>changeDraft(cur.id,v)} run={run} busy={busy} back={()=>expand(false)}/>
        :<div className="empty nothing"><MessagesSquare/></div>}
    </main>
  </>
}

// The host can recycle a frame for a different task. Reads remain scoped and
// serialized even when the host revision and the background timer change together.
function App(){
  const [scope,setScope]=useState(null)
  const [data,show]=useState(null), [warning,warn]=useState('')
  const [picked,choose]=useState(null), [adding,setAdding]=useState(false), [notice,report]=useState('')
  const [settings,toggle]=useState(false)
  const [drafts,setDrafts]=useState({})
  const refresh=useRef(()=>{}), writing=useRef(new Set()), generation=useRef(0)
  useEffect(()=>{
    let active=false, reading=false, pending=false, previous, taskId, failures=0, closed=false
    const cache=new Map()
    const read=async()=>{
      if(!active||closed)return
      if(reading){pending=true;return}
      reading=true
      const key=taskId, revision=generation.current
      try{
        const value=await call('list',key?{taskId:key}:{})
        if(closed||key!==taskId||revision!==generation.current)return
        failures=0;warn('')
        if(JSON.stringify(cache.get(key))!==JSON.stringify(value)){
          cache.set(key,value);show(value)
        }
      }catch{
        if(key===taskId&&!closed&&revision===generation.current&&(!cache.has(key)||++failures>=2))warn('目前無法更新 Slack 回饋。')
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
      if(changed){generation.current++;setScope(key);taskId=key;show(cache.get(key)||null);failures=0;warn('')}
      active=state.active;previous=state.revision
      if(needed)read()
    })
    const timer=setInterval(read,15000)
    return ()=>{closed=true;off?.();clearInterval(timer)}
  },[])
  const retry=warning&&<div className="line" role="alert">{warning}<Button onClick={()=>refresh.current()}>重試</Button></div>
  if(!data)return retry||(scope===''?<LoadingSkeleton label="Slack 回饋"/>:null)
  if(scope){
    const records=data.items.filter(x=>x.taskId===scope)
    if(!records.length)return retry||null
    return <div className="stack history" data-part="slack-history">{retry}
      <strong>Slack 回饋 · {records.length} 則</strong>
      {records.map(x=><section className="stack panel" key={x.url+':'+x.id}><h3>{x.title}</h3><small>{domainOf(x.url)}</small><Source item={x}/></section>)}
    </div>
  }
  const workspace=data.connections.find(c=>c.id===picked)||data.connections[0]
  const slot=workspace?.id
  const account=workspace?accountOf(workspace):{}
  const key=JSON.stringify([slot,account.teamId,account.userId,domainOf(account.url)])
  const changeDraft=(id,value)=>setDrafts(old=>{
    if(!value&&old[key]?.[id]!==drafts[key]?.[id])return old
    return {...old,[key]:{...old[key],[id]:value}}
  })
  function reload(){
    generation.current++
    refresh.current()
  }
  async function add(item){
    setAdding(true)
    try{
      choose((await call('connect',{credential:item.id})).id)
      report('');toggle(true)
    }catch(e){report(e?.message||'操作未完成，請稍後再試。')}
    finally{setAdding(false);reload()}
  }
  return <div className="workspace" data-part="slack-triage">
    {!workspace&&<h2>Slack 回饋</h2>}
    <Workspaces connections={data.connections} slot={slot} choose={choose} add={add} busy={adding} report={report}/>
    {notice&&<div role="alert">{notice}</div>}
    {retry}
    {workspace&&<Workspace key={key} slot={slot} data={workspace} settings={settings} toggle={toggle}
      drafts={drafts[key]||{}} changeDraft={changeDraft} writing={writing} reload={reload}/>}
  </div>
}

// Remount account-specific forms and transient state on account changes. A
// completed write refreshes both lists, but touches only its own controls.
function Workspace({data,slot,settings,toggle,drafts,changeDraft,writing,reload}){
  const [error,report]=useState(''), [busy,lock]=useState(false)
  const {sync,connection}=data
  const run=async(method,input,after)=>{
    if(writing.current.has(slot)||(data.blocked&&!['connect','disconnect'].includes(method)))return
    writing.current.add(slot)
    const timer=setTimeout(()=>lock(true),1000)
    try{
      await call(method,{...input,slot})
      report('');after?.()
    }catch(e){
      report(e?.message||'操作未完成，請稍後再試。')
    }finally{
      clearTimeout(timer);writing.current.delete(slot);lock(false);reload()
    }
  }
  const dmConnected=!!data.dmConnection?.teamId
  return <>
    <header className="line">
      <h2>Slack 回饋</h2>
      <small className="line">{data.blocked?null:connection.teamId?<>
        <i data-live={!!sync.connected}/>{sync.connected?'即時接收':sync.lastSync?'上次同步 '+time(sync.lastSync):'等待同步'}
      </>:'私訊已連線'}</small>
      <Button variant="icon" className="end" aria-label="同步 Slack" title="同步 Slack" disabled={busy||data.blocked||(!connection.teamId&&!dmConnected)||!data.routes.some(r=>r.enabled)} onClick={()=>run('sync',{})}><RefreshCw/></Button>
      <Button aria-pressed={settings} onClick={()=>toggle(!settings)}>{settings?<><Inbox/>回報清單</>:<><Settings2/>設定</>}</Button>
    </header>
    {(error||sync.error||(data.routes.some(r=>r.enabled)&&sync.gap)||sync.retryAt>Date.now())&&<div role="alert">
      {error&&<p>{error}</p>}
      {sync.error&&<p>{sync.error}</p>}
      {data.routes.some(r=>r.enabled)&&sync.gap&&<p>{typeof sync.gap==='string'?sync.gap:sync.lastSync&&!sync.connected?'目前以定時同步接收訊息。舊討論串如有遺漏，可在設定補讀。':'部分討論串尚未補讀。'}</p>}
      {sync.retryAt>Date.now()&&<p>下次重試 {time(sync.retryAt)}</p>}
    </div>}
    {settings?<Settings data={data} run={run} report={report} busy={busy}/>:<InboxPanel data={data} run={run} busy={busy||data.blocked} drafts={drafts} changeDraft={changeDraft} settings={()=>toggle(true)}/>}
  </>
}

createRoot(document.getElementById('root')).render(<App/>)
