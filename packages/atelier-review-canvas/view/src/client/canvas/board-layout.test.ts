import { expect, it } from 'vitest'
import type { CanvasPage, CanvasThread } from '../../shared/contracts/canvas'
import { BOARD, boardLayout, boardMarks, commentAnchor, hitBoard, CAPTION } from './board-layout'

const image = (width: number, height: number) => ({ sha256: `${width}x${height}`, mime: 'image/png' as const, width, height, bytes: 1 })
const page = (id: string, blocks: CanvasPage['blocks'], extra: Partial<CanvasPage> = {}): CanvasPage => ({ id, title: id, blocks, ...extra })
const pages = [
  page('a', [{ id: 'after', nature: 'evidence', image: image(2000, 1000) }]),
  page('b', [{ id: 'before', nature: 'evidence', label: '修改前', image: image(1000, 1000) }, { id: 'after', nature: 'evidence', label: '修改後', image: image(1000, 500) }]),
  page('c', [{ id: 'words', nature: 'evidence', text: '沒有截圖' }], { result: 'not_run' })
]
const thread = (id: string, anchor: CanvasThread['anchor'], state: 'open' | 'dropped'): CanvasThread => ({
  id, number: 1, anchor, anchorRev: 1, crop: null, createdAt: 0, messages: [],
  items: [{ id: `${id}-item`, threadId: id, text: 'x', state, sentVisitId: null, result: null, resultRecordId: null, createdAt: 0, updatedAt: 0 }]
})

it('lays the pages out as boards in their order, pictures at the board width and a page of words as text', () => {
  const layout = boardLayout(pages)
  expect(layout.boards.map(board => [board.page.id, board.x, board.y])).toEqual([['a', 0, 0], ['b', BOARD + 96, 0], ['c', 0, CAPTION + 1000 + 28 + CAPTION + 500 + 200]])
  expect(layout.boards[1].blocks.map(block => [block.block.id, block.y, block.h, block.caption])).toEqual([['before', CAPTION, 1000, '修改前'], ['after', CAPTION + 1000 + 28 + CAPTION, 500, '修改後']])
  expect(layout.boards[2].blocks).toMatchObject([{ kind: 'text', block: { text: '沒有截圖' } }])
  expect(layout.width).toBe(BOARD * 2 + 96)
})

it('turns a press into a spot, a drag into a region on that picture, and a press beside the pictures into the page', () => {
  const layout = boardLayout(pages), b = layout.boards[1]
  const spot = { x: b.x + 250, y: b.blocks[0].y + 500 }
  expect(commentAnchor(layout, spot, null)).toEqual({ pageId: 'b', blockId: 'before', shape: { kind: 'point', x: 0.25, y: 0.5 } })
  expect(commentAnchor(layout, spot, { x: b.x + 750, y: b.blocks[0].y + 900 })).toEqual({ pageId: 'b', blockId: 'before', shape: { kind: 'region', rect: { x: 0.25, y: 0.5, w: 0.5, h: 0.4 } } })
  // Dragged past the picture's edge: the region stops there.
  expect(commentAnchor(layout, spot, { x: b.x + 2000, y: b.blocks[0].y - 400 })?.shape).toEqual({ kind: 'region', rect: { x: 0.25, y: 0, w: 0.75, h: 0.5 } })
  expect(commentAnchor(layout, { x: layout.boards[2].x + 10, y: layout.boards[2].y + 10 }, null)).toEqual({ pageId: 'c', blockId: null, shape: { kind: 'page' } })
  expect(commentAnchor(layout, { x: -50, y: -50 }, null)).toBeNull()
  expect(hitBoard(layout, { x: BOARD + 40, y: 10 })).toBeNull()
})

it('draws an open comment as unsent and one sent to the agent as sent, each where it was made', () => {
  const layout = boardLayout(pages), a = layout.boards[0], c = layout.boards[2]
  const marks = boardMarks(layout, { pages }, [
    thread('region', { pageId: 'a', blockId: 'after', shape: { kind: 'region', rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 } } }, 'open'),
    thread('spot', { pageId: 'a', blockId: 'after', shape: { kind: 'point', x: 0.5, y: 0.5 } }, 'dropped'),
    thread('page', { pageId: 'c', blockId: null, shape: { kind: 'page' } }, 'open'),
    thread('gone', { pageId: 'zzz', blockId: null, shape: { kind: 'page' } }, 'open')
  ])
  expect(marks.map(mark => [mark.thread.id, mark.unsent, mark.at, mark.rect])).toEqual([
    ['region', true, { x: a.x + 100, y: 100 }, { x: a.x + 100, y: 100, w: 500, h: 250 }],
    ['spot', false, { x: a.x + 500, y: 250 }, null],
    ['page', true, { x: c.x + c.w - 24, y: c.y + 24 }, null]
  ])
})
