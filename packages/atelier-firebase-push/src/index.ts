import { deliverFirebase, invalidPushToken, mobilePushConfigured, pushErrorCode } from './firebase-push'

const transport = {
  configured: mobilePushConfigured,
  send: deliverFirebase,
  failure(error: unknown) {
    return { code: pushErrorCode(error), invalidToken: invalidPushToken(error) }
  }
}

export function activate(context: { features: { register(id: string, implementation: typeof transport): void } }): void {
  context.features.register('mobile-push', transport)
}
