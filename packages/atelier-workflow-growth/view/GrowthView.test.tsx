// @vitest-environment jsdom
import '../../../view-ui/test-setup'
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react'
import { afterEach,expect,it,vi } from 'vitest'
import { GrowthView,pendingIntent } from './GrowthView'
import type { GrowthBridge,ViewState } from './context'
import type { WorkflowGrowthDetail } from '@atelier-shared/workflow-growth'
afterEach(cleanup)
const prefix='atelier.workflow-optimization.pending.v1/connection/'
function deferred<T>(){let resolve!:(value:T)=>void;return {promise:new Promise<T>(r=>{resolve=r}),resolve}}
const detail=(id:string,score:number):WorkflowGrowthDetail=>({available:true,workflowId:id,progress:{score,samples:1},stages:[],evaluations:[],tasks:[]})
function setup(mode='summary'){
 let state!:(value:ViewState)=>void,changed!:(value:Record<string,string>)=>void,drafts:Record<string,string>={}
 const call=vi.fn(async(path:string,input?:any)=>path==='workflow.skillSummaries'?{authority:'authority',skills:[{workflow:{id:'a',name:'A'}}]}:path==='workflow.growth'?detail(input.id,70):null)
 const save=vi.fn(async(value:Record<string,string|null>)=>{for(const[k,v]of Object.entries(value))if(v===null)delete drafts[k];else drafts[k]=v;changed?.({...drafts})})
 const bridge:GrowthBridge={call,onState:fn=>{state=fn;return()=>{}},onDrafts:fn=>{changed=fn;return()=>{}},getDrafts:async()=>({...drafts}),setDrafts:save,emit:vi.fn()}
 const rendered=render(<GrowthView view={bridge}/> )
 const update=(id='a',active=true)=>act(()=>state({active,params:{mode,workflowId:id,nodeId:mode==='stage'?'step':'',pendingPrefix:prefix}}))
 update();return {call,save,bridge,update,rendered,drafts:()=>drafts}
}
it('retires old detail reads when selecting another workflow',async()=>{
 const old=deferred<WorkflowGrowthDetail>(),next=deferred<WorkflowGrowthDetail>(),s=setup()
 s.call.mockImplementation(async(path,input)=>path==='workflow.skillSummaries'?{authority:'authority',skills:[]}:input.id==='a'?old.promise:next.promise)
 s.update('a',false);s.update('a');s.update('b')
 await act(async()=>old.resolve(detail('a',40)));expect(screen.queryByText('40 / 100')).toBeNull()
 await act(async()=>next.resolve(detail('b',90)));expect(await screen.findByText('90 / 100')).toBeTruthy()
})
it.each([false,true])('persists before dispatch and preserves receipt identity after unknown result (storage failure %s)',async(fails)=>{
 const s=setup('dialog')
 await screen.findByRole('textbox',{name:'改善目標'})
 fireEvent.change(screen.getByRole('textbox',{name:'改善目標'}),{target:{value:'Less rework'}})
 s.update('a',false);s.update('a')
 expect((screen.getByRole('textbox',{name:'改善目標'}) as HTMLTextAreaElement).value).toBe('Less rework')
 if(fails)s.save.mockRejectedValue(Error('storage full'))
 const click=screen.getByRole('button',{name:'建立優化任務'});fireEvent.click(click);fireEvent.click(click)
 await waitFor(()=>expect(s.save).toHaveBeenCalledTimes(1))
 if(fails){await screen.findByRole('alert');expect(s.call.mock.calls.filter(([p])=>p==='workflow.optimize')).toHaveLength(0);return}
 await waitFor(()=>expect(s.call.mock.calls.filter(([p])=>p==='workflow.optimize')).toHaveLength(1))
 const intent=pendingIntent(s.drafts(),prefix)!;expect(intent.goal).toBe('Less rework')
 fireEvent.click(await screen.findByRole('button',{name:'確認原請求結果'}))
 await waitFor(()=>expect(s.call).toHaveBeenCalledWith('workflow.optimizationReceipt',{requestId:intent.requestId,authority:intent.authority}))
})
it('rejects mismatched persisted key and keeps the original bytes',()=>{
 const saved={requestId:'original',authority:'host',workflowId:'a',goal:'goal'},drafts={[prefix+'different']:JSON.stringify(saved)}
 expect(()=>pendingIntent(drafts,prefix)).toThrow();expect(drafts[prefix+'different']).toBe(JSON.stringify(saved))
})

it('updates the intervention budget from a badge and rejects fractional counts', async () => {
  const view = setup('stage')
  const original = view.call.getMockImplementation()!
  view.call.mockImplementation(async (path, input) => path === 'workflow.growth'
    ? { ...detail(input.id, 70), stages: [{ nodeId: 'step', budget: 3, score: 70, samples: 1 }] }
    : original(path, input))
  view.update('a', false)
  view.update('a')
  const badge = await screen.findByRole('button', { name: /每次步驟的介入預算/ })
  expect(badge.textContent).toContain('3 次')
  expect(screen.queryByRole('textbox')).toBeNull()
  const enter = (value: string) => {
    fireEvent.click(badge)
    const field = screen.getByRole('textbox', { name: '每次步驟的介入預算' })
    fireEvent.change(field, { target: { value } })
    fireEvent.keyDown(field, { key: 'Enter' })
  }
  enter('2.5')
  expect(screen.getByRole('alert').textContent).toContain('整數')
  expect(view.call.mock.calls.some(([path]) => path === 'workflow.attentionBudget')).toBe(false)
  enter('4')
  await waitFor(() => expect(view.call).toHaveBeenCalledWith('workflow.attentionBudget', { nodeId: 'step', budget: 4 }))
})
