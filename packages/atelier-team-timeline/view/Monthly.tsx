import { Pressable, Input, Button } from '../../../view-ui/Controls'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { PageHeader } from '../../../view-ui/Layout'
import { useEffect, useState } from 'react'
import { ArrowLeft, PencilLine } from 'lucide-react'
import { SelectField } from '../../../view-ui/SelectField'
import './monthly.css'

type Metric = { id:string; name:string; unit:string; target:number; note:string; quarter?:boolean; integer?:boolean }
type Row = {month:string;value:number;count?:number;missing?:number;partial?:boolean;estimated?:boolean}
type Ledger = Record<string,Record<string,number>>
export type Report = { today:string; title:string; metrics:Metric[]; values:Ledger; points?:Row[]|null; billing?:Row[]|null; snapshot?:boolean }
type Host = {
  call(path:'atelier-team-timeline.monthly'):Promise<Report>
  call(path:'atelier-team-timeline.record',input:unknown):Promise<Ledger>
}
const automatic = (m:Metric) => m.id==='points' || m.id==='billing'
const number = (v:number) => v.toLocaleString('en-US',{maximumFractionDigits:2})
const format = (v:number,m:Metric) => ['NT$','USD'].includes(m.unit) ? m.unit+' '+number(v) : number(v)+m.unit
const monthName = (month:string) => month.replace('-',' 年 ')+' 月'

function Trend({m,report,months,selected,select,failed}:{
  m:Metric;report:Report;months:string[];selected:string;select:(s:string)=>void;failed:boolean
}) {
  const source = m.id==='points' ? report.points : m.id==='billing' ? report.billing : undefined
  const rows = months.map(month => {
    if (automatic(m)) return source?.find(r=>r.month===month)
    const value=report.values[month]?.[m.id]
    return value == null ? undefined : {month,value} as Row
  })
  const current=rows[months.indexOf(selected)]
  const points=m.id==='points'
  const target=points ? m.target/3 : m.target
  const order=points?'≥':'≤'
  const qStart=selected.slice(0,5)+String(Math.floor((Number(selected.slice(5))-1)/3)*3+1).padStart(2,'0')
  const quarterRows=rows.filter((r):r is Row => !!r && r.month>=qStart && r.month<=selected)
  const cumulative=quarterRows.length===Number(selected.slice(5))-Number(qStart.slice(5))+1
    ? quarterRows.reduce((n,r)=>n+r.value,0) : null
  const values=rows.map((r,i)=>{
    if (!r || !m.quarter || points) return r?.value
    const n=(Number(months[i].slice(5))-1)%3+1
    const slice=rows.slice(i-n+1,i+1)
    return slice.length===n && slice.every(Boolean) ? slice.reduce((s,v)=>s+v!.value,0) : undefined
  })
  const top=Math.max(1,target,...values.map(v=>v??0))*1.15
  const x=(i:number)=>20+i*40
  const y=(v:number)=>104-90*v/top
  const loading=automatic(m)&&source===undefined&&!failed
  const has=values.some(v=>v!=null)
  const partial=current?.partial || (points && selected===report.today.slice(0,7))
  const label=points?'月均參考':m.quarter?'每季上限':m.id==='billing'?'換算參考':'目標'
  return <article className="k-card">
    <PageHeader><h3>{m.name}{points?' · 估算':''}</h3><span className="k-target">{label} {order} {format(target,m)}</span></PageHeader>
    <div className="k-stat">
      <b>{current ? format(current.value,m) : loading?'讀取中…':'—'}</b>
      {partial && <small>{selected===report.today.slice(0,7)?'本月累計':'部分月份'}{current?.estimated?' · 預估':''}</small>}
      {m.quarter && <small>季累計 {cumulative==null?'—':number(cumulative)} / {format(m.target,m)}</small>}
      {current?.missing ? <small>{current.missing} 件未估</small> : null}
    </div>
    {failed && <div role="status">來源暫時無法更新{source?'，保留上次資料':''}</div>}
    <div className="k-plot">
      <svg viewBox="0 0 480 112" preserveAspectRatio="none" aria-hidden="true">
        {[14,59,104].map(t=><path key={t} d={'M0 '+t+'H480'} stroke="var(--hairline)"/>)}
        <path d={'M0 '+y(target)+'H480'} stroke="var(--goal)" strokeWidth="1.6" strokeDasharray="6 4"/>
        {values.map((v,i)=>v==null?null:<g key={months[i]}>
          {values[i-1]!=null && !(m.quarter&&!points&&Number(months[i].slice(5))%3===1) &&
            <line x1={x(i-1)} y1={y(values[i-1]!)} x2={x(i)} y2={y(v)} stroke="var(--accent)" strokeWidth="2.4" strokeDasharray={rows[i]?.partial||rows[i-1]?.partial?'4 4':undefined}/>}
          <circle cx={x(i)} cy={y(v)} r={months[i]===selected?5:3.3} fill={rows[i]?.partial?'var(--surface)':'var(--accent)'} stroke="var(--accent)" strokeWidth="2"/>
        </g>)}
      </svg>
      {!has&&!loading&&<span className="k-missing">{m.quarter&&rows.some(Boolean)?'季累計缺少月份':'尚無實績'}</span>}
      <div className="k-months">{months.map((month,i)=>{
        const title=monthName(month)+' · '+(rows[i]?format(rows[i]!.value,m):'無資料')
        return <Pressable key={month} aria-label={title} title={title} aria-pressed={selected===month} onClick={()=>select(month)}>{Number(month.slice(5))}月</Pressable>
      })}</div>
    </div>
    <footer>{m.quarter&&!points?'圖示季累計。':''}{m.note}{points?' Asana PM 功能票按完成月加總 Cost，排除母票。':''}</footer>
  </article>
}

function Entry({report,month,host,finish,cancel}:{report:Report;month:string;host:Host;finish:(v:Ledger)=>void;cancel:()=>void}) {
  const [base]=useState(report.values[month]??{})
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [clearing,clear]=useState(false)
  const fields=report.metrics.filter(m=>!automatic(m))
  return <form className="k-entry" onSubmit={async e=>{
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    const changes=fields.map(({id})=>({id,previous:base[id]??null,value:form.get(id)===''?null:Number(form.get(id))})).filter(c=>c.previous!==c.value)
    if (!changes.length) return cancel()
    if (changes.some(c=>c.value===null)&&!clearing) { clear(true);return }
    setBusy(true)
    try { finish(await host.call('atelier-team-timeline.record',{month,changes})) }
    catch { setError('未能儲存，請關閉表單並重新確認資料。') }
    finally {setBusy(false)}
  }}>
    <b>{monthName(month)}實績</b>
    {fields.map(m=><label key={m.id}>{m.name}（{m.unit}）<Input name={m.id} type="number" onChange={()=>clear(false)} min="0" max={m.unit==='%'?100:undefined} step={m.integer?1:'any'} defaultValue={base[m.id]??''} placeholder="無資料"/></label>)}
    <Button type="button" disabled={busy} onClick={cancel}>取消</Button>
    {clearing&&<span role="alert">儲存會清除留空欄位的既有實績。</span>}
    <Button type="submit" disabled={busy}>{clearing?'確認清除並儲存':'儲存'}</Button>
    {error&&<span role="alert">{error}</span>}
  </form>
}
export default function Monthly({host,active,back}:{host:Host;active:boolean;back:()=>void}) {
  const [report,setReport]=useState<Report>()
  const [error,setError]=useState(false)
  const [failed,setFailed]=useState<string[]>([])
  const [selected,select]=useState('')
  const [editing,edit]=useState('')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!active)return
    let stopped=false, timer:ReturnType<typeof setTimeout>,failures=0
    const misses={points:0,billing:0}
    async function read(){
      let delay=300000
      try {
        const next=await host.call('atelier-team-timeline.monthly')
        if(stopped)return
        const bad:string[]=[]
        for(const key of ['points','billing'] as const){
          if(next[key]===undefined) delay=3000
          else if(next[key]===null){delay=Math.min(delay,31000);if(++misses[key]>=2)bad.push(key)}
          else misses[key]=0
        }
        setFailed(bad)
        setReport(old=>({...next,points:next.points??old?.points,billing:next.billing??old?.billing}))
        setError(false);failures=0
      } catch {
        if(stopped)return
        if(++failures>=2)setError(true)
        delay=failures===1?2500:30000
      }
      timer=setTimeout(read,delay)
    }
    void read()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[host,active,attempt])
  const now=report?.today.slice(0,7)??''
  const months=now?Array.from({length:12},(_,i)=>new Date(Date.UTC(+now.slice(0,4),+now.slice(5)-12+i,1)).toISOString().slice(0,7)):[]
  const month=months.includes(selected)?selected:now
  return <section className="k-page">
    <div className="k-toolbar">
      <Button onClick={back}><ArrowLeft size={15}/>團隊時間軸</Button>
      <h2>{report?.title??'每月 KPI'}</h2>
      {report&&<><SelectField size="compact" aria-label="檢視月份" value={month} onChange={select}
        options={[...months].reverse().map(value => ({ value, label: monthName(value) }))}/>
      {!report.snapshot&&!editing&&<Button onClick={()=>edit(month)}><PencilLine size={14}/>記錄實績</Button>}</>}
    </div>
    {error&&<div className="team-warning" role="alert">無法更新每月 KPI。<Pressable onClick={()=>retry(n=>n+1)}>重試</Pressable></div>}
    {report?<main>
      {editing&&<Entry host={host} report={report} month={editing} cancel={()=>{edit('');retry(n=>n+1)}} finish={values=>{select(editing);edit('');setReport(old=>({...old!,values}));retry(n=>n+1)}}/>}
      <div className="k-grid">{report.metrics.map(m=><Trend key={m.id} m={m} report={report} months={months} selected={month} select={select} failed={failed.includes(m.id)}/>)}</div>
    </main>:!error&&<LoadingSkeleton className="team-first" label="讀取每月 KPI"/>}
  </section>
}
