// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { routineTestClient } from './routine-test-client'
import { PROPOSAL_CHAT, PROPOSAL_ID } from './routine-mock'
import { RoutineProposals } from './RoutineProposalCard'

beforeEach(() => Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }))
afterEach(cleanup)

it('shows the chat\'s proposal and 加入例行 accepts it, leaving a confirmation line', async () => {
  const t = routineTestClient('progress')
  render(<RoutineProposals client={t.client} chatId={PROPOSAL_CHAT}/>)
  const card = await screen.findByRole('article', { name: '例行提案：晨間例行' })
  expect(within(card).getByText('每天 07:30 · 約 11 分 · 手機和桌面提醒')).toBeTruthy()
  expect(within(card).getByText('主課表跟練：深蹲、伏地挺身、開合跳、棒式')).toBeTruthy()
  expect(within(card).getByText('主課表每週加量：1 輪 → 2 輪 → 3 輪 → 第 4 週換跳躍深蹲。')).toBeTruthy()
  expect(within(card).getByText('想改時間或動作，直接在這裡跟我說。')).toBeTruthy()
  // Changes go through the chat: no edit control.
  expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['加入例行'])
  expect(t.called('routine.list')[0].input).toEqual({ status: 'proposed', chatId: PROPOSAL_CHAT })

  fireEvent.click(within(card).getByRole('button', { name: '加入例行' }))
  expect(await screen.findByText('已加入例行：晨間例行，每天 07:30 提醒你。')).toBeTruthy()
  expect(screen.queryByRole('article')).toBeNull()
  const [accept] = t.called('routine.accept')
  expect(accept.input).toEqual({ id: PROPOSAL_ID })
  expect(accept.requestId).toBeTruthy()
})

it('a refused accept keeps the card and says why; other chats show nothing', async () => {
  const t = routineTestClient('progress')
  t.fail('routine.accept', '例行已經不存在')
  const view = render(<RoutineProposals client={t.client} chatId={PROPOSAL_CHAT}/>)
  fireEvent.click(await screen.findByRole('button', { name: '加入例行' }))
  expect(await screen.findByText('沒有加入：例行已經不存在')).toBeTruthy()
  expect(screen.getByRole('article', { name: '例行提案：晨間例行' })).toBeTruthy()
  view.unmount()
  render(<RoutineProposals client={t.client} chatId="c2"/>)
  await waitFor(() => expect(t.called('routine.list').some(call => (call.input as { chatId: string }).chatId === 'c2')).toBe(true))
  expect(screen.queryByRole('article')).toBeNull()
})
