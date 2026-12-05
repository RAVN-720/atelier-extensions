import { createContext,useContext } from 'react'
import type { OptimizationIntent,OptimizationReceipt } from './types'
export interface ViewState { active:boolean;revision?:number;params:Record<string,string|null> }
export interface GrowthBridge {
 onState(listener:(state:ViewState)=>void):()=>void
 call(path:string,input?:unknown,requestId?:string):Promise<unknown>
 emit(name:string,value?:unknown):void
 getDrafts():Promise<Record<string,string>>
 setDrafts(changes:Record<string,string|null>):Promise<void>
 onDrafts(listener:(drafts:Record<string,string>)=>void):()=>void
}
export function environment(view:GrowthBridge,pendingPrefix:string,session?:string|null) {
 return {view,pendingPrefix,session,openTask:(id:string)=>view.emit('openTask',id),api:{workflow:{
 attentionBudget:(input:{nodeId:string;budget:number})=>view.call('workflow.attentionBudget',input),
 optimize:(input:OptimizationIntent)=>view.call('workflow.optimize',input,input.requestId) as Promise<OptimizationReceipt>,
 optimizationReceipt:(input:OptimizationIntent)=>view.call('workflow.optimizationReceipt',{requestId:input.requestId,authority:input.authority}) as Promise<OptimizationReceipt|null>,
 cancelOptimization:(input:OptimizationIntent)=>view.call('workflow.cancelOptimization',{requestId:input.requestId,authority:input.authority}) as Promise<{cancelled:boolean;receipt:OptimizationReceipt|null}>
 }}}
}
export const Environment=createContext<ReturnType<typeof environment>|null>(null)
export function useWorkflowEnvironment(){const value=useContext(Environment);if(!value)throw Error('Missing view bridge');return value}
