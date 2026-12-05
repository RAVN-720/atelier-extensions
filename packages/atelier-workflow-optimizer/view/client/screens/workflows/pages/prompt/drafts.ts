type Bridge = { getDrafts(): Promise<Record<string,string>>; setDrafts(value: Record<string,string|null>): Promise<void>; onDrafts(fn:(value:Record<string,string>)=>void):()=>void; draftWindow():Promise<{id:string;alive:string[]}>; takeDrafts(prefix:string):Promise<Record<string,string>> }
const bridge = (globalThis as unknown as { atelierView: Bridge }).atelierView
let values: Record<string,string> = {}, owner = '', pending: Record<string,string|null> = {}, chain = Promise.resolve()
const publish = (error: unknown) => dispatchEvent(new CustomEvent('draft-error', {detail:error instanceof Error ? error.message : String(error)}))
let observed = 0
function merge(next:Record<string,string>) { values = {...next}; for (const [key,item] of Object.entries(pending)) if(item===null)delete values[key];else values[key]=item }
export async function initializeDrafts() {
  bridge.onDrafts(next => { observed++; merge(next) })
  const before=observed, initial=await bridge.getDrafts()
  if(observed===before)merge(initial)
  owner=(await bridge.draftWindow()).id
}
export const drafts = { getItem:(key:string)=>values[key]??null, keys:()=>Object.keys(values), setItem(key:string,value:string){ values[key]=value; pending[key]=value; void flushDrafts().catch(publish) }, removeItem(key:string){ delete values[key]; pending[key]=null; void flushDrafts().catch(publish) } }
export function flushDrafts():Promise<void> { const send = async () => { const batch={...pending}; if(!Object.keys(batch).length)return; try { await bridge.setDrafts(batch) } catch(error) { publish(error); throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), {definitive:false}) } for(const [key,item] of Object.entries(batch))if(pending[key]===item)delete pending[key] }; chain=chain.catch(()=>{}).then(send); return chain }
export const draftOwner=()=>owner
export const aliveOwners=async()=>new Set((await bridge.draftWindow()).alive)
export async function takeDrafts(prefix:string) { await flushDrafts(); const found=await bridge.takeDrafts(prefix); const before=observed, next=await bridge.getDrafts(); if(observed===before)merge(next); return found }
