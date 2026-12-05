/**
 * Vendored from the core's src/shared/page-blocks.ts (docs/page-blocks.md): the `blocks` task page kind,
 * a layout of sections (or columns × rows) holding typed blocks. Types and the drawing reader only; the daemon validates.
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
/** One Excalidraw element of the person's drawing, kept as it is; the daemon reads the flowchart from it (`drawingGraph`). */
export interface DrawingElement { id: string; type: string; [field: string]: unknown }
/** The element types a drawing may hold, and its size limits (the core's `BLOCKS_LIMITS`). */
export const DRAWING_TYPES: readonly string[] = ['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'frame']
export const DRAWING_LIMITS = { elements: 2000, bytes: 160 * 1024, nodes: 200, edges: 400, short: 200 } as const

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
  | { type: 'diagram'; id: string; title?: string; nodes: DNode[]; edges: DEdge[]; /** When present, what the editor shows; nodes and edges are read from it. */ drawing?: DrawingElement[] }
/** An extension's block: `ext:<extId>/<name>`; a client without its renderer shows `data` in the generic output view. */
export interface ExtBlock { type: `ext:${string}`; data: Record<string, unknown> }
/** span: dashboard only, default 12. */
export type Block = { id?: string; span?: 3 | 4 | 6 | 8 | 12 } & (BlockBody | ExtBlock)
export type BlockOf<T extends BlockBody['type']> = { id?: string; span?: 3 | 4 | 6 | 8 | 12 } & Extract<BlockBody, { type: T }>
export type DiagramBlock = BlockOf<'diagram'>

/** Person edits (`taskPage.edit`). The whole drawing (the host reads nodes and edges from it), the whole diagram content, or one checklist item. */
export type TaskPageEditOp = { kind: 'diagram'; drawing: DrawingElement[] } | { kind: 'diagram'; nodes: DNode[]; edges: DEdge[] } | { kind: 'check'; itemId: string; checked: boolean }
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

// ---- the flowchart a drawing holds (the core's drawingGraph) --------------------------

const NODE_SHAPES: Record<string, DShape> = { rectangle: 'box', diamond: 'diamond', ellipse: 'pill' }
const elementText = (element: DrawingElement): string => {
  const value = typeof element.originalText === 'string' ? element.originalText : element.text
  return typeof value === 'string' ? value : ''
}
const bindingTo = (value: unknown): string | null =>
  value && typeof value === 'object' && typeof (value as { elementId?: unknown }).elementId === 'string' ? (value as { elementId: string }).elementId : null
const clip = (value: string, max: number): string => {
  const line = value.replace(/\s+/g, ' ').trim(), chars = [...line]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : line
}

/**
 * The flowchart in a drawing: each box, diamond and ellipse (labelled by the text inside it) and each free
 * text is a step; each arrow bound at both ends to different steps is a connection. Deleted elements are gone.
 */
export function drawingGraph(drawing: DrawingElement[]): { nodes: DNode[]; edges: DEdge[] } {
  const live = drawing.filter(element => element.isDeleted !== true)
  const textIn = new Map<string, string>()
  for (const element of live) if (element.type === 'text' && typeof element.containerId === 'string') textIn.set(element.containerId, elementText(element))
  const label = (value: string) => clip(value, DRAWING_LIMITS.short)
  const position = (element: DrawingElement) => Number.isFinite(element.x) && Number.isFinite(element.y)
    ? { x: Math.max(-100_000, Math.min(100_000, Math.round(element.x as number))), y: Math.max(-100_000, Math.min(100_000, Math.round(element.y as number))) } : {}
  const nodes: DNode[] = []
  for (const element of live) {
    if (nodes.length >= DRAWING_LIMITS.nodes) break
    if (NODE_SHAPES[element.type]) nodes.push({ id: element.id, label: label(textIn.get(element.id) ?? ''), shape: NODE_SHAPES[element.type], ...position(element) })
    else if (element.type === 'text' && typeof element.containerId !== 'string') nodes.push({ id: element.id, label: label(elementText(element)), shape: 'box', ...position(element) })
  }
  const steps = new Set(nodes.map(node => node.id))
  const edges: DEdge[] = []
  for (const element of live) {
    if (edges.length >= DRAWING_LIMITS.edges) break
    if (element.type !== 'arrow') continue
    const from = bindingTo(element.startBinding), to = bindingTo(element.endBinding)
    if (!from || !to || from === to || !steps.has(from) || !steps.has(to)) continue
    const text = label(textIn.get(element.id) ?? '')
    edges.push({ id: element.id, from, to, ...(text ? { label: text } : {}) })
  }
  return { nodes, edges }
}
