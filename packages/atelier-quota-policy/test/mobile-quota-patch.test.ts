// @vitest-environment jsdom
import { afterEach,expect,it,vi } from 'vitest'
import { createElement } from 'react'
import userEvent from '@testing-library/user-event'
import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync,rmSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { initializeHttpAudit, closeHttpAudit } from '@atelier-daemon/http-security'
import { handleMobileApi } from '@atelier-daemon/mobile-api'
import { DEFAULT_QUOTA_SETTINGS,quotaSettingsPatch } from '@atelier-shared/quota'
import { getQuotaSettings,saveQuotaSettings } from '@atelier-main/quota-settings'
import { MobileQuotaPreferences } from '../view/MobileQuotaPreferences'
import { MobileClient } from '@atelier-mobile/client'
const mocks = vi.hoisted(() => ({ dispatch: vi.fn(), db: vi.fn() }))
vi.mock('@atelier-main/handlers', () => ({ dispatch: mocks.dispatch }))
vi.mock('@atelier-main/db', () => ({ getDb: mocks.db }))
vi.mock('@atelier-main/task-followup', () => ({ startTaskFollowUp: vi.fn(), sendTaskFollowUp: vi.fn(), taskFollowUpHistory: vi.fn() }))
vi.mock('@atelier-main/chat-turn', () => ({ runChatTurn: vi.fn(), validateChatSend: vi.fn() }))
vi.mock('@atelier-daemon/mobile-notifications', () => ({ mobileDevice: vi.fn(), mobilePushConfigured: () => false }))
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); mocks.dispatch.mockReset(); mocks.db.mockReset() })

it('actual mobile properties → client → HTTP allowlist → settings writer preserves a concurrent source edit and records one receipt per changed property', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mobile-quota-patch-')), db = new Database(':memory:')
  const token = 'synthetic-mobile-quota-only-token-1234567890'
  vi.stubEnv('ATELIER_DATA', root); vi.stubEnv('ATELIER_MOBILE_TOKEN', token)
  db.exec('CREATE TABLE mobile_receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,response TEXT,created_at INTEGER NOT NULL, procedure TEXT, voice_meta_json TEXT)')
  mocks.db.mockReturnValue({ $client: db })
  mocks.dispatch.mockImplementation(async (path: string, input?: unknown) => {
    if (path === 'system.quotaSettings') return getQuotaSettings()
    if (path === 'system.saveQuotaSettings') return saveQuotaSettings(input as never)
    throw new Error(`Unexpected fixture procedure ${path}`)
  })
  const server = createServer((req, res) => { void handleMobileApi(req, res).then(handled => { if (!handled) { res.writeHead(404); res.end() } }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    await initializeHttpAudit(root)
    saveQuotaSettings(DEFAULT_QUOTA_SETTINGS)
    const client = new MobileClient({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token })
    render(createElement(MobileQuotaPreferences, { client }))
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Codex 重置前 4 小時自動衝刺/ }))
    await user.click(screen.getByRole('option', { name: '關閉' }))
    await screen.findByText('已儲存')
    await user.click(screen.getByRole('button', { name: /^剩餘低於/ }))
    const percent = await screen.findByRole('textbox', { name: '剩餘低於（%）' })
    saveQuotaSettings({ secondaryHome: '/synthetic/new-source', sprintAutoClaudeEnabled: false })
    fireEvent.change(percent, { target: { value: '15' } })
    fireEvent.keyDown(percent, { key: 'Enter' })
    await screen.findByText('已儲存')
    expect(getQuotaSettings()).toMatchObject({ secondaryHome: '/synthetic/new-source', lowRemainingPercent: 15, sprintAutoCodexEnabled: false, sprintAutoClaudeEnabled: false })
    expect(JSON.parse(readFileSync(join(root, 'quota-settings.json'), 'utf8'))).toMatchObject({ secondaryHome: '/synthetic/new-source', lowRemainingPercent: 15, sprintAutoCodexEnabled: false, sprintAutoClaudeEnabled: false })
    await waitFor(() => expect(db.prepare('SELECT count(*) AS n FROM mobile_receipts').get()).toEqual({ n: 2 }))
    const writes = mocks.dispatch.mock.calls.filter(([path]) => path === 'system.saveQuotaSettings')
    expect(writes).toHaveLength(2)
    expect(writes[0][1]).toEqual(quotaSettingsPatch({ ...DEFAULT_QUOTA_SETTINGS, sprintAutoCodexEnabled: false }, ['sprintAutoCodexEnabled']))
    expect(writes[1][1]).toEqual(quotaSettingsPatch({ ...DEFAULT_QUOTA_SETTINGS, lowRemainingPercent: 15, sprintAutoCodexEnabled: false }, ['lowRemainingPercent']))
    expect(screen.queryByRole('alert')).toBeNull()
    const bytes = readFileSync(join(root, 'quota-settings.json'), 'utf8')
    await expect(client.call('system.saveQuotaSettings', { lowRemainingPercent: 101, patchKeys: ['lowRemainingPercent'] }, 'invalid-patch')).rejects.toThrow('Percentages')
    expect(readFileSync(join(root, 'quota-settings.json'), 'utf8')).toBe(bytes)
    expect(db.prepare('SELECT count(*) AS n FROM mobile_receipts').get()).toEqual({ n: 2 })
    await client.call('system.saveQuotaSettings', { lowRemainingPercent: 14, patchKeys: ['lowRemainingPercent'] }, 'partial-patch')
    expect(getQuotaSettings()).toMatchObject({ secondaryHome: '/synthetic/new-source', lowRemainingPercent: 14 })
    expect(db.prepare('SELECT count(*) AS n FROM mobile_receipts').get()).toEqual({ n: 3 })
  } finally { cleanup(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await closeHttpAudit(); db.close(); rmSync(root, { recursive: true, force: true }) }
})
