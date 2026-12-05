/**
 * The step graph of a workflow as a tree that only grows to the right.
 *
 * A step is placed by one line, from its longest predecessor. A return to that
 * predecessor shares the line (arrows at both ends). Every other edge — an
 * older step, or a step on another path — hangs below its source as a small
 * circle without a line. Every edge of the workflow is drawn exactly once.
 */

export interface StepTreeEdge { from: string; to: string; label: string }
export interface StepTreeJump { to: string; labels: string[]; back: boolean }
export interface StepTree {
  parent: Map<string, string>
  kids: Map<string, string[]>
  /** Labels on the line that places a step. */
  forward: Map<string, string[]>
  /** Labels of the returns that share that line. */
  returns: Map<string, string[]>
  jumps: Map<string, StepTreeJump[]>
  position: Map<string, { row: number; column: number }>
  /** The most circles under one step of each row. */
  rows: number[]
  rank: Map<string, number>
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]) }

export function analyseStepTree(ids: readonly string[], edges: readonly StepTreeEdge[], start: readonly string[]): StepTree {
  const order = new Map(ids.map((id, index) => [id, index]))
  const out = new Map<string, number[]>(ids.map(id => [id, []]))
  edges.forEach((edge, index) => out.get(edge.from)!.push(index))
  // Conditional edges are visited last, so a labelled return is the one called back.
  const back = new Set<number>(), seen = new Map<string, 1 | 2>()
  const visit = (id: string) => {
    seen.set(id, 1)
    const exits = [...out.get(id)!].sort((a, b) => Number(!!edges[a].label) - Number(!!edges[b].label))
    for (const index of exits) {
      const next = edges[index].to
      if (seen.get(next) === 1) back.add(index)
      else if (!seen.has(next)) visit(next)
    }
    seen.set(id, 2)
  }
  for (const id of [...start, ...ids]) if (!seen.has(id)) visit(id)

  const ahead = new Map<string, string[]>(ids.map(id => [id, []]))
  edges.forEach((edge, index) => { if (!back.has(index)) ahead.get(edge.to)!.push(edge.from) })
  const rank = new Map<string, number>()
  const rankOf = (id: string): number => {
    const known = rank.get(id)
    if (known !== undefined) return known
    const value = ahead.get(id)!.reduce((most, from) => Math.max(most, rankOf(from) + 1), 0)
    rank.set(id, value)
    return value
  }
  ids.forEach(rankOf)

  const parent = new Map<string, string>(), kids = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const id of ids) {
    const from = ahead.get(id)!
    if (!from.length) continue
    parent.set(id, from.reduce((best, candidate) =>
      rank.get(candidate)! > rank.get(best)! || (rank.get(candidate) === rank.get(best) && order.get(candidate)! < order.get(best)!) ? candidate : best))
  }
  for (const id of ids) { const from = parent.get(id); if (from !== undefined) kids.get(from)!.push(id) }
  const size = new Map<string, number>()
  const depth = (id: string): number => {
    const known = size.get(id)
    if (known !== undefined) return known
    const value = 1 + kids.get(id)!.reduce((most, kid) => Math.max(most, depth(kid)), 0)
    size.set(id, value)
    return value
  }
  ids.forEach(depth)

  const forward = new Map<string, string[]>(), returns = new Map<string, string[]>()
  const jumps = new Map<string, StepTreeJump[]>(ids.map(id => [id, []]))
  edges.forEach((edge, index) => {
    if (parent.get(edge.to) === edge.from && !back.has(index)) push(forward, edge.to, edge.label)
    else if (parent.get(edge.from) === edge.to) push(returns, edge.from, edge.label)
    else {
      const jump = jumps.get(edge.from)!.find(item => item.to === edge.to)
      if (jump) jump.labels.push(edge.label)
      else jumps.get(edge.from)!.push({ to: edge.to, labels: [edge.label], back: back.has(index) })
    }
  })

  const position = new Map<string, { row: number; column: number }>(), rows: number[] = []
  const place = (id: string, row: number, column: number) => {
    while (rows.length <= row) rows.push(0)
    position.set(id, { row, column })
    rows[row] = Math.max(rows[row], jumps.get(id)!.length)
    // The longest branch keeps the line; the order of the steps decides between equals.
    const next = [...kids.get(id)!].sort((a, b) => size.get(b)! - size.get(a)! || order.get(a)! - order.get(b)!)
    next.forEach((kid, index) => place(kid, index ? rows.length : row, column + 1))
  }
  for (const id of ids) if (!parent.has(id)) place(id, rows.length, 0)
  return { parent, kids, forward, returns, jumps, position, rows, rank }
}

export const STEP_CARD_HEIGHT = 40
const BASE_CARD = 158, BASE_GAP = 110
/** Estimated width of a text: CJK is 1.8 of a Latin letter. Names decide the columns before anything is rendered. */
export const estimateTextWidth = (text: string, unit = 7.5): number =>
  [...text].reduce((sum, char) => sum + (char.codePointAt(0)! < 256 ? unit : unit * 1.8), 0)

/** Rounds exact halves to even, so positions never drift by a pixel between two equal layouts. */
export function roundTo(value: number, digits = 0): number {
  const scale = 10 ** digits, scaled = value * scale
  if (Number.isInteger(value * 4) && Math.abs(scaled % 1) === .5) return 2 * Math.round(scaled / 2) / scale
  return Number(value.toFixed(digits))
}

/** A step whose only way on is the end finishes its own line; any other exit to the end is a jump. */
function splitEnds(start: string, ids: readonly string[], edges: readonly StepTreeEdge[], end: string): { edges: readonly StepTreeEdge[]; ends: string[] } {
  const sources = [...new Set(edges.filter(edge => edge.to === end).map(edge => edge.from))]
  if (!sources.length) return { edges, ends: [] }
  const tree = analyseStepTree([start, ...ids, end], edges, [start])
  const own = sources.filter(source => ![...tree.parent].some(([id, from]) => from === source && id !== end))
  if (own.length < 2) return { edges, ends: [end] }
  own.sort((a, b) => tree.rank.get(b)! - tree.rank.get(a)!)
  const endOf = new Map(own.map((source, index) => [source, index ? `${end}_${index + 1}` : end]))
  return { edges: edges.map(edge => edge.to === end ? { ...edge, to: endOf.get(edge.from) ?? end } : edge), ends: [...endOf.values()] }
}

export interface StepTreeStep { id: string; name: string }
export interface StepTreeLine { path: string; head: string; backHead: string | null; waves: string[]; tone: 'main' | 'branch' }
export interface StepTreeLabel { left: number; top: number; width: number; tone: 'main' | 'branch' | 'return'; names: string[]; key: string }
export interface StepTreeCircle { from: string; to: string; left: number; top: number; names: string[]; back: boolean; path: string }
export interface StepTreeLayout {
  /** Centre of every step and cap, in world pixels. */
  position: Record<string, [number, number]>
  width: Record<string, number>
  /** Left and right bound of the world. */
  bounds: [number, number]
  height: number
  svg: { left: number; width: number; height: number }
  lines: StepTreeLine[]
  labels: StepTreeLabel[]
  circles: StepTreeCircle[]
  cards: Array<{ id: string; left: number; top: number; width: number }>
  caps: Array<{ id: string; left: number; top: number; end: boolean }>
  /** The steps as they read: by column, then row. */
  reading: string[]
  tree: StepTree
  ends: string[]
}

export const TREE_START = '@start'
export const TREE_END = '@end'

/** The end ornament of a line: three shrinking bars. */
const wave = (x: number, y: number, direction: 1 | -1) =>
  [6, 4, 2].map((height, index) => `M${(x + direction * index * 4).toFixed(1)} ${y - height}V${y + height}`)

/** Shared workflow tree without allocating the editor's card and SVG geometry. */
export function analyseWorkflowStepTree(steps: readonly Pick<StepTreeStep, 'id'>[], input: readonly StepTreeEdge[]) {
  const { edges, ends } = splitEnds(TREE_START, steps.map(step => step.id), input, TREE_END)
  const ids = [TREE_START, ...steps.map(step => step.id), ...ends]
  return { edges, ends, ids, tree: analyseStepTree(ids, edges, [TREE_START]) }
}

/** Geometry of a workflow. Edges name steps by id, `TREE_START` and `TREE_END`; labels are display names. */
export function layoutStepTree(steps: readonly StepTreeStep[], input: readonly StepTreeEdge[]): StepTreeLayout {
  const { edges, ends, ids, tree } = analyseWorkflowStepTree(steps, input)
  const width: Record<string, number> = { [TREE_START]: 0 }
  for (const end of ends) width[end] = 18
  for (const step of steps) width[step.id] = Math.max(104, roundTo(50 + estimateTextWidth(step.name, 8.2) + 12))

  // Columns are as far apart as the longest condition between them needs.
  let y = 0
  const rowTop = tree.rows.map(jumps => { const top = y; y += STEP_CARD_HEIGHT + (jumps ? 10 + 36 * jumps : 10) + 44; return top })
  const gap = new Map<number, number>()
  const at = (id: string) => tree.position.get(id)!
  const widen = (column: number, need: number) => gap.set(column, Math.max(gap.get(column) ?? 76, need))
  for (const [id, from] of tree.parent) {
    const names = [...tree.forward.get(id) ?? [], ...tree.returns.get(id) ?? []].filter(Boolean)
    const text = names.reduce((most, name) => Math.max(most, Math.min(Math.max(estimateTextWidth(name) + 10, 0), 140)), 0)
    widen(at(id).column, text + 44 + (at(id).row === at(from).row ? 0 : 22))
  }
  for (const [id, jumps] of tree.jumps) {
    if (!jumps.length) continue
    widen(at(id).column + 1, Math.min(230, Math.max(...jumps.map(jump => estimateTextWidth(jump.labels.join('、'), 7.4))) + 92 - BASE_CARD + 16))
  }
  const column: number[] = []
  for (const id of ids) column[at(id).column] = Math.max(column[at(id).column] ?? 0, width[id])
  const x = [0]
  for (let index = 1; index < column.length; index++) x[index] = x[index - 1] + column[index - 1] + (gap.get(index) ?? BASE_GAP)
  const centre = new Map(ids.map(id => [id, [x[at(id).column] + width[id] / 2, rowTop[at(id).row] + STEP_CARD_HEIGHT / 2] as [number, number]]))
  const height = y - 44
  // The start cap sits just left of its first step instead of taking a column.
  const first = Math.min(...ids.filter(id => id !== TREE_START).map(id => centre.get(id)![0] - width[id] / 2))
  if (Number.isFinite(first)) for (const point of centre.values()) point[0] -= first
  centre.get(TREE_START)![0] = -60

  const lines: StepTreeLine[] = [], labels: StepTreeLabel[] = [], circles: StepTreeCircle[] = []
  const f = (value: number) => roundTo(value, 1).toFixed(1)
  for (const [id, from] of tree.parent) {
    const same = at(id).row === at(from).row, tone = at(id).row === 0 ? 'main' as const : 'branch' as const
    const [fromX, y1] = centre.get(from)!, [toX, y2] = centre.get(id)!
    const x1 = fromX + (from === TREE_START ? 8 : width[from] / 2) + 13, x2 = toX - width[id] / 2 - 13, turn = x1 + 18
    const two = tree.returns.has(id)
    lines.push({
      tone,
      path: same ? `M${f(x1)} ${f(y1)}H${f(x2)}`
        : `M${f(x1)} ${f(y1)}H${f(turn - 10)}Q${f(turn)} ${f(y1)} ${f(turn)} ${f(y1 + 10)}V${f(y2 - 16)}Q${f(turn)} ${f(y2)} ${f(turn + 16)} ${f(y2)}H${f(x2)}`,
      head: `M${f(x2 - 7)} ${f(y2 - 4)}L${f(x2)} ${f(y2)}l-7 4`,
      backHead: !two ? null : same ? `M${f(x1 + 7)} ${f(y1 - 4)}L${f(x1)} ${f(y1)}l7 4` : `M${f(turn + 23)} ${f(y2 - 4)}L${f(turn + 16)} ${f(y2)}l7 4`,
      waves: [...same ? wave(x1 - 9, y1, 1) : [], ...wave(x2 + 9, y2, -1)]
    })
    const left = x1 + (same ? 0 : 24), room = x2 - left
    const names = (tree.forward.get(id) ?? []).filter(Boolean), back = (tree.returns.get(id) ?? []).filter(Boolean)
    if (names.length) labels.push({ key: `${id}:forward`, left: roundTo(left), top: roundTo(y2 - 7), width: roundTo(room), tone, names })
    if (back.length) labels.push({ key: `${id}:return`, left: roundTo(left), top: roundTo(y2 + 8), width: roundTo(room), tone: 'return', names: back })
  }
  for (const [id, jumps] of tree.jumps) jumps.forEach((jump, index) => {
    // It hangs from the source card itself, left of the outgoing line.
    const [centreX, centreY] = centre.get(id)!, hangX = centreX - width[id] / 2 + 20, hangY = centreY + STEP_CARD_HEIGHT / 2 + 26 + 36 * index
    circles.push({
      from: id, to: jump.to, back: jump.back, names: jump.labels.filter(Boolean), left: roundTo(hangX + 20), top: roundTo(hangY - 17),
      path: `M${f(hangX)} ${f(centreY + STEP_CARD_HEIGHT / 2 + 2)}V${f(hangY - 10)}Q${f(hangX)} ${f(hangY)} ${f(hangX + 10)} ${f(hangY)}H${f(hangX + 16)}`
    })
  })
  const xs = [...centre.values()].map(point => point[0])
  const right = Math.max(...xs) + (ends.length ? 100 : BASE_CARD / 2 + 20), left = Math.min(...xs) - 20
  return {
    position: Object.fromEntries([...centre].map(([id, [cx, cy]]) => [id, [roundTo(cx, 1), roundTo(cy, 1)]])),
    width, bounds: [roundTo(left, 1), roundTo(right, 1)], height: roundTo(height, 1),
    svg: { left: roundTo(left), width: roundTo(right - left), height: roundTo(Math.max(height, 200)) },
    lines, labels, circles,
    cards: steps.map(step => { const [cx, cy] = centre.get(step.id)!; return { id: step.id, left: roundTo(cx - width[step.id] / 2), top: roundTo(cy - STEP_CARD_HEIGHT / 2), width: width[step.id] } }),
    caps: [{ id: TREE_START, left: roundTo(-60 - 8), top: roundTo(centre.get(TREE_START)![1] - 8), end: false },
      ...ends.map(id => { const [cx, cy] = centre.get(id)!; return { id, left: roundTo(cx - 9), top: roundTo(cy - 9), end: true } })],
    reading: steps.map(step => step.id).sort((a, b) => at(a).column - at(b).column || at(a).row - at(b).row),
    tree, ends
  }
}
