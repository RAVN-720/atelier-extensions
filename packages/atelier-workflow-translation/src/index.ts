import { startTranslationScheduler, type TranslationSchedulerHost } from '../dist/scheduler.js'
import { createTranslationService } from './translation'

export function activate(context: { features: { register<T extends object>(id: string, feature: T): void }; onDispose(cleanup: () => void): void }) {
  const stops = new Set<() => void>()
  context.onDispose(() => { for (const stop of stops) stop(); stops.clear() })
  context.features.register('workflow-translation-scheduler', { start(host: TranslationSchedulerHost) {
    const stop = startTranslationScheduler(host)
    stops.add(stop)
    return () => { if (stops.delete(stop)) stop() }
  } })
  context.features.register('workflow-translation', { createTranslationService })
}
