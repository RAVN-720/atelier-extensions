// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { bus } from '@atelier-main/bus'
import { initDb, getDb } from '@atelier-main/db'
import { getBudgetSnapshot } from '@atelier-main/budget'
import { startQuotaMonitor, QUOTA_POLL_MS } from '@atelier-main/quota-monitor'
// The current host also checks interactive logins during polling.
vi.mock('@atelier-main/claude-control', async importOriginal => ({
  ...await importOriginal<typeof import('@atelier-main/claude-control')>(),
  readClaudeLoginWindow: vi.fn(async () => null)
}))
vi.mock('@atelier-main/claude-login-watch', async importOriginal => ({
  ...await importOriginal<typeof import('@atelier-main/claude-login-watch')>(),
  notifyClaudeLogins: vi.fn()
}))
vi.mock('@atelier-main/budget', () => ({ getBudgetSnapshot: vi.fn(), consumeQuotaReset: vi.fn(), retryCodexQuotaReadings: vi.fn(async () => {}), probeExpiredAccounts: vi.fn(async () => {}) }))
vi.mock('@atelier-main/provider-models', () => ({ refreshAccountModels: vi.fn(async () => {}) }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })
it('polls and emits on the daemon bus without a renderer; restart retains deduplication', async () => {
  vi.useFakeTimers()
  const now = Date.UTC(2026, 9, 4); vi.setSystemTime(now)
  const path = mkdtempSync(join(tmpdir(), 'quota-loop-')); vi.stubEnv('ATELIER_DATA', path); initDb()
  vi.mocked(getBudgetSnapshot).mockImplementation(async () => ({ automationCapPercent: 90, reservedPercent: 10, checkedAt: Date.now(), schedulablePoints: 0,
    providers: [{ id: 'claude', name: 'Claude Max', accountKey: 'claude-test', connected: true, status: 'healthy', weekly: { name: 'Weekly', usedPercent: 90, resetsAt: null, resetAtMs: now + 86400000 }, session: null, extraLimits: [], schedulablePoints: 0, error: null }] }))
  const received = vi.fn(); const unsubscribe = bus.onEvent(received)
  let stop = startQuotaMonitor()
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(received).toHaveBeenCalledTimes(2)
    expect(received.mock.calls[0][0]).toMatchObject({ channel: 'quota:attention', payload: { accountName: 'Claude Max', remainingPercent: 10 } })
    await vi.advanceTimersByTimeAsync(QUOTA_POLL_MS)
    expect(getBudgetSnapshot).toHaveBeenCalledTimes(2)
    expect(getDb().$client.prepare('SELECT COUNT(*) AS n FROM quota_samples').get()).toEqual({ n: 2 })
    expect(received).toHaveBeenCalledTimes(2)
    stop(); stop = startQuotaMonitor()
    await vi.advanceTimersByTimeAsync(0)
    expect(received).toHaveBeenCalledTimes(2)
  } finally { stop(); unsubscribe(); getDb().$client.close(); rmSync(path, { recursive: true, force: true }) }
})
