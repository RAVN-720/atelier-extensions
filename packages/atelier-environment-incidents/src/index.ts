import type { EnvironmentIncidentHost } from '@atelier-main/environment-incident-runtime'
import { startObserver } from './environment-observer'

type Context = {
  features: { register(id: string, implementation: object): void }
  onDispose(callback: () => void): void
}

export function activate(context: Context): void {
  let stop: (() => void) | null = null
  const dispose = () => {
    stop?.()
    stop = null
  }
  context.features.register('environment-incidents', {
    start(host: EnvironmentIncidentHost) {
      stop ??= startObserver(host)
      return dispose
    }
  })
  context.onDispose(dispose)
}
