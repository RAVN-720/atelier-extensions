import type { CanvasAnchor, CanvasBlock, CanvasPage, CanvasRect, CanvasShape, CanvasThread } from '../../shared/contracts/canvas'
import { canvasPlace } from '../../shared/canvas-doc'
import { openItem, pageLines, rectOf } from './canvas-model'

/**
 * A canvas tab lays every page out on one plane (docs/review-canvas.md): a grid of boards in the
 * pages' order, the page name above each. Units are world pixels; a board is BOARD wide.
 */
export const BOARD = 1000
/** Room above a captioned picture: the caption keeps a readable size on screen, like the page name. */
export const CAPTION = 112
const GAP_X = 96, GAP_Y = 200, BETWEEN = 28, TEXT_LINE = 42, TEXT_CHARS = 34

export interface BoardBlock { block: CanvasBlock; x: number; y: number; w: number; h: number; kind: 'image' | 'text'; caption: string }
export interface Board { page: CanvasPage; x: number; y: number; w: number; h: number; blocks: BoardBlock[] }
export interface BoardLayout { boards: Board[]; width: number; height: number }

export const boardColumns = (count: number) => count <= 1 ? 1 : count <= 4 ? 2 : 3
const textHeight = (text: string) => Math.max(1, text.split('\n').reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / TEXT_CHARS)), 0)) * TEXT_LINE + 24

/** Pictures in their order at the board's width; a page without pictures shows its words. */
export function boardLayout(pages: readonly CanvasPage[]): BoardLayout {
  const columns = boardColumns(pages.length)
  const stacks = pages.map(page => {
    const blocks: BoardBlock[] = []
    let y = 0
    for (const block of page.blocks) {
      if (!block.image) continue
      const caption = block.label?.trim() ?? ''
      if (caption) y += CAPTION
      const h = Math.round(BOARD * block.image.height / Math.max(1, block.image.width))
      blocks.push({ block, x: 0, y, w: BOARD, h, kind: 'image', caption })
      y += h + BETWEEN
    }
    if (!blocks.length) {
      const text = pageLines(page).join('\n') || page.title
      const h = textHeight(text)
      blocks.push({ block: { id: '', nature: 'evidence', text }, x: 0, y: 0, w: BOARD, h, kind: 'text', caption: '' })
      y = h + BETWEEN
    }
    return { page, blocks, h: Math.max(1, y - BETWEEN) }
  })
  const rows: number[] = []
  stacks.forEach((stack, index) => { const row = Math.floor(index / columns); rows[row] = Math.max(rows[row] ?? 0, stack.h) })
  const tops: number[] = []
  rows.reduce((top, height, row) => { tops[row] = top; return top + height + GAP_Y }, 0)
  const boards = stacks.map((stack, index): Board => {
    const x = (index % columns) * (BOARD + GAP_X), y = tops[Math.floor(index / columns)]
    return { page: stack.page, x, y, w: BOARD, h: stack.h, blocks: stack.blocks.map(entry => ({ ...entry, x: x + entry.x, y: y + entry.y })) }
  })
  return { boards, width: Math.min(pages.length, columns) * (BOARD + GAP_X) - GAP_X, height: rows.reduce((sum, height) => sum + height + GAP_Y, 0) - GAP_Y }
}

/** What a point on the plane is on: a picture (with where on it, 0..1), else a page's board, else nothing. */
export function hitBoard(layout: BoardLayout, at: { x: number; y: number }): { board: Board; block: BoardBlock | null; u: number; v: number } | null {
  for (const board of layout.boards) {
    if (at.x < board.x || at.x > board.x + board.w || at.y < board.y || at.y > board.y + board.h) continue
    const block = board.blocks.find(entry => entry.kind === 'image' && at.y >= entry.y && at.y <= entry.y + entry.h) ?? null
    return { board, block, u: block ? (at.x - block.x) / block.w : 0, v: block ? (at.y - block.y) / block.h : 0 }
  }
  return null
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
