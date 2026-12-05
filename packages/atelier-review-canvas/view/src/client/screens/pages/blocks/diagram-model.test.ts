import { describe, expect, it } from 'vitest'
import { applyAll, applyOp, edgePath, fitView, inverseOf, nodeSize, placeNodes, replay, serialize, type DiagramContent } from './diagram-model'
import { DIAGRAM_EDGES, DIAGRAM_NODES } from './blocks-fixtures'

const content = (): DiagramContent => ({ nodes: placeNodes(DIAGRAM_NODES, DIAGRAM_EDGES), edges: DIAGRAM_EDGES })
const at = (diagram: DiagramContent, id: string) => diagram.nodes.find(node => node.id === id)!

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

  it('clips edges to the outlines: a box on its side, a diamond on its slanted edge', () => {
    const box = { id: 'a', label: 'A', shape: 'box' as const, x: 0, y: 0 }, right = { id: 'b', label: 'B', shape: 'box' as const, x: 400, y: 0 }
    const path = edgePath(box, right)
    expect(path.x1).toBe(nodeSize(box).w)
    expect(path.mid.y).toBe(32)
    const diamond = { id: 'c', label: 'C', shape: 'diamond' as const, x: 400, y: 200 }
    const slanted = edgePath(box, diamond)
    const centre = { x: 488, y: 248 }, end = slanted.head.split(' ')[0].split(',').map(Number)
    // The arrow tip lies on the diamond's outline: |dx|/88 + |dy|/48 = 1.
    expect(Math.abs(end[0] - centre.x) / 88 + Math.abs(end[1] - centre.y) / 48).toBeCloseTo(1, 5)
  })

  it('fits a small diagram centred, and shows a large one from its start at a readable size', () => {
    const small = fitView([{ id: 'a', label: 'A', shape: 'box', x: 0, y: 0 }], 800, 480)
    expect(small.k).toBe(1)
    expect(small.x).toBe((800 - 176) / 2)
    const large = fitView(content().nodes, 600, 480)
    expect(large.k).toBe(0.6)
    expect(large.x).toBe(32 - at(content(), 'n1').x * 0.6)
  })
})

describe('diagram operations', () => {
  it('applies each operation and undoes it with its inverse', () => {
    const base = content()
    const ops = [
      { kind: 'add' as const, node: { id: 'x', label: '人工驗收', shape: 'box' as const, x: 0, y: 400 } },
      { kind: 'move' as const, id: 'n5', x: 960, y: 0 },
      { kind: 'label' as const, id: 'n8', label: '要退回？' },
      { kind: 'shape' as const, id: 'n7', shape: 'pill' as const, x: 8, y: 8 },
      { kind: 'connect' as const, edge: { id: 'e-new', from: 'n5', to: 'n1' } },
      { kind: 'edgeLabel' as const, key: 'e4', label: '相符' },
      { kind: 'disconnect' as const, key: 'e10' },
      { kind: 'remove' as const, id: 'n6' }
    ]
    for (const op of ops) {
      const after = applyOp(base, op)!
      expect(after).not.toBeNull()
      expect(applyOp(after, inverseOf(base, op)!)).toEqual(expect.objectContaining({ nodes: expect.arrayContaining(base.nodes) }))
    }
    const removed = applyOp(base, { kind: 'remove', id: 'n6' })!
    expect(removed.edges.some(edge => edge.from === 'n6' || edge.to === 'n6')).toBe(false)
    const restored = applyOp(removed, inverseOf(base, { kind: 'remove', id: 'n6' })!)!
    expect(restored.edges.filter(edge => edge.from === 'n6' || edge.to === 'n6').map(edge => edge.id).sort()).toEqual(['e5', 'e6'])
  })

  it('refuses an operation on something that is gone, a duplicate connection, or a node id already taken', () => {
    const base = content()
    expect(applyOp(base, { kind: 'move', id: 'zz', x: 0, y: 0 })).toBeNull()
    expect(applyOp(base, { kind: 'connect', edge: { id: 'dup', from: 'n1', to: 'n2' } })).toBeNull()
    expect(applyOp(base, { kind: 'add', node: { ...at(base, 'n1') } })).toBeNull()
  })

  it('replays a log on newer content, dropping and naming what no longer exists', () => {
    const base = content()
    const theirs: DiagramContent = applyOp(base, { kind: 'remove', id: 'n9' })!
    const { content: merged, kept, dropped } = replay(theirs, [
      { kind: 'label', id: 'n8', label: '要退回？' },
      { kind: 'move', id: 'n9', x: 0, y: 600 },
      { kind: 'edgeLabel', key: 'e10', label: '重做' }
    ], base)
    expect(kept).toHaveLength(1)
    expect(at(merged, 'n8').label).toBe('要退回？')
    expect(dropped).toEqual(['留言給 agent', '留言給 agent → Agent 執行步驟'])
  })

  it('serializes to the agent\'s schema: placed nodes, edges as written', () => {
    const out = serialize(applyAll(content(), [{ kind: 'edgeLabel', key: 'e4', label: '' }]))
    expect(out.nodes[0]).toEqual({ id: 'n1', label: '開始', shape: 'pill', x: 32, y: expect.any(Number) })
    expect(out.edges.find(edge => edge.id === 'e4')).toEqual({ id: 'e4', from: 'n4', to: 'n5' })
  })
})
