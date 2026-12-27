import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Input, Button } from '../../../view-ui/Controls'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { PageHeader } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, PencilLine, X } from 'lucide-react'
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
const monthName = (month:string, short = false) => getLocale() === 'en'
  ? new Date(month + '-01T00:00:00Z').toLocaleDateString('en', { timeZone: 'UTC', month: short ? 'short' : 'long', ...(short ? {} : {year: 'numeric' as const}) })
  : short ? Number(month.slice(5)) + '月' : month.replace('-',' 年 ') + ' 月'

type Edit = { month:string; id:string; previous:number|null }
function Trend({m,report,months,selected,select,failed,editing,edit,commit,host}:{
  editing:Edit|null;edit:(value:Edit|null)=>void;commit:(ledger:Ledger)=>void;host:Host
  m:Metric;report:Report;months:string[];selected:string;select:(s:string)=>void;failed:boolean
}) {
  useUiLocale()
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
  const label=points?uiText('月均參考'):m.quarter?uiText('每季上限'):m.id==='billing'?uiText('換算參考'):uiText('目標')
  const editable = !report.snapshot && !automatic(m)
  const value = current ? format(current.value,m) : loading ? uiText('讀取中…') : '—'
  return <article className="k-card" data-append-key={m.id} data-part="monthly-metric">
    <div className="k-info">
      <PageHeader><h3>{m.name}{points?uiText(' · 估算'):''}</h3></PageHeader>
      <div className="k-stat">
        {editing?.id===m.id
          ? <MetricValue metric={m} editing={editing} host={host} cancel={()=>edit(null)} finish={commit}/>
          : editable
            ? <Pressable className="k-value" disabled={!!editing} aria-label={msg`${m.name}，${monthName(selected)}，${current?value:uiText('尚無實績')}，記錄實績`}
                onClick={()=>edit({id:m.id,month:selected,previous:current?.value??null})}>
                <b>{current ? value : uiText('記錄實績')}</b><PencilLine size={14} aria-hidden="true"/>
              </Pressable>
            : <b>{value}</b>}
        {partial && <small>{selected===report.today.slice(0,7)?uiText('本月累計'):uiText('部分月份')}{current?.estimated?uiText(' · 預估'):''}</small>}
        {current?.missing ? <small>{current.missing} {uiText("件未估")}</small> : null}
      </div>
      <div className="k-target">{label} {order} {format(target,m)}</div>
      {m.quarter && <small>{uiText("季累計")} {cumulative==null?'—':number(cumulative)} / {format(m.target,m)}</small>}
      <footer>{m.quarter&&!points?uiText('圖示季累計。'):''}{m.note}{points?uiText(' Asana PM 功能票按完成月加總 Cost，排除母票。'):''}</footer>
    </div>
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
      {!has&&!loading&&<span className="k-missing">{m.quarter&&rows.some(Boolean)?uiText('季累計缺少月份'):uiText('尚無實績')}</span>}
      <div className="k-months">{months.map((month,i)=>{
        const title=monthName(month)+' · '+(rows[i]?format(rows[i]!.value,m):uiText('無資料'))
        return <Pressable key={month} aria-label={title} title={title} disabled={!!editing} aria-pressed={selected===month} onClick={()=>select(month)}><span>{monthName(month, true)}</span></Pressable>
      })}</div>
    </div>
  </article>
}

function MetricValue({metric,editing,host,finish,cancel}:{
  metric:Metric;editing:Edit;host:Host;finish:(v:Ledger)=>void;cancel:()=>void
}) {
  useUiLocale()
  const input = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const [busy,setBusy] = useState(false)
  const [empty,setEmpty] = useState(false)
  const [clearing,setClearing] = useState(false)
  const [error,setError] = useState('')
  const {month,id,previous} = editing
  async function save() {
    const field = input.current
    if (lock.current || !field || !field.reportValidity()) return
    const value = field.value === '' ? null : field.valueAsNumber
    if (value === previous) return cancel()
    if (value === null && !clearing) { setClearing(true);return }
    lock.current = true
    setBusy(true)
    try { finish(await host.call('atelier-team-timeline.record',{month,changes:[{id,previous,value}]})) }
    catch {
      setError(uiText('無法儲存，請取消後重新確認實績。'))
      lock.current = false
      setBusy(false)
    }
  }
  return <div className="k-editor" data-part="metric-value">
    <Input ref={input} autoFocus aria-label={`${metric.name}（${metric.unit}）`} type="number" min="0"
      max={metric.unit==='%'?100:undefined} step={metric.integer?1:'any'} defaultValue={previous??''} disabled={busy}
      onChange={event=>{setEmpty(previous!==null && !event.target.value);setClearing(false);setError('')}} onKeyDown={event=>{
        if(event.nativeEvent.isComposing||event.repeat)return
        if(event.key==='Enter'){event.preventDefault();void save()}
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancel()}
      }}/>
    <Pressable disabled={busy} aria-label={clearing?uiText('確認清除實績，無法復原'):uiText('儲存')} title={clearing?uiText('確認清除實績，無法復原'):uiText('儲存')} onClick={()=>void save()}><Check size={16}/></Pressable>
    <Pressable disabled={busy} aria-label={uiText("取消")} title={uiText("取消")} onClick={cancel}><X size={16}/></Pressable>
    {empty && <span role="alert">{uiText("將清除")}{monthName(month)}{uiText("的「")}{metric.name}{uiText("」實績，無法復原。")}{clearing && uiText('再按一次確認。')}</span>}
    {error && <span role="alert">{error}</span>}
  </div>
}

export default function Monthly({host,active,back}:{host:Host;active:boolean;back:()=>void}) {
  useUiLocale()
  const [report,setReport]=useState<Report>()
  const [error,setError]=useState(false)
  const [failed,setFailed]=useState<string[]>([])
  const [selected,select]=useState('')
  const [editing,edit]=useState<Edit|null>(null)
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!active)return
    let stopped=false, timer:ReturnType<typeof setTimeout>,failures=0
    const misses={points:0,billing:0}
    void readConfirmed<Report>('monthly').then(saved => {
      if (!stopped && saved) setReport(current => current ?? saved)
    })
    async function read(){
      let delay=300000
      try {
        const next=await trackRead(host.call('atelier-team-timeline.monthly'), 'monthly')
        if(stopped)return
        const bad:string[]=[]
        for(const key of ['points','billing'] as const){
          if(next[key]===undefined) delay=3000
          else if(next[key]===null){delay=Math.min(delay,31000);if(++misses[key]>=2)bad.push(key)}
          else misses[key]=0
        }
        setFailed(bad)
        if (next.points && next.billing) saveConfirmed('monthly', next)
        for (const source of ['points','billing'] as const) {
          const available = next[source] != null
          void trackRead(available ? Promise.resolve() : Promise.reject(Error()), source).catch(() => {})
        }
        setReport(old=>({...next,points:next.points??old?.points,billing:next.billing??old?.billing}))
        setError(false);failures=0
      } catch (cause) {
        if(stopped)return
        failures++
        if((cause as { definitive?: boolean })?.definitive)setError(true)
        delay=failures===1?2500:30000
      }
      timer=setTimeout(read,delay)
    }
    void read()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[host,active,attempt])
  const now=report?.today.slice(0,7)??''
  const months=now?Array.from({length:12},(_,i)=>new Date(Date.UTC(+now.slice(0,4),+now.slice(5)-12+i,1)).toISOString().slice(0,7)):[]
  const month=editing?.month ?? (months.includes(selected)?selected:now)
  return <section className="k-page">
    <div className="k-toolbar">
      <Button variant="icon" aria-label={uiText("團隊時間軸")} title={uiText("返回團隊時間軸")} disabled={!!editing} onClick={back}><ArrowLeft size={18}/></Button>
      <h2>{report?.title??uiText('每月 KPI')}</h2>
      {report&&<SelectField isDisabled={!!editing} size="compact" aria-label={uiText("檢視月份")} value={month} onChange={select}
        options={[...months].reverse().map(value => ({ value, label: monthName(value) }))}/>}
    </div>
    {error&&<div className="team-warning" role="alert">{uiText("無法更新每月 KPI。")}<Pressable onClick={()=>retry(n=>n+1)}>{uiText("重試")}</Pressable></div>}
    {report?<main>
      <div className="k-grid">{report.metrics.map(m=><Trend key={m.id} m={m} report={report} months={months} selected={month} select={select} failed={failed.includes(m.id)}
        editing={editing} edit={value=>{edit(value);if (!value) retry(n=>n+1)}} host={host}
        commit={values=>{select(month);edit(null);setReport(old=>({...old!,values}));retry(n=>n+1)}}/>)}</div>
    </main>:!error&&<LoadingSkeleton className="team-first" label={uiText("讀取每月 KPI")}/>}
  </section>
}
