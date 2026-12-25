// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorkspaceClient } from '@atelier-client/transport'
import type { UserDayReport } from '@atelier-shared/contracts/owners'
import { userDayFixture } from '@atelier-client/test-fixtures/user-day'
import { useOwnerMetrics, useUserDay } from './useUserDay'

beforeEach(() => Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }))
afterEach(cleanup)
function fixture() {
  const requests: Array<{ resolve(value: UserDayReport): void; reject(error: Error): void; signal?: AbortSignal }> = []
  let change = () => {}
  const call = vi.fn((_path: string, _input?: unknown, _requestId?: string, signal?: AbortSignal) => new Promise<UserDayReport>((resolve, reject) => requests.push({ resolve, reject, signal })))
  const watch = vi.fn((notify: () => void) => { change = notify; return new Promise<void>(() => {}) })
  const client = { call, watch, connection: { url: 'user-test' } } as unknown as WorkspaceClient
  return { client, call, watch, requests, change: () => change() }
}
function Consumer({ client, name, offset = 0 }: { client: WorkspaceClient; name: string; offset?: number }) {
  const { value, reload } = useUserDay(client, true, offset)
  return <div><output aria-label={name}>{value?.score ?? 'pending'}</output><button onClick={reload}>{name} refresh</button></div>
}
const report = (score: number) => ({ ...userDayFixture(), score })
const score = (name: string) => screen.getByLabelText(name).textContent

it('shares one read and instantly updates both consumers on an external refresh', async () => {
  const t = fixture()
  render(<><Consumer client={t.client} name="chat"/><Consumer client={t.client} name="card"/></>)
  await waitFor(() => expect(t.watch).toHaveBeenCalledTimes(1))
  expect(t.call).toHaveBeenCalledTimes(1)
  await act(async () => t.requests[0].resolve(report(80)))
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  act(t.change)
  expect(t.call).toHaveBeenCalledTimes(2)
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  await act(async () => t.requests[1].resolve(report(90)))
  expect([score('chat'), score('card')]).toEqual(['90', '90'])
})

it('fences older refreshes even while the newer intent is pending and after it resolves', async () => {
  const t = fixture()
  render(<><Consumer client={t.client} name="chat"/><Consumer client={t.client} name="card"/></>)
  await waitFor(() => expect(t.watch).toHaveBeenCalledTimes(1))
  await act(async () => t.requests[0].resolve(report(80)))
  fireEvent.click(screen.getByText('chat refresh'))
  fireEvent.click(screen.getByText('card refresh'))
  expect(t.requests[1].signal?.aborted).toBe(true)
  await act(async () => t.requests[1].resolve(report(5)))
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  await act(async () => t.requests[2].resolve(report(90)))
  expect([score('chat'), score('card')]).toEqual(['90', '90'])
  fireEvent.click(screen.getByText('card refresh'))
  fireEvent.click(screen.getByText('chat refresh'))
  await act(async () => t.requests[4].resolve(report(95)))
  await act(async () => t.requests[3].resolve(report(10)))
  expect([score('chat'), score('card')]).toEqual(['95', '95'])
})

it('accepts a slow first read during continuous stream events and coalesces the follow-up', async () => {
  const t = fixture()
  render(<><Consumer client={t.client} name="chat"/><Consumer client={t.client} name="card"/></>)
  await waitFor(() => expect(t.watch).toHaveBeenCalledTimes(1))
  act(() => { t.change(); t.change(); t.change() })
  expect(t.call).toHaveBeenCalledTimes(1)
  expect(t.requests[0].signal?.aborted).toBe(false)
  await act(async () => t.requests[0].resolve(report(80)))
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  await waitFor(() => expect(t.call).toHaveBeenCalledTimes(2))
  await act(async () => t.requests[1].resolve(report(90)))
  expect([score('chat'), score('card')]).toEqual(['90', '90'])
})

it('survives StrictMode and prevents an unmounted query from overwriting its remount', async () => {
  const t = fixture()
  const first = render(<StrictMode><Consumer client={t.client} name="chat"/><Consumer client={t.client} name="card"/></StrictMode>)
  const accepted = t.requests.at(-1)!
  await act(async () => accepted.resolve(report(80)))
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  fireEvent.click(screen.getByText('chat refresh'))
  const retired = t.requests.at(-1)!
  first.unmount()
  expect(retired.signal?.aborted).toBe(true)
  render(<><Consumer client={t.client} name="chat"/><Consumer client={t.client} name="card"/></>)
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  await act(async () => retired.resolve(report(5)))
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  await act(async () => t.requests.at(-1)!.resolve(report(90)))
  expect([score('chat'), score('card')]).toEqual(['90', '90'])
})

it('keeps native background authoritative when stream invalidations arrive', async () => {
  const t = fixture()
  render(<><Consumer client={t.client} name="chat"/><Consumer client={t.client} name="card"/></>)
  await waitFor(() => expect(t.watch).toHaveBeenCalledTimes(1))
  await act(async () => t.requests[0].resolve(report(80)))
  fireEvent(document, new Event('atelier:background'))
  act(t.change)
  fireEvent(document, new Event('visibilitychange'))
  expect(t.call).toHaveBeenCalledTimes(1)
  expect([score('chat'), score('card')]).toEqual(['80', '80'])
  fireEvent(document, new Event('atelier:resume'))
  expect(t.call).toHaveBeenCalledTimes(2)
  await act(async () => t.requests[1].resolve(report(90)))
  expect([score('chat'), score('card')]).toEqual(['90', '90'])
})

it('evicts old detached reports without dropping active dates or the two most recent snapshots', async () => {
  const t = fixture()
  render(<Consumer client={t.client} name="active" offset={-30} />)
  await act(async () => t.requests[0].resolve(report(91)))
  for (let day = -8; day <= 0; day++) {
    const view = render(<Consumer client={t.client} name="date" offset={day} />)
    await act(async () => t.requests.at(-1)!.resolve(report(day + 50)))
    view.unmount()
    expect(t.requests.at(-1)!.signal?.aborted).toBe(true)
  }
  const calls = t.call.mock.calls.length
  render(<Consumer client={t.client} name="second" offset={-30} />)
  expect(t.call).toHaveBeenCalledTimes(calls)
  render(<><Consumer client={t.client} name="today"/><Consumer client={t.client} name="yesterday" offset={-1}/>
    <Consumer client={t.client} name="older" offset={-2}/></>)
  expect(['active', 'second', 'today', 'yesterday', 'older'].map(score)).toEqual(['91', '91', '50', '49', 'pending'])
})

function Metrics({ client, owner, name }: { client: WorkspaceClient; owner: string; name: string }) {
  const { value } = useOwnerMetrics(client, owner)
  return <output aria-label={name}>{value?.map(metric => metric.label).join(',') ?? 'pending'}</output>
}

it('shares a profile read and keeps the newer active metrics on both surfaces', async () => {
  const t = fixture()
  const sample = (label: string) => ({ metrics: [{ status: 'paused', label: 'skip' }, { status: 'active', label }] } as unknown as UserDayReport)
  render(<><Metrics client={t.client} name="left" owner="A"/><Metrics client={t.client} name="right" owner="A"/></>)
  expect(t.requests).toHaveLength(1)
  await waitFor(() => expect(t.watch).toHaveBeenCalledTimes(1))
  act(() => t.change())
  expect(t.requests[0].signal?.aborted).toBe(true)
  await act(async () => t.requests[1].resolve(sample('New')))
  await act(async () => t.requests[0].resolve(sample('Old')))
  expect([score('left'), score('right')]).toEqual(['New', 'New'])
  act(() => t.change())
  await act(async () => t.requests[2].reject(new Error('Offline')))
  expect([score('left'), score('right')]).toEqual(['New', 'New'])
})

it('bounds inactive profiles separately and keeps mounted readers and recent values on remount', async () => {
  const t = fixture()
  const ui = (owner: string) => <><Metrics client={t.client} name="pinned" owner="pinned"/><Metrics client={t.client} name="other" owner={owner}/></>
  const { rerender } = render(ui('0'))
  const resolve = (index: number, label: string) => act(async () => {
    t.requests[index].resolve({ metrics: [{ status: 'active', label }] } as unknown as UserDayReport)
  })
  await resolve(0, 'held')
  await resolve(1, '0')
  for (let i = 1; i <= 12; i++) {
    rerender(ui(String(i)))
    await resolve(i + 1, String(i))
  }
  rerender(ui('11'))
  expect(score('other')).toBe('11')
  rerender(ui('0'))
  expect(score('other')).toBe('pending')
  expect(score('pinned')).toBe('held')
})
