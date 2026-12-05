import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CallError } from './transport'
import { timeboxTestClient } from '../test/timebox-client'
import type { DayPlan, TimeboxEditResult } from '../../src/shared/contracts/timebox'
import { useTimeboxCommands, useTimeboxDay, useTimeboxDayView, useTimeboxNow } from './useTimebox'

beforeEach(() => Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }))
afterEach(cleanup)

function Day({ client, name }: { client: ReturnType<typeof timeboxTestClient>['client']; name: string }) {
  const { plan } = useTimeboxDay(client, '2026-11-09')
  return <output aria-label={name}>{plan === undefined ? 'pending' : plan === null ? 'none' : plan.revision}</output>
}

it('shares one day read between subscribers and keeps it through remounts', async () => {
  const t = timeboxTestClient('focus')
  const view = render(<><Day client={t.client} name="badge"/><Day client={t.client} name="panel"/></>)
  await waitFor(() => expect(screen.getByLabelText('badge').textContent).not.toBe('pending'))
  expect(screen.getByLabelText('panel').textContent).toBe(screen.getByLabelText('badge').textContent)
  expect(t.called('timebox.day')).toHaveLength(1)
  view.unmount()
  render(<Day client={t.client} name="again"/>)
  // The confirmed plan shows at once; the remount revalidates in the background.
  expect(screen.getByLabelText('again').textContent).not.toBe('pending')
})

it('a command answer replaces the day read and asks `now` again', async () => {
  const t = timeboxTestClient('focus')
  const { result } = renderHook(() => ({ day: useTimeboxDay(t.client, '2026-11-09'), now: useTimeboxNow(t.client), commands: useTimeboxCommands(t.client) }))
  await waitFor(() => expect(result.current.day.plan).toBeTruthy())
  const before = result.current.day.plan!.revision
  const nowReads = t.called('timebox.now').length
  const blockId = result.current.now.now!.block!.id
  await act(async () => { await result.current.commands.run('timebox.complete', { blockId }) })
  expect(result.current.day.plan!.revision).toBeGreaterThan(before)
  await waitFor(() => expect(t.called('timebox.now').length).toBeGreaterThan(nowReads))
})

it('runs one write at a time and keeps the request ID until the host answers', async () => {
  const t = timeboxTestClient('focus')
  const { result } = renderHook(() => useTimeboxCommands(t.client))
  // An unknown outcome (no answer) keeps the ID for the retry.
  const call = t.client.call
  let attempts = 0
  t.client.call = (async (path: string, input?: unknown, requestId?: string) => {
    if (path === 'timebox.startNext' && attempts++ === 0) { t.calls.push({ path, input, requestId }); throw new CallError('連線中斷', false) }
    return call(path, input, requestId)
  }) as typeof call
  await act(async () => { await result.current.run('timebox.startNext', undefined) })
  expect(result.current.error).toBe('連線中斷')
  await act(async () => { await result.current.run('timebox.startNext', undefined) })
  const ids = t.called('timebox.startNext').map(entry => entry.requestId)
  expect(ids).toHaveLength(2)
  expect(ids[0]).toBe(ids[1])
  // A second write while one is in flight is not sent.
  let second: unknown = 'sent'
  await act(async () => {
    const first = result.current.run('timebox.reclassify', { itemId: 'task-timebox-ui', workClass: 'focus' })
    second = await result.current.run('timebox.reclassify', { itemId: 'task-timebox-ui', workClass: 'fragment' })
    await first
  })
  expect(second).toBeUndefined()
  expect(t.called('timebox.reclassify')).toHaveLength(1)
})

it('day view: a plan in a command answer confirms it at once; a projection or a saved item refreshes it, and timebox.day stays null', async () => {
  const t = timeboxTestClient('focus')
  const { result } = renderHook(() => ({
    today: useTimeboxDayView(t.client, '2026-11-09'), later: useTimeboxDayView(t.client, '2026-11-10'),
    laterDay: useTimeboxDay(t.client, '2026-11-10'), commands: useTimeboxCommands(t.client)
  }))
  await waitFor(() => expect(result.current.today.view?.planned).toBe(true))
  await waitFor(() => expect(result.current.later.view?.unplaced).toHaveLength(1))
  await waitFor(() => expect(result.current.laterDay.plan).toBeNull())
  const before = result.current.today.view!.plan.revision
  const item = { title: '伸展', estimateMinutes: 15, priority: 'low', deadline: { kind: 'none' }, complexity: 'low', fixedStart: 17 * 60 + 40, repeat: null } as const
  let applied: TimeboxEditResult | undefined
  await act(async () => { applied = await result.current.commands.run('timebox.addItem', { item }) })
  expect(applied?.kind).toBe('applied')
  // Set from the answer, before any read.
  expect(result.current.today.view!.plan.revision).toBe(before + 1)
  const reads = t.called('timebox.dayView').length
  await act(async () => { await result.current.commands.run('timebox.addItem', { item: { ...item, title: '整理發票', fixedStart: null }, date: '2026-11-10' }) })
  await waitFor(() => expect(result.current.later.view?.unplaced.map(entry => entry.title)).toEqual(['寫週報', '整理發票']))
  expect(t.called('timebox.dayView').length).toBeGreaterThan(reads)
  let projection: DayPlan | undefined
  await act(async () => { projection = await result.current.commands.run('timebox.removeBlock', { blockId: 'saved:free:weekly-report', date: '2026-11-10' }) })
  expect(projection?.revision).toBe(0)
  await waitFor(() => expect(result.current.later.view?.unplaced.map(entry => entry.title)).toEqual(['整理發票']))
  expect(result.current.later.view?.planned).toBe(false)
  expect(result.current.laterDay.plan).toBeNull()
})
