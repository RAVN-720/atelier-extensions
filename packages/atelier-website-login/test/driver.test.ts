import { afterEach, describe, expect, it, vi } from 'vitest'
import { websiteLoginDriver, type WebsiteLoginSession } from '../src/index'
afterEach(() => vi.useRealTimers())
describe('website login orchestration', () => {
  it.each(['ready', 'signed-in', 'waiting', 'wrong-origin'] as const)('handles %s without receiving credentials', async state => {
    vi.useFakeTimers()
    const session: WebsiteLoginSession = { prepare: vi.fn(async () => {}), inspect: vi.fn(async () => ({ state })), submit: vi.fn(async () => {}) }
    const done = websiteLoginDriver.run(session).then(() => true, () => false)
    await vi.runAllTimersAsync()
    expect(await done).toBe(state === 'ready' || state === 'signed-in')
    expect(session.submit).toHaveBeenCalledTimes(state === 'ready' ? 1 : 0)
  })
})
