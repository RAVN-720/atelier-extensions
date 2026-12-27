// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileQuotaPreferences } from '../view/MobileQuotaPreferences'
import { QuotaSprintControls, quotaSprintLabel } from '../view/QuotaSprintControls'
import { QuotaReminders } from '../view/QuotaReminders'
import { DEFAULT_QUOTA_SETTINGS } from '../src/shared/quota'
import { mergeQuotaSettings } from '@atelier-shared/quota'
import { StrictMode, useState } from 'react'
import type { BudgetProvider, BudgetSnapshot } from '../src/shared/quota'
afterEach(cleanup)
const thresholdInput = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^剩餘低於/ }))
  return screen.findByRole('textbox', { name: '剩餘低於（%）' })
}
const saveThreshold = async () => {
  const input = await thresholdInput()
  fireEvent.change(input, { target: { value: '15' } })
  fireEvent.keyDown(input, { key: 'Enter' })
}
it('edits thresholds in a popover, cancels on Escape and saves only the changed field on blur', async () => {
  const call = vi.fn().mockResolvedValue(DEFAULT_QUOTA_SETTINGS)
  render(<QuotaReminders client={{ call }}/>)
  await screen.findByRole('button', { name: /^剩餘低於/ })
  expect(screen.queryByRole('textbox')).toBeNull()
  const input = await thresholdInput()
  fireEvent.change(input, { target: { value: '15' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.queryByRole('textbox')).toBeNull()
  const retry = await thresholdInput()
  expect((retry as HTMLInputElement).value).toBe('20')
  fireEvent.change(retry, { target: { value: '19' } })
  fireEvent.blur(retry)
  await waitFor(() => expect(call).toHaveBeenCalledWith('system.saveQuotaSettings', expect.objectContaining({ lowRemainingPercent: 19, patchKeys: ['lowRemainingPercent'] }), expect.any(String)))
  expect(call.mock.calls.filter(([path]) => path === 'system.saveQuotaSettings')).toHaveLength(1)
})

it('notification save preserves the account source changed on another client while the form was open', async () => {
  let stored = { ...DEFAULT_QUOTA_SETTINGS }
  const call = vi.fn(async (path: string, value?: unknown) => path === 'system.quotaSettings' ? { ...stored } : (stored = mergeQuotaSettings(value as never, () => stored)))
  render(<MobileQuotaPreferences client={{ call }}/>)
  const threshold = await thresholdInput()
  stored = { ...stored, secondaryHome: '/synthetic/changed-on-desktop' }
  fireEvent.change(threshold, { target: { value: '15' } }); fireEvent.keyDown(threshold, { key: 'Enter' })
  await screen.findByText('已儲存')
  expect(stored).toMatchObject({ secondaryHome: '/synthetic/changed-on-desktop', lowRemainingPercent: 15 })
})


it.each([false, true])('retries an uncertain save with the same receipt and payload (definitive=%s)', async definitive => {
  const call = vi.fn().mockResolvedValueOnce(DEFAULT_QUOTA_SETTINGS)
    .mockRejectedValueOnce(Object.assign(new Error('offline'), { definitive }))
    .mockResolvedValueOnce(DEFAULT_QUOTA_SETTINGS)
  render(<MobileQuotaPreferences client={{ call }}/>)
  await saveThreshold()
  await screen.findByRole('alert')
  if (definitive) await saveThreshold()
  else fireEvent.click(screen.getByRole('button', { name: '確認上次變更' }))
  await screen.findByText('已儲存')
  const writes = call.mock.calls.filter(([path]) => path === 'system.saveQuotaSettings')
  expect(writes).toHaveLength(2)
  expect(writes[1][1]).toEqual(writes[0][1])
  if (definitive) expect(writes[1][2]).not.toBe(writes[0][2])
  else expect(writes[1][2]).toBe(writes[0][2])
})
it.each(['codex', 'claude'] as const)('keeps confirmed %s sprint readable on failure and commits retry', async provider => {
  const initial = { providers: [{ id: provider === 'codex' ? 'codex-primary' : 'claude', name: provider }], sprintMode: 'auto' } as BudgetSnapshot
  const write = vi.fn().mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(undefined)
  const scope = {}
  function Fixture() {
    const [snapshot, setSnapshot] = useState(initial)
    return <QuotaSprintControls snapshot={snapshot} scope={scope} provider={provider} onChange={async (mode, selected) => {
      await write(mode, selected); setSnapshot({ ...snapshot, sprintModes: { codex: 'auto', claude: 'auto', [selected]: mode } })
    }}/>
  }
  render(<Fixture/>);
  fireEvent.click(screen.getByRole('button', { name: '開啟' }))
  await screen.findByRole('alert')
  expect(screen.getByRole('button', { name: '自動' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '開啟' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '開啟' }).getAttribute('aria-pressed')).toBe('true'))
  expect(write).toHaveBeenLastCalledWith('on', provider)
  expect(screen.queryByRole('alert')).toBeNull()
})

const twoProviders = { providers: [{ id: 'codex-primary', name: 'Codex' }, { id: 'claude', name: 'Claude' }], sprintModes: { codex: 'auto', claude: 'auto' } } as BudgetSnapshot

it('rejects duplicate sprint clicks while a choice saves and keeps the confirmed mode', async () => {
  let answer!: () => void
  const write = vi.fn(() => new Promise<void>(resolve => { answer = resolve }))
  render(<StrictMode><QuotaSprintControls snapshot={twoProviders} scope={{}} provider="codex" onChange={write}/></StrictMode>)
  fireEvent.click(screen.getByRole('button', { name: '開啟' }))
  fireEvent.click(screen.getByRole('button', { name: '開啟' }))
  expect(write).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: '自動' }).getAttribute('aria-pressed')).toBe('true')
  await act(async () => answer())
  expect((screen.getByRole('button', { name: '開啟' }) as HTMLButtonElement).disabled).toBe(false)
})

it.each(['scope', 'provider', 'unmount'] as const)('isolates a pending sprint choice across a change of %s', async change => {
  let answer!: () => void
  const write = vi.fn(() => new Promise<void>(resolve => { answer = resolve }))
  const first = {}, second = {}
  const view = render(<QuotaSprintControls snapshot={twoProviders} scope={first} provider="codex" onChange={write}/>)
  fireEvent.click(screen.getByRole('button', { name: '開啟' }))
  expect(write).toHaveBeenCalledTimes(1)
  if (change === 'unmount') { view.unmount(); render(<QuotaSprintControls snapshot={twoProviders} scope={second} provider="codex" onChange={write}/>) }
  else view.rerender(<QuotaSprintControls snapshot={twoProviders} scope={change === 'scope' ? second : first} provider={change === 'provider' ? 'claude' : 'codex'} onChange={write}/>)
  const group = within(screen.getByRole('group', { name: `${change === 'provider' ? 'Claude' : 'Codex'} 衝刺模式選擇` }))
  expect((group.getByRole('button', { name: '開啟' }) as HTMLButtonElement).disabled).toBe(false)
  await act(async () => answer())
  expect(group.getByRole('button', { name: '自動' }).getAttribute('aria-pressed')).toBe('true')
  expect((group.getByRole('button', { name: '開啟' }) as HTMLButtonElement).disabled).toBe(false)
  expect(screen.queryByRole('status')).toBeNull()
})

it('keeps confirmed quota reminders when returning before the host responds', async () => {
  let pending = false
  const call = vi.fn(async (path: string) => path === 'system.quotaSettings' && pending ? new Promise(() => {}) : { ...DEFAULT_QUOTA_SETTINGS })
  const client = { call } as never
  const view = render(<QuotaReminders client={client}/>)
  await screen.findByRole('button', { name: /^重設前幾小時提醒/ })
  view.unmount()
  pending = true
  render(<QuotaReminders client={client}/>)
  expect(screen.getByRole('button', { name: /^重設前幾小時提醒/ })).toBeTruthy()
})

it('selects active and blocked labels ahead of stale schedule metadata', () => {
  const provider = { name: 'Example', sprint: {
    active: true, source: 'manual', until: null, autoStartsAt: 0, blocked: 'unreadable'
  } } as BudgetProvider
  expect(quotaSprintLabel(provider)).toBe('Example：手動衝刺中')
  const sprint = provider.sprint!
  sprint.until = 0
  expect(quotaSprintLabel(provider)).toMatch(/^Example：手動衝刺中，到 .+ 重置$/)
  sprint.source = 'auto'
  expect(quotaSprintLabel(provider)).toMatch(/^Example：自動衝刺中，到 .+ 重置$/)
  sprint.active = false
  expect(quotaSprintLabel(provider)).toBe('Example：讀不到額度，暫不衝刺')
  sprint.blocked = 'exhausted'
  expect(quotaSprintLabel(provider)).toBe('Example：額度已用完，無法衝刺')
  sprint.blocked = 'no_reset'
  expect(quotaSprintLabel(provider)).toBe('Example：重置時間未知，暫不衝刺')
  sprint.blocked = null
  expect(quotaSprintLabel(provider)).toMatch(/^Example：每週額度重置前 4 小時（.+）自動開啟衝刺$/)
  sprint.autoStartsAt = null
  expect(quotaSprintLabel(provider)).toBe('Example：未開啟衝刺，使用一般限制')
})
