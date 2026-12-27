import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceTransport } from '../transport'
import { useOwners } from './useOwners'

const watch = () => new Promise<void>(() => {})
const next = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const roster = (...ids: string[]) => ids.map(id => ({ id, handle: id, name: id, avatar: { id, status: 'ready' } }))
afterEach(() => { cleanup(); vi.useRealTimers() })

it('retires queued, failed and in-flight avatars after the confirmed roster changes', async () => {
  vi.useFakeTimers()
  const reads: string[] = []
  const signals = new Map<string, AbortSignal>()
  let list = roster('failed', 'old', 'previous', 'queued')
  const client = { watch, call: (name: string, { avatarId }: { avatarId: string }, _request: unknown, signal: AbortSignal) => {
    if (name === 'owners.list') return Promise.resolve(list)
    reads.push(avatarId)
    signals.set(avatarId, signal)
    if (avatarId === 'failed') return Promise.reject(new Error('unavailable'))
    if (avatarId === 'new') return Promise.resolve({ status: 'ready', dataUrl: 'data:image/png;base64,AA==' })
    return new Promise(() => {})
  } } as unknown as WorkspaceTransport
  const hook = renderHook(() => useOwners(client))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(reads).toEqual(['failed', 'old', 'previous'])
  list = roster('new')
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(reads).toEqual(['failed', 'old', 'previous', 'new'])
  expect(signals.get('old')?.aborted).toBe(true)
  expect(signals.get('previous')?.aborted).toBe(true)
  expect(hook.result.current.owners?.[0].avatar?.dataUrl).toBe('data:image/png;base64,AA==')
})

it('keeps only mention fields in the confirmed roster, including inline avatars', async () => {
  vi.useFakeTimers()
  const avatar = { id: 'a', status: 'ready', dataUrl: 'data:image/png;base64,AA==' }
  const owner = { id: 'o', name: 'Example', handle: 'example', avatar }
  const rows = [{ ...owner, avatar: { ...avatar, error: 'previous error' }, chats: [{ title: 'unused' }], interaction: { body: 'unused' } }]
  const call = vi.fn().mockResolvedValue(rows)
  const client = { call, watch } as unknown as WorkspaceTransport
  const hook = renderHook(() => useOwners(client))
  await next()
  const signal = call.mock.calls[0][3]
  expect(signal.aborted).toBe(false)
  expect(hook.result.current.owners).toStrictEqual([owner])
  expect(call).toHaveBeenCalledWith('owners.list', {}, undefined, signal)
  expect(rows[0].chats).toHaveLength(1)
})

it('shares the roster, ignores aborted responses and retains confirmed mention identities through failure', async () => {
  vi.useFakeTimers()
  const call = vi.fn().mockResolvedValueOnce(roster('a')).mockResolvedValueOnce({ status: 'ready', dataUrl: 'data:a' })
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(roster('a'))
  const client = { call, watch } as unknown as WorkspaceTransport
  const one = renderHook(() => useOwners(client))
  const two = renderHook(() => useOwners(client))
  await next()
  const confirmed = one.result.current.owners
  expect(confirmed?.[0].avatar?.dataUrl).toBe('data:a')
  expect(two.result.current.owners).toBe(confirmed)
  expect(call).toHaveBeenCalledTimes(2)
  one.unmount()
  await next(5000)
  expect(two.result.current.owners).toBe(confirmed)
  await next(5000)
  expect(two.result.current.owners).toBe(confirmed)
  let finish!: (value: unknown) => void
  call.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await next(5000)
  const signal = call.mock.calls.at(-1)![3]
  two.unmount()
  expect(signal.aborted).toBe(true)
  call.mockResolvedValueOnce([])
  const back = renderHook(() => useOwners(client))
  expect(back.result.current.owners).toBe(confirmed)
  await next()
  await act(async () => finish(roster('stale')))
  expect(back.result.current.owners).toEqual([])
})

it('backs off failed avatars and cancels retries on the last unsubscribe', async () => {
  vi.useFakeTimers()
  const requests = vi.fn().mockRejectedValue(new Error('offline'))
  const client = { watch, call: (name: string) => name === 'owners.list' ? Promise.resolve(roster('a')) : requests() } as unknown as WorkspaceTransport
  const hook = renderHook(() => useOwners(client))
  await next()
  for (const [i, delay] of [10000, 30000, 60000, 60000].entries()) {
    await next(delay - 1)
    expect(requests).toHaveBeenCalledTimes(i + 1)
    await next(1)
    expect(requests).toHaveBeenCalledTimes(i + 2)
  }
  hook.unmount()
  await next(60000)
  expect(requests).toHaveBeenCalledTimes(5)
})

it('coalesces workspace events and fences an old read across background and resume', async () => {
  vi.useFakeTimers()
  let change!: () => void
  let finish!: (value: unknown) => void
  const call = vi.fn().mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValue([])
  const client = { call, watch: (onChange: () => void) => { change = onChange; return watch() } } as unknown as WorkspaceTransport
  const hook = renderHook(() => useOwners(client))
  await next()
  act(() => { change(); change(); change() })
  expect(call).toHaveBeenCalledTimes(2)
  act(() => { document.dispatchEvent(new Event('atelier:background')) })
  expect(call.mock.calls[1][3].aborted).toBe(true)
  await next(10_000)
  expect(call).toHaveBeenCalledTimes(2)
  act(() => { document.dispatchEvent(new Event('atelier:resume')) })
  await next()
  expect(call).toHaveBeenCalledTimes(3)
  await act(async () => finish(roster('stale')))
  expect(hook.result.current.owners).toEqual([])
})
