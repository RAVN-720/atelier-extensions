import { afterEach, describe, expect, it, vi } from 'vitest'
import { websiteLoginDriver } from '../dist/index.cjs'
afterEach(() => vi.useRealTimers())
describe('website login orchestration', () => {
  it.each(['ready', 'signed-in', 'waiting', 'wrong-origin'] as const)('handles %s without receiving credentials', async state => {
    vi.useFakeTimers()
    const session = { prepare: vi.fn(async () => {}), inspect: vi.fn(async () => ({ state })), submit: vi.fn(async () => {}) }
    const done = websiteLoginDriver.run(session).then(() => true, () => false)
    await vi.runAllTimersAsync()
    expect(await done).toBe(state === 'ready' || state === 'signed-in')
    expect(session.prepare).toHaveBeenCalledTimes(1)
    expect(session.inspect).toHaveBeenCalledTimes(state === 'ready' ? 1 : 30)
    expect(session.submit).toHaveBeenCalledTimes(state === 'ready' ? 1 : 0)
  })
})

it('rejects a persistent redirect after the final wait without submitting', async () => {
  vi.useFakeTimers()
  const submit = vi.fn(), start = Date.now()
  const settled = websiteLoginDriver.run({ prepare: async () => {}, inspect: async () => ({ state: 'wrong-origin' }), submit })
    .catch((error: Error) => error.message)
  await vi.runAllTimersAsync()
  expect(Date.now() - start).toBe(6000)
  expect(await settled).toContain('網站跳到另一個 origin')
  expect(submit).not.toHaveBeenCalled()
})
