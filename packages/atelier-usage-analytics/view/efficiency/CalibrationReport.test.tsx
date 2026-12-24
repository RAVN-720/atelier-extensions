import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CalibrationReport } from './CalibrationReport'
import { efficiencyReportFixture } from './fixture'
import type { Calibration } from '../../src/efficiency/calibration'

afterEach(cleanup)
const { coverage } = efficiencyReportFixture()
const row: Calibration['rows'][number] = {
  taskId: 'delivery-1', title: 'Improve monthly summary', points: 5, expected: 180_000, actual: 500_000, excess: 320_000,
  samples: 8, calibratedPoints: 6.23, rework: 125_000, retry: 25_000, unclassified: 10_000, step: 'Verification', stepTokens: 320_000
}
const data: Calibration = {
  eligible: 12, evaluated: 10, expected: 1_450_000, actual: 1_600_000, wape: 0.361, baselineWape: 0.324, overruns: 1, activeOverruns: 1, activeEvaluated: 4,
  rows: [row], active: [{ ...row, title: 'Allow offline filters', taskId: 'open-1', step: null }], trend: []
}

it('keeps ongoing work separate from the measured error and reveals what used tokens', () => {
  render(<CalibrationReport data={data} coverage={coverage}/>)
  expect(screen.getByText('已交付任務中，10／12 件可比較')).toBeInTheDocument()
  expect(screen.getByText('校準後誤差').parentElement).toHaveTextContent('36.1%')
  expect(screen.getByText('等比例估點誤差').parentElement).toHaveTextContent('32.4%')
  expect(screen.getByText('Allow offline filters')).toBeVisible()
  expect(screen.getByText('最高用量 · —')).toBeVisible()
  expect(screen.queryByText(row.title)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '已交付 1' }))
  const item = screen.getByRole('listitem')
  expect(item).toHaveTextContent('預估 18 萬 · 實際 50 萬')
  expect(item).toHaveTextContent('+32 萬 token')
  expect(item).toHaveTextContent('最高用量 · Verification 32 萬')
  expect(item).toHaveTextContent('重做 25% · 重試 5% · 未分類 2%')
  expect(item).toHaveTextContent('原估 5 點 → 校準 6.2 點 · 參考 8 件相似任務')
  fireEvent.click(within(item).getByRole('button', { name: /選取任務名稱/ }))
  expect(window.getSelection()?.toString()).toBe(row.title)
})

it('explains partial data and a thin sample without reporting zero error', () => {
  const thin = { ...data, evaluated: 3, wape: null, baselineWape: null, active: [], activeOverruns: 0, activeEvaluated: 0 }
  const { rerender } = render(<CalibrationReport data={thin} coverage={{ ...coverage, met: false }}/>)
  expect(screen.getByText(/用量紀錄尚未完整/)).toBeVisible()
  expect(screen.getByText(/至少要有 5 件/)).toBeVisible()
  expect(screen.getByText('校準後誤差').parentElement).toHaveTextContent('—')
  expect(screen.getByText(row.title)).toBeVisible()
  rerender(<CalibrationReport data={{ ...thin, evaluated: 0, rows: [], overruns: 0 }} coverage={coverage}/>)
  expect(screen.getByText('沒有足夠資料可比較。')).toBeVisible()
  expect(screen.queryByText('預估 token')).toBeNull()
})

it('keeps priority order and expands only the returned tasks', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...row, taskId: String(i), title: 'Task ' + i }))
  render(<CalibrationReport data={{ ...data, active: [], activeOverruns: 0, activeEvaluated: 0, rows, overruns: 8 }} coverage={coverage}/>)
  expect(screen.getByText('按超出用量排序，最多列出前 7 件。')).toBeVisible()
  expect(screen.getAllByRole('listitem')).toHaveLength(5)
  fireEvent.click(screen.getByRole('button', { name: '顯示前 7 件' }))
  expect(screen.getAllByRole('listitem').at(-1)).toHaveTextContent('Task 6')
  fireEvent.click(screen.getByRole('button', { name: '收合清單' }))
  expect(screen.getAllByRole('listitem')).toHaveLength(5)
})

it('keeps the selected delivery group when a refresh changes current usage', () => {
  const { rerender } = render(<CalibrationReport data={data} coverage={coverage}/>)
  fireEvent.click(screen.getByRole('button', { name: '已交付 1' }))
  rerender(<CalibrationReport data={{ ...data, active: [], activeOverruns: 0, activeEvaluated: 0 }} coverage={coverage}/>)
  expect(screen.getByRole('button', { name: '已交付 1' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText(row.title)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '進行中 0' }))
  expect(screen.getByText('沒有足夠資料可比較。')).toBeVisible()
})

it('shows open task diagnostics even without any deliveries and distinguishes missing titles', () => {
  const active = [{ ...row, title: '', taskId: 'task-without-name' }]
  render(<CalibrationReport data={{ ...data, eligible: 0, evaluated: 0, wape: null, baselineWape: null, rows: [], overruns: 0, active }} coverage={coverage}/>)
  expect(screen.getByText('有 4 件進行中任務可比較，累計用量不計入交付誤差。')).toBeVisible()
  expect(screen.getByRole('button', { name: /選取任務 ID/ })).toHaveTextContent('task-without-name')
  expect(screen.queryByText('預估 token')).toBeNull()
})
