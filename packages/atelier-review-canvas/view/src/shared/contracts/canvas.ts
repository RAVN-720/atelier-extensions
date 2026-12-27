// Only share wire types that match the view. Keep its arrange errors, thread and detail fields local.
import type {
  CanvasImage, CanvasSelection, CanvasDoc, CanvasRevision, CanvasAnchor, CanvasItem, CanvasMessage,
  CanvasSummary, CanvasEdit, CanvasTaskDecision
} from '@atelier-host/src/shared/contracts/canvas'
export type {
  CanvasHostKind, CanvasHost, CanvasListInput, CanvasNature, CanvasImageMime, CanvasImage, CanvasDrawioRef,
  CanvasBlock, CanvasSection, CanvasPage, CanvasFrame, CanvasProposal, CanvasSelection, CanvasChooseInput,
  TaskPageKind, CanvasDoc, TaskPageProducer, TaskPageArrangeInput, CanvasRevision, CanvasRect, CanvasShape,
  CanvasAnchor, CanvasItemState, CanvasItem, CanvasMessage, CanvasSummary, CanvasList, CanvasAssetImage,
  CanvasCommentInput, CanvasReplyInput, CanvasEditMessageInput, CanvasReopenInput, CanvasChanged,
  CanvasReplyOutcome, CanvasEdit, CanvasPageEdit, CanvasTaskDecision
} from '@atelier-host/src/shared/contracts/canvas'

export type TaskPageArrangeResult = { ok: true; rev: number; wrote: boolean } | { ok: false; error?: string }
export interface CanvasThread {
  autoReply?: string[]
  id: string
  /** Unique within the canvas, never reused. */
  number: number
  anchor: CanvasAnchor
  /** The revision the comment was drawn on. */
  anchorRev: number
  /** The commented picture as it was then, region and number drawn in; null when it could not be made. */
  crop: CanvasImage | null
  agent?: { status: 'queued' | 'running' | 'failed' | 'disabled'; error?: string }
  messages: CanvasMessage[]
  items: CanvasItem[]
  /** Replies from others after this time are unread; absent on older daemons, which highlight nothing. */
  seenAt?: number
  createdAt: number
}
export interface CanvasDetail {
  selections?: CanvasSelection[]
  /** Monotonic revision at which each page last changed; absent on older daemons. */
  pageVersions?: Record<string, number>
  edits?: CanvasEdit[]
  agent?: { enabled: boolean; reason?: string }
  decisions?: CanvasTaskDecision[]
  /** Visible decision lineage, including removed ancestors; deleted text stays out of decisions for older clients. */
  decisionSuccessors?: Record<string, string>
  canvas: CanvasSummary
  doc: CanvasDoc
  revisions: CanvasRevision[]
  threads: CanvasThread[]
  /** pageId → the revision the user last looked at. */
  seen: Record<string, number>
  /** Pages whose content changed since the previous revision. */
  changedPages: string[]
  /** Pages and sections whose own content did; absent from an older daemon. */
  changedThings?: string[]
  /** Same value as the list's revision for this task at the time of the read. */
  revision: string
  /** Kind `blocks`: per diagram block, the person's revisions not yet handed to the agent (docs/page-blocks.md). */
  handover?: import('../page-blocks').BlocksHandover
}
