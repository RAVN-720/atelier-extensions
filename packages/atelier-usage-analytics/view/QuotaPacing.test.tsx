import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QuotaPacing } from './QuotaPacing'
import type { ViewBridge } from '../../../view-ui/bridge'
import type { QuotaPacing as Pacing, QuotaPacingInput } from '@atelier-shared/contracts/system'
import { accounts } from './test-fixtures'
afterEach(cleanup)

async function chooseAccount(name: string) {
  fireEvent.click(screen.getByRole('button', { name: /節奏帳號/ }))
  fireEvent.click(await screen.findByRole('option', { name }))
}

const HOUR = 3_600_000, END = Date.UTC(2026, 10, 12, 13)
const testView = (call: ViewBridge['call']): ViewBridge => ({ call, onState: () => () => {}, emit: vi.fn() })
// The 11-12 shape: 2%/h for most of the day, 10%/h for the last four hours, alarm from five hours ago.
function pacing(input: QuotaPacingInput = {}, empty = false): Pacing {
  const count = (input.days ?? 7) * 24
  const hours = Array.from({ length: count }, (_, index) => {
    const fromEnd = count - index, burn = fromEnd <= 4 ? 10 : 2
    return empty
      ? { at: END - fromEnd * HOUR, usedPercent: null, burnPercent: null, sustainablePercent: null, tasks: 0, points: 0, tokens: 0, tokensPerPoint: null }
      : { at: END - fromEnd * HOUR, usedPercent: 50, burnPercent: index === 0 ? 0.5 : burn, sustainablePercent: 0.4, tasks: fromEnd <= 4 ? 12 : 5, points: fromEnd <= 4 ? 36 : 15, tokens: fromEnd <= 4 ? 540_000 : 120_000, tokensPerPoint: fromEnd <= 4 ? 800_000 : 300_000 }
  })
  return { rangeStart: END - count * HOUR, rangeEnd: END, account: input.account ?? 'codex2', cap: 95, hours, alarmSince: empty ? null : END - 5 * HOUR }
}
function setup(read = (input?: QuotaPacingInput) => pacing(input)) {
  const call = vi.fn(async (_path: string, input?: unknown) => read(input as QuotaPacingInput))
  render(<QuotaPacing view={testView(call)} active list={accounts} listError={null}/>)
  return { call }
}
const panelValue = (title: string) => screen.getAllByText(title).find(element => element.closest('.quota-pacing-title'))?.nextElementSibling?.textContent

it('shows the latest hour against the sustainable rate, the brake, and the hour under the pointer', async () => {
  const { call } = setup()
  expect(await screen.findByText(/起消耗過快，新的自動工作暫停中/)).toHaveAttribute('role', 'status')
  expect(call).toHaveBeenCalledWith('system.quotaPacing', { days: 1, account: 'codex2' })
  expect(panelValue('每小時用掉額度')).toBe('10%／時')
  expect(panelValue('進行中任務')).toBe('12')
  expect(panelValue('進行中點數')).toBe('36')
  expect(panelValue('每小時任務 token')).toBe('540K')
  expect(screen.getByText(/虛線：可持續速度 0\.40%／時/)).toBeInTheDocument()
  expect(within(screen.getByRole('table', { name: '每小時額度節奏' })).getAllByRole('row')).toHaveLength(25)

  const graph = () => [...document.querySelectorAll('.quota-pacing-svg')].map(svg => svg.getAttribute('data-series'))
  expect(graph()).toEqual(['burn'])
  fireEvent.click(screen.getByRole('button', { name: /進行中任務/ }))
  expect(graph()).toEqual(['tasks'])
  fireEvent.click(screen.getByRole('button', { name: '比較全部' }))
  expect(graph()).toEqual(['burn', 'tasks', 'points', 'tokens'])
  // The first hour, read from any of the four charts.
  const charts = document.querySelectorAll('.quota-pacing-svg')
  // jsdom has no PointerEvent; a MouseEvent carries clientX under the same event name.
  act(() => { charts[2].dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 0 })) })
  expect(panelValue('每小時用掉額度')).toBe('0.50%／時')
  expect(panelValue('進行中任務')).toBe('5')
  // A finger lifting also fires a leave (React reads it from pointerout); the tapped hour stays.
  const lift = new MouseEvent('pointerout', { bubbles: true, relatedTarget: null }); Object.defineProperty(lift, 'pointerType', { value: 'touch' })
  act(() => { charts[2].dispatchEvent(lift) })
  expect(panelValue('進行中任務')).toBe('5')
  fireEvent.pointerLeave(charts[2])
  expect(panelValue('每小時用掉額度')).toBe('10%／時')

  fireEvent.click(screen.getByRole('button', { name: '比較全部' }))
  expect(graph()).toEqual(['tasks'])
  fireEvent.click(screen.getByRole('button', { name: '7 天' }))
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('system.quotaPacing', { days: 7, account: 'codex2' }))
  await waitFor(() => expect(within(screen.getByRole('table', { name: '每小時額度節奏' })).getAllByRole('row')).toHaveLength(169))
})

it('keeps the account it opened with when routing moves on, and the chart while another one is read', async () => {
  const list = accounts
  let inUse = 'codex2', answer: ((value: Pacing) => void) | null = null
  const accountList = () => ({ accounts: list.accounts.map(row => ({ ...row, inUse: row.id === inUse })) })
  const call = vi.fn((_path: string, input?: unknown) => (input as QuotaPacingInput).account === 'claude'
    ? new Promise<Pacing>(resolve => { answer = resolve }) : Promise.resolve(pacing(input as QuotaPacingInput)))
  const view = testView(call)
  const { rerender } = render(<QuotaPacing view={view} active list={accountList()} listError={null}/>)
  await screen.findByRole('table', { name: '每小時額度節奏' })
  const read = () => call.mock.calls.filter(([path]) => path === 'system.quotaPacing').map(([, input]) => (input as QuotaPacingInput).account)
  expect(read()).toEqual(['codex2'])
  inUse = 'codex1'
  rerender(<QuotaPacing view={view} active list={accountList()} listError={null}/>)
  expect(read()).toEqual(['codex2'])
  await chooseAccount('Claude 1')
  await waitFor(() => expect(answer).not.toBeNull())
  expect(screen.getByRole('table', { name: '每小時額度節奏' })).toBeInTheDocument()
  expect(screen.queryByRole('status', { name: '額度消耗節奏' })).toBeNull()
  await act(async () => answer!(pacing({ account: 'claude' }, true)))
  expect(await screen.findByText(/沒有 Claude.* 的額度紀錄/)).toBeInTheDocument()
})

it.each(['account', 'range'])('shows the failure of the chosen %s, and nobody else\'s numbers under it', async what => {
  const list = accounts
  const call = vi.fn((_path: string, input?: unknown) => (input as QuotaPacingInput).account === 'claude' || (input as QuotaPacingInput).days === 7 ? Promise.reject(new Error('讀取失敗')) : Promise.resolve(pacing(input as QuotaPacingInput)))
  render(<QuotaPacing view={testView(call)} active list={list} listError={null}/>)
  await screen.findByRole('table', { name: '每小時額度節奏' })
  if (what === 'range') fireEvent.click(screen.getByRole('button', { name: '7 天' }))
  else await chooseAccount('Claude 1')
  await act(async () => {})
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('table', { name: '每小時額度節奏' })).toBeNull()
})

it('returns to the confirmed account after another account could not be read', async () => {
  let reads = 0, answer!: (value: Pacing) => void
  const call = vi.fn((_path: string, input?: unknown) => {
    const { account } = input as QuotaPacingInput
    if (account === 'claude') return Promise.reject(new Error('讀取失敗'))
    return ++reads === 1 ? Promise.resolve(pacing(input as QuotaPacingInput)) : new Promise<Pacing>(resolve => { answer = resolve })
  })
  render(<QuotaPacing view={testView(call)} active list={accounts} listError={null}/>)
  await screen.findByRole('table', { name: '每小時額度節奏' })
  await chooseAccount('Claude 1')
  await act(async () => {})
  expect(screen.queryByRole('alert')).toBeNull()
  await chooseAccount('Codex Main')
  await waitFor(() => expect(answer).toBeTruthy())
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('table', { name: '每小時額度節奏' })).toBeInTheDocument()
  expect(screen.queryByRole('status', { name: '額度消耗節奏' })).toBeNull()
  await act(async () => answer(pacing()))
  expect(screen.getByRole('table', { name: '每小時額度節奏' })).toBeInTheDocument()
})

it.each([
  // A phone-width chart thins the seven day labels; a desktop-width chart keeps each day.
  { width: 250, labels: (count: number) => expect(count).toBeLessThan(7) },
  { width: 700, labels: (count: number) => expect(count).toBe(7) },
])('keeps the week\'s day labels apart at $width px', async ({ width, labels }) => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly report: ResizeObserverCallback) {}
    observe(target: Element) { this.report([{ target, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver) }
    disconnect() {}
  })
  try {
    const { call } = setup()
    fireEvent.click(await screen.findByRole('button', { name: '7 天' }))
    await waitFor(() => expect(call).toHaveBeenLastCalledWith('system.quotaPacing', { days: 7, account: 'codex2' }))
    await waitFor(() => expect(document.querySelector('.quota-pacing-tick')?.textContent).toMatch(/\d+\/\d+/))
    const ticks = [...document.querySelectorAll('.quota-pacing-tick')]
    labels(ticks.length)
    // Neighbouring day labels (about 35px wide) start at least a label's width apart.
    const xs = ticks.map(tick => Number(tick.getAttribute('x')))
    xs.slice(1).forEach((x, index) => expect(x - xs[index]).toBeGreaterThanOrEqual(40))
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps confirmed pacing when returning before the host responds', async () => {
  let pending = false
  const call = vi.fn((_path: string, input?: unknown) => pending ? new Promise<never>(() => {}) : Promise.resolve(pacing(input as QuotaPacingInput)))
  const view = testView(call)
  const first = render(<QuotaPacing view={view} active list={accounts} listError={null}/>)
  await screen.findByRole('table', { name: '每小時額度節奏' })
  first.unmount()
  pending = true
  render(<QuotaPacing view={view} active list={accounts} listError={null}/>)
  expect(screen.getByRole('table', { name: '每小時額度節奏' })).toBeInTheDocument()
})
