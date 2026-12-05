/** In-memory host port fixture for moved editor source tests. No opaque-origin storage in production. */
import { expect, vi } from 'vitest'
import * as matchers from '@testing-library/jest-dom/matchers'
// The core setup extends its own Vitest instance; extend this workspace's too.
expect.extend(matchers)
vi.mock('../view/client/screens/workflows/pages/prompt/drafts',()=>{
 // thisWindow() asks once per window; after forgetPromptStores the next window is a restarted app with a new id.
 let owner=''
 return {initializeDrafts:async()=>{},flushDrafts:async()=>{},draftOwner:()=>owner=crypto.randomUUID(),aliveOwners:async()=>new Set([owner]),
 drafts:{getItem:(key:string)=>localStorage.getItem(key),setItem:(key:string,value:string)=>localStorage.setItem(key,value),removeItem:(key:string)=>localStorage.removeItem(key),keys:()=>Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)!)},
 takeDrafts:async(prefix:string)=>{const found:Record<string,string>={};for(const key of Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)!)){if(!key.startsWith(prefix))continue;const [old,part,id]=key.slice(prefix.length).split('/');if(old==='text'||old===owner||!id)continue;const next=prefix+owner+'/'+part+'/'+id;found[next]=localStorage.getItem(key)!;localStorage.setItem(next,found[next]);localStorage.removeItem(key)}return found}}
})
