import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Bot, CalendarClock, ChevronDown, ChevronRight, Code2, FileText, FolderKanban, ListTodo, MessageSquare, Paperclip, Plus, Search, Send, Settings2, X } from 'lucide-react'
import { Button, Checkbox, Input, MultilineInput, Pressable } from '../../view-ui/Controls'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import replies from './acknowledgments.cjs'
import './view.css'

const bridge = globalThis.atelierView
const call = (method, args = {}) => bridge.call('atelier-outbox.' + method, args)
const tabs = { pending: '需要我處理', scheduled: '已排程', sending: '傳送中', attention: '需處理', sent: '已完成', superseded:'已失效', dismissed:'已略過' }
const categories = {notify:'只通知指定任務', availability:'行程與出勤', received:'確認收到', thanks:'回應致謝', other:'其他'}
const modeLabel = r => r.automatic?'自動核准':!r.eligible?'需本人核准':categories[r.category]
const modes = { project: '依專案', task: '依任務', none: '不分組' }
const failure = error => error?.message || '目前無法完成操作，請再試一次。'
const stamp = row => ({ id: row.id, revision: row.revision })
const matches = (a,b) => a.id === b.id && a.revision === b.revision
const route = r => r.workspace ? '原工作區帳號送出' : r.mode === 'agent' ? 'Agent 代送' : '直接送出'
const canChange = r => r.state === 'pending'
const local = (at, timeZone) => {
  const fields = new Intl.DateTimeFormat('en-CA', { timeZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).formatToParts(at)
  const p = Object.fromEntries(fields.map(({type,value}) => [type,value]))
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute
}
function tomorrow(zone) {
  const day = Date.parse(local(Date.now(), zone).slice(0,10) + 'T00:00Z')
  return new Date(day + 86400000).toISOString().slice(0,10) + 'T10:00'
}
// Round-trip a wall clock through the project host's zone, rejecting DST gaps.
function instant(value,zone) {
  const wall = Date.parse(value + 'Z')
  if (!Number.isFinite(wall)) return null
  let t = wall
  for (let i=0; i<3; i++) t += wall - Date.parse(local(t,zone)+'Z')
  return local(t,zone) === value ? t : null
}
function SelectMany({rows, picked, toggle, name}) {
  const count = rows.filter(r => picked.has(r.id)).length
  return <Checkbox ref={el=>{if(el) el.indeterminate = count>0 && count<rows.length}} aria-label={name}
    disabled={!rows.length} checked={count>0 && count===rows.length} onChange={()=>toggle(rows)}/>
}
function Queue({rows, cur, onSelect, mode, picked, toggle, selectable, zone, scope}) {
  const [folded, fold] = useState(new Set())
  const groups = new Map()
  for(const r of rows) {
    const id = mode==='none' ? '' : JSON.stringify([scope,r.projectId,mode==='task'?r.taskId:null])
    if(!groups.has(id)) groups.set(id,[])
    groups.get(id).push(r)
  }
  return <div className="queue">{Array.from(groups,([id,items])=>{
    const first = items[0], name = mode==='project' ? first.project : first.task
    const count = items.filter(r=>picked.has(r.id)).length
    return <section key={id}>{id && <div className="group-title line">
      {selectable && <SelectMany rows={items} picked={picked} toggle={toggle} name={'勾選整組 '+name}/>}
      <Pressable aria-expanded={!folded.has(id)} onClick={()=>{
        const next = new Set(folded)
        folded.has(id) ? next.delete(id) : next.add(id)
        fold(next)
      }}>
        {folded.has(id)?<ChevronRight/>:<ChevronDown/>}<strong>{name}</strong>
        {mode==='task' && <small>{first.project}</small>}
        <small className="end">{count?'已選 '+count+' ／ ':''}{items.length} 則</small>
      </Pressable>
    </div>}
    {!folded.has(id) && items.map(r=><div key={r.id} className="line row" data-current={r.id===cur}>
      {selectable && <Checkbox checked={picked.has(r.id)} onChange={()=>toggle([r])} aria-label={'選取 '+r.title}/>}
      <Pressable aria-current={r.id===cur} onClick={()=>onSelect(r.id)}>
        <i>{r.mode==='agent'?<Code2/>:<MessageSquare/>}</i>
        <span className="identity"><strong>{r.title}</strong>{r.workspace && <small className="domain">{r.workspace}</small>}<span className="line"><small>{r.service} · {r.recipient}</small>
          {(r.workspace || r.mode==='agent') && <small className="line agent"><Bot/>{r.workspace?modeLabel(r):'Agent 代送'}</small>}</span></span>
        {r.state==='scheduled' && r.sendAt ? <small>{local(r.sendAt,zone).slice(5).replace('T',' ')}</small>
          : r.attachments.length>0 && <small className="line"><Paperclip/>{r.attachments.length}</small>}
      </Pressable>
    </div>)}</section>
  })}</div>
}
const photo = type => /^image\/(png|jpeg|gif|webp|avif)$/i.test(type)
function FilePreview({file, item, show}) {
  const [src, setSrc] = useState(null)
  const [error, setError] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(()=>{
    if(!photo(file.mimeType)) return
    let disposed = false
    const source = file.dataBase64 ? Promise.resolve(file) : call('file',{id:item.id,fileId:file.id})
    source.then(f=>{
      if(disposed)return
      if(!photo(f.mimeType) || !f.dataBase64) throw Error()
      setSrc('data:'+f.mimeType+';base64,'+f.dataBase64)
    }).catch(()=>{ if(!disposed)setError(true) })
    return ()=>{disposed=true}
  },[item.id,file.id,file.dataBase64,file.mimeType,attempt])
  return <Pressable className="file" title={file.name} onClick={()=>{
    if(error){ setError(false);setSrc(null);retry(n=>n+1) }
    else show({src,name:file.name,size:file.size})
  }}>{src && !error ? <img alt="" src={src} onError={()=>setError(true)}/>:<FileText/>}
    <span>{error?'重試預覽':file.name}</span></Pressable>
}
function encode(file) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader()
    reader.onload=()=>resolve({name:file.name,size:file.size,mimeType:file.type||'application/octet-stream',dataBase64:reader.result.split(',')[1]})
    reader.onerror=()=>reject(Error('無法讀取附件。'))
    reader.readAsDataURL(file)
  })
}
function Modal({children, close, label}) {
  const ref=useRef(null)
  useEffect(()=>{ ref.current.showModal() },[])
  return <dialog ref={ref} aria-label={label} onCancel={event=>{event.preventDefault();close()}}>
    <header className="line"><h2>{label}</h2><Button className="end" variant="icon" onClick={close} aria-label="關閉"><X/></Button></header>
    {children}
  </dialog>
}
function Detail({item:r,read,dirty,rule,settings,cancelAuto,zone,update,save,issue,revert,locked,uploading}) {
  const input=useRef(null), box=useRef(null)
  const [preview,show]=useState(null)
  const [adding,setAdding]=useState(false)
  const [notice,warn]=useState('')
  const editable = canChange(r)
  const [feedback,comment]=useState(''), [revising,wait]=useState(false)
  async function dismiss(){
    wait(true);warn('')
    try{await call('dismiss',stamp(r))}
    catch(e){warn(failure(e))}
    finally{wait(false);read()}
  }
  async function revise(){
    wait(true);warn('')
    try{await call('feedback',{...stamp(r),feedback});comment('')}
    catch(e){warn(failure(e))}
    finally{wait(false);read()}
  }
  useLayoutEffect(()=>{
    if(!box.current)return
    const el=box.current
    const grow=()=>{ el.style.height='auto'; el.style.height=(el.scrollHeight+2)+'px' }
    grow()
    window.addEventListener('resize',grow)
    return ()=>window.removeEventListener('resize',grow)
  },[r.body,editable])
  async function add(files){
    if(!files.length)return
    uploading(n=>n+1);setAdding(true);warn('')
    try {
      if(files.length+r.attachments.length>8 || [...files,...r.attachments].reduce((sum,f)=>sum+f.size,0)>3*1024*1024) throw Error('每則訊息最多 8 個附件，合計上限 3 MB。')
      const additions=await Promise.all(files.map(encode))
      update(r, current=>({attachments:[...current.attachments,...additions]}),true)
    } catch(e){warn(failure(e))} finally{uploading(n=>n-1);setAdding(false)}
  }
  const [expanded,expand]=useState(false)
  return <article className="panel">
    <header className="line">
      <div><small>{r.project}  ›  {r.task}</small><h2>{r.title}</h2><small>{r.service}　·　{r.recipient}</small></div>
      {r.target && <Button className="end" aria-expanded={expanded} onClick={()=>expand(!expanded)}>原討論串 <ChevronDown/></Button>}
    </header>
    {expanded && <Input className="reference" readOnly value={r.target} aria-label="原討論串" onFocus={e=>e.target.select()}/>}
    {(r.workspace||r.learningScope) && <div className="line dm-state" data-part="dm-category">
      <strong className="domain">{r.learningScope||r.workspace}</strong><span>{categories[r.category]}</span>
      {r.automatic ? <span>自動核准</span> :
        !r.eligible || r.issue ? <small>需本人核准</small> :
        rule?.enabled && <small>連續直接核准 {rule.streaks[r.category]}/3</small>}
      {r.automatic && r.state==='scheduled' && <Button onClick={()=>cancelAuto(r)}>取消自動送出</Button>}
      <Button className="end" onClick={settings}>核准規則</Button>
    </div>}
    {r.context && <blockquote><strong>{r.recipient}</strong>　{r.context}</blockquote>}
    {r.reason && <p className="warning">{r.reason}</p>}
    {r.receipt && <label>發送紀錄<Input className="reference" value={r.receipt} readOnly onFocus={e=>e.target.select()}/></label>}
    <div className="letter">
      <div className="line"><h3>✦ {editable?'回覆草稿':tabs[r.state]}</h3>
        <small className="end">{r.state==='scheduled' && r.sendAt ? local(r.sendAt,zone).replace('T',' ')+' · '+zone : route(r)}</small>
      </div>
      {editable ? <MultilineInput ref={box} aria-label="回覆草稿" placeholder="輸入回覆" value={r.body} readOnly={locked}
        onChange={e=>{const body=e.target.value;update(r,()=>({body}))}} onBlur={()=>save(r.id)}/> : <p>{r.body}</p>}
      {issue && <div className="line warning" role="alert">{issue}<Button onClick={()=>save(r.id)}>重試</Button><Button onClick={()=>revert(r.id)}>捨棄修改</Button></div>}
    </div>
    {r.actions?.map((a,i)=><section key={i} className="letter" data-part="follow-up">
      <div className="line"><h3>{i+1}. {a.title}</h3>
        {editable&&<Button className="end" disabled={locked}
          onClick={()=>update(r,v=>({actions:v.actions.filter((_,j)=>i!==j)}),true)}>移除操作</Button>}</div>
      {editable&&a.kind!=='task.notify'?<MultilineInput aria-label={a.title} readOnly={locked} value={a.body}
        onChange={e=>{const body=e.target.value;update(r,v=>({actions:v.actions.map((x,j)=>i===j?{...x,body}:x)}))}}
        onBlur={()=>save(r.id)}/>:<p>{a.body}</p>}
    </section>)}
    {editable&&<section data-part="feedback" className="line">
      <Input aria-label="修改意見" placeholder="給 Agent 的修改意見" value={feedback} onChange={e=>comment(e.target.value)}/>
      <Button disabled={dirty||locked||revising} onClick={dismiss}>略過整組</Button>
      <Button disabled={dirty||locked||revising||!feedback.trim()} onClick={revise}>請 Agent 修改</Button>
    </section>}
    {notice && <p role="alert">{notice}</p>}
    {(r.mode==="agent"||r.attachments.length>0)&&<section className="attachments">
      <h3>✦ 附件 {r.attachments.length}</h3>
      <div className="files">{r.attachments.map((file,i)=><div className="line asset" key={file.id||i+file.name}>
        <FilePreview file={file} item={r} show={show}/>
        {editable && <Button variant="icon" title="移除附件" aria-label={'移除附件 '+file.name} disabled={locked||adding}
          onClick={()=>update(r,()=>({attachments:r.attachments.filter(f=>f!==file)}),true)}><X/></Button>}
      </div>)}
      {editable && r.mode==="agent" && <><input type="file" hidden multiple ref={input} onChange={e=>{add(Array.from(e.target.files)); e.target.value=''}}/>
        <Button className="add" disabled={locked||adding} onClick={()=>input.current.click()}><Plus/>新增附件</Button></>}
      </div>

    </section>}
    {preview && <Modal label={preview.name} close={()=>show(null)}>{preview.src ? <img className="large" src={preview.src} alt={preview.name}/> : <p>{preview.size.toLocaleString()} bytes</p>}</Modal>}
  </article>
}

// Only confirmed revisions can enter a decision. Keep local changes on failed or stale writes.
function useQueue(){
  const [data,setData]=useState(null), [error,setError]=useState('')
  const [edits,setEdits]=useState(new Map()), drafts=useRef(new Map())
  const inflight=useRef(new Map()), version=useRef(0), timers=useRef(new Map()), errors=useRef(0)
  function put(items){
    version.current++
    setData(old=>({...old,items:old.items.map(row=>{
      const next=items.find(item=>item.id===row.id)
      return next && next.revision>=row.revision ? next:row
    })}))
  }
  async function read(){
    const seq=++version.current
    try{
      const next=await call('list')
      if(seq!==version.current)return
      setData(old=>old && old.timeZone===next.timeZone && JSON.stringify(old.learning)===JSON.stringify(next.learning) && old.items.length===next.items.length &&
        old.items.every((r,i)=>matches(r,next.items[i])&&r.state===next.items[i].state&&r.eligible===next.items[i].eligible&&r.automatic===next.items[i].automatic)?old:next)
      errors.current=0;setError('')
    }catch(e){if(seq===version.current && ++errors.current>=2)setError(failure(e))}
  }
  useEffect(()=>{
    let active=false, rev, timer, tick, reading=false, pending=false
    async function refreshQueue(){
      if(!active)return
      if(reading){pending=true;return}
      reading=true
      try{await read()}finally{reading=false;if(pending){pending=false;refreshQueue()}}
    }
    const stop=bridge.onState(state=>{
      const refresh=state.active&&(!active||state.revision!==rev)
      active=state.active;rev=state.revision
      if(refresh&&!timer)timer=setTimeout(()=>{timer=null;refreshQueue()},120)
    })
    tick=setInterval(refreshQueue,6000)
    return ()=>{active=false;stop();clearInterval(tick);clearTimeout(timer)}
  },[])
  function setDraft(id,draft){
    if(draft)drafts.current.set(id,draft)
    else drafts.current.delete(id)
    setEdits(new Map(drafts.current))
  }
  async function save(id){
    clearTimeout(timers.current.get(id))
    if(inflight.current.has(id))return inflight.current.get(id)
    if(!drafts.current.has(id))return
    const job=async()=>{
      while(drafts.current.has(id)){
        const draft=drafts.current.get(id)
        try{
          const next=await call('save',{...stamp(draft),body:draft.body,actions:draft.actions,attachments:draft.attachments.map(f=>f.id?{id:f.id}:{name:f.name,mimeType:f.mimeType,dataBase64:f.dataBase64})})
          put([next])
          const latest=drafts.current.get(id)
          if(!latest||latest===draft)setDraft(id,null)
          else setDraft(id,{...latest,revision:next.revision,attachments:latest.attachments.map(file=>{
            const index=draft.attachments.indexOf(file)
            return index<0 ? file:next.attachments[index]
          })})
        } catch(e){
          const latest=drafts.current.get(id)
          if(latest)setDraft(id,{...latest,issue:failure(e)})
          return
        }
      }
    }
    const promise=job().finally(()=>inflight.current.delete(id))
    inflight.current.set(id,promise)
    return promise
  }
  function update(item,patch,now=false){
    const current=drafts.current.get(item.id)||item
    setDraft(item.id,{...current,...patch(current),issue:null})
    clearTimeout(timers.current.get(item.id))
    if(now) save(item.id)
    else timers.current.set(item.id,setTimeout(()=>save(item.id),650))
  }
  return {data,read,error,put,edits,update,save,revert:id=>setDraft(id,null)}
}

function Decision({decision,zone,close,submit,busy,problem}){
  const {items,action}=decision
  const [time,change]=useState(tomorrow(zone))
  const cancel=action==='cancel',schedule=action==='schedule'
  const at=schedule?instant(time,zone):null
  const invalid=schedule && (!at||at<=Date.now())
  const title=cancel?'取消排程':schedule?'排程送出':items.some(r=>r.actions?.length)?'核准並執行':'立即送出'
  return <Modal label={title+' · '+items.length+' 則'} close={()=>{if(!busy)close()}}>
    <div className="review">{items.map(r=><section key={r.id}>
      <small>{r.project} › {r.task}</small>
      <h3>{r.title}</h3>
      <div>{r.service} · {r.recipient} · {r.target}</div>
      {r.workspace && <small>{categories[r.category]} · {r.automatic?'自動核准':r.eligible && r.state==='pending' && action==='send'?'原稿直接核准':'本人確認'}</small>}
      <p>{r.body||'僅執行下列操作，不回覆原串。'}</p>
      {r.actions?.map((a,i)=><div key={i}><strong>{i+1}. {a.title}</strong><p>{a.body}</p></div>)}
      {r.attachments.map(file=><small className="line" key={file.id}><Paperclip/>{file.name}</small>)}
      <strong>{cancel?'回到待確認':r.workspace?'由 '+r.workspace+' 原帳號送出':r.mode==='agent'?'交回原 Agent 呼叫 API 送出':'直接送出'}</strong>
    </section>)}</div>
    {schedule && <label className="line">{zone}<Input type="datetime-local" value={time} onChange={e=>change(e.target.value)}/></label>}
    {invalid && <p role="alert">請選擇有效的未來時間。</p>}
    {problem && <p role="alert">{problem}</p>}
    <footer className="line"><Button className="end" disabled={busy} onClick={close}>返回</Button>
      <Button variant="primary" disabled={busy||invalid||!!problem} onClick={()=>submit(at)}>確認{title}</Button></footer>
  </Modal>
}

function Connections({close}){
  const [projects,setProjects]=useState(null),[problem,warn]=useState('')
  const [projectId,setProject]=useState(''), [service,setService]=useState('GitHub')
  const [accounts,setAccounts]=useState([]), [domain,setDomain]=useState('')
  const [confirm,ask]=useState(false),[busy,lock]=useState(false)
  const input=useRef(null)
  const project=projects?.find(p=>p.id===projectId)
  const slack=service==='Slack'
  const options=accounts.filter(a=>a.projectId===projectId)
  const account=slack && (options.find(a=>a.workspace===domain)||options[0])
  const connected=slack?account?.connected:project?.[service.toLowerCase()]
  async function load(){
    const result=await call('connections')
    setAccounts(result.slack||[])
    setProjects(result.projects)
    setProject(id=>result.projects.some(p=>p.id===id)?id:result.projects[0]?.id||'')
  }
  useEffect(()=>{ load().catch(()=>warn('無法讀取連線。')) },[])
  async function connect(remove){
    const token=remove?'':input.current.value.trim()
    if(!remove&&!token){warn('請填入存取權杖。');return}
    if(input.current)input.current.value=''
    warn('');lock(true)
    try{
      await call('connect',{projectId,service,token,...(slack?{workspace:account.workspace}:{})})
      ask(false)
      await load()
    }catch{warn(slack?'無法驗證原工作區、本人帳號或私訊權限。':'未能確認連線設定，請重新開啟查看。')}
    finally{lock(false)}
  }
  return <Modal label="直接送出設定" close={()=>{if(!busy)close()}}>
    <div className="connections">
      {!projects&&!problem && <LoadingSkeleton/>}
      {projects?.length===0 && <p>收到專案的第一則草稿後，即可在這裡設定連線。</p>}
      {project && <>
        <label>專案<select value={projectId} disabled={busy} onChange={e=>{setProject(e.target.value);setDomain('');ask(false);warn('')}}>
          {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>服務<select disabled={busy} value={service} onChange={e=>{setService(e.target.value);setDomain('');ask(false);warn('')}}>
          <option>GitHub</option><option>Asana</option><option>Slack</option></select></label>
        {slack && !account ? <p>此專案收到第一則私訊草稿後，才能連接原工作區。</p> : <>
        {slack && <label>原工作區<select value={account.workspace} disabled={busy} onChange={e=>{setDomain(e.target.value);ask(false);warn('')}}>
          {options.map(a=><option key={a.workspace} value={a.workspace}>{a.workspace}</option>)}</select>
          {connected && <small>{account.teamId} · {account.userId}</small>}</label>}
        <small>{connected?'已設定':'尚未設定'} · 直接送出僅支援純文字回覆。</small>
        {confirm ? <>
          <p>確定要移除 {project.name} 的 {account?.workspace||service} 連線？已排程的直接發送可能無法完成。{slack && '移除後會清除這個工作區的核准次數。'}</p>
          <div className="line"><Button disabled={busy} onClick={()=>ask(false)}>返回</Button>
            <Button variant="danger" disabled={busy} onClick={()=>connect(true)}>確認移除</Button></div>
        </> : <>
          {connected && slack && <small>更新連線會重設核准次數並關閉自動核准。</small>}
          <label>{slack?'原帳號的 Slack 使用者權杖':'存取權杖'}<Input ref={input} key={JSON.stringify([projectId,service,account?.workspace])} disabled={busy} type="password" autoComplete="new-password" spellCheck={false}/></label>
          <div className="line">{connected && <Button disabled={busy} onClick={()=>ask(true)}>移除連線</Button>}
            <Button className="end" disabled={busy} variant="primary" onClick={()=>connect(false)}>{connected?'更新連線':'儲存連線'}</Button></div>
        </>}
        </>}
      </>}
      {problem&&<p role="alert">{problem}</p>}
    </div>
  </Modal>
}

function Learning({data,read,close}){
  const [problem,warn]=useState(''), [busy,lock]=useState(false)
  const pending=useRef(false)
  async function toggle({projectId,workspace,enabled}){
    if(pending.current)return
    pending.current=true
    const timer=setTimeout(()=>lock(true),1000)
    try{
      await call('learning',{projectId,workspace,enabled:!enabled})
      warn('')
      await read()
    }catch(e){warn(failure(e))}
    finally{pending.current=false;clearTimeout(timer);lock(false)}
  }
  return <Modal label="自動核准規則" close={close}>
    <div className="learning" data-part="dm-learning">
      <p>各工作區分開計算。開啟後，同類原稿連續 3 次直接送出，第 4 次起可自動核准下列短回覆或指定任務的連結通知，60 秒後核對來源再執行。可在「已排程」取消。</p>
      <small>短回覆限一小時內的有效來源，簡報自建稿起算，批次核准同類只算一次。修改、排程或取消會重算該類次數。需要決策、含敏感內容或附件的草稿仍需本人核准。</small>
      {(data.learning||[]).map(rule=><section key={rule.projectId+':'+rule.workspace}>
        <h3>{data.items.find(x=>x.projectId===rule.projectId)?.project||rule.projectId}</h3>
        <small>{rule.workspace.replace(':notify:', ' → 任務 ')}</small>
        {Object.entries(rule.streaks).filter(([k])=>k!=="availability"||!rule.workspace.includes(":")).map(([key,n])=><div key={key} className="line">
          <div className="phrases">{categories[key]}<small>{key==='notify'?'僅轉交原始連結，不變更工作方向':replies[key]?.join(' ／ ')}</small></div>
          <span className="end" data-active={rule.enabled&&n>=3}>{!rule.enabled?'需本人核准':n>=3?'自動核准':n+' / 3'}</span>
        </div>)}
        {rule.enabled&&<small>關閉會清除次數，尚未領取的自動送出會回到待確認。</small>}
        <Button disabled={busy} variant={rule.enabled?'secondary':'primary'} onClick={()=>toggle(rule)}>
          {rule.enabled?'關閉並清除次數':'開始記錄核准並依規則自動送出'}
        </Button>
      </section>)}
      {problem&&<p role="alert">{problem}</p>}
    </div>
  </Modal>
}

function Outbox(){
  const [settings,configure]=useState(false)
  const {data,error,read,put,edits,save,update,revert}=useQueue()
  const [tab,tabTo]=useState('pending'), [mode,groupBy]=useState('project'), [current,choose]=useState('')
  const [query,search]=useState(''),[filter,filterBy]=useState(''),[picked,pick]=useState(new Set())
  const [decision,review]=useState(null),[problem,warn]=useState(''),[busy,lock]=useState(false)
  const [uploads,setUploads]=useState(0)
  const active=useRef(false)
  if(!data)return error?<div role="alert">{error}<Button onClick={read}>重試</Button></div>:<LoadingSkeleton label="待發送匣"/>
  const all=data.items.map(r=>r.state==='pending'?edits.get(r.id)||r:r), zone=data.timeZone
  const tabRows=all.filter(r=>r.state===tab)
  const showRows=tabRows.filter(r=>(!filter || (filter==='agent'?r.mode==='agent':r.service===filter))&&
    [r.project,r.task,r.recipient,r.service,r.title,r.workspace].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const item=showRows.find(r=>r.id===current)||showRows[0]
  const selected=showRows.filter(r=>picked.has(r.id))
  const agents=selected.filter(r=>r.mode==='agent').length, n=selected.length
  const domains=new Set(selected.filter(r=>/slack/i.test(r.service)).map(r=>r.workspace ||
    r.target?.match(/^https:\/\/([a-z0-9-]+\.slack\.com)\//)?.[1] || '工作區未確認'))
  const mixed=domains.size>1
  const selectable=tab==='pending'||tab==='scheduled'
  const dirty=selected.some(r=>edits.has(r.id))
  const failed=[...edits.values()].filter(r=>r.issue)
  function reset(){pick(new Set());choose('')}
  function navigate(state){reset();tabTo(state);search('');filterBy('')}
  function toggle(items){
    const remove=items.every(r=>picked.has(r.id)), next=new Set(picked)
    items.forEach(r=>remove?next.delete(r.id):next.add(r.id))
    pick(next)
  }
  function ask(action){
    if(!n||dirty||uploads||(mixed&&action!=='cancel'))return
    warn('');review({action,items:selected})
  }
  const changed=decision?.items.some(item=>!data.items.some(r=>matches(r,item)&&r.state===item.state))
  async function submit(sendAt){
    if(active.current||changed||!decision||problem||sendAt && sendAt<=Date.now())return
    active.current=true;lock(true)
    try{
      const result=await call('decide',{items:decision.items.map(stamp),action:decision.action,...(sendAt?{sendAt}:{})})
      put(result.items)
      review(null)
      const row=result.items[0]
      navigate(row?.state||tab)
      if(row)choose(row.id)
    }catch(e){warn(failure(e))}finally{active.current=false;lock(false);read()}
  }
  return <div data-part="outbox" className="outbox">
    <header className="line top">
      <div className="line modes">{Object.entries(modes).map(([key,title])=>
        <Pressable key={key} aria-pressed={mode===key} onClick={()=>groupBy(key)}>
          {key==='task'?<ListTodo/>:key==='project'?<FolderKanban/>:null}{title}</Pressable>)}</div>
      <div className="line tabs end">{Object.entries(tabs).map(([key,title])=>{
        const count=all.filter(r=>r.state===key).length
        return !count&&tab!==key&&['attention','sending','superseded','dismissed'].includes(key)?null:
          <Pressable key={key} aria-pressed={tab===key} onClick={()=>navigate(key)}>{title} {count}</Pressable>
      })}</div>
      {!!data.learning?.length && <Button onClick={()=>configure('learning')}>自動核准規則</Button>}
      <Button variant="icon" aria-label="直接送出設定"  title="直接送出設定" onClick={()=>configure(true)}><Settings2/></Button>
    </header>
    {settings==='learning' && <Learning data={data} read={read} close={()=>configure(false)}/>}
    {settings===true && <Connections close={()=>configure(false)}/>}
    {error&&<div role="alert">{error} <Button onClick={read}>重試</Button></div>}
    {failed.length>0 && <div role="alert">{failed.length} 則修改尚未儲存 <Button onClick={()=>{navigate('pending');choose(failed[0].id)}}>查看</Button></div>}
    <main>
      <aside>
        <div className="line rail">
          {selectable && <SelectMany rows={showRows} name="選取全部搜尋結果" picked={picked} toggle={toggle}/>}
          <Search/><Input type="search" placeholder="搜尋專案、任務或訊息" aria-label="搜尋" value={query}
            onChange={e=>{reset();search(e.target.value)}}/>
          <select aria-label="篩選來源" value={filter} onChange={e=>{reset();filterBy(e.target.value)}}>
            <option value="">全部來源</option><option value="agent">Agent 代送</option>
            {[...new Set(tabRows.map(r=>r.service))].map(s=><option key={s}>{s}</option>)}
          </select>
        </div>
        <Queue rows={showRows} cur={item?.id} mode={mode} zone={zone} selectable={selectable} scope={JSON.stringify([tab,query,filter])}
          onSelect={choose} picked={picked} toggle={toggle}/>
      </aside>
      {item ? <Detail read={read} dirty={edits.has(item.id)} key={item.id} item={item} zone={zone}
        settings={()=>configure('learning')} rule={data.learning?.find(r=>r.projectId===item.projectId&&r.workspace===(item.learningScope||item.workspace))}
        cancelAuto={r=>{warn('');review({action:'cancel',items:[r]})}} update={update} save={save} revert={revert} issue={item.issue} locked={busy} uploading={setUploads}/>
        : <div className="panel empty">{query||filter?'沒有符合的訊息':'目前沒有'+tabs[tab]+'的訊息'}</div>}
    </main>
    {selectable && <footer className="line bar panel">
      <strong>已選 {n} 則</strong>
      {mixed && <small role="alert">請分開核准不同工作區的訊息。</small>}
      {domains.size===1 && <small className="domain">{[...domains][0]}</small>}
      {n>0 && !domains.size && <small>{[n>agents?'直接送出 '+(n-agents)+' 則':'',agents?'Agent 代送 '+agents+' 則':''].filter(Boolean).join(' · ')}</small>}
      <div className="line actions end">
        {tab==='scheduled' && <Button disabled={!n||busy} onClick={()=>ask('cancel')}>取消排程</Button>}
        <Button disabled={!n||busy||mixed||dirty||!!uploads} onClick={()=>ask('send')}><Send/>{selected.some(r=>r.actions?.length)?"核准並執行":"立即送出"}</Button>
        <Button variant="primary" disabled={!n||busy||mixed||dirty||!!uploads} onClick={()=>ask('schedule')}><CalendarClock/>{tab==='scheduled'?'變更排程':'明早 10:00 送出'}<ChevronDown/></Button>
      </div>
    </footer>}
    {decision && <Decision decision={decision} zone={zone} submit={submit} close={()=>review(null)} busy={busy}
      problem={changed?'內容或狀態已變更，請返回重新確認。':problem}/>}
  </div>
}
createRoot(document.getElementById('root')).render(<Outbox/>)
