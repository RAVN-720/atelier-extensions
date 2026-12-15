import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ViewBridge, ViewState } from './bridge'
import type { DiskCleanupRecord, DiskCleanupStatus } from './contracts'
import { DiskCleanupSettings } from './DiskCleanupSettings'

afterEach(cleanup)

function mount(call: ReturnType<typeof vi.fn<ViewBridge['call']>>) {
  let publish: ((state: ViewState) => void) | undefined
  const emit = vi.fn()
  const view: ViewBridge = {
    call,
    emit,
    onState(listener) {
      publish = listener
      listener({ active: true, params: {}, revision: 1 })
      return () => { publish = undefined }
    }
  }
  render(<DiskCleanupSettings view={view}/>)
  return { call, emit, sync: (active: boolean, revision: number) => act(() => publish?.({ active, params: {}, revision })) }
}

const diskStatus = (): DiskCleanupStatus => ({
  enabled: true, thresholdPercent: 90,
  lastSample: { at: 1793678700000, path: '/data', totalBytes: 500e9, availableBytes: 35e9, usedPercent: 93 },
  records: [
    { id: 'open', taskId: 'task-open', kind: 'task', status: 'open', outcome: null, freedBytes: null, chatFailed: false },
    { id: 'waiting', taskId: 'task-waiting', kind: 'task', status: 'open', outcome: null, freedBytes: null, chatFailed: true, chatWait: { since: 1793678700000, accounts: ['Claude'], resumeAt: null } },
    { id: 'wait-notice', taskId: 'task-waiting', kind: 'notice', status: 'closed', outcome: 'waiting_account', freedBytes: null, chatFailed: false },
    { id: 'freed', taskId: 'task-freed', kind: 'task', status: 'closed', outcome: 'freed', freedBytes: 22.4e9, chatFailed: false },
    { id: 'below', taskId: 'task-below', kind: 'task', status: 'closed', outcome: 'below_threshold', freedBytes: -0.55e9, finalUsedPercent: 81.5, chatFailed: false },
    { id: 'nothing', taskId: 'task-nothing', kind: 'task', status: 'closed', outcome: 'nothing_freed', freedBytes: 0, chatFailed: false },
    { id: 'notice', taskId: 'task-nothing', kind: 'notice', status: 'closed', outcome: 'nothing_freed', freedBytes: null, chatFailed: false },
    { id: 'cap', taskId: null, kind: 'notice', status: 'closed', outcome: 'cap', freedBytes: null, chatFailed: false },
    { id: 'canceled', taskId: 'task-canceled', kind: 'task', status: 'closed', outcome: 'canceled', freedBytes: null, chatFailed: false },
    { id: 'deleted', taskId: null, kind: 'task', status: 'closed', outcome: 'deleted', freedBytes: null, chatFailed: false }
  ].map(record => ({ triggeredAt: 1793678700000, usedPercent: 93, availableBytes: 35e9, totalBytes: 500e9, finishedAt: null, finalUsedPercent: null, simulated: false, chatWait: null, ...record })) as DiskCleanupRecord[]
})
it('shows disk cleanup readings, all results, and opens the selected task', async () => {
  const { emit, call } = mount(vi.fn(async () => diskStatus()))
  await screen.findByRole('button', { name: /自動清理/ })
  expect(call).toHaveBeenCalledWith('diskCleanup.status')
  expect(screen.getByText(/目前使用率 93%，剩 35.0 GB/)).toBeInTheDocument()
  for (const text of ['進行中', '釋出 22.4 GB', '使用率降到 82%', '沒有釋出空間', '已取消', '已刪除']) expect(screen.getByText(new RegExp(` · ${text}$`))).toBeInTheDocument()
  expect(screen.getByText('已通知：清理沒有釋出空間')).toBeInTheDocument()
  expect(screen.getByText('已通知：今日次數已滿')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: / · 在等可用帳號$/ }))
  expect(emit).toHaveBeenCalledWith('openTask', 'task-waiting')
  fireEvent.click(screen.getByRole('button', { name: /已通知：在等可用帳號/ }))
  expect(emit).toHaveBeenLastCalledWith('openTask', 'task-waiting')
  fireEvent.click(screen.getByRole('button', { name: /釋出 22.4 GB/ }))
  expect(emit).toHaveBeenCalledWith('openTask', 'task-freed')
})


it('keeps confirmed readings while suspended and during foreground refresh, and stale reads cannot undo a save', async () => {
  let reads = 0
  let finishRead!: (status: DiskCleanupStatus) => void
  let current = diskStatus()
  const rpc = vi.fn(async (path: string, input?: unknown) => {
    if (path === 'diskCleanup.status') {
      reads++
      if (reads === 2) return new Promise<DiskCleanupStatus>(resolve => { finishRead = resolve })
      return current
    }
    current = { ...current, enabled: (input as { enabled: boolean }).enabled }
    return current
  })
  const { sync } = mount(rpc)
  const toggle = await screen.findByRole('button', { name: /自動清理/ })
  sync(false, 2)
  expect(reads).toBe(1)
  sync(true, 2)
  await waitFor(() => expect(reads).toBe(2))
  expect(screen.getByText(/目前使用率 93%/)).toBeInTheDocument()
  expect(screen.queryByRole('status', { name: '磁碟清理設定' })).toBeNull()
  fireEvent.click(toggle)
  fireEvent.click(await screen.findByRole('option', { name: '關閉' }))
  await screen.findByText('已儲存')
  expect(toggle).toHaveTextContent('關閉')
  expect(rpc).toHaveBeenCalledWith('diskCleanup.saveSettings', { enabled: false }, expect.any(String))
  await act(async () => finishRead(diskStatus()))
  expect(toggle).toHaveTextContent('關閉')
})

it('resolves an uncertain save with the original payload and request ID', async () => {
  let writes = 0
  const rpc = vi.fn(async (path: string) => {
    if (path === 'diskCleanup.status') return { ...diskStatus(), enabled: writes < 2 }
    if (++writes === 1) throw new Error('連線中斷')
    return { ...diskStatus(), enabled: false }
  })
  mount(rpc)
  const toggle = await screen.findByRole('button', { name: /自動清理/ })
  fireEvent.click(toggle)
  fireEvent.click(await screen.findByRole('option', { name: '關閉' }))
  const retry = await screen.findByRole('button', { name: '確認上次變更' })
  expect(toggle).toBeDisabled()
  expect(screen.getByText(/目前使用率 93%/)).toBeInTheDocument()
  fireEvent.click(retry)
  await screen.findByText('已儲存')
  const writesSent = rpc.mock.calls.filter(([path]) => path === 'diskCleanup.saveSettings')
  expect(writesSent).toHaveLength(2)
  expect(writesSent[0]).toEqual(['diskCleanup.saveSettings', { enabled: false }, expect.any(String)])
  expect(writesSent[0]).toEqual(writesSent[1])
})
