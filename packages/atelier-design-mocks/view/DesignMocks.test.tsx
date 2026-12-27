// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DesignMockImage, DesignMockList, DesignMockView } from '@atelier-shared/contracts/design-mocks'
import type { ViewBridge, ViewState } from './bridge'
import { DesignMocksPanel } from './DesignMocks'
import { useList, usePreview } from './reads'

const view = (id: string, page: string, label: string | null, status: DesignMockView['status'], caption: string | null = null): DesignMockView => ({
  id, page, label, caption, status, proposalId: status === 'candidate' ? 'p1' : null, mimeType: 'image/png', width: 1600, height: 1000, bytes: 10, sha256: `sha-${id}`, createdAt: 1, updatedAt: 1
})
const restock = view('m-restock', '補貨頁', null, 'current', '補貨頁規格')
const optionA = view('m-a', '任務列表', 'A', 'candidate', '密集列')
const optionB = view('m-b', '任務列表', 'B', 'candidate')
const fullList: DesignMockList = { taskId: 'task', revision: 'r1', pages: [
  { page: '補貨頁', current: restock, candidates: [] },
  { page: '任務列表', current: null, candidates: [optionA, optionB] }
] }

type Reply = DesignMockList | Error | Promise<DesignMockList>
/** The host side of the view bridge: pushes state and answers the two declared procedures. */
function makeBridge(replies: Reply[]) {
  let listener: ((state: ViewState) => void) | null = null
  let closeGallery: () => void = () => undefined
  const call = vi.fn((path: string, input: { mockId?: string; size?: string }) => {
    if (path === 'design.list') {
      const next = replies.length > 1 ? replies.shift()! : replies[0]
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    }
    const image: DesignMockImage = { id: input.mockId!, sha256: `sha-${input.mockId}`, size: input.size as 'preview', mimeType: 'image/png', dataBase64: 'AAAA' }
    return Promise.resolve(image)
  })
  const openMedia = vi.fn(() => new Promise<void>(resolve => { closeGallery = resolve }))
  const bridge: ViewBridge = { onState: next => { listener = next; return () => { listener = null } }, call, openMedia }
  const push = (revision: number, taskId = 'task') => act(() => listener?.({ active: true, revision, params: { taskId } }))
  return { bridge, call, openMedia, push, close: () => act(async () => closeGallery()) }
}
const listCalls = (call: ReturnType<typeof vi.fn>) => call.mock.calls.filter(([path]) => path === 'design.list').length

beforeEach(() => { useList.reset(); usePreview.reset() })
afterEach(() => cleanup())

it('keeps the confirmed list through refreshes and failed reads, re-reads on each revision, and leaves transient failures to the host indicator', async () => {
  const changed: DesignMockList = { ...fullList, revision: 'r2', pages: [fullList.pages[0], { page: '任務列表', current: { ...optionA, status: 'current' }, candidates: [] }] }
  let finish!: (list: DesignMockList) => void
  const slow = new Promise<DesignMockList>(r => { finish = r })
  const { bridge, call, push } = makeBridge([fullList, slow, new Error('offline'), new Error('offline'), changed])
  const panel = render(<DesignMocksPanel view={bridge}/>)
  push(1)
  const section = await screen.findByRole('region', { name: '設計稿' })
  await waitFor(() => expect(section.querySelectorAll('img')).toHaveLength(3))

  // A pending refresh changes nothing on screen.
  push(2)
  expect(listCalls(call)).toBe(2)
  expect(within(section).getAllByText('待選')).toHaveLength(2)
  await act(async () => finish({ ...fullList }))
  expect(section.querySelectorAll('img')).toHaveLength(3)

  // Fast failures never add an alert or shift the gallery.
  push(3)
  await act(async () => {})
  expect(within(section).queryByText('設計稿暫時無法更新')).toBeNull()
  push(4)
  await act(async () => {})
  expect(within(section).queryByText('設計稿暫時無法更新')).toBeNull()

  // A new revision replaces the list in place.
  push(5)
  await waitFor(() => expect(within(section).queryAllByText('待選')).toHaveLength(0))
  expect(within(section).queryByText('設計稿暫時無法更新')).toBeNull()

  // A remount shows the confirmed list and cached bytes at once.
  panel.unmount()
  const again = makeBridge([changed])
  render(<DesignMocksPanel view={again.bridge}/>)
  again.push(5)
  const shown = screen.getByRole('region', { name: '設計稿' })
  expect(within(shown).queryAllByRole('status')).toHaveLength(0)
  expect(shown.querySelectorAll('img')).toHaveLength(2)
})

it('renders nothing for a task without mocks', async () => {
  const { bridge, call, push } = makeBridge([{ taskId: 'task', revision: 'r0', pages: [] }])
  const panel = render(<DesignMocksPanel view={bridge}/>)
  push(1)
  await waitFor(() => expect(listCalls(call)).toBe(1))
  expect(panel.container).toBeEmptyDOMElement()
})

it('opens the host gallery at the tapped mock in page order, once at a time, and returns focus when it closes', async () => {
  const { bridge, openMedia, push, close } = makeBridge([fullList])
  render(<DesignMocksPanel view={bridge}/>)
  push(1)
  const thumb = await screen.findByRole('button', { name: '查看設計稿：任務列表 · A · 待選' })
  fireEvent.click(thumb)
  fireEvent.click(thumb)
  expect(openMedia).toHaveBeenCalledOnce()
  expect(openMedia).toHaveBeenCalledWith({
    title: '設計稿', openId: 'm-a',
    items: [
      { id: 'm-restock', page: '補貨頁', width: 1600, height: 1000, label: null, caption: '補貨頁規格', status: 'current' },
      { id: 'm-a', page: '任務列表', width: 1600, height: 1000, label: 'A', caption: '密集列', status: 'candidate' },
      { id: 'm-b', page: '任務列表', width: 1600, height: 1000, label: 'B', caption: null, status: 'candidate' }
    ],
    image: { procedure: 'design.image', input: { taskId: 'task' }, key: 'mockId', progressive: true }
  })
  await close()
  expect(thumb).toHaveFocus()
})

it('finishes a slow first list despite revision churn and shares the query across simultaneous panels', async () => {
  let finish!: (list: DesignMockList) => void
  const first = makeBridge([new Promise<DesignMockList>(resolve => { finish = resolve })])
  render(<DesignMocksPanel view={first.bridge}/>)
  first.push(1)
  first.push(2)
  first.push(3)
  const second = makeBridge([fullList])
  render(<DesignMocksPanel view={second.bridge}/>)
  second.push(3)
  expect(listCalls(first.call)).toBe(1)
  expect(listCalls(second.call)).toBe(0)
  await act(async () => finish(fullList))
  expect(screen.getAllByRole('region', { name: '設計稿' })).toHaveLength(2)
  // The revisions asked for during the slow read collapse into one fresh read.
  await waitFor(() => expect(listCalls(first.call)).toBe(2))
})

it('does not add periodic design-list reads between revisions', async () => {
  vi.useFakeTimers()
  try {
    const { bridge, call, push } = makeBridge([{ taskId: 'task', revision: 'empty', pages: [] }])
    render(<DesignMocksPanel view={bridge}/>)
    push(1)
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(listCalls(call)).toBe(1)
  } finally { vi.useRealTimers() }
})

it('releases stalled reads and queued refreshes when the last panel leaves', async () => {
  let finish!: (list: DesignMockList) => void
  const old = makeBridge([new Promise(resolve => { finish = resolve })])
  const first = render(<DesignMocksPanel view={old.bridge}/>)
  old.push(1)
  old.push(2)
  first.unmount()
  const fresh = makeBridge([{ ...fullList, pages: [] }])
  render(<DesignMocksPanel view={fresh.bridge}/>)
  fresh.push(3)
  expect(listCalls(fresh.call)).toBe(1)
  await act(async () => finish(fullList))
  expect(listCalls(old.call)).toBe(1)
  expect(screen.queryByRole('region')).toBeNull()
})

it('drops old task history without evicting mounted readers', async () => {
  const original = makeBridge([fullList])
  render(<DesignMocksPanel view={original.bridge}/>)
  original.push(1)
  await screen.findByRole('region')
  for (let i = 0; i < 33; i++) {
    const taskId = 'another-' + i
    const other = makeBridge([{ ...fullList, taskId, pages: i === 0 ? fullList.pages : [] }])
    const panel = render(<DesignMocksPanel view={other.bridge}/>)
    other.push(1, taskId)
    await act(async () => {})
    panel.unmount()
  }
  original.push(2)
  const back = makeBridge([new Promise(() => {})])
  render(<DesignMocksPanel view={back.bridge}/>)
  back.push(2, 'another-0')
  expect(screen.getAllByRole('region')).toHaveLength(1)
})

it('keeps a full-size fallback visible but does not retain it after unmount', async () => {
  const first = makeBridge([{ ...fullList, pages: [fullList.pages[0]] }])
  first.call.mockImplementationOnce(async () => ({ ...fullList, pages: [fullList.pages[0]] }))
    .mockImplementationOnce(async () => ({ id: restock.id, sha256: restock.sha256, size: 'preview',
      mimeType: 'image/png', dataBase64: 'A'.repeat(230000) } as DesignMockImage))
  const panel = render(<DesignMocksPanel view={first.bridge}/>)
  first.push(1)
  await waitFor(() => expect(panel.container.querySelector('img')).toBeTruthy())
  first.push(2)
  expect(panel.container.querySelector('img')).toBeTruthy()
  panel.unmount()
  const again = makeBridge([new Promise(() => {})])
  const next = render(<DesignMocksPanel view={again.bridge}/>)
  again.push(3)
  expect(next.container.querySelector('img')).toBeNull()
  await waitFor(() => expect(next.container.querySelector('img')).toBeTruthy())
})

it('keeps the confirmed preview through a changed digest and discards a late image from an abandoned read', async () => {
  const list = (sha256: string): DesignMockList => ({
    ...fullList, revision: sha256, pages: [{ ...fullList.pages[0], current: { ...restock, sha256 } }]
  })
  const image = (sha256: string): DesignMockImage => ({
    id: restock.id, sha256, size: 'preview', mimeType: 'image/png', dataBase64: sha256
  })
  let complete!: (image: DesignMockImage) => void
  const bridge = makeBridge([list('AAAA')])
  bridge.call.mockImplementationOnce(async () => list('AAAA')).mockImplementationOnce(async () => image('AAAA'))
    .mockImplementationOnce(async () => list('BBBB')).mockImplementationOnce(() => new Promise<DesignMockImage>(r => { complete = r }))
    .mockImplementationOnce(async () => list('CCCC')).mockImplementationOnce(async () => image('CCCC'))
  const panel = render(<DesignMocksPanel view={bridge.bridge}/>)
  const preview = () => panel.container.querySelector('img')?.src
  bridge.push(1)
  await waitFor(() => expect(preview()).toContain('AAAA'))
  bridge.push(2)
  await act(async () => {})
  expect(preview()).toContain('AAAA')
  bridge.push(3)
  await waitFor(() => expect(preview()).toContain('CCCC'))
  await act(async () => complete(image('BBBB')))
  expect(preview()).toContain('CCCC')
})

it('hydrates the task list and previews after memory is cleared while the next read waits', async () => {
  const entries = new Map<string, unknown>()
  vi.stubGlobal('atelierView', {
    readConfirmed: async (key: unknown) => entries.get(JSON.stringify(key)),
    saveConfirmed: async (key: unknown, value: unknown) => { entries.set(JSON.stringify(key), value) }
  })
  try {
    const first = makeBridge([fullList])
    const mounted = render(<DesignMocksPanel view={first.bridge}/>)
    first.push(1)
    await waitFor(() => expect(entries.size).toBe(4))
    mounted.unmount()
    useList.reset()
    usePreview.reset()
    const next = makeBridge([new Promise(() => {})])
    next.call.mockImplementation(() => new Promise(() => {}))
    const panel = render(<DesignMocksPanel view={next.bridge}/>)
    next.push(2)
    await waitFor(() => expect(panel.container.querySelectorAll('img')).toHaveLength(3))
    expect(panel.container.querySelectorAll('[data-append-key]')).toHaveLength(5)
  } finally { vi.unstubAllGlobals() }
})
