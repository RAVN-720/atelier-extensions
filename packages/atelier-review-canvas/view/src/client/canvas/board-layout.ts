import type { CanvasAnchor, CanvasBlock, CanvasFrame, CanvasPage, CanvasRect, CanvasShape, CanvasThread } from '../../shared/contracts/canvas'
import { canvasPlace } from '../../shared/canvas-doc'
import { openItem, pageLines, rectOf } from './canvas-model'

/**
 * A canvas tab lays every page out on one plane (docs/review-canvas.md). A page with a `frame` sits there at its
 * own width; the others fill a grid in the pages' order below the placed ones. The page name sits above each board.
 * Units are world pixels; a board is BOARD wide unless its frame says otherwise.
 */
export const BOARD = 1000
/** Room above a captioned picture: the caption keeps a readable size on screen, like the page name. */
export const CAPTION = 112
export const GAP_X = 96, GAP_Y = 200
const BETWEEN = 28, TEXT_LINE = 42, TEXT_CHARS = 34
/** A draw.io card's height for its width: room for the editor's toolbar and a diagram beneath it. */
export const DRAWIO_RATIO = 0.62
/** The ranges a frame may hold (the host refuses others). */
export const FRAME_LIMITS = { xy: 100_000, minW: 200, maxW: 4000 } as const

export interface BoardBlock { block: CanvasBlock; x: number; y: number; w: number; h: number; kind: 'image' | 'text' | 'drawio'; caption: string }
export interface Board { page: CanvasPage; x: number; y: number; w: number; h: number; blocks: BoardBlock[]; /** Sits at its page's frame. */ framed: boolean }
/**
 * Boards in drawing order (later ones on top), shifted so the plane's bounding box starts at 0,0.
 * `origin` is that shift: a board's frame is its x, y plus `origin`.
 */
export interface BoardLayout { boards: Board[]; width: number; height: number; origin: { x: number; y: number } }

export const boardColumns = (count: number) => count <= 1 ? 1 : count <= 4 ? 2 : 3
const textHeight = (text: string, w: number) => {
  const chars = Math.max(4, Math.floor(TEXT_CHARS * w / BOARD))
  return Math.max(1, text.split('\n').reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / chars)), 0)) * TEXT_LINE + 24
}
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
/** A page's frame when it holds one the plane can draw; a width out of range falls back to BOARD. */
export function frameOf(page: CanvasPage): Required<CanvasFrame> | null {
  const frame = page.frame
  if (!frame || !finite(frame.x) || !finite(frame.y)) return null
  const w = finite(frame.w) && frame.w >= FRAME_LIMITS.minW && frame.w <= FRAME_LIMITS.maxW ? frame.w : BOARD
  return { x: frame.x, y: frame.y, w }
}

/** Pictures and draw.io cards in their order at the board's width; a page without either shows its words, wrapped at that width. */
function stackOf(page: CanvasPage, w: number) {
  const blocks: BoardBlock[] = []
  let y = 0
  for (const block of page.blocks) {
    if (!block.image && !block.drawio) continue
    const caption = block.label?.trim() ?? ''
    if (caption) y += CAPTION
    const h = block.image ? Math.round(w * block.image.height / Math.max(1, block.image.width)) : Math.round(w * DRAWIO_RATIO)
    blocks.push({ block, x: 0, y, w, h, kind: block.image ? 'image' : 'drawio', caption })
    y += h + BETWEEN
  }
  if (!blocks.length) {
    const text = pageLines(page).join('\n') || page.title
    const h = textHeight(text, w)
    blocks.push({ block: { id: '', nature: 'evidence', text }, x: 0, y: 0, w, h, kind: 'text', caption: '' })
    y = h + BETWEEN
  }
  return { blocks, h: Math.max(1, y - BETWEEN) }
}

export function boardLayout(pages: readonly CanvasPage[]): BoardLayout {
  const placed: Array<Board | null> = pages.map(page => {
    const frame = frameOf(page)
    if (!frame) return null
    const stack = stackOf(page, frame.w)
    return { page, x: frame.x, y: frame.y, w: frame.w, h: stack.h, blocks: stack.blocks, framed: true }
  })
  const framed = placed.filter((board): board is Board => !!board)
  const left = framed.length ? Math.min(...framed.map(board => board.x)) : 0
  const below = framed.length ? Math.max(...framed.map(board => board.y + board.h)) + GAP_Y : 0
  // The rest: today's grid, counted over the unplaced pages only.
  const loose = pages.flatMap((page, index) => placed[index] ? [] : [{ index, page, ...stackOf(page, BOARD) }])
  const columns = boardColumns(loose.length)
  const rows: number[] = []
  loose.forEach((stack, at) => { const row = Math.floor(at / columns); rows[row] = Math.max(rows[row] ?? 0, stack.h) })
  const tops: number[] = []
  rows.reduce((top, height, row) => { tops[row] = top; return top + height + GAP_Y }, below)
  loose.forEach((stack, at) => {
    placed[stack.index] = { page: stack.page, x: left + (at % columns) * (BOARD + GAP_X), y: tops[Math.floor(at / columns)], w: BOARD, h: stack.h, blocks: stack.blocks, framed: false }
  })
  const all = placed as Board[]
  if (!all.length) return { boards: [], width: 0, height: 0, origin: { x: 0, y: 0 } }
  const origin = { x: Math.min(...all.map(board => board.x)), y: Math.min(...all.map(board => board.y)) }
  const boards = all.map(board => {
    const x = board.x - origin.x, y = board.y - origin.y
    return { ...board, x, y, blocks: board.blocks.map(entry => ({ ...entry, x: x + entry.x, y: y + entry.y })) }
  })
  return { boards, origin, width: Math.max(...boards.map(board => board.x + board.w)), height: Math.max(...boards.map(board => board.y + board.h)) }
}

/** What a point on the plane is on, topmost board first: a picture (with where on it, 0..1), else a page's board, else nothing. */
export function hitBoard(layout: BoardLayout, at: { x: number; y: number }): { board: Board; block: BoardBlock | null; u: number; v: number } | null {
  for (let index = layout.boards.length - 1; index >= 0; index--) {
    const board = layout.boards[index]
    if (at.x < board.x || at.x > board.x + board.w || at.y < board.y || at.y > board.y + board.h) continue
    const block = board.blocks.find(entry => entry.kind === 'image' && at.y >= entry.y && at.y <= entry.y + entry.h) ?? null
    return { board, block, u: block ? (at.x - block.x) / block.w : 0, v: block ? (at.y - block.y) / block.h : 0 }
  }
  return null
}

/** The draw.io card under a point on the plane, topmost board first (a comment there is on the page as a whole). */
export function hitDrawio(layout: BoardLayout, at: { x: number; y: number }): { board: Board; block: BoardBlock } | null {
  const hit = hitBoard(layout, at)
  const block = hit?.board.blocks.find(entry => entry.kind === 'drawio' && at.x >= entry.x && at.x <= entry.x + entry.w && at.y >= entry.y && at.y <= entry.y + entry.h)
  return hit && block ? { board: hit.board, block } : null
}

/** The comment a press (and a drag from it) makes: on one picture a spot or a region, otherwise the page as a whole. */
export function commentAnchor(layout: BoardLayout, from: { x: number; y: number }, to: { x: number; y: number } | null): CanvasAnchor | null {
  const hit = hitBoard(layout, from)
  if (!hit) return null
  if (!hit.block) return { pageId: hit.board.page.id, blockId: null, shape: { kind: 'page' } }
  const { block } = hit
  const point = { x: hit.u, y: hit.v }
  if (!to) return { pageId: hit.board.page.id, blockId: block.block.id, shape: { kind: 'point', x: clamp(point.x), y: clamp(point.y) } }
  const rect = rectOf(point, { x: (to.x - block.x) / block.w, y: (to.y - block.y) / block.h })
  return { pageId: hit.board.page.id, blockId: block.block.id, shape: { kind: 'region', rect } }
}
const clamp = (value: number) => Math.min(1, Math.max(0, value))

/** Where a thread sits on the plane: its spot, its region, or the top corner of its page's board. */
export interface BoardMark { thread: CanvasThread; unsent: boolean; at: { x: number; y: number }; rect: CanvasRect | null }
export function boardMarks(layout: BoardLayout, doc: { pages: CanvasPage[] }, threads: readonly CanvasThread[]): BoardMark[] {
  const corner = new Map<string, number>()
  return threads.flatMap((thread): BoardMark[] => {
    const place = canvasPlace(doc, thread.anchor)
    const board = place && layout.boards.find(entry => entry.page.id === place.page.id)
    if (!board) return []
    const unsent = !!openItem(thread)
    const block = place.block ? board.blocks.find(entry => entry.block.id === place.block!.id) : null
    const shape: CanvasShape = thread.anchor.shape
    if (block && shape.kind === 'region') {
      const rect = { x: block.x + shape.rect.x * block.w, y: block.y + shape.rect.y * block.h, w: shape.rect.w * block.w, h: shape.rect.h * block.h }
      return [{ thread, unsent, at: { x: rect.x, y: rect.y }, rect }]
    }
    if (block && shape.kind === 'point') return [{ thread, unsent, at: { x: block.x + shape.x * block.w, y: block.y + shape.y * block.h }, rect: null }]
    const index = corner.get(board.page.id) ?? 0
    corner.set(board.page.id, index + 1)
    return [{ thread, unsent, at: { x: board.x + board.w - 24 - index * 40, y: board.y + 24 }, rect: null }]
  })
}
