import { createCanvasReplyService } from './canvas-agent'
import { canvasMaterializer } from './canvas-materialization'
import type { CanvasReplyHost } from './host'

type ReplyService = ReturnType<typeof createCanvasReplyService>
interface Context {
  onDispose(callback: () => void): void
  features: { register(id: string, implementation: object): void }
}

export function activate(context: Context) {
  context.features.register('review-canvas-materializer', canvasMaterializer)
  let mounted: ReplyService | undefined
  context.onDispose(() => mounted?.dispose())
  context.features.register('review-canvas', Object.freeze({
    createReplyService(host: CanvasReplyHost): ReplyService {
      mounted?.dispose()
      mounted = createCanvasReplyService(host)
      return mounted
    }
  }))
}
