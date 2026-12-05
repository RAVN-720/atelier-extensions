import type { ReleaseLifecycleHost } from '@atelier-main/release-lifecycle-host'
import type { ReleaseLifecycleService } from '@atelier-main/release-feature'
import { bindReleaseHost } from './host'
import { releaseHandlers } from './release-handlers'
import { releaseRolloutHandlers } from './release-rollout'
import {
  claimReleaseRun, recordReleaseTaskCompleted, releaseCompletedSinceEnd, releaseCompletionBlocker, releaseEndAwaitingTask, releaseOwned,
  releasePolicy, releasePrompt, releaseStageBlocker, releaseStore, releaseVisitReady
} from './release-runtime'
import { reattestRelease, recoverReleaseRoute } from './release-route-recovery'
import { recoverReleaseCompletionReadback } from './release-completion-recovery'
import { reconcileStoredReleaseEffects } from './release-effect-recovery'

/** The engine behind core's release entry points (src/main/release-feature.ts), on the daemon's own objects. */
export function createReleaseLifecycleService(host: ReleaseLifecycleHost): ReleaseLifecycleService {
  bindReleaseHost(host)
  return {
    stageBlocker: releaseStageBlocker,
    completionBlocker: releaseCompletionBlocker,
    owned: releaseOwned,
    visitReady: releaseVisitReady,
    claimRun: claimReleaseRun,
    prompt: releasePrompt,
    endAwaitingTask: releaseEndAwaitingTask,
    completedSinceEnd: releaseCompletedSinceEnd,
    recordCompleted: recordReleaseTaskCompleted,
    cancel(taskId) {
      if (!releasePolicy(taskId).hasLifecycle) return
      const store = releaseStore(), lifecycle = store.lifecycle(taskId)
      if (lifecycle) store.cancel(taskId, lifecycle.generation)
    },
    reattest: reattestRelease,
    recoverRoute: recoverReleaseRoute,
    recoverCompletion: recoverReleaseCompletionReadback,
    reconcileEffects: reconcileStoredReleaseEffects,
    releaseRecovery: (taskId, visitId) => releaseStore().releaseRecovery(taskId, visitId),
    authorityCurrent: (lifecycleId, generation, modeGeneration) => releaseStore().authorityCurrent(lifecycleId, generation, modeGeneration),
    handlers: Object.freeze({ ...releaseHandlers, ...releaseRolloutHandlers })
  }
}

export function activate(context: { features: { register(id: string, implementation: object): void } }): void {
  context.features.register('release-lifecycle', Object.freeze({ contractVersion: 1, createService: createReleaseLifecycleService }))
}
