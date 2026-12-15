import { EmptyState } from '../../../../../../../../view-ui/Layout'
import { useMemo } from 'react'

interface Box { x: number; y: number; w: number; h: number }
interface Shape extends Box { id: string; kind: 'rect' | 'round' | 'ellipse' | 'rhombus' | 'cylinder' | 'text'; fill: string; stroke: string; dashed: boolean; label: string; size: number }
interface Line { id: string; points: [number, number][]; stroke: string; dashed: boolean; label: string; size: number }

const styleOf = (style: string) => new Map(style.split(';').filter(Boolean).map(part => {
  const at = part.indexOf('=')
  return at < 0 ? [part, '1'] as const : [part.slice(0, at), part.slice(at + 1)] as const
}))
const plain = (html: string) => {
  const text = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p)>/gi, '\n').replace(/<[^>]*>/g, '')
  const element = document.createElement('textarea')
  element.innerHTML = text
  return element.value.trim()
}
const color = (value: string | undefined, fallback: string) => !value || value === 'default' ? fallback : value === 'none' ? 'none' : value
const num = (value: string | null, fallback = 0) => { const n = Number(value); return Number.isFinite(n) ? n : fallback }

/** One page of a draw.io file as shapes and lines in page coordinates (no stencils, no styling beyond colour and outline). */
function pageDrawing(xml: string, pageIndex: number): { shapes: Shape[]; lines: Line[]; bounds: Box } | null {
  let doc: Document
  try { doc = new DOMParser().parseFromString(xml, 'application/xml') } catch { return null }
  if (doc.getElementsByTagName('parsererror').length) return null
  const page = doc.getElementsByTagName('diagram')[pageIndex]
  const model = page?.getElementsByTagName('mxGraphModel')[0]
  if (!model) return null
  // A cell is an <mxCell>, or an <mxCell> inside the <UserObject>/<object> that carries its id and label.
  const cells = new Map<string, { cell: Element; outer: Element }>()
  for (const cell of Array.from(model.getElementsByTagName('mxCell'))) {
    const outer = cell.getAttribute('id') ? cell : cell.parentElement!
    const id = outer.getAttribute('id')
    if (id) cells.set(id, { cell, outer })
  }
  const geometry = (cell: Element) => Array.from(cell.children).find(child => child.tagName === 'mxGeometry') ?? null
  const origin = new Map<string, [number, number]>()
  const offset = (id: string | null, depth = 0): [number, number] => {
    if (!id || depth > 50) return [0, 0]
    const known = origin.get(id)
    if (known) return known
    const entry = cells.get(id)
    let at: [number, number] = [0, 0]
    if (entry && entry.cell.getAttribute('vertex') === '1') {
      const g = geometry(entry.cell), [px, py] = offset(entry.cell.getAttribute('parent'), depth + 1)
      at = [px + num(g?.getAttribute('x') ?? null), py + num(g?.getAttribute('y') ?? null)]
    }
    origin.set(id, at)
    return at
  }
  const shapes: Shape[] = [], lines: Line[] = [], boxes = new Map<string, Box>()
  for (const [id, { cell, outer }] of cells) {
    if (cell.getAttribute('vertex') !== '1') continue
    const g = geometry(cell)
    if (!g) continue
    const [x, y] = offset(id), style = styleOf(cell.getAttribute('style') ?? '')
    const box = { x, y, w: num(g.getAttribute('width')), h: num(g.getAttribute('height')) }
    boxes.set(id, box)
    const shape = style.get('shape') ?? ''
    const kind: Shape['kind'] = style.has('text') && !style.has('rounded') ? 'text' : style.has('ellipse') || shape === 'ellipse' ? 'ellipse' : style.has('rhombus') || shape === 'rhombus' ? 'rhombus'
      : shape.startsWith('cylinder') ? 'cylinder' : style.get('rounded') === '1' ? 'round' : 'rect'
    shapes.push({ id, kind, ...box, fill: color(style.get('fillColor'), kind === 'text' ? 'none' : '#ffffff'), stroke: color(style.get('strokeColor'), kind === 'text' ? 'none' : '#000000'),
      dashed: style.get('dashed') === '1', label: plain(outer.getAttribute('label') ?? outer.getAttribute('value') ?? ''), size: num(style.get('fontSize') ?? null, 12) })
  }
  const centre = (box: Box): [number, number] => [box.x + box.w / 2, box.y + box.h / 2]
  for (const [id, { cell, outer }] of cells) {
    if (cell.getAttribute('edge') !== '1') continue
    const g = geometry(cell), style = styleOf(cell.getAttribute('style') ?? ''), [px, py] = offset(cell.getAttribute('parent'))
    const point = (as: string): [number, number] | null => {
      const p = g && Array.from(g.children).find(child => child.tagName === 'mxPoint' && child.getAttribute('as') === as)
      return p ? [px + num(p.getAttribute('x')), py + num(p.getAttribute('y'))] : null
    }
    const via = g ? Array.from(g.getElementsByTagName('Array')).filter(array => array.getAttribute('as') === 'points')
      .flatMap(array => Array.from(array.getElementsByTagName('mxPoint')).map((p): [number, number] => [px + num(p.getAttribute('x')), py + num(p.getAttribute('y'))])) : []
    const source = boxes.get(cell.getAttribute('source') ?? ''), target = boxes.get(cell.getAttribute('target') ?? '')
    const start = source ? centre(source) : point('sourcePoint'), end = target ? centre(target) : point('targetPoint')
    if (!start || !end) continue
    // The ends sit on the outline of the shapes they join, aimed at the next point on the way.
    const clip = (box: Box | undefined, from: [number, number], toward: [number, number]): [number, number] => {
      if (!box) return from
      const dx = toward[0] - from[0], dy = toward[1] - from[1]
      if (!dx && !dy) return from
      const t = Math.min(dx ? box.w / 2 / Math.abs(dx) : Infinity, dy ? box.h / 2 / Math.abs(dy) : Infinity, 1)
      return [from[0] + dx * t, from[1] + dy * t]
    }
    const route = [start, ...via, end]
    route[0] = clip(source, start, route[1])
    route[route.length - 1] = clip(target, end, route[route.length - 2])
    lines.push({ id, points: route, stroke: color(style.get('strokeColor'), '#000000'), dashed: style.get('dashed') === '1', label: plain(outer.getAttribute('label') ?? outer.getAttribute('value') ?? ''), size: num(style.get('fontSize') ?? null, 11) })
  }
  const xs = [...shapes.flatMap(s => [s.x, s.x + s.w]), ...lines.flatMap(l => l.points.map(p => p[0]))]
  const ys = [...shapes.flatMap(s => [s.y, s.y + s.h]), ...lines.flatMap(l => l.points.map(p => p[1]))]
  if (!xs.length) return { shapes, lines, bounds: { x: 0, y: 0, w: 400, h: 240 } }
  const x = Math.min(...xs), y = Math.min(...ys)
  return { shapes, lines, bounds: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y } }
}

function Label({ text, x, y, size }: { text: string; x: number; y: number; size: number }) {
  if (!text) return null
  const rows = text.split('\n')
  return <text x={x} y={y - (rows.length - 1) * size * 0.6} fontSize={size} textAnchor="middle" dominantBaseline="central" fill="#1f1f1f">
    {rows.map((row, index) => <tspan key={index} x={x} dy={index ? size * 1.2 : 0}>{row}</tspan>)}
  </text>
}

/**
 * A read-only picture of one page of a draw.io file: what a card shows until it is edited, and what a
 * client without the editor (the phone) shows instead of it.
 */
export function DrawioPreview({ xml, page = 0, title }: { xml: string; page?: number; title: string }) {
  const drawing = useMemo(() => pageDrawing(xml, page), [xml, page])
  if (!drawing) return <p className="bk-drawio-empty">這張圖讀不出來</p>
  const { shapes, lines, bounds } = drawing, pad = 16
  if (!shapes.length && !lines.length) return <EmptyState className="bk-drawio-empty">這張圖還沒有內容</EmptyState>
  return <svg className="bk-drawio-preview" role="img" aria-label={title} viewBox={`${bounds.x - pad} ${bounds.y - pad} ${bounds.w + pad * 2} ${bounds.h + pad * 2}`} preserveAspectRatio="xMidYMid meet">
    <defs><marker id="bk-drawio-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>
    {shapes.map(shape => {
      const common = { fill: shape.fill, stroke: shape.stroke, strokeDasharray: shape.dashed ? '6 4' : undefined, strokeWidth: 1.2 }
      const { x, y, w, h } = shape
      return <g key={shape.id} data-cell={shape.id}>
        {shape.kind === 'ellipse' ? <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common}/>
          : shape.kind === 'rhombus' ? <polygon points={`${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`} {...common}/>
          : shape.kind === 'cylinder' ? <path d={`M${x},${y + 8} a${w / 2},8 0 0,1 ${w},0 v${h - 16} a${w / 2},8 0 0,1 ${-w},0 z M${x},${y + 8} a${w / 2},8 0 0,0 ${w},0`} {...common}/>
          : shape.kind === 'text' ? null
          : <rect x={x} y={y} width={w} height={h} rx={shape.kind === 'round' ? Math.min(10, h / 4) : 0} {...common}/>}
        <Label text={shape.label} x={x + w / 2} y={y + h / 2} size={shape.size}/>
      </g>
    })}
    {lines.map(line => {
      const mid = line.points[Math.floor((line.points.length - 1) / 2)], next = line.points[Math.floor((line.points.length - 1) / 2) + 1] ?? mid
      return <g key={line.id} data-cell={line.id}>
        <polyline points={line.points.map(p => p.join(',')).join(' ')} fill="none" stroke={line.stroke} strokeWidth={1.2} strokeDasharray={line.dashed ? '6 4' : undefined} markerEnd="url(#bk-drawio-arrow)"/>
        <Label text={line.label} x={(mid[0] + next[0]) / 2} y={(mid[1] + next[1]) / 2} size={line.size}/>
      </g>
    })}
  </svg>
}
