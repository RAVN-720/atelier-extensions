import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PromptPane } from './client/screens/workflows/pages/prompt/PromptPane'
import { PhonePrompt } from './client/screens/workflows/pages/prompt/PhonePrompt'
import { pageMessages } from './client/screens/workflows/pages/messages'
import { useEscapeKey } from './client/screens/workflows/pages/escape'
import { initializeDrafts, flushDrafts } from './client/screens/workflows/pages/prompt/drafts'
import './client/screens/workflows/pages/workflow-pages.css'
import './style.css'
const bridge = (globalThis as any).atelierView
function App(){
  useUiLocale()
 const [state,setState]=useState<any>(),[error,setError]=useState<string|null>(null),[ready,setReady]=useState(false)
 // This view is its own document: Escape reaches the pane's layers (sheet, card, rewrite) only through a listener here.
 const root=useRef<HTMLDivElement>(null)
 useEscapeKey(true,()=>root.current)
 useEffect(()=>bridge.onState(setState),[])
 useEffect(()=>{const read=()=>void initializeDrafts().then(()=>{setReady(true);setError(null)},e=>setError(e.message));read();const fault=(e:Event)=>setError((e as CustomEvent).detail);addEventListener('draft-error',fault);return()=>removeEventListener('draft-error',fault)},[])
 if(!state)return null
 const p=JSON.parse(state.params.prompt??'{}'),locales=p.locales??[]
 const write=async(path:string,input:object,requestId=crypto.randomUUID())=>{await flushDrafts();return bridge.call(path,{...input,requestId,locales},requestId)}
 const api:any={url:p.url,locales,view:(target:unknown)=>bridge.call('workflowPrompt.view',{target,locales})}
 for(const name of ['decide','saveDraft','discardDraft','optimize','applyProposal','dismissProposal','seeDropped','undo'])api[name]=(input:object,id?:string)=>write('workflowPrompt.'+name,input,id)
 const props={...p,api,text:pageMessages(locales),on:state.active,wanted:state.active,onChanged:()=>bridge.emit('changed'),onLanguage:(value:string)=>bridge.emit('language',value)}
 return <div ref={root} className={`ui-surface wfp ${p.phone ? "wfp-phone-skill" : "wfp-pane"}`} data-in="" data-kind={p.target.kind} data-fitted={p.fitted ? "" : undefined} data-device={p.phone?'phone':'desktop'}>{error&&<p role="alert">{error}<Pressable onClick={()=>void flushDrafts().then(()=>{setError(null);if(!ready)void initializeDrafts().then(()=>setReady(true))},e=>setError(e.message))}>{uiText("重試儲存")}</Pressable></p>}{ready&&(p.phone?<PhonePrompt {...props}/>:<PromptPane {...props}/>)}</div>
}
createRoot(document.getElementById('root')!).render(<App/>)
