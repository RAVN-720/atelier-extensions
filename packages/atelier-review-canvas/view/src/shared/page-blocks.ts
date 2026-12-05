/**
 * Vendored from the core's src/shared/page-blocks.ts (docs/page-blocks.md): the `blocks` task page kind,
 * a layout of sections (or columns × rows) holding typed blocks. Type-only here; the daemon validates.
 */
import type { CanvasImage } from './contracts/canvas'

export type BlocksLayout = 'longform' | 'dashboard' | 'slides' | 'columns'
export type BlocksDoc =
  | { layout: 'longform' | 'dashboard' | 'slides'; sections: BlocksSection[] }
  | { layout: 'columns'; columns: { id: string; title: string }[]; rows: { label: string; cells: Record<string, Block> }[] }
/** longform: a TOC entry; slides: one slide. */
export interface BlocksSection { id?: string; title?: string; blocks: Block[] }

/** As the agent wrote it; `image` is the stored copy the daemon keeps in the revision (read with `canvas.asset`). */
export interface Img { imagePath?: string; caption?: string; label?: string; image?: CanvasImage }
export type Cell = string | { text?: string; mark?: 'yes' | 'partial' | 'no'; status?: 'pass' | 'fail' | 'skip' | 'info' }
export type DShape = 'box' | 'diamond' | 'pill'
export interface DNode { id: string; label: string; shape: DShape; x?: number; y?: number }
export interface DEdge { id?: string; from: string; to: string; label?: string }

export type BlockBody =
  | { type: 'heading'; text: string; lead?: string }
  | { type: 'text'; markdown: string }
  | { type: 'callout'; tone: 'conclusion' | 'warning' | 'info'; title?: string; text: string }
  | { type: 'facts'; items: { label: string; value: string }[] }
  | { type: 'quote'; text: string; source?: string }
  | { type: 'list'; ordered?: boolean; items: string[] }
  | { type: 'code'; text: string; language?: string }
  | { type: 'metrics'; items: { label: string; value: string | number; unit?: string; note?: string }[] }
  | { type: 'delta'; label: string; before: { label: string; value: string | number }; after: { label: string; value: string | number }; change?: string; good?: boolean }
  | { type: 'bars'; title?: string; unit?: string; max?: number; items: { label: string; value: number }[] }
  | { type: 'share'; label: string; value: number; total: number; unit?: string }
  | { type: 'line'; title?: string; x: string[]; series: { name: string; values: number[] }[] }
  | { type: 'table'; columns: { key: string; label: string }[]; rows: ({ group: string } | { cells: Record<string, Cell> })[] }
  | { type: 'gallery'; images: Img[] }
  | { type: 'compare'; before: Img; after: Img }
  | { type: 'annotated'; image: Img; pins: { x: number; y: number; text: string; tone?: 'warning' }[] }
  | { type: 'links'; items: { label: string; url?: string; meta?: string }[] }
  | { type: 'stepper'; steps: { label: string; state: 'done' | 'current' | 'todo' }[] }
  | { type: 'timeline'; items: { when: string; title: string; text?: string; state?: 'done' | 'next' }[] }
  | { type: 'checklist'; id: string; items: { id: string; text: string; checked: boolean }[] }
  | { type: 'kanban'; columns: { title: string; cards: string[] }[] }
  | { type: 'options'; items: { title: string; pros: string[]; cons: string[]; recommended?: boolean }[] }
  | { type: 'ask'; id: string; question: string; choices: { id: string; label: string }[]; answer?: string }
  | { type: 'questions'; items: string[] }
  | { type: 'diagram'; id: string; title?: string; nodes: DNode[]; edges: DEdge[] }
/** An extension's block: `ext:<extId>/<name>`; a client without its renderer shows `data` in the generic output view. */
export interface ExtBlock { type: `ext:${string}`; data: Record<string, unknown> }
/** span: dashboard only, default 12. */
export type Block = { id?: string; span?: 3 | 4 | 6 | 8 | 12 } & (BlockBody | ExtBlock)
export type BlockOf<T extends BlockBody['type']> = { id?: string; span?: 3 | 4 | 6 | 8 | 12 } & Extract<BlockBody, { type: T }>
export type DiagramBlock = BlockOf<'diagram'>

/** Person edits (`taskPage.edit`). The whole diagram content, or one checklist item. */
export type TaskPageEditOp = { kind: 'diagram'; nodes: DNode[]; edges: DEdge[] } | { kind: 'check'; itemId: string; checked: boolean }
export interface TaskPageEditInput { canvasId: string; baseRev: number; blockId: string; op: TaskPageEditOp }
/** `wrote: false`: the page already held this content at `rev` (nothing was written). */
export type TaskPageEditResult = { ok: true; rev: number; wrote: boolean } | { ok: false; changed: true; rev: number } | { ok: false; changed?: false; error: string }
/** `seen`: the question and the choice's words as they were on screen; the host refuses (`changed`) when the block says otherwise. */
export interface TaskPageAnswerInput { canvasId: string; blockId: string; choiceId: string; seen: { question: string; label: string } }
/** `posted: false`: the answer is recorded but its message in the task's conversation is still owed (answering again retries it). */
export type TaskPageAnswerResult = { ok: true; rev: number; wrote: boolean; posted: boolean } | { ok: false; changed: true; rev: number } | { ok: false; changed?: false; error: string }
/** The host works out what the person changed in that diagram since the last handover. */
export interface TaskPageSendEditsInput { canvasId: string; blockId: string }
export type TaskPageSendEditsResult = { ok: true; rev: number; message: string; posted: boolean } | { ok: false; error: string }
/** On `canvas.get`: per diagram block, the person's revisions not yet handed over. */
export type BlocksHandover = Record<string, { pending: number }>

/** Every block of the page, in reading order. */
export function pageBlocks(doc: BlocksDoc | undefined | null): Block[] {
  if (!doc) return []
  if (doc.layout === 'columns') return (doc.rows ?? []).flatMap(row => doc.columns.flatMap(column => row.cells?.[column.id] ? [row.cells[column.id]] : []))
  return (doc.sections ?? []).flatMap(section => section.blocks ?? [])
}
export const findBlock = (doc: BlocksDoc | undefined | null, id: string): Block | undefined => pageBlocks(doc).find(block => block.id === id)
