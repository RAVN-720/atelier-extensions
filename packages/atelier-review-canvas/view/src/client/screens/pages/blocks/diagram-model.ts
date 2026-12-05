import type { DEdge, DNode, DShape } from '../../../../shared/page-blocks'

/** A diagram as the editor holds it: every node placed. */
export interface Placed extends DNode { x: number; y: number }
export interface DiagramContent { nodes: Placed[]; edges: DEdge[] }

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

export const edgeKey = (edge: Pick<DEdge, 'id' | 'from' | 'to'>) => edge.id ?? `${edge.from}>${edge.to}`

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

// ---- operations ------------------------------------------------------------

/** One completed gesture. The log of these is replayed on newer content after a conflict. */
export type DiagramOp =
  | { kind: 'add'; node: Placed }
  | { kind: 'move'; id: string; x: number; y: number }
  | { kind: 'label'; id: string; label: string }
  | { kind: 'shape'; id: string; shape: DShape; x: number; y: number }
  | { kind: 'connect'; edge: DEdge }
  | { kind: 'edgeLabel'; key: string; label: string }
  | { kind: 'disconnect'; key: string }
  | { kind: 'remove'; id: string }
  | { kind: 'restore'; node: Placed; edges: DEdge[] }

/** The content after `op`, or null when what it changes is gone (or already there, for an add). */
export function applyOp(content: DiagramContent, op: DiagramOp): DiagramContent | null {
  const has = (id: string) => content.nodes.some(node => node.id === id)
  const edgeAt = (key: string) => content.edges.findIndex(edge => edgeKey(edge) === key)
  const patch = (id: string, change: Partial<Placed>) => ({ ...content, nodes: content.nodes.map(node => node.id === id ? { ...node, ...change } : node) })
  switch (op.kind) {
    case 'add': return has(op.node.id) ? null : { ...content, nodes: [...content.nodes, op.node] }
    case 'move': return has(op.id) ? patch(op.id, { x: op.x, y: op.y }) : null
    case 'label': return has(op.id) ? patch(op.id, { label: op.label }) : null
    case 'shape': return has(op.id) ? patch(op.id, { shape: op.shape, x: op.x, y: op.y }) : null
    case 'connect': {
      if (!has(op.edge.from) || !has(op.edge.to) || edgeAt(edgeKey(op.edge)) >= 0) return null
      if (content.edges.some(edge => edge.from === op.edge.from && edge.to === op.edge.to)) return null
      return { ...content, edges: [...content.edges, op.edge] }
    }
    case 'edgeLabel': {
      const at = edgeAt(op.key)
      if (at < 0) return null
      return { ...content, edges: content.edges.map((edge, index) => index === at ? withLabel(edge, op.label) : edge) }
    }
    case 'disconnect': {
      const at = edgeAt(op.key)
      return at < 0 ? null : { ...content, edges: content.edges.filter((_, index) => index !== at) }
    }
    case 'remove': return has(op.id) ? { nodes: content.nodes.filter(node => node.id !== op.id), edges: content.edges.filter(edge => edge.from !== op.id && edge.to !== op.id) } : null
    case 'restore': {
      if (has(op.node.id)) return null
      const nodes = [...content.nodes, op.node], ids = new Set(nodes.map(node => node.id))
      const edges = [...content.edges, ...op.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to) && edgeAt(edgeKey(edge)) < 0)]
      return { nodes, edges }
    }
  }
}
const withLabel = (edge: DEdge, label: string): DEdge => { const { label: _, ...rest } = edge; return label ? { ...rest, label } : rest }

/** What undoes `op` on `content` (the content before it). */
export function inverseOf(content: DiagramContent, op: DiagramOp): DiagramOp | null {
  const node = (id: string) => content.nodes.find(entry => entry.id === id)
  const edge = (key: string) => content.edges.find(entry => edgeKey(entry) === key)
  switch (op.kind) {
    case 'add': return { kind: 'remove', id: op.node.id }
    case 'move': { const was = node(op.id); return was ? { kind: 'move', id: op.id, x: was.x, y: was.y } : null }
    case 'label': { const was = node(op.id); return was ? { kind: 'label', id: op.id, label: was.label } : null }
    case 'shape': { const was = node(op.id); return was ? { kind: 'shape', id: op.id, shape: was.shape, x: was.x, y: was.y } : null }
    case 'connect': return { kind: 'disconnect', key: edgeKey(op.edge) }
    case 'edgeLabel': { const was = edge(op.key); return was ? { kind: 'edgeLabel', key: op.key, label: was.label ?? '' } : null }
    case 'disconnect': { const was = edge(op.key); return was ? { kind: 'connect', edge: was } : null }
    case 'remove': { const was = node(op.id); return was ? { kind: 'restore', node: was, edges: content.edges.filter(entry => entry.from === op.id || entry.to === op.id) } : null }
    case 'restore': return { kind: 'remove', id: op.node.id }
  }
}

/** What an operation is about, in the words of the content it was made on: a step's text or a connection. */
export function opSubject(content: DiagramContent, op: DiagramOp): string {
  const label = (id: string) => content.nodes.find(node => node.id === id)?.label ?? id
  const edgeName = (edge: Pick<DEdge, 'from' | 'to'>) => `${label(edge.from)} → ${label(edge.to)}`
  switch (op.kind) {
    case 'add': return op.node.label
    case 'restore': return op.node.label
    case 'connect': return edgeName(op.edge)
    case 'edgeLabel': case 'disconnect': { const edge = content.edges.find(entry => edgeKey(entry) === op.key); return edge ? edgeName(edge) : op.key }
    default: return label(op.id)
  }
}

/** Replay a log on newer content: the operations whose nodes or edges are gone are dropped, named as they were. */
export function replay(base: DiagramContent, ops: DiagramOp[], named: DiagramContent): { content: DiagramContent; kept: DiagramOp[]; dropped: string[] } {
  let content = base, before = named
  const kept: DiagramOp[] = [], dropped: string[] = []
  for (const op of ops) {
    const next = applyOp(content, op)
    if (next) { content = next; kept.push(op) } else dropped.push(opSubject(before, op))
    before = applyOp(before, op) ?? before
  }
  return { content, kept, dropped: [...new Set(dropped)] }
}

export const applyAll = (base: DiagramContent, ops: DiagramOp[]) => ops.reduce((content, op) => applyOp(content, op) ?? content, base)

/** What `taskPage.edit` stores: the nodes and edges as the agent's schema has them. */
export function serialize(content: DiagramContent): { nodes: DNode[]; edges: DEdge[] } {
  return { nodes: content.nodes.map(({ id, label, shape, x, y }) => ({ id, label, shape, x, y })), edges: content.edges.map(edge => ({ ...edge })) }
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
export function newId(prefix: string, taken: (id: string) => boolean): string {
  for (;;) {
    let id = prefix
    for (let i = 0; i < 6; i++) id += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]
    if (!taken(id)) return id
  }
}

// ---- geometry ----------------------------------------------------------------

/** How far along (0..1 of the half-extents) a ray from a node's centre leaves its outline. */
function exit(node: Placed, dx: number, dy: number) {
  const { w, h } = nodeSize(node), hw = w / 2, hh = h / 2, ax = Math.abs(dx), ay = Math.abs(dy)
  if (ax + ay === 0) return 0
  if (node.shape === 'diamond') return 1 / (ax / hw + ay / hh)
  return Math.min(ax ? hw / ax : Infinity, ay ? hh / ay : Infinity)
}
export const center = (node: Placed) => { const { w, h } = nodeSize(node); return { x: node.x + w / 2, y: node.y + h / 2 } }

/** A straight edge clipped to both outlines, with its arrowhead at the target and the midpoint for its label. */
export function edgePath(from: Placed, to: Placed) {
  const a = center(from), b = center(to), dx = b.x - a.x, dy = b.y - a.y
  const t1 = exit(from, dx, dy), t2 = exit(to, dx, dy)
  const sx = a.x + dx * t1, sy = a.y + dy * t1, ex = b.x - dx * t2, ey = b.y - dy * t2
  const length = Math.hypot(ex - sx, ey - sy) || 1, ux = (ex - sx) / length, uy = (ey - sy) / length
  // The line stops where the arrowhead starts.
  const head = 11, wing = 5.5, bx = ex - ux * head, by = ey - uy * head
  return {
    x1: sx, y1: sy, x2: bx, y2: by,
    head: `${ex},${ey} ${bx - uy * wing},${by + ux * wing} ${bx + uy * wing},${by - ux * wing}`,
    mid: { x: (sx + ex) / 2, y: (sy + ey) / 2 }
  }
}

export function bounds(nodes: Placed[]) {
  if (!nodes.length) return { x: 0, y: 0, w: 0, h: 0 }
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const node of nodes) { const { w, h } = nodeSize(node); x1 = Math.min(x1, node.x); y1 = Math.min(y1, node.y); x2 = Math.max(x2, node.x + w); y2 = Math.max(y2, node.y + h) }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

/**
 * The view that shows the whole diagram in a stage, never larger than life. A diagram too big to fit at a
 * readable size (`minK`) is shown from its start (top left) at that size instead; the rest is a pan away.
 */
export function fitView(nodes: Placed[], width: number, height: number, pad = 32, minK = 0.6) {
  const box = bounds(nodes)
  if (!box.w || !width || !height) return { x: pad, y: pad, k: 1 }
  const k = Math.max(minK, Math.min(1, (width - pad * 2) / box.w, (height - pad * 2) / box.h))
  const across = (room: number, size: number, start: number) => size * k <= room - pad * 2 ? (room - size * k) / 2 - start * k : pad - start * k
  return { x: across(width, box.w, box.x), y: across(height, box.h, box.y), k }
}
