import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../view-ui/Controls'
import {createRoot} from 'react-dom/client'
import {useEffect,useMemo,useState} from 'react'
import type {OwnerSummary,OwnerMetric} from '@atelier-shared/contracts/owners'
import {ProfileMetrics} from './ProfileMetrics'
import {OwnerKpi} from './OwnerKpi'
import {UserDayCard} from './UserDayCard'
import {useUserDay} from './useUserDay'
import type {WorkspaceClient} from './transport'
import './metrics.css'
interface State {active:boolean;params?:{mode?:string;metrics?:OwnerMetric[];retired?:OwnerMetric[];owner?:OwnerSummary;variant?:'panel'|'page';canOpenTask?:boolean;canOpenChat?:boolean;canAsk?:boolean}}
interface Bridge {onState(fn:(state:State)=>void):()=>void;call<T>(path:string,input?:unknown,requestId?:string):Promise<T>;emit(name:string,value?:unknown):void}
declare global {var atelierView:Bridge}
function DayChip({client,open}:{client:WorkspaceClient;open:()=>void}) {
  useUiLocale()
  const {value}=useUserDay(client);return value?<Button type="button" className="user-score-chip" onClick={open}>{uiText("今天")} {value.score} {uiText("分")}</Button>:null}
export function MetricsView({view}:{view:Bridge}) {
 const [state,setState]=useState<State>({active:false});useEffect(()=>view.onState(setState),[view])
 const client=useMemo<WorkspaceClient>(()=>({call:(path,input,requestId,signal)=>{if(signal?.aborted)return Promise.reject(new Error('Read canceled'));return view.call(path,input,requestId)},watch:(fn,signal)=>new Promise<void>(resolve=>{if(signal.aborted){resolve();return}const stop=view.onState(()=>fn());signal.addEventListener('abort',()=>{stop();resolve()},{once:true})})}),[view])
 const params=state.params;if(!state.active||!params)return null
 if(params.mode==='profile')return <ProfileMetrics metrics={params.metrics??[]} retired={params.retired}/>
 if(params.mode==='day')return <UserDayCard client={client} onOpenTask={params.canOpenTask?id=>view.emit('openTask',id):undefined} onOpenChat={params.canOpenChat?id=>view.emit('openChat',id):undefined} onAsk={params.canAsk?ask=>view.emit('ask',ask.id):undefined}/>
 if(params.mode==='chip')return <DayChip client={client} open={()=>view.emit('profile')}/>
 return params.owner?<OwnerKpi client={client} owner={params.owner} variant={params.variant??'page'} onClose={()=>view.emit('close')}/>:null
}
createRoot(document.getElementById('root')!).render(<MetricsView view={globalThis.atelierView}/>)
