import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { timeboxTestClient, timeboxTestView } from '../test/timebox-client'
import { TimeboxPanel } from '../TimeboxPanel'

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const PERSONAL = 'sam@example.com', WORK = 'sam@work.example.com'

async function openPanel(prepare?: (t: ReturnType<typeof timeboxTestClient>) => void) {
  const t = timeboxTestClient('focus')
  prepare?.(t)
  const emit = vi.fn()
  render(<StrictMode><TimeboxPanel view={timeboxTestView(t, { mode: 'desktop' }, emit)}/></StrictMode>)
  await screen.findByRole('dialog', { name: /^11 月 9 日的行事曆/ })
  return { ...t, emit }
}
async function openCalendars(prepare?: (t: ReturnType<typeof timeboxTestClient>) => void) {
  const t = await openPanel(prepare)
  fireEvent.click(screen.getByRole('button', { name: '日曆來源' }))
  const view = await screen.findByRole('dialog', { name: '日曆來源' })
  return { ...t, view }
}
const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name.replace(/[.]/g, '\\.')) }) as HTMLInputElement
const selectInputs = (t: ReturnType<typeof timeboxTestClient>) => t.called('timebox.selectCalendars').map(call => (call.input as { calendarIds: string[] }).calendarIds)

/** Holds every later call to `path` until released. */
function hold(t: ReturnType<typeof timeboxTestClient>, path: string) {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const call = t.client.call.bind(t.client)
  t.client.call = (async (p: string, input?: unknown, requestId?: string) => {
    if (p === path) await gate
    return call(p, input, requestId)
  }) as typeof t.client.call
  return { release }
}

it('the 日曆來源 button opens the 日曆 view; the back arrow and Esc return to the day', async () => {
  await openCalendars()
  expect(screen.getByRole('heading', { name: '日曆' })).toBeTruthy()
  expect(await screen.findByText('會議從勾選的日曆讀取')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '回到行事曆' }))
  await screen.findByRole('dialog', { name: /^11 月 9 日的行事曆/ })
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '日曆來源' })))

  fireEvent.click(screen.getByRole('button', { name: '日曆來源' }))
  const view = await screen.findByRole('dialog', { name: '日曆來源' })
  fireEvent.keyDown(view, { key: 'Escape' })
  await screen.findByRole('dialog', { name: /^11 月 9 日的行事曆/ })
})

it('checking a calendar saves the full id list at once, keeps the list readable while it saves, and reads the days again', async () => {
  const t = await openCalendars()
  await screen.findByRole('list', { name: 'Google 日曆' })
  const dayReads = t.called('timebox.dayView').length
  const gate = hold(t, 'timebox.selectCalendars')
  fireEvent.click(box(WORK))
  expect(box(WORK).checked).toBe(true)
  // Pending: nothing is greyed out or hidden.
  expect(screen.getByRole('list', { name: 'Google 日曆' }).getAttribute('aria-busy')).toBeNull()
  expect(box(PERSONAL).disabled).toBe(false)
  gate.release()
  await waitFor(() => expect(selectInputs(t)).toEqual([[PERSONAL, WORK]]))
  await waitFor(() => expect(t.called('timebox.dayView').length).toBeGreaterThan(dayReads))
  expect(box(WORK).checked).toBe(true)

  fireEvent.click(box(PERSONAL))
  await waitFor(() => expect(selectInputs(t)).toEqual([[PERSONAL, WORK], [WORK]]))
  expect(box(PERSONAL).checked).toBe(false)
})

it('a refused save puts that row back and says why', async () => {
  const t = await openCalendars()
  await screen.findByRole('list', { name: 'Google 日曆' })
  t.fail('timebox.selectCalendars', '主機沒有回應')
  fireEvent.click(box('台灣的節慶假日'))
  expect((await screen.findByRole('alert')).textContent).toBe('沒有存到：主機沒有回應')
  expect(box('台灣的節慶假日').checked).toBe(false)
  expect(box(PERSONAL).checked).toBe(true)
  expect(selectInputs(t)).toEqual([[PERSONAL, 'zh-tw.taiwan#holiday@group.v.calendar.google.com']])
})

it('shows the missing Google Calendar extension without an authorization action', async () => {
  await openCalendars(t => {
    const call = t.mock.call.bind(t.mock)
    t.mock.call = async (path, input) => path === 'timebox.calendarSources'
      ? { google: 'not_configured', googleExtensionInstalled: false, error: null, calendars: [] }
      : call(path, input)
  })
  expect(await screen.findByText('這台主機未安裝 Google 日曆擴充套件。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '在瀏覽器打開授權頁' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: '貼上瀏覽器停住的網址' })).toBeNull()
})

it('a lapsed grant shows the two steps; the pasted address connects and the list follows', async () => {
  const t = await openCalendars(t => t.mock.setGoogle('needs_reauth'))
  expect(await screen.findByText(/Google 授權已過期/)).toBeTruthy()
  expect(screen.queryByRole('checkbox')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '在瀏覽器打開授權頁' }))
  await waitFor(() => expect(t.emit).toHaveBeenCalledTimes(1))
  expect(t.emit).toHaveBeenCalledWith('openExternal', expect.stringMatching(/^https:\/\/accounts\.google\.com\//))
  fireEvent.click(screen.getByRole('button', { name: '瀏覽器沒有打開的話，按這裡' }))
  expect(t.emit).toHaveBeenCalledTimes(2)

  const field = screen.getByRole('textbox', { name: '貼上瀏覽器停住的網址' })
  const address = 'http://127.0.0.1:8765/?state=abc&code=4%2F0Ab&scope=calendar'
  fireEvent.change(field, { target: { value: `  ${address} ` } })
  fireEvent.click(screen.getByRole('button', { name: '連線' }))
  await screen.findByRole('list', { name: 'Google 日曆' })
  expect(t.called('timebox.googleAuthFinish').map(call => call.input)).toEqual([{ address }])
  expect(box(PERSONAL).checked).toBe(true)
})

it('a refused address keeps the steps and shows the reason', async () => {
  await openCalendars(t => t.mock.setGoogle('disconnected'))
  expect(await screen.findByText('還沒連上 Google 日曆。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '在瀏覽器打開授權頁' }))
  await screen.findByRole('button', { name: '瀏覽器沒有打開的話，按這裡' })
  fireEvent.change(screen.getByRole('textbox', { name: '貼上瀏覽器停住的網址' }), { target: { value: 'http://127.0.0.1:8765/' } })
  fireEvent.click(screen.getByRole('button', { name: '連線' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/授權碼/)
  expect(screen.getByRole('button', { name: '在瀏覽器打開授權頁' })).toBeTruthy()
})
