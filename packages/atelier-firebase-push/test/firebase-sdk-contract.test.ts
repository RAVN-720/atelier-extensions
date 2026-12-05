// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'
import { deliverFirebase, invalidPushToken, pushErrorCode } from '../src/firebase-push'

type Request = { url: string; data: unknown }
let app: App | undefined
afterEach(async () => { if (app) { await deleteApp(app); app = undefined } })

it('retains token/APNs routing and safe error codes through the real SDK without provider access', async () => {
  app = initializeApp({
    projectId: 'isolated-sdk-contract',
    credential: { getAccessToken: async () => ({ access_token: 'synthetic-never-sent', expires_in: 3600 }) }
  }, 'atelier-push')
  const requests: Request[] = []
  let status = 200
  let data: unknown = { name: 'projects/isolated-sdk-contract/messages/fixture' }
  // Replace only the HTTP boundary; SDK validation, serialization, named app
  // lookup, and Firebase's real error translation all remain in use.
  const transport = getMessaging(app) as unknown as { messagingRequestHandler: { httpClient: { send: (request: Request) => Promise<unknown> } } }
  transport.messagingRequestHandler.httpClient.send = async request => {
    requests.push(request)
    return { status, data, text: JSON.stringify(data), headers: {}, config: request, isJson: () => true }
  }
  const target = { taskId: 'task', conversationId: 'conversation', interactionId: 'form', interactionAuthority: 'daemon' as const, notice: 'owner' as const, ownerId: 'coach', title: 'private title' }
  await deliverFirebase('synthetic-device', target, '有工作需要你查看。')
  expect(requests[0]).toMatchObject({
    url: 'https://fcm.googleapis.com/v1/projects/isolated-sdk-contract/messages:send',
    data: { message: {
      token: 'synthetic-device',
      data: { taskId: 'task', conversationId: 'conversation', interactionId: 'form', interactionAuthority: 'daemon', notice: 'owner', ownerId: 'coach' },
      notification: { title: 'Atelier', body: '有工作需要你查看。' },
      apns: { headers: { 'apns-topic': 'ai.atelier.mobile', 'apns-push-type': 'alert', 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } }
    } }
  })
  expect(JSON.stringify(requests[0].data)).not.toContain('private title')
  const cases = [
    ['UNREGISTERED', 'messaging/registration-token-not-registered', true, 404],
    ['INVALID_ARGUMENT', 'messaging/invalid-argument', false, 400],
    ['THIRD_PARTY_AUTH_ERROR', 'messaging/third-party-auth-error', false, 401],
    ['UNAVAILABLE', 'messaging/server-unavailable', false, 503],
    ['QUOTA_EXCEEDED', 'messaging/message-rate-exceeded', false, 429]
  ] as const
  for (const [providerCode, expectedCode, removeToken, httpStatus] of cases) {
    status = httpStatus
    data = { error: { code: status, message: 'synthetic-sensitive-diagnostic', status: providerCode, details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: providerCode }] } }
    const error = await deliverFirebase('synthetic-device', {}, 'fixture').catch(cause => cause)
    expect(error).toBeInstanceOf(Error)
    expect(pushErrorCode(error)).toBe(expectedCode)
    expect(invalidPushToken(error)).toBe(removeToken)
    expect(pushErrorCode(error)).not.toContain('synthetic-sensitive-diagnostic')
  }
  expect(requests).toHaveLength(6)
})
