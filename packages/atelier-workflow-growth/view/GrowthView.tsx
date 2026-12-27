import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { useEffect,useRef,useState,useMemo } from 'react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { WandSparkles } from 'lucide-react'
import { Environment,environment,type GrowthBridge,type ViewState } from './context'
import { StageSkillPanel,scoreLabel } from './StageSkillPanel'
import { PerformanceTab } from './PerformanceTab'
import { OptimizationDialog } from './OptimizationDialog'
import type { OptimizationIntent,WorkflowGrowthDetail } from '@atelier-shared/workflow-growth'
import type { Target, WorkflowSkillSummaries } from './context'

export function pendingIntent(drafts:Record<string,string>,prefix:string):OptimizationIntent|null {
 const key=Object.keys(drafts).filter(key=>key.startsWith(prefix)).sort()[0]
 if(!key)return null
 const input=JSON.parse(drafts[key]) as OptimizationIntent
 if(!input.requestId||!input.authority||!input.workflowId||typeof input.goal!=='string'||key!==prefix+input.requestId)throw Error(uiText('待確認請求格式錯誤，請保留本機資料'))
 return input
}
export function GrowthView({view}:{view:GrowthBridge}) {
  useUiLocale()
 const [state,setState]=useState<ViewState>({active:false,params:{}})
 const [data,setData]=useState<{id:string;library:WorkflowSkillSummaries;detail:WorkflowGrowthDetail|null}|null>(null)
 const [drafts,setDrafts]=useState<Record<string,string>|null>(null),[attempt,retry]=useState(0)
 const [draftError,setDraftError]=useState('')
 const epoch=useRef(0)
 useEffect(()=>view.onState(setState),[view])
 useEffect(()=>{let live=true,changed=false;const unsubscribe=view.onDrafts(value=>{changed=true;if(live){setDrafts(value);setDraftError('')}});view.getDrafts().then(value=>{if(live&&!changed)setDrafts(value)},e=>{if(live)setDraftError(String(e))});return()=>{live=false;unsubscribe()}},[view,attempt])
 const {workflowId='',nodeId='',nodeName='',mode='summary',pendingPrefix=''}=state.params
 const recovered=useMemo(()=>{try{return {pending:drafts&&pendingPrefix?pendingIntent(drafts,pendingPrefix):null,error:''}}catch(e){return {pending:null,error:String(e)}}},[drafts,pendingPrefix])
 const pending=recovered.pending
 useEffect(() => {
   if (!state.active) return
   const turn = ++epoch.current
   let live = true
   const id = workflowId ?? ''
   const key = ['workflow.growth', id]
   void readConfirmed<NonNullable<typeof data>>(key).then(saved => {
     if (live && epoch.current === turn && saved?.id === id) setData(previous => previous?.id === id ? previous : saved)
   })
   void trackRead(Promise.all([view.call('workflow.skillSummaries'), id ? view.call('workflow.growth', { id }) : Promise.resolve(null)]), 'workflow.growth')
     .then(([library, detail]) => {
       if (!live || epoch.current !== turn) return
       const next = { id, library: library as WorkflowSkillSummaries, detail: detail as WorkflowGrowthDetail | null }
       saveConfirmed(key, next)
       setData(next)
     }, () => {})
   return () => { live = false }
 }, [view,state.active,state.revision,workflowId,attempt])
 const current=data?.id===(workflowId??'')?data:null
 const target:Target={workflowId:workflowId??'',nodeId:nodeId||undefined,nodeName:nodeName||undefined}
 const open=(value:Target)=>view.emit('optimize',pending??value)
 const refresh=()=>{retry(n=>n+1);view.emit('changed')}
 if(mode==='recovery')return <>{(draftError||recovered.error)&&<p role="alert">{draftError||recovered.error}</p>}{pending&&<Pressable className="wf-retry-btn" onClick={()=>open(pending)}>{uiText("確認上次優化請求")}</Pressable>}</>
 if(!current)return <LoadingSkeleton label={uiText("流程成效")}/>
 return <Environment.Provider value={environment(view,pendingPrefix??'',state.params.session)}>
 {(draftError||recovered.error)&&<p role="alert">{draftError||recovered.error} <Pressable onClick={()=>retry(n=>n+1)}>{uiText("重試")}</Pressable></p>}
 {mode==='summary'&&current.detail?.available&&<div className="skill-inline"><span aria-label={uiText("流程成效")}>{scoreLabel(current.detail.progress.score)}</span><Pressable className="wf-add-btn" disabled={!drafts||!!recovered.error} onClick={()=>open(target)}><WandSparkles size={16}/> {uiText("優化流程")}</Pressable></div>}
 {mode==='stage'&&current.detail?.available&&nodeId&&<StageSkillPanel key={nodeId} nodeId={nodeId} growth={current.detail} canOptimize={!!drafts&&!draftError&&!recovered.error} onOptimize={()=>open(target)} refresh={refresh}/>}
 {mode==='performance'&&<PerformanceTab on growth={current.detail} step={{id:nodeId??''}} text={state.params.text?JSON.parse(state.params.text):{performance:uiText('成效'),thisStep:uiText('此步驟'),wholeWorkflow:uiText('整個流程'),samples:uiText('樣本')}}/>}
 {mode==='dialog'&&drafts&&!recovered.error&&<OptimizationDialog key={`${workflowId}:${nodeId}`} active={state.active} target={pending??target} library={current.library} detail={current.detail} pending={pending} onCaptured={()=>{}} onClose={()=>view.emit('close')} onAccepted={refresh}/>}
 </Environment.Provider>
}
