import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { timeboxTestClient } from '../test/timebox-client'
import type { TimeboxScenario } from '../client/timebox-mock'
import { TimeboxToday } from './TimeboxToday'

beforeEach(() => Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }))
afterEach(cleanup)

function mount(scenario: TimeboxScenario) {
  const t = timeboxTestClient(scenario)
  const view = render(<StrictMode><TimeboxToday client={t.client}/></StrictMode>)
  return { ...t, view }
}
const axis = () => screen.getByRole('list', { name: '今天的行程' })

it('screen 1: plans the morning with capacity, due fragments and staleness, then places the day', async () => {
  const t = mount('planning')
  // First load is a skeleton, never loading words.
  expect(screen.getByRole('status', { name: '今天的時間' })).toBeTruthy()
  await screen.findByRole('heading', { name: '今天要做什麼' })
  expect(screen.getByText('已選 5 小時 55 分')).toBeTruthy()
  expect(screen.getByText('可用 5 小時 40 分')).toBeTruthy()
  expect(screen.getByText('「新曲混音」沒有連續 90 分的空檔，會移到明天。')).toBeTruthy()
  expect(screen.getByText('Atelier 還沒自動做過 · 切成 2 段')).toBeTruthy()
  expect(screen.getByRole('group', { name: '上午前' }).textContent).toContain('25 分')
  expect(screen.getByText('擱置 4 天').dataset.tone).toBe('strong')
  expect(screen.getByText('等你 2 天').dataset.tone).toBe('light')
  expect(screen.getByText('Atelier · 等你 5 小時')).toBeTruthy()

  fireEvent.click(screen.getByRole('checkbox', { name: /短片試拍/ }))
  expect(screen.getByText('已選 3 小時 55 分')).toBeTruthy()
  expect(screen.queryByText(/會移到明天/)).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '排進今天' }))
  await screen.findByRole('heading', { name: '今天' })
  const commit = t.called('timebox.commitPlan')
  expect(commit).toHaveLength(1)
  expect(commit[0].requestId).toBeTruthy()
  expect((commit[0].input as { focus: Array<{ selected: boolean }> }).focus.map(item => item.selected)).toEqual([true, false, true])
})

it('screen 2: today on one axis with the current box, held fragments, staleness and what moved to tomorrow', async () => {
  mount('focus')
  await screen.findByRole('heading', { name: '今天' })
  expect(screen.getByText('2 件專注工作 · 2 段零碎 · 1 件移到明天')).toBeTruthy()
  const current = within(axis()).getByText('設計時間盒 UI').closest('.tb-block') as HTMLElement
  expect(current.dataset.status).toBe('current')
  expect(within(current).getByText('剩 33 分')).toBeTruthy()
  expect(within(current).getByText('10:40–12:10 · 專注 · 2 件零碎在等')).toBeTruthy()
  expect(within(current).getByRole('img', { name: '已過 57 分，共 90 分' })).toBeTruthy()
  expect(within(axis()).getByText('擱置 4 天')).toBeTruthy()
  expect(within(axis()).getByText('空檔 1 小時')).toBeTruthy()
  expect(screen.getByText('新曲混音')).toBeTruthy()
  expect(screen.getByRole('button', { name: '回報延誤或插件事' })).toBeTruthy()
})

it('screen 6: after an early finish the freed gap is the user’s and nothing else moves', async () => {
  mount('earlyDone')
  await screen.findByText('短片試拍 1/2 提早 20 分完成，空出 30 分')
  expect(within(axis()).getByText('提早 20 分')).toBeTruthy()
  expect(within(axis()).getByText('空出 30 分 · 由你決定').closest('.tb-block')?.getAttribute('data-status')).toBe('freed')
  expect(within(axis()).getByText('16:20–17:20 · 沒有提前')).toBeTruthy()
  expect(within(axis()).getByText('10:40–12:50 · 延長 40 分後完成')).toBeTruthy()
})

it('screens 3 and 4: one sentence → a before/after → 套用 changes the plan', async () => {
  const t = mount('focus')
  fireEvent.click(await screen.findByRole('button', { name: '回報延誤或插件事' }))
  await screen.findByRole('heading', { name: '回報' })
  const rest = screen.getByText('今天剩下').parentElement!
  expect(within(rest).getByText('零碎 · 3 件')).toBeTruthy()
  expect(within(rest).getByText('17:30–18:30')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: '發生什麼事？' }), { target: { value: '設計還要 40 分' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回報' }))
  await screen.findByRole('heading', { name: '重排今天剩下的時間' })
  expect(screen.getByText('專注工作和會議不動。零碎工作挪到傍晚的空檔，仍在今天內。')).toBeTruthy()
  expect(screen.getByText('延長 40 分')).toBeTruthy()
  expect(screen.getByText('13:40–14:00 只剩 20 分，放不下')).toBeTruthy()
  const fixed = screen.getByText('不動').parentElement!
  expect(within(fixed).getByText('短片試拍 · 1/2')).toBeTruthy()
  // The plan's blocks were written to the calendar, so applying syncs there.
  expect(screen.getByText('套用後同步到 Google 行事曆')).toBeTruthy()
  // Nothing changed yet.
  expect(t.called('timebox.applyReplan')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await screen.findByRole('heading', { name: '今天' })
  expect(t.called('timebox.applyReplan')).toHaveLength(1)
  await waitFor(() => expect(within(axis()).getByText(/10:40–12:50/)).toBeTruthy())
})

it('keeps the confirmed timeline on screen while a refresh fails', async () => {
  const t = mount('focus')
  await screen.findByRole('heading', { name: '今天' })
  const blocks = () => [...axis().querySelectorAll('.tb-block')].map(block => block.outerHTML).join('')
  const before = blocks()
  t.fail('timebox.day'); t.fail('timebox.now')
  await act(async () => { t.change(); await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(t.calls.filter(call => call.path === 'timebox.day').length).toBeGreaterThan(1)
  expect(screen.getByRole('heading', { name: '今天' })).toBeTruthy()
  expect(blocks()).toBe(before)
  expect(screen.queryByRole('status', { name: '今天的時間' })).toBeNull()
})
