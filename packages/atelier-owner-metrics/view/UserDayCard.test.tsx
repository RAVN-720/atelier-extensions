// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { UserDayCard } from './UserDayCard'
import { ownersTestClient } from '@atelier-client/test-fixtures/owners-client'
import { userDayFixture } from '@atelier-client/test-fixtures/user-day'

afterEach(cleanup)
it('shows both dates, four parts, pending mood and every provisional deduction with chat navigation', async () => {
  const { client } = ownersTestClient(), open = vi.fn()
  render(<UserDayCard client={client} onOpenChat={open}/>)
  expect(await screen.findByText('今天到目前')).toBeVisible()
  expect(await screen.findByText('73')).toBeVisible()
  expect(screen.getByText('92')).toBeVisible()
  expect(screen.getByText('使用 2 次 · 投入 4 · 處理 2.5 小時 · 心情 55')).toBeVisible()
  expect(screen.getAllByText('尚未結算')).toHaveLength(2)
  expect(screen.getByText('2 則訊息還在判斷心情')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /回覆帶有不滿/ }))
  expect(open).toHaveBeenCalledWith('c2')
})
it('shows empty deductions and keeps confirmed scores during a slow refresh', async () => {
  const t = ownersTestClient()
  t.mock.owners.userDay = async ({ date }) => ({ ...userDayFixture(date), deductions: [], score: 100, moodPending: 0 })
  const view = render(<UserDayCard client={t.client}/>)
  expect(await screen.findByText('今天還沒有扣分')).toBeVisible()
  expect(screen.queryByRole('status', { name: '今天的分數' })).toBeNull()
  t.mock.owners.userDay = () => new Promise(() => {})
  view.unmount()
  render(<UserDayCard client={t.client}/>)
  expect(screen.getByText('今天還沒有扣分')).toBeVisible()
  expect(screen.getAllByText('100')).toHaveLength(2)
  expect(screen.queryByRole('status', { name: '今天的分數' })).toBeNull()
})
it('uses a first-load skeleton, then opens task and standalone form references', async () => {
  const t = ownersTestClient(), task = vi.fn(), ask = vi.fn()
  t.mock.owners.userDay = () => new Promise(() => {})
  const view = render(<UserDayCard client={t.client}/>)
  expect(screen.getByRole('status', { name: '今天的分數' })).toBeVisible()
  view.unmount()
  const report = { ...userDayFixture(), deductions: [
    { kind: 'slow' as const, points: 3, label: '任務等待過久', at: Date.now(), ref: { taskId: 't1' } },
    { kind: 'stale' as const, points: 5, label: '表單等待過久', at: Date.now(), ref: { interactionId: 'form1' } }
  ] }
  const call = vi.fn(async (path: string) => path === 'interaction.get' ? { id: 'form1', title: '表單', authority: 'daemon', kind: 'form' } : report)
  const client = { ...t.client, call } as typeof t.client
  render(<UserDayCard client={client} onOpenTask={task} onAsk={ask}/>)
  fireEvent.click(await screen.findByRole('button', { name: /任務等待過久/ }))
  expect(task).toHaveBeenCalledWith('t1')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /表單等待過久/ })) })
  await waitFor(() => expect(ask).toHaveBeenCalledWith(expect.objectContaining({ id: 'form1' })))
  expect(call).toHaveBeenCalledWith('interaction.get', { id: 'form1', authority: 'daemon' })
})

it('never opens a stale form after a newer navigation or unmount', async () => {
  const t = ownersTestClient(), task = vi.fn(), ask = vi.fn()
  const forms: Array<(value: unknown) => void> = []
  const report = { ...userDayFixture(), deductions: [
    { kind: 'slow' as const, points: 3, label: '任務等待過久', at: Date.now(), ref: { taskId: 't1' } },
    { kind: 'stale' as const, points: 5, label: '表單等待過久', at: Date.now(), ref: { interactionId: 'form1' } }
  ] }
  const call = vi.fn((path: string) => path === 'interaction.get' ? new Promise(resolve => forms.push(resolve)) : Promise.resolve(report))
  const client = { ...t.client, call } as typeof t.client
  const view = render(<UserDayCard client={client} onOpenTask={task} onAsk={ask}/>)
  fireEvent.click(await screen.findByRole('button', { name: /表單等待過久/ }))
  fireEvent.click(screen.getByRole('button', { name: /任務等待過久/ }))
  await act(async () => { forms[0]({ id: 'form1' }) })
  expect(task).toHaveBeenCalledWith('t1'); expect(ask).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /表單等待過久/ }))
  view.unmount()
  await act(async () => { forms[1]({ id: 'form1' }) })
  expect(ask).not.toHaveBeenCalled()
})
