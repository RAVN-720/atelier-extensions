import type { ContextExperimentHost } from '@atelier-main/context-experiments'
import { createController } from './controller'
type Context = { features: { register(id: string, feature: object): void }; onDispose(callback: () => void): void; profile?(): Readonly<Record<string, unknown>> }
export function activate(context: Context): void {
  let disposed = false
  const controllers = new WeakMap<ContextExperimentHost, ReturnType<typeof createController>>()
  const stops = new Set<() => void>()
  context.features.register('context-experiments', {
    controller(host: ContextExperimentHost) {
      let controller = controllers.get(host)
      if (!controller) {
        controller = createController({ ...host, active: () => !disposed }, { profile: () => context.profile?.() ?? {}, stops })
        controllers.set(host, controller)
      }
      return controller
    }
  })
  context.onDispose(() => { disposed = true; for (const stop of stops) stop(); stops.clear() })
}
