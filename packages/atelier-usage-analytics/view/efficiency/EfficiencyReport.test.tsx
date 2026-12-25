import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EfficiencyReport } from './EfficiencyReport'
import { efficiencyReportFixture } from './fixture'
import type { EfficiencyReport as Report } from './contracts'
import type { ViewBridge, ViewState } from '../../../../view-ui/bridge'
import { accounts } from '../test-fixtures'
afterEach(() => { cleanup(); vi.useRealTimers() })

function setup(call = vi.fn(async (_path: string, input?: unknown) => efficiencyReportFixture((input as { days?: 7 | 14 | 30 })?.days))) {
  const accountRead = vi.fn(async () => accounts)
  let setState: ((state: ViewState) => void) | undefined
  const view: ViewBridge = {
    call: (path, input) => path === 'providerAccount.list' ? accountRead() : call(path, input),
    onState(listener) {
      setState = listener
      listener({ active: true, params: {}, revision: 1 })
      return () => { setState = undefined }
    },
    emit: vi.fn()
  }
  render(<EfficiencyReport view={view}/>)
  return { call, accountRead, sync: (active: boolean, revision: number) => act(() => setState?.({ active, params: {}, revision })) }
}

const rowLabels = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0].textContent)

it('shows exact-token headlines, separate cache reads, model columns and coverage', async () => {
  const { call, accountRead } = setup()
  const summary = await screen.findByLabelText('交付摘要')
  expect(summary).toHaveTextContent('已交付27 件折算估點118.5 點每件 token50 萬每百萬 token8.78 點')
  expect(call).toHaveBeenCalledWith('efficiency.tokens', { days: 14 })
  expect(screen.getByText('用量採未快取輸入＋輸出，快取輸入 6750 萬（另計）· 重做 24% · 重試 4% · 固定開銷 25%')).toBeInTheDocument()
  const models = screen.getByRole('table', { name: '模型用量' })
  expect(rowLabels(models)).toEqual(['gpt-6.1-sol · high', 'gpt-6-luna · medium', 'claude-opus-5-5'])
  expect(within(models).getByRole('columnheader', { name: '其中快取寫入' })).toBeInTheDocument()
  expect(within(models).getByRole('columnheader', { name: '其中推理' })).toBeInTheDocument()
  expect(await screen.findByText('用量帳本覆蓋率 98.7%（目標 98%） · Codex Main 99.6% · Claude 1 100%')).toBeInTheDocument()
  expect(accountRead).toHaveBeenCalledTimes(1)
  fireEvent.click(within(screen.getByRole('group', { name: '分組方式' })).getByRole('button', { name: '帳號' }))
  expect(rowLabels(screen.getByRole('table', { name: '分組效率' }))).toEqual(['Codex Main', 'Claude 1'])
  expect(screen.getByText('未歸屬：暫存資料夾 23.4 萬')).toBeInTheDocument()
  expect(screen.getByText('已交付任務有評分 27/29 件')).toBeInTheDocument()
  expect(screen.queryByText(/美金|每 1% 額度|額度換算/)).toBeNull()
})

it('shows an unscanned ledger and pending scan without hiding an empty window or model usage', async () => {
  const fixture = efficiencyReportFixture(7)
  const empty: Report = { ...fixture, totals: { ...fixture.totals, creditedPoints: 0, tasksDelivered: 0, headlinePerTask: null, pointsPerMTok: null },
    groups: [], steps: [], coverage: { ...fixture.coverage, coverage: null, byLane: [], unattributed: [], scanBacklogBytes: 1024 } }
  setup(vi.fn(async () => empty))
  expect(await screen.findByText('這段時間沒有交付的任務')).toBeInTheDocument()
  expect(screen.getByText('用量帳本覆蓋率 未掃描（目標 98%）')).toBeInTheDocument()
  expect(screen.getByText('仍在補掃 session 紀錄')).toBeInTheDocument()
  expect(screen.getByRole('table', { name: '模型用量' })).toBeInTheDocument()
  expect(screen.queryByRole('table', { name: '分組效率' })).toBeNull()
})

it('keeps the last report on screen while another window loads, then replaces it', async () => {
  let resolve30!: (report: Report) => void
  const call = vi.fn((_path: string, input?: unknown) => {
    const days = (input as { days: 7 | 14 | 30 }).days
    return days === 30 ? new Promise<Report>(done => { resolve30 = done }) : Promise.resolve(efficiencyReportFixture(days))
  })
  const { sync } = setup(call)
  expect(await screen.findByRole('table', { name: '分組效率' })).toBeInTheDocument()
  sync(false, 2)
  expect(call).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('table', { name: '分組效率' })).toBeInTheDocument()
  sync(true, 2)
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button', { name: '30 天' }))
  expect(screen.getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() => expect(call).toHaveBeenCalledWith('efficiency.tokens', { days: 30 }))
  expect(screen.getByRole('table', { name: '分組效率' })).toBeInTheDocument()
  expect(screen.getByText(/^27 件$/)).toBeInTheDocument()
  expect(screen.queryByRole('status', { name: '效率' })).toBeNull()
  const fresh = efficiencyReportFixture(30)
  await act(async () => resolve30({ ...fresh, totals: { ...fresh.totals, tasksDelivered: 61 } }))
  expect(await screen.findByText(/^61 件$/)).toBeInTheDocument()
  expect(screen.queryByText(/^27 件$/)).toBeNull()
})

it('keeps the last result when a window read fails and says so once the failure lasts', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let fail = false
  const call = vi.fn(async (_path: string, input?: unknown) => { if (fail) throw new Error('offline'); return efficiencyReportFixture((input as { days: 7 | 14 | 30 }).days) })
  setup(call)
  await screen.findByRole('table', { name: '各步驟' })
  fail = true
  fireEvent.click(screen.getByRole('button', { name: '30 天' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('efficiency.tokens', { days: 30 }))
  expect(screen.getByRole('table', { name: '各步驟' })).toBeInTheDocument()
  // Let the rejected read land before the sustain timer is advanced.
  await act(async () => {})
  await act(async () => { vi.advanceTimersByTime(4100) })
  expect(await screen.findByRole('alert')).toHaveTextContent('最新效率資料讀取失敗，顯示的是上次結果：offline')
  expect(screen.getByRole('table', { name: '各步驟' })).toBeInTheDocument()
})

it('explains missing historical attribution separately from missing runs', async () => {
  const fixture = efficiencyReportFixture(7)
  const report: Report = { ...fixture, coverage: { ...fixture.coverage, unattributed: [{ reason: 'missing_attribution', tokens: 50 }] } }
  setup(vi.fn(async () => report))
  expect(await screen.findByText('未歸屬：缺少歷史歸屬 50')).toBeInTheDocument()
})

it('keeps the confirmed report when returning before the host responds', async () => {
  const call = vi.fn(async (path: string): Promise<unknown> => path === 'providerAccount.list' ? accounts : efficiencyReportFixture(14))
  const view: ViewBridge = { call, emit: vi.fn(), onState(listener) { listener({ active: true, params: {}, revision: 1 }); return () => {} } }
  const first = render(<EfficiencyReport view={view}/>)
  await screen.findByRole('table', { name: '模型用量' })
  first.unmount()
  call.mockImplementation(() => new Promise(() => {}))
  render(<EfficiencyReport view={view}/>)
  expect(screen.getByRole('table', { name: '模型用量' })).toBeInTheDocument()
})
