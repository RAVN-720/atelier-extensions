import { describe, expect, it } from 'vitest'
import { hitsDrawing } from './diagram-pan'

const box = { id: 'box', type: 'rectangle', x: 100, y: 100, width: 120, height: 60, angle: 0 }
const label = { id: 'label', type: 'text', x: 110, y: 110, width: 100, height: 20, angle: 0, containerId: 'box' }
// A back edge that bends far below the steps: its box is large, its path is not.
const arrow = { id: 'arrow', type: 'arrow', x: 0, y: 0, width: 400, height: 300, angle: 0, strokeWidth: 2, points: [[0, 0], [0, 300], [400, 300], [400, 0]] as [number, number][] }

describe('hitsDrawing', () => {
  it('a shape is hit inside its box and a few pixels around it, scaled by zoom', () => {
    expect(hitsDrawing([box, label], {}, 150, 130, 1)).toBe(true)
    expect(hitsDrawing([box], {}, 96, 130, 1)).toBe(true)
    expect(hitsDrawing([box], {}, 80, 130, 1)).toBe(false)
    expect(hitsDrawing([box], {}, 80, 130, 0.25)).toBe(true)
  })
  it('a line is hit along its path, not across the empty box it spans', () => {
    expect(hitsDrawing([arrow], {}, 200, 302, 1)).toBe(true)
    expect(hitsDrawing([arrow], {}, 200, 150, 1)).toBe(false)
  })
  it('a rotated shape is tested as drawn', () => {
    const turned = { ...box, angle: Math.PI / 2 } // 60 wide, 120 tall around (160, 130)
    expect(hitsDrawing([turned], {}, 160, 190, 1)).toBe(true)
    expect(hitsDrawing([turned], {}, 215, 130, 1)).toBe(false)
  })
  it('the selection box with its handles belongs to the drawing; locked and deleted shapes do not', () => {
    expect(hitsDrawing([box], { box: true }, 240, 130, 1)).toBe(true)
    expect(hitsDrawing([{ ...box, locked: true }], {}, 150, 130, 1)).toBe(false)
    expect(hitsDrawing([{ ...box, isDeleted: true }], {}, 150, 130, 1)).toBe(false)
  })
})
