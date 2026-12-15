import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { timeboxTestClient, timeboxTestView } from '../test/timebox-client'
import { TimeboxPanel } from '../TimeboxPanel'

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
})
afterEach(cleanup)

async function openRules() {
  const t = timeboxTestClient('focus')
  render(<StrictMode><TimeboxPanel view={timeboxTestView(t, { mode: 'desktop' })}/></StrictMode>)
  await screen.findByRole('dialog', { name: /^11 月 9 日的行事曆/ })
  fireEvent.click(screen.getByRole('button', { name: '排程規則' }))
  const view = await screen.findByRole('dialog', { name: '排程規則' })
  const list = await screen.findByRole('list', { name: '規則' })
  return { ...t, view, list }
}
const rows = () => within(screen.getByRole('list', { name: '規則' })).getAllByRole('listitem')
const sentence = () => screen.getByRole('textbox', { name: '規則' })

it('the 排程規則 button opens the rules; each says whether planning follows it; back and Esc return to the day', async () => {
  const { view } = await openRules()
  expect(rows().map(row => row.textContent)).toEqual([expect.stringContaining('照做中Shop 只排在週一到週五')])
  fireEvent.keyDown(view, { key: 'Escape' })
  await screen.findByRole('dialog', { name: /^11 月 9 日的行事曆/ })
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '排程規則' })))
})

it('a new rule with projects and days is saved as the user\'s and followed; one without a project is kept as a note', async () => {
  const t = await openRules()
  fireEvent.click(screen.getByRole('button', { name: '新增規則' }))
  fireEvent.change(sentence(), { target: { value: '週末做 Trip' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Trip' }))
  // 週一到週五 start chosen.
  for (const day of ['週一', '週二', '週三', '週四', '週五', '週六', '週日']) fireEvent.click(screen.getByRole('button', { name: day }))
  expect(screen.getByText('Trip 只排在週六、日')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await waitFor(() => expect(rows()).toHaveLength(2))
  await waitFor(() => expect(screen.queryByRole('form', { name: '新增規則' })).toBeNull())
  expect(t.called('timebox.saveScheduleRule')[0].input).toEqual({ text: '週末做 Trip', effect: { kind: 'projectDays', projectIds: ['trip'], weekdays: [6, 0] }, author: 'user' })
  // Planning reads again under the new rule.
  expect(rows()[1].textContent).toContain('照做中Trip 只排在週六、日')

  fireEvent.click(screen.getByRole('button', { name: '新增規則' }))
  fireEvent.change(sentence(), { target: { value: '想多試新東西' } })
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await waitFor(() => expect(rows()).toHaveLength(3))
  expect(rows()[2].textContent).toContain('只記錄排程還不會照做')
})

it('refuses a rule with no days before sending, and edits and deletes a rule in place', async () => {
  const t = await openRules()
  expect(screen.queryByRole('button', { name: /^編輯/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^專案與日期/ }))
  for (const day of ['週一', '週二', '週三', '週四', '週五']) fireEvent.click(screen.getByRole('button', { name: day }))
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  expect(screen.getByRole('alert').textContent).toBe('要選至少一天。')
  expect(t.called('timebox.saveScheduleRule')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: '週二' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '專案與日期' })).toBeNull())
  expect(rows()[0].textContent).toContain('照做中Shop 只排在週二')
  expect(t.called('timebox.saveScheduleRule')[0].input).toMatchObject({ id: 'rule-shop-weekdays', author: 'user' })

  fireEvent.click(screen.getByRole('button', { name: /^刪除「/ }))
  fireEvent.click(screen.getByRole('button', { name: '確定刪除' }))
  await screen.findByText('還沒有規則。')
  expect(t.called('timebox.removeScheduleRule')[0].input).toEqual({ id: 'rule-shop-weekdays' })
})

it('edits the sentence in place while keeping its schedule, with Escape scoped to the input', async () => {
  const t = await openRules()
  const input = screen.getByRole('textbox', { name: '排程規則名稱' }) as HTMLInputElement
  const original = input.value
  input.focus()
  fireEvent.change(input, { target: { value: '暫存' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input.value).toBe(original)
  expect(t.called('timebox.saveScheduleRule')).toHaveLength(0)
  input.focus()
  fireEvent.change(input, { target: { value: '工作日處理 Shop' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(input.value).toBe('工作日處理 Shop'))
  expect(t.called('timebox.saveScheduleRule')[0].input).toMatchObject({ id: 'rule-shop-weekdays', text: input.value, effect: { weekdays: [1, 2, 3, 4, 5] } })
  expect(t.called('timebox.saveScheduleRule')).toHaveLength(1)
})
