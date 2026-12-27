import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ViewBridge, ViewState } from '../../../view-ui/bridge'
import type { UsageRankingInput } from '@atelier-shared/contracts/system'
import { useViewResource } from '../../../tools/view-reads/resource'
import { UsageAnalyticsPanel } from './UsageAnalyticsPanel'
import { accounts, ranking } from './test-fixtures'
afterEach(cleanup)

const defaultRead: ViewBridge['call'] = async (path, input) => {
  if (path === 'providerAccount.list') return accounts
  if (path === 'system.usageRanking') return ranking(input as UsageRankingInput)
  return { account: 'codex2', cap: 95, hours: [], alarmSince: null, rangeStart: 0, rangeEnd: 0 }
}

function setup(read = defaultRead) {
  const call = vi.fn(read), emit = vi.fn()
  let applyState: ((state: ViewState) => void) | undefined
  const view: ViewBridge = {
    call,
    emit,
    onState(listener) {
      applyState = listener
      listener({ active: true, params: {} })
      return () => { applyState = undefined }
    }
  }
  render(<UsageAnalyticsPanel view={view}/>)
  return { call, emit, refresh: (revision: number) => act(() => applyState?.({ active: true, params: {}, revision })) }
}

it('ranks work heaviest first and emits task and chat navigation', async () => {
  const { call, emit } = setup()
  const list = await screen.findByRole('list', { name: '用量排行清單' })
  expect(call).toHaveBeenCalledWith('system.usageRanking', { days: 7 })
  const rows = within(list).getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('Switch provider lanes')
  expect(rows[0]).toHaveTextContent('估算')
  fireEvent.click(screen.getByRole('button', { name: /^Discord 搬遷/ }))
  expect(emit).toHaveBeenCalledWith('openChat', 'mock-chat-1')
  fireEvent.click(screen.getByRole('button', { name: /^Restart the desktop app/ }))
  expect(emit).toHaveBeenCalledWith('openTask', 'mock-task-1')
  expect(screen.getByText('回覆草稿').closest('button')).toBeNull()
})

it('filters kind locally and window and account on the host', async () => {
  const { call } = setup()
  const panel = screen.getByRole('region', { name: '用量排行' })
  await within(panel).findByText('Discord 搬遷')
  fireEvent.click(within(panel).getByRole('button', { name: '對話' }))
  expect(within(panel).queryByText('Restart the desktop app')).toBeNull()
  expect(within(panel).getByText('Discord 搬遷')).toBeInTheDocument()
  fireEvent.click(within(panel).getByRole('button', { name: '24 小時' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('system.usageRanking', { days: 1 }))
  fireEvent.click(within(panel).getByRole('button', { name: /帳號/ }))
  expect(await screen.findByRole('option', { name: 'Former account' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('option', { name: 'Codex Main' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('system.usageRanking', { days: 1, account: 'codex2' }))
})

it('keeps confirmed rows during a background refresh and reports an unreadable new window', async () => {
  let fail = false
  const { refresh, call } = setup(async (path, input) => {
    if (fail && path === 'system.usageRanking') throw new Error('offline')
    return defaultRead(path, input)
  })
  const panel = screen.getByRole('region', { name: '用量排行' })
  await within(panel).findByText('Discord 搬遷')
  fail = true
  refresh(2)
  await waitFor(() => expect(call.mock.calls.filter(([path]) => path === 'system.usageRanking')).toHaveLength(2))
  expect(within(panel).getByText('Discord 搬遷')).toBeInTheDocument()
  expect(within(panel).queryByRole('status')).toBeNull()
  fireEvent.click(within(panel).getByRole('button', { name: '14 天' }))
  expect(await within(panel).findByRole('alert')).toHaveTextContent('讀不到用量：offline')
  expect(within(panel).queryByRole('list', { name: '用量排行清單' })).toBeNull()
})

it('keeps confirmed rankings when returning before the host responds', async () => {
  let pending = false
  const call = vi.fn((path: string, input?: unknown) => pending && path === 'system.usageRanking' ? new Promise<never>(() => {}) : defaultRead(path, input))
  const view: ViewBridge = { call, emit: vi.fn(), onState(listener) { listener({ active: true, params: {} }); return () => {} } }
  const first = render(<UsageAnalyticsPanel view={view}/>)
  await screen.findByRole('list', { name: '用量排行清單' })
  first.unmount()
  pending = true
  render(<UsageAnalyticsPanel view={view}/>)
  expect(screen.getByRole('list', { name: '用量排行清單' })).toBeInTheDocument()
})

it('revalidates a new resource identity even with the same reader and never shows the previous account', async () => {
  const scope = {}, other = {}
  let value = 'first'
  const read = vi.fn(async () => value)
  const hook = renderHook(identity => useViewResource(read, true, 1, identity), { initialProps: { scope, key: 'a' } })
  await waitFor(() => expect(hook.result.current.value).toBe('first'))
  value = 'second'
  hook.rerender({ scope, key: 'b' })
  expect(hook.result.current.value).toBeNull()
  await waitFor(() => expect(hook.result.current.value).toBe('second'))
  value = 'other'
  hook.rerender({ scope: other, key: 'a' })
  expect(hook.result.current.value).toBeNull()
  await waitFor(() => expect(hook.result.current.value).toBe('other'))
  hook.rerender({ scope, key: 'a' })
  expect(hook.result.current.value).toBe('first')
  await act(async () => {})
  expect(read).toHaveBeenCalledTimes(4)
})

it('keeps recent reports across remounts without retaining every historical account', async () => {
  const scope = {}
  const open = (key: string, active = true) => {
    const read = async () => key
    return renderHook(() => useViewResource(read, active, 1, { scope, key }))
  }
  for (let i = 0; i < 33; i++) {
    const hook = open(String(i))
    await act(async () => {})
    expect(hook.result.current.value).toBe(String(i))
    hook.unmount()
  }
  expect(open('32', false).result.current.value).toBe('32')
  expect(open('0', false).result.current.value).toBeNull()
})
