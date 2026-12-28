// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { activate } from '../rust/sdk.mjs'
import { register, type MobilePushTransport } from '../rust/transport.mjs'

const mock = { load: vi.fn(), initialize: vi.fn(() => ({ name: 'atelier-push' })), send: vi.fn(), apps: vi.fn(() => []) }
let transport: MobilePushTransport
const context = { features: { register(id: string, value: MobilePushTransport) { expect(id).toBe('mobile-push'); transport = value } } }
activate(context)
const installed = transport!
register(context, async () => {
  mock.load()
  return [
    { applicationDefault: () => 'adc', getApps: mock.apps, initializeApp: mock.initialize },
    { getMessaging: () => ({ send: mock.send }) }
  ]
})
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })
// Routing data, APNs headers and error codes run through the real SDK in firebase-sdk-contract.test.ts.
it('requires an explicit project and initializes the named app with it, keeping the caller title', async () => {
  vi.stubEnv('ATELIER_FIREBASE_PROJECT_ID', '')
  expect(installed.configured()).toBe(false)
  expect(transport.configured()).toBe(false)
  vi.stubEnv('ATELIER_FIREBASE_PROJECT_ID', 'configured-project')
  expect(installed.configured()).toBe(true)
  expect(transport.configured()).toBe(true)
  expect(mock.load).not.toHaveBeenCalled()
  await transport.send('token', { taskId: 'task' }, '請選擇部署環境', '修正推播')
  expect(mock.load).toHaveBeenCalledOnce()
  expect(mock.initialize).toHaveBeenCalledWith({ credential: 'adc', projectId: 'configured-project' }, 'atelier-push')
  expect(mock.send.mock.calls[0][0].notification).toEqual({ title: '修正推播', body: '請選擇部署環境' })
})

it('groups by conversation, then task, and leaves a notice without either ungrouped', async () => {
  const thread = async (target: Record<string, string>) => {
    await transport.send('token', target, 'body')
    return mock.send.mock.lastCall![0].apns.payload.aps
  }
  expect(await thread({ taskId: 'task', conversationId: 'chat' })).toEqual({ sound: 'default', 'mutable-content': 1, 'thread-id': 'chat' })
  expect(await thread({ taskId: 'task' })).toMatchObject({ 'thread-id': 'task' })
  expect(await thread({ notice: 'quota' })).toEqual({ sound: 'default', 'mutable-content': 1 })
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

it('releases the active target on nested classification and SDK preparation errors', async () => {
  const target = { get taskId(): string {
    expect(transport.failure({ code: 'app/retry' }).code).toBe('app/retry')
    throw new Error('read failed')
  } }
  await expect(transport.send('first', target, 'unused')).rejects.toThrow('read failed')
  expect(mock.send).not.toHaveBeenCalled()
  await transport.send('second', { taskId: 'ok' }, 'body')
  expect(mock.send.mock.calls[0][0].data).toEqual({ taskId: 'ok' })
})
