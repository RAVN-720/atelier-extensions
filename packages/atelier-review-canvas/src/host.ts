import { wasm } from './queue-wasm.json'
import type Database from 'better-sqlite3'
import type { CanvasAssetImage, CanvasDoc, CanvasHostKind, CanvasImage, CanvasPageEdit, CanvasReplyOutcome, CanvasThread } from '../view/src/shared/contracts/canvas'
export interface CanvasResponder {
  ownerId?: string
  handle: string
  name?: string
  status: 'queued' | 'done' | 'failed' | 'disabled'
  error?: string
}
export interface ResponderJob { id: string; canvas_id: string; responders: string }

export type CodexAccountId = 'codex1' | 'codex2' | `codex-${string}`
export interface CliUsage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  reasoningTokens?: number
  cacheWriteTokens?: number
  model?: string
}
export interface CanvasRunOptions {
  explicit: true
  /** The turn's own MCP endpoint carrying the canvas tools. */
  canvas: { mcpUrl: string }
  signal: AbortSignal
  usage: { purpose: 'canvas.reply'; sourceId: string }
  projectId?: string
  environment: Record<string, string>
  onSpawn(): void
  images: string[]
  usageBaseline?: CliUsage
  model?: string
  pinned?: CodexAccountId
  cwd: string
  continueSessionId?: string
  onAccount(lane: CodexAccountId): void
  onSessionId(id: string): void
  prompt: string
}
export interface CanvasRunResult { reply: string; sessionId: string; usage: CliUsage | null }
export type Runner = (options: CanvasRunOptions) => Promise<CanvasRunResult>

export interface CanvasTurnTool { name: string; description: string; inputSchema: Record<string, unknown>; call(input: unknown): unknown | Promise<unknown> }
export interface AppliedEdit { id: string; pageId: string; version: number; restored: number }
interface Owner { status: string; id: string; handle: string; name: string; persona: string }
interface DecisionProposal { text: string; messageId: string; scope: 'task' | 'canvas' }
interface CanvasReply { body: string; results: CanvasReplyOutcome[]; decisions?: DecisionProposal[]; edits: CanvasPageEdit[] }
interface CanvasHostIdentity { host_kind: CanvasHostKind; host_id: string }
export interface CanvasRow extends CanvasHostIdentity { id: string; current_rev: number }
interface ReplySettings { runtime: string; lane: string | null; model: string | null; cwd: string; instructions: string }

export interface CanvasReplyHost {
  replyBudget: number
  canvasSql(): Database.Database
  canvasEnabled(): boolean
  readReplySettings(canvasId: string): ReplySettings
  ValidationError: new (message: string, code?: string) => Error & { code?: string }
  AccountUnavailable: abstract new (...args: never[]) => Error
  runCodex: Runner
  runClaude: Runner
  /** Project environment and credential audit for one attempt; release() once it settles. */
  canvasRunContext(canvas: CanvasRow): { projectId?: string; environment: Record<string, string>; onSpawn(): void; release(): void }
  canvasAgentTools(options: { canvasId: string; cwd: string; canEdit: boolean; replyId(messageId: string): string | undefined }): { tools: CanvasTurnTool[]; feedback: Map<string, CanvasReply> }
  canvasAppliedEdits(canvasId: string, messageId: string): AppliedEdit[]
  startCanvasTurnMcp(tools: CanvasTurnTool[]): Promise<{ url: string; close(): Promise<void> }>
  readCanvasProducerInputs(canvas: CanvasRow): unknown
  canvasReplyLocationContract: unknown
  canvasReplyDecisionContract: unknown
  canvasRow(id: string): CanvasRow | undefined
  canvasThread(id: string): { id: string; removed_at: number | null; canvas_id: string } | undefined
  canvasMessage(id: string): { thread_id: string; author_kind: string; body: string; created_at: number } | undefined
  canvasMessages(id: string): Array<{ id: string; body: string }>
  canvasItem(id: string): { id: string; state: string } | undefined
  canvasDoc(id: string, revision: number): CanvasDoc | null
  canvasPageTitles?(id: string, revision: number): Array<{ id: string; title: string }> | undefined
  canvasPageVersions(id: string): Record<string, number>
  canvasImage(id: string, sha256: string): CanvasImage | null
  readCanvasImage(hostId: string, image: CanvasImage, size: CanvasAssetImage['size']): Promise<CanvasAssetImage>
  threadView(id: string): CanvasThread
  announceCanvas(hostId: string): void
  touchCanvas(canvasId: string, now?: number): void
  canvasHostActive(host: CanvasHostIdentity): boolean
  canvasHostKey(host: CanvasHostIdentity): string
  canvasDecisionsPrompt(hostId: string, canvasId: string): string | null
  parseCanvasReply(reply: string): CanvasReply
  validateCanvasRelated(canvasId: string, results: readonly CanvasReplyOutcome[]): void
  applyCanvasEdits(canvasId: string, messageId: string, edits: CanvasPageEdit[], pageVersions: Record<string, number>, results: CanvasReplyOutcome[]): string[]
  recordCanvasDecisions(canvasId: string, decisions: readonly DecisionProposal[]): void
  canvasResponders(job: ResponderJob): CanvasResponder[]
  inheritedCanvasResponders(threadId: string, before: { createdAt: number; messageId: string }): CanvasResponder[]
  findOwnerByHandle(handle: string): Owner | null
  getOwner(id: string): Owner | null
  ownerDecision(id: string): { vendor: string; model: string | null; accountId?: string | null }
}

interface QueueKernel {
  memory: WebAssembly.Memory
  reads_ptr(): number
  reads_len(): number
  reply_oversize(length: number, budget: number): number
  reply_route(marker: boolean, jobs: number): number
  repair_message(readingReply: boolean, unchanged: boolean): number
  retry_turn(owner: boolean, recovery: boolean, remaining: boolean, validation: boolean, missing: boolean, unavailable: boolean): number
  needs_index(pages: number, threads: number): number
  anchor_match(slot: number, page: number): number
  anchor_slot(slot: number): void
  anchor_project(): number
  attachment_size(): number
  attachment_input(): number
  attachment_decode(size: number, carry: number): number
  mentions(length: number): void
  rest_ms(elapsed: number): number
  sides(before: boolean, beforeShot: boolean, after: boolean, afterShot: boolean): number
  select_images(requests: number, pages: number): void
  order_input(words: number): number
  order_plan(producer: number, cases: number, keys: number): number
  order_output(): number
  page_input(size: number): number
  page_identity(keyBytes: number, groupBytes: number, agent: boolean): number
  page_id(agent: boolean): number
  page_output(): number
  active(canvas: number, host: number): void
  admit(canvas: number, host: number, responder: number): number
  recipient(state: number, status: number, index: number): number
  settlement(state: number): number
  start_queued(enabled: boolean, recipients: number): boolean
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const noImages = { blocks: () => 0, target: () => 0, keep: () => {} }
const noMessage = { find: () => -1, unit: () => 0, emit: () => {} }
export const canvasKernel = (images: WebAssembly.ModuleImports = noImages, message: WebAssembly.ModuleImports = noMessage) =>
  new WebAssembly.Instance(compiled, { images, message }).exports as unknown as QueueKernel
export const smallKernel = canvasKernel()

export const [jobStateSql, generationSql, siblingsSql, threadsSql] =
  Buffer.from(smallKernel.memory.buffer, smallKernel.reads_ptr(), smallKernel.reads_len()).toString().split('\0')
