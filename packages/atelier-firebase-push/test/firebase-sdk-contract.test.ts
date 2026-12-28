// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'
import { register, type MobilePushTransport } from '../rust/transport.mjs'
let transport: MobilePushTransport
const unexpected = (): never => { throw new Error('Unexpected SDK app or credential lookup') }
register({ features: { register(id, value) { expect(id).toBe('mobile-push'); transport = value } } }, async () => [
  { getApps, applicationDefault: unexpected, initializeApp: unexpected },
  { getMessaging: selected => selected === app ? getMessaging(selected) : unexpected() }
])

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
  const sdk = getMessaging(app) as unknown as { messagingRequestHandler: { httpClient: { send: (request: Request) => Promise<unknown> } } }
  sdk.messagingRequestHandler.httpClient.send = async request => {
    requests.push(request)
    return { status, data, text: JSON.stringify(data), headers: {}, config: request, isJson: () => true }
  }
  const base = {
    taskId: 'task', conversationId: 'conversation', interactionId: 'form',
    interactionAuthority: 'daemon', notice: 'owner', ownerId: 'coach'
  } as const
  const successRows = [
    {
      token: 'device-a',
      input: { workspace: 'ops', endpoint: 'https://A.example:8443', memberId: 'member-a', deviceId: 'installation-a' },
      expected: { workspace: 'ops', endpoint: 'https://A.example:8443', memberId: 'member-a', deviceId: 'installation-a' }
    },
    {
      token: 'device-b',
      input: { workspace: 'ops', endpoint: 'https://b.example' },
      expected: { workspace: 'ops', endpoint: 'https://b.example' }
    },
    {
      token: 'device-c',
      input: { workspace: 'lab', endpoint: 'https://c.example' },
      expected: { workspace: 'lab', endpoint: 'https://c.example' }
    },
    {
      token: 'device-d',
      input: { senderId: 'coach', senderName: 'Coach', avatarUrl: 'https://a.example/push-avatar/ops/image.png' },
      expected: { senderId: 'coach', senderName: 'Coach', avatarUrl: 'https://a.example/push-avatar/ops/image.png' }
    },
    { token: 'device-e', input: { senderId: 'coach', senderName: 'Coach', avatarUrl: undefined }, expected: { senderId: 'coach', senderName: 'Coach' } },
    { token: 'synthetic-device', input: {}, expected: {} },
    { token: 'synthetic-device', input: { workspace: 'ops', endpoint: '' }, expected: { workspace: 'ops' } },
    { token: 'synthetic-device', input: { endpoint: 'https://b.example' }, expected: { endpoint: 'https://b.example' } },
    { token: 'synthetic-device', input: { workspace: '' }, expected: {} }
  ]
  type Row = typeof successRows[number]
  const send = ({ token, input }: Row) => {
    const target = { ...base, ...input, title: 'private title', unknownKey: 'private value' }
    return transport.send(token, target, '有工作需要你查看。')
  }
  const messageOf = (request: Request) => (request.data as { message: { token: string; data: unknown } }).message
  const checkRequest = (request: Request, { token, expected }: Row) => {
    expect(request).toMatchObject({
      url: 'https://fcm.googleapis.com/v1/projects/isolated-sdk-contract/messages:send',
      data: { message: {
        token,
        notification: { title: 'Atelier', body: '有工作需要你查看。' },
        apns: { headers: { 'apns-topic': 'ai.atelier.mobile', 'apns-push-type': 'alert', 'apns-priority': '10' }, payload: { aps: { sound: 'default', 'mutable-content': 1, 'thread-id': 'conversation' } } }
      } }
    })
    expect(messageOf(request).data).toStrictEqual({ ...base, ...expected })
    expect(JSON.stringify(request.data)).not.toContain('private title')
    expect(JSON.stringify(request.data)).not.toContain('private value')
  }

  const concurrent = successRows.slice(0, 3)
  await Promise.all(concurrent.map(send))
  expect(requests).toHaveLength(concurrent.length)
  for (const row of concurrent) {
    const matches = requests.filter(request => messageOf(request).token === row.token)
    expect(matches).toHaveLength(1)
    checkRequest(matches[0], row)
  }
  for (const row of successRows.slice(concurrent.length)) {
    const before = requests.length
    await send(row)
    expect(requests).toHaveLength(before + 1)
    checkRequest(requests[before], row)
  }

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
    const error = await transport.send('synthetic-device', {}, 'fixture').catch(cause => cause)
    expect(error).toBeInstanceOf(Error)
    expect(transport.failure(error).code).toBe(expectedCode)
    expect(transport.failure(error).invalidToken).toBe(removeToken)
    expect(transport.failure(error).code).not.toContain('synthetic-sensitive-diagnostic')
  }
  expect(requests).toHaveLength(successRows.length + cases.length)
})
