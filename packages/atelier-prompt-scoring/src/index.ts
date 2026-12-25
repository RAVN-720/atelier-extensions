import { instructionWriteReason } from './prompt-scorer'
import { skillRules } from './workflow-prompt-score'
import { createWorkflowPromptService, policy } from './workflow-prompt-service'
import type { WorkflowPromptHost } from './contracts'
import type { PromptScoreHost } from './contracts'
import { createPromptScoreService } from './prompt-score'

export function activate(context: {
  features: { register<T extends object>(id: string, feature: T): void }
  onDispose(cleanup: () => void): void
  /** SDK 1.17: per-host data a profile package contributed for this extension. */
  profile(): Readonly<Record<string, unknown>>
}) {
  const timers = new Set<() => void>()
  let disposed = false
  const inactive = () => {}
  // Repeated starts do not own the live timer and must never stop it.
  // Register only the original stop, not an unbounded set of no-op closures.
  const manage = (start: () => () => void) => {
    let running = false
    return () => {
      if (disposed || running) return inactive
      const stop = start()
      running = true
      timers.add(stop)
      return () => {
        if (!timers.delete(stop)) return
        running = false
        stop()
      }
    }
  }
  context.onDispose(() => {
    disposed = true
    for (const stop of timers) stop()
    timers.clear()
  })
  context.features.register('workflow-prompt-scoring', { policy, skillRules,
    createWorkflowPromptService(host: WorkflowPromptHost) {
      const service = createWorkflowPromptService(host)
      return { ...service, startWorkflowPromptService: manage(service.startWorkflowPromptService) }
    }
  })
  context.features.register('prompt-scoring', {
    contractVersion: 2, instructionWriteReason,
    createPromptScoreService<DB extends object>(host: PromptScoreHost<DB>) {
      const service = createPromptScoreService(host, { profile: () => context.profile() })
      return { ...service, startPromptScoreService: manage(service.startPromptScoreService) }
    }
  })
}
