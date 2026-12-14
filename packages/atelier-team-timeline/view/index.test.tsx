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
