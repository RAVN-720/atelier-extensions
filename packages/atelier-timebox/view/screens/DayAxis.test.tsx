import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { DayPlan } from '../../src/shared/contracts/timebox'
import { createTimeboxMock } from '../client/timebox-mock'
import { DayAxis } from './DayAxis'

afterEach(cleanup)

async function samplePlan(): Promise<DayPlan> {
  const mock = createTimeboxMock({ scenario: 'focus', realNow: () => 0 })
  return await mock.call('timebox.day', { date: '2026-11-09' }) as DayPlan
}
const hourLabels = (axis: HTMLElement) => [...axis.querySelectorAll('.tb-hour span')].map(label => label.textContent)

it('phone default: the axis spans the working day, labelled 09:00…, with no whole-day range or columns', async () => {
  const plan = await samplePlan()
  render(<DayAxis plan={plan} minute={null} at={0} variant="clock"/>)
  const axis = screen.getByRole('list', { name: '今天的行程' })
  expect(hourLabels(axis)).toEqual(['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'])
  expect(axis.dataset.range).toBeUndefined()
  expect(axis.style.getPropertyValue('--tb-axis-height')).toBe(`${18 * 60 + 30 - 9 * 60}px`)
  expect(axis.querySelector('[data-cols]')).toBeNull()
})
