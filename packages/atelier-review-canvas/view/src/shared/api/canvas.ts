import type {
  CanvasChooseInput, CanvasHost, CanvasListInput, CanvasProposal, CanvasAssetImage, CanvasCommentInput, CanvasDetail, CanvasEditMessageInput, CanvasList, CanvasReopenInput, CanvasReplyInput, CanvasThread, CanvasRestoreInput
} from '../contracts/canvas'

/** Review canvas (docs/review-canvas.md). Writes answer with the thread as it is after them. */
export type CanvasAPI = {
  publish: (input: { id: string; host: CanvasHost; source: import('../canvas-sources').CanvasSourceRequest; expectedRev: number; proposals?: CanvasProposal[] }) => Promise<CanvasDetail>
  choose: (input: CanvasChooseInput) => Promise<CanvasDetail>
  restoreEdit: (input: CanvasRestoreInput) => Promise<{ ok: true }>
  retryAgent: (input: { threadId: string }) => Promise<CanvasThread>
  resolveOutcome: (input: { messageId: string; outcomeId: string; choice: string }) => Promise<CanvasThread>
  updateDecision: (input: { id: string; text?: string; remove?: boolean; restore?: boolean }) => Promise<{ ok: true }>
  list: (input: CanvasListInput) => Promise<CanvasList>
  get: (input: { canvasId: string }) => Promise<CanvasDetail>
  asset: (input: { canvasId: string; sha256: string; size?: CanvasAssetImage['size'] }) => Promise<CanvasAssetImage>
  comment: (input: CanvasCommentInput) => Promise<CanvasThread>
  reply: (input: CanvasReplyInput) => Promise<CanvasThread>
  editMessage: (input: CanvasEditMessageInput) => Promise<CanvasThread>
  removeThread: (input: { threadId: string }) => Promise<{ ok: true }>
  dropItem: (input: { itemId: string }) => Promise<CanvasThread>
  restoreItem: (input: { itemId: string }) => Promise<CanvasThread>
  verifyItem: (input: { itemId: string }) => Promise<CanvasThread>
  reopenItem: (input: CanvasReopenInput) => Promise<CanvasThread>
  markSeen: (input: { canvasId: string; pageId: string; rev: number }) => Promise<{ ok: true }>
  markThreadSeen: (input: { threadId: string; at: number }) => Promise<{ ok: true }>
  /** Fires when a canvas of that task changed. */
  onUpdate: (cb: (payload: { taskId: string }) => void) => () => void
}
