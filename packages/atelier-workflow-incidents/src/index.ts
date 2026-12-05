import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'
import { createDetector } from './detector'

type Context = {
  features: { register(id: string, implementation: object): void }
  onDispose(callback: () => void): void
}

export function activate(context: Context): void {
  let detector: ReturnType<typeof createDetector> | undefined
  context.features.register('workflow-incidents', {
    contractVersion: 2,
    start: (host: WorkflowIncidentHost) => {
      detector?.stop()
      detector = createDetector(host)
      return detector
    }
  })
  context.onDispose(() => detector?.stop())
}
