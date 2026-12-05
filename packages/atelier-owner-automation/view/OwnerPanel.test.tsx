// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OwnerPanel } from './OwnerPanel'
import { ownerStatusFixture } from '@atelier-client/test-fixtures/atelier-owner'
import { ownerMock } from '@atelier-client/atelier-owner-mock'
import { type OwnerAPI } from '@atelier-client/atelier-owner-transport'
import { CallError } from '@atelier-client/transport'

afterEach(() => { cleanup(); vi.useRealTimers() })
const panel = (owner: OwnerAPI = ownerMock(ownerStatusFixture()), props: Partial<Parameters<typeof OwnerPanel>[0]> = {}) =>
  render(<OwnerPanel owner={owner} disabled={false} revision={0} onOpenChat={vi.fn()} {...props}/>)

it('shows the owner state and each bet with Chinese counter, status and verdict labels', async () => {
  panel()
  const section = await screen.findByRole('region', { name: 'Owner' })
  expect(await within(section).findByText('目標：KPI 持續提升')).toBeVisible()
  const facts = within(section).getByRole('list', { name: 'Owner 狀態' })
  expect(within(facts).getByText('2/4')).toBeVisible()
  expect(within(facts).getByText(/· 手動$/)).toBeVisible()
  expect(within(facts).getByText('5')).toBeVisible()
  const landed = within(section).getByRole('listitem', { name: /改善項目：退役孤兒 workflow/ })
  expect(within(landed).getByText(/^可避免的提問 · 已上線・等待驗收 · 驗收日 /)).toBeVisible()
  expect(within(landed).queryByText('有效')).toBeNull()
  const closed = within(section).getByRole('listitem', { name: /改善項目：Review stage/ })
  expect(within(closed).getByText(/^重試次數 · 已結案 · 驗收日 /)).toBeVisible()
  expect(within(closed).getByText('有效')).toBeVisible()
  expect(within(closed).getByText('上線前 7 天 每次 stage 0.3 次（18/60）')).toBeVisible()
  expect(within(closed).getByText('→ 上線後 7 天 每次 stage 0.12 次（7/58）')).toBeVisible()
  expect(within(section).getByText('b344c50')).toBeVisible()
})

it('hides the section when the daemon has no owner procedures', async () => {
  const owner = ownerMock(ownerStatusFixture())
  owner.status = vi.fn().mockRejectedValue(new CallError('主機版本尚未支援這項操作。請更新主機後重試，內容已保留。', true))
  panel(owner)
  await waitFor(() => expect(owner.status).toHaveBeenCalled())
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Owner' })).toBeNull())
  expect(screen.queryByText(/主機版本尚未支援/)).toBeNull()
})

it('keeps the confirmed owner state when a refresh fails and reports only a lasting failure', async () => {
  const owner = ownerMock(ownerStatusFixture())
  vi.useFakeTimers()
  let view!: ReturnType<typeof panel>
  await act(async () => { view = panel(owner) })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole('listitem', { name: /改善項目：退役孤兒 workflow/ })).toBeVisible()
  owner.status = vi.fn().mockRejectedValue(new Error('daemon offline'))
  view.rerender(<OwnerPanel owner={owner} disabled={false} revision={1} onOpenChat={vi.fn()}/>)
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(owner.status).toHaveBeenCalled()
  expect(screen.getByRole('listitem', { name: /改善項目：退役孤兒 workflow/ })).toBeVisible()
  expect(screen.queryByText(/Owner 狀態暫時無法讀取/)).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(screen.getByText('Owner 狀態暫時無法讀取：daemon offline。以下是上次讀到的內容。')).toBeVisible()
  expect(screen.getByRole('listitem', { name: /改善項目：Review stage/ })).toBeVisible()
})

it('opens the owner conversation through its host', async () => {
  const owner = ownerMock(ownerStatusFixture())
  const onOpenChat = vi.fn()
  panel(owner, { onOpenChat })
  const section = await screen.findByRole('region', { name: 'Owner' })
  fireEvent.click(await within(section).findByRole('button', { name: 'Owner 對話' }))
  const { conversationId } = await owner.openChat()
  await waitFor(() => expect(onOpenChat).toHaveBeenCalledWith(conversationId))
})
