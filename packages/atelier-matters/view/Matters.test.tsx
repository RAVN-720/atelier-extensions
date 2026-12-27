// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MattersPanel } from './Matters'
import type { MatterDetail } from '../src/contracts'
import type { ViewBridge, ViewState } from '../../../view-ui/bridge'

afterEach(cleanup)

const H = 60 * 60_000
function fixtures(): MatterDetail[] {
  const base = { status: 'active' as const, directory: null, scheduleId: null, nextReason: null, closedAt: null, createdAt: 0, summary: '', identifiers: {} }
  return [
    { ...base, projectId: 'refund', title: '退費', conversationId: 'chat-refund', nextCheckAt: Date.now() + 2 * H, lastLogLine: '- 已核准退費。', attention: 'notice', unread: true, doneCondition: '入帳。',
      timeline: [{ at: Date.now() - H, kind: 'notified', unread: true, notice: { title: '已核准', message: '三天內入帳。' }, lines: ['客服回信核准。'] }, { at: Date.now() - 9 * H, kind: 'start', lines: ['開始追蹤。'] }] },
    { ...base, projectId: 'quiet', title: '包裹', conversationId: 'chat-quiet', nextCheckAt: Date.now() + 5 * H, lastLogLine: '- 還在路上。', attention: 'none', unread: false, doneCondition: '送達。',
      timeline: [{ at: Date.now() - 2 * H, kind: 'start', lines: ['開始追蹤。'] }] }
  ]
}

function setup(initial: ViewState = { active: true, params: { mode: 'list' } }) {
  const details = fixtures()
  const call = vi.fn(async (path: string, input?: unknown) => {
    const projectId = (input as { projectId?: string } | undefined)?.projectId
    const found = details.find(matter => matter.projectId === projectId)
    if (path === 'matter.list') return details.map(({ timeline: _t, summary: _s, doneCondition: _d, identifiers: _i, ...row }) => row)
    if (path === 'matter.get') return structuredClone(found)
    if (path === 'matter.markSeen' && found) {
      found.unread = false
      found.attention = 'none'
      for (const entry of found.timeline) delete entry.unread
      return { ok: true, seenAt: Date.now() }
    }
    throw new Error(`unexpected ${path}`)
  })
  let state = initial
  const listeners = new Set<(state: ViewState) => void>()
  const publish = (next: ViewState) => {
    state = next
    for (const listener of listeners) listener(state)
  }
  const emit = vi.fn((name: string, value?: unknown) => {
    if (name === 'select') publish({ ...state, params: { ...state.params, projectId: typeof value === 'string' ? value : null } })
  })
  const view: ViewBridge = { call, emit, onState(listener) {
    listeners.add(listener)
    listener(state)
    return () => { listeners.delete(listener) }
  } }
  render(<MattersPanel view={view}/>)
  return { call, emit, publish, view }
}

const row = (title: string) => screen.getByText(title).closest('button') as HTMLElement

it('shows both totals after the list resolves and changes status without another read', async () => {
  const { call } = setup()
  const modes = within(screen.getByRole('group', { name: '臨時事項狀態' }))
  const active = await modes.findByRole('button', { name: '進行中 2', pressed: true })
  const closed = modes.getByRole('button', { name: '已結束 0', pressed: false })
  fireEvent.click(closed)
  expect(screen.getByText('還沒有結束的臨時事項。')).toBeInTheDocument()
  expect(closed).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(active)
  expect(screen.getByText('退費')).toBeInTheDocument()
  expect(call).toHaveBeenCalledTimes(1)
})

it('marks unread matters once and retains the timeline dot for the visit', async () => {
  const { call, emit } = setup()
  await screen.findByText('退費')
  expect(within(row('退費')).getByRole('img', { name: '未讀' })).toBeInTheDocument()
  expect(within(row('包裹')).queryByRole('img', { name: '未讀' })).toBeNull()
  expect(screen.queryByText(/有新變化|等你確認結案|尚未排定/)).toBeNull()

  fireEvent.click(row('退費'))
  expect(await screen.findByRole('heading', { name: '退費' })).toBeInTheDocument()
  await waitFor(() => expect(call).toHaveBeenCalledWith('matter.markSeen', { projectId: 'refund' }))
  expect(screen.getByRole('img', { name: '未讀' })).toBeInTheDocument()
  expect(call.mock.calls.filter(([path]) => path === 'matter.markSeen')).toHaveLength(1)
  expect(emit).toHaveBeenCalledWith('detailReady', 'refund')

  fireEvent.click(screen.getByRole('button', { name: '返回臨時事項' }))
  await waitFor(() => expect(within(row('退費')).queryByRole('img', { name: '未讀' })).toBeNull())
})

it('keeps confirmed matters when returning before the host responds', async () => {
  const { view, call } = setup()
  await screen.findByText('退費')
  cleanup()
  call.mockImplementation(() => new Promise(() => {}))
  render(<MattersPanel view={view}/>)
  expect(row('退費')).toBeInTheDocument()
})

it('retains a confirmed detail offstage and delegates chat and back actions in detail mode', async () => {
  const detail: ViewState = { active: true, params: { mode: 'detail', projectId: 'quiet' } }
  const { call, emit, publish } = setup(detail)
  await screen.findByRole('heading', { name: '包裹' })
  act(() => publish({ ...detail, active: false, revision: 2 }))
  expect(screen.getByRole('heading', { name: '包裹' })).toBeInTheDocument()
  expect(call.mock.calls.map(([path]) => path)).toEqual(['matter.get'])
  act(() => publish({ ...detail, revision: 3 }))
  await waitFor(() => expect(call.mock.calls.map(([path]) => path)).toEqual(['matter.get', 'matter.get']))
  expect(emit.mock.calls.filter(([name]) => name === 'detailReady')).toEqual([['detailReady', 'quiet']])

  fireEvent.click(screen.getByRole('button', { name: '開啟監看對話' }))
  expect(emit).toHaveBeenCalledWith('openChat', 'chat-quiet')
  fireEvent.click(screen.getByRole('button', { name: '返回臨時事項' }))
  expect(emit).toHaveBeenCalledWith('back')
})

it('restores a local timeline before a slow read without marking cached events as seen', async () => {
  const [saved] = fixtures()
  const readConfirmed = vi.fn(async () => saved)
  const saveConfirmed = vi.fn(async () => {})
  vi.stubGlobal('atelierView', { readConfirmed, saveConfirmed })
  try {
    let finish!: (value: MatterDetail) => void
    const call = vi.fn((path: string) => path === 'matter.get'
      ? new Promise<MatterDetail>(resolve => { finish = resolve })
      : Promise.resolve({ ok: true }))
    const view: ViewBridge = { call, emit: vi.fn(), onState(listener) {
      listener({ active: true, params: { mode: 'detail', projectId: saved.projectId } })
      return () => {}
    } }
    render(<MattersPanel view={view}/>)
    const entry = (await screen.findByText('客服回信核准。')).closest('[data-append-key]')
    expect(entry).not.toBeNull()
    expect(readConfirmed).toHaveBeenCalledWith('matter.get:refund')
    expect(call).toHaveBeenCalledTimes(1)
    const current = { ...saved, title: '已更新' }
    await act(async () => finish(current))
    expect(await screen.findByRole('heading', { name: current.title })).toBeVisible()
    expect(screen.getByText('客服回信核准。').closest('[data-append-key]')).toBe(entry)
    expect(call).toHaveBeenCalledWith('matter.markSeen', { projectId: saved.projectId })
    expect(saveConfirmed).toHaveBeenCalledWith('matter.get:refund', current)
  } finally { vi.unstubAllGlobals() }
})
