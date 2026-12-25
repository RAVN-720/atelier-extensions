import { setSustainedDelayScaleForTests } from '../../../../view-ui/useSustained'
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { timeboxTestClient, timeboxTestView } from '../test/timebox-client'
import type { TimeboxScenario } from '../client/timebox-mock'
import { TimeboxBadgeView } from './TimeboxBadgeView'

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
})
beforeEach(() => setSustainedDelayScaleForTests(0.01))
afterEach(() => { cleanup(); setSustainedDelayScaleForTests(1) })

function mount(scenario: TimeboxScenario, prepare?: (t: ReturnType<typeof timeboxTestClient>) => void) {
  const t = timeboxTestClient(scenario)
  prepare?.(t)
  const emit = vi.fn()
  render(<StrictMode><TimeboxBadgeView view={timeboxTestView(t, {}, emit)}/></StrictMode>)
  return { ...t, emit }
}

it('offers the calendar before the daemon answers and marks a lasting failure', async () => {
  const t = mount('focus', t => t.fail('timebox.now', 'fetch failed'))
  const button = screen.getByRole('button', { name: '今天的行事曆' })
  expect(screen.queryByRole('button', { name: /^專注中/ })).toBeNull()
  await waitFor(() => expect(button.textContent).toBe('連不上主機'))
  fireEvent.click(button)
  expect(t.emit).toHaveBeenCalledWith('calendar')
})

it('專注中: title, minutes left and the held fragments; a click opens today\'s calendar with 完成 / 還要多久 / 回報 beside it', async () => {
  const t = mount('focus')
  const pill = await screen.findByRole('button', { name: '專注中：設計時間盒 UI，剩 33 分，2 件零碎工作在等，打開今天的行事曆' })
  fireEvent.click(pill)
  const card = screen.getByRole('group', { name: '設計時間盒 UI，剩 33 分' })
  expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['完成', '還要多久', '回報'])
  expect(t.emit).toHaveBeenCalledWith('calendar')
  fireEvent.keyDown(card, { key: 'Escape' })
  const back = screen.getByRole('button', { name: /^專注中/ })
  await waitFor(() => expect(document.activeElement).toBe(back))
})

it('時間到 asks 完成 / 還要多久; 完成 closes the box', async () => {
  const t = mount('timeUp')
  const card = await screen.findByRole('group', { name: '設計時間盒 UI · 時間到' })
  fireEvent.click(within(card).getByRole('button', { name: '完成' }))
  await waitFor(() => expect(t.called('timebox.complete')).toHaveLength(1))
  expect(t.called('timebox.complete')[0].input).toEqual({ blockId: expect.any(String) })
})

it('超時 never advances on its own and offers 完成 / 還要多久', async () => {
  mount('overrun')
  const card = await screen.findByRole('group', { name: '設計時間盒 UI，超時 +8 分' })
  expect(card.dataset.tone).toBe('butter')
  expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['完成', '還要多久'])
})

it('還要多久 asks the calendar panel to build an unapplied proposal', async () => {
  const t = mount('timeUp')
  fireEvent.click(await screen.findByRole('button', { name: '還要多久' }))
  fireEvent.click(screen.getByRole('button', { name: '20 分' }))
  expect(t.emit).toHaveBeenCalledWith('replan', { kind: 'extend', blockId: expect.any(String), minutes: 20 })
  expect(t.called('timebox.extend')).toHaveLength(0)
  expect(t.called('timebox.applyReplan')).toHaveLength(0)
})

it('提早完成: the freed time is the user’s; 提前開始 and 清一件零碎 are offered, neither is forced', async () => {
  const t = mount('earlyDone')
  const card = await screen.findByRole('group', { name: '短片試拍 · 1/2 提早完成' })
  expect(card.textContent).toContain('短片試拍 1/2 · 提早 20 分完成')
  expect(card.textContent).toContain('空檔到 16:20。不選就是休息。')
  fireEvent.click(within(card).getByRole('button', { name: '提前開始 2/2' }))
  await waitFor(() => expect(t.called('timebox.startNext')).toHaveLength(1))
})

it('the unplanned badge opens the calendar panel', async () => {
  const t = mount('planning')
  fireEvent.click(await screen.findByRole('button', { name: '今天還沒排時間，打開今天的規劃' }))
  expect(t.emit).toHaveBeenCalledWith('calendar')
})
