import type { Message } from 'firebase-admin/messaging'
import { wasm } from './routing-wasm.json'

interface MobileNotificationTarget {
  taskId?: string
  conversationId?: string
  interactionId?: string
  interactionAuthority?: 'daemon' | 'desktop'
  notice?: string
  ownerId?: string
  workspace?: string
  endpoint?: string
  memberId?: string
  deviceId?: string
}

let currentCode = ''
const routing = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64')), {
  env: { code_unit: (i: number) => currentCode.charCodeAt(i) }
}).exports as unknown as {
  memory: WebAssembly.Memory
  key_ptr(): number
  key_len(): number
  failure(length: number): number
}
const keys = Buffer.from(routing.memory.buffer, routing.key_ptr(), routing.key_len())
  .toString('ascii').split(',') as (keyof MobileNotificationTarget)[]

function mobilePushConfigured() {
  // Explicit opt-in: an unrelated Google login must not select the push project.
  return Boolean(process.env.ATELIER_FIREBASE_PROJECT_ID)
}
function pushMessage(token: string, target: MobileNotificationTarget, body: string, title = 'Atelier'): Message {
  const data: Record<string, string> = {}
  for (const key of keys) {
    if (target[key]) data[key] = target[key]!
  }
  return { token, data, notification: { title, body }, apns: {
    headers: { 'apns-topic': 'ai.atelier.mobile', 'apns-push-type': 'alert', 'apns-priority': '10' },
    payload: { aps: { sound: 'default' } }
  } }
}
async function deliverFirebase(token: string, target: MobileNotificationTarget, body: string, title = 'Atelier') {
  // The SDK stays bundled. Delay its module initialization until this host sends.
  const [{ applicationDefault, getApps, initializeApp }, { getMessaging }] = await Promise.all([
    import('firebase-admin/app'), import('firebase-admin/messaging')
  ])
  const app = getApps().find(app => app.name === 'atelier-push') ?? initializeApp({
    credential: applicationDefault(), projectId: process.env.ATELIER_FIREBASE_PROJECT_ID
  }, 'atelier-push')
  await getMessaging(app).send(pushMessage(token, target, body, title))
}
function failure(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code !== 'string') return { code: 'delivery-failed', invalidToken: false }
  currentCode = code
  try {
    const decision = routing.failure(code.length)
    return { code: decision ? code : 'delivery-failed', invalidToken: decision === 2 }
  } finally {
    currentCode = ''
  }
}

const transport = { configured: mobilePushConfigured, send: deliverFirebase, failure }

export type MobilePushTransport = typeof transport

export function activate(context: { features: { register(id: string, implementation: typeof transport): void } }): void {
  context.features.register('mobile-push', transport)
}
