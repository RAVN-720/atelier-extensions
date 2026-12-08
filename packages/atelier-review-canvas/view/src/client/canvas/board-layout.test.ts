import { describe, expect, it } from 'vitest'
import type { CanvasPage, CanvasThread } from '../../shared/contracts/canvas'
import { BOARD, boardLayout, boardMarks, commentAnchor, hitBoard, hitDrawio, CAPTION, DRAWIO_RATIO, GAP_X, GAP_Y } from './board-layout'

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

it('lays a draw.io card out at the board width beside the pictures, and finds it under a point', () => {
  const layout = boardLayout([page('d', [{ id: 'shot', nature: 'evidence', image: image(1000, 500) }, { id: 'chart', nature: 'evidence', label: '流程', drawio: { page: 'flow', block: 'arch' } }])])
  const [shot, chart] = layout.boards[0].blocks
  const top = 500 + 28 + CAPTION
  expect(chart).toMatchObject({ kind: 'drawio', y: top, w: BOARD, h: Math.round(BOARD * DRAWIO_RATIO), caption: '流程' })
  expect(hitDrawio(layout, { x: 500, y: top + 10 })?.block).toBe(chart)
  expect(hitDrawio(layout, { x: 500, y: shot.y + 10 })).toBeNull()
  expect(hitDrawio(layout, { x: BOARD + 40, y: top + 10 })).toBeNull()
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

describe('pages placed by their frames', () => {
  const phone = (id: string, frame?: CanvasPage['frame']) => page(id, [{ id: 'shot', nature: 'evidence', image: image(390, 844) }], frame ? { frame } : {})

  it('puts a framed page at its frame with its own width, pictures scaled to it and words wrapped at it', () => {
    const words = page('step', [{ id: 'w', nature: 'evidence', text: '一'.repeat(40) }], { frame: { x: 0, y: 0, w: 500 } })
    const layout = boardLayout([words, phone('screen', { x: 600, y: 0, w: 390 })])
    expect(layout.boards.map(board => [board.page.id, board.x, board.y, board.w, board.framed])).toEqual([['step', 0, 0, 500, true], ['screen', 600, 0, 390, true]])
    expect(layout.boards[1].blocks[0]).toMatchObject({ x: 600, y: 0, w: 390, h: 844 })
    // 34 characters a line at 1000 wide: 17 at 500, so 40 characters take 3 lines.
    expect(layout.boards[0].h).toBe(3 * 42 + 24)
    expect([layout.width, layout.height]).toEqual([990, 844])
  })

  it('fills the grid with the pages that have no frame, below the placed ones from their left edge', () => {
    const layout = boardLayout([phone('a'), phone('placed', { x: 200, y: 40, w: 390 }), phone('b'), phone('c')])
    const at = Object.fromEntries(layout.boards.map(board => [board.page.id, [board.x, board.y, board.w]]))
    const top = 844 + GAP_Y, tall = Math.round(BOARD * 844 / 390)
    // Three unplaced pages: two columns, counted over them only, in the pages' order.
    expect(at).toEqual({ placed: [0, 0, 390], a: [0, top, BOARD], b: [BOARD + GAP_X, top, BOARD], c: [0, top + tall + GAP_Y, BOARD] })
    expect(layout.origin).toEqual({ x: 200, y: 40 })
    expect(layout.boards.map(board => board.page.id)).toEqual(['a', 'placed', 'b', 'c'])
  })

  it('shifts the plane so it starts at 0,0 whatever the frames, and reports the shift', () => {
    const layout = boardLayout([phone('a', { x: -800, y: -400, w: 390 }), phone('b', { x: 100, y: 300, w: 600 })])
    expect(layout.origin).toEqual({ x: -800, y: -400 })
    expect(layout.boards.map(board => [board.x, board.y])).toEqual([[0, 0], [900, 700]])
    expect([layout.width, layout.height]).toEqual([1500, 700 + Math.round(600 * 844 / 390)])
  })

  it('draws a width out of range at the board width', () => {
    expect(boardLayout([phone('a', { x: 0, y: 0, w: 50 })]).boards[0].w).toBe(BOARD)
  })

  it('hits the topmost board where boards overlap, and comments and marks follow a moved board', () => {
    const layout = boardLayout([phone('under', { x: 0, y: 0, w: 390 }), phone('over', { x: 200, y: 100, w: 390 })])
    expect(hitBoard(layout, { x: 300, y: 200 })?.board.page.id).toBe('over')
    expect(hitBoard(layout, { x: 100, y: 50 })?.board.page.id).toBe('under')
    const over = layout.boards[1]
    expect(commentAnchor(layout, { x: over.x + 195, y: over.y + 422 }, null)).toEqual({ pageId: 'over', blockId: 'shot', shape: { kind: 'point', x: 0.5, y: 0.5 } })
    const doc = { pages: layout.boards.map(board => board.page) }
    const [mark] = boardMarks(layout, doc, [thread('t', { pageId: 'over', blockId: 'shot', shape: { kind: 'point', x: 0.5, y: 0.5 } }, 'open')])
    expect(mark.at).toEqual({ x: 200 + 195, y: 100 + 422 })
  })
})
