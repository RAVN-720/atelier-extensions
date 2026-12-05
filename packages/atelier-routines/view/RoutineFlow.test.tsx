// @vitest-environment jsdom

import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { routineTestClient } from './routine-test-client'
import type { RoutineScenario } from './routine-mock'
import { ROUTINE_ID } from './routine-mock'
import { RoutineFlow } from './RoutineFlow'

const TODAY = '2026-11-09'

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  // The hologram's frame loop is its own suite's business; here it never runs.
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

function mount(scenario: RoutineScenario = 'progress') {
  const t = routineTestClient(scenario)
  const onClose = vi.fn()
  const view = render(<StrictMode><RoutineFlow client={t.client} routineId={ROUTINE_ID} date={TODAY} today at={new Date(2026, 10, 9, 7, 38).getTime()} onClose={onClose}/></StrictMode>)
  return { ...t, onClose, view }
}
const step = (name: string) => screen.getByRole('region', { name })
const tick = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })

it('a tick shows at once, sends routine.check with a request ID, and keeps the host\'s answer', async () => {
  const t = mount()
  await screen.findByRole('heading', { name: '晨間例行', level: 1 })
  const call = t.client.call
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  t.client.call = (async (path: string, input?: unknown, requestId?: string) => {
    if (path === 'routine.check') await held
    return call(path, input, requestId)
  }) as typeof call
  fireEvent.click(tick('大腿前側伸展'))
  // Optimistic: pressed before the host answers.
  expect(tick('大腿前側伸展').getAttribute('aria-pressed')).toBe('true')
  release()
  await waitFor(() => expect(t.called('routine.check')).toHaveLength(1))
  const [sent] = t.called('routine.check')
  expect(sent.input).toEqual({ routineId: ROUTINE_ID, date: TODAY, itemId: 'cool-1', done: true })
  expect(sent.requestId).toBeTruthy()
  await waitFor(() => expect(tick('大腿前側伸展').getAttribute('aria-pressed')).toBe('true'))
})

it('a refused tick goes back and says so', async () => {
  const t = mount()
  await screen.findByRole('heading', { name: '晨間例行', level: 1 })
  t.fail('routine.check', '主機拒絕了')
  fireEvent.click(tick('大腿後側伸展'))
  expect(tick('大腿後側伸展').getAttribute('aria-pressed')).toBe('true')
  expect(await screen.findByText('沒有存到：主機拒絕了')).toBeTruthy()
  expect(tick('大腿後側伸展').getAttribute('aria-pressed')).toBe('false')
})

it('the footer primary becomes 完成晨間例行 once every step is done, then opens the done screen', async () => {
  const t = mount()
  await screen.findByRole('heading', { name: '晨間例行', level: 1 })
  await act(async () => { await t.client.call('routine.finishStep', { routineId: ROUTINE_ID, date: TODAY, stepId: 'main' }) })
  // A guided check step can still be ticked by hand.
  expect(await screen.findByRole('button', { name: '開始跟練收操' })).toBeTruthy()
  for (const name of ['大腿前側伸展', '大腿後側伸展', '胸口打開伸展']) fireEvent.click(tick(name))
  const primary = await screen.findByRole('button', { name: '完成晨間例行' })
  await waitFor(() => expect(t.called('routine.check')).toHaveLength(3))
  expect(screen.queryByRole('button', { name: '跳過這步' })).toBeNull()
  fireEvent.click(primary)
  expect(await screen.findByRole('heading', { name: '今天的晨間例行做完了' })).toBeTruthy()
})

it('guided training: ready → work → rest → … → finished calls routine.finishStep once; pause and skip are local', async () => {
  const t = mount()
  await screen.findByRole('button', { name: '開始跟練主課表' })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  fireEvent.click(screen.getByRole('button', { name: '開始跟練主課表' }))
  await screen.findByRole('heading', { name: '主課表', level: 1 })
  const number = () => screen.getByRole('timer').textContent
  const advance = (seconds: number) => act(() => { for (let i = 0; i < seconds * 5; i++) vi.advanceTimersByTime(200) })
  expect(screen.getByText('準備')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '第一個：深蹲' })).toBeTruthy()
  expect(number()).toBe('5')
  advance(2)
  expect(number()).toBe('3')
  // Pause holds the countdown.
  fireEvent.click(screen.getByRole('button', { name: '暫停' }))
  advance(10)
  expect(number()).toBe('3')
  fireEvent.click(screen.getByRole('button', { name: '繼續' }))
  advance(3)
  expect(screen.getByText('第 1 輪 · 動作 1 / 4')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '深蹲' })).toBeTruthy()
  expect(number()).toBe('40')
  expect(screen.getByRole('img', { name: '全息示範：深蹲' })).toBeTruthy()
  expect(screen.getByText('跟著做')).toBeTruthy()
  // Skip ends the move: the rest previews the next one.
  fireEvent.click(screen.getByRole('button', { name: '跳過' }))
  expect(screen.getByText('休息')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '下一個：跪姿伏地挺身' })).toBeTruthy()
  expect(screen.getByText('下一個動作預覽')).toBeTruthy()
  expect(number()).toBe('20')
  advance(20)
  expect(screen.getByText('第 1 輪 · 動作 2 / 4')).toBeTruthy()
  expect(t.called('routine.finishStep')).toHaveLength(0)
  advance(8 * 60)
  vi.useRealTimers()
  expect(await screen.findByRole('heading', { name: '主課表做完了' })).toBeTruthy()
  expect(screen.getByText('2 輪、8 個動作。下一步：收操 2 分。')).toBeTruthy()
  await waitFor(() => expect(t.called('routine.finishStep')).toHaveLength(1))
  expect(t.called('routine.finishStep')[0].input).toEqual({ routineId: ROUTINE_ID, date: TODAY, stepId: 'main' })
  fireEvent.click(screen.getByRole('button', { name: '繼續：收操' }))
  await waitFor(() => expect(step('主課表').dataset.state).toBe('done'))
  expect(t.called('routine.finishStep')).toHaveLength(1)
})

const startCooldown = async (t: ReturnType<typeof mount>) => {
  await screen.findByRole('heading', { name: '晨間例行', level: 1 })
  await act(async () => { await t.client.call('routine.finishStep', { routineId: ROUTINE_ID, date: TODAY, stepId: 'main' }) })
  await screen.findByRole('button', { name: '開始跟練收操' })
}
const advance = (seconds: number) => act(() => { for (let i = 0; i < seconds * 5; i++) vi.advanceTimersByTime(200) })
const checkedIds = (t: ReturnType<typeof mount>) => t.called('routine.check').map(entry => (entry.input as { itemId: string }).itemId)

it('guided check step: the hologram leads each item in turn, ticking it as it runs out, then finishes the step', async () => {
  const t = mount()
  await startCooldown(t)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  fireEvent.click(screen.getByRole('button', { name: '開始跟練收操' }))
  await screen.findByRole('heading', { name: '收操', level: 1 })
  expect(screen.getByText('晨間例行 · 第 2 週')).toBeTruthy()
  expect(screen.getByRole('img', { name: '已完成 0 / 3 個動作' })).toBeTruthy()
  expect(screen.getByText('準備')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '第一個：大腿前側伸展' })).toBeTruthy()
  expect(screen.getByRole('img', { name: '全息示範：大腿前側伸展' })).toBeTruthy()
  advance(5)
  expect(screen.getByText('動作 1 / 3')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '大腿前側伸展' })).toBeTruthy()
  expect(screen.getByText('手抓腳背把腳跟拉向臀部，膝蓋併攏，左右各半')).toBeTruthy()
  expect(screen.getByText('下一個：大腿後側伸展')).toBeTruthy()
  expect(screen.getByRole('timer').textContent).toBe('40')
  advance(40)
  expect(screen.getByText('動作 2 / 3')).toBeTruthy()
  await act(async () => {})
  expect(checkedIds(t)).toEqual(['cool-1'])
  advance(40)
  expect(screen.getByText('動作 3 / 3')).toBeTruthy()
  expect(screen.getByText('最後一個動作')).toBeTruthy()
  expect(screen.getByRole('img', { name: '全息示範：胸口打開伸展' })).toBeTruthy()
  advance(40)
  vi.useRealTimers()
  expect(await screen.findByRole('heading', { name: '收操做完了' })).toBeTruthy()
  expect(screen.getByText('3 個動作。每一步都做了。')).toBeTruthy()
  await waitFor(() => expect(checkedIds(t)).toEqual(['cool-1', 'cool-2', 'cool-3']))
  await waitFor(() => expect(t.called('routine.finishStep').filter(entry => (entry.input as { stepId: string }).stepId === 'cool').length).toBeLessThanOrEqual(1))
  fireEvent.click(screen.getByRole('button', { name: '看今天的結果' }))
  expect(await screen.findByRole('heading', { name: '今天的晨間例行做完了' })).toBeTruthy()
})

it('結束 leaves training without finishing; Esc goes back one screen', async () => {
  const t = mount()
  fireEvent.click(await screen.findByRole('button', { name: '開始跟練主課表' }))
  await screen.findByRole('heading', { name: '主課表', level: 1 })
  fireEvent.click(screen.getByRole('button', { name: '結束' }))
  await screen.findByRole('heading', { name: '晨間例行', level: 1 })
  expect(t.called('routine.finishStep')).toHaveLength(0)
  fireEvent.keyDown(screen.getByRole('button', { name: '開始跟練主課表' }), { key: 'Escape' })
  expect(t.onClose).toHaveBeenCalledTimes(1)
})

it('keeps the confirmed checklist through a failed refresh', async () => {
  const t = mount()
  await screen.findByRole('heading', { name: '晨間例行', level: 1 })
  t.fail('routine.day')
  await act(async () => { t.change() })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(step('主課表').dataset.state).toBe('current')
  expect(screen.queryByRole('status', { name: '例行清單' })).toBeNull()
})
