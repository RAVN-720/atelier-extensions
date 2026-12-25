import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
/**
 * Vendored from the core's src/shared/page-blocks.ts (docs/page-blocks.md): the `blocks` task page kind,
 * a layout of sections (or columns × rows) holding typed blocks. Types, the drawing reader and the text fields the
 * person edits in place (copied verbatim from the core's section of the same name); the daemon validates.
 */
import type { CanvasImage } from './contracts/canvas'
import type { DrawioDiff } from './drawio-xml'
import { ValidationError } from './validation'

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
  /** A native draw.io file (`<mxfile>`, uncompressed), edited in place in the bundled draw.io editor and by agents (drawio-xml.ts). */
  | { type: 'drawio'; id: string; title?: string; xml: string }
/** An extension's block: `ext:<extId>/<name>`; a client without its renderer shows `data` in the generic output view. */
export interface ExtBlock { type: `ext:${string}`; data: Record<string, unknown> }
/** span: dashboard only, default 12. */
export type Block = { id?: string; span?: 3 | 4 | 6 | 8 | 12 } & (BlockBody | ExtBlock)
export type BlockOf<T extends BlockBody['type']> = { id?: string; span?: 3 | 4 | 6 | 8 | 12 } & Extract<BlockBody, { type: T }>
export type DiagramBlock = BlockOf<'diagram'>
export type DrawioBlock = BlockOf<'drawio'>

/** Person edits (`taskPage.edit`). The whole drawing (the host reads nodes and edges from it), the whole diagram content, one checklist item, or the whole `.drawio` file. */
export type TaskPageEditOp = { kind: 'diagram'; drawing: DrawingElement[] } | { kind: 'diagram'; nodes: DNode[]; edges: DEdge[] } | { kind: 'check'; itemId: string; checked: boolean } | { kind: 'drawio'; xml: string }
/**
 * One text field set in place (`path` as in `textFieldAt`). It is written onto the current revision when the field
 * still holds `before`, whatever `baseRev` is, so an agent revision elsewhere never blocks typing.
 */
export interface TaskPageTextOp { kind: 'text'; path: string; before: string; after: string }
export type TaskPageEditInput = { canvasId: string; baseRev: number; blockId: string; op: TaskPageEditOp } | { canvasId: string; baseRev: number; blockId?: never; op: TaskPageTextOp }
/**
 * `wrote: false`: the page already held this content at `rev` (nothing was written). A `drawio` op is never refused
 * for a stale base: the host merges it by cell with what changed since `baseRev` (the person's version of a cell both
 * changed wins) and `merged` is the file it stored then.
 */
export type TaskPageEditResult = { ok: true; rev: number; wrote: boolean; merged?: string } | { ok: false; changed: true; rev: number; /** A text op: the field's text now (null: gone). */ current?: string | null } | { ok: false; changed?: false; error: string }
/** `seen`: the question and the choice's words as they were on screen; the host refuses (`changed`) when the block says otherwise. */
export interface TaskPageAnswerInput { canvasId: string; blockId: string; choiceId: string; seen: { question: string; label: string } }
/** `posted: false`: the answer is recorded but its message in the task's conversation is still owed (answering again retries it). */
export type TaskPageAnswerResult = { ok: true; rev: number; wrote: boolean; posted: boolean } | { ok: false; changed: true; rev: number } | { ok: false; changed?: false; error: string }
/** The host works out what the person changed in that diagram since the last handover; without `blockId`, in the page's text. */
export interface TaskPageSendEditsInput { canvasId: string; blockId?: string }
export type TaskPageSendEditsResult = { ok: true; rev: number; message: string; posted: boolean } | { ok: false; error: string }
/**
 * A comment on the page (`anchor`) made on revision `rev`, or a reply in `threadId`; it goes into the task's conversation.
 * A retry of `requestId` writes and posts nothing new.
 */
export interface TaskPageCommentInput { canvasId: string; rev: number; anchor?: import('./contracts/canvas').CanvasAnchor; body: string; requestId: string; threadId?: string }
/** `posted: false`: the comment is kept but its message did not go out; sending the same `requestId` again retries it. */
export interface TaskPageCommentResult { ok: true; threadId: string; messageId: string; posted: boolean }
/** On `canvas.get`: per diagram block, the person's revisions not yet handed over; `text` while text edits wait. */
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
export const clip = (value: string, max: number): string => {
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

const quoted = (value: string) => `「${clip(value, 60)}」`
/** A draw.io diagram's changes as short phrases (the core's `describeDrawioDiff`). */
export function describeDrawioDiff(diff: DrawioDiff, limit = 24): string[] {
  const parts = [
    ...diff.pagesAdded.map(name => msg`新增分頁${quoted(name)}`),
    ...diff.pagesRenamed.map(change => msg`分頁${quoted(change.from)}改名為${quoted(change.to)}`),
    ...diff.pagesRemoved.map(name => msg`刪除分頁${quoted(name)}`),
    ...diff.added.map(name => msg`新增${quoted(name)}`),
    ...diff.renamed.map(change => msg`${quoted(change.from)}改成${quoted(change.to)}`),
    ...diff.removed.map(name => msg`刪除${quoted(name)}`)
  ]
  const listed = parts.length > limit ? [...parts.slice(0, limit), msg`另有 ${parts.length - limit} 處`] : parts
  return diff.changed ? [...listed, msg`移動或調整了 ${diff.changed} 個圖形`] : listed
}

export type BlockType = BlockBody['type']
type Rec = Record<string, unknown>
const isObject = (value: unknown): value is Rec => !!value && typeof value === 'object' && !Array.isArray(value)

// ---- text fields the person edits in place -----------------------------------------

/** `markdown`: paragraphs of Markdown; `inline`: one line of inline Markdown; `plain`: code, several lines, no Markdown. */
export type TextFieldKind = 'markdown' | 'inline' | 'plain'
/**
 * Every text field the person may edit on the page, by owner: a block type, or `section` / `column` /
 * `row` for the page's own titles. Field patterns are dot-separated keys, where `#` is any list index and
 * `*` any key (a table's cells). Numbers, ids, states, marks, urls, pictures, `ask` and `diagram` are not here.
 */
export const TEXT_FIELDS: Readonly<Record<BlockType | 'section' | 'column' | 'row', Readonly<Record<string, TextFieldKind>>>> = {
  section: { title: 'inline' }, column: { title: 'inline' }, row: { label: 'inline' },
  heading: { text: 'inline', lead: 'inline' },
  text: { markdown: 'markdown' },
  callout: { title: 'inline', text: 'markdown' },
  facts: { 'items.#.label': 'inline', 'items.#.value': 'markdown' },
  quote: { text: 'markdown', source: 'inline' },
  list: { 'items.#': 'markdown' },
  questions: { 'items.#': 'markdown' },
  code: { text: 'plain' },
  table: { 'columns.#.label': 'inline', 'rows.#.group': 'inline', 'rows.#.cells.*': 'inline', 'rows.#.cells.*.text': 'inline' },
  timeline: { 'items.#.when': 'inline', 'items.#.title': 'inline', 'items.#.text': 'inline' },
  kanban: { 'columns.#.title': 'inline', 'columns.#.cards.#': 'inline' },
  options: { 'items.#.title': 'inline', 'items.#.pros.#': 'inline', 'items.#.cons.#': 'inline' },
  stepper: { 'steps.#.label': 'inline' },
  checklist: { 'items.#.text': 'inline' },
  links: { 'items.#.label': 'inline', 'items.#.meta': 'inline' },
  metrics: { 'items.#.label': 'inline', 'items.#.note': 'inline' },
  delta: { label: 'inline', 'before.label': 'inline', 'after.label': 'inline', change: 'inline' },
  bars: { title: 'inline', 'items.#.label': 'inline' },
  share: { label: 'inline' },
  line: { title: 'inline', 'x.#': 'inline', 'series.#.name': 'inline' },
  gallery: {}, compare: {}, annotated: {}, ask: {}, diagram: {}, drawio: {}
}

export interface TextField { kind: TextFieldKind; value: string }
export interface TextFieldEntry extends TextField { path: string }
/** A text the person changed: `where` says in a few Chinese words where it is on the page. */
export interface TextChange { path: string; where: string; before: string; after: string }

const INDEX = /^(0|[1-9]\d*)$/
type Located =
  | { found: 'field'; kind: TextFieldKind; value: string; owner: Rec; key: string | number }
  | { found: 'missing' } | { found: 'not_editable' }
interface PathPlace { section?: number; column?: number; row?: number; columnId?: string; block?: Block; blockPath?: string; field: string[] }

/** Where a path points: the page's own title or label, or a block and the field segments in it. Null when the path is not a page path at all. */
function placeOf(doc: BlocksDoc, path: string): PathPlace | 'missing' | null {
  if (typeof path !== 'string' || path.length > 400) return null
  const parts = path.split('.')
  const index = (part: string | undefined, prefix: string) => part && part.startsWith(prefix) && INDEX.test(part.slice(prefix.length)) ? Number(part.slice(prefix.length)) : null
  if (doc.layout === 'columns') {
    const c = index(parts[0], 'c')
    if (c !== null) return parts.length === 2 && parts[1] === 'title' ? (doc.columns[c] ? { column: c, field: ['title'] } : 'missing') : null
    const r = index(parts[0], 'r')
    if (r === null || parts.length < 2) return null
    const row = doc.rows[r]
    if (parts.length === 2 && parts[1] === 'label') return row ? { row: r, field: ['label'] } : 'missing'
    if (!row) return 'missing'
    const columnId = parts[1], entry = Object.hasOwn(row.cells, columnId) ? row.cells[columnId] : undefined
    return entry ? { row: r, columnId, block: entry, blockPath: `${parts[0]}.${columnId}`, field: parts.slice(2) } : 'missing'
  }
  const s = index(parts[0], 's')
  if (s === null || parts.length < 2) return null
  const section = doc.sections[s]
  if (parts.length === 2 && parts[1] === 'title') return section ? { section: s, field: ['title'] } : 'missing'
  const b = index(parts[1], 'b')
  if (b === null) return null
  const entry = section?.blocks[b]
  return entry ? { section: s, block: entry, blockPath: `${parts[0]}.${parts[1]}`, field: parts.slice(2) } : 'missing'
}

/** The pattern of `TEXT_FIELDS[owner]` these segments follow, walking the object; what is found there. */
function locate(doc: BlocksDoc, path: string): Located {
  const place = placeOf(doc, path)
  if (place === null) return { found: 'not_editable' }
  if (place === 'missing') return { found: 'missing' }
  if (!place.block) {
    const owner: Rec = place.section !== undefined ? (doc as Extract<BlocksDoc, { sections: unknown }>).sections[place.section] as unknown as Rec
      : place.column !== undefined ? (doc as Extract<BlocksDoc, { columns: unknown }>).columns[place.column] as unknown as Rec
        : (doc as Extract<BlocksDoc, { rows: unknown }>).rows[place.row!] as unknown as Rec
    const key = place.field[0]
    return typeof owner[key] === 'string' ? { found: 'field', kind: 'inline', value: owner[key] as string, owner, key } : { found: 'missing' }
  }
  const fields = Object.hasOwn(TEXT_FIELDS, place.block.type) ? TEXT_FIELDS[place.block.type as BlockType] : {}
  const segments = place.field
  if (!segments.length || ['type', 'id', 'span'].includes(segments[0])) return { found: 'not_editable' }
  let missing = false
  for (const [pattern, kind] of Object.entries(fields)) {
    const want = pattern.split('.')
    if (want.length !== segments.length || !want.every((part, i) => part === '#' ? INDEX.test(segments[i]) : part === '*' ? segments[i].length > 0 : part === segments[i])) continue
    let owner: unknown = place.block, key: string | number = ''
    for (let i = 0; i < segments.length; i++) {
      if (i > 0) owner = (owner as Rec)[key]
      key = want[i] === '#' ? Number(segments[i]) : segments[i]
      const holds = want[i] === '#' ? Array.isArray(owner) && (key as number) < owner.length : isObject(owner) && Object.hasOwn(owner, key)
      if (!holds) { owner = null; break }
    }
    const value = owner ? (owner as Rec)[key] : undefined
    // A table cell written as an object is edited through its `text`; a value of another shape is not text.
    if (typeof value === 'string') return { found: 'field', kind, value, owner: owner as Rec, key }
    if (value === undefined) missing = true
  }
  return missing ? { found: 'missing' } : { found: 'not_editable' }
}

/** The text at `path` and how it is edited; null when the path names no editable text field, or the field is not there. */
export function textFieldAt(doc: BlocksDoc, path: string): TextField | null {
  const place = locate(doc, path)
  return place.found === 'field' ? { kind: place.kind, value: place.value } : null
}

/**
 * The page with the text at `path` set to `value` (a copy; a cell object keeps its mark and status).
 * Throws ValidationError for a path that names no editable text field, and with code `page_field_missing`
 * when the field is not on the page. The caller validates the whole page afterwards.
 */
export function setTextField(doc: BlocksDoc, path: string, value: string): BlocksDoc {
  if (typeof value !== 'string') throw new ValidationError(uiText('文字不正確。'))
  const copy = JSON.parse(JSON.stringify(doc)) as BlocksDoc
  const place = locate(copy, path)
  if (place.found === 'not_editable') throw new ValidationError(uiText('這一欄不能在頁面上改。'))
  if (place.found === 'missing') throw new ValidationError(uiText('這一欄不在頁面上。'), 'page_field_missing')
  ;(place.owner as Record<string | number, unknown>)[place.key] = value
  return copy
}

/** The block at a block path (`s2.b4`, or `r1.<columnId>` on a columns page); null when there is none. */
export function blockAtPath(doc: BlocksDoc, path: string): Block | null {
  const place = placeOf(doc, path)
  return place && place !== 'missing' && place.block && !place.field.length ? place.block : null
}

/** Every editable text field of the page in reading order, with its path and value. */
export function listTextFields(doc: BlocksDoc): TextFieldEntry[] {
  const found: TextFieldEntry[] = []
  const fieldsOf = (entry: Block, prefix: string) => {
    if (!Object.hasOwn(TEXT_FIELDS, entry.type) || !Object.keys(TEXT_FIELDS[entry.type as BlockType]).length) return
    const walk = (value: unknown, segments: string[]) => {
      if (typeof value === 'string') {
        const path = [prefix, ...segments].join('.'), field = textFieldAt(doc, path)
        if (field) found.push({ path, ...field })
      } else if (Array.isArray(value)) value.forEach((item, i) => walk(item, [...segments, String(i)]))
      else if (isObject(value)) for (const [key, item] of Object.entries(value)) if (segments.length || !['type', 'id', 'span'].includes(key)) walk(item, [...segments, key])
    }
    walk(entry, [])
  }
  const own = (path: string) => { const field = textFieldAt(doc, path); if (field) found.push({ path, ...field }) }
  if (doc.layout === 'columns') {
    doc.columns.forEach((_column, c) => own(`c${c}.title`))
    doc.rows.forEach((row, r) => {
      own(`r${r}.label`)
      for (const column of doc.columns) if (Object.hasOwn(row.cells, column.id)) fieldsOf(row.cells[column.id], `r${r}.${column.id}`)
    })
  } else doc.sections.forEach((section, s) => {
    own(`s${s}.title`)
    section.blocks.forEach((entry, b) => fieldsOf(entry, `s${s}.b${b}`))
  })
  return found
}

const BLOCK_NAMES: Record<BlockType, string> = {
  get heading() { return uiText('標題') }, get text() { return uiText('文字') }, get callout() { return uiText('提示') }, get facts() { return uiText('重點') }, get quote() { return uiText('引言') }, get list() { return uiText('條列') }, get code() { return uiText('程式碼') }, get metrics() { return uiText('指標') }, get delta() { return uiText('前後比較') },
  get bars() { return uiText('長條圖') }, get share() { return uiText('佔比') }, get line() { return uiText('折線圖') }, get table() { return uiText('表格') }, get gallery() { return uiText('圖片') }, get compare() { return uiText('前後對照') }, get annotated() { return uiText('標註圖') }, get links() { return uiText('連結') }, get stepper() { return uiText('步驟') },
  get timeline() { return uiText('時間軸') }, get checklist() { return uiText('勾選清單') }, get kanban() { return uiText('看板') }, get options() { return uiText('選項比較') }, get ask() { return uiText('問題') }, get questions() { return uiText('待答問題') }, get diagram() { return uiText('流程圖') }, get drawio() { return uiText('draw.io 圖') }
}
const FIELD_NAMES: Record<string, string> = {
  text: '', markdown: '', get title() { return uiText('標題') }, get lead() { return uiText('導言') }, get label() { return uiText('名稱') }, get value() { return uiText('內容') }, get source() { return uiText('出處') }, get group() { return uiText('分組') }, get when() { return uiText('時間') }, get meta() { return uiText('說明') },
  get note() { return uiText('註記') }, get change() { return uiText('變化') }, get name() { return uiText('名稱') }, get before() { return uiText('之前') }, get after() { return uiText('之後') }
}
const UNITS: Record<string, string> = { get items() { return uiText('項') }, get rows() { return uiText('列') }, get columns() { return uiText('欄') }, get steps() { return uiText('步') }, get cards() { return uiText('張卡') }, get series() { return uiText('條線') }, get x() { return uiText('個橫軸標籤') } }
const named = (value: string | undefined, max = 30) => value?.trim() ? `「${clip(value, max)}」` : ''

/**
 * Where a field path or block path is on the page, in a few Chinese words:
 * `「證據：產品耦合」表格第 3 列「Kind」`. A page-level comment (null) is `整頁`; an unknown path is itself.
 */
export function pathWhere(doc: BlocksDoc, path: string | null): string {
  if (path === null) return uiText('整頁')
  const place = placeOf(doc, path)
  if (!place || place === 'missing') return path
  let head: string
  if (doc.layout === 'columns') {
    if (place.column !== undefined) return msg`${named(doc.columns[place.column].title) || msg`第 ${place.column + 1} `}欄標題`
    const row = doc.rows[place.row!]
    if (!place.block) return msg`${named(row.label) || msg`第 ${place.row! + 1} `}列標題`
    const column = doc.columns.findIndex(entry => entry.id === place.columnId)
    head = msg`${named(doc.columns[column]?.title) || msg`第 ${column + 1} `}欄、${named(row.label) || msg`第 ${place.row! + 1} `}列的`
  } else {
    const section = doc.sections[place.section!]
    const name = named(section.title) || msg`第 ${place.section! + 1} 段`
    if (!place.block) return msg`${name}${section.title?.trim() ? uiText('段') : ''}標題`
    head = name
  }
  const entry = place.block, type = entry.type as BlockType
  let where = `${head}${Object.hasOwn(BLOCK_NAMES, type) ? BLOCK_NAMES[type] : uiText('區塊')}`
  const segments = place.field
  for (let i = 0; i < segments.length; i++) {
    const key = segments[i], next = segments[i + 1]
    if (next !== undefined && INDEX.test(next)) {
      const n = Number(next) + 1
      where += key === 'pros' ? msg`優點第 ${n} 條` : key === 'cons' ? msg`缺點第 ${n} 條` : msg`第 ${n} ${UNITS[key] ?? uiText('項')}`
      i++
    } else if (key === 'cells' && type === 'table' && next !== undefined) {
      const column = (entry as Extract<Block, { type: 'table' }>).columns.find(candidate => candidate.key === next)
      where += named(column?.label) || `「${next}」`
      i++
    } else where += FIELD_NAMES[key] ?? ''
  }
  return where
}

/** What changed in the page's text from `before` to `after`, field by field (a field on one side only counts as empty on the other). */
export function diffTextFields(before: BlocksDoc, after: BlocksDoc): TextChange[] {
  const old = new Map(listTextFields(before).map(field => [field.path, field.value]))
  const now = listTextFields(after)
  const changes: TextChange[] = []
  for (const field of now) {
    const was = old.get(field.path) ?? ''
    old.delete(field.path)
    if (was !== field.value) changes.push({ path: field.path, where: pathWhere(after, field.path), before: was, after: field.value })
  }
  for (const [path, was] of old) if (was) changes.push({ path, where: pathWhere(before, path), before: was, after: '' })
  return changes
}

/** The changes as `<where>：「before」→「after」`, at most `limit`, then how many more. */
export function describeTextChanges(changes: TextChange[], limit = 12): string[] {
  const parts = changes.slice(0, limit).map(change => `${change.where}：「${clip(change.before, 60)}」→「${clip(change.after, 60)}」`)
  return changes.length > limit ? [...parts, msg`另外 ${changes.length - limit} 處`] : parts
}
