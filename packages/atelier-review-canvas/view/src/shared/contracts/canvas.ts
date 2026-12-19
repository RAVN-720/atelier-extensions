/**
 * Review canvas (docs/review-canvas.md): multi-page content under review, the
 * user's threads pinned on it, and the items to change those threads produce.
 * Type-only. Coordinates are normalized to 0..1 of a block's image.
 */
export type CanvasHostKind = 'task' | 'chat' | 'owner' | 'matter' | 'standalone'
export interface CanvasHost { kind: CanvasHostKind; id: string }
/** `kinds: true` lists task pages of every kind (docs/task-pages.md); without it only canvases, as older clients expect. */
export type CanvasListInput = ({ taskId: string; host?: never } | { host: CanvasHost; taskId?: never }) & { kinds?: boolean }
/** source = the thing itself, editable in place; evidence = a picture of something elsewhere. */
export type CanvasNature = 'source' | 'evidence'
export type CanvasImageMime = 'image/png' | 'image/jpeg' | 'image/webp'

export interface CanvasImage { sha256: string; mime: CanvasImageMime; width: number; height: number; bytes: number }

/** A draw.io diagram shown on the canvas: the `drawio` block `block` of the same task's blocks page `page`, one document edited from either place. */
export interface CanvasDrawioRef { page: string; block: string }

/** One piece of a page. `id` is stable across revisions of the same page. */
export interface CanvasBlock {
  id: string
  nature: CanvasNature
  /** Such as 修改前 or 修改後. */
  label?: string
  text?: string
  provenance?: string
  image?: CanvasImage
  drawio?: CanvasDrawioRef
}
/** One thing on a page the agent formed. Its id is the one its own page would have, its blocks are `<id>/<block>`. */
export interface CanvasSection {
  id: string
  title: string
  result?: CanvasPage['result']
  reason?: string
  blocks: CanvasBlock[]
  sourceCaseId?: string
}
export interface CanvasPage {
  /** Stable across revisions: from the producer's key, else from group + title. */
  id: string
  title: string
  group?: string
  result?: 'pass' | 'fail' | 'not_run'
  reason?: string
  /** With `sections`: the same content as one flat list, for clients that know no sections. */
  blocks: CanvasBlock[]
  /** The things the agent put on this page, in its order; absent on a page of one thing of its own. */
  sections?: CanvasSection[]
  /** The test report case this page was made from; lets a device import its old local comments. */
  sourceCaseId?: string
  /** Where the page sits on the canvas plane; absent = the automatic grid below the placed pages. */
  frame?: CanvasFrame
}
/** World pixels on the canvas plane, integers: `x`, `y` in -100000..100000, `w` in 200..4000 (default 1000). Height follows the content. */
export interface CanvasFrame { x: number; y: number; w?: number }
export interface CanvasProposal { id: string; title: string; options: Array<{ id: string; label: string }>; multiple?: boolean }
export interface CanvasSelection { id: string; proposalId: string; optionIds: string[]; labels: string[]; rev: number; createdAt: number }
export interface CanvasChooseInput { id: string; canvasId: string; proposalId: string; optionIds: string[]; canvasRevisions: Record<string, number>; canvasItems: string[]; canvasVersion: number }
/** What a task page is (docs/task-pages.md); a canvas is the kind `canvas`. Extensions add `ext:<extId>/<type>`. */
export type TaskPageKind = 'canvas' | 'doc' | 'html' | 'blocks' | `ext:${string}`
export interface CanvasDoc {
  proposals?: CanvasProposal[]
  /** Empty for every kind but `canvas`. */
  pages: CanvasPage[]
  previewUrl?: string
  testedSha?: string
  completedAt?: number
  /** Kind `doc`: Markdown. */
  markdown?: string
  /** Kind `html`: the agent's whole document, shown only in a sandboxed frame. */
  html?: string
  /** Kind `ext:*`: what the extension's view reads. */
  data?: unknown
  /** Kind `blocks`: a layout of typed blocks (docs/page-blocks.md). */
  blocks?: import('../page-blocks').BlocksDoc
}
/** Who last wrote a page: a workflow step, or the task's chat. */
export interface TaskPageProducer { nodeId: string | null; name: string | null }
/** `taskPage.put` (host only; agents call it through the task helper). */
export interface TaskPagePutInput {
  taskId: string
  key: string
  title: string
  kind: TaskPageKind
  markdown?: string
  html?: string
  data?: unknown
  /** Kind `blocks`: the doc, or an absolute JSON file holding it. */
  blocks?: import('../page-blocks').BlocksDoc
  blocksPath?: string
  /** Kind `canvas`: pages in the `canvasSources` page format. */
  pages?: unknown[]
  /** Required to update an existing page: its current revision. */
  baseRev?: number
  producer?: TaskPageProducer
}
export type TaskPagePutResult = { ok: true; canvasId: string; rev: number; changed: boolean } | { ok: false; error: string; currentRev?: number }
/** `taskPage.arrange` (person only, kind `canvas`): frames written onto the current revision; `null` puts a page back in the grid. */
export interface TaskPageArrangeInput { canvasId: string; frames: Record<string, CanvasFrame | null> }
export type TaskPageArrangeResult = { ok: true; rev: number; wrote: boolean } | { ok: false; error?: string }
export interface CanvasRevision { rev: number; visitId: string | null; recordId: string | null; createdAt: number }

export interface CanvasRect { x: number; y: number; w: number; h: number }
/** `text`: words selected in one text field of a blocks page, with up to 40 characters around them to tell repeats apart. */
export type CanvasShape = { kind: 'region'; rect: CanvasRect } | { kind: 'point'; x: number; y: number } | { kind: 'page' } | { kind: 'text'; quote: string; prefix: string; suffix: string }
/**
 * `blockId` is null only for a whole-page comment; on a page with sections it may be a section's own id, for that section as a whole.
 * On a blocks page `pageId` is `blocks` and `blockId` a field path (`s2.b4.items.1.value`) or block path (`s2.b4`) of the comment's revision.
 */
export interface CanvasAnchor { pageId: string; blockId: string | null; shape: CanvasShape }

export type CanvasItemState = 'open' | 'sent' | 'done' | 'not_done' | 'verified' | 'reopened' | 'dropped'
/**
 * Something to change. open → sent (a decision carried it) → done | not_done
 * (the stage that worked on it reports) → verified or reopened (only the user).
 * `dropped` = withdrawn, or consumed by an agent reply when handledByAgent is true.
 */
export interface CanvasItem {
  id: string
  /** Source message; omitted by older daemons. */
  messageId?: string
  threadId: string
  text: string
  state: CanvasItemState
  /** Agent consumed the original request; dropped remains the non-open fallback for older clients. */
  handledByAgent?: boolean
  /** Original user words carried if the reply has not finished. */
  pendingReply?: boolean
  /** The human visit whose decision sent it. */
  sentVisitId: string | null
  /** What the working stage reported. */
  result: string | null
  resultRecordId: string | null
  createdAt: number
  updatedAt: number
}
export interface CanvasMessage {
  id: string
  threadId: string
  author: { kind: 'user' | 'agent'; ownerId?: string; handle?: string; name?: string }
  results?: CanvasReplyOutcome[]
  body: string
  createdAt: number
  editedAt: number | null
  /** Blocks pages: the comment went into the task's conversation (false: kept, not posted yet). */
  posted?: boolean
}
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

export interface CanvasSummary {
  id: string
  hostKind: CanvasHostKind
  hostId: string
  /** Same key = same canvas, new revision. */
  key: string
  title: string
  rev: number
  /** Moves with content and discussion writes, excluding seen marks; absent on older daemons. */
  version?: number
  pageCount: number
  counts: Record<CanvasItemState, number> & { unread: number }
  /** Up to four page images for the panel's strip. */
  thumbs: CanvasImage[]
  /** The waiting human visit whose decision carries this canvas; null when none waits. */
  decisionVisitId: string | null
  updatedAt: number
  /** Absent from older daemons: read as `canvas`. */
  kind?: TaskPageKind
  /** Tab order; absent from older daemons. */
  createdAt?: number
  producer?: TaskPageProducer
}
export interface CanvasList {
  host?: CanvasHost
  taskId: string
  /** Empty when the task has none, or the canvas is switched off. */
  canvases: CanvasSummary[]
  /** Changes whenever any canvas, thread or item of the task changes, or the visit it waits for. Seen marks do not move it. */
  revision: string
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
export interface CanvasAssetImage { sha256: string; size: 'preview' | 'full'; mimeType: string; dataBase64: string }

/** Every write carries an id made by the client: a repeated call returns the first result. */
export interface CanvasCommentInput { id: string; messageId: string; itemId: string; canvasId: string; anchor: CanvasAnchor; anchorRev: number; body: string; /** From chat.saveAttachment. */ cropPath?: string | null }
export interface CanvasReplyInput { id: string; itemId: string | null; threadId: string; body: string }
export interface CanvasEditMessageInput { messageId: string; body: string; /** The wording this edit replaces; refused when the stored one differs, so a late retry never undoes a newer edit. */ expectedBody?: string }
export interface CanvasReopenInput { itemId: string; messageId: string; newItemId: string; body: string }

/** What `task.completeStage` output carries under `canvas`, for the stages after it. */
export interface CanvasDecisionItem {
  id: string
  canvasId: string
  canvas: string
  page: string
  /** The section of that page, when the agent put several together. */
  section?: string
  number: number
  /** The user's own words, oldest first. */
  quotes: string[]
  text: string
  /** Absolute path of the commented picture. */
  picture: string | null
  /** An earlier round sent it and the user was not satisfied. */
  reopened: boolean
}
export interface CanvasDecision { revisions: Record<string, number>; items: CanvasDecisionItem[] }
/** Reserved result key `canvasItems` of an agent stage. */
export interface CanvasItemReport { id: string; state: 'done' | 'not_done'; note: string }

/** Reserved result key `canvasPages`: the pages the agent wants its result reviewed on. */
export interface CanvasPageRequest { title: string; key?: string; items: string[] }

export interface CanvasChanged { canvasId: string; title: string; rev: number; pages: Array<{ id: string; title: string }> }

/** Typed outcomes are proposals; only the host applies a user's selection. */
export interface CanvasReplyOutcome {
  id: string
  kind: 'answered' | 'item' | 'ask' | 'declined' | 'task' | 'requirement' | 'applied'
  /** Host-authored references to committed source edits. */
  editIds?: string[]
  text: string
  locations?: string[]
  options?: string[]
  before?: string
  after?: string
  resolution?: string
  related?: Array<{ canvasId: string; pageId: string; text: string }>
  relatedResolution?: boolean
}
/** Immutable snapshots; restoration adds a revision, preserving comments and decisions. */
export interface CanvasEdit {
  id: string
  pageId: string
  before: CanvasPage
  after: CanvasPage
  rev: number
  createdAt: number
  restoredBy?: string
}
export interface CanvasRestoreInput { id: string; canvasId: string; editId: string; expectedVersion: number }
/** Only accepted within a capability-bound canvas reply, never as a public procedure. */
export interface CanvasPageEdit {
  pageId: string
  expectedVersion: number
  page: CanvasPage
  /** The user's requested change is limited to content outside the illustrations. */
  textOnly?: boolean
}
export interface CanvasTaskDecision {
  id: string
  canvasId: string
  scope: 'task' | 'canvas'
  text: string
  quote: string
  messageId: string
  supersededBy: string | null
}
