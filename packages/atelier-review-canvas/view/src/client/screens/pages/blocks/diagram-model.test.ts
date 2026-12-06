import { describe, expect, it } from 'vitest'
import { connector, placeNodes, type Placed } from './diagram-model'
import { DIAGRAM_EDGES, DIAGRAM_NODES } from './blocks-fixtures'

const content = () => placeNodes(DIAGRAM_NODES, DIAGRAM_EDGES)
const at = (nodes: Placed[], id: string) => nodes.find(node => node.id === id)!

describe('diagram layout', () => {
  it('lays out unplaced nodes left to right by longest path, 240 px columns and 120 px rows, ignoring back edges', () => {
    const diagram = content()
    // 開始 → Agent → 寫頁面 → 版本相符？ → (存成新版本 | 重新讀取) ; the way back (重新讀取 → 寫頁面, 留言 → Agent) does not push right.
    expect([at(diagram, 'n1').x, at(diagram, 'n2').x, at(diagram, 'n3').x, at(diagram, 'n4').x].map(x => Math.round(x / 240))).toEqual([0, 1, 2, 3])
    expect(Math.round(at(diagram, 'n5').x / 240)).toBe(4)
    expect(Math.round(at(diagram, 'n6').x / 240)).toBe(4)
    expect(at(diagram, 'n6').y - at(diagram, 'n5').y).toBe(120)
    // A pill is narrower than its column and centred in it.
    expect(at(diagram, 'n1').x).toBe(32)
  })

  it('keeps nodes that have a place, and puts new ones below them', () => {
    const placed = placeNodes([{ id: 'a', label: 'A', shape: 'box', x: 400, y: 40 }, { id: 'b', label: 'B', shape: 'box' }], [{ from: 'a', to: 'b' }])
    expect(placed[0]).toMatchObject({ x: 400, y: 40 })
    expect(placed[1].y).toBeGreaterThan(40 + 64)
  })

  it.each([
    ['side by side', { x: 0, y: 0 }, { x: 240, y: 0 }, { x: 182, y: 32 }, [[0, 0], [52, 0]]],
    ['one above the other', { x: 0, y: 0 }, { x: 0, y: 120 }, { x: 88, y: 70 }, [[0, 0], [0, 44]]],
    // Back to the left: up over the row through a point above both, into the top of the other box.
    ['going back left', { x: 240, y: 0 }, { x: 0, y: 0 }, { x: 288, y: -4 }, [[0, 0], [-80, -73], [-161, 0]]],
    ['going back left from a row below', { x: 240, y: 120 }, { x: 0, y: 0 }, { x: 234, y: 152 }, [[0, 0], [-146, 0], [-146, -82]]]
  ] as const)('a connection between boxes %s runs from the edge of one to the edge of the other', (_, from, to, start, points) => {
    const line = connector({ id: 'a', label: 'A', shape: 'box', ...from }, { id: 'b', label: 'B', shape: 'box', ...to })
    expect({ x: Math.round(line.x), y: Math.round(line.y) }).toEqual(start)
    expect(line.points.map(point => point.map(value => Math.round(value)))).toEqual(points)
  })
})
