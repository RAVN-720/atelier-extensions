// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ initialize: vi.fn(() => ({ name: 'atelier-push' })), send: vi.fn(), apps: vi.fn(() => []) }))
vi.mock('firebase-admin/app', () => ({ applicationDefault: () => 'adc', getApps: mock.apps, initializeApp: mock.initialize }))
vi.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mock.send }) }))
import { deliverFirebase, mobilePushConfigured } from '../src/firebase-push'
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })
// Routing data, APNs headers and error codes run through the real SDK in firebase-sdk-contract.test.ts.
it('requires an explicit project and initializes the named app with it, keeping the caller title', async () => {
  vi.stubEnv('ATELIER_FIREBASE_PROJECT_ID', '')
  expect(mobilePushConfigured()).toBe(false)
  vi.stubEnv('ATELIER_FIREBASE_PROJECT_ID', 'configured-project')
  expect(mobilePushConfigured()).toBe(true)
  await deliverFirebase('token', { taskId: 'task' }, '請選擇部署環境', '修正推播')
  expect(mock.initialize).toHaveBeenCalledWith({ credential: 'adc', projectId: 'configured-project' }, 'atelier-push')
  expect(mock.send.mock.calls[0][0].notification).toEqual({ title: '修正推播', body: '請選擇部署環境' })
})
