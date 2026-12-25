// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ load: vi.fn(), initialize: vi.fn(() => ({ name: 'atelier-push' })), send: vi.fn(), apps: vi.fn(() => []) }))
vi.mock('firebase-admin/app', () => { mock.load(); return { applicationDefault: () => 'adc', getApps: mock.apps, initializeApp: mock.initialize } })
vi.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mock.send }) }))
import { activate, type MobilePushTransport } from '../src/index'
let transport: MobilePushTransport
activate({ features: { register(id, value) { expect(id).toBe('mobile-push'); transport = value } } })
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })
// Routing data, APNs headers and error codes run through the real SDK in firebase-sdk-contract.test.ts.
it('requires an explicit project and initializes the named app with it, keeping the caller title', async () => {
  vi.stubEnv('ATELIER_FIREBASE_PROJECT_ID', '')
  expect(transport.configured()).toBe(false)
  vi.stubEnv('ATELIER_FIREBASE_PROJECT_ID', 'configured-project')
  expect(transport.configured()).toBe(true)
  expect(mock.load).not.toHaveBeenCalled()
  await transport.send('token', { taskId: 'task' }, '請選擇部署環境', '修正推播')
  expect(mock.load).toHaveBeenCalledOnce()
  expect(mock.initialize).toHaveBeenCalledWith({ credential: 'adc', projectId: 'configured-project' }, 'atelier-push')
  expect(mock.send.mock.calls[0][0].notification).toEqual({ title: '修正推播', body: '請選擇部署環境' })
})

it('redacts arbitrary diagnostics and retires only exact invalid tokens', () => {
  for (const code of ['app/', 'messaging/unavailable\n', 'messaging/中', 'app/abc1', null, 7, 'private/id']) {
    expect(transport.failure({ code })).toEqual({ code: 'delivery-failed', invalidToken: false })
  }
  for (const code of ['app/-', 'messaging/invalid-registration-tokens', 'app/invalid-registration-token', 'app/' + 'a'.repeat(8000)]) {
    expect(transport.failure({ code })).toEqual({ code, invalidToken: false })
  }
  const code = 'messaging/invalid-registration-token'
  expect(transport.failure({ code })).toEqual({ code, invalidToken: true })
})
