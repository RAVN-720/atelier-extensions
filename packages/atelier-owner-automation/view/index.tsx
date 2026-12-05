import {createRoot} from 'react-dom/client'
import {useEffect,useMemo,useState} from 'react'
import {OwnerPanel} from './OwnerPanel'
import type {OwnerAPI} from './atelier-owner-transport'
import './owner-panel.css'
interface State {active:boolean;params?:{disabled?:boolean;revision?:number;canOpenChat?:boolean}}
interface Bridge {onState(fn:(state:State)=>void):()=>void;call<T>(path:string,input?:unknown,requestId?:string):Promise<T>;emit(name:string,value?:unknown):void}
declare global {var atelierView:Bridge}
export function OwnerAutomationView({view}:{view:Bridge}) {
 const [state,setState]=useState<State>({active:false});useEffect(()=>view.onState(setState),[view])
 const owner=useMemo<OwnerAPI>(()=>({status:()=>view.call('owner.status',{}),scoreboard:input=>view.call('owner.scoreboard',input),openChat:()=>view.call('owner.openChat',{}),send:()=>Promise.reject(new Error('Not exposed by this view'))}),[view])
 return state.active?<OwnerPanel owner={owner} disabled={!!state.params?.disabled} revision={state.params?.revision??0} onOpenChat={state.params?.canOpenChat?id=>view.emit('openChat',id):undefined}/>:null
}
createRoot(document.getElementById('root')!).render(<OwnerAutomationView view={globalThis.atelierView}/>)
