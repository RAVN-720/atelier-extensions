// Synchronous imports bind opaque SDK values for exactly one operation.
// Neither the async delivery nor the reusable guest retains a previous call.
import { wasm } from '../src/routing-wasm.json'
let call
const text = (ptr, n) => Buffer.from(guest.memory.buffer, ptr, n).toString('utf8')
const guest = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64')), {
  env: {
    code_unit: i => call.code.charCodeAt(i),
    named: i => call.apps[i].name === policy.app,
    bind: i => call.bind(i),
    has: (ptr, size) => Boolean(call.target[text(ptr, size)]),
    include(ptr, size) {
      const key = text(ptr, size)
      call.message.data[key] = call.target[key]
    }
  }
}).exports
const policy = JSON.parse(text(guest.policy_ptr(), guest.policy_len()))
const template = JSON.stringify(policy.message)

function failure(error) {
  const code = error?.code
  const previous = call
  try {
    call = { code }
    const status = typeof code === 'string' ? guest.failure(code.length) : 0
    return { code: status ? code : policy.redacted, invalidToken: status === 2 }
  } finally { call = previous }
}

/** @typedef {{ configured(): boolean, send(token:string, target:Record<string, string | undefined>, body:string, title?:string): Promise<void>, failure(error:unknown): {code:string, invalidToken:boolean} }} MobilePushTransport */
/** @param {{features: {register(id: string, transport: MobilePushTransport): void}}} context SDK feature registry.
 * @param {() => Promise<[typeof import("firebase-admin/app"), typeof import("firebase-admin/messaging")]>} load Local SDK bindings, supplied only by the package entry.
 */
export function register(context, load) {
  async function send(token, target, body, title = policy.title) {
    const [{ applicationDefault, getApps, initializeApp }, { getMessaging }] = await load()
    const apps = getApps(), message = JSON.parse(template)
    let client
    const previous = call
    try {
      call = { apps, target, message, bind(index) {
        client = getMessaging(index < 0 ? initializeApp({
          credential: applicationDefault(), projectId: process.env.ATELIER_FIREBASE_PROJECT_ID
        }, policy.app) : apps[index])
      } }
      guest.prepare(apps.length)
    } finally { call = previous }
    message.token = token
    message.notification.title = title
    message.notification.body = body
    // iOS stacks what belongs together: an owner's or chat's messages, or one task's notices.
    const thread = target.conversationId || target.taskId
    if (thread) message.apns.payload.aps['thread-id'] = thread
    await client.send(message)
  }
  context.features.register('mobile-push', {
    configured: () => Boolean(process.env.ATELIER_FIREBASE_PROJECT_ID), send, failure
  })
}
