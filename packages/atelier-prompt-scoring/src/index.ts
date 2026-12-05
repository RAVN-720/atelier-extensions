import { instructionWriteReason } from './instruction-policy'
import { policy } from './workflow-prompt-policy'
import { skillRules } from './workflow-prompt-rules'
import { createWorkflowPromptService } from './workflow-prompt-service'
import type { WorkflowPromptHost } from './workflow-contracts'
import type { PromptScoreHost } from './contracts'
import { createPromptScoreService } from './prompt-score'

export function activate(context: {
  features: { register<T extends object>(id: string, feature: T): void }
  onDispose(cleanup: () => void): void
  /** SDK 1.17: per-host data a profile package contributed for this extension. */
  profile(): Readonly<Record<string, unknown>>
}) {
  const timers = new Set<() => void>()
  context.onDispose(() => {
    for (const stop of timers) stop()
    timers.clear()
  })
  context.features.register('workflow-prompt-scoring', { policy, skillRules,
    createWorkflowPromptService(host: WorkflowPromptHost) {
      const service = createWorkflowPromptService(host)
      return { ...service, startWorkflowPromptService() {
        const stop = service.startWorkflowPromptService()
        timers.add(stop)
        return () => { if (timers.delete(stop)) stop() }
      } }
    }
  })
  context.features.register('prompt-scoring', {
    contractVersion: 2, instructionWriteReason,
    createPromptScoreService<DB extends object>(host: PromptScoreHost<DB>) {
      const service = createPromptScoreService(host, { profile: () => context.profile() })
      return {
        ...service,
        startPromptScoreService() {
          const stop = service.startPromptScoreService()
          timers.add(stop)
          return () => { if (timers.delete(stop)) stop() }
        }
      }
    }
  })
}
