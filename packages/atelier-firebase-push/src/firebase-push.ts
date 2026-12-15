import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app'
import { getMessaging, type Message } from 'firebase-admin/messaging'
interface MobileNotificationTarget {
  taskId?: string
  conversationId?: string
  interactionId?: string
  interactionAuthority?: 'daemon' | 'desktop'
  notice?: string
  ownerId?: string
  routineId?: string
  workspace?: string
  endpoint?: string
  memberId?: string
  deviceId?: string
}

export function mobilePushConfigured() {
  // Explicit opt-in: an unrelated Google login must not select the push project.
  return Boolean(process.env.ATELIER_FIREBASE_PROJECT_ID)
}
export function pushMessage(token: string, target: MobileNotificationTarget, body: string, title = 'Atelier'): Message {
  const data: Record<string, string> = {}
  for (const key of ['taskId', 'conversationId', 'interactionId', 'interactionAuthority', 'notice', 'ownerId', 'routineId', 'workspace', 'endpoint', 'memberId', 'deviceId'] as const) {
    if (target[key]) data[key] = target[key]!
  }
  return { token, data, notification: { title, body }, apns: {
    headers: { 'apns-topic': 'ai.atelier.mobile', 'apns-push-type': 'alert', 'apns-priority': '10' },
    payload: { aps: { sound: 'default' } }
  } }
}
export async function deliverFirebase(token: string, target: MobileNotificationTarget, body: string, title = 'Atelier') {
  const app = getApps().find(app => app.name === 'atelier-push') ?? initializeApp({
    credential: applicationDefault(), projectId: process.env.ATELIER_FIREBASE_PROJECT_ID
  }, 'atelier-push')
  await getMessaging(app).send(pushMessage(token, target, body, title))
}
export function pushErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^(messaging|app)\/[a-z-]+$/.test(code) ? code : 'delivery-failed'
}
export function invalidPushToken(error: unknown) {
  return ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(pushErrorCode(error))
}
