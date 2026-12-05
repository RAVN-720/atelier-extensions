import type { DEdge, DNode } from '../../../../shared/page-blocks'

/** A diagram as the editor holds it: every node placed. */
export interface Placed extends DNode { x: number; y: number }

export const SNAP = 8
export const snap = (value: number) => Math.round(value / SNAP) * SNAP
const COLUMN = 240, ROW = 120

/** Fixed sizes per shape; a pill widens for its words up to a box's width. */
export function nodeSize(node: Pick<DNode, 'shape' | 'label'>): { w: number; h: number } {
  if (node.shape === 'diamond') return { w: 176, h: 96 }
  if (node.shape === 'pill') return { w: Math.min(176, Math.max(112, textWidth(node.label) + 40)), h: 48 }
  return { w: 176, h: 64 }
}
/** A rough width at 14 px: CJK full width, the rest about half. */
function textWidth(text: string) {
  let width = 0
  for (const char of text) width += /[⺀-￿]/.test(char) ? 14 : 8
  return width
}

/**
 * Nodes without x/y get a left-to-right layered layout: longest-path ranks over the
 * edges that are not back edges, columns 240 px apart, rows 120 px. Placed nodes stay.
 */
export function placeNodes(nodes: DNode[], edges: DEdge[]): Placed[] {
  const missing = nodes.filter(node => typeof node.x !== 'number' || typeof node.y !== 'number')
  if (!missing.length) return nodes as Placed[]
  const ids = new Set(nodes.map(node => node.id))
  const out = new Map<string, string[]>()
  for (const edge of edges) if (ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to) out.set(edge.from, [...(out.get(edge.from) ?? []), edge.to])
  // Back edges (a cycle's way back) do not push a node right.
  const state = new Map<string, 1 | 2>(), forward: [string, string][] = []
  const visit = (id: string) => {
    state.set(id, 1)
    for (const next of out.get(id) ?? []) {
      if (state.get(next) === 1) continue
      forward.push([id, next])
      if (!state.has(next)) visit(next)
    }
    state.set(id, 2)
  }
  const incoming = new Set(edges.map(edge => edge.to))
  for (const node of nodes) if (!incoming.has(node.id) && !state.has(node.id)) visit(node.id)
  for (const node of nodes) if (!state.has(node.id)) visit(node.id)
  const rank = new Map(nodes.map(node => [node.id, 0]))
  // Longest path on the DAG: relax until nothing moves (at most |nodes| rounds).
  for (let round = 0; round < nodes.length; round++) {
    let moved = false
    for (const [from, to] of forward) if (rank.get(to)! < rank.get(from)! + 1) { rank.set(to, rank.get(from)! + 1); moved = true }
    if (!moved) break
  }
  const placed = nodes.filter(node => !missing.includes(node)) as Placed[]
  const top = placed.length ? Math.max(...placed.map(node => node.y + nodeSize(node).h)) + ROW / 2 : 0
  const rows = new Map<number, number>()
  return nodes.map(node => {
    if (!missing.includes(node)) return node as Placed
    const column = rank.get(node.id) ?? 0, row = rows.get(column) ?? 0
    rows.set(column, row + 1)
    const { w, h } = nodeSize(node)
    return { ...node, x: snap(column * COLUMN + (176 - w) / 2), y: snap(top + row * ROW + (96 - h) / 2) }
  })
}

/**
 * A connection from one placed node to another, `gap` px clear of each box. A forward one is straight;
 * one that goes back left bows above the row so it does not run over the forward ones.
 */
export function connector(from: Placed, to: Placed, gap = 6): { x: number; y: number; points: [number, number][] } {
  const box = (node: Placed) => { const { w, h } = nodeSize(node); return { cx: node.x + w / 2, cy: node.y + h / 2, w, h } }
  const a = box(from), b = box(to)
  // A connection back to the left bends so it does not run over the steps between: from a row below it
  // turns up under its target; within a row it arcs over the row.
  const back = b.cx < a.cx - 1, below = a.cy > b.cy + 1, rise = Math.min(160, 48 + (a.cx - b.cx) * 0.12)
  const bend = !back ? null : below ? { x: b.cx, y: a.cy } : { x: (a.cx + b.cx) / 2, y: Math.min(a.cy, b.cy) - Math.max(a.h, b.h) / 2 - rise }
  // Where the line from a box's centre towards `toward` leaves the box, `gap` further on.
  const leave = (side: typeof a, toward: { x: number; y: number }) => {
    const dx = toward.x - side.cx, dy = toward.y - side.cy, length = Math.hypot(dx, dy) || 1
    const t = Math.min(dx ? side.w / 2 / Math.abs(dx) : Infinity, dy ? side.h / 2 / Math.abs(dy) : Infinity) + gap / length
    return { x: side.cx + dx * t, y: side.cy + dy * t }
  }
  const start = leave(a, bend ?? { x: b.cx, y: b.cy }), end = leave(b, bend ?? { x: a.cx, y: a.cy })
  const via = bend ? [[bend.x - start.x, bend.y - start.y] as [number, number]] : []
  return { x: start.x, y: start.y, points: [[0, 0], ...via, [end.x - start.x, end.y - start.y]] }
}
