import React from 'react'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './index'

afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals()})
it('keeps task controls through failures and refreshes in place', async () => {
  vi.stubGlobal('React', React)
  vi.useFakeTimers()
  const task = { gid:'101',name:'Prepare report',assignee:{gid:'1',name:'Aster'},sprints:['1','2'],start:null,due:null,cost:2,estimate:null,section:'',completed:false,url:'https://app.asana.com/0/2/101',team:'Design' }
  const data = { tasks:[task],sprints:[{gid:'1',name:'Sprint 1',start:'2026-01-01',end:'2026-01-14'},{gid:'2',name:'Sprint 2',start:'2026-01-15',end:'2026-01-28'}] }
  const call=vi.fn().mockResolvedValueOnce(data).mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error()).mockResolvedValue(data)
  const emit=vi.fn()
  await act(async()=>{render(<App host={{call,emit,onState:cb=>{cb({active:true,params:{}});return ()=>{}}}}/>)})
  const button=screen.getByRole('button',{name:/Prepare report/})
  expect(screen.getAllByText(/1 件 · Cost 2/)).toHaveLength(1)
  await act(()=>vi.advanceTimersByTimeAsync(300000))
  expect(screen.queryByRole('status')).toBeNull()
  await act(()=>vi.advanceTimersByTimeAsync(30000))
  expect(screen.getByRole('status').textContent).toContain('上次')
  fireEvent.click(button)
  expect(emit).toHaveBeenCalledWith('openAsana',task.url)
  await act(()=>vi.advanceTimersByTimeAsync(30000))
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('button',{name:/Prepare report/})).toBe(button)
  fireEvent.click(screen.getByText('全部收合'))
  expect(screen.queryByRole('button',{name:/Prepare report/})).toBeNull()
})
it('counts out-of-window deadlines in the assigned sprint and opens large teams in summary', async () => {
  vi.stubGlobal('React', React)
  const tasks = Array.from({length:5}, (_,i) => ({
    gid:String(i), name:'Write notes', assignee:{gid:String(i),name:'Person '+i}, sprints:['7'],
    start:null, due:'2026-03-15', cost:3, estimate:null, section:'', completed:false, url:'', team:'Web'
  }))
  const call=vi.fn().mockResolvedValue({ tasks, sprints:[{gid:'7',name:'Sprint 7',start:'2026-01-01',end:'2026-01-14'}] })
  await act(async()=>{render(<App host={{call,emit:vi.fn(),onState:cb=>{cb({active:true,params:{}});return ()=>{}}}}/>)})
  expect(screen.getAllByText('1 件 · Cost 3')).toHaveLength(5)
  expect(screen.queryByText('Write notes')).toBeNull()
  fireEvent.click(screen.getByText('Person 1'))
  expect(screen.getByText('到期 3/15')).toBeTruthy()
  expect(screen.getByRole('button',{name:/2026-03-15 截止/})).toBeTruthy()
})
it('separates review, development and potential work without counting parent or review estimates', async () => {
  vi.stubGlobal('React', React)
  const tasks = ['Developing','In Review','Ready for Review','Bugs','Estimation','Pending','Merged','Ready for QA','Developing','Developing','User Story'].map((section,i)=>({
    gid:String(i), name:'Item '+i, section, assignee:{gid:'1',name:'Aster'}, sprints:['7'],
    parentGid:i===0?'9':null, start:null, due:null, cost:2, estimate:null, completed:i===8, url:'', team:'Web'
  }))
  const call=vi.fn().mockResolvedValue({tasks,sprints:[{gid:'7',name:'Sprint 7',start:'2026-01-01',end:'2026-01-14'}]})
  await act(async()=>{render(<App host={{call,emit:vi.fn(),onState:cb=>{cb({active:true,params:{}});return ()=>{}}}}/>)})
  const change=(value:string)=>fireEvent.change(screen.getByLabelText('工程投入'),{target:{value}})
  change('engineering')
  expect(screen.getByText('3 件 · 審查 2 · Cost 2')).toBeTruthy()
  change('review')
  expect(screen.getByText('2 件 · 審查 2')).toBeTruthy()
  change('dev')
  expect(screen.getByText('1 件 · Cost 2')).toBeTruthy()
  change('potential')
  expect(screen.getByText('2 件 · Cost 4')).toBeTruthy()
  change('')
  expect(screen.getByText('10 件 · Cost 20')).toBeTruthy()
})
it('keeps the timeline filter, shows gaps and records an explicit zero for the selected month',async()=>{
  vi.stubGlobal('React',React)
  const report={today:'2026-12-14',title:'Monthly',metrics:[{id:'checks',name:'Checks',target:1,unit:'件',integer:true}],values:{},points:[],billing:[]}
  const call=vi.fn(async(path:string,input?:any)=>{
    if(path.endsWith('.monthly'))return report
    if(path.endsWith('.record'))return report.values={[input.month]:{checks:input.changes[0].value}}
    return {tasks:[],sprints:[]}
  })
  await act(async()=>{render(<App host={{call:call as any,emit:vi.fn(),onState:cb=>{cb({active:true,params:{}});return ()=>{}}}}/>)})
  fireEvent.change(screen.getByLabelText('工程投入'),{target:{value:'dev'}})
  fireEvent.click(screen.getByText('每月 KPI'))
  expect(await screen.findByText('尚無實績')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('檢視月份'),{target:{value:'2026-11'}})
  fireEvent.click(screen.getByText('記錄實績'))
  fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'0'}})
  fireEvent.click(screen.getByText('儲存'))
  expect(await screen.findByText('0件')).toBeTruthy()
  expect(call).toHaveBeenCalledWith('atelier-team-timeline.record',{month:'2026-11',changes:[{id:'checks',value:0,previous:null}]})
  fireEvent.click(screen.getByText('團隊時間軸'))
  expect((screen.getByLabelText('工程投入') as HTMLSelectElement).value).toBe('dev')
})
