import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceTransport } from '../transport'
import { useOwners } from './useOwners'

const state = vi.hoisted(() => ({ ids: [] as string[] }))
vi.mock('../useConfirmedRead', () => ({
  useConfirmedRead: () => ({ value: state.ids.map(id => ({ id, avatar: { id, status: 'ready' } })) })
}))
afterEach(() => { cleanup(); vi.useRealTimers() })

it('retires queued, failed and in-flight avatars after the confirmed roster changes', async () => {
  vi.useFakeTimers()
  const reads: string[] = []
  const signals = new Map<string, AbortSignal>()
  const client = { call: (_name: string, { avatarId }: { avatarId: string }, _request: unknown, signal: AbortSignal) => {
    reads.push(avatarId)
    signals.set(avatarId, signal)
    if (avatarId === 'failed') return Promise.reject(new Error('unavailable'))
    if (avatarId === 'new') return Promise.resolve({ status: 'ready', dataUrl: 'data:image/png;base64,AA==' })
    return new Promise(() => {})
  } } as unknown as WorkspaceTransport
  state.ids = ['failed', 'old', 'previous', 'queued']
  const hook = renderHook(() => useOwners(client))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(reads).toEqual(['failed', 'old', 'previous'])
  state.ids = ['new']
  hook.rerender()
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(reads).toEqual(['failed', 'old', 'previous', 'new'])
  expect(signals.get('old')?.aborted).toBe(true)
  expect(signals.get('previous')?.aborted).toBe(true)
  expect(hook.result.current.owners?.[0].avatar?.dataUrl).toBe('data:image/png;base64,AA==')
})
