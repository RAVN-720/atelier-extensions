import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RoutineScenario } from '../test/routine/routine-mock'
import { timeboxTestClient, timeboxTestView } from '../test/timebox-client'
import { TimeboxPanel } from '../TimeboxPanel'

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function openPanel(routines: RoutineScenario) {
  const t = timeboxTestClient('focus', undefined, { routines })
  const emit = vi.fn()
  render(<StrictMode><TimeboxPanel view={timeboxTestView(t, { mode: 'desktop', routines: 'true' }, emit)}/></StrictMode>)
  const panel = await screen.findByRole('dialog', { name: /^11 月 9 日的行事曆/ })
  await within(panel).findByText('上午9點')
  return { ...t, panel, emit }
}

it('day panel: the routine block shows its progress and the 進行中 card is pinned on top', async () => {
  const { panel, emit } = await openPanel('progress')
  const card = await within(panel).findByRole('region', { name: '進行中的例行：晨間例行' })
  expect(within(card).getByText('進行中 · 07:30 開始')).toBeTruthy()
  expect(within(card).getByLabelText('完成 2 步，共 4 步').textContent).toBe('2 / 4')
  expect(within(card).getByText('下一步：主課表 8 分')).toBeTruthy()
  const block = within(panel).getByRole('button', { name: '晨間例行，07:30 到 07:45，完成 2 步，共 4 步' })
  expect(block.closest('.tb-block')?.getAttribute('data-kind')).toBe('routine')
  expect([...block.querySelectorAll('.tb-pips i')].map(pip => pip.getAttribute('data-state'))).toEqual(['done', 'done', 'current', 'todo'])
  // The card's order: pinned above the calendar.
  expect(card.compareDocumentPosition(within(panel).getByRole('list', { name: '今天的行程' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  fireEvent.click(block)
  const target = { routineId: 'routine-wake', date: '2026-11-09', today: true, at: expect.any(Number) }
  expect(emit).toHaveBeenLastCalledWith('openRoutine', target)
  fireEvent.click(within(card).getByRole('button', { name: '繼續' }))
  expect(emit).toHaveBeenNthCalledWith(2, 'openRoutine', target)
})
